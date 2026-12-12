"""Resolve one channel's playlist for both FFmpeg playout and the program guide."""
import argparse
import datetime
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time


def next_month(t):
    local = datetime.datetime.fromtimestamp(t)
    year = local.year + (local.month == 12)
    return datetime.datetime(year, local.month % 12 + 1, 1).timestamp()


def files_for(ch, media, when):
    month = time.strftime("%m", time.localtime(when))
    key = f"PLAYLIST_{ch}"
    value = os.environ.get(f"{key}_{month}") or os.environ.get(key, "")
    paths = [Path(media) / entry for entry in value.split()]
    for path in paths:
        if not path.is_file() or not path.stat().st_size:
            print(f"playlist {ch}: missing {path}, using the lineup source", file=sys.stderr)
            return []
    return paths


def probe(ffprobe, path, *options):
    return subprocess.check_output([ffprobe, "-v", "error", *options, str(path)], text=True).strip()


def resolve(paths, ffprobe):
    entries = []
    for path in paths:
        raw = probe(ffprobe, path, "-show_entries", "format=duration", "-of", "default=nw=1:nk=1")
        seconds = float(raw)
        # ffconcat durations are represented at microsecond resolution.
        if not math.isfinite(seconds) or seconds < 0.000001:
            raise ValueError(f"invalid playlist duration for {path}: {raw}")
        entries.append((str(path), seconds))
    return entries


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("channel")
    ap.add_argument("media")
    ap.add_argument("ffprobe")
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument("--prefix", type=Path)
    group.add_argument("--codec", action="store_true")
    args = ap.parse_args()
    os.environ["TZ"] = os.environ.get("EPG_TZ", "America/Los_Angeles")
    time.tzset()
    now = time.time()
    paths = files_for(args.channel, args.media, now)
    if not paths:
        return 1
    if args.codec:
        raw = probe(args.ffprobe, paths[0], "-select_streams", "v:0", "-show_entries",
                    "stream=codec_name", "-of", "csv=p=0")
        print(raw.splitlines()[0].rstrip(","))
        return 0
    entries = resolve(paths, args.ffprobe)
    boundary = int(next_month(now))
    args.prefix.with_suffix(".json").write_text(json.dumps({"until": boundary, "entries": entries}))
    with args.prefix.with_suffix(".ffconcat").open("w") as f:
        f.write("ffconcat version 1.0\n")
        for path, duration in entries:
            escaped = path.replace("'", "'\\''")
            f.write(f"file '{escaped}'\nduration {duration:.15g}\n")
    print(boundary)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, IndexError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(2)
