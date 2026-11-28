"""Golden fixtures for the Rust/ONNX runtime, produced by the PYTHON pipeline (emmanet.infer, as the live
debug feed runs it: det_v2 conf from det_v2.json, id_v2b, --highlight with SAM 2.1 base).

    nix develop --accept-flake-config .#onnx -c python -m emmanet.make_fixtures [--out data/onnx/fixtures]

Stills (>= 40: the held-out photos in runs/det/heldout/photos + NVR frames picked from
data/manifests/curated_v2/protect.jsonl per bucket, fixed seed), one directory each:
    fixtures/frames/<NN>_<bucket>/
        input.png            the BGR frame infer.py saw (cv2.imread), lossless
        det_input.png        the letterboxed detector input (uint8, before /255), lossless
        sam_input.png        the 1024x1024 SAM input (uint8, before mean/std), only when a cat was scored
        crop_<i>.png         identity crop of det i after the 224x224 PIL bicubic resize (before mean/std)
        mask_<i>.png         SAM mask of det i (0/255, frame size); absent = no mask (dropped or not a cat)
        annotated.png        what infer.py writes for the image (paint + draw), lossless
        frame.json           detections (infer.py's JSON) + unrounded boxes/scores, SAM iou scores, sources
Clip: fixtures/clip/
        clip.mp4             10 s stream-copied cut of one Tapo clip (no re-encode)
        detections.jsonl     infer.py's per-frame JSON (track ids, smoothed scores, labels)
        frames.jsonl         per frame: unrounded boxes + raw scores + SAM iou scores, mask files
        masks/<frame>_<i>.png  every SAM mask
        f<frame>_input.png / f<frame>_annotated.png   decoded input and annotated output at a few timestamps
fixtures/index.json lists everything.

The capture hooks wrap functions (build_dataset.crop_box, train_id.score_pils, Highlighter.paint/its SAM
predict, infer.draw) without changing what they compute.
"""
from __future__ import annotations

import argparse
import collections
import json
import random
import subprocess
import shutil
import sys
from pathlib import Path

import cv2
import numpy as np

from . import labels as L
from . import infer as I
from . import local_site as site

BUCKETS = {"tapo_close": 5, "tapo_far": 5, "night_ir": 6, "indoor_day": 5, "outdoor_black_cat": 5,
           "outdoor_other_cat": 2, "outdoor_animal": 3, "empty": 4, "multi_box": 4, "lookalike_cat": 5}
CLIP = f"raw/protect/clips/{site.EMMA_SLUG}/{site.FIXTURE_CLIP_EVENT}.mp4"   # data/site.json


def select_frames(seed: int = 1234) -> list[dict]:
    rows = [json.loads(x) for x in open(L.DATA_ROOT / "manifests/curated_v2/protect.jsonl")]
    rng = random.Random(seed)

    def m(r):
        return r.get("meta", {})

    def short(r):
        return max(m(r).get("box_short") or [0])

    tapo = lambda r: m(r).get("camera", "") == site.EMMA_CAMERA
    pools = {
        "tapo_close": [r for r in rows if tapo(r) and r["label"] == "emma" and not m(r).get("ir") and short(r) >= 400],
        "tapo_far": [r for r in rows if tapo(r) and r["label"] == "emma" and 0 < short(r) < 140],
        "night_ir": [r for r in rows if m(r).get("ir") and r["label"] == "emma"],
        "indoor_day": [r for r in rows if not tapo(r) and m(r).get("location") == "indoor" and r["label"] == "emma"
                       and not m(r).get("ir")],
        "outdoor_black_cat": [r for r in rows if "outdoor_cat:black" in r.get("group", "")],
        "outdoor_other_cat": [r for r in rows if "outdoor_cat:" in r.get("group", "") and "black" not in r.get("group", "")],
        "outdoor_animal": [r for r in rows if r["label"] == "animal"],
        "empty": [r for r in rows if r["label"] == "background"],
        "multi_box": [r for r in rows if len(r.get("boxes") or []) >= 2],
    }
    # v2 test-split look-alike cats (public photos), so the yellow 'unsure' path is covered
    crops = L.DATA_ROOT / "datasets/v2/id/crops.jsonl"
    look = {}
    for x in open(crops):
        c = json.loads(x)
        if c.get("split") == "test" and c.get("lookalike_tier") in ("strong", "near") and c.get("src_path"):
            look.setdefault(c["src_path"], {"path": c["src_path"], "label": "cat", "meta": {"clip_id": c["src_path"]}})
    pools["lookalike_cat"] = [look[k] for k in sorted(look)]
    out, seen = [], set()
    for k, pool in pools.items():
        by = collections.defaultdict(list)
        for r in pool:
            by[m(r).get("clip_id") or r["path"]].append(r)
        keys = sorted(by)
        rng.shuffle(keys)
        n = 0
        for g in keys:
            if n >= BUCKETS[k]:
                break
            r = rng.choice(by[g])
            if r["path"] in seen:
                continue
            seen.add(r["path"])
            n += 1
            out.append({"bucket": k, "path": str(L.DATA_ROOT / r["path"]), "camera": m(r).get("camera"),
                        "ir": m(r).get("ir"), "manifest_label": r["label"]})
    for p in sorted((L.PROJECT_DIR / "runs/det/heldout/photos").iterdir()):
        out.append({"bucket": "heldout_photo", "path": str(p), "camera": None, "ir": None, "manifest_label": None})
    return out


