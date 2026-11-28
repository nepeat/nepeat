#!/usr/bin/env python3
"""Fetch every photo/video of Emma from https://emma.pet into data/raw/emma_pet/.

emma.pet is a static thumbsup gallery: <li data-src=... data-download-url=...
data-filename=...> items, optional nested albums in <div id="albums">, optional
videos (lightGallery + video.js, sources in hidden <div id="videos"> blocks).
At the time of writing the site has one album (Home), 791 images and no videos;
the best copy served is media/large/ (EXIF stripped, ~1333x1000 / 1500x1000);
media/original/ is 404, which this script re-probes on every run.

Stdlib only; needs ffmpeg/ffprobe on PATH for decode checks, hashing and video
frames.  Rerunnable and resumable: finished files are recorded in
data/raw/emma_pet/_state.json and skipped; partial downloads live in *.part.

  cd aislop/emmanet
  python3 -m emmanet.fetch_emma_pet            # fetch + verify + manifest
  python3 -m emmanet.fetch_emma_pet --recheck  # also re-HEAD finished files
  python3 -m emmanet.fetch_emma_pet --offline  # rebuild manifest from disk only
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import hashlib
import html.parser
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

BASE_URL = "https://emma.pet/"
UA = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
MAX_WORKERS = 4  # politeness cap: never more than 4 requests in flight

try:  # the manifest contract (paths relative to the data root, EMMANET_DATA override)
    from emmanet.labels import DATA_ROOT, validate
except ImportError:  # run as a plain file
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from emmanet.labels import DATA_ROOT, validate

ROOT = DATA_ROOT  # state keys and manifest paths are relative to this
OUT = ROOT / "raw" / "emma_pet"
IMG_DIR = OUT / "images"
VID_DIR = OUT / "videos"
FRAME_DIR = OUT / "frames"
STATE = OUT / "_state.json"
MANIFEST = ROOT / "manifests" / "emma_pet.jsonl"

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".heic", ".tif", ".tiff"}
VIDEO_EXT = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}

FRAME_FPS = 1.5          # sampling rate before dedup
FRAME_DHASH_MIN = 6      # keep a frame only if >= this many bits from the last kept one
BURST_SECONDS = 30       # timestamped shots within this gap share a group
BURST_SEQ_GAP = 2        # IMG_1234 / IMG_1236 share a group (same camera family)
NEAR_DUP_BITS = 8        # dHash(64 bit) distance <= this -> same group


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- HTTP

def request(url: str, method: str = "GET", timeout: float = 60.0):
    req = urllib.request.Request(url, method=method, headers={
        "User-Agent": UA,
        "Accept": "*/*",
        "Accept-Language": "en-US,en;q=0.8",
    })
    return urllib.request.urlopen(req, timeout=timeout)


def get_text(url: str) -> str:
    with request(url) as r:
        return r.read().decode("utf-8", "replace")


def head(url: str) -> dict | None:
    try:
        with request(url, "HEAD", timeout=30) as r:
            ctype = r.headers.get("Content-Type", "")
            if ctype.startswith("text/html"):
                return None
            return {"size": int(r.headers.get("Content-Length", -1)),
                    "etag": r.headers.get("ETag", ""), "ctype": ctype}
    except urllib.error.HTTPError as e:
        if e.code in (403, 404, 410):
            return None
        raise


def download(url: str, dest: Path, tries: int = 4) -> dict:
    """Download url to dest via dest.part with Range resume; returns size/etag."""
    part = dest.with_name(dest.name + ".part")
    dest.parent.mkdir(parents=True, exist_ok=True)
    last = None
    for attempt in range(tries):
        try:
            have = part.stat().st_size if part.exists() else 0
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
            if have:
                req.add_header("Range", f"bytes={have}-")
            with urllib.request.urlopen(req, timeout=120) as r:
                if have and r.status != 206:  # server ignored Range; start over
                    have = 0
                total = r.headers.get("Content-Range", "").rpartition("/")[2]
                total = int(total) if total.isdigit() else int(r.headers.get("Content-Length", -1)) + have
                etag = r.headers.get("ETag", "")
                with open(part, "ab" if have else "wb") as f:
                    shutil.copyfileobj(r, f, 1 << 20)
            size = part.stat().st_size
            if total >= 0 and size != total:
                raise IOError(f"short read {size}/{total}")
            os.replace(part, dest)
            return {"size": size, "etag": etag}
        except urllib.error.HTTPError as e:
            if e.code == 416 and part.exists():  # .part is complete or bogus
                part.unlink()
            last = e
            if e.code in (403, 404, 410):
                break
        except (OSError, IOError) as e:
            last = e
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"download failed {url}: {last}")


# --------------------------------------------------------------------------- parsing

class GalleryParser(html.parser.HTMLParser):
    """Collect media items, album links and video sources from a thumbsup page."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.items: list[dict] = []
        self.albums: list[str] = []
        self.video_sources: dict[str, list[str]] = {}  # hidden div id -> sources
        self._in_albums = 0
        self._div_stack: list[str | None] = []
        self._cur_video_div: str | None = None

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "div":
            did = a.get("id")
            self._div_stack.append(did)
            if did == "albums":
                self._in_albums = len(self._div_stack)
            if did and did.startswith("video"):
                self._cur_video_div = did
        elif tag == "li" and ("data-src" in a or "data-html" in a or "data-download-url" in a):
            self.items.append({
                "src": a.get("data-src") or "",
                "download": a.get("data-download-url") or "",
                "html": a.get("data-html") or "",
                "poster": a.get("data-poster") or "",
                "filename": a.get("data-filename") or "",
            })
        elif tag == "a" and self._in_albums:
            href = a.get("href") or ""
            if href.endswith(".html"):
                self.albums.append(href)
        elif tag == "source" and self._cur_video_div:
            if a.get("src"):
                self.video_sources.setdefault(self._cur_video_div, []).append(a["src"])

    def handle_endtag(self, tag):
        if tag == "div" and self._div_stack:
            did = self._div_stack.pop()
            if self._in_albums and len(self._div_stack) < self._in_albums:
                self._in_albums = 0
            if did and did == self._cur_video_div:
                self._cur_video_div = None


