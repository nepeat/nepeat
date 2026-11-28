"""Fetch Emma footage (and other animal events) from the home UniFi Protect NVR, read-only.

Data stays on this machine. Credentials come from the environment only
(PROTECT_IP, PROTECT_USER, PROTECT_PASS, optional PROTECT_INSECURE=1); they are
never printed or written. Only GET requests plus the single session-login POST
are sent; exports run one at a time with a pause in between.

Run from aislop/emmanet with the variables exported, e.g.

    set -a; . ../emma_reaction/.env; set +a
    python3 -m emmanet.fetch_protect all            # list + clips + negatives + frames + manifest
    python3 -m emmanet.fetch_protect list           # cameras, animal events, thumbnails, tracks
    python3 -m emmanet.fetch_protect clips          # event clips (Emma camera, then others)
    python3 -m emmanet.fetch_protect negatives      # background frames from the Emma camera
    python3 -m emmanet.fetch_protect frames         # local: ffmpeg frames from clips (no NVR)
    python3 -m emmanet.fetch_protect manifest       # local: data/manifests/protect.jsonl (no NVR)

Every step is resumable: files already on disk are skipped.

Layout under data/raw/protect/:
    meta/cameras.json, meta/events_<cam>.json       camera list, per-camera animal event lists
    events/<cam>/<event>.json                       event JSON + smartDetectTrack (per-frame boxes)
    thumbs/<cam>/<event>.jpg                        Protect's best-shot crop for the event
    clips/<cam>/<clip>.mp4 (+ .json)                exported video; clip id = first event id
    negatives/<cam>/bg-<ms>.mp4 (+ .json)           short exports at times with no events
    frames/<cam>/<clip>/NNNN.jpg (+ frames.json)    ~2 fps full-resolution stills

Protect track boxes are 0..1000 normalised x,y,w,h; the manifest converts them to
pixel xyxy but keeps them in meta.protect_boxes (not "boxes"), because Protect
may miss animals and "boxes" must be exhaustive.
"""
from __future__ import annotations

import argparse
import bisect
import datetime as dt
import json
import os
import random
import re
import ssl
import subprocess
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from . import local_site as site

PKG = Path(__file__).resolve().parent
DATA = Path(os.environ.get("EMMANET_DATA", PKG.parent / "data")).resolve()
ROOT = DATA / "raw" / "protect"
MANIFEST = DATA / "manifests" / "protect.jsonl"
EMMA_MAC = site.EMMA_MAC            # the camera that watches Emma (data/site.json)
TZ_NAME = site.TIMEZONE
SMART_TYPES = ["smartDetectZone", "smartDetectLine", "smartDetectLoiterZone"]
# Where each camera is, by MAC (data/site.json): indoor cameras may show Emma,
# outdoor ones never do.
CAMERA_LOCATION = site.CAMERA_LOCATION
# Events checked by eye: not a live animal. The manifest drops their frames
# unless --keep-flagged; then they carry review + meta.flag.
FLAGGED_EVENTS = {
    "7e1af715-3af3-41dc-ae2c-df44b774e97e": "screen_replay",
    "60442122-30eb-4012-b4a7-58a0835b93a8": "screen_replay",
}

try:
    from zoneinfo import ZoneInfo
    TZ = ZoneInfo(TZ_NAME)
except Exception:  # noqa: BLE001
    TZ = dt.timezone.utc


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def local(ms: int) -> dt.datetime:
    return dt.datetime.fromtimestamp(ms / 1000, TZ)


