"""Export the per-event inference models to ONNX for the Rust runtime (aislop/emma_reaction).

    nix develop --accept-flake-config .#onnx -c python -m emmanet.export_onnx [det] [id] [sam] [--out data/onnx]

Writes into --out (default data/onnx/, gitignored):
    det_v2.onnx            YOLO11m 2-class detector, raw head (no NMS), dynamic batch/height/width
    id_v2b.onnx            DINOv2 identity model -> calibrated emma score (prototypes, scale/bias, T baked in)
    sam2.1_b_encoder.onnx  SAM 2.1 base image encoder (+ the decoder's conv_s0/conv_s1 and no_mem_embed)
    sam2.1_b_decoder.onnx  SAM 2.1 base prompt encoder + mask decoder for box prompts (N boxes per call)
    export_info.json       versions, opsets, sizes, io names/shapes of every file
  and on request (sam16 / id16, after sam / id):
    sam2.1_b_encoder_fp16.onnx, id_v2b_fp16.onnx   FP16 copies with float32 inputs/outputs (export_fp16)

The graphs are traced from the same modules infer.py runs (ultralytics 8.4.51's YOLO and SAM2Model,
emmanet.identity.IdentityModel) with the TorchScript exporter (dynamo=False), so no third-party exporter
code is involved. spec.json (written by hand, next to the files) says how to feed them; make_fixtures.py
and onnx_ref.py check them against infer.py.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import time
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

from . import labels as L

OPSET = 17
SAM_SIZE = 1024


def _slim(path: Path):
    import onnx
    import onnxslim
    m = onnxslim.slim(onnx.load(str(path)))
    onnx.save(m, str(path))


def _io(path: Path) -> dict:
    import onnx
    m = onnx.load(str(path), load_external_data=False)

    def desc(v):
        t = v.type.tensor_type
        dims = [d.dim_param or d.dim_value for d in t.shape.dim]
        return {"name": v.name, "dtype": onnx.helper.tensor_dtype_to_np_dtype(t.elem_type).name, "shape": dims}
    return {"inputs": [desc(v) for v in m.graph.input], "outputs": [desc(v) for v in m.graph.output],
            "opset": [{"domain": o.domain or "ai.onnx", "version": o.version} for o in m.opset_import],
            "ir_version": m.ir_version, "bytes": path.stat().st_size, "nodes": len(m.graph.node)}


# ---------------------------------------------------------------- detector
def export_det(out: Path, weights: Path, opset: int = OPSET, half: bool = False) -> Path:
    """half=True: FP16 graph traced on the GPU (input/output float16), the precision infer.py runs at."""
    from ultralytics import YOLO
    build = out / "build"
    build.mkdir(parents=True, exist_ok=True)
    src = build / weights.name            # ultralytics writes <weights>.onnx next to the weights
    shutil.copy2(weights, src)
    f = YOLO(str(src)).export(format="onnx", dynamic=True, simplify=False, opset=opset, imgsz=640,
                              device="0" if half else "cpu", half=half, nms=False)
    dst = out / ("det_v2_fp16.onnx" if half else "det_v2.onnx")
    shutil.move(f, dst)
    _slim(dst)
    src.unlink()
    return dst


# ---------------------------------------------------------------- identity
class IdScore(nn.Module):
    """crops [N,3,S,S] (normalised) -> emma_score [N] = IdentityModel.score() (calibrated probability)."""

    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, crops):
        logit, _, _ = self.m(crops)
        return torch.sigmoid(logit / self.m.temperature)


def export_id(out: Path, weights: Path, opset: int = OPSET) -> Path:
    from .identity import load_identity
    m, meta = load_identity(weights, "cpu")
    s = int(meta["cfg"]["img_size"])
    w = IdScore(m).eval()
    x = torch.randn(2, 3, s, s)
    dst = out / "id_v2b.onnx"
    with torch.no_grad():
        torch.onnx.export(w, (x,), str(dst), dynamo=False, opset_version=opset, do_constant_folding=True,
                          input_names=["crops"], output_names=["emma_score"],
                          dynamic_axes={"crops": {0: "batch"}, "emma_score": {0: "batch"}})
    _slim(dst)
    return dst


# ---------------------------------------------------------------- SAM 2.1
def load_sam(weights: Path):
    from ultralytics.models.sam.build import build_sam
    return build_sam(str(weights)).eval().float()


class SamEncoder(nn.Module):
    """image [1,3,1024,1024] (normalised, letterboxed) -> image_embed, high_res_feats_0, high_res_feats_1.

    = SAM2Predictor.get_im_features: forward_image (Hiera + FPN neck + conv_s0/conv_s1), flatten, + no_mem_embed."""

    def __init__(self, sam, size=SAM_SIZE):
        super().__init__()
        self.sam = sam
        self.sizes = [(size // 4, size // 4), (size // 8, size // 8), (size // 16, size // 16)]

    def forward(self, image):
        backbone_out = self.sam.forward_image(image)
        _, feats, _, _ = self.sam._prepare_backbone_features(backbone_out)
        if self.sam.directly_add_no_mem_embed:
            feats[-1] = feats[-1] + self.sam.no_mem_embed
        f = [x.permute(1, 2, 0).reshape(1, -1, h, w) for x, (h, w) in zip(feats, self.sizes)]
        return f[2], f[0], f[1]


class SamDecoder(nn.Module):
    """Box-prompted mask decoder = SAM2Predictor._inference_features(points=box corners, labels=[2,3],
    masks=None, multimask_output=False) with the prompt encoder inside.

    point_coords [N,P,2] float32 in 1024-input pixels (box: [[x1,y1],[x2,y2]] * r), point_labels [N,P] float32
    (box corners 2, 3) -> masks [N,1,256,256] logits, iou_predictions [N,1].
    _embed_points is rewritten with torch.where (the original uses boolean in-place indexing); the
    result is checked equal to the original in check_sam_decoder()."""

    def __init__(self, sam):
        super().__init__()
        self.pe = sam.sam_prompt_encoder
        self.dec = sam.sam_mask_decoder

    def embed_points(self, points, labels):
        pe = self.pe
        points = points + 0.5
        pad_p = torch.zeros_like(points[:, :1, :])
        pad_l = -torch.ones_like(labels[:, :1])
        points = torch.cat([points, pad_p], dim=1)
        labels = torch.cat([labels, pad_l], dim=1)
        # = pe_layer.forward_with_coords(points, input_image_size), without its in-place slice writes
        # (they export as ScatterND, which onnxruntime warns about)
        h, w = pe.input_image_size
        emb = pe.pe_layer._pe_encoding(points / torch.tensor([float(w), float(h)], dtype=points.dtype, device=points.device))
        lab = labels.unsqueeze(-1)
        emb = torch.where(lab == -1, torch.zeros_like(emb), emb)
        emb = emb + (lab == -1).to(emb.dtype) * pe.not_a_point_embed.weight
        for k in range(4):
            emb = emb + (lab == k).to(emb.dtype) * pe.point_embeddings[k].weight
        return emb

    def forward(self, image_embed, high_res_feats_0, high_res_feats_1, point_coords, point_labels):
        sparse = self.embed_points(point_coords, point_labels)
        n = sparse.shape[0]
        dense = self.pe.no_mask_embed.weight.reshape(1, -1, 1, 1).expand(
            n, -1, self.pe.image_embedding_size[0], self.pe.image_embedding_size[1])
        masks, iou, _, _ = self.dec(image_embeddings=image_embed, image_pe=self.pe.get_dense_pe(),
                                    sparse_prompt_embeddings=sparse, dense_prompt_embeddings=dense,
                                    multimask_output=False, repeat_image=True,
                                    high_res_features=[high_res_feats_0, high_res_feats_1])
        return masks, iou


@torch.no_grad()
def check_sam_decoder(sam, enc_out, coords, labels) -> float:
    """max |rewritten - original| on the decoder logits for one set of prompts (torch, before export)."""
    emb, h0, h1 = enc_out
    d = SamDecoder(sam)
    a, _ = d(emb, h0, h1, coords, labels)
    sp, de = sam.sam_prompt_encoder(points=(coords, labels.int()), boxes=None, masks=None)
    b, _, _, _ = sam.sam_mask_decoder(image_embeddings=emb, image_pe=sam.sam_prompt_encoder.get_dense_pe(),
                                      sparse_prompt_embeddings=sp, dense_prompt_embeddings=de,
                                      multimask_output=False, repeat_image=coords.shape[0] > 1,
                                      high_res_features=[h0, h1])
    return float((a - b).abs().max())


def freeze_pos_embed(sam, size=SAM_SIZE):
    """Hiera._get_pos_embed builds its Tile repeats from traced tensor shapes; the TorchScript exporter
    turns that into a shape subgraph that onnxruntime mis-merges (rank 4 vs 5), and the exported encoder
    then returned NaN on CPU and ~1e36 garbage on CUDA (found 2026-11-28 by the runtime agent). The input
    size is fixed (1024), so the embedding is computed once in torch and baked in as a constant."""
    import types
    trunk = sam.image_encoder.trunk
    orig = trunk._get_pos_embed
    cache = {}

    def get(self, hw):
        k = tuple(int(v) for v in hw)
        if k not in cache:
            with torch.no_grad():
                cache[k] = orig(k).detach().clone()
        return cache[k]

    trunk._get_pos_embed = types.MethodType(get, trunk)
    with torch.no_grad():
        SamEncoder(sam, size)(torch.zeros(1, 3, size, size))   # fill the cache at the real size
    return sorted(cache)


def _fix_outputs(path: Path, shapes: dict):
    """Static output shapes (the traced reshape/where leave symbolic dims) and no stale value_info."""
    import onnx
    m = onnx.load(str(path))
    del m.graph.value_info[:]
    for o in m.graph.output:
        if o.name in shapes:
            dims = o.type.tensor_type.shape.dim
            for d, v in zip(dims, shapes[o.name]):
                if isinstance(v, int):
                    d.ClearField("dim_param")
                    d.dim_value = v
                else:
                    d.ClearField("dim_value")
                    d.dim_param = v
    onnx.checker.check_model(m)
    onnx.save(m, str(path))


def export_sam(out: Path, weights: Path, opset: int = OPSET) -> tuple[Path, Path, float]:
    sam = load_sam(weights)
    freeze_pos_embed(sam)
    enc = SamEncoder(sam).eval()
    x = torch.randn(1, 3, SAM_SIZE, SAM_SIZE)
    fe = out / "sam2.1_b_encoder.onnx"
    fd = out / "sam2.1_b_decoder.onnx"
    with torch.no_grad():
        eo = enc(x)
        torch.onnx.export(enc, (x,), str(fe), dynamo=False, opset_version=opset, do_constant_folding=True,
                          input_names=["image"], output_names=["image_embed", "high_res_feats_0", "high_res_feats_1"])
        coords = torch.tensor([[[100.0, 120.0], [400.0, 600.0]], [[500.0, 50.0], [900.0, 700.0]]])
        labels = torch.tensor([[2.0, 3.0], [2.0, 3.0]])
        diff = check_sam_decoder(sam, eo, coords, labels)
        dec = SamDecoder(sam).eval()
        torch.onnx.export(dec, (*eo, coords, labels), str(fd), dynamo=False, opset_version=opset,
                          do_constant_folding=True,
                          input_names=["image_embed", "high_res_feats_0", "high_res_feats_1", "point_coords", "point_labels"],
                          output_names=["masks", "iou_predictions"],
                          dynamic_axes={"point_coords": {0: "num_boxes", 1: "num_points"},
                                        "point_labels": {0: "num_boxes", 1: "num_points"},
                                        "masks": {0: "num_boxes"}, "iou_predictions": {0: "num_boxes"}})
    for f in (fe, fd):
        try:
            _slim(f)
        except Exception as e:  # keep the unslimmed graph
            print(f"[export] onnxslim failed on {f.name}: {e}", file=sys.stderr)
    _fix_outputs(fe, {"image_embed": [1, 256, 64, 64], "high_res_feats_0": [1, 32, 256, 256],
                      "high_res_feats_1": [1, 64, 128, 128]})
    _fix_outputs(fd, {"masks": ["num_boxes", 1, 256, 256], "iou_predictions": ["num_boxes", 1]})
    return fe, fd, diff


# ---------------------------------------------------------------- FP16 copies of exported graphs
FP16 = {"sam16": ("sam2.1_b_encoder.onnx", "sam2.1_b_encoder_fp16.onnx", "sam_input.png"),
        "id16": ("id_v2b.onnx", "id_v2b_fp16.onnx", "crop_*.png")}


def export_fp16(out: Path, what: str, fixtures: Path) -> tuple[Path, dict]:
    """FP16 copy of an exported FP32 graph (onnxruntime.transformers.float16, its default op block list;
    inputs/outputs stay float32, so a runtime feeds it like the original). Checked against the FP32 graph on
    onnxruntime CUDA with TF32 off: relative max difference per output over the fixture inputs, NaN/inf on
    them and on random inputs (std 2), and two identical runs."""
    import onnx
    import onnxruntime as ort
    from onnxruntime.transformers.float16 import convert_float_to_float16
    src, dst, pattern = FP16[what]
    m = convert_float_to_float16(onnx.load(str(out / src)), keep_io_types=True)
    onnx.save(m, str(out / dst))
    tensor = _sam_tensor if what == "sam16" else _id_tensor
    xs = [tensor(p) for p in sorted((fixtures / "frames").glob(f"*/{pattern}"))]
    if what == "id16":  # the identity graph takes batches: all crops in one
        xs = [np.concatenate(xs)]
    ref, half = _ort(out / src, True, use_tf32=0), _ort(out / dst, True)
    name = ref.get_inputs()[0].name
    rel = [[] for _ in ref.get_outputs()]
    bad = 0
    for x in xs:
        a, b = ref.run(None, {name: x}), half.run(None, {name: x})
        for k, (u, v) in enumerate(zip(a, b)):
            rel[k].append(float(np.abs(u - v).max() / (np.abs(u).max() + 1e-12)))
        bad += sum(_finite(*b).values())
    rng = np.random.default_rng(0)
    for _ in range(3):
        bad += sum(_finite(*half.run(None, {name: (rng.standard_normal(xs[0].shape) * 2).astype(np.float32)})).values())
    same = all(np.array_equal(u, v) for u, v in zip(half.run(None, {name: xs[0]}), half.run(None, {name: xs[0]})))
    check = {"from": src, "converter": "onnxruntime.transformers.float16.convert_float_to_float16(keep_io_types=True)",
             "inputs_checked": int(sum(len(x) for x in xs)), "nonfinite": bad, "deterministic": same,
             "rel_max_diff_vs_fp32_tf32_off": {o.name: {"max": max(r), "median": float(np.median(r))}
                                               for o, r in zip(ref.get_outputs(), rel)}}
    return out / dst, check


# ---------------------------------------------------------------- verification against torch
def _ort(path: Path, cuda: bool, **cuda_opts):
    import onnxruntime as ort
    prov = [("CUDAExecutionProvider", {"device_id": 0, **cuda_opts}), "CPUExecutionProvider"] if cuda else ["CPUExecutionProvider"]
    return ort.InferenceSession(str(path), providers=prov)


def _stat(a, b) -> dict:
    d = np.abs(np.asarray(a, np.float64) - np.asarray(b, np.float64))
    return {"max": float(d.max()) if d.size else 0.0, "mean": float(d.mean()) if d.size else 0.0}


def _finite(*arrs) -> dict:
    return {"nan": int(sum(np.isnan(a).sum() for a in arrs)), "inf": int(sum(np.isinf(a).sum() for a in arrs))}


def _det_tensor(png: Path) -> np.ndarray:
    import cv2
    im = cv2.imread(str(png))[:, :, ::-1].transpose(2, 0, 1)
    return np.ascontiguousarray(im, dtype=np.float32)[None] / 255.0


def _id_tensor(png: Path) -> np.ndarray:
    from PIL import Image
    from .identity import MEAN, STD
    a = np.asarray(Image.open(png).convert("RGB"), np.float32) / 255.0
    a = (a - np.array(MEAN, np.float32)) / np.array(STD, np.float32)
    return np.ascontiguousarray(a.transpose(2, 0, 1))[None]


def _sam_tensor(png: Path) -> np.ndarray:
    import cv2
    im = cv2.imread(str(png))[:, :, ::-1].astype(np.float32)
    im = (im - np.array([123.675, 116.28, 103.53], np.float32)) / np.array([58.395, 57.12, 57.375], np.float32)
    return np.ascontiguousarray(im.transpose(2, 0, 1))[None]


def _tf32(on: bool):
    torch.backends.cudnn.allow_tf32 = on
    torch.backends.cuda.matmul.allow_tf32 = on


def _stat_masked(a, b, keep) -> dict:
    """box/score diffs restricted to anchors that matter (torch max class score > 0.1)."""
    a, b = np.asarray(a)[..., keep], np.asarray(b)[..., keep]
    return _stat(a, b)


def verify(out: Path, det_w: Path, id_w: Path, sam_w: Path, fixtures: Path) -> dict:
    """Raw-output agreement of the ONNX graphs (onnxruntime CUDA + CPU) with the torch modules on the fixture
    frames, plus determinism / finiteness checks. -> verify_report.json"""
    from ultralytics import YOLO
    from .identity import load_identity
    frames = sorted(p for p in (fixtures / "frames").iterdir() if (p / "frame.json").exists())
    rep = {"fixtures": str(fixtures), "n_frames": len(frames)}
    dev = "cuda"
    rng = np.random.default_rng(0)

    # -- detector
    dm = YOLO(str(det_w)).model.fuse().eval().to(dev)
    s_cuda, s_cpu = _ort(out / "det_v2.onnx", True), _ort(out / "det_v2.onnx", False)
    agg = {k: [] for k in ("box_fp32_cuda", "score_fp32_cuda", "box_fp32_cpu", "score_fp32_cpu", "box_vs_fp16", "score_vs_fp16")}
    det_rep = []
    for f in frames:
        x = _det_tensor(f / "det_input.png")
        with torch.no_grad():
            _tf32(False)       # a true fp32 reference
            t32 = dm(torch.from_numpy(x).to(dev))[0].float().cpu().numpy()
            _tf32(True)        # torch defaults, as in infer.py
            dm.half()
            t16 = dm(torch.from_numpy(x).to(dev).half())[0].float().cpu().numpy()
            dm.float()
        oc, = s_cuda.run(None, {"images": x})
        op, = s_cpu.run(None, {"images": x})
        keep = t32[0, 4:].max(0) > 0.1
        r = {"frame": f.name, "shape": list(x.shape), "n_anchors_score_gt_0.1": int(keep.sum()),
             "cuda_vs_torch32": {"box": _stat_masked(oc[:, :4], t32[:, :4], keep), "score": _stat(oc[:, 4:], t32[:, 4:]),
                                 "box_all_anchors": _stat(oc[:, :4], t32[:, :4])},
             "cpu_vs_torch32": {"box": _stat_masked(op[:, :4], t32[:, :4], keep), "score": _stat(op[:, 4:], t32[:, 4:])},
             "cuda_vs_torch16_live": {"box": _stat_masked(oc[:, :4], t16[:, :4], keep), "score": _stat(oc[:, 4:], t16[:, 4:])}}
        det_rep.append(r)
        agg["box_fp32_cuda"].append(r["cuda_vs_torch32"]["box"]["max"])
        agg["score_fp32_cuda"].append(r["cuda_vs_torch32"]["score"]["max"])
        agg["box_fp32_cpu"].append(r["cpu_vs_torch32"]["box"]["max"])
        agg["score_fp32_cpu"].append(r["cpu_vs_torch32"]["score"]["max"])
        agg["box_vs_fp16"].append(r["cuda_vs_torch16_live"]["box"]["max"])
        agg["score_vs_fp16"].append(r["cuda_vs_torch16_live"]["score"]["max"])
    xr = rng.random((2, 3, 384, 640), dtype=np.float32)
    det_det = {}
    for name, s in (("cuda", s_cuda), ("cpu", s_cpu)):
        a, = s.run(None, {"images": xr})
        b, = s.run(None, {"images": xr})
        det_det[name] = {"rerun_max_abs": float(np.abs(a - b).max()), **_finite(a, b)}
    rep["det"] = {"reference": "torch fp32 (TF32 off) and torch fp16 (= infer.py's half=True); box diffs over anchors with max class score > 0.1, in letterboxed-input pixels",
                  "max_over_frames": {k: max(v) for k, v in agg.items()}, "determinism_random_2x3x384x640": det_det,
                  "per_frame": det_rep}
    del dm
    torch.cuda.empty_cache()

    # -- identity
    im, meta = load_identity(id_w, dev)
    s_cuda, s_cpu = _ort(out / "id_v2b.onnx", True), _ort(out / "id_v2b.onnx", False)
    rows = []
    for f in frames:
        js = json.loads((f / "frame.json").read_text())
        for d in js["dets"]:
            if d["emma_score_raw"] is None:
                continue
            x = _id_tensor(f / f"crop_{d['i']}.png")
            with torch.no_grad():
                xt = torch.from_numpy(x).to(dev)
                _tf32(False)
                t32 = float(im.score(xt).float().cpu()[0])
                _tf32(True)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    tbf = float(im.score(xt).float().cpu()[0])
            oc = float(s_cuda.run(None, {"crops": x})[0][0])
            op = float(s_cpu.run(None, {"crops": x})[0][0])
            rows.append({"frame": f.name, "i": d["i"], "python_live": d["emma_score_raw"], "torch_fp32": t32,
                         "torch_bf16": tbf, "ort_cuda": oc, "ort_cpu": op})
    a = {k: np.array([r[k] for r in rows]) for k in ("python_live", "torch_fp32", "torch_bf16", "ort_cuda", "ort_cpu")}
    thr = float(meta["threshold"])
    xr = rng.standard_normal((3, 3, 224, 224)).astype(np.float32)
    id_det = {}
    for name, s in (("cuda", s_cuda), ("cpu", s_cpu)):
        p, = s.run(None, {"crops": xr})
        q, = s.run(None, {"crops": xr})
        id_det[name] = {"rerun_max_abs": float(np.abs(p - q).max()), **_finite(p, q)}
    rep["id"] = {"n_crops": len(rows),
                 "ort_cuda_vs_torch_fp32": _stat(a["ort_cuda"], a["torch_fp32"]),
                 "ort_cpu_vs_torch_fp32": _stat(a["ort_cpu"], a["torch_fp32"]),
                 "ort_cuda_vs_python_live_bf16": _stat(a["ort_cuda"], a["python_live"]),
                 "torch_bf16_recomputed_vs_python_live": _stat(a["torch_bf16"], a["python_live"]),
                 "torch_fp32_vs_python_live_bf16": _stat(a["torch_fp32"], a["python_live"]),
                 "label_flips_vs_python_live": int(((a["ort_cuda"] >= thr) != (a["python_live"] >= thr)).sum()),
                 "determinism_random_3": id_det, "per_crop": rows}
    del im
    torch.cuda.empty_cache()

    # -- SAM (torch modules with the original pos-embed path vs the onnx pair)
    sam = load_sam(sam_w).to(dev)
    enc, dec = SamEncoder(sam).eval(), SamDecoder(sam).eval()
    e_cuda, e_cpu = _ort(out / "sam2.1_b_encoder.onnx", True), _ort(out / "sam2.1_b_encoder.onnx", False)
    d_cuda = _ort(out / "sam2.1_b_decoder.onnx", True)
    e_cuda_notf32 = None
    try:
        e_cuda_notf32 = _ort(out / "sam2.1_b_encoder.onnx", True, use_tf32=0)
        d_cuda_notf32 = _ort(out / "sam2.1_b_decoder.onnx", True, use_tf32=0)
    except Exception as e:
        rep["sam_tf32_note"] = f"use_tf32=0 not accepted: {e}"
    srows = []
    n_cpu = 0
    for f in frames:
        js = json.loads((f / "frame.json").read_text())
        if not (f / "sam_input.png").exists():
            continue
        x = _sam_tensor(f / "sam_input.png")
        H, W = js["height"], js["width"]
        r = min(SAM_SIZE / H, SAM_SIZE / W)
        boxes = [js["detections"][i]["xyxy"] for i in js["sam_prompted"]]
        coords = (np.array(boxes, np.float32).reshape(-1, 2, 2) * np.float32(r)).astype(np.float32)
        labels = np.tile(np.array([[2, 3]], np.float32), (len(boxes), 1))
        with torch.no_grad():
            _tf32(False)
            te = [t for t in enc(torch.from_numpy(x).to(dev))]
            tm, ti = dec(*te, torch.from_numpy(coords).to(dev), torch.from_numpy(labels).to(dev))
            _tf32(True)
        te = [t.cpu().numpy() for t in te]
        tm, ti = tm.cpu().numpy(), ti.cpu().numpy()
        oe = e_cuda.run(None, {"image": x})
        om, oi = d_cuda.run(None, dict(zip(["image_embed", "high_res_feats_0", "high_res_feats_1"], oe),
                                       point_coords=coords, point_labels=labels))
        row = {"frame": f.name, "n_boxes": len(boxes),
               "enc_cuda_vs_torch_cuda": [_stat(o, t)["max"] for o, t in zip(oe, te)],
               "logits_cuda_vs_torch_cuda": _stat(om, tm),
               "iou_pred_cuda_vs_torch_cuda": _stat(oi, ti),
               "mask_agree_low_res": float(((om > 0) == (tm > 0)).mean()), **_finite(om, oi, *oe)}
        if e_cuda_notf32 is not None:
            on = e_cuda_notf32.run(None, {"image": x})
            row["enc_cuda_notf32_vs_torch_cuda"] = [_stat(o, t)["max"] for o, t in zip(on, te)]
            omn, _ = d_cuda_notf32.run(None, dict(zip(["image_embed", "high_res_feats_0", "high_res_feats_1"], on),
                                                  point_coords=coords, point_labels=labels))
            row["logits_cuda_notf32_vs_torch_cuda"] = _stat(omn, tm)
        if n_cpu < 4:      # the CPU encoder is slow; a few frames
            oc = e_cpu.run(None, {"image": x})
            row["enc_cpu_vs_torch_cuda"] = [_stat(o, t)["max"] for o, t in zip(oc, te)]
            n_cpu += 1
        srows.append(row)
    xr = rng.standard_normal((1, 3, SAM_SIZE, SAM_SIZE)).astype(np.float32)
    coords = np.array([[[119.6, 73.2], [808.8, 544.0]], [[10.0, 10.0], [1000.0, 1000.0]]], np.float32)
    labels = np.array([[2, 3], [2, 3]], np.float32)
    sam_det = {}
    for name, es, ds in (("cuda", e_cuda, d_cuda), ("cpu", e_cpu, _ort(out / "sam2.1_b_decoder.onnx", False))):
        runs = []
        for _ in range(2):
            fe = es.run(None, {"image": xr})
            m, i = ds.run(None, dict(zip(["image_embed", "high_res_feats_0", "high_res_feats_1"], fe),
                                     point_coords=coords, point_labels=labels))
            runs.append((fe, m, i))
        (f1, m1, i1), (f2, m2, i2) = runs
        sam_det[name] = {"enc_rerun_max_abs": max(float(np.abs(a - b).max()) for a, b in zip(f1, f2)),
                         "masks_rerun_max_abs": float(np.abs(m1 - m2).max()),
                         **_finite(m1, m2, i1, i2, *f1, *f2)}
    with torch.no_grad():
        _tf32(False)
        te = enc(torch.from_numpy(xr).to(dev))
        tm, _ = dec(*te, torch.from_numpy(coords).to(dev), torch.from_numpy(labels).to(dev))
        _tf32(True)
    sam_det["random_masks_cpu_vs_torch_cuda"] = _stat(runs[0][1], tm.cpu().numpy())
    rep["sam"] = {"n_frames": len(srows), "reference": "torch fp32 on CUDA with TF32 off",
                  "max_logit_diff": max(r["logits_cuda_vs_torch_cuda"]["max"] for r in srows),
                  "max_logit_diff_ort_tf32_off": max((r.get("logits_cuda_notf32_vs_torch_cuda") or {"max": -1})["max"] for r in srows),
                  "max_enc_diff_ort_tf32_on": [max(r["enc_cuda_vs_torch_cuda"][k] for r in srows) for k in range(3)],
                  "max_enc_diff_ort_tf32_off": [max(r.get("enc_cuda_notf32_vs_torch_cuda", [-1, -1, -1])[k] for r in srows) for k in range(3)],
                  "max_enc_diff_ort_cpu": [max(r.get("enc_cpu_vs_torch_cuda", [-1, -1, -1])[k] for r in srows) for k in range(3)],
                  "min_low_res_mask_agreement": min(r["mask_agree_low_res"] for r in srows),
                  "max_iou_pred_diff": max(r["iou_pred_cuda_vs_torch_cuda"]["max"] for r in srows),
                  "determinism_random": sam_det, "per_frame": srows}
    del sam, enc, dec
    torch.cuda.empty_cache()
    (out / "verify_report.json").write_text(json.dumps(rep, indent=1) + "\n")
    return rep


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", nargs="*", default=["det", "id", "sam"], choices=["det", "det16", "id", "sam", "sam16", "id16", "verify"],
                    help="what to export; 'verify' compares the exported files with torch on the fixtures")
    ap.add_argument("--fixtures", default=str(L.DATA_ROOT / "onnx" / "fixtures"))
    ap.add_argument("--out", default=str(L.DATA_ROOT / "onnx"))
    ap.add_argument("--det", default=str(L.DATA_ROOT / "weights" / "det_v2.pt"))
    ap.add_argument("--id", dest="id_w", default=str(L.DATA_ROOT / "weights" / "id_v2b.pt"))
    ap.add_argument("--sam", default=str(L.DATA_ROOT / "weights" / "sam2.1_b.pt"))
    ap.add_argument("--opset", type=int, default=OPSET)
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    info_p = out / "export_info.json"
    info = json.loads(info_p.read_text()) if info_p.exists() else {}
    import onnx
    import onnxslim
    import ultralytics
    info["versions"] = {"torch": torch.__version__, "onnx": onnx.__version__, "onnxslim": onnxslim.__version__,
                        "ultralytics": ultralytics.__version__, "exporter": "torch.onnx.export(dynamo=False)",
                        "onnxruntime_checked_with": __import__("onnxruntime").__version__}
    files = info.setdefault("files", {})
    if a.what == ["verify"]:
        rep = verify(out, Path(a.det), Path(a.id_w), Path(a.sam), Path(a.fixtures))
        print(json.dumps({k: rep[k] for k in ("det", "id", "sam")}, default=lambda o: None,
                         indent=1)[:200000] if False else json.dumps({
            "det": rep["det"]["max_over_frames"], "det_determinism": rep["det"]["determinism_random_2x3x384x640"],
            "id": {k: v for k, v in rep["id"].items() if k != "per_crop"},
            "sam": {k: v for k, v in rep["sam"].items() if k != "per_frame"}}, indent=1))
        return 0
    for w in a.what:
        t0 = time.time()
        if w in ("det", "det16"):
            p = export_det(out, Path(a.det), a.opset, half=w == "det16")
            files[p.name] = {"from": a.det, **_io(p)}
        elif w == "id":
            p = export_id(out, Path(a.id_w), a.opset)
            files[p.name] = {"from": a.id_w, **_io(p)}
        elif w in FP16:
            p, check = export_fp16(out, w, Path(a.fixtures))
            files[p.name] = {**_io(p), "fp16_check": check}
            print(json.dumps(check, indent=1), file=sys.stderr)
        else:
            fe, fd, diff = export_sam(out, Path(a.sam), a.opset)
            files[fe.name] = {"from": a.sam, **_io(fe)}
            files[fd.name] = {"from": a.sam, "torch_rewrite_max_abs_diff": diff, **_io(fd)}
        print(f"[export] {w} done in {time.time() - t0:.0f}s", file=sys.stderr)
        info_p.write_text(json.dumps(info, indent=1) + "\n")
    print(json.dumps({k: {"bytes": v["bytes"], "in": v["inputs"], "out": v["outputs"]} for k, v in files.items()}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