def crawl(index_url: str) -> tuple[list[dict], list[str]]:
    """BFS over album pages; returns (media entries, page urls)."""
    seen_pages, queue, entries, seen_media = set(), [(index_url, "Home")], [], set()
    while queue:
        page, album = queue.pop(0)
        if page in seen_pages:
            continue
        seen_pages.add(page)
        p = GalleryParser()
        p.feed(get_text(page))
        for href in p.albums:
            nxt = urllib.parse.urljoin(page, href)
            if nxt.startswith(BASE_URL) and nxt not in seen_pages:
                name = urllib.parse.unquote(Path(urllib.parse.urlparse(nxt).path).stem)
                queue.append((nxt, f"{album}/{name}" if album != "Home" else name))
        for it in p.items:
            urls = []
            if it["html"].startswith("#"):  # lightGallery video: sources in hidden div
                urls += p.video_sources.get(it["html"][1:], [])
            urls += [it["download"], it["src"]]
            urls = [urllib.parse.urljoin(page, u) for u in urls if u]
            if not urls:
                continue
            is_video = any(Path(urllib.parse.urlparse(u).path).suffix.lower() in VIDEO_EXT for u in urls)
            key = urls[0]
            if key in seen_media:
                continue
            seen_media.add(key)
            entries.append({"urls": urls, "filename": it["filename"], "album": album,
                            "kind": "video" if is_video else "photo"})
    return entries, sorted(seen_pages)


def original_candidates(url: str, filename: str) -> list[str]:
    """Guess higher-resolution originals thumbsup may publish next to media/large."""
    out = []
    if "/media/large/" in url:
        out.append(url.replace("/media/large/", "/media/original/"))
        if filename:
            d = url.rsplit("/", 1)[0].replace("/media/large", "/media/original")
            out.append(d + "/" + urllib.parse.quote(filename))
    return out


def local_name(url: str, filename: str) -> str:
    name = urllib.parse.unquote(urllib.parse.urlparse(url).path.rsplit("/", 1)[-1])
    name = re.sub(r"[^\w.\-()]+", "_", name)
    return name


# --------------------------------------------------------------------------- media checks

def ffmpeg_ok() -> bool:
    return shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def structural_ok(path: Path) -> bool:
    with open(path, "rb") as f:
        head_ = f.read(16)
        f.seek(max(0, path.stat().st_size - 32))
        tail = f.read()
    if head_[:3] == b"\xff\xd8\xff":
        return b"\xff\xd9" in tail
    if head_[:8] == b"\x89PNG\r\n\x1a\n":
        return b"IEND" in tail
    return True  # other formats: rely on ffmpeg