def slug(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") or "camera"


class Fatal(SystemExit):
    pass


# ------------------------------------------------------------------ NVR session
class Protect:
    """Read-only session. One login POST; GETs only; stops on login trouble."""

    def __init__(self, pause: float = 0.25):
        for k in ("PROTECT_IP", "PROTECT_USER", "PROTECT_PASS"):
            if not os.environ.get(k):
                raise Fatal(f"{k} not set in the environment")
        self.host = os.environ["PROTECT_IP"]
        self.ctx = ssl._create_unverified_context() if os.getenv("PROTECT_INSECURE") == "1" else None
        self.pause = pause
        self.cookie = None
        self.logins = 0
        self.fails = 0
        self._login()

    def _login(self):
        if self.logins >= 2:
            raise Fatal("refusing a third login in one run (avoid lockouts); investigate")
        self.logins += 1
        body = json.dumps({"username": os.environ["PROTECT_USER"],
                           "password": os.environ["PROTECT_PASS"], "rememberMe": False}).encode()
        req = Request(f"https://{self.host}/api/auth/login", data=body,
                      headers={"Content-Type": "application/json"})
        try:
            with urlopen(req, context=self.ctx, timeout=30) as res:
                self.cookie = "; ".join(c.split(";")[0] for c in res.headers.get_all("Set-Cookie") or [])
        except HTTPError as e:
            raise Fatal(f"login failed with HTTP {e.code}; stopping (no retries, lockouts possible)")
        except URLError as e:
            raise Fatal(f"login failed: {e.reason}; stopping")
        if not self.cookie:
            raise Fatal("login returned no session cookie; stopping")

    def open(self, path: str, params=None, timeout=90):
        url = f"https://{self.host}/proxy/protect/{path}"
        if params:
            url += "?" + urlencode(params, doseq=True)
        delay = 5.0
        for attempt in range(4):
            time.sleep(self.pause)
            try:
                res = urlopen(Request(url, headers={"Cookie": self.cookie}), context=self.ctx, timeout=timeout)
                self.fails = 0
                return res
            except HTTPError as e:
                if e.code == 401 and attempt == 0:
                    log("session expired; logging in again")
                    self._login()
                    continue
                if e.code in (400, 403, 404):
                    raise
                err = f"HTTP {e.code}"
            except (URLError, TimeoutError, ConnectionError, OSError) as e:
                err = str(getattr(e, "reason", e))
            self.fails += 1
            if self.fails >= 8:
                raise Fatal(f"{self.fails} consecutive NVR errors (last: {err}); stopping")
            log(f"  {path}: {err}; backing off {delay:.0f}s")
            time.sleep(delay)
            delay *= 3
        raise RuntimeError(f"giving up on {path}: {err}")

    def json(self, path, params=None):
        with self.open(path, params) as r:
            return json.load(r)

    def download(self, path, params, dest: Path, timeout=180) -> int:
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        n = 0
        with self.open(path, params, timeout=timeout) as r, part.open("wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
                n += len(chunk)
        os.replace(part, dest)
        return n


# ------------------------------------------------------------------ helpers
def wjson(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(obj, indent=1))
    os.replace(tmp, path)


def rjson(path: Path):
    return json.loads(path.read_text())


def ffprobe_duration(p: Path) -> float | None:
    try:
        out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream=duration:format=duration", "-of", "json", str(p)],
                             capture_output=True, text=True, timeout=60).stdout
        j = json.loads(out)
        for s in j.get("streams", []) + [j.get("format", {})]:
            if s.get("duration") not in (None, "N/A"):
                return float(s["duration"])
    except Exception:  # noqa: BLE001
        return None
    return None


def cameras_meta():
    return rjson(ROOT / "meta" / "cameras.json")


def cam_by_id():
    return {c["id"]: c for c in cameras_meta()}


def emma_cam():
    return next(c for c in cameras_meta() if c["mac"] == EMMA_MAC)


def bucket_order(items, key):
    """Round-robin over buckets (e.g. day/hour) so a budget cut keeps diversity."""
    buckets = defaultdict(list)
    for it in items:
        buckets[key(it)].append(it)
    for b in buckets.values():
        random.Random(0).shuffle(b)
    keys = sorted(buckets)
    out = []
    while any(buckets[k] for k in keys):
        for k in keys:
            if buckets[k]:
                out.append(buckets[k].pop())
    return out


# ------------------------------------------------------------------ step 1: list
def list_events(nvr: Protect, cam_id: str, start: int, end: int, smart=("animal",), types=SMART_TYPES):
    """Cursor-paginate events (ASC by start); the recorder lists some events twice."""
    seen, out, cursor, limit = set(), [], start, 500
    while True:
        q = {"cameras": cam_id, "start": cursor, "end": end, "limit": limit, "orderDirection": "ASC"}
        if types:
            q["types"] = list(types)
        if smart:
            q["smartDetectTypes"] = list(smart)
        page = nvr.json("api/events", q)
        new = 0
        for e in page:
            if e["id"] not in seen:
                seen.add(e["id"])
                out.append(e)
                new += 1
        if len(page) < limit:
            break
        last = max(int(e["start"]) for e in page)
        cursor = last if new else last + 1
    out.sort(key=lambda e: int(e["start"]))
    return out


def cmd_list(nvr: Protect, a):
    boot = nvr.json("api/bootstrap")
    nvrinfo = boot.get("nvr", {})
    cams = []
    for c in boot.get("cameras", []):
        st = (c.get("stats") or {}).get("video") or {}
        cams.append({"id": c["id"], "name": c.get("name") or c.get("marketName") or c["id"],
                     "slug": slug(c.get("name") or c.get("marketName") or c["id"]),
                     "mac": c.get("mac"), "model": c.get("marketName") or c.get("type"),
                     "state": c.get("state"), "third_party": c.get("isThirdPartyCamera"),
                     "channels": [{k: ch.get(k) for k in ("id", "name", "width", "height", "fps")}
                                  for ch in c.get("channels") or []],
                     "recording_start": st.get("recordingStart"), "recording_end": st.get("recordingEnd"),
                     "smart_types": (c.get("featureFlags") or {}).get("smartDetectTypes")})
    wjson(ROOT / "meta" / "cameras.json", cams)
    wjson(ROOT / "meta" / "nvr.json", {"version": nvrinfo.get("version"), "timezone": nvrinfo.get("timezone"),
                                       "listed_at": int(time.time() * 1000)})
    log(f"Protect {nvrinfo.get('version')}, {len(cams)} cameras")
    now = int(time.time() * 1000)
    summary = {}
    for c in cams:
        if not c["smart_types"] or "animal" not in c["smart_types"]:
            continue
        evs = list_events(nvr, c["id"], 0, now)
        evs = [e for e in evs if "animal" in (e.get("smartDetectTypes") or [])]
        wjson(ROOT / "meta" / f"events_{c['slug']}.json", evs)
        if evs:
            days = sorted({local(int(e["start"])).date().isoformat() for e in evs})
            summary[c["name"]] = {"events": len(evs), "first": local(int(evs[0]["start"])).isoformat(),
                                  "last": local(int(evs[-1]["start"])).isoformat(), "days": len(days)}
        else:
            summary[c["name"]] = {"events": 0}
        log(f"{c['name']!r}: {summary[c['name']]}")
        if a.no_details:
            continue
        for i, e in enumerate(evs):
            ej = ROOT / "events" / c["slug"] / f"{e['id']}.json"
            if not ej.exists():
                try:
                    track = nvr.json(f"api/events/{e['id']}/smartDetectTrack")
                except HTTPError as err:
                    track = {"error": err.code}
                wjson(ej, {"event": e, "track": track})
            th = ROOT / "thumbs" / c["slug"] / f"{e['id']}.jpg"
            if e.get("thumbnail") and not th.exists():
                try:
                    nvr.download(f"api/events/{e['id']}/thumbnail", None, th)
                except HTTPError as err:
                    log(f"  thumbnail {e['id']}: HTTP {err.code}")
            if (i + 1) % 100 == 0:
                log(f"  {c['name']}: details {i + 1}/{len(evs)}")
    wjson(ROOT / "meta" / "summary.json", summary)


# ------------------------------------------------------------------ step 2/3: clips
def plan_clips(evs, pre=2000, post=2000, cap=30000):
    """Event windows [start-pre, end+post], merged when overlapping, cut into <=cap chunks."""
    wins = []
    for e in evs:
        s = int(e["start"]) - pre
        en = int(e.get("end") or (int(e["start"]) + 10000)) + post
        wins.append([s, en, [e["id"]]])
    wins.sort()
    merged = []
    for w in wins:
        if merged and w[0] <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], w[1])
            merged[-1][2] += w[2]
        else:
            merged.append(w)
    clips = []
    for s, en, ids in merged:
        k = 0
        while s < en:
            ce = min(en, s + cap)
            if ce - s >= 3000 or k == 0:
                clips.append({"id": ids[0] if k == 0 else f"{ids[0]}_{k}", "start": s, "end": ce,
                              "events": ids, "group": ids[0]})
            s, k = ce, k + 1
    return clips


