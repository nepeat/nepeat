"""Serve channel 904's seasonal HLS schedule to totalblonder on loopback."""

import argparse
import math
import os
import shutil
import socket
import subprocess
import tempfile
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal
from functools import cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from zoneinfo import ZoneInfo


SECOND = 1_000_000
HOUR = 3600 * SECOND
PACIFIC = ZoneInfo("America/Los_Angeles")
EPOCH_MONTH = 2020 * 12


@dataclass(frozen=True)
class Clip:
    title: str
    description: str
    segments: tuple[tuple[str, int], ...]
    duration: int


def segment_clip(media, work, name):
    folder = work / name
    folder.mkdir()
    source = media / "h264" / f"{name}.ts"
    subprocess.run(
        [
            "ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(source),
            "-map", "0:v:0", "-map", "0:a:0", "-c", "copy",
            "-f", "hls", "-hls_time", "6", "-hls_playlist_type", "vod",
            "-hls_flags", "independent_segments",
            "-hls_segment_filename", "%03d.ts", "segments.m3u8",
        ],
        cwd=folder,
        check=True,
    )
    durations = [
        int(Decimal(line[8:].split(",", 1)[0]) * SECOND)
        for line in (folder / "segments.m3u8").read_text().splitlines()
        if line.startswith("#EXTINF:")
    ]
    files = list(sorted(folder.glob("*.ts")))
    if not durations or len(files) != len(durations) or min(durations) <= 0:
        raise ValueError(f"invalid segment list for {source}")
    title, _, description = (media / f"{name}.ts.epg").read_text().strip().partition("|")
    segments = tuple((f"/{name}/{path.name}", d) for path, d in zip(files, durations))
    return Clip(title, description, segments, sum(durations))


def month_at(when):
    local = datetime.fromtimestamp(when / SECOND, PACIFIC)
    return local.year * 12 + local.month - 1


def calendar_start(month):
    year, month_index = divmod(month, 12)
    return int(datetime(year, month_index + 1, 1, tzinfo=PACIFIC).timestamp()) * SECOND


def timestamp(when):
    seconds, micros = divmod(when, SECOND)
    instant = datetime.fromtimestamp(seconds, timezone.utc).replace(microsecond=micros)
    return instant.isoformat(timespec="microseconds").replace("+00:00", "Z")


def quoted(text):
    return '"' + " ".join(text.split()).replace('"', "'") + '"'


class Schedule:
    def __init__(self, clips):
        self.clips = clips
        self.target = max(math.ceil(d / SECOND) for clip in clips.values() for _, d in clip.segments)

    def lineup(self, month):
        names = ("xmas",) if month % 12 == 11 else ("en", "se")
        return tuple(self.clips[name] for name in names)

    @cache
    def start(self, month):
        """End the previous month at its first whole-play boundary at or after midnight."""
        if month <= EPOCH_MONTH:
            return calendar_start(month)
        boundary = calendar_start(month)
        clips = self.lineup(month - 1)
        cycle = sum(clip.duration for clip in clips)
        previous = self.start(month - 1)
        when = previous + (boundary - previous) // cycle * cycle
        for clip in clips:
            if when >= boundary:
                break
            when += clip.duration
        return when

    def plays(self, begin, end):
        month = month_at(begin)
        if self.start(month) > begin:
            month -= 1
        while (start := self.start(month)) < end:
            clips = self.lineup(month)
            boundary = min(end, self.start(month + 1))
            cycle = sum(clip.duration for clip in clips)
            when = start + max(0, (begin - start) // cycle) * cycle
            while when < boundary:
                for clip in clips:
                    if when >= boundary:
                        break
                    if when + clip.duration > begin:
                        yield when, clip
                    when += clip.duration
            month += 1

    def playlist(self, now):
        lines = [
            "#EXTM3U", "#EXT-X-VERSION:6", f"#EXT-X-TARGETDURATION:{self.target}",
            "#EXT-X-PLAYLIST-TYPE:VOD", "#EXT-X-INDEPENDENT-SEGMENTS",
        ]
        for when, clip in self.plays(now - 3 * HOUR, now + 27 * HOUR):
            if len(lines) > 5:
                lines.append("#EXT-X-DISCONTINUITY")
            lines.append(f"#EXT-X-PROGRAM-DATE-TIME:{timestamp(when)}")
            # Completed plays should not fill the 36-event EIT window at the
            # expense of what is on now. Allow for a little output latency.
            if when + clip.duration > now - 10 * SECOND:
                # EIT uses whole seconds. Round both ends down so plays do not overlap.
                start = when // SECOND
                length = (when + clip.duration) // SECOND - start
                lines.append(
                    f'#EXT-X-DATERANGE:ID="904-{start}",CLASS="totalblonder.program",'
                    f'START-DATE="{timestamp(start * SECOND)}",DURATION={length},'
                    f"X-TITLE={quoted(clip.title)},X-DESCRIPTION={quoted(clip.description)}"
                )
            for url, duration in clip.segments:
                seconds, fraction = divmod(duration, SECOND)
                lines.extend((f"#EXTINF:{seconds}.{fraction:06},", url))
        return ("\n".join([*lines, "#EXT-X-ENDLIST", ""])).encode()


def serve(media, work):
    clips = {name: segment_clip(media, work, name) for name in ("en", "se", "xmas")}
    schedule = Schedule(clips)
    segments = {
        url: work / url.removeprefix("/")
        for clip in clips.values()
        for url, _ in clip.segments
    }

    class Handler(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.respond(False)

        def do_GET(self):
            self.respond(True)

        def respond(self, body):
            if self.path == "/904.m3u8":
                playlist = schedule.playlist(time.time_ns() // 1000)
                self.headers_for("application/vnd.apple.mpegurl", len(playlist))
                if body:
                    self.wfile.write(playlist)
                return
            segment = segments.get(self.path)
            if segment is None:
                self.send_error(404)
                return
            with segment.open("rb") as source:
                self.headers_for("video/mp2t", os.fstat(source.fileno()).st_size)
                if body:
                    shutil.copyfileobj(source, self.wfile)

        def headers_for(self, kind, length):
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 8091), Handler) as server:
        if address := os.getenv("NOTIFY_SOCKET"):
            if address.startswith("@"):
                address = "\0" + address[1:]
            with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as notify:
                notify.sendto(b"READY=1", address)
        print(f"channel 904 schedule ready with {len(segments)} segments", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("media", type=Path)
    parser.add_argument("work", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.work) as work_dir:
        serve(args.media.resolve(), Path(work_dir).resolve())