def dhash_and_size(path: Path) -> tuple[str, int, int]:
    """Fully decode with ffmpeg; return (64-bit dHash hex, width, height). Raises if undecodable."""
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=width,height", "-of", "csv=p=0", str(path)],
                           capture_output=True, text=True)
    if probe.returncode:
        raise ValueError(probe.stderr.strip()[:200])
    w, h = (int(x) for x in probe.stdout.strip().split(",")[:2])
    r = subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(path), "-frames:v", "1",
                        "-vf", "scale=9:8:flags=area,format=gray", "-f", "rawvideo", "-"],
                       capture_output=True)
    if r.returncode or len(r.stdout) != 72:
        raise ValueError(r.stderr.decode(errors="replace").strip()[:200] or "decode failed")
    return dhash_bytes(r.stdout), w, h


def dhash_bytes(px: bytes, w: int = 9, h: int = 8) -> str:
    bits = 0
    for y in range(h):
        row = px[y * w:(y + 1) * w]
        for x in range(w - 1):
            bits = (bits << 1) | (row[x] > row[x + 1])
    return f"{bits:016x}"


def hamming(a: str, b: str) -> int:
    return bin(int(a, 16) ^ int(b, 16)).count("1")


def sha1(path: Path) -> str:
    h = hashlib.sha1()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def exif_datetime(path: Path) -> str | None:
    """DateTimeOriginal from a JPEG APP1 Exif block (stdlib parser); None if absent."""
    try:
        data = path.read_bytes()[:256 * 1024]
        if data[:2] != b"\xff\xd8":
            return None
        i = 2
        while i + 4 < len(data) and data[i] == 0xFF:
            marker, ln = data[i + 1], int.from_bytes(data[i + 2:i + 4], "big")
            if marker == 0xE1 and data[i + 4:i + 10] == b"Exif\0\0":
                t = data[i + 10:i + 2 + ln]
                bo = "little" if t[:2] == b"II" else "big"
                u16 = lambda o: int.from_bytes(t[o:o + 2], bo)
                u32 = lambda o: int.from_bytes(t[o:o + 4], bo)

                def ifd(off):
                    n = u16(off)
                    return {u16(off + 2 + 12 * k): off + 2 + 12 * k for k in range(n)}
                ifd0 = ifd(u32(4))
                found = None
                if 0x8769 in ifd0:
                    sub = ifd(u32(ifd0[0x8769] + 8))
                    found = sub.get(0x9003) or sub.get(0x9004)
                found = found or ifd0.get(0x0132)
                if found:
                    off = u32(found + 8)
                    return t[off:off + 19].decode("ascii", "replace")
                return None
            if marker in (0xDA, 0xD9):
                return None
            i += 2 + ln
    except Exception:
        return None
    return None


# --------------------------------------------------------------------------- burst grouping

def _epoch(s: str) -> float | None:
    try:
        return time.mktime(time.strptime(s, "%Y:%m:%d %H:%M:%S"))
    except Exception:
        return None


def time_and_seq(name: str, exif_dt: str | None):
    """Return (family, epoch or None, seq or None) from EXIF or the filename."""
    stem = Path(name).stem
    t = _epoch(exif_dt) if exif_dt else None
    m = re.match(r"PXL_(\d{8})_(\d{6})(\d*)", stem)
    if m:
        t = t or _epoch(f"{m[1][:4]}:{m[1][4:6]}:{m[1][6:]} {m[2][:2]}:{m[2][2:4]}:{m[2][4:]}")
        return "PXL", t, None
    m = re.match(r"(\d{8})-([A-Za-z0-9]{4})(\d+)", stem)  # 20210319-7N5A6758
    if m:
        return m[2], t, int(m[3])
    m = re.match(r"_?([A-Za-z]+[A-Za-z0-9]*?_?)(\d{3,})", stem)  # IMG_1234, _RPL6520, DSC00264
    if m:
        return m[1].strip("_").upper(), t, int(m[2])
    m = re.match(r"([0-9][A-Za-z0-9]{3})(\d{4})", stem)  # 7N5A0821, 30I0523, 0H7A3528
    if m:
        return m[1].upper(), t, int(m[2])
    return stem, t, None


class DSU:
    def __init__(self, n):
        self.p = list(range(n))

    def find(self, x):
        while self.p[x] != x:
            self.p[x] = self.p[self.p[x]]
            x = self.p[x]
        return x

    def union(self, a, b):
        a, b = self.find(a), self.find(b)
        if a != b:
            self.p[max(a, b)] = min(a, b)


