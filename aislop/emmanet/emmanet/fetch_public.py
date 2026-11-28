"""Fetch the public NOT-Emma data: other cats + other animals (+ background negatives).

Stdlib-only, rerunnable and resumable. Every stage skips work already on disk, so
just run it again after an interruption.

    cd aislop/emmanet
    python3 -m emmanet.fetch_public all          # coco + oxford + openimages + verify
    python3 -m emmanet.fetch_public coco         # one source at a time
    python3 -m emmanet.fetch_public oxford
    python3 -m emmanet.fetch_public openimages --oi-cap 1500
    python3 -m emmanet.fetch_public verify       # full decode of every image with ffmpeg
    python3 -m emmanet.fetch_public status       # measured counts / sizes

Layout (under the data root, $EMMANET_DATA or aislop/emmanet/data):
    raw/public/coco/{annotations,images/train2017,images/val2017}
    raw/public/oxford_pets/{images,annotations}
    raw/public/openimages/{meta,images/{train,validation,test}}
    raw/public/<name>/verified.json     ffmpeg decode results (cache, keyed by path)
    manifests/public_<name>.jsonl       schema: emmanet/labels.py

Sources and licences:
    COCO 2017       annotations CC BY 4.0 (COCO Consortium); images keep their Flickr
                    licence, recorded per image in meta.license / meta.flickr_url.
    Oxford-IIIT Pet CC BY-SA 4.0 (Parkhi et al. 2012). Images from the web, see their page.
    Open Images V7  annotations CC BY 4.0 (Google); images are listed as CC BY 2.0 by
                    Google, per image licence / author / original URL in meta.

Box semantics: "boxes" lists every animal box the source provides, mapped to the tier
labels (cat = domestic cat only; wild felids, dogs, birds, ... = animal).
    COCO          exhaustive for the 10 COCO animal classes; animals outside COCO's 80
                  classes (mouse, rabbit, ...) are not boxed. meta.boxes_exhaustive="coco80".
    Oxford pets   one pet per image, body box derived from the trimap (foreground +
                  boundary pixels). meta.boxes_exhaustive="one_pet_assumed".
    Open Images   exhaustive only per class that has a positive image-level label; other
                  animal classes in the image may be unboxed. meta.boxes_exhaustive=false,
                  meta.boxed_classes lists the classes that are boxed. Group-of boxes
                  (one box around several animals) and depictions (drawings, toys,
                  statues) are kept and flagged on the box: "group_of": true,
                  "depiction": true; meta.n_group_of / meta.n_depiction count them.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import csv
import hashlib
import io
import json
import os
import shutil
import struct
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
import zlib
from collections import Counter, defaultdict
from pathlib import Path

PKG_DIR = Path(__file__).resolve().parent
DATA_ROOT = Path(os.environ.get("EMMANET_DATA", PKG_DIR.parent / "data")).resolve()
PUB = DATA_ROOT / "raw" / "public"
MANIFESTS = DATA_ROOT / "manifests"
# Wikimedia throttles clients whose User-Agent has no contact info (429, Retry-After: 600). Set EMMANET_UA
# to "name/version (contact)" in the environment to identify yourself; never commit a contact here.
UA = os.environ.get("EMMANET_UA") or "emmanet-fetch/1.0 (research dataset fetcher)"

csv.field_size_limit(1 << 24)


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def rel(p: Path) -> str:
    return str(Path(p).resolve().relative_to(DATA_ROOT))


def h01(s: str) -> float:
    """Deterministic pseudo-random number in [0,1) from a string."""
    return int.from_bytes(hashlib.sha1(s.encode()).digest()[:8], "big") / 2**64


# ------------------------------------------------------------------ downloads
def download(url: str, dest: Path, retries: int = 5, resume: bool = True, timeout: float = 60) -> Path:
    """Download url to dest (atomic via .part, resumes big files with Range). Skips if dest exists."""
    dest = Path(dest)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    err = None
    for attempt in range(retries):
        try:
            have = part.stat().st_size if (resume and part.exists()) else 0
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            if have:
                req.add_header("Range", f"bytes={have}-")
            with urllib.request.urlopen(req, timeout=timeout) as r:
                if have and r.status != 206:
                    have = 0
                total = r.headers.get("Content-Length")
                total = int(total) + have if total else None
                with open(part, "ab" if have else "wb") as f:
                    shutil.copyfileobj(r, f, 1 << 20)
            if total is not None and part.stat().st_size != total:
                raise IOError(f"short read {part.stat().st_size}/{total}")
            os.replace(part, dest)
            return dest
        except urllib.error.HTTPError as e:
            err = e
            if e.code in (403, 404, 410):
                break
            if e.code in (429, 503):     # rate limited: honour Retry-After
                try:
                    time.sleep(min(120, float(e.headers.get("Retry-After") or 0)))
                except ValueError:
                    pass
            if e.code == 416:          # range not satisfiable: start over
                part.unlink(missing_ok=True)
        except Exception as e:  # noqa: BLE001
            err = e
        time.sleep(min(30, 2 ** attempt))
    if not resume:
        part.unlink(missing_ok=True)
    raise IOError(f"download failed {url}: {err}")


def fetch_many(jobs: list[tuple[str, Path]], workers: int, what: str, check=None) -> tuple[int, list]:
    """Parallel small-file downloads. check(path) -> raises if the file is bad (then it's deleted)."""
    todo = []
    for url, dest in jobs:
        if dest.exists() and dest.stat().st_size > 0:
            continue
        todo.append((url, dest))
    log(f"{what}: {len(jobs)} wanted, {len(jobs) - len(todo)} on disk, {len(todo)} to fetch ({workers} workers)")
    failed = []
    done = 0
    lock = threading.Lock()
    t0 = time.time()

    def one(job):
        url, dest = job
        try:
            download(url, dest, retries=4, resume=False, timeout=60)
            if check is not None:
                try:
                    check(dest)
                except Exception:
                    dest.unlink(missing_ok=True)
                    raise
            return None
        except Exception as e:  # noqa: BLE001
            return (url, str(e))

    with cf.ThreadPoolExecutor(workers) as ex:
        for res in ex.map(one, todo):
            with lock:
                done += 1
                if res:
                    failed.append(res)
                if done % 2000 == 0 or done == len(todo):
                    rate = done / max(1e-9, time.time() - t0)
                    log(f"{what}: {done}/{len(todo)} ({rate:.0f}/s, {len(failed)} failed)")
    return len(todo) - len(failed), failed


# ------------------------------------------------------------------ image headers
def image_info(path: Path) -> dict:
    """Cheap structural check + size. Returns {format,width,height,orientation}; raises if not an image."""
    with open(path, "rb") as f:
        head = f.read(1 << 16)
        f.seek(0, 2)
        size = f.tell()
        f.seek(max(0, size - 1024))
        tail = f.read()
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        w, h = struct.unpack(">II", head[16:24])
        return {"format": "png", "width": w, "height": h, "orientation": None}
    if head[:2] != b"\xff\xd8":
        raise ValueError(f"not jpeg/png: {head[:8]!r}")
    if b"\xff\xd9" not in tail:
        raise ValueError("jpeg truncated (no EOI)")
    w, h, orient = _jpeg_sof(head)
    if not w and size > len(head):          # SOF after a big APP segment: read the whole file
        with open(path, "rb") as f:
            w, h, orient = _jpeg_sof(f.read())
    if not w or not h:
        raise ValueError("jpeg without SOF")
    return {"format": "jpeg", "width": w, "height": h, "orientation": orient}


def _jpeg_sof(data: bytes):
    i, orient, w, h = 2, None, None, None
    while i + 4 <= len(data):
        if data[i] != 0xFF:
            i += 1
            continue
        m = data[i + 1]
        if m in (0xD8, 0x01) or 0xD0 <= m <= 0xD7 or m == 0xFF:
            i += 1 if m == 0xFF else 2
            continue
        ln = struct.unpack(">H", data[i + 2:i + 4])[0]
        seg = data[i + 4:i + 2 + ln]
        if m == 0xE1 and seg[:6] == b"Exif\x00\x00" and orient is None:
            orient = _exif_orientation(seg[6:])
        if m in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
            h, w = struct.unpack(">HH", seg[1:5])
            break
        if m == 0xDA:
            break
        i += 2 + ln
    return w, h, orient


def _exif_orientation(t: bytes):
    try:
        e = "<" if t[:2] == b"II" else ">"
        off = struct.unpack(e + "I", t[4:8])[0]
        n = struct.unpack(e + "H", t[off:off + 2])[0]
        for k in range(n):
            p = off + 2 + 12 * k
            tag, typ, cnt = struct.unpack(e + "HHI", t[p:p + 8])
            if tag == 0x0112:
                return struct.unpack(e + "H", t[p + 8:p + 10])[0]
    except Exception:  # noqa: BLE001
        return None
    return None


def check_jpeg(path: Path):
    info = image_info(path)
    if info["format"] != "jpeg":
        raise ValueError("expected jpeg")


# ------------------------------------------------------------------ PNG (trimaps)
def png_gray8(path: Path) -> tuple[int, int, list[bytes]]:
    """Decode an 8-bit grayscale/palette PNG to rows of bytes (palette: indices). Stdlib only."""
    data = Path(path).read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not png")
    i, idat = 8, []
    w = h = depth = ctype = None
    while i < len(data):
        ln = struct.unpack(">I", data[i:i + 4])[0]
        typ = data[i + 4:i + 8]
        body = data[i + 8:i + 8 + ln]
        if typ == b"IHDR":
            w, h, depth, ctype, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if depth != 8 or interlace:
                raise ValueError(f"unsupported png depth={depth} interlace={interlace}")
        elif typ == b"IDAT":
            idat.append(body)
        elif typ == b"IEND":
            break
        i += 12 + ln
    bpp = {0: 1, 3: 1, 4: 2, 2: 3, 6: 4}[ctype]
    raw = zlib.decompress(b"".join(idat))
    stride = w * bpp
    rows, prev = [], bytearray(stride)
    p = 0
    for _ in range(h):
        ft = raw[p]
        cur = bytearray(raw[p + 1:p + 1 + stride])
        p += 1 + stride
        if ft == 1:
            for x in range(bpp, stride):
                cur[x] = (cur[x] + cur[x - bpp]) & 255
        elif ft == 2:
            for x in range(stride):
                cur[x] = (cur[x] + prev[x]) & 255
        elif ft == 3:
            for x in range(stride):
                a = cur[x - bpp] if x >= bpp else 0
                cur[x] = (cur[x] + ((a + prev[x]) >> 1)) & 255
        elif ft == 4:
            for x in range(stride):
                a = cur[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                cur[x] = (cur[x] + (a if pa <= pb and pa <= pc else (b if pb <= pc else c))) & 255
        prev = cur
        rows.append(bytes(cur[0::bpp]) if bpp > 1 else bytes(cur))
    return w, h, rows


_NOT_BG = bytes(0 if v == 2 else 1 for v in range(256))  # trimap: 1 fg, 2 bg, 3 boundary


def trimap_box(path: str):
    """Body box (pixels, xyxy, exclusive max) of foreground+boundary in an Oxford trimap."""
    w, h, rows = png_gray8(Path(path))
    x1, y1, x2, y2 = w, h, -1, -1
    for y, row in enumerate(rows):
        m = row.translate(_NOT_BG)
        s = m.lstrip(b"\x00")
        if not s:
            continue
        a = w - len(s)
        b = len(m.rstrip(b"\x00"))
        x1, x2 = min(x1, a), max(x2, b)
        y1 = min(y1, y)
        y2 = y + 1
    vals = sorted(set(b"".join(rows)))
    if x2 < 0:
        return w, h, None, vals
    return w, h, [x1, y1, x2, y2], vals


# ------------------------------------------------------------------ manifest helpers
def write_jsonl(path: Path, recs: list[dict]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".jsonl.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        for r in recs:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(tmp, path)
    return len(recs)


def load_verified(name: str) -> dict:
    p = PUB / name / "verified.json"
    return json.loads(p.read_text()) if p.exists() else {}


def image_label(boxes) -> str:
    labs = {b["label"] for b in boxes}
    return "cat" if "cat" in labs else ("animal" if "animal" in labs else "background")


def clamp_box(x1, y1, x2, y2, w, h):
    x1, x2 = max(0.0, min(w, x1)), max(0.0, min(w, x2))
    y1, y2 = max(0.0, min(h, y1)), max(0.0, min(h, y2))
    if w < 2 or h < 2:
        return None
    # sub-pixel boxes (a few COCO ones) are widened to 1 px instead of dropped: dropping would leave
    # an unlabelled animal in the image
    for a, b, lim in ((0, 2, w), (1, 3, h)):
        lo, hi = (x1, x2) if a == 0 else (y1, y2)
        if hi - lo < 1:
            c = min(max((lo + hi) / 2, 0.5), lim - 0.5)
            lo, hi = c - 0.5, c + 0.5
        if a == 0:
            x1, x2 = lo, hi
        else:
            y1, y2 = lo, hi
    return [round(x1, 2), round(y1, 2), round(x2, 2), round(y2, 2)]


def flag_overlaps(r: dict) -> dict:
    """Set r["review"] when a cat box and an animal box overlap heavily (same object, two tiers?)."""
    bs = r.get("boxes") or []
    cats = [b for b in bs if b["label"] == "cat"]
    hits = sorted({b["orig"] for b in bs if b["label"] == "animal" and cats and
                   max(_iou(b["xyxy"], c["xyxy"]) for c in cats) > 0.5})
    if hits:
        r["review"] = "cat box overlaps animal box(es) IoU>0.5: " + ", ".join(hits)
    return r


def finish_manifest(name: str, recs: list[dict]):
    """Drop records whose file failed the ffmpeg decode check (if verify ran), write manifest."""
    ver = load_verified(name)
    bad = {p for p, v in ver.items() if not v.get("ok")}
    # byte-identical files (Oxford has ~30 pairs, COCO/OI one each) must share a split group
    nsha = Counter(v["sha1"] for n in ("coco", "oxford_pets", "openimages", "commons")
                   for v in load_verified(n).values() if v.get("sha1"))
    keep = []
    for r in recs:
        if r["path"] in bad:
            continue
        v = ver.get(r["path"])
        if v and v.get("sha1"):
            r["sha1"] = v["sha1"]
            if nsha[v["sha1"]] > 1:
                r.setdefault("meta", {}).setdefault("orig_group", r.get("group"))
                r["group"] = f"public_sha1:{v['sha1'][:16]}"
        keep.append(r)
    out = MANIFESTS / f"public_{name}.jsonl"
    n = write_jsonl(out, keep)
    c = Counter(r["label"] for r in keep)
    log(f"{name}: wrote {n} records to {out} ({dict(c)}; dropped {len(recs) - n} failed-decode)")


# ------------------------------------------------------------------ COCO
COCO_ANIMALS = {"bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra", "giraffe"}
COCO_INDOOR = {"chair", "couch", "bed", "dining table", "potted plant", "tv", "toilet", "laptop",
               "book", "vase", "remote", "sink", "refrigerator", "oven", "microwave", "clock"}


def stage_coco(args):
    root = PUB / "coco"
    ann_zip = download("https://s3.amazonaws.com/images.cocodataset.org/annotations/annotations_trainval2017.zip",
                       root / "annotations_trainval2017.zip")
    ann_dir = root / "annotations"
    for split in ("train2017", "val2017"):
        js = ann_dir / f"instances_{split}.json"
        if not js.exists():
            log(f"coco: extracting {js.name}")
            with zipfile.ZipFile(ann_zip) as z:
                ann_dir.mkdir(parents=True, exist_ok=True)
                with z.open(f"annotations/instances_{split}.json") as src, open(str(js) + ".tmp", "wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                os.replace(str(js) + ".tmp", js)
    plans = []
    for split in ("train2017", "val2017"):
        log(f"coco: loading instances_{split}.json")
        d = json.loads((ann_dir / f"instances_{split}.json").read_text())
        cats = {c["id"]: c["name"] for c in d["categories"]}
        lic = {l["id"]: l["name"] for l in d["licenses"]}
        anns = defaultdict(list)
        for a in d["annotations"]:
            anns[a["image_id"]].append(a)
        for im in d["images"]:
            al = anns.get(im["id"], [])
            names = {cats[a["category_id"]] for a in al}
            plans.append((split, im, al, names, cats, lic))
        del d
    pos = [p for p in plans if p[3] & COCO_ANIMALS]
    neg_pool = [p for p in plans if not (p[3] & COCO_ANIMALS)]
    # negatives: deterministic, biased towards hard ones (teddy bears, people, indoor furniture)
    nneg = args.coco_negatives
    keyed = sorted(neg_pool, key=lambda p: h01(f"coco-neg:{p[1]['id']}"))
    teddy = [p for p in keyed if "teddy bear" in p[3]][: nneg // 5]
    taken = {p[1]["id"] for p in teddy}
    indoor = [p for p in keyed if p[1]["id"] not in taken and (p[3] & COCO_INDOOR or "person" in p[3])]
    indoor = indoor[: int(nneg * 0.6)]
    taken |= {p[1]["id"] for p in indoor}
    other = [p for p in keyed if p[1]["id"] not in taken][: nneg - len(teddy) - len(indoor)]
    negs = teddy + indoor + other
    log(f"coco: {len(pos)} animal images, {len(negs)} negatives "
        f"(teddy {len(teddy)}, person/indoor {len(indoor)}, other {len(other)}) of {len(neg_pool)} without animals")
    sel = pos + negs
    jobs = [(f"https://s3.amazonaws.com/images.cocodataset.org/{s}/{im['file_name']}", root / "images" / s / im["file_name"])
            for s, im, *_ in sel]
    ok, failed = fetch_many(jobs, args.workers_coco, "coco images", check=check_jpeg)
    for u, e in failed[:20]:
        log(f"coco FAILED {u}: {e}")
    recs = []
    for s, im, al, names, cats, lic in sel:
        p = root / "images" / s / im["file_name"]
        if not p.exists():
            continue
        w, h = im["width"], im["height"]
        boxes, dropped = [], 0
        for a in al:
            n = cats[a["category_id"]]
            if n not in COCO_ANIMALS:
                continue
            x, y, bw, bh = a["bbox"]
            xy = clamp_box(x, y, x + bw, y + bh, w, h)
            if xy is None:
                dropped += 1
                continue
            b = {"xyxy": xy, "label": "cat" if n == "cat" else "animal", "orig": n}
            if a.get("iscrowd"):
                b["crowd"] = True
            boxes.append(b)
        meta = {"coco_id": im["id"], "split_hint": s, "license": lic.get(im.get("license")),
                "flickr_url": im.get("flickr_url"), "coco_url": im.get("coco_url"),
                "other_classes": sorted(names - COCO_ANIMALS), "boxes_exhaustive": "coco80"}
        if dropped:
            meta["n_degenerate_dropped"] = dropped
        nc = sum(1 for b in boxes if b.get("crowd"))
        if nc:
            meta["n_crowd"] = nc
        if not (names & COCO_ANIMALS):
            meta["negative_kind"] = ("teddy_bear" if "teddy bear" in names else
                                     "person_indoor" if (names & COCO_INDOOR or "person" in names) else "other")
        recs.append(flag_overlaps({"path": rel(p), "source": "public/coco", "label": image_label(boxes),
                                   "boxes": boxes, "box_source": "dataset", "group": f"coco:{im['id']}",
                                   "width": w, "height": h, "meta": meta}))
    finish_manifest("coco", recs)


# ------------------------------------------------------------------ Oxford-IIIT Pet
def _extract_tar(tgz: Path, dest: Path, marker: str):
    if (dest / marker).exists():
        return
    log(f"extracting {tgz.name}")
    tmp = dest.with_name(dest.name + ".extract")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    with tarfile.open(tgz) as t:
        t.extractall(tmp, filter="data")
    for child in tmp.iterdir():
        target = dest / child.name
        if target.exists():
            shutil.rmtree(target) if target.is_dir() else target.unlink()
        dest.mkdir(parents=True, exist_ok=True)
        os.replace(child, target)
    tmp.rmdir()


# The official host (thor.robots.ox.ac.uk) serves ~100 KB/s without Range support (2+ h, restarts
# from zero on any hiccup). A Hugging Face mirror has byte-identical tarballs: same size, and the
# first 125 MB were compared equal to the official download (2026-11-27). The sha256 is pinned; the
# official host stays as the fallback.
OXFORD_FILES = {
    "images.tar.gz": (791918971, "67195c5e1c01f1ab5f9b6a5d22b8c27a580d896ece458917e61d459337fa318d"),
    "annotations.tar.gz": (19173078, "52425fb6de5c424942b7626b428656fcbd798db970a937df61750c0f1d358e91"),
}
OXFORD_URLS = ("https://huggingface.co/datasets/xingslong/oxford-iiit-pet/resolve/main/",
               "https://thor.robots.ox.ac.uk/pets/")


def _sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
    return h.hexdigest()


def _oxford_tarball(name: str, root: Path) -> Path:
    size, sha = OXFORD_FILES[name]
    dest = root / name
    if dest.exists() and dest.stat().st_size == size and _sha256(dest) == sha:
        return dest
    dest.unlink(missing_ok=True)
    for base in OXFORD_URLS:
        try:
            log(f"oxford: downloading {name} from {base}")
            download(base + name, dest)
            if dest.stat().st_size == size and _sha256(dest) == sha:
                return dest
            log(f"oxford: {name} from {base} has the wrong size/sha256, discarded")
        except IOError as e:
            log(f"oxford: {e}")
        dest.unlink(missing_ok=True)
    raise IOError(f"oxford: could not get a verified {name}")


def _voc_head(xml_path: Path):
    import xml.etree.ElementTree as ET
    try:
        r = ET.parse(xml_path).getroot()
        bb = r.find("object/bndbox")
        return [float(bb.find(k).text) for k in ("xmin", "ymin", "xmax", "ymax")]
    except Exception:  # noqa: BLE001
        return None


def stage_oxford(args):
    root = PUB / "oxford_pets"
    ti = _oxford_tarball("images.tar.gz", root)
    ta = _oxford_tarball("annotations.tar.gz", root)
    _extract_tar(ti, root, "images")
    _extract_tar(ta, root, "annotations")
    ann = root / "annotations"
    info, split = {}, {}
    for line in (ann / "list.txt").read_text().splitlines():
        if line.startswith("#") or not line.strip():
            continue
        stem, cid, species, bid = line.split()[:4]
        info[stem] = (int(cid), int(species), int(bid))
    for sp in ("trainval", "test"):
        for line in (ann / f"{sp}.txt").read_text().splitlines():
            if line.strip():
                split[line.split()[0]] = sp
    imgs = sorted((root / "images").glob("*.jpg"))
    log(f"oxford: {len(imgs)} .jpg files, {len(info)} listed")
    tri_paths = [str(ann / "trimaps" / (p.stem + ".png")) for p in imgs]
    with cf.ProcessPoolExecutor(args.procs) as ex:
        tri = list(ex.map(_trimap_safe, tri_paths, chunksize=32))
    recs, skipped = [], Counter()
    for p, t in zip(imgs, tri):
        stem = p.stem
        breed = stem.rsplit("_", 1)[0]
        try:
            ii = image_info(p)
        except Exception as e:  # noqa: BLE001
            skipped[f"bad image: {e}"[:60]] += 1
            continue
        if isinstance(t, str):
            skipped["trimap: " + t[:50]] += 1
            continue
        w, h, box, vals = t
        if (ii["width"], ii["height"]) != (w, h):
            skipped["trimap size != image size"] += 1
            continue
        if box is None:   # 23 trimaps are all-background: keep the image unboxed (autolabel boxes it)
            skipped["empty trimap -> kept unboxed"] += 1
            sp = "cat" if (info[stem][1] == 1 if stem in info else breed[:1].isupper()) else "dog"
            r = {"path": rel(p), "source": "public/oxford_pets", "label": "cat" if sp == "cat" else "animal",
                 "group": f"oxford_pets:{stem}", "width": w, "height": h,
                 "meta": {"species": sp, "split_hint": split.get(stem), "unboxed": "trimap is all background"}}
            if sp == "cat":
                r["breed"] = breed
            else:
                r["meta"]["breed"] = breed
            recs.append(r)
            continue
        if stem in info:
            species = "cat" if info[stem][1] == 1 else "dog"
        else:  # dataset convention: cat breeds are Capitalised, dog breeds lower-case
            species = "cat" if breed[:1].isupper() else "dog"
        label = "cat" if species == "cat" else "animal"
        xy = clamp_box(*box, w, h)
        b = {"xyxy": xy, "label": label, "orig": breed}
        meta = {"species": species, "split_hint": split.get(stem), "in_list": stem in info,
                "boxes_exhaustive": "one_pet_assumed", "box_from": "trimap_fg+boundary",
                "trimap": rel(ann / "trimaps" / (stem + ".png")),
                "license": "CC BY-SA 4.0 (annotations); images: see Oxford-IIIT Pet page"}
        if ii.get("orientation") not in (None, 1):
            meta["exif_orientation"] = ii["orientation"]
        head = _voc_head(ann / "xmls" / (stem + ".xml"))
        if head:
            meta["head_xyxy"] = head
        if species == "dog":
            meta["breed"] = breed
        r = {"path": rel(p), "source": "public/oxford_pets", "label": label, "boxes": [b],
             "box_source": "dataset", "group": f"oxford_pets:{stem}", "width": w, "height": h,
             "meta": meta}
        if species == "cat":
            r["breed"] = breed
        recs.append(r)
    for k, v in skipped.items():
        log(f"oxford skipped {v}: {k}")
    finish_manifest("oxford_pets", recs)


def _trimap_safe(p):
    try:
        return trimap_box(p)
    except Exception as e:  # noqa: BLE001
        return f"{type(e).__name__}: {e}"


# ------------------------------------------------------------------ Open Images V7
OI_META = {
    "class-descriptions-boxable.csv": "https://storage.googleapis.com/openimages/v7/oidv7-class-descriptions-boxable.csv",
    "hierarchy.json": "https://storage.googleapis.com/openimages/2018_04/bbox_labels_600_hierarchy.json",
    "train-annotations-bbox.csv": "https://storage.googleapis.com/openimages/v6/oidv6-train-annotations-bbox.csv",
    "validation-annotations-bbox.csv": "https://storage.googleapis.com/openimages/v5/validation-annotations-bbox.csv",
    "test-annotations-bbox.csv": "https://storage.googleapis.com/openimages/v5/test-annotations-bbox.csv",
    "train-images-boxable-with-rotation.csv": "https://storage.googleapis.com/openimages/2018_04/train/train-images-boxable-with-rotation.csv",
    "validation-images-with-rotation.csv": "https://storage.googleapis.com/openimages/2018_04/validation/validation-images-with-rotation.csv",
    "test-images-with-rotation.csv": "https://storage.googleapis.com/openimages/2018_04/test/test-images-with-rotation.csv",
}
OI_SPLITS = {"train": "train-images-boxable-with-rotation.csv",
             "validation": "validation-images-with-rotation.csv",
             "test": "test-images-with-rotation.csv"}
# Animal-subtree classes that are not live animals for our purposes (toys / mostly food / fossils).
OI_NOT_ANIMAL = {"Teddy bear", "Dinosaur", "Oyster", "Shrimp"}
OI_WILD_FELIDS = {"Lynx", "Leopard", "Cheetah", "Jaguar (Animal)", "Tiger", "Lion"}


def _oi_tree(meta: Path):
    names = {r[0]: r[1] for r in csv.reader(open(meta / "class-descriptions-boxable.csv", encoding="utf-8"))}
    h = json.loads((meta / "hierarchy.json").read_text())
    ancestors = defaultdict(set)   # mid -> set of ancestor mids (all paths)
    depth = {}
    animal = None

    def find(n):
        if names.get(n.get("LabelName")) == "Animal":
            return n
        for c in n.get("Subcategory", []):
            r = find(c)
            if r:
                return r
    animal = find(h)

    def walk(n, anc, d):
        mid = n["LabelName"]
        ancestors[mid] |= set(anc)
        depth[mid] = max(depth.get(mid, 0), d)
        for c in n.get("Subcategory", []):
            walk(c, anc + [mid], d + 1)
    walk(animal, [], 0)
    keep = {m for m in ancestors if names.get(m) not in OI_NOT_ANIMAL}
    # a class that only appears below an excluded class is excluded too (none today)
    return names, keep, ancestors, depth


def _iou(a, b):
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / u if u > 0 else 0.0


def stage_openimages(args):
    root = PUB / "openimages"
    meta = root / "meta"
    for fn, url in OI_META.items():
        if not (meta / fn).exists():
            log(f"openimages: downloading {fn}")
        download(url, meta / fn)
    names, animal, ancestors, depth = _oi_tree(meta)
    cat_mid = next(m for m, n in names.items() if n == "Cat")
    log(f"openimages: {len(animal)} animal classes (excluded {sorted(OI_NOT_ANIMAL)})")
    # 1. filtered box rows per split, cached
    rows = defaultdict(list)   # image id -> list of (split, row dict)
    for split in OI_SPLITS:
        cache = meta / f"animal-boxes-{split}.csv"
        if not cache.exists():
            log(f"openimages: filtering {split} boxes")
            with open(meta / f"{split}-annotations-bbox.csv", encoding="utf-8") as f, \
                    open(str(cache) + ".tmp", "w", encoding="utf-8") as out:
                hdr = f.readline()
                out.write(hdr)
                for line in f:
                    if line.split(",", 3)[2] in animal:
                        out.write(line)
            os.replace(str(cache) + ".tmp", cache)
        with open(cache, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                rows[r["ImageID"]].append((split, r))
    log(f"openimages: {len(rows)} images with animal boxes")
    # 2. image info (licence / rotation) for those images
    info = {}
    for split, fn in OI_SPLITS.items():
        with open(meta / fn, encoding="utf-8") as f:
            for r in csv.DictReader(f):
                if r["ImageID"] in rows:
                    info[r["ImageID"]] = r
    # 3. selection: per-class cap, rarest class first; Cat gets its own cap
    img_classes = {i: {r["LabelName"] for _, r in rs} for i, rs in rows.items()}
    eligible = {}
    rot_skip = noinfo = 0
    for i in rows:
        inf = info.get(i)
        if inf is None:
            noinfo += 1
            continue
        rot = (inf.get("Rotation") or "").strip()
        if rot not in ("", "0", "0.0"):
            rot_skip += 1
            continue
        eligible[i] = img_classes[i]
    by_class = defaultdict(list)
    for i, cs in eligible.items():
        for c in cs:
            by_class[c].append(i)
    selected = set()
    count = Counter()
    order = sorted(by_class, key=lambda c: len(by_class[c]))
    for c in order:
        cap = args.oi_cat_cap if c == cat_mid else args.oi_cap
        ids = sorted(by_class[c], key=lambda i: h01(f"oi:{c}:{i}"))
        # prefer real animals over depictions
        dep = {i for i in ids if all(r["IsDepiction"] == "1" for _, r in rows[i] if r["LabelName"] == c)}
        ids = [i for i in ids if i not in dep] + [i for i in ids if i in dep]
        have = sum(1 for i in ids if i in selected)
        for i in ids:
            if have >= cap:
                break
            if i not in selected:
                selected.add(i)
                have += 1
    for i in selected:
        for c in eligible[i]:
            count[c] += 1
    log(f"openimages: selected {len(selected)} images (skipped rotation!=0: {rot_skip}, no info: {noinfo}); "
        f"Cat images: {count[cat_mid]}")
    (root / "selection.json").write_text(json.dumps(
        {names.get(c, c): {"available": len(by_class[c]), "selected_images_with_class": count[c]}
         for c in order}, indent=1))
    split_of = {i: rows[i][0][0] for i in selected}
    jobs = [(f"https://s3.amazonaws.com/open-images-dataset/{split_of[i]}/{i}.jpg",
             root / "images" / split_of[i] / f"{i}.jpg") for i in sorted(selected)]
    ok, failed = fetch_many(jobs, args.workers_oi, "openimages images", check=check_jpeg)
    for u, e in failed[:20]:
        log(f"openimages FAILED {u}: {e}")
    # 4. manifest
    recs, skipped = [], Counter()
    for i in sorted(selected):
        p = root / "images" / split_of[i] / f"{i}.jpg"
        if not p.exists():
            skipped["missing"] += 1
            continue
        try:
            ii = image_info(p)
        except Exception:  # noqa: BLE001
            skipped["bad header"] += 1
            continue
        if ii.get("orientation") not in (None, 1):
            skipped[f"exif orientation {ii['orientation']}"] += 1
            continue
        w, h = ii["width"], ii["height"]
        cand = []
        for _, r in rows[i]:
            mid = r["LabelName"]
            xy = clamp_box(float(r["XMin"]) * w, float(r["YMin"]) * h, float(r["XMax"]) * w,
                           float(r["YMax"]) * h, w, h)
            if xy is None:
                continue
            b = {"xyxy": xy, "label": "cat" if mid == cat_mid else "animal", "orig": names.get(mid, mid)}
            for k, key in (("IsGroupOf", "group_of"), ("IsDepiction", "depiction"),
                           ("IsOccluded", "occluded"), ("IsTruncated", "truncated"), ("IsInside", "inside")):
                if r.get(k) == "1":
                    b[key] = True
            cand.append((mid, b))
        # drop a generic box (e.g. "Mammal") that duplicates a more specific one ("Dog") of the same object,
        # and exact cross-class duplicates (IoU>0.9) mapped to the same tier
        boxes, ndup = [], 0
        # Open Images often boxes one domestic cat twice, as "Cat" and as "Lynx"/"Leopard"/...; a few such
        # pairs are real bobcats. Keep the Cat box, drop the wild-felid twin, flag the record for review.
        cat_xy = [b["xyxy"] for m, b in cand if m == cat_mid]
        felid_twins = [b["orig"] for m, b in cand if names.get(m) in OI_WILD_FELIDS and
                       any(_iou(b["xyxy"], c) > 0.5 for c in cat_xy)]
        cand = [(m, b) for m, b in cand if not (names.get(m) in OI_WILD_FELIDS and
                                                any(_iou(b["xyxy"], c) > 0.5 for c in cat_xy))]
        for k, (mid, b) in enumerate(cand):
            dup = False
            for k2, (mid2, b2) in enumerate(cand):
                if k2 == k:
                    continue
                iou = _iou(b["xyxy"], b2["xyxy"])
                if mid in ancestors.get(mid2, ()) and iou > 0.5:
                    dup = True
                elif (iou > 0.9 and b["label"] == b2["label"] and mid != mid2 and
                      (depth.get(mid, 0), mid) < (depth.get(mid2, 0), mid2)):
                    dup = True
                if dup:
                    break
            if dup:
                ndup += 1
            else:
                boxes.append(b)
        inf = info[i]
        meta_ = {"oi_id": i, "split_hint": split_of[i], "boxes_exhaustive": False,
                 "boxed_classes": sorted({names.get(m, m) for m, _ in cand}),
                 "license": inf.get("License"), "author": inf.get("Author"),
                 "author_url": inf.get("AuthorProfileURL"), "original_url": inf.get("OriginalURL"),
                 "landing_url": inf.get("OriginalLandingURL"), "title": inf.get("Title")}
        if ndup:
            meta_["n_hierarchy_dups_dropped"] = ndup
        if felid_twins:
            meta_["felid_twin_dropped"] = sorted(set(felid_twins))
        for key in ("group_of", "depiction"):
            n = sum(1 for b in boxes if b.get(key))
            if n:
                meta_[f"n_{key}"] = n
        r = flag_overlaps({"path": rel(p), "source": "public/openimages", "label": image_label(boxes),
                           "boxes": boxes, "box_source": "dataset", "group": f"openimages:{i}",
                           "width": w, "height": h, "meta": meta_})
        if felid_twins:
            r["review"] = (f"Cat box was also labelled {'/'.join(sorted(set(felid_twins)))} (twin dropped): "
                           "domestic cat or wild felid? " + r.get("review", "")).strip()
        recs.append(r)
    for k, v in skipped.items():
        log(f"openimages skipped {v}: {k}")
    finish_manifest("openimages", recs)



# ------------------------------------------------------------------ Wikimedia Commons (coat-labelled cats)
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
COMMONS_ROOTS = ("Cats by color", "Individual cats")
# sub-category names containing any of these are not photos of real cats' whole bodies
COMMONS_SKIP = ("in art", "art by", "artwork", "painting", "drawing", "illustrat", "sculpt", "statue",
                "figurine", "toys", " toy", "fiction", "cartoon", "anime", "manga", "logo", "heraldr", "coat of arms",
                "stamp", "postcard", "poster", "advert", "emoji", "icon", "comic", "film", "plush", "costume",
                "paws", "claws", "eyes by", " eyes", "comparison", "dyed", "pink cats", "video", "audio",
                "sound", "x-ray", "skeleton", "taxiderm", "dead ", "mummif", "diagram", "map", "text",
                "book", "porcelain", "ceramic", "netsuke", "mosaic", "graffiti", "fabric", "embroider",
                "tattoo", "lego", "sticker", "shirt", "pillow", "mug", "ornament", "famous cats",
                "photographs by", "photos by", "media by", "svg", "png", "gif", "emblem", "signs",
                "sculpture", "monument", "memorial", "grave", "coins", "banknote", "litter box", "food",
                "abundistic", "unidentified", "ems code", " tails", " noses", "whisker", " ears", " fur ",
                "mascot", "puppet", "robot", "costum", "cosplay", "wikipedians")
# a file that is ALSO in a category with one of these is not a photo of a real cat
COMMONS_FILE_SKIP = ("in art", "painting", "drawing", "illustrat", "sculpt", "statue", "figurine", "toys",
                     "cartoon", "logo", "stamps", "postcard", "poster", "plush", "taxiderm", "dead cats",
                     "skeleton", "x-ray", "comparison", "collage", "dyed", "advertis", "netsuke", "porcelain")
COMMONS_LICENCE_OK = ("cc0", "public domain", "pd", "cc by", "cc-by", "attribution", "cc sa", "no restrictions",
                      "copyrighted free use", "fal")
COMMONS_LICENCE_BAD = ("nc", "nd", "fair use", "non-free", "copyrighted")


def _commons_get(params: dict, retries: int = 8) -> dict:
    """One Commons API call. Serial and paced. Goes through the curl CLI (HTTP/2): the API answers
    Python's urllib (HTTP/1.1) with 429 even at a few requests per minute, curl it serves normally."""
    import urllib.parse
    q = dict(params, format="json", formatversion="2", maxlag="5")
    url = COMMONS_API + "?" + urllib.parse.urlencode(q)
    err = None
    for attempt in range(retries):
        r = subprocess.run(["curl", "-sS", "--http2", "-m", "60", "-A", UA, "-D", "-", url],
                           capture_output=True)
        out = r.stdout
        hdr, _, body = out.partition(b"\r\n\r\n")
        while body.startswith(b"HTTP/"):          # skip 100-continue / redirect header blocks
            hdr, _, body = body.partition(b"\r\n\r\n")
        status = hdr.split(b" ", 2)[1] if hdr.startswith(b"HTTP/") else b"0"
        if r.returncode == 0 and status == b"200":
            try:
                d = json.loads(body)
            except ValueError as e:
                err = e
                time.sleep(5)
                continue
            if "error" in d:
                if d["error"].get("code") == "maxlag":
                    time.sleep(5 + 5 * attempt)
                    continue
                raise IOError(d["error"])
            time.sleep(COMMONS_API_DELAY)
            return d
        err = f"curl rc={r.returncode} http={status.decode()} {r.stderr.decode(errors='replace')[:200]}"
        ra = 0.0
        for line in hdr.split(b"\r\n"):
            if line.lower().startswith(b"retry-after:"):
                try:
                    ra = float(line.split(b":", 1)[1])
                except ValueError:
                    pass
        time.sleep(max(ra, min(120, 3 * 2 ** attempt)))
    raise IOError(f"commons api failed: {err}")


COMMONS_API_DELAY = 2.5   # seconds between API calls (serial): Wikimedia rate-limits anonymous bursts


def _commons_members(cat: str) -> tuple[list[str], list[str]]:
    subs, files, cont = [], [], {}
    while True:
        d = _commons_get(dict(action="query", list="categorymembers", cmtitle="Category:" + cat,
                              cmtype="subcat|file", cmlimit="500", **cont))
        for m in d["query"]["categorymembers"]:
            (subs if m["ns"] == 14 else files).append(m["title"])
        if "continue" not in d:
            return [s[len("Category:"):] for s in subs], files
        cont = {"cmcontinue": d["continue"]["cmcontinue"]}


def _commons_skip(cat: str) -> bool:
    c = cat.lower()
    return any(k in c for k in COMMONS_SKIP)


def _licence_ok(short: str) -> bool:
    s = (short or "").lower()
    if not s or any(b in s.replace("-", " ").split() for b in COMMONS_LICENCE_BAD):
        return False
    return any(s.startswith(k) or k in s for k in COMMONS_LICENCE_OK)


def _strip_html(s):
    import html
    import re
    return html.unescape(re.sub(r"<[^>]+>", "", s or "")).strip()[:300]


def _commons_fetch_paced(jobs, args):
    """upload.wikimedia.org answers bursts with 429 + Retry-After: 600. Fetch serially with a pause,
    honour Retry-After in full, stop after --commons-budget-min minutes (rerun to continue)."""
    todo = [(u, d) for u, d in jobs if not (d.exists() and d.stat().st_size > 0)]
    log(f"commons images: {len(jobs)} wanted, {len(jobs) - len(todo)} on disk, {len(todo)} to fetch (paced)")
    t_end = time.time() + 60 * args.commons_budget_min
    got = bad = 0
    for k, (url, dest) in enumerate(todo, 1):
        if time.time() > t_end:
            log(f"commons images: time budget used, {len(todo) - k + 1} left - rerun 'commons' to continue")
            break
        for attempt in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=60) as r:
                    data = r.read()
                dest.parent.mkdir(parents=True, exist_ok=True)
                tmp = dest.with_name(dest.name + ".part")
                tmp.write_bytes(data)
                try:
                    check_jpeg(tmp)
                except Exception as e:  # noqa: BLE001
                    tmp.unlink(missing_ok=True)
                    raise IOError(f"bad jpeg: {e}")
                os.replace(tmp, dest)
                got += 1
                break
            except urllib.error.HTTPError as e:
                if e.code in (429, 503):
                    ra = e.headers.get("Retry-After") if e.headers else None
                    wait = min(900, float(ra)) if ra and ra.isdigit() else 60
                    log(f"commons images: HTTP {e.code}, waiting {wait:.0f}s (Retry-After)")
                    time.sleep(wait)
                    continue
                bad += 1
                break
            except Exception:  # noqa: BLE001
                time.sleep(5)
        else:
            bad += 1
        time.sleep(args.commons_pause)
        if k % 200 == 0:
            log(f"commons images: {k}/{len(todo)} ({got} ok, {bad} failed)")
    log(f"commons images: fetched {got}, failed {bad}")


def stage_commons(args):
    root = PUB / "commons"
    meta = root / "meta"
    meta.mkdir(parents=True, exist_ok=True)
    # 1. category walk (cached)
    tree_p = meta / "category_walk.json"
    part_p = meta / "category_walk.partial.json"
    if tree_p.exists():
        walk = json.loads(tree_p.read_text())
    else:
        # cat -> {"depth", "root", "parent"}; file -> [cats]. Checkpointed so an interrupted walk resumes.
        if part_p.exists():
            st = json.loads(part_p.read_text())
            walk, frontier, seen = st["walk"], [tuple(f) for f in st["frontier"]], set(st["seen"])
            log(f"commons: resuming walk at {len(walk['cats'])} categories, frontier {len(frontier)}")
        else:
            walk = {"cats": {}, "files": {}}
            frontier = [(r, 0, r, None) for r in COMMONS_ROOTS]
            seen = set(COMMONS_ROOTS)

        def checkpoint():
            part_p.write_text(json.dumps({"walk": walk, "frontier": frontier, "seen": sorted(seen)}))

        nxt_by_parent = defaultdict(list)
        while frontier and len(walk["cats"]) < args.commons_max_cats:
            cat, depth, rt, parent = frontier.pop(0)
            try:
                subs, files_ = _commons_members(cat)
            except IOError as e:
                log(f"commons: category {cat!r} failed, skipped: {e}")
                continue
            walk["cats"][cat] = {"depth": depth, "root": rt, "parent": parent}
            for fl in files_:
                walk["files"].setdefault(fl, []).append(cat)
            if depth < args.commons_depth:
                for s in subs:
                    if s not in seen and not _commons_skip(s):
                        seen.add(s)
                        nxt_by_parent[cat].append((s, depth + 1, rt, cat))
            if not frontier or frontier[0][1] != depth:
                # next level: round-robin over parents, so a --commons-max-cats cut is spread evenly
                lists = list(nxt_by_parent.values())
                rr = [l[k] for k in range(max(map(len, lists), default=0)) for l in lists if k < len(l)]
                frontier = rr + frontier
                nxt_by_parent = defaultdict(list)
                log(f"commons: level {depth} done: {len(walk['cats'])} categories, {len(walk['files'])} files, "
                    f"next level {len(rr)}")
            if len(walk["cats"]) % 50 == 0:
                log(f"commons: walked {len(walk['cats'])} categories, {len(walk['files'])} files")
                checkpoint()
        tree_p.write_text(json.dumps(walk))
        part_p.unlink(missing_ok=True)
    files = walk["files"]
    log(f"commons: {len(walk['cats'])} categories, {len(files)} files in the walk")
    # 2. image info (cached, batched 50)
    info_p = meta / "imageinfo.jsonl"
    info = {}
    if info_p.exists():
        for l in open(info_p, encoding="utf-8"):
            d = json.loads(l)
            info[d["title"]] = d
    todo = [t for t in files if t not in info and t.lower().endswith((".jpg", ".jpeg"))]
    log(f"commons: imageinfo cached {len(info)}, to query {len(todo)} (jpeg only)")

    def batch(titles):
        out, cont = {}, {}
        while True:
            d = _commons_get(dict(action="query", prop="imageinfo|categories", titles="|".join(titles),
                                  iiprop="url|size|mime|sha1|extmetadata", iiurlwidth=str(args.commons_width),
                                  iiextmetadatafilter="LicenseShortName|LicenseUrl|Artist|Credit|UsageTerms|Copyrighted",
                                  clshow="!hidden", cllimit="max", **cont))
            for p in d["query"].get("pages", []):
                o = out.setdefault(p["title"], {"title": p["title"], "pageid": p.get("pageid"), "cats": []})
                o["cats"] += [c["title"][len("Category:"):] for c in p.get("categories", [])]
                if p.get("imageinfo"):
                    ii = p["imageinfo"][0]
                    em = ii.get("extmetadata", {})
                    o.update({"url": ii.get("url"), "thumburl": ii.get("thumburl"), "mime": ii.get("mime"),
                              "width": ii.get("width"), "height": ii.get("height"), "sha1": ii.get("sha1"),
                              "descriptionurl": ii.get("descriptionurl"),
                              "licence": _strip_html(em.get("LicenseShortName", {}).get("value")),
                              "licence_url": _strip_html(em.get("LicenseUrl", {}).get("value")),
                              "artist": _strip_html(em.get("Artist", {}).get("value")),
                              "credit": _strip_html(em.get("Credit", {}).get("value"))})
            if "continue" not in d:
                return list(out.values())
            cont = {k: v for k, v in d["continue"].items()}

    chunks = [todo[k:k + 50] for k in range(0, len(todo), 50)]
    with open(info_p, "a", encoding="utf-8") as f:
        for n, ch in enumerate(chunks, 1):
            try:
                res = batch(ch)
            except IOError as e:
                log(f"commons: imageinfo batch {n} failed (rerun to retry): {e}")
                continue
            for o in res:
                info[o["title"]] = o
                f.write(json.dumps(o, ensure_ascii=False) + "\n")
            if n % 50 == 0:
                log(f"commons: imageinfo {n}/{len(chunks)} batches")
    # 3. selection
    coat_cats = {c for c, v in walk["cats"].items() if v["root"] == "Cats by color"}
    indiv_cats = {c for c, v in walk["cats"].items() if v["root"] == "Individual cats" and v["depth"] >= 1}
    cand, why = [], Counter()
    for t, cats in files.items():
        o = info.get(t)
        if not o or not o.get("url"):
            why["no info / not jpeg"] += 1
            continue
        if o.get("mime") != "image/jpeg":
            why["not jpeg"] += 1
            continue
        if not _licence_ok(o.get("licence")):
            why["licence " + (o.get("licence") or "missing")[:30]] += 1
            continue
        if min(o.get("width") or 0, o.get("height") or 0) < args.commons_min_side:
            why["too small"] += 1
            continue
        allcats = set(o.get("cats") or []) | set(cats)
        if any(k in c.lower() for c in allcats for k in COMMONS_FILE_SKIP):
            why["skip-word category"] += 1
            continue
        cand.append(t)
    # per-category cap for variety, then a global cap; deterministic order
    cand.sort(key=lambda t: h01("commons:" + t))
    per_cat, sel = Counter(), []
    for t in cand:
        cats = files[t]
        if all(per_cat[c] >= args.commons_per_cat for c in cats):
            why["per-category cap"] += 1
            continue
        for c in cats:
            per_cat[c] += 1
        sel.append(t)
        if len(sel) >= args.commons_cap:
            break
    for k, v in why.most_common():
        log(f"commons: excluded {v}: {k}")
    log(f"commons: selected {len(sel)} of {len(cand)} eligible")

    def dest(t):
        stem = hashlib.sha1(t.encode()).hexdigest()[:16]
        return root / "images" / stem[:2] / f"{stem}.jpg"

    jobs = [(info[t].get("thumburl") or info[t]["url"], dest(t)) for t in sel]
    _commons_fetch_paced(jobs, args)
    recs = []
    for t in sel:
        p = dest(t)
        if not p.exists():
            continue
        try:
            ii = image_info(p)
        except Exception:  # noqa: BLE001
            continue
        o = info[t]
        allcats = sorted(set(o.get("cats") or []) | set(files[t]))
        coats = sorted({c for c in allcats if c in coat_cats})
        indiv = sorted({c for c in allcats if c in indiv_cats or c.endswith("(cat)")})
        m = {"title": t, "page": o.get("descriptionurl"), "license": o.get("licence"),
             "license_url": o.get("licence_url"), "author": o.get("artist"), "credit": o.get("credit"),
             "categories": allcats, "coat_categories": coats, "individual": indiv[0] if len(indiv) == 1 else (indiv or None),
             "commons_sha1": o.get("sha1"), "original_size": [o.get("width"), o.get("height")],
             "unboxed": "no boxes in source; image may contain several cats or other animals"}
        if ii.get("orientation") not in (None, 1):
            m["exif_orientation"] = ii["orientation"]
        r = {"path": rel(p), "source": "public/commons", "label": "cat",
             "group": f"commons_cat:{indiv[0]}" if len(indiv) == 1 else f"commons:{t}",
             "width": ii["width"], "height": ii["height"], "meta": m}
        if coats:
            r["coat"] = "; ".join(c.lower().replace(" cats", "").replace(" kittens", " (kitten)") for c in coats)
        recs.append(r)
    finish_manifest("commons", recs)


# ------------------------------------------------------------------ verify / status
def _ffmpeg_decode(path: str):
    p = DATA_ROOT / path
    try:
        st = p.stat()
        r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(p), "-f", "null", "-"],
                           capture_output=True, timeout=120)
        err = r.stderr.decode(errors="replace").strip()
        sha = hashlib.sha1(p.read_bytes()).hexdigest()
        # ffmpeg prints recoverable warnings at -v error for some valid JPEGs; only a non-zero exit is fatal
        return path, {"ok": r.returncode == 0, "err": err[:300], "size": st.st_size,
                      "mtime": int(st.st_mtime), "sha1": sha}
    except Exception as e:  # noqa: BLE001
        return path, {"ok": False, "err": str(e)[:300]}


def stage_verify(args, names=("coco", "oxford_pets", "openimages", "commons")):
    for name in names:
        man = MANIFESTS / f"public_{name}.jsonl"
        if not man.exists():
            continue
        paths = [json.loads(l)["path"] for l in open(man, encoding="utf-8") if l.strip()]
        ver = load_verified(name)
        todo = []
        for p in paths:
            v = ver.get(p)
            try:
                st = (DATA_ROOT / p).stat()
            except FileNotFoundError:
                ver[p] = {"ok": False, "err": "missing"}
                continue
            if not v or v.get("size") != st.st_size or v.get("mtime") != int(st.st_mtime):
                todo.append(p)
        log(f"verify {name}: {len(paths)} in manifest, {len(todo)} to decode")
        with cf.ThreadPoolExecutor(args.procs) as ex:
            for k, (p, v) in enumerate(ex.map(_ffmpeg_decode, todo), 1):
                ver[p] = v
                if k % 5000 == 0:
                    log(f"verify {name}: {k}/{len(todo)}")
        tmp = PUB / name / "verified.json.tmp"
        tmp.write_text(json.dumps(ver))
        os.replace(tmp, PUB / name / "verified.json")
        bad = [p for p in paths if not ver.get(p, {}).get("ok")]
        warn = sum(1 for p in paths if ver.get(p, {}).get("ok") and ver[p].get("err"))
        log(f"verify {name}: {len(paths) - len(bad)} decode ok ({warn} with ffmpeg warnings), {len(bad)} bad")
        for p in bad[:10]:
            log(f"  bad {p}: {ver.get(p, {}).get('err')}")
        # rewrite the manifest without bad files, with sha1
        recs = [json.loads(l) for l in open(man, encoding="utf-8") if l.strip()]
        finish_manifest(name, recs)
    # cross-source exact duplicates
    seen = defaultdict(list)
    for name in names:
        for p, v in load_verified(name).items():
            if v.get("sha1"):
                seen[v["sha1"]].append(p)
    dups = [v for v in seen.values() if len(v) > 1]
    log(f"verify: {len(dups)} byte-identical duplicate groups across public sources")


def stage_status(args):
    for name in ("coco", "oxford_pets", "openimages", "commons"):
        man = MANIFESTS / f"public_{name}.jsonl"
        if not man.exists():
            print(f"{name}: no manifest")
            continue
        recs = [json.loads(l) for l in open(man, encoding="utf-8") if l.strip()]
        lab = Counter(r["label"] for r in recs)
        bl = Counter(b["label"] for r in recs for b in r.get("boxes") or [])
        size = sum((DATA_ROOT / r["path"]).stat().st_size for r in recs if (DATA_ROOT / r["path"]).exists())
        ver = load_verified(name)
        nver = sum(1 for r in recs if ver.get(r["path"], {}).get("ok"))
        du = subprocess.run(["du", "-sh", "--apparent-size", str(PUB / name)], capture_output=True, text=True).stdout.split()[0]
        print(f"{name}: {len(recs)} images ({size / 1e9:.2f} GB images, dir {du}), labels {dict(lab)}, "
              f"boxes {dict(bl)}, ffmpeg-verified {nver}")
        if name == "oxford_pets":
            print("   cat breeds:", dict(Counter(r.get("breed") for r in recs if r["label"] == "cat")))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("stage", choices=["all", "coco", "oxford", "openimages", "commons", "verify", "status"])
    ap.add_argument("--coco-negatives", type=int, default=3000)
    ap.add_argument("--oi-cap", type=int, default=1500, help="max Open Images images per animal class")
    ap.add_argument("--oi-cat-cap", type=int, default=40000, help="max Open Images images with a Cat box")
    ap.add_argument("--workers-coco", type=int, default=32)
    ap.add_argument("--workers-oi", type=int, default=64)
    ap.add_argument("--commons-depth", type=int, default=2, help="sub-category depth below the roots")
    ap.add_argument("--commons-max-cats", type=int, default=450)
    ap.add_argument("--commons-cap", type=int, default=20000, help="max Commons images")
    ap.add_argument("--commons-per-cat", type=int, default=2000, help="max images per Commons category")
    ap.add_argument("--commons-width", type=int, default=1280, help="thumbnail width to fetch")
    ap.add_argument("--commons-min-side", type=int, default=320)
    ap.add_argument("--commons-pause", type=float, default=1.0, help="seconds between Commons image requests")
    ap.add_argument("--commons-budget-min", type=float, default=240, help="stop fetching Commons images after N minutes")
    ap.add_argument("--procs", type=int, default=os.cpu_count() or 8)
    a = ap.parse_args(argv)
    log(f"data root {DATA_ROOT}")
    if a.stage in ("all", "coco"):
        stage_coco(a)
    if a.stage in ("all", "oxford"):
        stage_oxford(a)
    if a.stage in ("all", "openimages"):
        stage_openimages(a)
    if a.stage in ("all", "commons"):
        stage_commons(a)
    if a.stage in ("all", "verify"):
        stage_verify(a)
    if a.stage in ("all", "status", "verify"):
        stage_status(a)
    return 0


if __name__ == "__main__":
    sys.exit(main())