def export_clip(nvr: Protect, cam, clip, dest: Path) -> int | None:
    if dest.exists():
        return 0
    # The export starts on the keyframe at or before 'start'; pad 1 s so it covers it.
    q = {"camera": cam["id"], "channel": 0, "start": clip["start"] - 1000, "end": clip["end"]}
    try:
        n = nvr.download("api/video/export", q, dest, timeout=300)
    except (HTTPError, RuntimeError) as e:
        log(f"  export {clip['id']} failed: {getattr(e, 'code', e)}")
        return None
    dur = ffprobe_duration(dest)
    if not dur or n < 10000:
        log(f"  export {clip['id']}: unusable ({n} bytes, duration {dur}); removed")
        dest.unlink()
        return None
    # Export timing: like scripts/history.py, the clip ends at the requested end,
    # so the first frame's wall time is end - duration.
    wjson(dest.with_suffix(".json"), {**clip, "camera": cam["id"], "requested_start": q["start"],
                                      "duration_s": dur, "wall_start_ms": q["end"] - round(dur * 1000),
                                      "bytes": n})
    return n


def dir_bytes(d: Path) -> int:
    return sum(p.stat().st_size for p in d.rglob("*.mp4")) if d.exists() else 0


def run_exports(nvr, cam, clips, outdir: Path, budget: int, gap: float, label: str):
    used = dir_bytes(outdir)
    done = skipped = failed = 0
    for i, cl in enumerate(clips):
        dest = outdir / f"{cl['id']}.mp4"
        if dest.exists():
            continue
        if used >= budget:
            skipped += 1
            continue
        n = export_clip(nvr, cam, cl, dest)
        if n is None:
            failed += 1
            time.sleep(gap * 5)
            continue
        used += n
        done += 1
        if done % 10 == 0:
            log(f"  {label} {cam['name']}: {done} exported, {used / 1e9:.2f} GB, {i + 1}/{len(clips)}")
        time.sleep(gap)
    log(f"{label} {cam['name']}: +{done} clips, {failed} failed, {skipped} over budget, {used / 1e9:.2f} GB")
    return {"exported": done, "failed": failed, "skipped_budget": skipped, "bytes": used}


