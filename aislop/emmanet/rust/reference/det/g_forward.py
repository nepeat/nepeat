"""(a) Model forward goldens: det_v2.pt and COCO yolo11m.pt, TRAIN and EVAL mode, two fixed letterboxed batches.

    python rust/reference/det/g_forward.py      -> data/tmp/det-goldens/forward/

fp32, TF32 off, deterministic cuDNN (common.exact_mode). The model is built the way the trainer builds it
(common.trainer_model: DetectionModel(yaml, nc) + fp32 weights), not the fused inference model."""
import copy
import json

import torch

from common import (COCO, DET_V2, INPUTS, NAMED_BN, OUT, env_info, exact_mode, letterbox_batch, param_table, save_json,
                    save_st, sha, trainer_model, v2_args)

D = OUT / "forward"


def bn_state(model) -> dict:
    out = {}
    for n, m in model.named_modules():
        if isinstance(m, torch.nn.BatchNorm2d):
            for k in ("weight", "bias", "running_mean", "running_var"):
                out[f"{n}.{k}"] = getattr(m, k).detach().float()
            out[f"{n}.num_batches_tracked"] = m.num_batches_tracked.detach()
    return out


def run(model, x, train: bool, amp: bool = False):
    m = copy.deepcopy(model)
    m.train(train)
    with torch.no_grad(), torch.autocast("cuda", enabled=amp):
        o = m(x)
    return m, o


def main():
    dev = exact_mode()
    man = json.loads((INPUTS / "manifest.json").read_text())
    batches = {"a384x640": letterbox_batch(man["batch_a"], (384, 640)), "b640x640": letterbox_batch(man["batch_b"], (640, 640))}
    summary = {"env": env_info(), "batches": {}, "models": {}}
    for bn, (x, u8, labs, geo) in batches.items():
        save_st(D / f"input_{bn}.safetensors", {"img": x, "img_u8_rgb_bhwc": torch.from_numpy(u8)},
                {"geometry": geo})
        summary["batches"][bn] = {"shape": list(x.shape), "files": [g["file"] for g in geo], "geometry": geo,
                                  "sha1_float": sha(x)}
    for tag, path, nc in (("det_v2", DET_V2, 2), ("coco_yolo11m", COCO, 80)):
        model = trainer_model(path, dev, nc=nc, args=v2_args())
        model.eval()
        ms = {"params": param_table(model), "bn": {"eps": 1e-3, "momentum": 0.03, "count": sum(
            isinstance(m, torch.nn.BatchNorm2d) for m in model.modules())}, "strides": model.stride.tolist(),
              "reg_max": model.model[-1].reg_max, "nc": nc, "outputs": {}}
        save_st(D / f"{tag}_bn_buffers.safetensors", bn_state(model))
        for bn, (x, _, _, _) in batches.items():
            x = x.to(dev)
            t = {}
            # EVAL: (y, preds): y = cat(dist2bbox(DFL(boxes)) * stride as xywh, sigmoid(scores)) over the 3 levels
            _, (y, p) = run(model, x, train=False)
            t["eval.y"], t["eval.boxes"], t["eval.scores"] = y, p["boxes"], p["scores"]
            for i, f in enumerate(p["feats"]):
                t[f"eval.feat{i}"] = f
            _, (y2, _) = run(model, x, train=False)
            det_eval = sha(y) == sha(y2)
            # TRAIN: dict(boxes (B,64,A) raw DFL logits, scores (B,nc,A) raw logits, feats); BN uses batch statistics
            m_tr, o = run(model, x, train=True)
            t["train.boxes"], t["train.scores"] = o["boxes"], o["scores"]
            for i, f in enumerate(o["feats"]):
                t[f"train.feat{i}"] = f
            _, o2 = run(model, x, train=True)
            det_train = sha(o["boxes"]) == sha(o2["boxes"]) and sha(o["scores"]) == sha(o2["scores"])
            # running stats after ONE train-mode forward from the checkpoint's stats (momentum 0.03, unbiased var)
            bs = bn_state(m_tr)
            for k in NAMED_BN:
                t[f"train.after1.{k}.running_mean"] = bs[f"{k}.running_mean"]
                t[f"train.after1.{k}.running_var"] = bs[f"{k}.running_var"]
            # AMP (fp16 autocast, as the trainer's forward) for the tolerance scale only
            _, (ya, _) = run(model, x, train=False, amp=True)
            _, oa = run(model, x, train=True, amp=True)
            save_st(D / f"{tag}_{bn}.safetensors", t)
            ms["outputs"][bn] = {
                "eval_y": list(y.shape), "train_boxes": list(o["boxes"].shape), "train_scores": list(o["scores"].shape),
                "feats": [list(f.shape) for f in p["feats"]],
                "deterministic_rerun": {"eval": det_eval, "train": det_train},
                "amp_vs_fp32_max_abs": {"eval_y_boxes": float((ya.float() - y)[:, :4].abs().max()),
                                        "eval_y_scores": float((ya.float() - y)[:, 4:].abs().max()),
                                        "train_scores_logits": float((oa["scores"].float() - o["scores"]).abs().max()),
                                        "train_boxes_logits": float((oa["boxes"].float() - o["boxes"]).abs().max())},
                "sha1": {k: sha(v) for k, v in t.items()}}
            if tag == "det_v2" and bn == "a384x640":
                # CPU fp32 vs CUDA fp32 (information only: the size of a pure backend difference)
                mc = copy.deepcopy(model).cpu().eval()
                with torch.no_grad():
                    yc, _ = mc(x.cpu())
                ms["outputs"][bn]["cpu_vs_cuda_eval_y_max_abs"] = {
                    "boxes": float((yc - y.cpu())[:, :4].abs().max()), "scores": float((yc - y.cpu())[:, 4:].abs().max())}
                # every layer's EVAL output for image 0, to debug a Rust model layer by layer
                outs, hooks = {}, []
                for i, layer in enumerate(model.model[:-1]):
                    hooks.append(layer.register_forward_hook(lambda mod, inp, out, i=i: outs.__setitem__(f"layer{i:02d}", out)))
                with torch.no_grad():
                    model.eval()(x[:1])
                for h in hooks:
                    h.remove()
                save_st(D / f"{tag}_{bn}_layers_img0.safetensors", outs)
                ms["layers_img0"] = {k: list(v.shape) for k, v in outs.items()}
        summary["models"][tag] = ms
        save_json(D / f"{tag}_params.json", ms.pop("params"))
    save_json(D / "summary.json", summary)
    print(json.dumps({k: v["outputs"] for k, v in summary["models"].items()}, indent=1)[:4000])


if __name__ == "__main__":
    main()