class Capture:
    """Records crops (unrounded box + PIL crop), raw identity scores and SAM results while infer runs."""

    def __init__(self, pipe: I.Pipeline, hl: I.Highlighter):
        from . import build_dataset, train_id
        self.crops, self.scores, self.sam = [], [], []
        orig_crop, orig_score = build_dataset.crop_box, train_id.score_pils

        def crop_box(img, xyxy, *a, **k):
            c = orig_crop(img, xyxy, *a, **k)
            self.crops.append((list(map(float, xyxy)), c))
            return c

        def score_pils(*a, **k):
            s = orig_score(*a, **k)
            self.scores.extend(float(v) for v in s)
            return s

        build_dataset.crop_box, train_id.score_pils = crop_box, score_pils
        orig_predict = hl.model.predict

        def predict(frame, bboxes=None, **k):
            res = orig_predict(frame, bboxes=bboxes, **k)
            r = res[0]
            self.sam.append({"bboxes": [list(map(float, b)) for b in bboxes],
                             "kept": r.boxes.cls.int().tolist() if r.boxes is not None else [],
                             "iou": r.boxes.conf.tolist() if r.boxes is not None else [],
                             "masks": None if r.masks is None else r.masks.data.cpu().numpy().astype(bool)})
            return res

        hl.model.predict = predict

    def reset(self):
        self.crops, self.scores, self.sam = [], [], []


def letterbox_det(fr: np.ndarray, imgsz=640) -> np.ndarray:
    from ultralytics.data.augment import LetterBox
    return LetterBox((imgsz, imgsz), auto=True, stride=32)(image=fr)


def letterbox_sam(fr: np.ndarray, size=1024) -> np.ndarray:
    from ultralytics.data.augment import LetterBox
    return LetterBox((size, size), auto=False, center=False)(image=fr)


def crop_224(pil, size):
    from PIL import Image
    return pil.convert("RGB").resize((size, size), Image.BICUBIC)


def save_rgb_png(path: Path, pil):
    cv2.imwrite(str(path), np.asarray(pil)[:, :, ::-1])


