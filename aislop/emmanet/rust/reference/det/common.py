"""Shared helpers for the detector reference goldens (ultralytics 8.4.51, YOLO11m as det_v2 trained it).

Run every script from aislop/emmanet inside its default dev shell (`nix develop -c python rust/reference/det/<x>.py`).
Outputs go to data/tmp/det-goldens/ (gitignored). Inputs (a few test/train images and their label files) are
copied into data/tmp/det-goldens/inputs/ first, so no ultralytics label cache is ever written into data/datasets.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path
from types import SimpleNamespace

os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")

import numpy as np
import torch
from safetensors.torch import save_file

ROOT = Path(__file__).resolve().parents[3]          # aislop/emmanet
OUT = ROOT / "data" / "tmp" / "det-goldens"
INPUTS = OUT / "inputs"
LISTS = ROOT / "runs" / "det" / "v2_data"
DET_V1 = ROOT / "data" / "weights" / "det_v1.pt"
DET_V2 = ROOT / "data" / "weights" / "det_v2.pt"
COCO = ROOT / "data" / "weights" / "yolo11m.pt"
ARGS_V2 = ROOT / "runs" / "det" / "v2" / "args.yaml"

# Named tensors whose full gradients / deltas / EMA values are written (stem, neck, attention, both head branches, a BN)
NAMED = [
    "model.0.conv.weight",
    "model.0.bn.weight",
    "model.0.bn.bias",
    "model.10.m.0.attn.qkv.conv.weight",
    "model.16.cv2.bn.bias",
    "model.23.cv2.0.2.weight",
    "model.23.cv2.0.2.bias",
    "model.23.cv3.0.1.1.bn.weight",
    "model.23.cv3.2.2.weight",
    "model.23.cv3.2.2.bias",
]
NAMED_BN = ["model.0.bn", "model.23.cv3.0.1.1.bn"]


def exact_mode(device: str = "cuda"):
    """fp32 everywhere, no TF32, deterministic cuDNN/cuBLAS kernels where they exist."""
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    torch.use_deterministic_algorithms(True, warn_only=True)
    torch.set_float32_matmul_precision("highest")
    return torch.device(device)


def env_info() -> dict:
    import ultralytics
    import cv2
    return {"ultralytics": ultralytics.__version__, "torch": torch.__version__, "cuda": torch.version.cuda,
            "cudnn": torch.backends.cudnn.version(), "numpy": np.__version__, "opencv": cv2.__version__,
            "gpu": torch.cuda.get_device_name(0) if torch.cuda.is_available() else None,
            "tf32": False, "cudnn_deterministic": True}


def v2_args(**over) -> SimpleNamespace:
    """det_v2's effective trainer args (runs/det/v2/args.yaml merged over ultralytics defaults by get_cfg)."""
    import yaml
    from ultralytics.cfg import get_cfg
    a = yaml.safe_load(ARGS_V2.read_text())
    for k in ("save_dir", "resume"):
        a.pop(k, None)
    a.update(over)
    return get_cfg(overrides=a)


def trainer_model(weights: Path, device, nc: int = 2, args=None):
    """The model exactly as DetectionTrainer.setup_model/_setup_train builds it for training: DetectionModel(yaml, nc)
    + intersecting fp32 weights, model.args = hyp, '.dfl' frozen, every other float param requires_grad."""
    from ultralytics.nn.tasks import DetectionModel, load_checkpoint
    w, _ = load_checkpoint(str(weights))
    m = DetectionModel(w.yaml, nc=nc, ch=3, verbose=False)
    m.load(w, verbose=False)
    m.nc, m.names = nc, (w.names if len(w.names) == nc else {i: str(i) for i in range(nc)})
    m.args = args if args is not None else v2_args()
    for k, v in m.named_parameters():
        v.requires_grad = ".dfl" not in k
    return m.to(device)


def opt_group(name: str, module) -> str:
    """BaseTrainer.build_optimizer's grouping for non-Muon optimizers (SGD): bias / bn (no decay) / weight (decay)."""
    bn = tuple(v for k, v in torch.nn.__dict__.items() if "Norm" in k)
    if "bias" in name:
        return "bias"
    if isinstance(module, bn) or "logit_scale" in name:
        return "bn"
    return "weight"


def param_table(model) -> list[dict]:
    rows = []
    for mn, mod in model.named_modules():
        for pn, p in mod.named_parameters(recurse=False):
            full = f"{mn}.{pn}" if mn else pn
            rows.append({"name": full, "shape": list(p.shape), "dtype": str(p.dtype).replace("torch.", ""),
                         "requires_grad": bool(p.requires_grad), "group": opt_group(full, mod),
                         "module": type(mod).__name__})
    return rows


def sha(t) -> str:
    a = t.detach().cpu().contiguous().numpy() if isinstance(t, torch.Tensor) else np.ascontiguousarray(t)
    return hashlib.sha1(a.tobytes()).hexdigest()


