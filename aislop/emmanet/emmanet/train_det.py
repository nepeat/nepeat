"""Stage 1: fine-tune a COCO-pretrained YOLO on the 2-class (animal, cat) dataset.

    python -m emmanet.train_det --data data/datasets/v1/det/data.yaml [--model yolo11m.pt] [--epochs 100]

Weights land in runs/det/<name>/weights/best.pt and are copied to
data/weights/det_<name>.pt. The train/val/test image lists are rebuilt from the dataset's current
manifests (runs/det/<name>_data/, see split_lists) and home-camera frames are repeated 3x in train
(--oversample). det_v1 was trained as: --batch 16 --workers 4 close_mosaic=2 time=1.7 (9 epochs,
resumed once after a host OOM). det_v2 was fine-tuned from det_v1 on dataset v2:
--data data/datasets/v2/det/data.yaml --model data/weights/det_v1.pt --name v2 --batch 16 --workers 4
--val-workers 2 optimizer=SGD lr0=0.003 lrf=0.05 warmup_epochs=0.5 close_mosaic=2 time=1.5 (5 epochs, under a 12 GB
cgroup; with the default 8 val workers it was OOM-killed at the first val). Pick the operating conf with emmanet.eval_det --save-op on val. Defaults fit an RTX 3090 (24 GB): yolo11m @ 640,
batch 32, AMP, cosine LR, mosaic off for the last 10 epochs. Use --imgsz 960
for small cats in wide NVR frames (drop --batch to 16).

Hue jitter is kept tiny: coat colour is not the detector's business but it must
not learn that orange/calico is "not a cat" either.
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path

from . import labels as L


def split_lists(data_yaml: str, spec: str, out_dir: Path) -> str:
    """Write <out_dir>/{train,val,test}.txt + data.yaml from the dataset's CURRENT manifests.

    build_dataset --no-det can move records between splits (e.g. the outdoor-cat session fix)
    without rebuilding det/, so the det/images/<split> directories may disagree with
    manifests/<split>.jsonl. Each det image is put in the split its record has now (images whose
    record is gone are dropped), which keeps the detector off the identity val/test frames.
    spec repeats train images by source prefix, e.g. 'protect=3' (comma list). ultralytics keeps
    duplicate lines of a list file."""
    import yaml
    from collections import Counter
    from .build_dataset import uid
    reps = {}
    for part in filter(None, spec.split(",")):
        k, v = part.split("=")
        reps[k.strip()] = int(v)
    cfg = yaml.safe_load(Path(data_yaml).read_text())
    root = Path(cfg["path"])
    det_dir = Path(data_yaml).resolve().parent
    files = {}
    for sp in ("train", "val", "test"):
        for f in (root / cfg.get(sp, f"images/{sp}")).iterdir():
            files[f.stem] = f
    out_dir = out_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    cfg2 = {"path": str(root)}
    moved, seen = Counter(), set()
    for sp in ("train", "val", "test"):
        lines, extra = [], 0
        for r in L.iter_manifest(det_dir.parent / "manifests" / f"{sp}.jsonl"):
            u = uid(r)
            f = files.get(u)
            if f is None or u in seen:      # not a det record (review/unboxed) or duplicate
                continue
            seen.add(u)
            if f.parent.name != sp:
                moved[f"{f.parent.name}->{sp}"] += 1
            n = max((t for p, t in reps.items() if r.source.startswith(p)), default=1) if sp == "train" else 1
            lines += [str(f)] * n
            extra += n - 1
        (out_dir / f"{sp}.txt").write_text("\n".join(sorted(lines)) + "\n")
        cfg2[sp] = str(out_dir / f"{sp}.txt")
        print(f"[train_det] {sp}: {len(lines) - extra} images + {extra} repeats")
    cfg2["names"] = cfg["names"]
    (out_dir / "data.yaml").write_text(yaml.safe_dump(cfg2, sort_keys=False))
    print(f"[train_det] split moves vs det/ dirs: {dict(moved)}; dropped: {len(files) - len(seen)} -> {out_dir / 'data.yaml'}")
    return str(out_dir / "data.yaml")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", default=str(L.DATA_ROOT / "datasets" / "v1" / "det" / "data.yaml"))
    ap.add_argument("--model", default="yolo11m.pt", help="COCO-pretrained start point (n/s/m/l/x)")
    ap.add_argument("--name", default="v1")
    ap.add_argument("--epochs", type=int, default=100)
    ap.add_argument("--imgsz", type=int, default=640)
    ap.add_argument("--batch", type=float, default=32, help="int, or a 0-1 fraction of GPU memory")
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--val-workers", type=int, default=None,
                    help="dataloader workers for the per-epoch val (ultralytics default: 2x --workers). Each worker "
                         "holds a copy of the label cache; with 8 val + 4 train workers det_v2 hit a 12 GB cgroup cap")
    ap.add_argument("--patience", type=int, default=25)
    ap.add_argument("--cache", default="false", help="false | ram | disk")
    ap.add_argument("--device", default="0")
    ap.add_argument("--freeze", type=int, default=0, help="freeze the first N layers (small data: 10)")
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--project", default=str(L.PROJECT_DIR / "runs" / "det"))
    ap.add_argument("--oversample", default="protect=3",
                    help="repeat train images of some sources, 'prefix=times,...' ('' = none). Home-camera "
                         "frames are ~5%% of the images but are the deployment domain.")
    ap.add_argument("--no-sync-splits", action="store_true",
                    help="train on det/images/<split> as built instead of the current manifests' splits")
    ap.add_argument("extra", nargs="*", help="extra ultralytics overrides key=value")
    a = ap.parse_args(argv)

    from ultralytics import YOLO
    model_path = a.model
    if not Path(model_path).exists() and not model_path.startswith(("/", ".")):
        model_path = str(L.DATA_ROOT / "weights" / model_path)   # auto-downloaded there
    model = YOLO(model_path)
    if not a.no_sync_splits:
        a.data = split_lists(a.data, a.oversample, Path(a.project) / f"{a.name}_data")
    cache = {"false": False, "ram": "ram", "disk": "disk"}[a.cache]
    batch = int(a.batch) if a.batch >= 1 else a.batch
    overrides = dict(
        data=a.data, epochs=a.epochs, imgsz=a.imgsz, batch=batch, workers=a.workers, device=a.device,
        project=a.project, name=a.name, exist_ok=True, patience=a.patience, cache=cache,
        amp=True, cos_lr=True, close_mosaic=10, optimizer="auto", seed=0, deterministic=False,
        hsv_h=0.005, hsv_s=0.5, hsv_v=0.4, degrees=5.0, translate=0.1, scale=0.5, fliplr=0.5,
        mosaic=1.0, mixup=0.05, copy_paste=0.0, freeze=a.freeze or None, plots=True, resume=a.resume,
    )
    for kv in a.extra:
        k, v = kv.split("=", 1)
        try:
            v = json.loads(v)
        except json.JSONDecodeError:
            pass
        overrides[k] = v
    trainer = None
    if a.val_workers is not None:
        from ultralytics.models.yolo.detect import DetectionTrainer

        class _Trainer(DetectionTrainer):
            def get_dataloader(self, dataset_path, batch_size=16, rank=0, mode="train"):
                if mode == "train":
                    return super().get_dataloader(dataset_path, batch_size, rank, mode)
                w = self.args.workers
                self.args.workers = max(a.val_workers // 2, 0)   # ultralytics doubles it for val
                try:
                    return super().get_dataloader(dataset_path, batch_size, rank, mode)
                finally:
                    self.args.workers = w
        trainer = _Trainer
    model.train(trainer=trainer, **overrides)
    best = Path(a.project) / a.name / "weights" / "best.pt"
    if best.exists():
        dst = L.DATA_ROOT / "weights" / f"det_{a.name}.pt"
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(best, dst)
        print(f"[train_det] best weights: {best} -> {dst}")
        # quick held-out numbers (the full report is emmanet.evaluate)
        m = YOLO(str(best))
        res = m.val(data=a.data, split="test", imgsz=a.imgsz, batch=16, device=a.device, workers=min(a.workers, 4),
                    project=a.project, name=f"{a.name}_test", exist_ok=True, plots=True)
        names = res.names
        per = {names[int(c)]: {"mAP50": float(res.box.ap50[i]), "mAP50-95": float(res.box.ap[i])}
               for i, c in enumerate(res.box.ap_class_index)}
        out = {"test_mAP50": float(res.box.map50), "test_mAP50-95": float(res.box.map), "per_class": per}
        (Path(a.project) / a.name / "test_metrics.json").write_text(json.dumps(out, indent=1))
        print(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
