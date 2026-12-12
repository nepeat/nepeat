"""Curation of the raw fetcher manifests into dataset inputs (data/manifests/curated/).

    python -m emmanet.curate emma        # emma_pet photos  -> curated/emma_pet.jsonl (+ emma_pet_review.jsonl)
    python -m emmanet.curate protect     # NVR frames       -> curated/protect.jsonl  (+ protect_review.jsonl)
    python -m emmanet.curate public      # COCO/OI/Oxford/Commons -> curated/public.jsonl
    python -m emmanet.curate lookalike   # coat attributes + look-alike tiers on every non-Emma cat box
    python -m emmanet.curate all         # the four above in order
    python -m emmanet.build_dataset --name v1 --manifests data/manifests/curated/*.jsonl --max-per-group 0

Every step is rerunnable and cheap on rerun: teacher detections (COCO yolo11x @1024,
same settings as autolabel.py) and CLIP embeddings are cached under data/cache/curate/,
so changing a rule only re-applies rules. Contact sheets go to data/review/curate/.
Raw manifests and raw media are never modified; selections are manifests, not copies.

Rules (coordinator decisions, see README "Curation"):
  emma      junk excluded; emma only with exactly ONE confident cat box (conf >= EMMA_CONF,
            no second weak cat candidate); multi-cat (mirror/reflection), class swaps,
            no-cat and low-confidence images go to the review pile, not training.
            meta.kitten=true for kitten-era photos (PXL_2020-10..12 + KITTEN_EXTRA, a list
            confirmed by eye).
  protect   events on one camera less than SESSION_GAP apart form one group (session), so
            a sleeping cat seen by 5 consecutive clips never straddles splits.
            Busy cameras are pre-thinned (thin_fps in data/site.json). All kept frames go through the teacher,
            then near-duplicates inside a session are thinned (same box layout + similar
            frame thumbnail = same picture).
            Tapo + approved indoor cameras: exactly one cat -> emma (NVR weak box agrees ->
            meta.nvr_agree); teacher finds nothing but an NVR box exists -> review; several
            cats / class swap -> review. Outdoor cameras: never emma; cats -> cat, other
            animals -> animal, nothing -> dropped. Tapo quiet frames -> ~40 varied verified
            backgrounds.
  public    Open Images: drop images with depiction/group_of boxes or a review note; OI and
            Oxford: drop images where the teacher confidently sees an animal no GT box covers
            (non-exhaustive labels). All cat images kept; non-cat images capped per original
            class. COCO kept (exhaustive). Commons cats boxed by the teacher.
  lookalike CLIP (open_clip) zero-shot coat + hair-length prompts and similarity to the adult
            Emma prototype on every non-Emma cat box -> meta.box_coat[i], meta.box_tier[i]
            ("strong" | "near" | "other"), record lookalike/meta.lookalike_tier = best box tier.
"""
from __future__ import annotations

import argparse
import base64
import csv
import json
import math
import os
import random
import re
import sys
import tempfile
import time
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

import numpy as np

from . import labels as L
from . import local_site as site

CUR_DIR = L.MANIFEST_DIR / "curated"
CACHE = L.DATA_ROOT / "cache" / "curate"
REVIEW = L.DATA_ROOT / "review" / "curate"
TEACHER = L.DATA_ROOT / "weights" / "yolo11x.pt"
TEDDY = 77
TEACHER_CLASSES = sorted(set(L.COCO_ANIMALS) | {TEDDY})
KEEP_CONF = 0.35            # same as autolabel: conf needed to become a box
EMMA_CONF = 0.50            # a "confident" single cat
WEAK_CAT = 0.20             # a second cat candidate above this makes an emma image ambiguous
SESSION_GAP_S = 600         # NVR events closer than this on one camera = one group
THUMB = (64, 36)            # frame signature for near-duplicate thinning

# PXL_20220207_004506563.png / _565.jpeg are the two SSTV pictures; _564.jpg (same prefix)
# is a real photo and stays.
JUNK = {"IMG_3842.JPG", "IMG_7230.jpg", "emma_pathetic.png",
        "PXL_20220207_004506563.png", "PXL_20220207_004506565.jpeg"}
JUNK_PREFIX: tuple[str, ...] = ()
# kitten era: Emma's kitten photos are Oct-Dec 2020 (PXL_2020 10..12 by filename date);
# KITTEN_EXTRA = undated files (IMG_*, ...) judged kitten by eye from the contact sheets.
KITTEN_RE = re.compile(r"^PXL_2020(1[0-2])\d\d_")
KITTEN_EXTRA: set[str] = {"IMG_5800.jpg", "IMG_5803.jpg", "IMG_5805.jpg", "IMG_5807.jpg"}   # by eye, 2026-11-27

# Camera names come from data/site.json (emmanet/local_site.py), never from code.
TAPO = site.EMMA_CAMERA                 # the camera that watches Emma
INDOOR_OTHER = site.INDOOR_CAMERAS
# indoor cameras confirmed by eye (contact sheets) to only ever show Emma -> one cat = emma
# (data/review/curate/indoor_check/*: day + IR crops show the same cat, no second cat)
APPROVED_INDOOR: set[str] = site.APPROVED_INDOOR


def log(*a):
    print("[curate]", *a, file=sys.stderr, flush=True)


def raw_lines(path) -> list[dict]:
    """Raw manifest dicts (keeps box flags such as depiction/group_of that labels.Box drops)."""
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if line.strip():
                d = json.loads(line)
                if not L.validate(d):
                    out.append(d)
    return out


def rec_of(d: dict) -> L.Record:
    return L.Record.from_json(d)


def write_out(name: str, recs: list[L.Record]) -> Path:
    p = CUR_DIR / f"{name}.jsonl"
    for r in recs:
        errs = L.validate(r.to_json())
        if errs:
            raise ValueError(f"{r.path}: {errs}")
    n = L.write_manifest(p, recs)
    log(f"wrote {p} ({n} records)")
    return p


# ---------------------------------------------------------------- teacher (cached)
def _read(path: str, want_thumb: bool):
    import cv2
    p = L.resolve_path(path)
    im = cv2.imread(str(p), cv2.IMREAD_COLOR)        # applies EXIF orientation like autolabel
    if im is None:
        try:
            im = cv2.cvtColor(np.asarray(L.open_image(p)), cv2.COLOR_RGB2BGR)
        except Exception:  # noqa: BLE001
            return None, None
    th = None
    if want_thumb:
        g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
        g = cv2.GaussianBlur(cv2.resize(g, (THUMB[0] * 2, THUMB[1] * 2), interpolation=cv2.INTER_AREA), (3, 3), 0)
        th = cv2.resize(g, THUMB, interpolation=cv2.INTER_AREA)
    return im, th


def teacher(paths: list[str], name: str, thumbs: bool = False, imgsz: int = 1024, batch: int = 16) -> dict:
    """path -> {"w","h","dets":[[x1,y1,x2,y2,coco_cls,conf],...] (conf>=0.10), "thumb": b64?}.
    Cached in data/cache/curate/teacher_<name>.jsonl (append-only, resumable)."""
    CACHE.mkdir(parents=True, exist_ok=True)
    cf = CACHE / f"teacher_{name}.jsonl"
    done = {}
    if cf.exists():
        with open(cf) as f:
            for line in f:
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                done[d["path"]] = d
    todo = [p for p in dict.fromkeys(paths) if p not in done]
    log(f"teacher[{name}]: {len(paths)} paths, {len(paths) - len(todo)} cached, {len(todo)} to run")
    if todo:
        from ultralytics import YOLO
        model = YOLO(str(TEACHER))
        pool = ThreadPoolExecutor(16)
        chunks = [todo[i:i + batch] for i in range(0, len(todo), batch)]
        nxt = [pool.submit(_read, p, thumbs) for p in chunks[0]]
        t0 = time.time()
        with open(cf, "a") as f:
            for ci, ch in enumerate(chunks):
                ims = [x.result() for x in nxt]
                if ci + 1 < len(chunks):
                    nxt = [pool.submit(_read, p, thumbs) for p in chunks[ci + 1]]
                ok = [(p, im, th) for p, (im, th) in zip(ch, ims) if im is not None]
                for p, (im, _) in zip(ch, ims):
                    if im is None:
                        log(f"unreadable {p}")
                        f.write(json.dumps({"path": p, "error": "unreadable"}) + "\n")
                if not ok:
                    continue
                res = model.predict([im for _, im, _ in ok], imgsz=imgsz, conf=0.10, classes=TEACHER_CLASSES,
                                    device=0, half=True, iou=0.5, verbose=False, max_det=50)
                for (p, im, th), r in zip(ok, res):
                    h, w = im.shape[:2]
                    dets = [[round(a, 1), round(b, 1), round(c, 1), round(d, 1), int(k), round(s, 4)] for (a, b, c, d), k, s in
                            zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist())]
                    d = {"path": p, "w": w, "h": h, "dets": dets}
                    if th is not None:
                        d["thumb"] = base64.b64encode(th.tobytes()).decode()
                    done[p] = d
                    f.write(json.dumps(d) + "\n")
                if ci % 50 == 0:
                    el = time.time() - t0
                    log(f"teacher[{name}] {min((ci + 1) * batch, len(todo))}/{len(todo)} {el:.0f}s "
                        f"({(ci + 1) * batch / max(el, 1e-3):.1f} img/s)")
        pool.shutdown()
    return done


def dets_of(t: dict) -> list[tuple[list[float], int, float]]:
    return [(d[:4], int(d[4]), float(d[5])) for d in t.get("dets", [])]


def thumb_of(t: dict):
    return np.frombuffer(base64.b64decode(t["thumb"]), np.uint8).reshape(THUMB[1], THUMB[0]).astype(np.float32)


def iou(a, b) -> float:
    from .autolabel import _area, _inter
    i = _inter(a, b)
    return i / max(1e-6, _area(a) + _area(b) - i)


def apply_teacher(r: L.Record, t: dict, label: str | None = None) -> L.Record:
    """autolabel.assign on cached detections; label overrides the hypothesis (e.g. emma)."""
    from .autolabel import assign
    if label:
        r.label = label
    r.width, r.height = t["w"], t["h"]
    r = assign(r, dets_of(t), KEEP_CONF)
    return r


def flagset(r: L.Record) -> set[str]:
    return {f for f in (r.review or "").split(",") if f}


def add_flag(r: L.Record, flag: str):
    fs = [f for f in (r.review or "").split(",") if f]
    if flag not in fs:
        fs.append(flag)
    r.review = ",".join(fs)


def cat_boxes(r: L.Record):
    return [b for b in (r.boxes or []) if b.label in (L.EMMA, L.CAT)]


def second_cat_candidate(r: L.Record, t: dict) -> float:
    """Highest conf of a teacher cat detection (>= WEAK_CAT) not overlapping a kept cat box."""
    from .autolabel import containment
    kept = [b.xyxy for b in cat_boxes(r)]
    best = 0.0
    for xy, k, s in dets_of(t):
        if k == L.COCO_CAT_ID and s >= WEAK_CAT and all(containment(xy, kb) < 0.3 for kb in kept):
            best = max(best, s)
    return best


def short_sides(r: L.Record) -> list[float]:
    return [round(min(b.xyxy[2] - b.xyxy[0], b.xyxy[3] - b.xyxy[1]), 1) for b in (r.boxes or [])]


def sheet(recs: list[L.Record], prefix: Path, n_sheets: int = 2, seed: int = 0, shuffle: bool = True,
          cols: int = 6, rows: int = 5, tile: int = 320, crop: bool = False):
    """Contact sheets with tier boxes (crop=True: tiles show the first cat box, padded)."""
    from .autolabel import contact_sheets
    rs = list(recs)
    if shuffle:
        rs.sort(key=lambda r: r.path)
        random.Random(seed).shuffle(rs)
    if not crop:
        return contact_sheets(rs, prefix, tile=tile, cols=cols, rows=rows, max_sheets=n_sheets)
    return crop_sheets([(r, (r.boxes or [None])[0], Path(r.path).name) for r in rs], prefix, n_sheets, cols, rows, tile)