def assign_groups(recs: list[dict]) -> None:
    """Union shots by timestamp runs, filename sequence runs, exact and near duplicates."""
    n = len(recs)
    dsu = DSU(n)
    info = [time_and_seq(r["name"], r.get("exif_dt")) for r in recs]
    # timestamp runs
    timed = sorted((info[i][1], i) for i in range(n) if info[i][1] is not None)
    for (t0, a), (t1, b) in zip(timed, timed[1:]):
        if t1 - t0 <= BURST_SECONDS:
            dsu.union(a, b)
    # sequence runs within a camera family (" (1)" copies share the number too)
    fams: dict[str, list[tuple[int, int]]] = {}
    for i, (fam, _, seq) in enumerate(info):
        if seq is not None:
            fams.setdefault(fam, []).append((seq, i))
    for lst in fams.values():
        lst.sort()
        for (s0, a), (s1, b) in zip(lst, lst[1:]):
            if s1 - s0 <= BURST_SEQ_GAP:
                dsu.union(a, b)
    # exact + near duplicates
    for i in range(n):
        for j in range(i + 1, n):
            if recs[i]["sha1"] == recs[j]["sha1"] or \
               hamming(recs[i]["dhash"], recs[j]["dhash"]) <= NEAR_DUP_BITS:
                dsu.union(i, j)
    for i, r in enumerate(recs):
        root = recs[dsu.find(i)]
        r["group"] = f"emma_pet:{root['album']}:{Path(root['name']).stem}"


# --------------------------------------------------------------------------- video frames

def extract_frames(video: Path, out_dir: Path) -> list[tuple[Path, float]]:
    """~FRAME_FPS frames/s, drop near-identical ones (mpdecimate + dHash vs last kept).

    Frame files are named by their pts in 1/FRAME_FPS units, so t = pts / FRAME_FPS."""
    def listing():
        return [(f, int(f.stem.split("_")[1]) / FRAME_FPS) for f in sorted(out_dir.glob("f_*.jpg"))]
    done = out_dir / ".done"
    if done.exists():
        return listing()
    tmp = out_dir.with_name(out_dir.name + ".tmp")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(video), "-vf",
                    f"fps={FRAME_FPS},mpdecimate=hi=64*24:lo=64*8:frac=0.33",
                    "-fps_mode", "vfr", "-frame_pts", "1", "-q:v", "2", str(tmp / "f_%08d.jpg")], check=True)
    last, kept = None, 0
    for f in sorted(tmp.glob("f_*.jpg")):
        h, _, _ = dhash_and_size(f)
        if last is not None and hamming(h, last) < FRAME_DHASH_MIN:
            f.unlink()
            continue
        last, kept = h, kept + 1
    shutil.rmtree(out_dir, ignore_errors=True)
    tmp.rename(out_dir)
    done.write_text(str(kept))
    return listing()


# --------------------------------------------------------------------------- main

def load_state() -> dict:
    if STATE.exists():
        return json.loads(STATE.read_text())
    return {"files": {}}