def cmd_clips(nvr: Protect, a):
    cams = cameras_meta()
    report = {}
    emma = emma_cam()
    evs = rjson(ROOT / "meta" / f"events_{emma['slug']}.json")
    clips = plan_clips(evs, cap=a.cap * 1000)
    clips = bucket_order(clips, lambda c: (local(c["start"]).date(), local(c["start"]).hour))
    wjson(ROOT / "meta" / f"clipplan_{emma['slug']}.json", clips)
    log(f"Emma camera: {len(evs)} events -> {len(clips)} clips")
    report[emma["name"]] = run_exports(nvr, emma, clips, ROOT / "clips" / emma["slug"],
                                       int(a.budget_gb * 1e9), a.gap, "emma")
    if not a.skip_others:
        allc = []
        for c in cams:
            if c["mac"] == EMMA_MAC:
                continue
            p = ROOT / "meta" / f"events_{c['slug']}.json"
            if not p.exists():
                continue
            ev = rjson(p)
            if c.get("recording_start"):
                ev = [e for e in ev if int(e["start"]) >= c["recording_start"]]
            for cl in plan_clips(ev, cap=a.other_cap * 1000):
                allc.append((c, cl))
        allc = bucket_order(allc, lambda t: (local(t[1]["start"]).date(), local(t[1]["start"]).hour // 3,
                                             t[0]["slug"]))
        budget = int(a.other_budget_gb * 1e9)
        used = sum(dir_bytes(ROOT / "clips_other" / c["slug"]) for c in cams)
        per = Counter()
        skipped = Counter()
        for c, cl in allc:
            dest = ROOT / "clips_other" / c["slug"] / f"{cl['id']}.mp4"
            if dest.exists():
                continue
            if used >= budget:
                skipped[c["name"]] += 1
                continue
            n = export_clip(nvr, c, cl, dest)
            if n:
                used += n
                per[c["name"]] += 1
            time.sleep(a.gap if n else a.gap * 5)
        report["others"] = {"exported": dict(per), "skipped_budget": dict(skipped), "bytes": used}
        log(f"other cameras: {dict(per)}, skipped {dict(skipped)}, {used / 1e9:.2f} GB")
    wjson(ROOT / "meta" / "clips_report.json", report)


