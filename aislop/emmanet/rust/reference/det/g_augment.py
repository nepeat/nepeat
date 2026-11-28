"""(f) Augmentation goldens: the train transform pipeline of det_v2 with every random draw recorded.

    python rust/reference/det/g_augment.py      -> data/tmp/det-goldens/augment/

The dataset is ultralytics' own YOLODataset (augment=True, det_v2's hyp) over the 24 copied train images in
inputs/train. Python's random and numpy's global RandomState are seeded once (SEED) and every call the augment
module makes on them is logged in order (augment.py's module globals 'random' and 'np' are swapped for logging
proxies), together with the parameters each transform derived (mosaic layout, affine matrix M, HSV gains, flips,
mixup ratio) and the image/labels after every stage. Samples 0-3: mosaic phase (epochs 1-3 of det_v2);
sample 4: mosaic + MixUp forced (p=1.0 instead of 0.05, to have one); samples 5-6: close_mosaic phase
(LetterBox + affine, epochs 4-5). In training these draws happen inside DataLoader workers whose seeds come from
the loader's generator (see dataloader_seed.json), so a Rust trainer cannot replay a training run's draws;
the goldens pin the FUNCTIONS (draw -> parameters -> pixels/labels) and the draw ORDER."""
import copy
import json
import random as _random

import numpy as np
import torch

import ultralytics.data.augment as A
from common import INPUTS, OUT, env_info, save_json, save_st, sha, v2_args

D = OUT / "augment"
SEED = 1234
LOG = []


class _Rand:
    def __getattr__(self, name):
        f = getattr(_random, name)
        if not callable(f):
            return f

        def wrap(*a, **k):
            r = f(*a, **k)
            LOG.append({"rng": "python", "fn": name, "args": [x if not isinstance(x, list) else f"list[{len(x)}]" for x in a],
                        "kw": k, "result": r})
            return r
        return wrap


class _NpRandom:
    def __getattr__(self, name):
        f = getattr(np.random, name)

        def wrap(*a, **k):
            r = f(*a, **k)
            LOG.append({"rng": "numpy", "fn": name, "args": list(a), "kw": k,
                        "result": r.tolist() if hasattr(r, "tolist") else r})
            return r
        return wrap


class _Np:
    random = _NpRandom()

    def __getattr__(self, name):
        return getattr(np, name)


A.random, A.np = _Rand(), _Np()


def boxes_xyxy(labels):
    inst = copy.deepcopy(labels["instances"])
    if inst.normalized:
        h, w = labels["img"].shape[:2]
        inst.denormalize(w, h)
    inst.convert_bbox("xyxy")
    return inst.bboxes.astype(np.float32), np.asarray(labels["cls"], np.float32).reshape(-1)


def instrument(ds, rec):
    """Wrap every stage of ds.transforms to snapshot image + boxes after it and the parameters it used."""
    top = ds.transforms.transforms
    pre = top[0].transforms                      # Compose[Mosaic, CopyPaste, RandomPerspective]
    stages = [("mosaic", pre[0]), ("copypaste", pre[1]), ("affine", pre[2]), ("mixup", top[1]), ("cutmix", top[2]),
              ("albumentations", top[3]), ("hsv", top[4]), ("flipud", top[5]), ("fliplr", top[6])]

    def snap(name, t):
        call = t.__call__

        def f(labels):
            n0 = len(LOG)
            out = call(labels)
            if rec.get("active") and name != "mosaic_inner":
                img = out["img"]
                b, c = boxes_xyxy(out) if "instances" in out else (np.zeros((0, 4), np.float32), np.zeros(0, np.float32))
                rec["stages"].append({"stage": name, "draws": list(range(n0, len(LOG))), "img_shape": list(img.shape)})
                rec["tensors"][f"{len(rec['stages']) - 1:02d}_{name}.img"] = np.array(img, copy=True)   # HSV works in place
                rec["tensors"][f"{len(rec['stages']) - 1:02d}_{name}.boxes_xyxy"] = np.array(b, copy=True)
                rec["tensors"][f"{len(rec['stages']) - 1:02d}_{name}.cls"] = np.array(c, copy=True)
            return out
        return f

    # Compose calls t(data), which looks __call__ up on the type: give each instance a traced subclass
    for name, t in stages:
        cls = type(t)
        f = snap(name, t)
        t.__class__ = type(f"Traced{cls.__name__}", (cls,), {"__call__": lambda self, labels, _f=f: _f(labels)})
    m, rp, mx = pre[0], pre[2], top[1]
    gp_m, gp_rp, gp_mx = m.get_params, rp.get_params, mx.get_params

    def m_params(labels):
        buf = list(ds.buffer)
        p = gp_m(labels)
        if rec.get("active"):
            rec["params"].setdefault("mosaic", []).append({
                "buffer": buf, "partners": [lp["im_file"].rsplit("/", 1)[-1] for lp in labels["mix_labels"]],
                "layout": [{k: v for k, v in it.items() if k != "labels_patch"} for it in p["layout"]]})
            for j, it in enumerate(p["layout"]):
                rec["tensors"][f"mosaic{len(rec['params']['mosaic']) - 1}.patch{j}.img"] = np.array(it["labels_patch"]["img"], copy=True)
        return p

    def rp_params(labels):
        p = gp_rp(labels)
        if rec.get("active"):
            rec["params"].setdefault("affine", []).append({"M": p["M"].tolist(), "M_dtype": str(p["M"].dtype),
                                                           "scale": p["scale"], "border": list(p["border"]),
                                                           "size_wh": list(p["size"]), "orig_shape": list(p["orig_shape"])})
        return p

    def mx_params(labels):
        p = gp_mx(labels)
        if rec.get("active"):
            rec["params"]["mixup_r"] = float(p["r"])
        return p

    m.get_params, rp.get_params, mx.get_params = m_params, rp_params, mx_params


