"""Pseudo-label cat/animal boxes on unboxed manifest records with a strong COCO detector.

    python -m emmanet.autolabel data/manifests/emma_pet.jsonl [more.jsonl ...]

For each input manifest writes data/manifests/auto/<stem>.jsonl (same records,
now with "boxes", box_source="auto", width/height and a "review" flag list) plus
contact sheets under data/review/<stem>/ and a summary.json there.

Videos (kind="video") are expanded into frames under data/frames/ (kind="frame",
same group as the video) before labelling.

Review flags (comma separated in "review"):
    no_animal     label says emma/cat/animal but nothing confident was found
    multi_cat     emma image with >1 cat: boxes kept as "cat" (usable for the
                  detector, not for identity crops)
    class_swap    emma/cat image where the teacher saw no cat but another
                  animal/teddy bear (often a cat misclassified); box relabelled
    uncertain     detections between --det-conf and --keep-conf exist (a
                  possible missed animal: unsafe as an exhaustive det label)
    background_has_animal   label=background but an animal was detected
    relabel_cat   label=animal image where a cat was found (label raised to cat)
Resumable: records already in the output are skipped unless --redo.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

from . import labels as L

TEDDY = 77
REVIEW_FLAGS = ("no_animal", "multi_cat", "class_swap", "uncertain", "background_has_animal", "relabel_cat")
COLORS = {"emma": (255, 0, 200), "cat": (255, 150, 0), "animal": (0, 200, 0), "low": (128, 128, 128)}


# ---------------------------------------------------------------- video frames
def extract_frames(video: Path, out_dir: Path, fps: float = 1.0, max_frames: int = 300,
                   min_diff: float = 6.0) -> list[tuple[Path, float, int, int]]:
    """Sample frames at 'fps', skipping near-identical consecutive ones (static NVR scenes).

    Returns [(jpg path, t seconds, width, height)]. Idempotent: existing jpgs are reused.
    """
    import cv2
    import numpy as np
    out_dir.mkdir(parents=True, exist_ok=True)
    done = out_dir / "frames.json"
    if done.exists():
        return [(out_dir / p, t, w, h) for p, t, w, h in json.loads(done.read_text())]
    cap = cv2.VideoCapture(str(video))
    if not cap.isOpened():
        raise RuntimeError(f"cannot open video {video}")
    vfps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    step = max(1, int(round(vfps / fps)))
    out, last, idx = [], None, 0
    while len(out) < max_frames:
        ok = cap.grab()
        if not ok:
            break
        if idx % step == 0:
            ok, frame = cap.retrieve()
            if not ok:
                break
            small = cv2.resize(cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY), (64, 36)).astype(np.float32)
            if last is None or float(np.abs(small - last).mean()) >= min_diff:
                t = idx / vfps
                name = f"t{t:08.2f}.jpg"
                cv2.imwrite(str(out_dir / name), frame, [cv2.IMWRITE_JPEG_QUALITY, 92])
                out.append((name, round(t, 3), frame.shape[1], frame.shape[0]))
                last = small
        idx += 1
    cap.release()
    done.write_text(json.dumps(out))
    return [(out_dir / p, t, w, h) for p, t, w, h in out]


def expand_videos(records: list[L.Record], fps: float, max_frames: int) -> list[L.Record]:
    out = []
    for r in records:
        if r.kind != "video" and Path(r.path).suffix.lower() not in L.VIDEO_EXTS:
            out.append(r)
            continue
        src = r.abspath
        key = hashlib.sha1(r.path.encode()).hexdigest()[:8]
        fdir = L.DATA_ROOT / "frames" / r.source.replace("/", "_") / f"{src.stem}_{key}"
        try:
            frames = extract_frames(src, fdir, fps=fps, max_frames=max_frames)
        except Exception as e:  # noqa: BLE001
            print(f"[autolabel] video {r.path}: {e}", file=sys.stderr)
            continue
        for fp, t, w, h in frames:
            out.append(L.Record(path=L.rel_to_data(fp), source=r.source, label=r.label, kind="frame",
                                group=r.group_key, width=w, height=h, t=t, parent=r.path,
                                lookalike=r.lookalike, breed=r.breed, coat=r.coat, meta=dict(r.meta)))
    return out


# ---------------------------------------------------------------- labelling rules
def _inter(a, b) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return max(0.0, w) * max(0.0, h)


def _area(a) -> float:
    return max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])


def containment(a, b) -> float:
    """Intersection over the smaller box (1.0 = one box inside the other)."""
    return _inter(a, b) / max(1e-6, min(_area(a), _area(b)))


def suppress_fragments(dets, thr: float = 0.6):
    """Drop detections mostly inside a larger animal detection (head/body fragments
    of one cat). Plain NMS keeps these because their IoU is low."""
    keep = []
    for d in sorted(dets, key=lambda d: -_area(d[0])):
        if all(containment(d[0], k[0]) < thr for k in keep):
            keep.append(d)
    return keep


def assign(rec: L.Record, dets: list[tuple[list[float], int, float]], keep_conf: float) -> L.Record:
    """Turn raw teacher detections [(xyxy, coco_cls, conf)] into tier boxes + review flags."""
    flags = []
    strong = suppress_fragments([d for d in dets if d[2] >= keep_conf])
    # a weak detection overlapping a kept box is a duplicate, not a missed animal
    weak = [d for d in dets if d[2] < keep_conf and d[1] != TEDDY
            and all(containment(d[0], s[0]) < 0.3 for s in strong)]
    cats = [d for d in strong if d[1] == L.COCO_CAT_ID]
    others = [d for d in strong if d[1] in L.COCO_ANIMALS and d[1] != L.COCO_CAT_ID]
    teddies = [d for d in strong if d[1] == TEDDY]
    label = rec.label
    boxes: list[L.Box] = []

    def mk(d, lab):
        return L.Box(list(d[0]), lab, d[2], "teddy bear" if d[1] == TEDDY else L.COCO_ANIMALS[d[1]])

    if label in (L.EMMA, L.CAT) and not cats and (others or teddies):
        # the teacher often calls a curled-up / odd-angle cat a dog or teddy bear
        swap = sorted(others + teddies, key=lambda d: -d[2])
        cats, others = [swap[0]], [d for d in others if d is not swap[0]]
        flags.append("class_swap")
    if label == L.EMMA:
        if len(cats) == 1:
            boxes.append(mk(cats[0], L.EMMA))
        else:
            boxes += [mk(d, L.CAT) for d in cats]
            if len(cats) > 1:
                flags.append("multi_cat")
        boxes += [mk(d, L.ANIMAL) for d in others]
    elif label in (L.CAT, L.ANIMAL, L.BACKGROUND):
        boxes += [mk(d, L.CAT) for d in cats]
        boxes += [mk(d, L.ANIMAL) for d in others]
        if label == L.ANIMAL and cats:
            label = L.CAT
            flags.append("relabel_cat")
        if label == L.BACKGROUND and boxes:
            flags.append("background_has_animal")
            label = L.most_specific(b.label for b in boxes)
    if not boxes and rec.label != L.BACKGROUND:
        flags.append("no_animal")
    if weak:
        flags.append("uncertain")
    rec.label = label
    rec.boxes = boxes
    rec.box_source = "auto"
    old = [f for f in (rec.review or "").split(",") if f and f not in REVIEW_FLAGS]
    rec.review = ",".join(old + flags) or None
    rec.meta["auto_weak"] = len(weak)
    return rec


def status_of(rec: L.Record) -> str:
    flags = (rec.review or "").split(",")
    for f in ("no_animal", "class_swap", "multi_cat", "background_has_animal", "relabel_cat", "uncertain"):
        if f in flags:
            return f
    return "ok"


# ---------------------------------------------------------------- contact sheets
def _font(size: int):
    from PIL import ImageFont
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # old Pillow
        return ImageFont.load_default()


def draw_boxes(img, boxes, extra=None, scale: float = 1.0):
    """Draw tier boxes on a PIL image in place. boxes: list of (xyxy, label, text);
    xyxy is multiplied by 'scale' (draw on a thumbnail of the original)."""
    from PIL import ImageDraw
    d = ImageDraw.Draw(img)
    lw = max(2, round(max(img.size) / 400))
    font = _font(max(11, round(max(img.size) / 45)))
    for xyxy, lab, text in boxes:
        xyxy = [v * scale for v in xyxy]
        c = COLORS.get(lab, (255, 255, 255))
        d.rectangle(xyxy, outline=c, width=lw)
        tb = d.textbbox((0, 0), text, font=font)
        th = tb[3] - tb[1] + 4
        tx, ty = xyxy[0], xyxy[1] - th if xyxy[1] >= th else xyxy[1]
        d.rectangle([tx, ty, tx + tb[2] - tb[0] + 6, ty + th], fill=c)
        d.text((tx + 3, ty + 1 - tb[1]), text, fill=(0, 0, 0), font=font)
    if extra:
        d.text((4, 4), extra, fill=(255, 255, 0), font=font)
    return img


def contact_sheets(recs: list[L.Record], out_prefix: Path, tile: int = 320, cols: int = 6, rows: int = 5,
                   max_sheets: int = 4) -> list[Path]:
    from PIL import Image, ImageDraw
    per = cols * rows
    out = []
    for s in range(min(max_sheets, math.ceil(len(recs) / per))):
        n = len(recs[s * per:(s + 1) * per])
        sheet = Image.new("RGB", (cols * tile, math.ceil(n / cols) * (tile + 16)), (30, 30, 30))
        dr = ImageDraw.Draw(sheet)
        for i, r in enumerate(recs[s * per:(s + 1) * per]):
            try:
                im = L.open_image(r.abspath)
            except Exception:  # noqa: BLE001
                continue
            s0 = im.width
            im.thumbnail((tile, tile))
            draw_boxes(im, [(b.xyxy, b.label, f"{b.label} {b.conf:.2f}" if b.conf is not None else b.label)
                            for b in (r.boxes or [])], scale=im.width / s0)
            x, y = (i % cols) * tile, (i // cols) * (tile + 16)
            sheet.paste(im, (x + (tile - im.width) // 2, y + (tile - im.height) // 2))
            dr.text((x + 2, y + tile + 2), Path(r.path).name[:44], fill=(220, 220, 220))
        p = Path(f"{out_prefix}_{s:02d}.jpg")
        p.parent.mkdir(parents=True, exist_ok=True)
        sheet.save(p, quality=85)
        out.append(p)
    return out


# ---------------------------------------------------------------- main
def run(manifest: Path, args) -> dict:
    from ultralytics import YOLO
    stem = manifest.stem
    out_path = Path(args.out_dir) / f"{stem}.jsonl"
    review_dir = Path(args.review_dir) / stem
    recs = list(L.iter_manifest(manifest))
    recs = expand_videos(recs, args.fps, args.max_frames)
    done: dict[str, L.Record] = {}
    if out_path.exists() and not args.redo:
        for r in L.iter_manifest(out_path):
            done[r.path] = r
    todo = [r for r in recs if r.path not in done and (r.boxes is None or args.redo_boxed)]
    passthrough = [r for r in recs if r.path not in done and not (r.boxes is None or args.redo_boxed)]
    if args.limit:
        todo = todo[:args.limit]
    print(f"[autolabel] {manifest}: {len(recs)} records, {len(done)} already done, "
          f"{len(todo)} to label, {len(passthrough)} already boxed", file=sys.stderr)
    model = YOLO(args.model)
    classes = sorted(set(L.COCO_ANIMALS) | {TEDDY})
    t0 = time.time()
    for i in range(0, len(todo), args.batch):
        chunk = [r for r in todo[i:i + args.batch] if r.abspath.exists()]
        missing = [r for r in todo[i:i + args.batch] if not r.abspath.exists()]
        for r in missing:
            print(f"[autolabel] missing file {r.path}", file=sys.stderr)
        if not chunk:
            continue
        results = model.predict([str(r.abspath) for r in chunk], imgsz=args.imgsz, conf=args.det_conf,
                                classes=classes, device=args.device, half=True, augment=args.tta, iou=0.5,
                                verbose=False, max_det=50)
        for r, res in zip(chunk, results):
            h, w = res.orig_shape
            r.width, r.height = int(w), int(h)
            dets = [(list(map(float, xy)), int(c), float(s)) for xy, c, s in
                    zip(res.boxes.xyxy.tolist(), res.boxes.cls.tolist(), res.boxes.conf.tolist())]
            done[r.path] = assign(r, dets, args.keep_conf)
        if (i // args.batch) % 20 == 0:
            print(f"[autolabel] {min(i + args.batch, len(todo))}/{len(todo)} {time.time() - t0:.0f}s", file=sys.stderr)
            L.write_manifest(out_path, list(done.values()))
    for r in passthrough:
        done[r.path] = r
    final = list(done.values())
    L.write_manifest(out_path, final)

    # summary + sheets
    by_status = defaultdict(list)
    for r in final:
        if r.box_source == "auto":
            by_status[status_of(r)].append(r)
    confs = [b.conf for r in final for b in (r.boxes or []) if b.conf is not None and b.label in (L.EMMA, L.CAT)]
    hist = Counter(min(9, int(c * 10)) for c in confs)
    summary = {
        "manifest": str(manifest), "output": str(out_path), "records": len(final),
        "status": {k: len(v) for k, v in sorted(by_status.items())},
        "boxes": dict(Counter(b.label for r in final for b in (r.boxes or []))),
        "cat_conf_hist_0.1": [hist.get(k, 0) for k in range(10)],
        "model": args.model, "imgsz": args.imgsz, "keep_conf": args.keep_conf, "det_conf": args.det_conf,
        "sheets": {},
    }
    if not args.no_sheets:
        import random
        rng = random.Random(0)
        for st, rs in by_status.items():
            rs = sorted(rs, key=lambda r: r.path)
            rng.shuffle(rs)
            summary["sheets"][st] = [str(p) for p in contact_sheets(rs, review_dir / st, max_sheets=args.sheets)]
        # lowest-confidence "ok" emma boxes are the most useful to eyeball
        low = sorted((r for r in by_status.get("ok", []) if r.boxes),
                     key=lambda r: min(b.conf or 1 for b in r.boxes))
        summary["sheets"]["ok_lowest_conf"] = [str(p) for p in contact_sheets(low, review_dir / "ok_lowest_conf", max_sheets=1)]
    review_dir.mkdir(parents=True, exist_ok=True)
    (review_dir / "summary.json").write_text(json.dumps(summary, indent=1))
    with open(review_dir / "review.jsonl", "w") as f:
        for r in final:
            if r.review:
                f.write(json.dumps({"path": r.path, "review": r.review, "label": r.label,
                                    "boxes": [b.to_json() for b in r.boxes or []]}) + "\n")
    return summary


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifests", nargs="+")
    ap.add_argument("--model", default=str(L.DATA_ROOT / "weights" / "yolo11x.pt"),
                    help="teacher detector (COCO); downloaded on first use")
    ap.add_argument("--imgsz", type=int, default=1024)
    ap.add_argument("--det-conf", type=float, default=0.10, help="lowest conf considered at all")
    ap.add_argument("--keep-conf", type=float, default=0.35, help="conf needed to become a box")
    ap.add_argument("--tta", action="store_true", help="test-time augmentation (slower, a bit better)")
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--device", default="0")
    ap.add_argument("--fps", type=float, default=1.0, help="video frame sampling rate")
    ap.add_argument("--max-frames", type=int, default=300, help="per video")
    ap.add_argument("--out-dir", default=str(L.MANIFEST_DIR / "auto"))
    ap.add_argument("--review-dir", default=str(L.DATA_ROOT / "review"), help="contact sheets + summary go here")
    ap.add_argument("--redo", action="store_true", help="ignore previous output")
    ap.add_argument("--redo-boxed", action="store_true", help="also relabel records that already have boxes")
    ap.add_argument("--limit", type=int, default=0, help="label at most N records (smoke tests)")
    ap.add_argument("--sheets", type=int, default=3, help="contact sheets per status")
    ap.add_argument("--no-sheets", action="store_true")
    a = ap.parse_args(argv)
    for m in a.manifests:
        s = run(Path(m), a)
        print(json.dumps({k: v for k, v in s.items() if k != "sheets"}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
