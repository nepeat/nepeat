"""Run the two-stage pipeline: image, directory or video in -> annotated output + JSON.

    python -m emmanet.infer INPUT [INPUT ...] --out runs/infer/x \
        [--det data/weights/det_v2.pt] [--id data/weights/id_v2b.pt]

Every box gets the most specific tier that holds: emma (cat whose identity score
>= threshold) / cat / animal, plus scores. Outputs in --out:
    <name>.jpg                annotated image
    <stem>_annotated.mp4      annotated video (H.264 via ffmpeg)
    detections.jsonl          one line per image / video frame:
        {"path", "frame", "t", "width", "height", "detections": [{"xyxy", "det_class",
         "det_conf", "emma_score", "emma_score_smoothed", "track_id", "label"}]}
Video: a cheap IoU tracker links boxes over frames and the emma decision uses
the mean identity score of the track's last --smooth frames, so one odd frame
does not flip the label. Without --id the labels are only cat / animal.
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from collections import deque
from pathlib import Path

import numpy as np

from . import labels as L

BGR = {"emma": (200, 0, 255), "cat": (0, 150, 255), "animal": (0, 200, 0)}


class Pipeline:
    def __init__(self, det_weights, id_weights=None, device="0", conf=0.25, imgsz=640,
                 emma_threshold: float | None = None, half: bool = True):
        from ultralytics import YOLO
        self.det = YOLO(str(det_weights))
        self.device, self.conf, self.imgsz, self.half = device, conf, imgsz, half
        names = {int(k): v for k, v in self.det.names.items()}
        # a stock COCO model also works (cat=15, other COCO animals -> animal)
        if set(names.values()) >= {"animal", "cat"} and len(names) == 2:
            self.cls_map = {k: v for k, v in names.items()}
            self.classes = None
        else:
            self.cls_map = {k: ("cat" if k == L.COCO_CAT_ID else "animal") for k in L.COCO_ANIMALS}
            self.classes = sorted(L.COCO_ANIMALS)
        self.id_model, self.id_meta = None, {}
        self.emma_threshold = emma_threshold if emma_threshold is not None else 0.5
        if id_weights:
            from .identity import load_identity
            tdev = "cpu" if str(device) == "cpu" else "cuda"
            self.id_model, self.id_meta = load_identity(id_weights, tdev)
            self.tdev = tdev
            if emma_threshold is None:
                self.emma_threshold = float(self.id_meta.get("threshold", 0.5))

    # -- stage 1 + 2 on decoded BGR frames
    def predict_frames(self, frames_bgr: list[np.ndarray]) -> list[list[dict]]:
        res = self.det.predict(frames_bgr, imgsz=self.imgsz, conf=self.conf, device=self.device,
                               half=self.half, verbose=False, classes=self.classes)
        out, crops, where = [], [], []
        for fi, (fr, r) in enumerate(zip(frames_bgr, res)):
            dets = []
            pil = None
            for xy, c, s in zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist()):
                name = self.cls_map.get(int(c))
                if name is None:
                    continue
                d = {"xyxy": [round(v, 1) for v in xy], "det_class": name, "det_conf": round(float(s), 4),
                     "emma_score": None}
                if name == "cat" and self.id_model is not None:
                    from PIL import Image
                    from .build_dataset import crop_box
                    if pil is None:
                        pil = Image.fromarray(fr[:, :, ::-1])
                    crops.append(crop_box(pil, xy))
                    where.append((fi, len(dets)))
                dets.append(d)
            out.append(dets)
        if crops:
            from .identity import score_pils
            sc = score_pils(self.id_model, crops, self.id_meta["cfg"]["img_size"], self.tdev)
            for (fi, di), v in zip(where, sc):
                out[fi][di]["emma_score"] = round(float(v), 4)
        for dets in out:
            for d in dets:
                d["label"] = L.final_tier(d["det_class"], d["emma_score"], self.emma_threshold)
        return out

    def predict_path(self, path) -> list[dict]:
        import cv2
        fr = cv2.imread(str(path))          # applies EXIF orientation, same frame as the labels
        if fr is None:
            raise RuntimeError(f"cannot read {path}")
        return self.predict_frames([fr])[0]


class Highlighter:
    """Tints cats the way games mark what you can interact with.

    A box-prompted segmenter (SAM 2 through ultralytics) turns each scored cat
    box into a mask; the mask gets a light wash and an outline in the box colour."""
    WASH, EDGE = 0.22, 0.6  # tint strength inside the mask, outline opacity

    def __init__(self, weights, device="0"):
        from ultralytics import SAM
        self.model, self.device = SAM(str(weights)), device

    def paint(self, frame_bgr: np.ndarray, dets: list[dict]) -> np.ndarray:
        """Tint every scored cat with its box colour (green emma, yellow unsure, red not emma)."""
        import cv2
        cats = [d for d in dets if d.get("emma_score") is not None]
        if not cats:
            return frame_bgr
        res = self.model.predict(frame_bgr, bboxes=[d["xyxy"] for d in cats], device=self.device, verbose=False)[0]
        if res.masks is None:
            return frame_bgr
        h, w = frame_bgr.shape[:2]
        out = frame_bgr.copy()
        edge = None
        # each mask belongs to its own prompt box: SAM drops masks scoring <= conf and keeps the
        # prompt index in boxes.cls, so a dropped mask means that box gets no tint
        for i, m in zip(res.boxes.cls.int().tolist(), res.masks.data):
            d = cats[i]
            mask = m.cpu().numpy().astype(np.uint8)
            if mask.shape != (h, w):
                mask = cv2.resize(mask, (w, h), interpolation=cv2.INTER_NEAREST)
            color = score_color(d)
            on = mask > 0
            # a light wash, so her markings stay readable under the tint
            out[on] = ((1 - self.WASH) * out[on] + self.WASH * np.array(color)).astype(np.uint8)
            d["_contours"] = (cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0], color)
        edge = out.copy()
        for d in cats:
            if "_contours" not in d:
                continue
            contours, color = d.pop("_contours")
            cv2.drawContours(edge, contours, -1, color, max(2, round(max(h, w) / 640)), cv2.LINE_AA)
        return cv2.addWeighted(edge, self.EDGE, out, 1 - self.EDGE, 0)


def iou(a, b) -> float:
    """IoU of two xyxy boxes (0 for an empty union)."""
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    inter = max(0.0, w) * max(0.0, h)
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


class IoUTracker:
    """Greedy IoU tracker; keeps the last N identity scores per track."""

    def __init__(self, iou_thr=0.3, max_age=15, smooth=15):
        self.tracks: dict[int, dict] = {}
        self.next_id, self.iou_thr, self.max_age, self.smooth = 1, iou_thr, max_age, smooth

    def update(self, dets: list[dict], frame_idx: int):
        cand = sorted(((iou(t["xyxy"], d["xyxy"]), tid, di) for tid, t in self.tracks.items()
                       for di, d in enumerate(dets) if t["cls"] == d["det_class"]), reverse=True)
        used_t, used_d = set(), set()
        for v, tid, di in cand:
            if v < self.iou_thr:
                break
            if tid in used_t or di in used_d:
                continue
            used_t.add(tid)
            used_d.add(di)
            self._assign(tid, dets[di], frame_idx)
        for di, d in enumerate(dets):
            if di not in used_d:
                tid = self.next_id
                self.next_id += 1
                self.tracks[tid] = {"cls": d["det_class"], "scores": deque(maxlen=self.smooth)}
                self._assign(tid, d, frame_idx)
        for tid in [t for t, v in self.tracks.items() if frame_idx - v["seen"] > self.max_age]:
            del self.tracks[tid]

    def _assign(self, tid, d, frame_idx):
        t = self.tracks[tid]
        t["xyxy"], t["seen"] = d["xyxy"], frame_idx
        if d["emma_score"] is not None:
            t["scores"].append(d["emma_score"])
        d["track_id"] = tid
        if t["scores"]:
            d["emma_score_smoothed"] = round(float(np.mean(t["scores"])), 4)


# Box colour follows the emma score: green = confident emma, yellow = unsure
# (look-alike territory), red = not emma; grey = an animal with no emma score.
EH_SCORE = 0.35
GREEN, YELLOW, RED, GREY = (80, 220, 60), (0, 215, 255), (60, 60, 235), (190, 190, 190)


def score_color(d: dict) -> tuple:
    s = d.get("emma_score_smoothed", d.get("emma_score"))
    if s is None:
        return GREY
    if d["label"] == "emma":
        return GREEN
    return YELLOW if s >= EH_SCORE else RED


def dashed_rect(img, p1, p2, color, lw: int):
    import cv2
    (x1, y1), (x2, y2) = p1, p2
    dash, gap = 6 * lw, 4 * lw
    for (ax, ay), (bx, by) in (((x1, y1), (x2, y1)), ((x2, y1), (x2, y2)), ((x2, y2), (x1, y2)), ((x1, y2), (x1, y1))):
        n = max(abs(bx - ax), abs(by - ay))
        ux, uy = (bx - ax) / max(n, 1), (by - ay) / max(n, 1)
        for s in range(0, n, dash + gap):
            e = min(s + dash, n)
            cv2.line(img, (round(ax + ux * s), round(ay + uy * s)), (round(ax + ux * e), round(ay + uy * e)), color, lw, cv2.LINE_AA)


def draw(frame_bgr: np.ndarray, dets: list[dict]) -> np.ndarray:
    import cv2
    img = frame_bgr.copy()
    h, w = img.shape[:2]
    lw = max(2, round(max(h, w) / 400))
    fs = max(0.5, max(h, w) / 1600)
    for d in dets:
        x1, y1, x2, y2 = map(int, d["xyxy"])
        c = score_color(d)
        dashed_rect(img, (x1, y1), (x2, y2), c, lw)
        s = d.get("emma_score_smoothed", d["emma_score"])
        txt = d["label"] + (f" {100 * s:.0f}%" if s is not None else "") + f" ({d['det_conf']:.2f})"
        if d.get("track_id") is not None:
            txt += f" #{d['track_id']}"
        (tw, th), base = cv2.getTextSize(txt, cv2.FONT_HERSHEY_SIMPLEX, fs, max(1, lw // 2))
        ty = y1 - 4 if y1 - th - 8 >= 0 else y1 + th + 4
        cv2.rectangle(img, (x1, ty - th - 4), (x1 + tw + 6, ty + base), c, -1)
        cv2.putText(img, txt, (x1 + 3, ty), cv2.FONT_HERSHEY_SIMPLEX, fs, (0, 0, 0), max(1, lw // 2), cv2.LINE_AA)
    return img


def run_video(pipe: Pipeline, src: Path, out: Path, jf, stride: int, smooth: int, batch: int = 8,
              max_frames: int = 0, counts: dict | None = None, highlighter: Highlighter | None = None):
    counts = counts if counts is not None else {"emma": 0, "cat": 0, "animal": 0}
    import cv2
    cap = cv2.VideoCapture(str(src))
    if not cap.isOpened():
        raise RuntimeError(f"cannot open {src}")
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    w, h = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    dst = out / f"{src.stem}_annotated.mp4"
    ff = subprocess.Popen([shutil.which("ffmpeg") or "ffmpeg", "-loglevel", "error", "-y", "-f", "rawvideo",
                           "-pix_fmt", "bgr24", "-s", f"{w}x{h}", "-r", f"{fps / stride:.4f}", "-i", "-",
                           "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
                           str(dst)], stdin=subprocess.PIPE)
    trk = IoUTracker(max_age=max(3, int(fps / stride)), smooth=smooth)
    idx, n, buf = 0, 0, []

    def flush():
        nonlocal n
        if not buf:
            return
        results = pipe.predict_frames([b[1] for b in buf])
        for (fi, fr), dets in zip(buf, results):
            trk.update(dets, fi)
            for d in dets:
                s = d.get("emma_score_smoothed")
                if d["det_class"] == "cat" and s is not None:
                    d["label"] = L.final_tier("cat", s, pipe.emma_threshold)
            jf.write(json.dumps({"path": str(src), "frame": fi, "t": round(fi / fps, 3), "width": w,
                                 "height": h, "detections": dets}) + "\n")
            if highlighter:
                fr = highlighter.paint(fr, dets)
            ff.stdin.write(draw(fr, dets).tobytes())
            for d in dets:
                counts[d["label"]] += 1
            n += 1
        buf.clear()

    while True:
        ok = cap.grab()
        if not ok:
            break
        if idx % stride == 0:
            ok, fr = cap.retrieve()
            if not ok:
                break
            buf.append((idx, fr))
            if len(buf) >= batch:
                flush()
            if max_frames and n + len(buf) >= max_frames:
                break
        idx += 1
    flush()
    cap.release()
    ff.stdin.close()
    ff.wait()
    return dst, n


def det_operating_point(det_weights) -> dict:
    """The detector's operating point, written by eval_det/train_det next to the weights:
    <weights>.json = {"conf": float, "imgsz": int, ...}. {} when absent."""
    p = Path(det_weights).with_suffix(".json")
    return json.loads(p.read_text()) if p.exists() else {}


def iter_inputs(paths):
    for p in map(Path, paths):
        if p.is_dir():
            for q in sorted(p.rglob("*")):
                if q.suffix.lower() in L.IMAGE_EXTS | L.VIDEO_EXTS:
                    yield q
        else:
            yield p


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("inputs", nargs="+", help="images, videos or directories")
    ap.add_argument("--out", default=str(L.PROJECT_DIR / "runs" / "infer"))
    ap.add_argument("--det", default=str(L.DATA_ROOT / "weights" / "det_v2.pt"),
                    help="stage-1 weights (a stock COCO yolo11*.pt also works)")
    ap.add_argument("--id", dest="id_w", default=str(L.DATA_ROOT / "weights" / "id_v2b.pt"),
                    help="stage-2 checkpoint; 'none' to skip identity")
    ap.add_argument("--conf", type=float, default=None,
                    help="detector confidence (default: 'conf' in <det>.json next to the weights, else 0.25)")
    ap.add_argument("--imgsz", type=int, default=None, help="default: 'imgsz' in <det>.json, else 640")
    ap.add_argument("--threshold", type=float, default=None, help="emma threshold (default: from checkpoint)")
    ap.add_argument("--device", default="0")
    ap.add_argument("--stride", type=int, default=1, help="video: process every Nth frame")
    ap.add_argument("--smooth", type=int, default=15, help="video: frames averaged per track for the emma decision")
    ap.add_argument("--max-frames", type=int, default=0, help="video: stop after N processed frames")
    ap.add_argument("--no-draw", action="store_true", help="JSON only")
    ap.add_argument("--highlight", action="store_true", help="segment every emma box and paint her yellow")
    ap.add_argument("--seg", default=str(L.DATA_ROOT / "weights" / "sam2.1_b.pt"),
                    help="box-prompted segmenter for --highlight (fetched by ultralytics if missing)")
    a = ap.parse_args(argv)
    id_w = None if a.id_w in ("none", "") or not Path(a.id_w).exists() else a.id_w
    if id_w is None and a.id_w not in ("none", ""):
        print(f"[infer] no identity checkpoint at {a.id_w}: labels will be cat/animal only", file=sys.stderr)
    op = det_operating_point(a.det)
    conf = a.conf if a.conf is not None else op.get("conf", 0.25)
    imgsz = a.imgsz if a.imgsz is not None else op.get("imgsz", 640)
    print(f"[infer] detector {a.det} conf={conf} imgsz={imgsz}" + (" (from sidecar json)" if op else ""), file=sys.stderr)
    pipe = Pipeline(a.det, id_w, device=a.device, conf=conf, imgsz=imgsz, emma_threshold=a.threshold)
    highlighter = Highlighter(a.seg, a.device) if a.highlight and not a.no_draw else None
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    import cv2
    counts = {"images": 0, "frames": 0, "emma": 0, "cat": 0, "animal": 0}
    with open(out / "detections.jsonl", "a") as jf:
        for p in iter_inputs(a.inputs):
            if p.suffix.lower() in L.VIDEO_EXTS:
                dst, n = run_video(pipe, p, out, jf, a.stride, a.smooth, max_frames=a.max_frames, counts=counts,
                                   highlighter=highlighter)
                counts["frames"] += n
                print(f"[infer] {p} -> {dst} ({n} frames)")
                continue
            fr = cv2.imread(str(p))
            if fr is None:
                print(f"[infer] skip unreadable {p}", file=sys.stderr)
                continue
            dets = pipe.predict_frames([fr])[0]
            for d in dets:
                counts[d["label"]] += 1
            counts["images"] += 1
            jf.write(json.dumps({"path": str(p), "width": fr.shape[1], "height": fr.shape[0],
                                 "detections": dets}) + "\n")
            if not a.no_draw:
                if highlighter:
                    fr = highlighter.paint(fr, dets)
                cv2.imwrite(str(out / f"{p.stem}.jpg"), draw(fr, dets), [cv2.IMWRITE_JPEG_QUALITY, 90])
    print(json.dumps(counts))
    return 0


if __name__ == "__main__":
    sys.exit(main())