def make_ds(hyp):
    from ultralytics.data.build import build_yolo_dataset
    data = {"names": {0: "animal", 1: "cat"}, "nc": 2, "channels": 3}
    return build_yolo_dataset(hyp, str(INPUTS / "train" / "images"), 16, data, mode="train", stride=32)


def sample(ds, idx, tag):
    rec = {"active": True, "stages": [], "params": {}, "tensors": {}}
    instrument(ds, rec)
    n0 = len(LOG)
    out = ds[idx]
    rec["active"] = False
    fmt = {"img": out["img"].clone(), "cls": out["cls"].reshape(-1).clone(), "bboxes_xywhn": out["bboxes"].clone()}
    t = {**{k: torch.from_numpy(v) for k, v in rec["tensors"].items()}, **{f"final.{k}": v for k, v in fmt.items()}}
    save_st(D / f"{tag}.safetensors", t)
    return {"index": idx, "file": ds.im_files[idx].rsplit("/", 1)[-1], "draws": LOG[n0:], "stages": rec["stages"],
            "params": rec["params"], "final": {"img_shape": list(out["img"].shape), "n_boxes": int(len(out["cls"])),
                                                "sha1_img": sha(out["img"])}}


def run_all():
    LOG.clear()
    _random.seed(SEED)
    np.random.seed(SEED)
    ds = make_ds(v2_args())
    for i in range(len(ds)):                       # warm the mosaic buffer the way a worker's first batches do
        ds.load_image(i)
    out = {}
    for k, idx in enumerate((0, 9, 17, 22)):
        out[f"sample{k}"] = sample(ds, idx, f"sample{k}")
    dsm = make_ds(v2_args(mixup=1.0))
    for i in range(len(dsm)):
        dsm.load_image(i)
    out["sample4"] = sample(dsm, 3, "sample4")
    ds.close_mosaic(hyp=copy.copy(ds.hyp) if hasattr(ds, "hyp") else v2_args())
    for k, idx in ((5, 1), (6, 12)):
        out[f"sample{k}"] = sample(ds, idx, f"sample{k}")
    return out


def main():
    a = run_all()
    b = run_all()
    det = {k: a[k]["final"]["sha1_img"] == b[k]["final"]["sha1_img"] and json.dumps(a[k]["draws"], default=str) ==
           json.dumps(b[k]["draws"], default=str) for k in a}
    hyp = v2_args()
    save_json(D / "summary.json", {
        "env": env_info(), "seed": SEED, "deterministic_rerun_in_process": det,
        "hyp": {k: getattr(hyp, k) for k in ("mosaic", "mixup", "cutmix", "copy_paste", "degrees", "translate", "scale",
                                             "shear", "perspective", "hsv_h", "hsv_s", "hsv_v", "fliplr", "flipud", "bgr",
                                             "close_mosaic", "imgsz")},
        "samples": a})
    print(json.dumps({"det": det, **{k: {"file": v["file"], "n_draws": len(v["draws"]),
                                         "stages": [s["stage"] for s in v["stages"]], "final": v["final"]}
                                     for k, v in a.items()}}, indent=1, default=str)[:5000])


if __name__ == "__main__":
    main()