def crop_sheets(items, prefix: Path, n_sheets: int = 2, cols: int = 8, rows: int = 6, tile: int = 224):
    """items: [(record, box, caption)] -> tiles of padded box crops."""
    from PIL import Image, ImageDraw
    from .build_dataset import crop_box
    per = cols * rows
    out = []
    for s in range(min(n_sheets, math.ceil(len(items) / per))):
        part = items[s * per:(s + 1) * per]
        sh = Image.new("RGB", (cols * tile, math.ceil(len(part) / cols) * (tile + 14)), (30, 30, 30))
        dr = ImageDraw.Draw(sh)
        for i, (r, b, cap) in enumerate(part):
            try:
                im = L.open_image(r.abspath)
            except Exception:  # noqa: BLE001
                continue
            if b is not None:
                im = crop_box(im, b.xyxy if hasattr(b, "xyxy") else b, pad=0.15)
            elif r.boxes:                       # whole frame: draw the record's boxes
                d_ = ImageDraw.Draw(im)
                lw = max(3, max(im.size) // 200)
                for bb in r.boxes:
                    d_.rectangle(bb.xyxy, outline={"emma": (255, 0, 200), "cat": (255, 150, 0)}.get(bb.label, (0, 220, 0)), width=lw)
            im.thumbnail((tile, tile))
            x, y = (i % cols) * tile, (i // cols) * (tile + 14)
            sh.paste(im, (x + (tile - im.width) // 2, y + (tile - im.height) // 2))
            dr.text((x + 2, y + tile + 1), str(cap)[:38], fill=(230, 230, 230))
        p = Path(f"{prefix}_{s:02d}.jpg")
        p.parent.mkdir(parents=True, exist_ok=True)
        sh.save(p, quality=85)
        out.append(p)
    return out


REVIEW_MAN = L.MANIFEST_DIR / "curated_review"


def write_review(name: str, recs: list[L.Record]) -> Path:
    p = REVIEW_MAN / f"{name}.jsonl"
    L.write_manifest(p, recs)
    log(f"wrote {p} ({len(recs)} records)")
    return p


def nvr_agrees(r: L.Record) -> bool | None:
    """None: no NVR box near this frame; True/False: does one overlap the cat box."""
    from .autolabel import containment
    nv = [b["xyxy"] for b in r.meta.get("protect_boxes") or []]
    if not nv:
        return None
    cats = cat_boxes(r)
    return any(containment(n, c.xyxy) >= 0.3 or iou(n, c.xyxy) >= 0.2 for n in nv for c in cats)


def emma_decision(r: L.Record, t: dict, nvr: bool = False) -> str:
    """For an image whose only possible cat is Emma: 'ok' | review reason | 'drop'.
    r must already carry teacher boxes assigned with label=emma."""
    fl = flagset(r)
    cats = cat_boxes(r)
    if "multi_cat" in fl:
        return "multi_cat"
    if not cats:
        if nvr and r.meta.get("protect_boxes"):
            return "teacher_missed_nvr_box"
        return "drop" if nvr else "no_cat"
    sc = second_cat_candidate(r, t)
    r.meta["second_cat_conf"] = round(sc, 3)
    if sc >= WEAK_CAT:
        return "second_cat_candidate"
    if any(b.label == L.ANIMAL for b in r.boxes or []):
        return "extra_animal"
    c = cats[0].conf or 0.0
    if "class_swap" in fl:
        # the teacher called the only animal a dog/teddy bear (fluffy Emma often is one).
        # Accept when it is confident, alone, and (NVR) the Protect track box agrees.
        if c < EMMA_CONF or (nvr and nvr_agrees(r) is not True):
            return "class_swap"
        r.review = ",".join(f for f in flagset(r) if f != "class_swap") or None
        r.meta["class_swap_accepted"] = cats[0].orig
    if nvr:
        ag = nvr_agrees(r)
        r.meta["nvr_agree"] = ag
        if c < EMMA_CONF and ag is not True:
            return "low_conf"
        if ag is False and c < 0.7:
            return "nvr_disagree"
        return "ok"
    return "ok" if c >= EMMA_CONF else "low_conf"


# ---------------------------------------------------------------- step: emma
def is_junk(name: str) -> bool:
    return name in JUNK or name.startswith(JUNK_PREFIX)


def is_kitten(name: str) -> bool:
    return bool(KITTEN_RE.match(name)) or name in KITTEN_EXTRA


def step_emma(a) -> dict:
    src = raw_lines(L.MANIFEST_DIR / "emma_pet.jsonl")
    recs = [rec_of(d) for d in src]
    junk = [r for r in recs if is_junk(Path(r.path).name)]
    recs = [r for r in recs if not is_junk(Path(r.path).name)]
    T = teacher([r.path for r in recs], "emma_pet")
    keep, rev = [], []
    why = Counter()
    for r in recs:
        t = T.get(r.path)
        name = Path(r.path).name
        r.meta["kitten"] = is_kitten(name)
        r.meta["stratum"] = "emma_pet/kitten" if r.meta["kitten"] else "emma_pet/adult"
        if not t or "error" in t:
            add_flag(r, "unreadable")
            rev.append(r)
            why["unreadable"] += 1
            continue
        r = apply_teacher(r, t, L.EMMA)
        r.meta["box_short"] = short_sides(r)
        d = emma_decision(r, t)
        why[d] += 1
        if d == "ok":
            keep.append(r)
        else:
            add_flag(r, d)
            rev.append(r)
    write_out("emma_pet", keep)
    write_review("emma_pet", rev)
    out = REVIEW / "emma"
    sheet(keep, out / "kept", n_sheets=3)
    sheet([r for r in keep if r.meta["kitten"]], out / "kept_kitten", n_sheets=4, shuffle=False, crop=True)
    sheet(sorted(keep, key=lambda r: cat_boxes(r)[0].conf), out / "kept_lowest_conf", n_sheets=1, shuffle=False)
    for k in sorted(set(why) - {"ok"}):
        sheet([r for r in rev if k in flagset(r)], out / f"review_{k}", n_sheets=2)
    s = {"input": len(src), "junk_excluded": sorted(Path(r.path).name for r in junk), "decisions": dict(why),
         "kept": len(keep), "kept_kitten": sum(r.meta["kitten"] for r in keep),
         "review": len(rev)}
    log(json.dumps(s))
    return s


# ---------------------------------------------------------------- step: protect
def cam_slug(r: L.Record) -> str:
    parts = Path(r.path).parts
    return parts[parts.index("frames") + 1] if "frames" in parts else re.sub(r"\W+", "-", r.meta.get("camera", "?").lower())


def assign_sessions(recs: list[L.Record], gap_s: float = SESSION_GAP_S) -> int:
    """group := protect:<camera>:<first event of the session> (events < gap apart merge)."""
    ev = defaultdict(list)
    for r in recs:
        r.meta.setdefault("event", r.group_key)
        ev[(cam_slug(r), r.meta["event"])].append(r)
    by_cam = defaultdict(list)
    for (cam, e), rs in ev.items():
        ts = [x.meta.get("ts_ms") or 0 for x in rs]
        by_cam[cam].append((min(ts), max(ts), e, rs))
    n = 0
    for cam, evs in by_cam.items():
        evs.sort(key=lambda x: (x[0], x[2]))
        cur_end, cur_name = None, None
        for t0, t1, e, rs in evs:
            if cur_end is None or t0 - cur_end > gap_s * 1000:
                cur_name = f"protect:{cam}:{e.split(':')[-1][:12]}"
                n += 1
            cur_end = t1 if cur_end is None else max(cur_end, t1)
            for x in rs:
                x.group = cur_name
    return n


def thin_session(recs: list[L.Record], T: dict, thr: float, box_iou: float = 0.6, window: int = 60) -> list[L.Record]:
    """Greedy, time-ordered: drop a frame that matches a recently kept one (same number of
    boxes, each box IoU >= box_iou with its partner, thumbnail mean |diff| < thr)."""
    kept: list[tuple[L.Record, np.ndarray]] = []
    for r in sorted(recs, key=lambda r: (r.meta.get("ts_ms") or 0, r.path)):
        th = thumb_of(T[r.path])
        bx = [b.xyxy for b in r.boxes or []]
        dup = False
        for k, kth in kept[-window:]:
            kb = [b.xyxy for b in k.boxes or []]
            if len(kb) != len(bx):
                continue
            if any(max((iou(b, c) for c in kb), default=0.0) < box_iou for b in bx):
                continue
            if float(np.abs(th - kth).mean()) < thr:
                dup = True
                break
        if not dup:
            kept.append((r, th))
    return [k for k, _ in kept]


def farthest_point(recs: list[L.Record], T: dict, n: int, seed: int = 0) -> list[L.Record]:
    if len(recs) <= n:
        return recs
    X = np.stack([thumb_of(T[r.path]).ravel() for r in recs])
    rng = random.Random(seed)
    sel = [rng.randrange(len(recs))]
    d = np.abs(X - X[sel[0]]).mean(1)
    while len(sel) < n:
        i = int(d.argmax())
        sel.append(i)
        d = np.minimum(d, np.abs(X - X[i]).mean(1))
    return [recs[i] for i in sel]


# per camera: (pre-thin fps or None, thumbnail threshold for session thinning)
THIN = {TAPO: (None, 2.0), **{c: (site.THIN_FPS.get(c), 2.0) for c in INDOOR_OTHER}}
OUTDOOR_THIN = (None, 2.0)
THIN_BOX_IOU = 0.7


def step_protect(a) -> dict:
    src = raw_lines(L.MANIFEST_DIR / "protect.jsonl")
    recs = [rec_of(d) for d in src]
    for r in recs:
        if r.review:                       # fetcher notes are not review flags
            r.meta["fetch_note"] = r.review
            r.review = None
        r.meta.setdefault("camera", r.meta.get("camera") or "?")
    n_sessions = assign_sessions(recs)
    pre = []
    for r in recs:
        fps = THIN.get(r.meta["camera"], OUTDOOR_THIN)[0]
        if fps and r.t is not None and round(r.t * 2) % round(2 / fps) != 0:
            continue
        pre.append(r)
    log(f"protect: {len(recs)} frames, {n_sessions} sessions, {len(pre)} after fps pre-thin")
    T = teacher([r.path for r in pre], "protect", thumbs=True)
    approved = set(a.indoor.split(",")) if a.indoor is not None else APPROVED_INDOOR
    approved -= {""}
    labelled, rev, bg = [], [], []
    why = Counter()
    for r in pre:
        t = T.get(r.path)
        cam = r.meta["camera"]
        if not t or "error" in t:
            why[(cam, "unreadable")] += 1
            continue
        if cam == TAPO and r.label == L.BACKGROUND:
            r = apply_teacher(r, t, L.BACKGROUND)
            mx = max((s for _, k, s in dets_of(t) if k in L.COCO_ANIMALS or k == TEDDY), default=0.0)
            r.meta["max_animal_conf"] = round(mx, 3)
            if mx < 0.15 and not r.boxes:
                r.boxes, r.label, r.review = [], L.BACKGROUND, None
                r.meta["stratum"] = "protect/background"
                bg.append(r)
            why[(cam, "bg_ok" if mx < 0.15 and not r.boxes else "bg_has_animal")] += 1
            continue
        indoor = r.meta.get("location") == "indoor"
        if cam == TAPO or (indoor and cam in approved):
            r = apply_teacher(r, t, L.EMMA)
            d = emma_decision(r, t, nvr=True)
            r.meta["box_short"] = short_sides(r)
            ir = bool(r.meta.get("ir"))
            r.meta["stratum"] = "protect/tapo" if cam == TAPO else ("protect/indoor_ir" if ir else "protect/indoor_day")
            why[(cam, d)] += 1
            if d == "drop":
                continue
            if d != "ok":
                add_flag(r, d)
                rev.append(r)
                continue
            labelled.append(r)
        elif indoor:
            # not confirmed single-cat camera: a cat here might be Emma -> cannot be "cat"
            r = apply_teacher(r, t, L.ANIMAL)
            r.meta["box_short"] = short_sides(r)
            why[(cam, "unapproved_indoor")] += 1
            if r.boxes:
                add_flag(r, "unapproved_indoor_camera")
                rev.append(r)
        else:
            r = apply_teacher(r, t, L.ANIMAL)
            r.meta["box_short"] = short_sides(r)
            if not r.boxes:
                why[(cam, "drop_nothing")] += 1
                continue
            r.meta["stratum"] = "protect/outdoor_cat" if r.label == L.CAT else "protect/outdoor_animal"
            why[(cam, r.label)] += 1
            labelled.append(r)
    # near-duplicate thinning inside sessions
    by_sess = defaultdict(list)
    for r in labelled:
        by_sess[(r.meta["camera"], r.group)].append(r)
    kept = []
    for (cam, g), rs in by_sess.items():
        kept += thin_session(rs, T, THIN.get(cam, OUTDOOR_THIN)[1], THIN_BOX_IOU)
    rev_by = defaultdict(list)
    for r in rev:
        rev_by[(r.meta["camera"], r.group)].append(r)
    rev_kept = []
    for (cam, g), rs in rev_by.items():
        rev_kept += thin_session(rs, T, THIN.get(cam, OUTDOOR_THIN)[1], THIN_BOX_IOU)
    bg_kept = farthest_point(sorted(bg, key=lambda r: r.path), T, a.n_background)
    for r in bg_kept:
        r.group = "protect:tapo-background"     # near-identical frames: one group
    out = kept + bg_kept
    write_out("protect", out)
    write_review("protect", rev_kept)
    # sheets
    rd = REVIEW / "protect"
    cams = sorted({r.meta["camera"] for r in out + rev_kept})
    for cam in cams:
        slug = re.sub(r"\W+", "-", cam.lower())
        k = [r for r in kept if r.meta["camera"] == cam]
        sheet(k, rd / f"{slug}_kept", n_sheets=2)
        if any(cat_boxes(r) for r in k):
            sheet([r for r in k if cat_boxes(r)], rd / f"{slug}_kept_catcrops", n_sheets=2, crop=True)
        for fl in sorted({f for r in rev_kept if r.meta["camera"] == cam for f in flagset(r)}):
            sheet([r for r in rev_kept if r.meta["camera"] == cam and fl in flagset(r)], rd / f"{slug}_review_{fl}", n_sheets=1)
    sheet(bg_kept, rd / "tapo_background_kept", n_sheets=2, shuffle=False)
    cnt = Counter((r.meta["camera"], r.label, bool(r.meta.get("ir"))) for r in out)
    s = {"frames": len(recs), "sessions": n_sessions, "after_prethin": len(pre), "teacher": len(T),
         "decisions": {f"{c}|{d}": v for (c, d), v in sorted(why.items())},
         "labelled_before_thin": len(labelled), "kept": len(kept), "background_ok": len(bg), "background_kept": len(bg_kept),
         "review_before_thin": len(rev), "review_kept": len(rev_kept),
         "kept_by_camera_label_ir": {f"{c}|{l}|{'ir' if i else 'day'}": v for (c, l, i), v in sorted(cnt.items())},
         "approved_indoor": sorted(approved)}
    log(json.dumps(s, indent=1))
    (REVIEW / "protect").mkdir(parents=True, exist_ok=True)
    (REVIEW / "protect" / "summary.json").write_text(json.dumps(s, indent=1))
    return s


# ---------------------------------------------------------------- step: public
SUPER = {
    "bird": {"bird", "falcon", "parrot", "swan", "chicken", "owl", "sparrow", "goose", "duck", "penguin", "eagle",
             "raven", "woodpecker", "ostrich", "turkey", "blue jay", "canary", "magpie"},
    "dog": {"dog"},
    "arthropod": {"butterfly", "moths and butterflies", "bee", "spider", "beetle", "dragonfly", "caterpillar",
                  "ladybug", "insect", "ant", "scorpion", "centipede", "tick", "isopod", "worm", "snail", "invertebrate"},
    "marine": {"marine invertebrates", "fish", "goldfish", "jellyfish", "crab", "shellfish", "starfish", "lobster",
               "shark", "rays and skates", "seahorse", "squid", "dolphin", "whale", "sea lion", "harbor seal",
               "marine mammal", "sea turtle"},
    "cattle": {"bull", "cattle", "cow"},
}
SUPER_OF = {c: s for s, cs in SUPER.items() for c in cs}
SOURCE_PRIORITY = {"public/coco": 0, "public/oxford_pets": 1, "public/openimages": 2}


def orig_class(b: L.Box, r: L.Record) -> str:
    if r.source == "public/oxford_pets" and b.label == L.ANIMAL:
        return "dog"                                   # Oxford's non-cats are dog breeds
    return (b.orig or b.label).strip().lower()


def uncovered_teacher(r: L.Record, t: dict, conf: float = 0.5) -> list:
    """Teacher animal detections >= conf that no ground-truth box (any class) covers."""
    from .autolabel import containment
    gt = [b.xyxy for b in r.boxes or []]
    bad = []
    for xy, k, s in dets_of(t):
        if k not in L.COCO_ANIMALS or s < conf:
            continue
        if not any(iou(xy, g) >= 0.3 or containment(xy, g) >= 0.6 for g in gt):
            bad.append((L.COCO_ANIMALS[k], round(s, 2)))
    return bad


def waterfill(sizes: dict, budget: int, weight: dict | None = None) -> dict:
    """Largest cap c with sum(min(n, w*c)) <= budget -> {key: min(n, int(w*c))}."""
    w = {k: (weight or {}).get(k, 1.0) for k in sizes}
    if sum(sizes.values()) <= budget:
        return dict(sizes)
    lo, hi = 0, max(sizes.values())
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if sum(min(n, int(w[k] * mid)) for k, n in sizes.items()) <= budget:
            lo = mid
        else:
            hi = mid - 1
    return {k: min(n, int(w[k] * lo)) for k, n in sizes.items()}


# dogs (the classic cat confuser) and birds (everywhere outdoors) get 3x the per-group cap,
# split over their many classes; everything else 1x
SUPER_WEIGHT = {"dog": 3.0, "bird": 3.0}


def step_public(a) -> dict:
    why = Counter()
    keep: list[L.Record] = []
    cand: list[L.Record] = []
    # COCO: exhaustive over coco80 -> trusted; drop review notes
    for d in raw_lines(L.MANIFEST_DIR / "public_coco.jsonl"):
        if d.get("review"):
            why["coco:review"] += 1
            continue
        cand.append(rec_of(d))
    # Open Images: drop depiction / group_of / review
    for d in raw_lines(L.MANIFEST_DIR / "public_openimages.jsonl"):
        bx = d.get("boxes") or []
        if d.get("review"):
            why["oi:review"] += 1
            continue
        if any(b.get("depiction") for b in bx):
            why["oi:depiction"] += 1
            continue
        if any(b.get("group_of") for b in bx):
            why["oi:group_of"] += 1
            continue
        cand.append(rec_of(d))
    for d in raw_lines(L.MANIFEST_DIR / "public_oxford_pets.jsonl"):
        if d.get("review"):
            why["oxford:review"] += 1
            continue
        cand.append(rec_of(d))
    # teacher check on the non-exhaustive sets
    chk = [r for r in cand if r.source in ("public/openimages", "public/oxford_pets")]
    T = teacher([r.path for r in chk], "public")
    ok = []
    for r in cand:
        if r.source in ("public/openimages", "public/oxford_pets"):
            t = T.get(r.path)
            if not t or "error" in t:
                why[f"{r.source}:unreadable"] += 1
                continue
            bad = uncovered_teacher(r, t)
            if bad:
                why[f"{r.source}:teacher_uncovered"] += 1
                r.meta["teacher_uncovered"] = bad
                continue
        ok.append(r)
    # Commons cats: unboxed -> teacher boxes
    com = [rec_of(d) for d in raw_lines(L.MANIFEST_DIR / "public_commons.jsonl")]
    TC = teacher([r.path for r in com], "commons")
    for r in com:
        t = TC.get(r.path)
        if not t or "error" in t:
            why["commons:unreadable"] += 1
            continue
        r = apply_teacher(r, t, L.CAT)
        if not cat_boxes(r) or flagset(r) & {"no_animal", "class_swap"}:
            why["commons:no_cat"] += 1
            continue
        keep.append(r)
    # class balance: all cat images; non-cat images water-filled per super-group, then class
    cats = [r for r in ok if r.label == L.CAT]
    bgs = [r for r in ok if r.label == L.BACKGROUND]
    anim = [r for r in ok if r.label == L.ANIMAL]
    freq = Counter(orig_class(b, r) for r in anim for b in r.boxes or [])
    by_cls = defaultdict(list)
    for r in anim:
        cs = {orig_class(b, r) for b in r.boxes or []}
        prim = min(cs, key=lambda c: (freq[c], c)) if cs else "animal"
        r.meta["primary_class"] = prim
        by_cls[prim].append(r)
    others = 0
    for name in ("emma_pet", "protect"):
        p = CUR_DIR / f"{name}.jsonl"
        if p.exists():
            others += sum(1 for _ in open(p))
        else:
            others += {"emma_pet": 700, "protect": 7000}[name]
    budget = max(0, a.det_target - len(cats) - len(bgs) - len(keep) - others)
    sup_sizes = Counter()
    for c, rs in by_cls.items():
        sup_sizes[SUPER_OF.get(c, c)] += len(rs)
    sup_alloc = waterfill(dict(sup_sizes), budget, SUPER_WEIGHT)
    chosen = []
    rng = random.Random(0)
    alloc_cls = {}
    for s, n in sup_alloc.items():
        members = {c: len(rs) for c, rs in by_cls.items() if SUPER_OF.get(c, c) == s}
        alloc_cls.update(waterfill(members, n))
    for c, rs in by_cls.items():
        rs.sort(key=lambda r: r.path)
        rng.shuffle(rs)
        # round-robin over sources (COCO first) so e.g. dogs are COCO + Oxford pets + Open Images
        rank, seen = {}, Counter()
        for r in rs:
            rank[id(r)] = seen[r.source]
            seen[r.source] += 1
        rs.sort(key=lambda r: (rank[id(r)], SOURCE_PRIORITY.get(r.source, 9)))
        chosen += rs[:alloc_cls[c]]
    for r in cats + bgs + chosen:
        r.meta["stratum"] = f"{r.source}/{r.label}"
    for r in keep:
        r.meta["stratum"] = f"{r.source}/{r.label}"
    out = cats + bgs + chosen + keep
    write_out("public", out)
    rd = REVIEW / "public"
    dropped = [r for r in cand if r.meta.get("teacher_uncovered")]
    for r in dropped:                                  # show the teacher's extra boxes
        t = T[r.path]
        r.boxes = (r.boxes or []) + [L.Box(xy, L.ANIMAL, s, "teacher:" + L.COCO_ANIMALS[k]) for xy, k, s in dets_of(t)
                                     if k in L.COCO_ANIMALS and s >= 0.5]
    sheet(dropped, rd / "dropped_teacher_uncovered", n_sheets=2)
    sheet([r for r in keep], rd / "commons_kept", n_sheets=1)
    s = {"dropped": dict(why), "teacher_checked": len(chk), "cats": Counter(r.source for r in cats),
         "background": len(bgs), "commons_kept": len(keep), "animal_candidates": len(anim),
         "animal_budget": budget, "animal_chosen": len(chosen),
         "chosen_by_super": dict(Counter(SUPER_OF.get(r.meta["primary_class"], r.meta["primary_class"]) for r in chosen).most_common()),
         "chosen_by_class": dict(Counter(r.meta["primary_class"] for r in chosen).most_common()),
         "chosen_by_source": dict(Counter(r.source for r in chosen)), "total": len(out)}
    log(json.dumps(s, indent=1, default=str))
    rd.mkdir(parents=True, exist_ok=True)
    (rd / "summary.json").write_text(json.dumps(s, indent=1, default=str))
    return s


# ---------------------------------------------------------------- step: lookalike
CLIP_MODEL, CLIP_PRETRAINED = "ViT-H-14-quickgelu", "dfn5b"
TEMPLATES = ["a photo of a {}.", "a close-up photo of a {}.", "a blurry photo of a {}.", "a photo of a {}, a type of pet."]
# coat class -> (tier group, phrasings). Emma = semi-longhair dilute calico, mostly white.
COATS = {
    "calico": ("strong", ["calico cat", "white cat with orange and black patches", "tricolor calico cat with lots of white"]),
    "dilute calico": ("strong", ["dilute calico cat", "white cat with grey and cream patches",
                                 "tricolor cat with white, blue-grey and cream fur", "white cat with grey tabby and apricot patches"]),
    "torbie and white": ("near", ["white cat with patches of brown tabby and orange", "tortoiseshell tabby cat with white chest and paws"]),
    "cream and white": ("near", ["cream and white cat", "white cat with pale orange cream patches", "buff and white cat"]),
    "grey tabby and white": ("near", ["grey tabby and white cat", "silver tabby and white cat", "white cat with grey tabby patches"]),
    "grey and white": ("near", ["grey and white bicolor cat", "blue and white cat"]),
    "black": ("other", ["black cat", "solid black cat"]),
    "tuxedo": ("other", ["black and white tuxedo cat", "black and white cat"]),
    "orange tabby": ("other", ["orange tabby cat", "ginger cat", "red tabby cat"]),
    "orange and white": ("other", ["orange and white cat", "ginger and white cat"]),
    "brown tabby": ("other", ["brown tabby cat", "brown mackerel tabby cat", "tabby cat"]),
    "brown tabby and white": ("other", ["brown tabby and white cat", "tabby cat with white chest and paws"]),
    "grey tabby": ("other", ["grey tabby cat", "silver tabby cat"]),
    "solid grey": ("other", ["solid grey cat", "russian blue cat", "blue british shorthair cat"]),
    "white": ("other", ["solid white cat", "all white cat"]),
    "colourpoint": ("other", ["siamese cat", "colourpoint cat with dark face and ears", "ragdoll cat", "birman cat",
                              "himalayan cat"]),
    "tortoiseshell": ("other", ["tortoiseshell cat", "tortie cat with black and orange mottled fur"]),
    "cream": ("other", ["cream cat", "cream tabby cat"]),
    "spotted": ("other", ["bengal cat", "spotted tabby cat", "egyptian mau cat"]),
    "ticked": ("other", ["abyssinian cat", "ticked tabby cat"]),
    "hairless": ("other", ["sphynx cat", "hairless cat"]),
}
HAIR = {"long": ["long-haired cat", "fluffy long-haired cat", "semi-longhair cat with a bushy tail"],
        "short": ["short-haired cat", "sleek short-haired cat"]}
AGE = {"kitten": ["kitten", "small young kitten"], "adult": ["adult cat", "grown-up cat"]}
CLIP_MIN_SIDE = 40          # smaller boxes are not judged (tier "other", meta.box_coat = "unknown")


def _clip():
    import open_clip
    import torch
    model, _, pre = open_clip.create_model_and_transforms(CLIP_MODEL, pretrained=CLIP_PRETRAINED)
    model = model.cuda().eval().half()
    tok = open_clip.get_tokenizer(CLIP_MODEL)
    return model, pre, tok, torch


def _text_bank(model, tok, torch, classes: dict) -> tuple[list[str], "np.ndarray"]:
    names, embs = [], []
    with torch.no_grad():
        for name, phr in classes.items():
            phr = phr[1] if isinstance(phr, tuple) else phr
            t = tok([tp.format(p) for p in phr for tp in TEMPLATES]).cuda()
            e = model.encode_text(t).float()
            e = e / e.norm(dim=-1, keepdim=True)
            e = e.mean(0)
            embs.append((e / e.norm()).cpu().numpy())
            names.append(name)
    return names, np.stack(embs)


def _load_crop(job):
    from .build_dataset import crop_box
    path, xy = job
    try:
        return crop_box(L.open_image(path), list(xy))
    except Exception as exc:
        raise ValueError(f"cannot load crop {path!r} at {xy}") from exc


def _crop_key(path, xy):
    # Padding and squaring happen before coordinate rounding in crop_box.
    return json.dumps([path, [float(v) for v in xy]], separators=(",", ":"))


def _missing_crops(items, cache):
    unique = dict.fromkeys((path, tuple(xy)) for path, xy in items)
    return [job for job in unique if _crop_key(*job) not in cache]


@contextmanager
def _cache_output(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        try:
            yield out
            out.flush()
            os.replace(out.name, path)
        finally:
            Path(out.name).unlink(missing_ok=True)


class _CropDS:
    """Padded square crops for CLIP (module level: picklable for forkserver workers)."""

    def __init__(self, todo, pre):
        self.todo, self.pre = todo, pre

    def __len__(self):
        return len(self.todo)

    def __getitem__(self, i):
        return self.pre(_load_crop(self.todo[i])), i


def clip_embed(items: list[tuple[str, list[float]]], model, pre, torch, batch: int = 128) -> "np.ndarray":
    """items: (path, xyxy) -> L2-normalised image embeddings of padded square crops.
    Cached per (path, box) in data/cache/curate/clip_<model>_v2.npz."""
    from torch.utils.data import DataLoader
    cf = CACHE / f"clip_{CLIP_MODEL}_{CLIP_PRETRAINED}_v2.npz"
    cache = {}
    if cf.exists():
        with np.load(cf, allow_pickle=False) as z:
            cache = dict(zip(z["keys"].tolist(), z["emb"]))
    todo = _missing_crops(items, cache)

    if todo:
        log(f"clip: embedding {len(todo)} crops ({len(cache)} cached)")
        dl = DataLoader(_CropDS(todo, pre), batch_size=batch, num_workers=6, multiprocessing_context="fork")
        t0 = time.time()
        with torch.no_grad():
            for bi, (x, idx) in enumerate(dl):
                e = model.encode_image(x.cuda().half()).float()
                e = (e / e.norm(dim=-1, keepdim=True)).cpu().numpy().astype(np.float16)
                for j, i in enumerate(idx.tolist()):
                    cache[_crop_key(*todo[i])] = e[j]
                if bi % 20 == 0:
                    log(f"clip {min((bi + 1) * batch, len(todo))}/{len(todo)} {time.time() - t0:.0f}s")
        keys = list(cache)
        with _cache_output(cf) as out:
            np.savez(out, keys=np.array(keys), emb=np.stack([cache[k] for k in keys]))
    return np.stack([cache[_crop_key(p, xy)] for p, xy in items]).astype(np.float32) if items else np.zeros((0, 1024), np.float32)


def softmax(x, axis=-1):
    x = x - x.max(axis, keepdims=True)
    e = np.exp(x)
    return e / e.sum(axis, keepdims=True)


def tier_of(coat_p: dict, long_p: float, sim_z: float) -> tuple[str, str]:
    """(tier, reason). coat_p: coat class -> prob (softmax at CLIP_SCALE); sim_z: similarity to
    the adult-Emma prototype as a z-score over all non-Emma cat crops.
    Thresholds were set by eye on contact sheets (data/review/curate/lookalike/)."""
    p_strong = coat_p["calico"] + coat_p["dilute calico"]
    top = max(coat_p, key=coat_p.get)
    comp = sum(coat_p[c] for c in STRONG_COMPETITORS)
    if COATS[top][0] == "strong" and p_strong >= LK["strong_p"] and sim_z >= LK["strong_min_z"] \
            and comp < LK["strong_max_comp"]:
        return "strong", f"{top} {p_strong:.2f}"
    if p_strong >= LK["near_calico_p"]:
        return "near", f"calico-ish {p_strong:.2f}"
    if top in ("cream and white", "grey tabby and white") and coat_p[top] >= LK["near_p"] and long_p >= LK["long_p"]:
        return "near", f"{top} longhair {coat_p[top]:.2f}"
    if top == "torbie and white" and coat_p[top] >= LK["near_p"]:
        return "near", f"{top} {coat_p[top]:.2f}"
    if sim_z >= LK["sim_only_z"]:
        return "near", f"emma-sim z={sim_z:.1f}"
    return "other", top


CLIP_SCALE = 100.0           # the dfn5b checkpoint loads logit_scale at its init value (14.3); use CLIP's 100
# grey tabbies and black-and-white bicolours were the false "strong" calicos on the sheets
STRONG_COMPETITORS = ("grey tabby", "solid grey", "grey tabby and white", "tuxedo", "black", "brown tabby",
                      "brown tabby and white", "grey and white")
LK = {"strong_p": 0.80, "strong_min_z": 0.75, "strong_max_comp": 0.045, "near_calico_p": 0.40, "near_p": 0.45, "long_p": 0.5,
      "sim_only_z": 3.0, "different_p": 0.6, "different_max_z": 1.0}
DIFFERENT_COATS = {"black", "tuxedo", "orange tabby", "brown tabby", "solid grey", "colourpoint", "spotted",
                   "ticked", "hairless", "tortoiseshell", "grey tabby", "orange and white"}


# ---- species check of outdoor NVR boxes (the COCO teacher calls raccoons, squirrels, birds
# and cat-shaped objects "cat"); CLIP decides: cat / other animal / not an animal.
SPECIES = {
    "cat": ["cat", "domestic cat", "black cat", "grey cat", "tuxedo cat"],
    "dog": ["dog", "black dog"],
    "raccoon": ["raccoon"],
    "squirrel": ["squirrel"],
    "bird": ["bird", "flying bird", "crow"],
    "opossum": ["opossum"],
    "skunk": ["skunk"],
    "fox": ["fox"],
    "rabbit": ["rabbit"],
    "deer": ["deer"],
    "statue": ["cat statue", "seasonal decoration", "figurine", "garden ornament"],
    "person": ["person", "person's legs"],
    "nothing": ["empty floor", "empty pavement", "patch of ground", "shadow on the ground", "door mat"],
}
SPECIES_TEMPLATES = ["a security camera photo of a {}.", "a photo of a {}.", "a blurry night photo of a {}."]
NOT_ANIMAL = {"statue", "person", "nothing"}
CAT_LOOKALIKE_SPECIES = {"dog", "skunk", "fox", "opossum"}


def verify_outdoor(model, pre, tok, torch, scale) -> dict:
    p = CUR_DIR / "protect.jsonl"
    rs = list(L.iter_manifest(p))
    names, embs = [], []
    with torch.no_grad():
        for n, phr in SPECIES.items():
            t = tok([tp.format(x) for x in phr for tp in SPECIES_TEMPLATES]).cuda()
            e = model.encode_text(t).float()
            e = e / e.norm(dim=-1, keepdim=True)
            e = e.mean(0)
            embs.append((e / e.norm()).cpu().numpy())
            names.append(n)
    ST = np.stack(embs)
    items, where = [], []
    for ri, r in enumerate(rs):
        if r.meta.get("location") != "outdoor" or not r.boxes:
            continue
        for bi, b in enumerate(r.boxes):
            items.append((r.path, b.xyxy))
            where.append((ri, bi))
    X = clip_embed(items, model, pre, torch)
    P = softmax(scale * X @ ST.T)
    act = Counter()
    changed = defaultdict(dict)
    for k, (ri, bi) in enumerate(where):
        top = names[int(P[k].argmax())]
        pt = float(P[k].max())
        b = rs[ri].boxes[bi]
        if pt < 0.5 or (b.label == L.CAT and top in CAT_LOOKALIKE_SPECIES):
            # CLIP calls small/dark black cats "dog"/"skunk" at night: never demote a teacher
            # cat on that alone, just keep it out of training
            changed[ri][bi] = ("uncertain", top, pt)
        elif top == "cat":
            changed[ri][bi] = ("cat", top, pt)
        elif top in NOT_ANIMAL:
            changed[ri][bi] = ("drop", top, pt)
        else:
            changed[ri][bi] = ("animal", top, pt)
        act[(b.label, changed[ri][bi][0], top)] += 1
    keep, gone = [], []
    for ri, r in enumerate(rs):
        if ri not in changed:
            keep.append(r)
            continue
        nb, sp, unc = [], [], False
        for bi, b in enumerate(r.boxes):
            what, top, pt = changed[ri][bi]
            if what == "drop":
                continue
            if what == "uncertain":
                unc = True
            elif what == "cat":
                b.label = L.CAT
            else:
                b.label, b.orig = L.ANIMAL, top
            nb.append(b)
            sp.append(f"{top}:{pt:.2f}")
        r.meta["clip_species"] = sp
        if not nb:
            add_flag(r, "species_not_animal")
            gone.append(r)
            continue
        r.boxes = nb
        r.label = L.most_specific(b.label for b in nb)
        r.meta["stratum"] = "protect/outdoor_cat" if r.label == L.CAT else "protect/outdoor_animal"
        r.meta["box_short"] = short_sides(r)
        if unc:
            add_flag(r, "uncertain")          # excluded from det and kept out of the id crops below
            add_flag(r, "species_uncertain")
        keep.append(r)
    write_out("protect", keep)
    old = list(L.iter_manifest(REVIEW_MAN / "protect.jsonl")) if (REVIEW_MAN / "protect.jsonl").exists() else []
    old = [r for r in old if "species_not_animal" not in flagset(r)]
    write_review("protect", old + gone)
    rd = REVIEW / "protect"
    disp = [(rs[ri], items[k][1], f"{changed[ri][bi][1]} {changed[ri][bi][2]:.2f}", changed[ri][bi][0])
            for k, (ri, bi) in enumerate(where)]
    random.Random(0).shuffle(disp)
    for what in ("cat", "animal", "drop", "uncertain"):
        crop_sheets([d[:3] for d in disp if d[3] == what], rd / f"outdoor_species_{what}", n_sheets=1)
    s = {"outdoor_boxes": len(items), "actions": {f"{a_}->{b_} ({c_})": v for (a_, b_, c_), v in sorted(act.items())},
         "records_dropped": len(gone), "records_kept": len(keep)}
    log(json.dumps(s, indent=1))
    return s


NEAR_DUP = 0.95             # CLIP cosine above which two cat crops are the same photo/shot


def near_dup_clusters(X: "np.ndarray", recs_of: list, thr: float, torch) -> list:
    """Union-find over crop pairs with cosine >= thr that belong to different records."""
    from .build_dataset import UnionFind
    uf = UnionFind()
    Xt = torch.from_numpy(X).cuda().half()
    n_pairs = 0
    for i0 in range(0, len(X), 4096):
        S = Xt[i0:i0 + 4096] @ Xt.T
        ii, jj = torch.nonzero(S >= thr, as_tuple=True)
        for i, j in zip((ii + i0).tolist(), jj.tolist()):
            if j > i and recs_of[i] != recs_of[j]:
                uf.union(recs_of[i], recs_of[j])
                n_pairs += 1
    groups = defaultdict(list)
    for r in set(recs_of):
        groups[uf.find(r)].append(r)
    out = {}
    for root, members in groups.items():
        if len(members) > 1:
            for m in members:
                out[m] = f"clip:{root[0]}:{root[1]}"
    return out, n_pairs


def step_lookalike(a) -> dict:
    from .build_dataset import crop_box  # noqa: F401  (import check before the GPU work)
    model, pre, tok, torch = _clip()
    coat_names, coat_T = _text_bank(model, tok, torch, COATS)
    hair_names, hair_T = _text_bank(model, tok, torch, HAIR)
    age_names, age_T = _text_bank(model, tok, torch, AGE)
    scale = CLIP_SCALE
    species = verify_outdoor(model, pre, tok, torch, scale)
    # ---- Emma prototype from adult emma_pet crops (+ kitten probability for every emma photo)
    em = list(L.iter_manifest(CUR_DIR / "emma_pet.jsonl"))
    emr = list(L.iter_manifest(REVIEW_MAN / "emma_pet.jsonl")) if (REVIEW_MAN / "emma_pet.jsonl").exists() else []
    e_items = [(r.path, cat_boxes(r)[0].xyxy) for r in em]
    E = clip_embed(e_items, model, pre, torch)
    adult = np.array([not r.meta.get("kitten") for r in em])
    proto = E[adult].mean(0)
    proto /= np.linalg.norm(proto)
    e_age = softmax(scale * E @ age_T.T)[:, age_names.index("kitten")]
    e_coat = softmax(scale * E @ coat_T.T)
    for r, pk, pc in zip(em, e_age, e_coat):
        r.meta["clip_kitten_p"] = round(float(pk), 3)
        r.meta["clip_coat"] = coat_names[int(pc.argmax())]
    write_out("emma_pet", em)
    # ---- every non-Emma cat box in curated public + protect (outdoor)
    srcs = {"public": list(L.iter_manifest(CUR_DIR / "public.jsonl")),
            "protect": list(L.iter_manifest(CUR_DIR / "protect.jsonl"))}
    items, where = [], []
    for name, rs in srcs.items():
        for ri, r in enumerate(rs):
            if r.label != L.CAT:
                continue
            for bi, b in enumerate(r.boxes or []):
                if b.label == L.CAT and min(b.xyxy[2] - b.xyxy[0], b.xyxy[3] - b.xyxy[1]) >= CLIP_MIN_SIDE:
                    items.append((r.path, b.xyxy))
                    where.append((name, ri, bi))
    X = clip_embed(items, model, pre, torch)
    coat = softmax(scale * X @ coat_T.T)
    hair = softmax(scale * X @ hair_T.T)[:, hair_names.index("long")]
    sim = X @ proto
    nd, nd_pairs = near_dup_clusters(X, [(n, ri) for n, ri, _ in where], NEAR_DUP, torch)
    mu, sd = float(sim.mean()), float(sim.std())
    mono = np.zeros(len(X), np.float32)
    if LK_V2:                       # v2: keep v1's normalisation so the same crop gets the same z
        mu, sd = float(LK_V2["mu"]), float(LK_V2["sd"])
        mono_names, mono_T = _text_bank(model, tok, torch, MONO)
        mono = softmax(scale * X @ mono_T.T)[:, mono_names.index("mono")]
    simz = (sim - mu) / sd
    e_sim = E @ proto
    rows = []
    for k, (name, ri, bi) in enumerate(where):
        cp = dict(zip(coat_names, coat[k].tolist()))
        tier, why = tier_of(cp, float(hair[k]), float(simz[k]))
        top = max(cp, key=cp.get)
        fluffy = bool(LK_V2) and top in FLUFFY_COATS and float(hair[k]) >= LK["long_p"]
        if fluffy and tier == "other" and top in FLUFFY_TIER_COATS:
            # v2 confuser tier: fluffy white / grey-and-white / cream long-hairs (v2b scored such cats 95-97%)
            tier, why = "near", f"fluffy light longhair {top} {cp[top]:.2f}"
        different = (tier == "other" and top in DIFFERENT_COATS and cp[top] >= LK["different_p"]
                     and simz[k] <= LK["different_max_z"])
        rows.append({"src": name, "ri": ri, "bi": bi, "tier": tier, "why": why, "coat": top, "coat_p": round(cp[top], 3),
                     "p_calico": round(cp["calico"] + cp["dilute calico"], 3), "long_p": round(float(hair[k]), 3),
                     "sim": round(float(sim[k]), 4), "sim_z": round(float(simz[k]), 2), "different": bool(different),
                     "fluffy_light": fluffy, "mono_p": round(float(mono[k]), 3)})
    # write back per box + per record
    rank = {"strong": 2, "near": 1, "other": 0}
    per_rec = defaultdict(dict)
    for x in rows:
        per_rec[(x["src"], x["ri"])][x["bi"]] = x
    for name, rs in srcs.items():
        for ri, r in enumerate(rs):
            for kk in ("box_tier", "box_coat", "box_clip", "lookalike_tier", "different", "near_dup"):
                r.meta.pop(kk, None)
            if (name, ri) in nd:
                r.meta["near_dup"] = nd[(name, ri)]
            if r.label != L.CAT:
                r.lookalike = None
                continue
            bx = per_rec.get((name, ri), {})
            tiers, coats_, clipm = [], [], []
            for bi, b in enumerate(r.boxes or []):
                x = bx.get(bi)
                if b.label != L.CAT:
                    tiers.append(None); coats_.append(None); clipm.append(None)  # noqa: E702
                elif x is None:
                    tiers.append("other"); coats_.append("unknown"); clipm.append(None)  # noqa: E702
                else:
                    tiers.append(x["tier"]); coats_.append(x["coat"])  # noqa: E702
                    clipm.append({k: x[k] for k in ("coat_p", "p_calico", "long_p", "sim", "sim_z", "why", "different",
                                                    "fluffy_light", "mono_p")})
            r.meta["box_tier"], r.meta["box_coat"], r.meta["box_clip"] = tiers, coats_, clipm
            if name == "protect" and r.meta.get("location") == "outdoor":
                # outdoor cats are a handful of individuals seen on many days:
                # one group per coat so an individual never straddles splits
                big = max((bi for bi, b in enumerate(r.boxes or []) if b.label == L.CAT),
                          key=lambda bi: (r.boxes[bi].xyxy[2] - r.boxes[bi].xyxy[0]) * (r.boxes[bi].xyxy[3] - r.boxes[bi].xyxy[1]))
                c = coats_[big] or "unknown"
                bucket = {"black": "black", "tuxedo": "tuxedo", "solid grey": "grey", "grey tabby": "grey",
                          "grey and white": "grey"}.get(c, "other")
                r.meta.setdefault("session", r.group)
                r.group = f"protect:outdoor_cat:{bucket}"
            best = max((t for t in tiers if t), key=lambda t: rank[t], default="other")
            r.meta["lookalike_tier"] = best
            r.lookalike = best in ("strong", "near")
            if best != "other":
                r.meta["stratum"] = f"lookalike/{best}"
        write_out(name, rs)
    # ---- sheets + summary
    rd = REVIEW / "lookalike"
    rng = random.Random(0)

    def items_of(sel, cap=None):
        sel = list(sel)
        return [(srcs[x["src"]][x["ri"]], srcs[x["src"]][x["ri"]].boxes[x["bi"]],
                 f"{x['coat'][:10]} c{x['p_calico']:.2f} z{x['sim_z']:.1f} L{x['long_p']:.1f}") for x in sel]

    for tier in ("strong", "near", "other"):
        sel = [x for x in rows if x["tier"] == tier]
        rng.shuffle(sel)
        crop_sheets(items_of(sel), rd / f"{tier}_random", n_sheets=3 if tier != "other" else 2)
    sel = sorted([x for x in rows if x["tier"] == "strong"], key=lambda x: -x["p_calico"])
    crop_sheets(items_of(sel), rd / "strong_top", n_sheets=2)
    sel = sorted([x for x in rows if x["tier"] == "strong"], key=lambda x: x["p_calico"])
    crop_sheets(items_of(sel), rd / "strong_borderline", n_sheets=1)
    sel = [x for x in rows if x["different"]]
    rng.shuffle(sel)
    crop_sheets(items_of(sel), rd / "different_random", n_sheets=2)
    sel = sorted([x for x in rows if x["tier"] == "other"], key=lambda x: -x["p_calico"])
    crop_sheets(items_of(sel), rd / "other_most_calico", n_sheets=1)
    sel = sorted([x for x in rows if x["tier"] == "other"], key=lambda x: -x["sim_z"])
    crop_sheets(items_of(sel), rd / "other_most_emma_sim", n_sheets=1)
    if LK_V2:
        sel = [x for x in rows if x["fluffy_light"]]
        rng.shuffle(sel)
        crop_sheets(items_of(sel), rd / "fluffy_light_random", n_sheets=2)
        sel = [x for x in rows if x["mono_p"] >= 0.7]
        rng.shuffle(sel)
        crop_sheets(items_of(sel), rd / "greyscale_random", n_sheets=1)
    # emma: kitten candidates among photos without a dated kitten filename
    cand = sorted([(r, p) for r, p in zip(em, e_age) if not r.meta.get("kitten")], key=lambda x: -x[1])
    crop_sheets([(r, cat_boxes(r)[0], f"{Path(r.path).name[:24]} k{p:.2f}") for r, p in cand[:96]],
                REVIEW / "emma" / "kitten_candidates", n_sheets=2)
    by = Counter((x["src"], srcs[x["src"]][x["ri"]].source, x["tier"]) for x in rows)
    s = {"outdoor_species": species, "near_dup_pairs": nd_pairs, "near_dup_records": len(nd),
         "boxes_scored": len(rows), "boxes_too_small": sum(1 for name, rs in srcs.items() for r in rs if r.label == L.CAT
                                                          for b in r.boxes or [] if b.label == L.CAT) - len(rows),
         "tiers": dict(Counter(x["tier"] for x in rows)), "different": sum(x["different"] for x in rows),
         "by_source_tier": {f"{a_}|{b_}|{c_}": v for (a_, b_, c_), v in sorted(by.items())},
         "records_by_tier": dict(Counter(r.meta.get("lookalike_tier") for rs in srcs.values() for r in rs if r.label == L.CAT)),
         "emma_sim_mean": float(e_sim.mean()), "emma_sim_z_median": float(np.median((e_sim - mu) / sd)),
         "emma_top_coat": dict(Counter(r.meta["clip_coat"] for r in em)),
         "nonemma_sim_mean": mu, "nonemma_sim_sd": sd, "rules": LK, "model": f"{CLIP_MODEL}/{CLIP_PRETRAINED}",
         "fluffy_light": sum(x.get("fluffy_light", False) for x in rows), "greyscale_ge_0.7": sum(x.get("mono_p", 0) >= 0.7 for x in rows)}
    rd.mkdir(parents=True, exist_ok=True)
    with open(rd / "scores.jsonl", "w") as f:
        for x in rows:
            r = srcs[x["src"]][x["ri"]]
            f.write(json.dumps({"path": r.path, "source": r.source, "box": x["bi"], **{k: v for k, v in x.items() if k not in ("ri", "bi")}}) + "\n")
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


# ======================================================================== dataset v2
# (stage-3 agent, 2026-11-27) Everything v2 lives in data/manifests/v2/ (raw, newly fetched) and
# data/manifests/curated_v2/ (dataset inputs); v1's curated/ stays untouched so v1 rebuilds as before.
#   python -m emmanet.curate fetch2      # COCO teddy/no-animal pool, OI toys/figurines, OI image-level cats (network)
#   python -m emmanet.curate neg2        # hard negatives: teacher + det_v1 + CLIP real-vs-depiction, Bear audit
#   python -m emmanet.curate audit2      # det_v1 + id_v2b over every indoor/Tapo emma frame -> flag sheets
#   python -m emmanet.curate promote2    # review piles -> emma (det_v1 boxes, provenance labels), train/val only
#   python -m emmanet.curate cats2       # teacher boxes + CLIP photo check on the new OI cats
#   python -m emmanet.curate lookalike2  # tiers over the whole cat pool (+ fluffy_light tag) -> curated_v2/
V2RAW = L.MANIFEST_DIR / "v2"
CUR2 = L.MANIFEST_DIR / "curated_v2"
REVIEW2 = L.DATA_ROOT / "review" / "v2" / "curation"   # build_dataset owns the top level of review/v2/
DET_V1 = L.DATA_ROOT / "weights" / "det_v1.pt"
ID_V2B = L.DATA_ROOT / "weights" / "id_v2b.pt"
PUB = L.DATA_ROOT / "raw" / "public"
OI_META_DIR = PUB / "openimages" / "meta"
OI_NEW = PUB / "openimages" / "images_v2"      # every file here was fetched for v2 (never seen by v1)
COCO_ANIMAL_IDS = set(range(16, 26))            # bird .. giraffe (COCO category ids)
COCO_TEDDY_ID = 88
MID = {"cat": "/m/01yrx", "teddy": "/m/0kmg4", "stuffed": "/m/021mh_", "plush": "/m/025rgl",
       "animal_figure": "/m/0h8m7cs", "cat_toy": "/m/0h8nm3l", "figurine": "/m/01xmqj", "statue": "/m/013_1c",
       "sculpture": "/m/06msq", "bronze": "/m/01yx86", "carving": "/m/0jwzhtg", "toy": "/m/0138tl", "doll": "/m/0167gd"}
TOY_PRIO = {"animal_figure": 0, "stuffed": 0, "teddy": 0, "plush": 0, "cat_toy": 0,
            "figurine": 1, "statue": 1, "sculpture": 1, "bronze": 1, "carving": 1, "toy": 2, "doll": 2}


def _h01(s: str) -> float:
    return L.stable_hash(s) / 2 ** 64


def _known_paths() -> set[str]:
    out = set()
    for p in L.MANIFEST_DIR.glob("public_*.jsonl"):
        with open(p) as f:
            for line in f:
                out.add(json.loads(line)["path"])
    return out


def step_fetch2(a) -> dict:
    from . import fetch_public as FP
    V2RAW.mkdir(parents=True, exist_ok=True)
    known = _known_paths()
    s = {}
    # ---- COCO: every teddy-bear image without an animal + a random no-animal mining pool
    plans = []
    for split in ("train2017", "val2017"):
        d = json.loads((PUB / "coco" / "annotations" / f"instances_{split}.json").read_text())
        cats = {c["id"]: c["name"] for c in d["categories"]}
        lic = {x["id"]: x["name"] for x in d["licenses"]}
        anns = defaultdict(set)
        for x in d["annotations"]:
            anns[x["image_id"]].add(x["category_id"])
        for im in d["images"]:
            cs = anns.get(im["id"], set())
            if cs & COCO_ANIMAL_IDS:
                continue
            p = f"raw/public/coco/images/{split}/{im['file_name']}"
            if p in known:
                continue
            plans.append((split, im, sorted(cats[c] for c in cs), lic.get(im.get("license")), COCO_TEDDY_ID in cs))
        del d
    teddy = [x for x in plans if x[4]]
    pool = sorted([x for x in plans if not x[4]], key=lambda x: _h01(f"coco-mine:{x[1]['id']}"))[:a.coco_mine]
    sel = teddy + pool
    jobs = [(f"https://s3.amazonaws.com/images.cocodataset.org/{sp}/{im['file_name']}",
             PUB / "coco" / "images" / sp / im["file_name"]) for sp, im, *_ in sel]
    ok, failed = FP.fetch_many(jobs, a.workers, "coco v2", check=FP.check_jpeg)
    recs = []
    for sp, im, names, li, is_teddy in sel:
        p = PUB / "coco" / "images" / sp / im["file_name"]
        if not p.exists():
            continue
        recs.append({"path": L.rel_to_data(p), "source": "public/coco", "label": "background", "boxes": [],
                     "box_source": "dataset", "group": f"coco:{im['id']}", "width": im["width"], "height": im["height"],
                     "meta": {"coco_id": im["id"], "split_hint": sp, "license": li, "coco_url": im.get("coco_url"),
                              "other_classes": names, "boxes_exhaustive": "coco80",
                              "negative_kind": "teddy_bear" if is_teddy else "mine_pool", "v2_new": True}})
    FP.write_jsonl(V2RAW / "coco_extra.jsonl", recs)
    s["coco"] = {"teddy_no_animal_new": len(teddy), "mine_pool": len(pool), "fetched_ok": ok, "failed": len(failed),
                 "records": len(recs)}
    log(json.dumps(s["coco"]))
    # ---- Open Images image-level labels (filtered stream of oidv7 human labels, see README)
    inv = {v: k for k, v in MID.items()}
    pos = defaultdict(set)
    split_of = {}
    with open(OI_META_DIR / "v2-imagelabels-filtered.csv") as f:
        for line in f:
            sp, iid, _src, mid, conf = line.strip().split(",")
            if float(conf) >= 0.5 and mid in inv:
                pos[iid].add(inv[mid])
                split_of[iid] = {"val": "validation"}.get(sp, sp)
    on_disk = {Path(p).stem for p in known if p.startswith("raw/public/openimages/")}
    boxed_real, boxed_any = set(), set()
    for sp in ("train", "validation", "test"):
        with open(OI_META_DIR / f"animal-boxes-{sp}.csv") as f:
            for row in csv.DictReader(f):
                boxed_any.add(row["ImageID"])
                if row["IsDepiction"] != "1":
                    boxed_real.add(row["ImageID"])
    # toys / figurines / statues: no real (non-depiction) animal box
    toys = []
    for iid, labs in pos.items():
        tl = labs & set(TOY_PRIO)
        if not tl or iid in on_disk or iid in boxed_real or "cat" in labs:
            continue
        toys.append((min(TOY_PRIO[x] for x in tl), _h01(f"oi-toy:{iid}"), iid, sorted(tl)))
    toys.sort()
    quota = {0: a.toy_n * 6 // 10, 1: a.toy_n * 3 // 10, 2: a.toy_n // 10}
    tsel, have = [], Counter()
    for pr, _, iid, tl in toys:
        if have[pr] < quota[pr]:
            tsel.append((iid, tl, pr))
            have[pr] += 1
    # cats: human-verified image-level Cat, not on disk and never boxed (non-boxable images)
    # the S3 bucket only holds the boxable train subset; other train images come from their Flickr
    # 300K thumbnail (Thumbnail300KURL in oidv6-train-images-with-labels-with-rotation.csv, filtered to
    # the Cat-positive ids: meta/v2-cat-train-images-meta.csv). Rotated originals are skipped (as in v1).
    thumb = {}
    tm = OI_META_DIR / "v2-cat-train-images-meta.csv"
    if tm.exists():
        with open(tm) as f:
            for row in csv.DictReader(f):
                rot = (row.get("Rotation") or "").strip()
                if row.get("Thumbnail300KURL") and rot in ("", "0", "0.0"):
                    thumb[row["ImageID"]] = row["Thumbnail300KURL"]
    cats = sorted([iid for iid, labs in pos.items() if "cat" in labs and iid not in on_disk and iid not in boxed_any
                   and (split_of[iid] != "train" or iid in thumb)],
                  key=lambda i: _h01(f"oi-cat:{i}"))
    csel = cats[:a.cat_n]
    s["oi"] = {"toy_candidates": len(toys), "toy_by_prio_available": dict(Counter(t[0] for t in toys)),
               "toy_selected": len(tsel), "cat_candidates": len(cats), "cat_selected": len(csel)}
    log(json.dumps(s["oi"]))
    url = lambda i: (thumb[i] if (split_of[i] == "train" and i in thumb)  # noqa: E731
                     else f"https://s3.amazonaws.com/open-images-dataset/{split_of[i]}/{i}.jpg")
    jobs = [(url(i), OI_NEW / split_of[i] / f"{i}.jpg") for i in [t[0] for t in tsel] + csel]
    ok, failed = FP.fetch_many(jobs, a.workers, "openimages v2", check=FP.check_jpeg)
    for u, e in failed[:10]:
        log(f"FAILED {u}: {e[-120:]}")
    s["oi"]["failed_reasons"] = dict(Counter(e.split(":")[-1].strip()[:40] for _, e in failed).most_common(8))
    s["oi"]["fetched_ok"], s["oi"]["failed"] = ok, len(failed)
    for name, items in (("oi_toys", [(i, tl, pr) for i, tl, pr in tsel]), ("oi_cats", [(i, ["cat"], None) for i in csel])):
        recs, skipped = [], Counter()
        for iid, tl, pr in items:
            p = OI_NEW / split_of[iid] / f"{iid}.jpg"
            if not p.exists():
                skipped["missing"] += 1
                continue
            try:
                ii = FP.image_info(p)
            except Exception:  # noqa: BLE001
                skipped["bad header"] += 1
                continue
            if ii.get("orientation") not in (None, 1):
                skipped["exif_orientation"] += 1
                continue
            m = {"oi_id": iid, "split_hint": split_of[iid], "boxes_exhaustive": False, "image_labels": tl,
                 "v2_new": True, "url": url(iid)}
            if pr is not None:
                m["toy_prio"] = pr
            recs.append({"path": L.rel_to_data(p), "source": "public/openimages",
                         "label": "background" if name == "oi_toys" else "cat",
                         "boxes": [] if name == "oi_toys" else None, "box_source": "dataset" if name == "oi_toys" else None,
                         "group": f"openimages:{iid}", "width": ii["width"], "height": ii["height"], "meta": m})
        FP.write_jsonl(V2RAW / f"{name}.jsonl", recs)
        s["oi"][f"{name}_records"] = len(recs)
        s["oi"][f"{name}_skipped"] = dict(skipped)
    log(json.dumps(s, indent=1))
    REVIEW2.mkdir(parents=True, exist_ok=True)
    (REVIEW2 / "fetch2_summary.json").write_text(json.dumps(s, indent=1))
    return s


def det_cache(paths: list[str], name: str, weights: Path = DET_V1, imgsz: int = 640, batch: int = 32) -> dict:
    """path -> {"w","h","dets":[[x1,y1,x2,y2,cls,conf],...] (conf >= 0.10)} for a 2-class emmanet
    detector (cls 0=animal, 1=cat) or a COCO one. Cached in data/cache/curate/det_<name>.jsonl."""
    CACHE.mkdir(parents=True, exist_ok=True)
    cf = CACHE / f"det_{name}.jsonl"
    done = {}
    if cf.exists():
        with open(cf) as f:
            for line in f:
                try:
                    d = json.loads(line)
                except json.JSONDecodeError:
                    continue
                done[d["path"]] = d
    todo = [p for p in dict.fromkeys(paths) if p not in done]
    log(f"det[{name}]: {len(paths)} paths, {len(paths) - len(todo)} cached, {len(todo)} to run")
    if todo:
        from ultralytics import YOLO
        model = YOLO(str(weights))
        pool = ThreadPoolExecutor(6)
        chunks = [todo[i:i + batch] for i in range(0, len(todo), batch)]
        nxt = [pool.submit(_read, p, False) for p in chunks[0]]
        t0 = time.time()
        with open(cf, "a") as f:
            for ci, ch in enumerate(chunks):
                ims = [x.result()[0] for x in nxt]
                if ci + 1 < len(chunks):
                    nxt = [pool.submit(_read, p, False) for p in chunks[ci + 1]]
                ok = [(p, im) for p, im in zip(ch, ims) if im is not None]
                for p, im in zip(ch, ims):
                    if im is None:
                        f.write(json.dumps({"path": p, "error": "unreadable"}) + "\n")
                if not ok:
                    continue
                res = model.predict([im for _, im in ok], imgsz=imgsz, conf=0.10, device=0, half=True, iou=0.5,
                                    verbose=False, max_det=50)
                for (p, im), r in zip(ok, res):
                    h, w = im.shape[:2]
                    dets = [[round(a_, 1), round(b_, 1), round(c_, 1), round(d_, 1), int(k), round(s_, 4)]
                            for (a_, b_, c_, d_), k, s_ in zip(r.boxes.xyxy.tolist(), r.boxes.cls.tolist(), r.boxes.conf.tolist())]
                    d = {"path": p, "w": w, "h": h, "dets": dets}
                    done[p] = d
                    f.write(json.dumps(d) + "\n")
                if ci % 50 == 0:
                    log(f"det[{name}] {min((ci + 1) * batch, len(todo))}/{len(todo)} {time.time() - t0:.0f}s")
        pool.shutdown()
    return done


def id_scores(items: list[tuple[str, list[float]]], name: str) -> "np.ndarray":
    """id_v2b emma score of the build_dataset crop of each (path, xyxy). Cached per box in
    data/cache/curate/id_v2b_<name>_v2.json. Used only to FLAG/SORT for human review, never as a label."""
    from .identity import load_identity, score_pils
    cf = CACHE / f"id_v2b_{name}_v2.json"
    cache = json.loads(cf.read_text()) if cf.exists() else {}
    todo = _missing_crops(items, cache)
    if todo:
        model, meta = load_identity(ID_V2B, "cuda")
        with ThreadPoolExecutor(6) as pool:
            for i in range(0, len(todo), 128):
                part = todo[i:i + 128]
                pils = list(pool.map(_load_crop, part))
                sc = score_pils(model, pils, meta["cfg"]["img_size"], "cuda")
                for (p, xy), v in zip(part, sc, strict=True):
                    cache[_crop_key(p, xy)] = round(float(v), 4)
                log(f"id_v2b[{name}] {i + len(part)}/{len(todo)}")
        with _cache_output(cf) as out:
            out.write(json.dumps(cache).encode())
    return np.array([cache[_crop_key(p, xy)] for p, xy in items], np.float32)


# ---- CLIP: real animal vs depiction (plush, statue, figurine, drawing...)
REAL_PHR = ["a photo of a real live {}", "a real {} in nature", "a living {}, photographed", "a photo of a {}"]
DEP_PHR = ["a teddy bear", "a stuffed {} plush toy", "a toy {} figurine", "a statue of a {}", "a stone sculpture of a {}",
           "a drawing of a {}", "a cartoon {}", "a painting of a {}", "a carved wooden {}", "a {} costume mascot",
           "a printed picture of a {} on a sign", "a plastic toy {}", "a {} ornament"]


def depiction_p(model, tok, torch, X: "np.ndarray", classes: list[str]) -> "np.ndarray":
    """P(depiction) per crop embedding X[i] for its class name classes[i] (2-way softmax at scale 100)."""
    out = np.zeros(len(X), np.float32)
    bank = {}
    with torch.no_grad():
        for c in sorted(set(classes)):
            es = []
            for phr in (REAL_PHR, DEP_PHR):
                t = tok([p.format(c) for p in phr]).cuda()
                e = model.encode_text(t).float()
                e = e / e.norm(dim=-1, keepdim=True)
                e = e.mean(0)
                es.append((e / e.norm()).cpu().numpy())
            bank[c] = np.stack(es)
    for i, (x, c) in enumerate(zip(X, classes)):
        out[i] = softmax(CLIP_SCALE * (bank[c] @ x))[1]
    return out


BEAR_CLASSES = {"bear", "brown bear", "polar bear", "panda", "giant panda", "teddy bear"}


def step_bear2(a) -> dict:
    """CLIP depiction check on every Open Images animal box in curated/public.jsonl (v1 input).
    Writes review/v2/oi_depiction/scores.jsonl and contact sheets; the decisions (which boxes are
    plush/statues) are applied by assemble2 from DEPICTION_RULES after a human look."""
    model, pre, tok, torch = _clip()
    rs = list(L.iter_manifest(CUR_DIR / "public.jsonl"))
    items, where, cls = [], [], []
    for ri, r in enumerate(rs):
        if r.source != "public/openimages" or r.label not in (L.ANIMAL, L.CAT):
            continue
        for bi, b in enumerate(r.boxes or []):
            if min(b.xyxy[2] - b.xyxy[0], b.xyxy[3] - b.xyxy[1]) < 24:
                continue
            items.append((r.path, b.xyxy))
            where.append((ri, bi))
            cls.append((b.orig or b.label).lower())
    X = clip_embed(items, model, pre, torch)
    P = depiction_p(model, tok, torch, X, cls)
    rd = REVIEW2 / "oi_depiction"
    rd.mkdir(parents=True, exist_ok=True)
    rows = []
    with open(rd / "scores.jsonl", "w") as f:
        for (ri, bi), c, p in zip(where, cls, P):
            x = {"path": rs[ri].path, "box": bi, "orig": c, "p_dep": round(float(p), 3), "xyxy": rs[ri].boxes[bi].xyxy}
            rows.append(x)
            f.write(json.dumps(x) + "\n")
    bear = sorted([x for x in rows if x["orig"] in BEAR_CLASSES], key=lambda x: -x["p_dep"])
    oth = sorted([x for x in rows if x["orig"] not in BEAR_CLASSES], key=lambda x: -x["p_dep"])
    it = lambda xs: [(L.Record(path=x["path"], source="public/openimages", label="animal"), x["xyxy"],  # noqa: E731
                      f"{x['orig'][:14]} d{x['p_dep']:.2f}") for x in xs]
    crop_sheets(it(bear), rd / "bear_by_p_dep", n_sheets=6)
    crop_sheets(it(oth[:288]), rd / "other_top_p_dep", n_sheets=6)
    hist = {f">={t}": {"bear": sum(x["p_dep"] >= t for x in bear), "other": sum(x["p_dep"] >= t for x in oth)}
            for t in (0.3, 0.5, 0.7, 0.9)}
    s = {"boxes": len(rows), "bear_boxes": len(bear), "hist": hist,
         "top_classes_p_dep_ge_0.5": dict(Counter(x["orig"] for x in rows if x["p_dep"] >= 0.5).most_common(25))}
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


def _v1_split_maps():
    """(path -> v1 split, group -> split from splits.json) for the frozen v1 dataset."""
    ps = {}
    for sp in ("train", "val", "test"):
        for r in L.iter_manifest(L.DATA_ROOT / "datasets" / "v1" / "manifests" / f"{sp}.jsonl"):
            ps[r.path] = sp
    gs = json.loads((L.DATA_ROOT / "datasets" / "splits.json").read_text())
    return ps, gs


def step_audit2(a) -> dict:
    """Emma label audit: every emma record of v1 (indoor NVR, Tapo, emma.pet photos). Flag = no det_v1
    box (conf >= 0.25) overlapping the emma box (IoU >= 0.3), or id_v2b score < 0.3. Flagged crops +
    frames go to review/v2/audit/ for a human look; corrections become data/manifests/human/*.jsonl."""
    ps, _ = _v1_split_maps()
    recs = [r for p in ("protect.jsonl", "emma_pet.jsonl") for r in L.iter_manifest(CUR_DIR / p) if r.label == L.EMMA]
    recs += [r for r in L.iter_manifest(L.MANIFEST_DIR / "human" / "outdoor_cat_sessions.jsonl") if r.label == L.EMMA]
    D = det_cache([r.path for r in recs], "v1_emma")
    items, where = [], []
    for ri, r in enumerate(recs):
        for b in r.boxes or []:
            if b.label == L.EMMA:
                items.append((r.path, b.xyxy))
                where.append(ri)
    S = id_scores(items, "v1_emma")
    rows = []
    for (p, xy), ri, sc in zip(items, where, S):
        r = recs[ri]
        d = D.get(p, {})
        best = max((iou(x[:4], xy) for x in d.get("dets", []) if x[5] >= 0.25), default=0.0)
        flag = []
        if best < 0.3:
            flag.append("no_det")
        if sc < 0.3:
            flag.append("low_id")
        rows.append({"path": p, "xyxy": xy, "id": float(sc), "det_iou": round(best, 3), "flags": flag,
                     "split_v1": ps.get(p), "camera": r.meta.get("camera") or "emma_pet", "ir": bool(r.meta.get("ir")),
                     "stratum": r.meta.get("stratum")})
    rd = REVIEW2 / "audit"
    rd.mkdir(parents=True, exist_ok=True)
    fl = sorted([x for x in rows if x["flags"]], key=lambda x: x["id"])
    with open(rd / "flagged.jsonl", "w") as f:
        for x in fl:
            f.write(json.dumps(x) + "\n")
    with open(rd / "all.jsonl", "w") as f:
        for x in rows:
            f.write(json.dumps(x) + "\n")
    R_ = lambda p: L.Record(path=p, source="x", label="emma")  # noqa: E731
    crop_sheets([(R_(x["path"]), x["xyxy"], f"{x['split_v1']} {x['id']:.2f} i{x['det_iou']:.1f} {Path(x['path']).parent.name[:6]}/{Path(x['path']).stem}")
                 for x in fl], rd / "flagged_crops", n_sheets=8, cols=6, rows=5, tile=256)
    # whole frames with the label box (so a box with no cat in it is obvious)
    frs = []
    for x in fl:
        r = L.Record(path=x["path"], source="x", label="emma", boxes=[L.Box(x["xyxy"], L.EMMA, None, None)])
        frs.append((r, None, f"{x['split_v1']} {x['id']:.2f} {Path(x['path']).parent.name[:8]}/{Path(x['path']).stem}"))
    crop_sheets(frs, rd / "flagged_frames", n_sheets=8, cols=5, rows=4, tile=320)
    s = {"emma_boxes": len(rows), "flagged": len(fl), "by_flag": dict(Counter(",".join(x["flags"]) for x in fl)),
         "flagged_by_split": dict(Counter(x["split_v1"] for x in fl)),
         "flagged_by_camera": dict(Counter(x["camera"] for x in fl))}
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


PROMOTE_CONF = 0.35          # det_v1 operating point (det_v1.json)
PROMOTE_WEAK = 0.20          # any second box above this makes the frame ambiguous


def step_promote2(a) -> dict:
    """Review piles -> emma records with det_v1 boxes. The emma LABEL comes from provenance only
    (emma.pet photo, or the Emma camera / an approved indoor camera) and the box from
    det_v1: exactly one box >= PROMOTE_CONF (cat or animal: a class swap is still the only animal)
    and no other box >= PROMOTE_WEAK. NVR frames where det_v1 @640 finds nothing get a 960 pass.
    id_v2b is computed for the report/sheets only. Records in v1 TEST groups are not promoted."""
    from .autolabel import containment
    ps, gs = _v1_split_maps()
    rev = list(L.iter_manifest(REVIEW_MAN / "emma_pet.jsonl")) + list(L.iter_manifest(REVIEW_MAN / "protect.jsonl"))
    D = det_cache([r.path for r in rev], "review_640")
    miss = [r.path for r in rev if r.source.startswith("protect") and not any(x[5] >= PROMOTE_CONF for x in D.get(r.path, {}).get("dets", []))]
    D9 = det_cache(miss, "review_960", imgsz=960, batch=16)
    out, why = [], Counter()
    for r in rev:
        nvr = r.source.startswith("protect")
        if nvr and not (r.meta.get("camera") == TAPO or (r.meta.get("location") == "indoor" and r.meta.get("camera") in APPROVED_INDOOR)):
            why["camera_not_approved"] += 1
            continue
        d = D.get(r.path, {})
        used = "640"
        dets = [x for x in d.get("dets", [])]
        if nvr and not any(x[5] >= PROMOTE_CONF for x in dets) and r.path in D9:
            dets, used = D9[r.path].get("dets", []), "960"
        strong = [x for x in dets if x[5] >= PROMOTE_CONF]
        weak = [x for x in dets if PROMOTE_WEAK <= x[5] < PROMOTE_CONF and
                all(containment(x[:4], s_[:4]) < 0.3 and iou(x[:4], s_[:4]) < 0.3 for s_ in strong)]
        if len(strong) != 1:
            why[f"{'nvr' if nvr else 'photo'}:{'none' if not strong else 'multi'}"] += 1
            continue
        if weak:
            why[f"{'nvr' if nvr else 'photo'}:second_weak"] += 1
            continue
        x = strong[0]
        g = r.group_key
        if ps.get(r.path) == "test" or gs.get(g) == "test":
            why["in_v1_test_group"] += 1
            continue
        old_flags = flagset(r)
        n = L.Record.from_json(r.to_json())
        n.boxes = [L.Box([float(v) for v in x[:4]], L.EMMA, float(x[5]), f"det_v1:{'cat' if int(x[4]) == 1 else 'animal'}")]
        n.box_source = "auto"
        n.review = None
        n.width, n.height = d.get("w", r.width), d.get("h", r.height)
        n.meta["promoted"] = {"from_review": sorted(old_flags), "det": "det_v1@" + used, "det_class": int(x[4])}
        n.meta["box_short"] = short_sides(n)
        if nvr:
            n.meta["nvr_agree"] = nvr_agrees(n)
        out.append(n)
        why[f"{'nvr' if nvr else 'photo'}:promoted"] += 1
    S = id_scores([(r.path, r.boxes[0].xyxy) for r in out], "promoted")
    for r, sc in zip(out, S):
        r.meta["id_v2b_report_only"] = round(float(sc), 3)
    CUR2.mkdir(parents=True, exist_ok=True)
    L.write_manifest(CUR2 / "emma_promoted.jsonl", out)
    rd = REVIEW2 / "promote"
    rd.mkdir(parents=True, exist_ok=True)
    rng = random.Random(0)
    sh = list(out)
    rng.shuffle(sh)
    cap = lambda r: f"{(r.meta.get('camera') or 'photo')[:6]} {r.meta['id_v2b_report_only']:.2f} {Path(r.path).stem[-10:]}"  # noqa: E731
    crop_sheets([(r, r.boxes[0], cap(r)) for r in sh], rd / "random_crops", n_sheets=6, cols=8, rows=6, tile=200)
    hard = sorted(out, key=lambda r: r.meta["id_v2b_report_only"])
    crop_sheets([(r, r.boxes[0], cap(r)) for r in hard], rd / "lowest_id_crops", n_sheets=3, cols=8, rows=6, tile=200)
    crop_sheets([(r, None, cap(r)) for r in hard[:60]], rd / "lowest_id_frames", n_sheets=3, cols=5, rows=4, tile=320)
    s = {"review_records": len(rev), "decisions": dict(why), "promoted": len(out),
         "promoted_by_camera": dict(Counter(r.meta.get("camera") or "emma_pet" for r in out)),
         "promoted_by_prev_flag": dict(Counter(",".join(r.meta["promoted"]["from_review"]) for r in out)),
         "id_v2b_below_0.5": int((S < 0.5).sum()), "id_v2b_below_0.82": int((S < 0.82).sum())}
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


def _rec_with_dets(path: str, dets: list, cap: str):
    r = L.Record(path=path, source="x", label="background",
                 boxes=[L.Box([float(v) for v in d[:4]], L.CAT if int(d[4]) == 1 else L.ANIMAL, float(d[5]), None) for d in dets])
    return (r, None, cap)


ANIMAL_PHR = ["a photo of a real live animal", "a photo of a cat", "a photo of a dog", "a photo of a bird",
              "a photo of a ferret", "a photo of a rabbit", "a photo of a hamster or rodent", "a photo of a fish",
              "a photo of an insect", "a photo of a reptile", "a photo of a horse", "a photo of a cow", "a photo of a squirrel"]
NONANIMAL_PHR = ["a photo of a person", "a photo of a person's face", "a photo of a person's hair", "a photo of food",
                 "a photo of a teddy bear", "a photo of a plush toy", "a photo of a statue", "a drawing", "a cartoon",
                 "a photo of an object", "a photo of furniture", "a photo of a vehicle", "a photo of a plant",
                 "a photo of clothing", "a photo of a sign", "a photo of a bag", "a photo of a shadow", "a blurry background"]


def real_animal_p(model, tok, torch, X: "np.ndarray") -> "np.ndarray":
    """P(real animal) of each crop: softmax over all animal + non-animal prompts, summed over the animal ones."""
    with torch.no_grad():
        t = tok(ANIMAL_PHR + NONANIMAL_PHR).cuda()
        e = model.encode_text(t).float()
        e = (e / e.norm(dim=-1, keepdim=True)).cpu().numpy()
    P = softmax(CLIP_SCALE * X @ e.T)
    return P[:, :len(ANIMAL_PHR)].sum(1)


NEG_FIRE = 0.25              # det_v1 conf counted as "fires" for hard-negative mining (operating point 0.35)
NEG_REAL_P = 0.5             # CLIP P(real animal) above which a fired box may be a real, unlabelled animal
                             # (COCO labels only 10 animal classes: ferrets, rabbits, fish... are unlabelled)


def step_neg2(a) -> dict:
    """Hard negatives. COCO (exhaustive GT): every teddy-bear image without an animal, plus mining-pool
    images where det_v1 fires. Open Images toys/figurines/statues with no real animal box. A fired box
    that CLIP calls a real animal (P >= NEG_REAL_P) drops the image (could be an unlabelled animal)."""
    model, pre, tok, torch = _clip()
    rs = list(L.iter_manifest(V2RAW / "coco_extra.jsonl")) + list(L.iter_manifest(V2RAW / "oi_toys.jsonl"))
    D = det_cache([r.path for r in rs], "neg2")
    items, where, cls = [], [], []
    for ri, r in enumerate(rs):
        for d in D.get(r.path, {}).get("dets", []):
            if d[5] >= NEG_FIRE:
                items.append((r.path, d[:4]))
                where.append(ri)
                cls.append("cat" if int(d[4]) == 1 else "animal")
    X = clip_embed(items, model, pre, torch) if items else np.zeros((0, 1024), np.float32)
    P = real_animal_p(model, tok, torch, X) if items else np.zeros(0)
    preal = defaultdict(float)
    for ri, p in zip(where, P):
        preal[ri] = max(preal[ri], float(p))
    keep, why, dropped = [], Counter(), []
    for ri, r in enumerate(rs):
        t = D.get(r.path, {})
        if "error" in t or not t:
            why["unreadable"] += 1
            continue
        mx = max((d[5] for d in t.get("dets", [])), default=0.0)
        fired = mx >= NEG_FIRE
        kind = r.meta.get("negative_kind") or "oi_toy"
        r.meta["det_v1_max"] = round(mx, 3)
        r.meta["det_v1_fired"] = fired
        if fired and preal[ri] >= NEG_REAL_P:
            why[f"{kind}:dropped_real_looking"] += 1
            r.meta["clip_p_real"] = round(preal[ri], 3)
            dropped.append(r)
            continue
        if kind == "mine_pool" and not fired:
            why["mine_pool:not_fired"] += 1
            continue
        r.meta["hardneg"] = {"teddy_bear": "coco_teddy", "mine_pool": "coco_mined"}.get(kind, "oi_toy")
        r.meta["stratum"] = f"{r.source}/background"
        r.boxes, r.label, r.review = [], L.BACKGROUND, None
        keep.append(r)
        why[f"{r.meta['hardneg']}:{'fired' if fired else 'quiet'}"] += 1
    CUR2.mkdir(parents=True, exist_ok=True)
    L.write_manifest(CUR2 / "hardneg.jsonl", keep)
    rd = REVIEW2 / "hardneg"
    rd.mkdir(parents=True, exist_ok=True)
    rng = random.Random(0)
    for hn in ("coco_teddy", "coco_mined", "oi_toy"):
        xs = [r for r in keep if r.meta["hardneg"] == hn and r.meta["det_v1_fired"]]
        rng.shuffle(xs)
        crop_sheets([_rec_with_dets(r.path, [d for d in D[r.path]["dets"] if d[5] >= NEG_FIRE], f"{hn} {r.meta['det_v1_max']:.2f}")
                     for r in xs], rd / f"{hn}_fired", n_sheets=2, cols=6, rows=5, tile=300)
    rng.shuffle(dropped)
    crop_sheets([_rec_with_dets(r.path, [d for d in D[r.path]["dets"] if d[5] >= NEG_FIRE], f"real {r.meta['clip_p_real']:.2f}")
                 for r in dropped], rd / "dropped_real_looking", n_sheets=1, cols=6, rows=5, tile=300)
    s = {"input": len(rs), "decisions": dict(why), "kept": len(keep),
         "kept_by_kind": dict(Counter(r.meta["hardneg"] for r in keep)),
         "fired_by_kind": dict(Counter(r.meta["hardneg"] for r in keep if r.meta["det_v1_fired"]))}
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


def step_cats2(a) -> dict:
    """New Open Images image-level cats: teacher boxes (yolo11x @1024, autolabel rules), CLIP photo check
    (a cat box that CLIP calls a toy/drawing/statue drops the image), exactly-one-cat images first."""
    model, pre, tok, torch = _clip()
    rs = list(L.iter_manifest(V2RAW / "oi_cats.jsonl"))
    T = teacher([r.path for r in rs], "oicats")
    out, why = [], Counter()
    for r in rs:
        t = T.get(r.path)
        if not t or "error" in t:
            why["unreadable"] += 1
            continue
        r = apply_teacher(r, t, L.CAT)
        fl = flagset(r)
        if not cat_boxes(r) or fl & {"no_animal", "class_swap"}:
            why["no_cat_box"] += 1
            continue
        out.append(r)
    items = [(r.path, b.xyxy) for r in out for b in cat_boxes(r)]
    owner = [i for i, r in enumerate(out) for _ in cat_boxes(r)]
    X = clip_embed(items, model, pre, torch)
    P = depiction_p(model, tok, torch, X, ["cat"] * len(items))
    pdep = defaultdict(float)
    for i, p in zip(owner, P):
        pdep[i] = max(pdep[i], float(p))
    ok, dep = [], []
    for i, r in enumerate(out):
        r.meta["clip_p_dep"] = round(pdep[i], 3)
        (dep if pdep[i] >= 0.5 else ok).append(r)
    why["depiction"] = len(dep)
    one = [r for r in ok if len(cat_boxes(r)) == 1]
    multi = [r for r in ok if len(cat_boxes(r)) > 1]
    multi.sort(key=lambda r: _h01(r.path))
    sel = one + multi[:max(0, a.cat_keep - len(one))]
    why["one_cat"], why["multi_cat_available"], why["multi_cat_kept"] = len(one), len(multi), len(sel) - len(one)
    for r in sel:
        r.meta["stratum"] = f"{r.source}/cat"
        r.meta["box_short"] = short_sides(r)
    CUR2.mkdir(parents=True, exist_ok=True)
    L.write_manifest(CUR2 / "oi_cats_new.jsonl", sel)
    rd = REVIEW2 / "cats_new"
    rd.mkdir(parents=True, exist_ok=True)
    rng = random.Random(0)
    xs = list(sel)
    rng.shuffle(xs)
    sheet(xs, rd / "kept", n_sheets=2)
    dep.sort(key=lambda r: -r.meta["clip_p_dep"])
    crop_sheets([(r, cat_boxes(r)[0], f"dep {r.meta['clip_p_dep']:.2f}") for r in dep], rd / "dropped_depiction", n_sheets=1)
    bd = sorted([r for r in ok], key=lambda r: -r.meta["clip_p_dep"])[:48]
    crop_sheets([(r, cat_boxes(r)[0], f"dep {r.meta['clip_p_dep']:.2f}") for r in bd], rd / "kept_most_depiction_like", n_sheets=1)
    s = {"input": len(rs), "decisions": dict(why), "kept": len(sel),
         "kept_cat_boxes": sum(len(cat_boxes(r)) for r in sel),
         "kept_flags": dict(Counter(",".join(sorted(flagset(r))) or "-" for r in sel))}
    (rd / "summary.json").write_text(json.dumps(s, indent=1))
    log(json.dumps(s, indent=1))
    return s


# ---- decisions taken by eye; see data/datasets/v2/SUMMARY.md
# v1 emma labels corrected after the audit2 sheets (review/v2/audit/): path -> (action, new emma box or None, note).
# The paths name camera folders, so the table lives in data/site.json.
LABEL_FIXES = site.LABEL_FIXES
# promoted review frames rejected by eye (review/v2/promote/lowest_id_*)
PROMOTE_REJECT: set[str] = site.PROMOTE_REJECT
# Open Images boxes judged plush/statue/drawing by eye (review/v2/oi_depiction/): removed by assemble2.
# Bear family (BEAR_CLASSES): the 48 highest P(depiction) boxes (sheet bear_by_p_dep_00: 45 of 48 plush, statues,
# mascots, cartoons; the 3 in DEP_KEEP are taxidermy/diorama bears) + DEP_PICKED (picked one by one on
# sheets 01/02). Other classes: P(depiction) >= DEP_P_OTHER (a random 48 in [0.985, 0.997): ~44 depictions,
# 2-4 unclear/taxidermy; at 0.85-0.95 a quarter were real cats/dogs in costumes, so no lower).
DEP_BEAR_TOP = 48
DEP_P_OTHER = 0.985
DEP_KEEP: set[str] = {"raw/public/openimages/images/train/463312c9c96e8467.jpg#0",
                      "raw/public/openimages/images/train/092068fd98a61a7b.jpg#0",
                      "raw/public/openimages/images/train/d5e0ec4d32898e1c.jpg#0"}
DEP_PICKED: set[str] = {"raw/public/openimages/images/test/eea8f1f65a00a549.jpg#0",
                        "raw/public/openimages/images/train/4d99375c9b2382b9.jpg#0",
                        "raw/public/openimages/images/train/ed4fedde68779724.jpg#1",
                        "raw/public/openimages/images/train/a889a5c73f827286.jpg#0",
                        "raw/public/openimages/images/train/f343843bcbb52e77.jpg#0",
                        "raw/public/openimages/images/train/ed4fedde68779724.jpg#0",
                        "raw/public/openimages/images/train/4a991ce49d7bb11e.jpg#0",
                        "raw/public/openimages/images/test/0bc65d083d184788.jpg#0",
                        "raw/public/openimages/images/train/d42e70e493fcc504.jpg#0",
                        "raw/public/openimages/images/test/e0a183ec19225125.jpg#0",
                        "raw/public/openimages/images/train/04af0dc0511cb98d.jpg#0",
                        "raw/public/openimages/images/train/4a991ce49d7bb11e.jpg#1",
                        "raw/public/openimages/images/test/8825dfe42194970f.jpg#0",
                        "raw/public/openimages/images/train/01e31402409cc540.jpg#0",
                        "raw/public/openimages/images/train/88b3531a29e223f6.jpg#0",
                        "raw/public/openimages/images/train/84595629b92b7b88.jpg#2",
                        "raw/public/openimages/images/train/b4b14fa9691fd32b.jpg#1",
                        "raw/public/openimages/images/train/ca794bbe9ec2881b.jpg#0",
                        "raw/public/openimages/images/train/99d485a4552b7db6.jpg#0",
                        "raw/public/openimages/images/train/9099c56e9ba003e5.jpg#0",
                        "raw/public/openimages/images/test/8825dfe42194970f.jpg#1",
                        "raw/public/openimages/images/train/b4b14fa9691fd32b.jpg#0",
                        "raw/public/openimages/images/train/4a991ce49d7bb11e.jpg#2"}


def _fix_record(r: L.Record, action, box, note) -> L.Record:
    n = L.Record.from_json(r.to_json())
    n.meta["human_fix"] = {"note": note, "old_label": r.label, "old_boxes": [b.xyxy for b in r.boxes or []],
                           "by": "stage-3 agent, by eye on review/v2/audit sheets, 2026-11-27"}
    n.box_source = "human"
    if action == "background":
        n.label, n.boxes, n.review = L.BACKGROUND, [], None
    else:
        n.boxes = [L.Box(box, L.EMMA, None, "human")] + [b for b in r.boxes or [] if b.label != L.EMMA]
    return n


def step_assemble2(a) -> dict:
    """curated_v2/: v1 curated inputs + fixes + the new v2 records. Writes human/v2_label_fixes.jsonl."""
    import shutil
    CUR2.mkdir(parents=True, exist_ok=True)
    (CUR2 / "review").mkdir(exist_ok=True)
    for n in ("emma_pet", "protect"):
        shutil.copy2(CUR_DIR / f"{n}.jsonl", CUR2 / f"{n}.jsonl")
        shutil.copy2(REVIEW_MAN / f"{n}.jsonl", CUR2 / "review" / f"{n}.jsonl")
    # label fixes (human overrides, by path)
    src = {r.path: r for n in ("emma_pet", "protect") for r in L.iter_manifest(CUR_DIR / f"{n}.jsonl")}
    src.update({r.path: r for r in L.iter_manifest(L.MANIFEST_DIR / "human" / "outdoor_cat_sessions.jsonl")})
    fixes = [_fix_record(src[p], *v) for p, v in LABEL_FIXES.items()]
    L.write_manifest(L.MANIFEST_DIR / "human" / "v2_label_fixes.jsonl", fixes)
    # promoted emma (minus rejects)
    prom = [r for r in L.iter_manifest(CUR2 / "emma_promoted.jsonl") if r.path not in PROMOTE_REJECT]
    L.write_manifest(CUR2 / "emma_promoted_final.jsonl", prom)
    # public: v1 public with plush/statue boxes removed + new OI cats
    pub = list(L.iter_manifest(CUR_DIR / "public.jsonl"))
    dep = {}
    sp = REVIEW2 / "oi_depiction" / "scores.jsonl"
    rows = [json.loads(line) for line in open(sp)] if sp.exists() else []
    bear = sorted([x for x in rows if x["orig"] in BEAR_CLASSES], key=lambda x: -x["p_dep"])
    chosen = [x for x in bear[:DEP_BEAR_TOP]] + [x for x in rows if x["orig"] not in BEAR_CLASSES and x["p_dep"] >= DEP_P_OTHER]
    chosen += [x for x in rows if f"{x['path']}#{x['box']}" in DEP_PICKED]
    for x in chosen:
        if f"{x['path']}#{x['box']}" not in DEP_KEEP:
            dep.setdefault(x["path"], set()).add(x["box"])
    why = Counter()
    out = []
    for r in pub:
        if r.path in dep:
            gone = [b for i, b in enumerate(r.boxes or []) if i in dep[r.path]]
            r.meta["v2_depiction_removed"] = [{"xyxy": b.xyxy, "orig": b.orig} for b in gone]
            r.boxes = [b for i, b in enumerate(r.boxes or []) if i not in dep[r.path]]
            if r.boxes:
                r.label = L.most_specific(b.label for b in r.boxes)
                why["plush_box_removed_record_kept"] += 1
            else:
                r.label, r.lookalike = L.BACKGROUND, None
                r.meta["hardneg"] = "oi_plush_was_bear"
                r.meta["stratum"] = f"{r.source}/background"
                why["plush_only_record_to_background"] += 1
        out.append(r)
    new = list(L.iter_manifest(CUR2 / "oi_cats_new.jsonl")) if (CUR2 / "oi_cats_new.jsonl").exists() else []
    have = {r.path for r in out}
    new = [r for r in new if r.path not in have]
    L.write_manifest(CUR2 / "public.jsonl", out + new)
    s = {"label_fixes": len(fixes), "promoted_final": len(prom), "promote_rejected": len(PROMOTE_REJECT),
         "depiction_boxes_removed": sum(len(v) for v in dep.values()),
         "public_v1": len(pub), "new_oi_cats": len(new), "depiction": dict(why)}
    log(json.dumps(s, indent=1))
    (REVIEW2 / "assemble2_summary.json").write_text(json.dumps(s, indent=1))
    return s


# v2 look-alike additions (step_lookalike reads this when set by lookalike2)
LK_V2: dict | None = None
FLUFFY_COATS = {"white", "cream", "cream and white", "grey and white", "grey tabby and white", "solid grey", "grey tabby"}
# only these get promoted to the near tier (the v2b confusers: white long-hair; grey-tabby/blue long-hair with
# white paws); solid cream/grey/grey-tabby long-hairs keep tier other and only carry the tag
FLUFFY_TIER_COATS = {"white", "cream and white", "grey and white", "grey tabby and white"}
MONO = {"mono": ["a black and white photo of a cat", "an infrared night vision photo of a cat", "a greyscale photo of a cat"],
        "color": ["a color photo of a cat", "a colourful photo of a cat"]}
EXTRA_FRAC = {"strong": 0.4, "near": 0.3, "other": 0.1}


def step_lookalike2(a) -> dict:
    """step_lookalike over curated_v2 (whole cat pool) with v1's similarity normalisation frozen,
    plus the fluffy_light confuser tier/tag and a greyscale tag; then picks test_v2_extra."""
    global CUR_DIR, REVIEW_MAN, REVIEW, LK_V2
    v1s = json.loads((REVIEW / "lookalike" / "summary.json").read_text())
    old_tiers = {}
    for r in L.iter_manifest(CUR_DIR / "public.jsonl"):
        if r.label == L.CAT:
            old_tiers[r.path] = r.meta.get("lookalike_tier")
    for r in L.iter_manifest(CUR_DIR / "protect.jsonl"):
        if r.label == L.CAT:
            old_tiers[r.path] = r.meta.get("lookalike_tier")
    CUR_DIR, REVIEW_MAN, REVIEW = CUR2, CUR2 / "review", REVIEW2 / "curate"
    LK_V2 = {"mu": v1s["nonemma_sim_mean"], "sd": v1s["nonemma_sim_sd"]}
    s = step_lookalike(a)
    rs = list(L.iter_manifest(CUR2 / "public.jsonl"))
    n_extra = Counter()
    for r in rs:
        if r.label == L.CAT and r.path in old_tiers:
            r.meta["lookalike_tier_v1"] = old_tiers[r.path]
        r.meta.pop("holdout", None)
        if r.meta.get("v2_new") and r.label == L.CAT and not r.meta.get("near_dup"):
            t = r.meta.get("lookalike_tier") or "other"
            if _h01("extra:" + r.path) < EXTRA_FRAC[t]:
                r.meta["holdout"] = "test_v2_extra"
                n_extra[t] += 1
    L.write_manifest(CUR2 / "public.jsonl", rs)
    s["test_v2_extra"] = dict(n_extra)
    s["tier_changes_v1_records"] = dict(Counter(f"{old_tiers[r.path]}->{r.meta.get('lookalike_tier')}"
                                                for r in rs if r.path in old_tiers and old_tiers[r.path] != r.meta.get("lookalike_tier")))
    (REVIEW2 / "lookalike2_summary.json").write_text(json.dumps(s, indent=1, default=str))
    log(json.dumps({k: s[k] for k in ("test_v2_extra", "tier_changes_v1_records", "tiers", "records_by_tier")}, indent=1, default=str))
    return s


# ---------------------------------------------------------------- main
STEPS = {"emma": "step_emma", "protect": "step_protect", "public": "step_public", "lookalike": "step_lookalike"}
V2_STEPS = {"fetch2": "step_fetch2", "neg2": "step_neg2", "audit2": "step_audit2", "promote2": "step_promote2",
            "cats2": "step_cats2", "lookalike2": "step_lookalike2", "bear2": "step_bear2",
            "assemble2": "step_assemble2"}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step", choices=list(STEPS) + list(V2_STEPS) + ["all"])
    ap.add_argument("--indoor", default=None,
                    help="comma list of indoor cameras whose single cat is Emma (default: APPROVED_INDOOR)")
    ap.add_argument("--n-background", type=int, default=40)
    ap.add_argument("--det-target", type=int, default=65000, help="public: aim for this many det images in total")
    ap.add_argument("--class-cap", type=int, default=1200, help="public: max non-cat images per original class")
    ap.add_argument("--coco-mine", type=int, default=20000, help="fetch2: COCO no-animal images to mine with det_v1")
    ap.add_argument("--toy-n", type=int, default=5000, help="fetch2: Open Images toy/figurine/statue images")
    ap.add_argument("--cat-n", type=int, default=18000, help="fetch2: Open Images image-level Cat images")
    ap.add_argument("--workers", type=int, default=24, help="fetch2: parallel downloads")
    ap.add_argument("--cat-keep", type=int, default=15000, help="cats2: max new Open Images cat images kept")
    a = ap.parse_args(argv)
    steps = list(STEPS) if a.step == "all" else [a.step]
    res = {}
    for s in steps:
        fn = globals().get({**STEPS, **V2_STEPS}[s])
        if fn is None:
            raise SystemExit(f"step {s} not implemented yet")
        res[s] = fn(a)
    print(json.dumps(res, indent=1, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