# ------------------------------------------------------------------ step 4: negatives
def cmd_negatives(nvr: Protect, a):
    cam = emma_cam()
    now = int(time.time() * 1000)
    t0 = cam["recording_start"] + 60000
    t1 = now - 120000
    allev = list_events(nvr, cam["id"], t0 - 3600000, now, smart=None, types=None)
    wjson(ROOT / "meta" / f"all_events_{cam['slug']}.json", allev)
    busy = []
    for e in allev:
        s, en = int(e["start"]), int(e.get("end") or int(e["start"]) + 10000)
        smart = bool(e.get("smartDetectTypes")) or e.get("type", "").startswith("smart")
        m = 120000 if smart else 30000
        busy.append((s - m, en + m))
    busy.sort()
    starts = [b[0] for b in busy]

    def free(t, d=4000):
        i = bisect.bisect_right(starts, t + d)
        return all(not (bs < t + d and be > t) for bs, be in busy[max(0, i - 50):i])

    rng = random.Random(1)
    hours = defaultdict(list)
    t = t0
    while t < t1:
        hours[local(t).replace(minute=0, second=0, microsecond=0)].append(t)
        t += 10000
    want = a.count
    picks = []
    hkeys = sorted(hours)
    per_hour = max(1, -(-want // max(1, len(hkeys))))
    for h in hkeys:
        cand = [x for x in hours[h] if free(x)]
        rng.shuffle(cand)
        chosen = []
        for x in cand:
            if all(abs(x - y) > 60000 for y in chosen):
                chosen.append(x)
            if len(chosen) >= per_hour:
                break
        picks += chosen
    picks = sorted(picks)[:want] if len(picks) <= want else sorted(rng.sample(picks, want))
    log(f"negatives: {len(allev)} events of any type on {cam['name']}; {len(picks)} quiet times over {len(hkeys)} hours")
    outdir = ROOT / "negatives" / cam["slug"]
    ok = 0
    for t in picks:
        cl = {"id": f"bg-{t}", "start": t, "end": t + 3000, "events": [], "group": f"bg-{t}"}
        n = export_clip(nvr, cam, cl, outdir / f"{cl['id']}.mp4")
        if n:
            ok += 1
            time.sleep(a.gap)
        elif n is None:
            time.sleep(a.gap * 5)
    log(f"negatives: {ok} new exports")


# ------------------------------------------------------------------ step 5: frames (local)
def extract(clip: Path, outdir: Path, fps: float, single: bool):
    """Frames + per-frame pts and mean saturation (IR night vision is grey: SATAVG ~ 0)."""
    meta_p = outdir / "frames.json"
    if meta_p.exists():
        return rjson(meta_p)
    outdir.mkdir(parents=True, exist_ok=True)
    stats = outdir / ".stats.txt"
    vf = (f"fps={fps}," if not single else "select='gte(t\\,1.0)',") + \
        f"signalstats,metadata=mode=print:key=lavfi.signalstats.SATAVG:file={stats}"
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-i", str(clip), "-map", "0:v:0", "-vf", vf,
           "-fps_mode", "passthrough", "-q:v", "2"]
    if single:
        cmd += ["-frames:v", "1"]
    cmd += [str(outdir / "%04d.jpg")]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if single and not any(outdir.glob("*.jpg")):   # export shorter than 1 s: take its first frame
        cmd[cmd.index("-vf") + 1] = f"signalstats,metadata=mode=print:key=lavfi.signalstats.SATAVG:file={stats}"
        r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode:
        raise subprocess.CalledProcessError(r.returncode, cmd, r.stdout, r.stderr)
    frames = []
    pts = None
    for line in stats.read_text().splitlines():
        m = re.search(r"pts_time:([0-9.]+)", line)
        if m:
            pts = float(m.group(1))
        m = re.search(r"SATAVG=([0-9.]+)", line)
        if m:
            frames.append({"t": pts, "sat": float(m.group(1))})
    stats.unlink()
    files = sorted(outdir.glob("[0-9][0-9][0-9][0-9].jpg"))
    for i, f in enumerate(files):
        if i < len(frames):
            frames[i]["file"] = f.name
        else:
            frames.append({"file": f.name, "t": None, "sat": None})
    frames = [f for f in frames if "file" in f]
    w = h = None
    try:
        o = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=width,height", "-of", "csv=p=0", str(clip)],
                           capture_output=True, text=True).stdout.strip().split(",")
        w, h = int(o[0]), int(o[1])
    except Exception:  # noqa: BLE001
        pass
    meta = {"clip": str(clip.relative_to(DATA)), "width": w, "height": h, "frames": frames}
    wjson(meta_p, meta)
    return meta