def save_state(state: dict) -> None:
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=1, sort_keys=True))
    os.replace(tmp, STATE)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--recheck", action="store_true", help="HEAD finished files and refetch if size/etag changed")
    ap.add_argument("--offline", action="store_true", help="no network: rebuild manifest from _state.json")
    ap.add_argument("--limit", type=int, default=0, help="only the first N items (testing)")
    args = ap.parse_args(argv)

    if not ffmpeg_ok():
        log("ffmpeg/ffprobe not on PATH; needed for decode checks and video frames")
        return 2
    OUT.mkdir(parents=True, exist_ok=True)
    state = load_state()
    files = state["files"]
    lock = threading.Lock()

    if not args.offline:
        entries, pages = crawl(BASE_URL + "index.html")
        log(f"crawled {len(pages)} page(s): {len(entries)} items "
            f"({sum(e['kind'] == 'video' for e in entries)} videos)")
        if args.limit:
            entries = entries[:args.limit]
        # probe once whether the site publishes originals; if the first few miss, stop asking
        orig_live = any(head(c) for e in entries[:3] for c in original_candidates(e["urls"][0], e["filename"]))
        state["originals_available"] = orig_live
        log("originals: " + ("available" if orig_live else "not published (media/original 404); using media/large"))

        def work(e):
            urls = (original_candidates(e["urls"][0], e["filename"]) if orig_live else []) + e["urls"]
            if not orig_live and not args.recheck:  # fast path: already done, no request at all
                sub = VID_DIR if e["kind"] == "video" else IMG_DIR
                dest = sub / local_name(e["urls"][0], e["filename"])
                rel = str(dest.relative_to(ROOT))
                with lock:
                    old = files.get(rel)
                if old and dest.exists() and dest.stat().st_size == old["size"]:
                    return ("skip", rel)
            url = name = None
            meta = None
            for u in urls:
                meta = head(u)
                if meta:
                    url, name = u, local_name(u, e["filename"])
                    break
            if not url:
                return ("missing", e["urls"][0])
            sub = VID_DIR if e["kind"] == "video" else IMG_DIR
            dest = sub / name
            rel = str(dest.relative_to(ROOT))
            with lock:
                old = files.get(rel)
            if old and dest.exists() and dest.stat().st_size == old["size"] and \
               (not args.recheck or (meta["size"] == old["size"] and meta["etag"] == old.get("etag"))):
                return ("skip", rel)
            got = download(url, dest)
            if meta["size"] >= 0 and got["size"] != meta["size"]:
                dest.unlink()
                raise RuntimeError(f"size mismatch {url}")
            if not structural_ok(dest):
                dest.unlink()
                raise RuntimeError(f"truncated {url}")
            try:
                dh, w, h = dhash_and_size(dest)
            except ValueError as ex:
                dest.unlink()
                raise RuntimeError(f"undecodable {url}: {ex}")
            rec = {"url": url, "size": got["size"], "etag": got["etag"] or meta["etag"],
                   "sha1": sha1(dest), "dhash": dh, "width": w, "height": h,
                   "exif_dt": exif_datetime(dest), "album": e["album"], "kind": e["kind"],
                   "orig_filename": e["filename"], "name": name}
            with lock:
                files[rel] = rec
            return ("ok", rel)

        counts, failures = {"ok": 0, "skip": 0, "missing": 0}, []
        with cf.ThreadPoolExecutor(MAX_WORKERS) as ex:
            futs = {ex.submit(work, e): e for e in entries}
            for k, fut in enumerate(cf.as_completed(futs), 1):
                try:
                    st, what = fut.result()
                    counts[st] += 1
                    if st == "missing":
                        failures.append(f"missing {what}")
                except Exception as ex_:
                    failures.append(str(ex_))
                if k % 50 == 0:
                    log(f"  {k}/{len(entries)} {counts} failures={len(failures)}")
                    with lock:
                        save_state(state)
        save_state(state)
        log(f"download: {counts}, failures={len(failures)}")
        for f in failures:
            log("  FAIL", f)
        live = {str(((VID_DIR if e['kind'] == 'video' else IMG_DIR) / local_name(e['urls'][0], e['filename'])).relative_to(ROOT)) for e in entries}
        stale = [k for k in files if k not in live and not args.limit]
        if stale:
            log(f"note: {len(stale)} file(s) on disk are no longer listed on the site (kept): {stale[:5]}")
    else:
        failures = []

    # videos -> frames
    frame_recs = []
    for rel, rec in sorted(files.items()):
        if rec["kind"] != "video" or not (ROOT / rel).exists():
            continue
        vname = Path(rel).stem
        frames = extract_frames(ROOT / rel, FRAME_DIR / vname)
        log(f"video {vname}: {len(frames)} frames")
        for f, t in frames:
            frame_recs.append({"path": str(f.relative_to(ROOT)), "source": "emma_pet", "label": "emma",
                               "kind": "frame", "group": f"emma_pet:video:{vname}",
                               "t": round(t, 3), "parent": rel})

    # photos -> burst groups -> manifest
    photos = [dict(rec, rel=rel) for rel, rec in sorted(files.items())
              if rec["kind"] == "photo" and (ROOT / rel).exists()]
    assign_groups(photos)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    tmp = MANIFEST.with_suffix(".jsonl.tmp")
    with open(tmp, "w") as f:
        for r in photos:
            rec = {"path": r["rel"], "source": "emma_pet", "label": "emma", "kind": "image",
                   "group": r["group"], "width": r["width"], "height": r["height"], "sha1": r["sha1"],
                   "meta": {"url": r["url"], "orig_filename": r["orig_filename"], "dhash": r["dhash"]}}
            for out in [rec]:
                errs = validate(out)
                if errs:
                    raise SystemExit(f"manifest record invalid {out['path']}: {errs}")
                f.write(json.dumps(out, ensure_ascii=False) + "\n")
        for r in frame_recs:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(tmp, MANIFEST)
    ngroups = len({r["group"] for r in photos})
    log(f"manifest: {len(photos)} photos in {ngroups} groups, {len(frame_recs)} video frames -> {MANIFEST}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