def frame_record(cap: Capture, dets: list[dict], fr, fdir: Path, prefix: str, mask_dir: Path, id_size: int,
                 extras: bool = True) -> dict:
    """Pair the captured crops/scores/SAM output with dets and write the PNGs."""
    cat_idx = [i for i, d in enumerate(dets) if d["det_class"] == "cat"]
    assert len(cat_idx) == len(cap.crops) == len(cap.scores), (len(cat_idx), len(cap.crops), len(cap.scores))
    rec = {"dets": []}
    for i, d in enumerate(dets):
        rec["dets"].append({"i": i, "det_class": d["det_class"], "xyxy": d["xyxy"], "xyxy_unrounded": None,
                            "emma_score_raw": None, "crop_rect": None, "sam_iou": None, "mask": None})
    for j, i in enumerate(cat_idx):
        xy, c = cap.crops[j]
        rec["dets"][i]["xyxy_unrounded"] = xy
        rec["dets"][i]["emma_score_raw"] = cap.scores[j]
        from .train_id import crop_rect
        rec["dets"][i]["crop_rect"] = list(crop_rect(xy, fr.shape[1], fr.shape[0]))
        if extras:
            save_rgb_png(fdir / f"{prefix}crop_{i}.png", crop_224(c, id_size))
    if cap.sam:
        s = cap.sam[-1]
        scored = [i for i, d in enumerate(dets) if d.get("emma_score") is not None]
        for k, (pi, iou) in enumerate(zip(s["kept"], s["iou"])):
            i = scored[pi]
            rec["dets"][i]["sam_iou"] = round(float(iou), 5)
            name = f"{prefix}{i}.png" if not extras else f"mask_{i}.png"
            cv2.imwrite(str(mask_dir / name), s["masks"][k].astype(np.uint8) * 255)
            rec["dets"][i]["mask"] = str((mask_dir / name).relative_to(fdir.parent if extras else mask_dir.parent))
        rec["sam_prompted"] = scored
        rec["sam_dropped"] = [scored[pi] for pi in range(len(scored)) if pi not in s["kept"]]
    return rec


def run_stills(pipe, hl, cap, frames, out: Path, id_size: int) -> list[dict]:
    index = []
    for n, f in enumerate(frames):
        fr = cv2.imread(f["path"])
        if fr is None:
            print(f"[fixtures] unreadable {f['path']}", file=sys.stderr)
            continue
        name = f"{n:02d}_{f['bucket']}"
        fdir = out / "frames" / name
        fdir.mkdir(parents=True, exist_ok=True)
        cv2.imwrite(str(fdir / "input.png"), fr)
        fr = cv2.imread(str(fdir / "input.png"))        # the pipeline sees exactly the PNG's pixels
        cap.reset()
        dets = pipe.predict_frames([fr])[0]
        cv2.imwrite(str(fdir / "det_input.png"), letterbox_det(fr, pipe.imgsz))
        painted = hl.paint(fr, dets)
        if cap.sam:
            cv2.imwrite(str(fdir / "sam_input.png"), letterbox_sam(fr))
        cv2.imwrite(str(fdir / "annotated.png"), I.draw(painted, dets))
        rec = frame_record(cap, dets, fr, fdir, "", fdir, id_size)
        for r in rec["dets"]:
            if r["mask"]:
                r["mask"] = Path(r["mask"]).name
        js = {"source": f["path"], "bucket": f["bucket"], "camera": f["camera"], "ir": f["ir"],
              "manifest_label": f["manifest_label"], "width": fr.shape[1], "height": fr.shape[0],
              "detections": dets, **rec}
        (fdir / "frame.json").write_text(json.dumps(js, indent=1) + "\n")
        index.append({"dir": f"frames/{name}", "bucket": f["bucket"], "n_dets": len(dets),
                      "labels": [d["label"] for d in dets]})
        print(f"[fixtures] {name}: {[(d['label'], d['emma_score']) for d in dets]}", file=sys.stderr)
    return index