def cmd_frames(a):
    jobs = []
    for kind, single in (("clips", False), ("clips_other", False), ("negatives", True)):
        for clip in sorted((ROOT / kind).glob("*/*.mp4")):
            jobs.append((clip, ROOT / "frames" / clip.parent.name / clip.stem, single))
    n = 0
    for clip, outdir, single in jobs:
        try:
            extract(clip, outdir, a.fps, single)
            n += 1
        except subprocess.CalledProcessError as e:
            log(f"  ffmpeg failed on {clip.name}: {e}")
    log(f"frames: {n}/{len(jobs)} clips extracted")


# ------------------------------------------------------------------ manifest (local)
def track_index(cam_slug: str, event_ids):
    """Per-event smartDetectTrack samples: (timestamp_ms, tracker id, conf, coord[0..1000])."""
    pts = []
    for eid in event_ids:
        p = ROOT / "events" / cam_slug / f"{eid}.json"
        if not p.exists():
            continue
        tr = rjson(p).get("track") or {}
        for s in tr.get("payload") or []:
            if s.get("objectType") != "animal" or not s.get("coord"):
                continue
            pts.append((int(s["timestamp"]), str(s.get("id")), s.get("confidence"), s["coord"], eid))
    pts.sort()
    return pts


def boxes_at(pts, wall_ms, w, h, tol=300):
    best = {}
    keys = [p[0] for p in pts]
    i = bisect.bisect_left(keys, wall_ms - tol)
    while i < len(pts) and pts[i][0] <= wall_ms + tol:
        ts, tid, conf, (x, y, bw, bh), eid = pts[i]
        d = abs(ts - wall_ms)
        if tid not in best or d < best[tid][0]:
            best[tid] = (d, {"xyxy": [round(x * w / 1000, 1), round(y * h / 1000, 1),
                                      round((x + bw) * w / 1000, 1), round((y + bh) * h / 1000, 1)],
                             "conf": conf, "track": tid, "dt_ms": d, "event": eid})
        i += 1
    return [v[1] for v in best.values()]