def save_st(path: Path, tensors: dict, meta: dict | None = None):
    path.parent.mkdir(parents=True, exist_ok=True)
    t = {k: (v.detach().cpu().contiguous() if isinstance(v, torch.Tensor) else torch.from_numpy(np.ascontiguousarray(v)))
         for k, v in tensors.items()}
    save_file(t, str(path), metadata={k: json.dumps(v) for k, v in (meta or {}).items()})


def save_json(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, indent=1, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)) + "\n")


def pick_images(split: str, n: int, want, skip: int = 0) -> list[str]:
    """First n images of runs/det/v2_data/<split>.txt (sorted, deduplicated) that satisfy want(w, h, labels)."""
    import cv2
    seen, out = set(), []
    for line in (LISTS / f"{split}.txt").read_text().split():
        if line in seen:
            continue
        seen.add(line)
        lab = Path(line.replace("/images/", "/labels/")).with_suffix(".txt")
        rows = [r.split() for r in lab.read_text().splitlines() if r.strip()] if lab.exists() else []
        im = cv2.imread(line)
        if im is None:
            continue
        if want(im.shape[1], im.shape[0], rows):
            if skip:
                skip -= 1
                continue
            out.append(line)
            if len(out) == n:
                break
    return out


def copy_inputs(images: list[str], sub: str) -> list[str]:
    """Copy images + label files to inputs/<sub>/{images,labels}/ and return the new image paths (same file names)."""
    dst = []
    for f in images:
        f = Path(f)
        lab = Path(str(f).replace("/images/", "/labels/")).with_suffix(".txt")
        di = INPUTS / sub / "images" / f.name
        dl = INPUTS / sub / "labels" / lab.name
        di.parent.mkdir(parents=True, exist_ok=True)
        dl.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(f, di)
        if lab.exists():
            shutil.copy2(lab, dl)
        else:
            dl.write_text("")
        dst.append(str(di))
    return dst


def letterbox_batch(images: list[str], shape: tuple[int, int]):
    """The validator's preprocessing for one fixed batch shape: BaseDataset.load_image (long side -> 640 with ceil,
    cv2.INTER_LINEAR, BGR) then LetterBox(new_shape=shape, scaleup=False, center=True, pad 114), BGR->RGB, /255.
    Returns (float32 BCHW tensor, uint8 BHWC RGB array, per-image labels in the letterboxed frame:
    list of (cls[n], xywh_norm[n,4]), per-image dict of geometry)."""
    import math
    import cv2
    from ultralytics.data.augment import LetterBox
    from ultralytics.utils.instance import Instances
    lb = LetterBox(new_shape=shape, scaleup=False, center=True)
    ims, labs, geo = [], [], []
    for f in images:
        im0 = cv2.imread(f)
        h0, w0 = im0.shape[:2]
        r = 640 / max(h0, w0)
        im = im0
        if r != 1:
            im = cv2.resize(im0, (min(math.ceil(w0 * r), 640), min(math.ceil(h0 * r), 640)), interpolation=cv2.INTER_LINEAR)
        lab = Path(f.replace("/images/", "/labels/")).with_suffix(".txt")
        rows = np.array([[float(v) for v in r_.split()] for r_ in lab.read_text().splitlines() if r_.strip()],
                        np.float32).reshape(-1, 5)
        d = {"img": im, "cls": rows[:, :1], "instances": Instances(rows[:, 1:5].copy(), np.zeros((0, 1000, 2), np.float32),
                                                                   bbox_format="xywh", normalized=True)}
        p = lb.get_params(d)
        d = lb.apply_image(d, p)
        d = lb.apply_instances(d, p)
        inst = d["instances"]
        inst.convert_bbox("xywh")
        inst.normalize(shape[1], shape[0])
        ims.append(d["img"][..., ::-1].copy())
        labs.append((rows[:, 0].astype(np.float32), inst.bboxes.astype(np.float32)))
        geo.append({"file": Path(f).name, "orig_hw": [h0, w0], "resized_hw": list(im.shape[:2]),
                    "top": p["top"], "left": p["left"], "ratio": p["ratio"][0]})
    u8 = np.stack(ims)
    x = torch.from_numpy(u8).permute(0, 3, 1, 2).float() / 255
    return x, u8, labs, geo


def make_batch(x: torch.Tensor, labs, device) -> dict:
    """The collated training batch dict the loss reads: img, cls (n,1), bboxes (n,4 normalized xywh), batch_idx (n,)."""
    cls = torch.cat([torch.from_numpy(c).view(-1, 1) for c, _ in labs])
    bb = torch.cat([torch.from_numpy(b).view(-1, 4) for _, b in labs])
    bi = torch.cat([torch.full((len(c),), float(i)) for i, (c, _) in enumerate(labs)])
    return {"img": x.to(device), "cls": cls.to(device), "bboxes": bb.to(device), "batch_idx": bi.to(device)}
