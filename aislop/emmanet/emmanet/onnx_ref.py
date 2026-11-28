"""Reference runner: the whole per-frame pipeline from the ONNX files + spec.json, with onnxruntime, numpy,
OpenCV and Pillow only (no torch, no ultralytics, no other emmanet module). It is the executable
definition of spec.json for the Rust runtime, and it checks itself against the python fixtures.

    nix develop --accept-flake-config .#onnx -c python -m emmanet.onnx_ref check [--onnx data/onnx] [--no-tf32]
    nix develop --accept-flake-config .#onnx -c python -m emmanet.onnx_ref bench [--onnx data/onnx]
    nix develop --accept-flake-config .#onnx -c python -m emmanet.onnx_ref run IMAGE|VIDEO --out DIR

check -> <onnx>/fixtures/ref_report.json (+ a summary on stdout): stage-by-stage agreement with infer.py.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import deque
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent.parent
DEFAULT_ONNX = HERE / "data" / "onnx"


def pyround(x: float, nd: int | None = None):
    return round(float(x), nd) if nd is not None else round(float(x))


# ---------------------------------------------------------------- preprocessing
def letterbox(img: np.ndarray, new_shape, auto: bool, stride: int, center: bool, scaleup: bool, pad_value: int):
    """ultralytics LetterBox, image only. -> (padded image, (top, left))"""
    h0, w0 = img.shape[:2]
    nh, nw = new_shape
    r = min(nh / h0, nw / w0)
    if not scaleup:
        r = min(r, 1.0)
    new_unpad = (round(w0 * r), round(h0 * r))
    dw, dh = nw - new_unpad[0], nh - new_unpad[1]
    if auto:
        dw, dh = np.mod(dw, stride), np.mod(dh, stride)
    if center:
        dw /= 2
        dh /= 2
    if (w0, h0) != new_unpad:
        img = cv2.resize(img, new_unpad, interpolation=cv2.INTER_LINEAR)
    top, bottom = (round(dh - 0.1) if center else 0), round(dh + 0.1)
    left, right = (round(dw - 0.1) if center else 0), round(dw + 0.1)
    img = cv2.copyMakeBorder(img, top, bottom, left, right, cv2.BORDER_CONSTANT, value=(pad_value,) * 3)
    return img, (top, left)


def crop_rect(xyxy, W, H, pad=0.10):
    x1, y1, x2, y2 = xyxy
    w, h = x2 - x1, y2 - y1
    x1, x2 = x1 - pad * w, x2 + pad * w
    y1, y2 = y1 - pad * h, y2 + pad * h
    s = max(x2 - x1, y2 - y1)
    cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
    x1, x2, y1, y2 = cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2
    x1, y1 = max(0, int(round(x1))), max(0, int(round(y1)))
    x2, y2 = min(W, int(round(x2))), min(H, int(round(y2)))
    return x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)


def iou(a, b) -> float:
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    inter = max(0.0, w) * max(0.0, h)
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


def nms(boxes: np.ndarray, scores: np.ndarray, thr: float) -> np.ndarray:
    """torchvision.ops.nms semantics: score-descending greedy, suppress IoU > thr (float32 math)."""
    order = np.argsort(-scores, kind="stable")
    boxes = boxes.astype(np.float32)
    area = (boxes[:, 2] - boxes[:, 0]) * (boxes[:, 3] - boxes[:, 1])
    keep, removed = [], np.zeros(len(boxes), bool)
    for ii, i in enumerate(order):
        if removed[i]:
            continue
        keep.append(i)
        rest = order[ii + 1:]
        rest = rest[~removed[rest]]
        if not len(rest):
            continue
        xx1 = np.maximum(boxes[i, 0], boxes[rest, 0])
        yy1 = np.maximum(boxes[i, 1], boxes[rest, 1])
        xx2 = np.minimum(boxes[i, 2], boxes[rest, 2])
        yy2 = np.minimum(boxes[i, 3], boxes[rest, 3])
        inter = np.clip(xx2 - xx1, 0, None) * np.clip(yy2 - yy1, 0, None)
        ov = inter / (area[i] + area[rest] - inter)
        removed[rest[ov > thr]] = True
    return np.array(keep, int)


# ---------------------------------------------------------------- the pipeline
class Ref:
    def __init__(self, onnx_dir: Path, cuda: bool = True, tf32: bool = True, sam: bool = True, det_onnx: str | None = None):
        import onnxruntime as ort
        self.dir = Path(onnx_dir)
        self.spec = json.loads((self.dir / "spec.json").read_text())
        opts = {"device_id": 0}
        if not tf32:
            opts["use_tf32"] = 0
        prov = [("CUDAExecutionProvider", opts), "CPUExecutionProvider"] if cuda else ["CPUExecutionProvider"]
        so = ort.SessionOptions()
        so.log_severity_level = 3

        def sess(name):
            return ort.InferenceSession(str(self.dir / name), so, providers=prov)
        sp = self.spec
        self.det = sess(det_onnx or sp["detector"]["onnx"])
        self.det_fp16 = self.det.get_inputs()[0].type == "tensor(float16)"
        self.idm = sess(sp["identity"]["onnx"])
        self.enc = sess(sp["sam"]["onnx"]["encoder"]["file"]) if sam else None
        self.dec = sess(sp["sam"]["onnx"]["decoder"]["file"]) if sam else None
        d = sp["detector"]
        self.lb = d["letterbox"]
        self.imgsz = d["imgsz"]
        self.pp = d["postprocess"]
        self.names = sp["classes"]["names"]
        idn = sp["identity"]
        self.S = idn["S"]
        self.mean = np.array(idn["crop"]["normalise"]["mean"], np.float32)
        self.std = np.array(idn["crop"]["normalise"]["std"], np.float32)
        self.thr = idn["emma_threshold"]
        s = sp["sam"]
        self.slb = s["preprocess"]["letterbox"]
        self.smean = np.array(s["preprocess"]["normalise"]["mean"], np.float32)
        self.sstd = np.array(s["preprocess"]["normalise"]["std"], np.float32)
        self.spost = s["postprocess"]
        self.paint_p = s["paint"]
        self.draw_p = sp["drawing"]
        self.timings = {}

    def _t(self, k, t0):
        self.timings.setdefault(k, []).append((time.perf_counter() - t0) * 1000)

    # -- stage 1
    def det_input(self, fr):
        lb = self.lb
        img, _ = letterbox(fr, (self.imgsz, self.imgsz), lb["auto"], lb["stride"], lb["center"], lb["scaleup"], lb["pad_value"])
        return img

    def detect(self, frames: list[np.ndarray]) -> list[list[dict]]:
        t0 = time.perf_counter()
        ins = [self.det_input(f) for f in frames]
        x = np.stack(ins)[..., ::-1].transpose(0, 3, 1, 2)
        x = np.ascontiguousarray(x).astype(np.float32) / 255.0
        self._t("det_pre", t0)
        t0 = time.perf_counter()
        raw, = self.det.run(None, {"images": x.astype(np.float16) if self.det_fp16 else x})
        raw = raw.astype(np.float32)
        self._t(f"det_run_b{len(frames)}", t0)
        t0 = time.perf_counter()
        out = []
        h1, w1 = x.shape[2:]
        for fr, p in zip(frames, raw):
            out.append(self._post(p, (h1, w1), fr.shape[:2]))
        self._t("det_post", t0)
        return out

    def _post(self, p: np.ndarray, in_hw, orig_hw) -> list[dict]:
        pp = self.pp
        conf_t = pp["conf"]
        p = p.T                                   # [A, 4+nc]
        sc = p[:, 4:]
        cand = sc.max(1) > conf_t
        p = p[cand]
        if not len(p):
            return []
        xy, wh = p[:, :2], p[:, 2:4] / 2
        box = np.concatenate([xy - wh, xy + wh], 1).astype(np.float32)
        cls = p[:, 4:].argmax(1)
        conf = p[:, 4:].max(1)
        keep = conf > conf_t
        box, cls, conf = box[keep], cls[keep], conf[keep]
        if len(box) > pp["nms"]["max_nms"]:
            o = np.argsort(-conf)[:pp["nms"]["max_nms"]]
            box, cls, conf = box[o], cls[o], conf[o]
        off = cls[:, None].astype(np.float32) * pp["nms"]["max_wh"]
        k = nms(box + off, conf, pp["nms"]["iou"])[:pp["nms"]["max_det"]]
        box, cls, conf = box[k], cls[k], conf[k]
        h1, w1 = in_hw
        h0, w0 = orig_hw
        gain = min(h1 / h0, w1 / w0)
        pad_x = round((w1 - round(w0 * gain)) / 2 - 0.1)
        pad_y = round((h1 - round(h0 * gain)) / 2 - 0.1)
        box = box.copy()
        box[:, [0, 2]] -= pad_x
        box[:, [1, 3]] -= pad_y
        box /= np.float32(gain)
        box[:, [0, 2]] = box[:, [0, 2]].clip(0, w0)
        box[:, [1, 3]] = box[:, [1, 3]].clip(0, h0)
        dets = []
        for b, c, s in zip(box.tolist(), cls.tolist(), conf.tolist()):
            dets.append({"xyxy": [pyround(v, 1) for v in b], "det_class": self.names[int(c)],
                         "det_conf": pyround(s, 4), "emma_score": None, "_xyxy": b, "_conf": float(s)})
        return dets

    # -- stage 2
    def crops(self, fr, boxes):
        pil = Image.fromarray(np.ascontiguousarray(fr[:, :, ::-1]))
        out = []
        for b in boxes:
            r = crop_rect(b, pil.size[0], pil.size[1], self.spec["identity"]["crop"]["pad"])
            out.append(pil.crop(r).convert("RGB").resize((self.S, self.S), Image.BICUBIC))
        return out

    def identify(self, frames, dets_list):
        t0 = time.perf_counter()
        crops, where = [], []
        for fi, (fr, dets) in enumerate(zip(frames, dets_list)):
            cats = [(i, d) for i, d in enumerate(dets) if d["det_class"] == "cat"]
            if cats:
                for (i, d), c in zip(cats, self.crops(fr, [d["_xyxy"] for _, d in cats])):
                    crops.append(c)
                    where.append((fi, i))
        if crops:
            x = np.stack([(np.asarray(c, np.float32) / 255.0 - self.mean) / self.std for c in crops])
            x = np.ascontiguousarray(x.transpose(0, 3, 1, 2)).astype(np.float32)
            self._t("id_pre", t0)
            t0 = time.perf_counter()
            sc, = self.idm.run(None, {"crops": x})
            self._t(f"id_run_n{len(crops)}", t0)
            for (fi, i), v in zip(where, sc.tolist()):
                dets_list[fi][i]["emma_score"] = pyround(v, 4)
                dets_list[fi][i]["_score"] = float(v)
        for dets in dets_list:
            for d in dets:
                d["label"] = self.tier(d["det_class"], d["emma_score"])
        return dets_list

    def tier(self, det_class, s):
        if det_class == "cat":
            return "emma" if s is not None and s >= self.thr else "cat"
        return "animal"

    # -- SAM
    def sam_input(self, fr):
        lb = self.slb
        img, _ = letterbox(fr, (lb["size"], lb["size"]), lb["auto"], 32, lb["center"], lb["scaleup"], lb["pad_value"])
        return img

    def segment(self, fr, boxes) -> list[np.ndarray | None]:
        """boxes = rounded xyxy of the scored cats -> one bool mask (frame size) per box, None when dropped."""
        if not boxes:
            return []
        t0 = time.perf_counter()
        img = self.sam_input(fr)
        x = (img[:, :, ::-1].astype(np.float32) - self.smean) / self.sstd
        x = np.ascontiguousarray(x.transpose(2, 0, 1))[None]
        H, W = fr.shape[:2]
        size = self.slb["size"]
        r = min(size / H, size / W)
        coords = (np.array(boxes, np.float32).reshape(-1, 2, 2) * np.float32(r)).astype(np.float32)
        labels = np.tile(np.array([self.spec["sam"]["prompt"]["point_labels"]], np.float32), (len(boxes), 1))
        self._t("sam_pre", t0)
        t0 = time.perf_counter()
        feats = self.enc.run(None, {"image": x})
        self._t("sam_enc", t0)
        t0 = time.perf_counter()
        names = [o.name for o in self.enc.get_outputs()]
        masks, ious = self.dec.run(None, {**dict(zip(names, feats)), "point_coords": coords, "point_labels": labels})
        self._t(f"sam_dec_n{len(boxes)}", t0)
        t0 = time.perf_counter()
        lr = self.spost["low_res"]
        g = min(lr / H, lr / W)
        bottom = lr - round(lr - round(H * g) + 0.1)
        right = lr - round(lr - round(W * g) + 0.1)
        out = []
        for m, s in zip(masks[:, 0], ious[:, 0]):
            if not s > self.spost["score_min_exclusive"]:
                out.append(None)
                continue
            up = cv2.resize(np.ascontiguousarray(m[:bottom, :right]), (W, H), interpolation=cv2.INTER_LINEAR)
            out.append(up > self.spost["mask_threshold"])
        self._t("sam_post", t0)
        self.last_sam_iou = ious[:, 0].tolist()
        return out

    # -- drawing (same OpenCV calls as infer.py)
    def color(self, d):
        c = self.draw_p["colours_bgr"]
        s = d.get("emma_score_smoothed", d.get("emma_score"))
        if s is None:
            return tuple(c["grey_no_score"])
        if d["label"] == "emma":
            return tuple(c["green_emma"])
        return tuple(c["yellow_unsure"]) if s >= self.draw_p["unsure_min"] else tuple(c["red_not_emma"])

    def paint(self, fr, dets, masks):
        cats = [d for d in dets if d.get("emma_score") is not None]
        if not cats:
            return fr
        h, w = fr.shape[:2]
        wash, edge_a = self.paint_p["wash_alpha"], self.paint_p["edge_alpha"]
        out = fr.copy()
        contours = []
        for d, m in zip(cats, masks):
            if m is None:
                continue
            color = self.color(d)
            out[m] = ((1 - wash) * out[m] + wash * np.array(color)).astype(np.uint8)
            contours.append((cv2.findContours(m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0], color))
        if not contours:
            return out
        edge = out.copy()
        th = max(self.paint_p["contour_min"], round(max(h, w) / self.paint_p["contour_div"]))
        for cs, color in contours:
            cv2.drawContours(edge, cs, -1, color, th, cv2.LINE_AA)
        return cv2.addWeighted(edge, edge_a, out, 1 - edge_a, 0)

    def draw(self, fr, dets):
        p = self.draw_p
        img = fr.copy()
        h, w = img.shape[:2]
        lw = max(p["lw_min"], round(max(h, w) / p["lw_div"]))
        fs = max(p["font_scale_min"], max(h, w) / p["font_scale_div"])
        tt = max(p["text_thickness_min"], lw // p["text_thickness_div"])
        lp = p["label_pad"]
        for d in dets:
            x1, y1, x2, y2 = map(int, d["xyxy"])
            c = self.color(d)
            dash, gap = p["dash_per_lw"] * lw, p["gap_per_lw"] * lw
            for (ax, ay), (bx, by) in (((x1, y1), (x2, y1)), ((x2, y1), (x2, y2)), ((x2, y2), (x1, y2)), ((x1, y2), (x1, y1))):
                n = max(abs(bx - ax), abs(by - ay))
                ux, uy = (bx - ax) / max(n, 1), (by - ay) / max(n, 1)
                for s in range(0, n, dash + gap):
                    e = min(s + dash, n)
                    cv2.line(img, (round(ax + ux * s), round(ay + uy * s)), (round(ax + ux * e), round(ay + uy * e)), c, lw, cv2.LINE_AA)
            s = d.get("emma_score_smoothed", d["emma_score"])
            txt = d["label"] + (f" {100 * s:.0f}%" if s is not None else "") + f" ({d['det_conf']:.2f})"
            if d.get("track_id") is not None:
                txt += f" #{d['track_id']}"
            (tw, th), base = cv2.getTextSize(txt, cv2.FONT_HERSHEY_SIMPLEX, fs, tt)
            ty = y1 - lp["above"] if y1 - th - lp["need"] >= 0 else y1 + th + lp["below"]
            cv2.rectangle(img, (x1, ty - th - 4), (x1 + tw + lp["box_right"], ty + base), c, -1)
            cv2.putText(img, txt, (x1 + lp["text_x"], ty), cv2.FONT_HERSHEY_SIMPLEX, fs, tuple(p["text_colour_bgr"]), tt, cv2.LINE_AA)
        return img

    # -- whole frame
    def frame(self, fr, dets=None, highlight=True):
        """-> dets (python-style), masks per scored cat, annotated image."""
        if dets is None:
            dets = self.identify([fr], self.detect([fr]))[0]
        boxes = [d["xyxy"] for d in dets if d.get("emma_score") is not None]
        masks = self.segment(fr, boxes) if highlight and self.enc is not None else []
        painted = self.paint(fr, dets, masks) if highlight else fr
        return dets, masks, self.draw(painted, dets)


class Tracker:
    def __init__(self, spec, fps: float, stride: int = 1):
        t = spec["tracker"]
        self.iou_thr, self.smooth = t["iou_thr"], t["smooth"]
        self.max_age = max(t["max_age_min"], int(t["max_age_fps_factor"] * fps / stride))
        self.tracks, self.next_id = {}, 1

    def update(self, dets, k):
        cand = sorted(((iou(t["xyxy"], d["xyxy"]), tid, di) for tid, t in self.tracks.items()
                       for di, d in enumerate(dets) if t["cls"] == d["det_class"]), reverse=True)
        ut, ud = set(), set()
        for v, tid, di in cand:
            if v < self.iou_thr:
                break
            if tid in ut or di in ud:
                continue
            ut.add(tid)
            ud.add(di)
            self._assign(tid, dets[di], k)
        for di, d in enumerate(dets):
            if di not in ud:
                tid = self.next_id
                self.next_id += 1
                self.tracks[tid] = {"cls": d["det_class"], "scores": deque(maxlen=self.smooth)}
                self._assign(tid, d, k)
        for tid in [t for t, v in self.tracks.items() if k - v["seen"] > self.max_age]:
            del self.tracks[tid]

    def _assign(self, tid, d, k):
        t = self.tracks[tid]
        t["xyxy"], t["seen"] = d["xyxy"], k
        if d["emma_score"] is not None:
            t["scores"].append(d["emma_score"])
        d["track_id"] = tid
        if t["scores"]:
            d["emma_score_smoothed"] = round(float(np.mean(t["scores"])), 4)


def run_video(ref: Ref, path: Path, batch: int = 8, highlight=True, on_frame=None):
    cap = cv2.VideoCapture(str(path))
    fps = cap.get(cv2.CAP_PROP_FPS) or 25.0
    trk = Tracker(ref.spec, fps)
    out, buf, idx = [], [], 0

    def flush():
        frames = [b[1] for b in buf]
        dl = ref.identify(frames, ref.detect(frames))
        for (k, fr), dets in zip(buf, dl):
            trk.update(dets, k)
            for d in dets:
                s = d.get("emma_score_smoothed")
                if d["det_class"] == "cat" and s is not None:
                    d["label"] = ref.tier("cat", s)
            boxes = [d["xyxy"] for d in dets if d.get("emma_score") is not None]
            masks = ref.segment(fr, boxes) if highlight else []
            ann = ref.draw(ref.paint(fr, dets, masks) if highlight else fr, dets)
            out.append((k, dets, masks))
            if on_frame:
                on_frame(k, fr, dets, masks, ann)
        buf.clear()

    while True:
        ok, fr = cap.read()
        if not ok:
            break
        buf.append((idx, fr))
        if len(buf) >= batch:
            flush()
        idx += 1
    if buf:
        flush()
    cap.release()
    return out, fps


# ---------------------------------------------------------------- self-check against the python fixtures
def _match(ref_dets, py_dets):
    """greedy same-class IoU matching -> list of (ri, pi, iou)."""
    pairs = sorted(((iou(r["xyxy"], p["xyxy"]), ri, pi) for ri, r in enumerate(ref_dets)
                    for pi, p in enumerate(py_dets) if r["det_class"] == p["det_class"]), reverse=True)
    ur, up, out = set(), set(), []
    for v, ri, pi in pairs:
        if v < 0.5 or ri in ur or pi in up:
            continue
        ur.add(ri)
        up.add(pi)
        out.append((ri, pi, v))
    return out


def mask_iou(a, b) -> float:
    u = np.logical_or(a, b).sum()
    return float(np.logical_and(a, b).sum() / u) if u else 1.0


def _q(v):
    v = np.asarray(v, float)
    if not v.size:
        return {}
    return {"n": int(v.size), "min": float(v.min()), "p5": float(np.percentile(v, 5)), "median": float(np.median(v)),
            "mean": float(v.mean()), "max": float(v.max())}


def check(ref: Ref, fx: Path) -> dict:
    rep = {"frames": [], "clip": None}
    dbox, dconf, dscore, sam_iso, sam_full, lab_ok, lab_n, cnt_mismatch = [], [], [], [], [], 0, 0, []
    lb_exact, sam_lb_exact, crop_exact, ann_iso, ann_full = [], [], [], [], []
    for fdir in sorted(p for p in (fx / "frames").iterdir() if (p / "frame.json").exists()):
        js = json.loads((fdir / "frame.json").read_text())
        fr = cv2.imread(str(fdir / "input.png"))
        py = js["detections"]
        row = {"frame": fdir.name}
        # stage inputs, bit-exact checks
        lb_exact.append(bool(np.array_equal(ref.det_input(fr), cv2.imread(str(fdir / "det_input.png")))))
        if (fdir / "sam_input.png").exists():
            sam_lb_exact.append(bool(np.array_equal(ref.sam_input(fr), cv2.imread(str(fdir / "sam_input.png")))))
        for d in js["dets"]:
            if d["xyxy_unrounded"] is not None:
                c = ref.crops(fr, [d["xyxy_unrounded"]])[0]
                g = np.asarray(Image.open(fdir / f"crop_{d['i']}.png").convert("RGB"))
                crop_exact.append(bool(np.array_equal(np.asarray(c), g)))
        # full pipeline
        dets, masks, ann = ref.frame(fr)
        m = _match(dets, py)
        row.update({"n_ref": len(dets), "n_py": len(py), "matched": len(m)})
        if len(m) != len(py) or len(m) != len(dets):
            cnt_mismatch.append({"frame": fdir.name, "ref": [(d["det_class"], d["det_conf"]) for d in dets],
                                 "py": [(d["det_class"], d["det_conf"]) for d in py]})
        scored_ref = [i for i, d in enumerate(dets) if d.get("emma_score") is not None]
        for ri, pi, v in m:
            r, p = dets[ri], py[pi]
            dbox.append(max(abs(a - b) for a, b in zip(r["xyxy"], p["xyxy"])))
            dconf.append(abs(r["det_conf"] - p["det_conf"]))
            if p["emma_score"] is not None and r["emma_score"] is not None:
                dscore.append(abs(r["_score"] - js["dets"][pi]["emma_score_raw"]))
            lab_n += 1
            lab_ok += r["label"] == p["label"]
            pm = js["dets"][pi]["mask"]
            if ri in scored_ref and pm:
                mm = masks[scored_ref.index(ri)]
                g = cv2.imread(str(fdir / pm), cv2.IMREAD_GRAYSCALE) > 127
                sam_full.append(mask_iou(mm, g) if mm is not None else 0.0)
        ann_full.append(float((np.abs(ann.astype(int) - cv2.imread(str(fdir / "annotated.png")).astype(int)).max(2) > 8).mean()))
        # SAM + paint + draw isolated: python's own dets as prompts
        pyd = [dict(d) for d in py]
        boxes = [d["xyxy"] for d in pyd if d.get("emma_score") is not None]
        pm_list = ref.segment(fr, boxes) if boxes else []
        row["sam_iou_isolated"] = []
        for k, i in enumerate([i for i, d in enumerate(pyd) if d.get("emma_score") is not None]):
            pm = js["dets"][i]["mask"]
            if pm is None and pm_list[k] is None:
                continue
            if pm is None or pm_list[k] is None:
                sam_iso.append(0.0)
                row["sam_iou_isolated"].append(0.0)
                continue
            g = cv2.imread(str(fdir / pm), cv2.IMREAD_GRAYSCALE) > 127
            v = mask_iou(pm_list[k], g)
            sam_iso.append(v)
            row["sam_iou_isolated"].append(round(v, 5))
        a_iso = ref.draw(ref.paint(fr, pyd, pm_list), pyd)
        diff = np.abs(a_iso.astype(int) - cv2.imread(str(fdir / "annotated.png")).astype(int)).max(2)
        ann_iso.append(float((diff > 8).mean()))
        row["annotated_isolated_px_frac_diff_gt8"] = ann_iso[-1]
        rep["frames"].append(row)
    worst = sorted(((v, r["frame"]) for r in rep["frames"] for v in r["sam_iou_isolated"]))[:6]
    rep["summary_stills"] = {
        "n_frames": len(rep["frames"]),
        "det_letterbox_bit_exact": f"{sum(lb_exact)}/{len(lb_exact)}",
        "sam_letterbox_bit_exact": f"{sum(sam_lb_exact)}/{len(sam_lb_exact)}",
        "id_crop_bit_exact_given_python_box": f"{sum(crop_exact)}/{len(crop_exact)}",
        "det_count_mismatches": cnt_mismatch,
        "box_max_abs_px_rounded_xyxy": _q(dbox), "det_conf_abs_diff": _q(dconf),
        "emma_score_abs_diff_vs_python_raw": _q(dscore),
        "labels_agree": f"{lab_ok}/{lab_n}",
        "sam_mask_iou_isolated_python_boxes": _q(sam_iso), "sam_worst_isolated": worst,
        "sam_mask_iou_full_pipeline": _q(sam_full),
        "annotated_isolated_frac_px_diff_gt8": _q(ann_iso),
        "annotated_full_frac_px_diff_gt8": _q(ann_full)}
    # -- clip
    cdir = fx / "clip"
    if (cdir / "clip.mp4").exists():
        py = [json.loads(x) for x in open(cdir / "detections.jsonl")]
        pyf = {json.loads(x)["frame"]: json.loads(x) for x in open(cdir / "frames.jsonl")}
        res, fps = run_video(ref, cdir / "clip.mp4")
        same_tracks = same_labels = n = 0
        dsm, mi, cnt, draw_ = [], [], [], []
        for (k, dets, masks), p in zip(res, py):
            pd = p["detections"]
            if len(dets) != len(pd):
                cnt.append((k, len(dets), len(pd)))
            scored = [i for i, d in enumerate(dets) if d.get("emma_score") is not None]
            for ri, pi, v in _match(dets, pd):
                n += 1
                same_tracks += dets[ri].get("track_id") == pd[pi].get("track_id")
                same_labels += dets[ri]["label"] == pd[pi]["label"]
                raw = pyf[k]["dets"][pi]["emma_score_raw"]
                if raw is not None and dets[ri].get("_score") is not None:
                    draw_.append(abs(dets[ri]["_score"] - raw))
                if dets[ri].get("emma_score_smoothed") is not None and pd[pi].get("emma_score_smoothed") is not None:
                    dsm.append(abs(dets[ri]["emma_score_smoothed"] - pd[pi]["emma_score_smoothed"]))
                pm = pyf[k]["dets"][pi]["mask"]
                if ri in scored and pm:
                    mm = masks[scored.index(ri)]
                    g = cv2.imread(str(cdir / pm), cv2.IMREAD_GRAYSCALE) > 127
                    mi.append(mask_iou(mm, g) if mm is not None else 0.0)
        rep["clip"] = {"frames_ref": len(res), "frames_py": len(py), "fps": fps, "count_mismatch_frames": cnt,
                       "matched_dets": n, "same_track_id": same_tracks, "same_label": same_labels,
                       "smoothed_abs_diff": _q(dsm), "emma_score_abs_diff_vs_python_raw": _q(draw_), "mask_iou": _q(mi)}
    rep["torch_imported"] = "torch" in sys.modules
    return rep


def bench(ref: Ref, fx: Path, n: int = 30) -> dict:
    fdir = fx / "frames" / sorted(p.name for p in (fx / "frames").iterdir() if p.name.startswith("00_"))[0]
    fr = cv2.imread(str(fdir / "input.png"))
    for _ in range(5):                         # warm-up (cuDNN autotune, arena growth)
        ref.frame(fr)
        ref.identify([fr] * 8, ref.detect([fr] * 8))
    ref.timings = {}
    t_all = []
    for _ in range(n):
        t0 = time.perf_counter()
        ref.frame(fr)
        t_all.append((time.perf_counter() - t0) * 1000)
    for _ in range(max(3, n // 4)):
        ref.identify([fr] * 8, ref.detect([fr] * 8))
    out = {k: {"median_ms": float(np.median(v)), "p90_ms": float(np.percentile(v, 90)), "n": len(v)}
           for k, v in sorted(ref.timings.items())}
    out["frame_total_b1"] = {"median_ms": float(np.median(t_all)), "p90_ms": float(np.percentile(t_all, 90)), "n": n}
    out["frame"] = f"{fdir.name} {fr.shape[1]}x{fr.shape[0]}, 1 cat"
    try:
        with open("/proc/loadavg") as f:
            out["loadavg"] = f.read().split()[:3]
    except OSError:
        pass
    return out


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["check", "bench", "run"])
    ap.add_argument("inputs", nargs="*")
    ap.add_argument("--onnx", default=str(DEFAULT_ONNX))
    ap.add_argument("--fixtures", default=None)
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--no-tf32", action="store_true", help="CUDA EP use_tf32=0 (closer to fp32 torch, slower)")
    ap.add_argument("--out", default="runs/onnx_ref")
    ap.add_argument("--det-onnx", default=None, help="another detector file in --onnx (e.g. det_v2_fp16.onnx)")
    ap.add_argument("--report", default=None)
    a = ap.parse_args(argv)
    ref = Ref(Path(a.onnx), cuda=not a.cpu, tf32=not a.no_tf32, det_onnx=a.det_onnx)
    fx = Path(a.fixtures) if a.fixtures else Path(a.onnx) / "fixtures"
    tag = ("cpu" if a.cpu else ("cuda_notf32" if a.no_tf32 else "cuda")) + (f"_{Path(a.det_onnx).stem}" if a.det_onnx else "")
    if a.cmd == "check":
        rep = check(ref, fx)
        rep["providers"] = ref.det.get_providers()
        rep["mode"] = tag
        p = Path(a.report) if a.report else fx / f"ref_report_{tag}.json"
        p.write_text(json.dumps(rep, indent=1) + "\n")
        print(json.dumps({"summary_stills": rep["summary_stills"], "clip": rep["clip"],
                          "torch_imported": rep["torch_imported"]}, indent=1))
    elif a.cmd == "bench":
        print(json.dumps(bench(ref, fx), indent=1))
    else:
        out = Path(a.out)
        out.mkdir(parents=True, exist_ok=True)
        for s in map(Path, a.inputs):
            if s.suffix.lower() in (".mp4", ".mkv", ".mov", ".avi"):
                res, fps = run_video(ref, s, on_frame=lambda k, fr, d, m, ann: cv2.imwrite(str(out / f"{s.stem}_{k:05d}.jpg"), ann))
                print(json.dumps({"video": str(s), "frames": len(res), "fps": fps}))
            else:
                fr = cv2.imread(str(s))
                dets, masks, ann = ref.frame(fr)
                cv2.imwrite(str(out / f"{s.stem}.jpg"), ann)
                print(json.dumps({"path": str(s), "detections": [{k: v for k, v in d.items() if not k.startswith("_")} for d in dets]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