def run_clip(pipe, hl, cap, src: Path, out: Path, id_size: int, seconds: float, smooth: int, n_keep: int = 8) -> dict:
    cdir = out / "clip"
    if cdir.exists():
        shutil.rmtree(cdir)
    (cdir / "masks").mkdir(parents=True)
    clip = cdir / "clip.mp4"
    subprocess.run([shutil.which("ffmpeg") or "ffmpeg", "-loglevel", "error", "-y", "-i", str(src), "-t", str(seconds),
                    "-c", "copy", "-an", str(clip)], check=True)
    cv = cv2.VideoCapture(str(clip))
    total = int(cv.get(cv2.CAP_PROP_FRAME_COUNT))
    cv.release()
    keep = set(np.linspace(0, max(total - 1, 0), n_keep).round().astype(int).tolist())
    per, inputs = [], {}
    orig_paint, orig_draw = hl.paint, I.draw
    state = {"k": 0, "pending": None}

    def paint(fr, dets):
        k = state["k"]
        cap.reset_sam = None
        cap.sam = []
        res = orig_paint(fr, dets)
        state["pending"] = (k, fr, dets)
        return res

    def draw(img, dets):
        k, fr, d0 = state["pending"]
        res = orig_draw(img, dets)
        if k in keep:
            cv2.imwrite(str(cdir / f"f{k:04d}_input.png"), fr)
            cv2.imwrite(str(cdir / f"f{k:04d}_annotated.png"), res)
        inputs[k] = fr if k in keep else None
        per.append((k, dets, list(cap.sam)))
        state["k"] += 1
        return res

    hl.paint, I.draw = paint, draw
    cap.reset()
    crops_all, scores_all = [], []
    # identity crops/scores are captured per predict_frames batch; keep a running list keyed by frame order
    orig_pf = pipe.predict_frames

    def predict_frames(frames):
        cap.crops, cap.scores = [], []
        res = orig_pf(frames)
        it_c, it_s = iter(cap.crops), iter(cap.scores)
        for dets in res:
            crops_all.append([next(it_c) for d in dets if d["det_class"] == "cat"])
            scores_all.append([next(it_s) for d in dets if d["det_class"] == "cat"])
        return res

    pipe.predict_frames = predict_frames
    try:
        with open(cdir / "detections.jsonl", "w") as jf:
            dst, n = I.run_video(pipe, clip, cdir, jf, stride=1, smooth=smooth, highlighter=hl)
    finally:
        hl.paint, I.draw, pipe.predict_frames = orig_paint, orig_draw, orig_pf
    shutil.move(dst, cdir / "python_annotated.mp4")
    lines = [json.loads(x) for x in open(cdir / "detections.jsonl")]
    with open(cdir / "frames.jsonl", "w") as ff:
        for (k, dets, sam), line, crops, scores in zip(per, lines, crops_all, scores_all):
            cap.crops, cap.scores, cap.sam = crops, scores, sam
            fr_h, fr_w = line["height"], line["width"]
            dummy = np.zeros((fr_h, fr_w, 3), np.uint8)
            rec = frame_record(cap, line["detections"], dummy, cdir / "masks", f"{k:04d}_", cdir / "masks", id_size,
                               extras=False)
            ff.write(json.dumps({"frame": line["frame"], "k": k, **rec}) + "\n")
    return {"clip": "clip/clip.mp4", "source": str(src), "seconds": seconds, "frames": n,
            "kept_frames": sorted(keep), "smooth": smooth}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(L.DATA_ROOT / "onnx" / "fixtures"))
    ap.add_argument("--det", default=str(L.DATA_ROOT / "weights" / "det_v2.pt"))
    ap.add_argument("--id", dest="id_w", default=str(L.DATA_ROOT / "weights" / "id_v2b.pt"))
    ap.add_argument("--seg", default=str(L.DATA_ROOT / "weights" / "sam2.1_b.pt"))
    ap.add_argument("--clip", default=str(L.DATA_ROOT / CLIP))
    ap.add_argument("--seconds", type=float, default=10.0)
    ap.add_argument("--skip", default="", help="comma list: stills,clip")
    a = ap.parse_args(argv)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    op = I.det_operating_point(a.det)
    pipe = I.Pipeline(a.det, a.id_w, device="0", conf=op.get("conf", 0.25), imgsz=op.get("imgsz", 640))
    hl = I.Highlighter(a.seg, "0")
    cap = Capture(pipe, hl)
    id_size = int(pipe.id_meta["cfg"]["img_size"])
    idx_p = out / "index.json"
    index = json.loads(idx_p.read_text()) if idx_p.exists() else {}
    index.update({"made_by": "python -m emmanet.make_fixtures (python pipeline = emmanet.infer)",
                  "det": a.det, "id": a.id_w, "seg": a.seg, "conf": pipe.conf, "imgsz": pipe.imgsz,
                  "emma_threshold": pipe.emma_threshold, "png_note": "PNGs are ordinary colour images (cv2 wrote BGR arrays); any PNG reader gives RGB"})
    skip = set(a.skip.split(","))
    if "stills" not in skip:
        if (out / "frames").exists():
            shutil.rmtree(out / "frames")
        index["frames"] = run_stills(pipe, hl, cap, select_frames(), out, id_size)
    if "clip" not in skip:
        index["clip"] = run_clip(pipe, hl, cap, Path(a.clip), out, id_size, a.seconds, smooth=15)
    idx_p.write_text(json.dumps(index, indent=1) + "\n")
    print(json.dumps({"frames": len(index.get("frames", [])), "clip": index.get("clip", {}).get("frames")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