def cmd_manifest(a):
    cams = {c["slug"]: c for c in cameras_meta()}
    recs = []
    dropped = 0
    for kind, source, label in (("clips", "protect", "emma"), ("clips_other", "protect_other", "animal"),
                                ("negatives", "protect", "background")):
        for meta_p in sorted((ROOT / kind).glob("*/*.json")):
            cl = rjson(meta_p)
            cam_slug = meta_p.parent.name
            cam = cams.get(cam_slug, {})
            fdir = ROOT / "frames" / cam_slug / meta_p.stem
            if not (fdir / "frames.json").exists():
                continue
            fm = rjson(fdir / "frames.json")
            w, h = fm.get("width"), fm.get("height")
            pts = track_index(cam_slug, cl.get("events") or [])
            flag = next((FLAGGED_EVENTS[e] for e in cl.get("events") or [] if e in FLAGGED_EVENTS), None)
            if flag and not a.keep_flagged:
                dropped += len(fm["frames"])
                continue
            for f in fm["frames"]:
                t = f.get("t")
                wall = cl["wall_start_ms"] + round(t * 1000) if t is not None else None
                day = local(wall or cl["start"])
                ir = None if f.get("sat") is None else f["sat"] < a.ir_sat
                meta = {"camera": cam.get("name"), "camera_mac": cam.get("mac"),
                        "location": CAMERA_LOCATION.get(cam.get("mac")), "ts_ms": wall,
                        "day": day.date().isoformat(), "local_time": day.isoformat(timespec="seconds"),
                        "hour": day.hour, "ir": ir, "sat_avg": f.get("sat"), "events": cl.get("events"),
                        "clip_id": cl["id"]}
                rec = {"path": str((fdir / f["file"]).relative_to(DATA)), "source": source,
                       "label": label, "kind": "frame", "group": f"protect:{cl['group']}",
                       "width": w, "height": h, "t": t, "parent": fm["clip"],
                       "camera": cam.get("name"), "ts_ms": wall, "ir": ir, "day": meta["day"]}
                if kind != "negatives":
                    pb = boxes_at(pts, wall, w, h) if (wall and w and h) else []
                    meta["protect_boxes"] = pb
                    meta["weak_label"] = "emma_camera_animal_event" if source == "protect" else "unknown_animal"
                    if source == "protect_other":
                        rec["review"] = "protect_other: Protect 'animal' event on a non-Emma camera; species unknown (may be a cat or Emma)"
                    elif not pb:
                        rec["review"] = "no Protect track box near this frame; animal may be out of view"
                else:
                    meta["weak_label"] = "no_event_window"
                    rec["review"] = "background by event absence only; a still (sleeping) cat triggers no event"
                if flag:
                    meta["flag"] = flag
                    rec["review"] = f"{flag}: the animal is on a screen, not in the room"
                rec["meta"] = meta
                recs.append(rec)
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    errs = 0
    try:
        sys.path.insert(0, str(PKG.parent))
        from emmanet.labels import validate  # noqa: E402
    except Exception:  # noqa: BLE001
        validate = None
    if validate:
        for r in recs:
            if validate(r):
                errs += 1
    tmp = MANIFEST.with_suffix(".jsonl.tmp")
    with tmp.open("w") as f:
        for r in recs:
            f.write(json.dumps(r) + "\n")
    os.replace(tmp, MANIFEST)
    c = Counter((r["source"], r["label"]) for r in recs)
    log(f"manifest: {len(recs)} records -> {MANIFEST} {dict(c)}; schema errors: {errs}; "
        f"{dropped} flagged frames dropped")


# ------------------------------------------------------------------ main
def main(argv=None):
    ap = argparse.ArgumentParser(prog="python -m emmanet.fetch_protect", description=__doc__.split("\n")[0])
    ap.add_argument("step", choices=["list", "clips", "negatives", "frames", "manifest", "all"])
    ap.add_argument("--no-details", action="store_true", help="list: skip per-event track/thumbnail GETs")
    ap.add_argument("--budget-gb", type=float, default=15.0, help="Emma camera clip budget")
    ap.add_argument("--other-budget-gb", type=float, default=6.0, help="other cameras clip budget")
    ap.add_argument("--cap", type=int, default=30, help="max seconds per Emma clip")
    ap.add_argument("--other-cap", type=int, default=20, help="max seconds per other-camera clip")
    ap.add_argument("--skip-others", action="store_true")
    ap.add_argument("--gap", type=float, default=2.0, help="seconds between exports")
    ap.add_argument("--count", type=int, default=300, help="negatives: number of quiet-time exports")
    ap.add_argument("--fps", type=float, default=2.0)
    ap.add_argument("--ir-sat", type=float, default=3.0, help="SATAVG below this = IR (grey) frame")
    ap.add_argument("--keep-flagged", action="store_true", help="manifest: keep FLAGGED_EVENTS frames")
    a = ap.parse_args(argv)
    if a.step in ("frames", "manifest"):
        (cmd_frames if a.step == "frames" else cmd_manifest)(a)
        return
    nvr = Protect()
    if a.step in ("list", "all"):
        cmd_list(nvr, a)
    if a.step in ("clips", "all"):
        cmd_clips(nvr, a)
    if a.step in ("negatives", "all"):
        cmd_negatives(nvr, a)
    if a.step == "all":
        cmd_frames(a)
        cmd_manifest(a)


if __name__ == "__main__":
    main()
