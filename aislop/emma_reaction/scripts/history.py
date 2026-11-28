"""List candidate Protect events or prepare one for visual review and replay."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import shutil
import ssl
import subprocess
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

MAC = os.environ.get("EMMA_CAMERA_MAC", "").replace(":", "").replace("-", "").upper()
PRE_ROLL_MS = 1000
POST_ROLL_MS = 6000


def tls():
    return ssl._create_unverified_context() if os.getenv("PROTECT_INSECURE") == "1" else None


def login():
    """Session cookie for a local console user that may view recordings; kept in memory."""
    body = json.dumps({"username": os.environ["PROTECT_USER"],
                       "password": os.environ["PROTECT_PASS"], "rememberMe": False}).encode()
    req = Request(f"https://{os.environ['PROTECT_IP']}/api/auth/login", data=body,
                  headers={"Content-Type": "application/json"})
    with urlopen(req, context=tls(), timeout=30) as res:
        return "; ".join(c.split(";")[0] for c in res.headers.get_all("Set-Cookie"))


def fetch(path, params, *, session=False):
    url = f"https://{os.environ['PROTECT_IP']}/proxy/protect/{path}?{urlencode(params)}"
    headers = ({"Cookie": os.environ["PROTECT_COOKIE"]} if session
               else {"X-API-Key": os.environ["PROTECT_APIKEY"]})
    return urlopen(Request(url, headers=headers), context=tls(), timeout=90)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--event", help="prepare this candidate from the list")
    parser.add_argument("--out", type=Path, help="new private directory for video and alarm")
    args = parser.parse_args()
    if not os.getenv("PROTECT_COOKIE"):
        if not (os.getenv("PROTECT_USER") and os.getenv("PROTECT_PASS")):
            parser.error("history requires PROTECT_USER and PROTECT_PASS, or PROTECT_COOKIE")
        os.environ["PROTECT_COOKIE"] = login()
    with fetch("integration/v1/cameras", {}) as res:
        cam = next(c for c in json.load(res) if c["mac"].replace(":", "").upper() == MAC)
    if args.event:
        if not re.fullmatch(r"[A-Za-z0-9-]+", args.event) or not args.out:
            parser.error("use --event ID --out NEW_DIRECTORY")
        with fetch(f"api/events/{args.event}", {}, session=True) as res:
            events = [json.load(res)]
    else:
        now = int(time.time()*1000)
        query = {"cameras": cam["id"], "types": "smartDetectZone", "start": now-7*86400000,
                 "end": now, "smartDetectTypes": "animal", "limit": 100, "orderDirection": "DESC"}
        with fetch("api/events", query, session=True) as res:
            events = json.load(res)
    seen = set()
    for event in events:
        if event["id"] in seen:
            continue  # the recorder lists some events twice
        seen.add(event["id"])
        if event.get("camera") != cam["id"] or "animal" not in (event.get("smartDetectTypes") or []):
            continue
        start = int(event["start"])
        print(event["id"], dt.datetime.fromtimestamp(start/1000, dt.timezone.utc).isoformat())
        if not args.event:
            continue
        out = args.out
        out.mkdir(mode=0o700)
        # The export begins on the keyframe at or before the requested start
        # (one-second GOP here), so ask for more and date it from its end.
        clip_start = start - PRE_ROLL_MS - 2000
        clip_end = start + POST_ROLL_MS + 2000
        query = {"camera": cam["id"], "channel": 0, "start": clip_start, "end": clip_end}
        with fetch("api/video/export", query, session=True) as res, (out/"review.mp4").open("wb") as f:
            shutil.copyfileobj(res, f)
        subprocess.run(["ffmpeg","-nostdin","-v","error","-i","review.mp4","-map","0:v:0",
                        "-c","copy","-f","mpegts","0.ts"], cwd=out, check=True)
        duration = float(subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0",
            "-show_entries","stream=duration","-of","csv=p=0","review.mp4"],cwd=out,text=True).splitlines()[0])
        first = clip_end - round(duration*1000)
        if not clip_start - 3000 <= first <= start - PRE_ROLL_MS:
            raise SystemExit("incomplete export; skip refire")
        at = dt.datetime.fromtimestamp(first/1000, dt.timezone.utc)
        (out/"live.m3u8").write_text(f"#EXTM3U\n#EXTINF:{duration:.6f},\n#EXT-X-PROGRAM-DATE-TIME:{at.isoformat(timespec='milliseconds')}\n0.ts\n")
        alarm = {"name":"Emma animal detection","sources":[{"device":MAC,"type":"include"}],
                 "conditions":[{"condition":{"type":"is","source":"animal"}}],
                 "triggers":[{"key":"animal","device":MAC,"eventId":event["id"]}]}
        (out/"alarm.json").write_text(json.dumps({"alarm":alarm,"timestamp":start}))
        print("Review review.mp4 for a visible cat before refiring alarm.json.")
        return
    if args.event:
        raise SystemExit("event was not an animal detection on the target camera")


if __name__ == "__main__":
    main()
