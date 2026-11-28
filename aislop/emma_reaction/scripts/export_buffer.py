"""Turn one continuous Protect export into an EMMA_BUFFER archive for replay.

The export is stream-copied into closed segments and live.m3u8 gets wall-clock
times counted from --start, the instant of the export's first frame.
"""
import argparse
import datetime as dt
from pathlib import Path
import subprocess


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--start", required=True, type=dt.datetime.fromisoformat,
                        help="first frame time with UTC offset, e.g. 2026-11-26T19:10:00-08:00")
    parser.add_argument("--out", required=True, type=Path, help="new private directory")
    args = parser.parse_args()
    if args.start.tzinfo is None:
        parser.error("--start needs a UTC offset")
    args.out.mkdir(mode=0o700)
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(args.export.resolve()),
                    "-map", "0:v:0", "-c", "copy", "-f", "hls", "-hls_time", "2",
                    "-hls_list_size", "0", "-hls_segment_filename", "%09d.ts", "raw.m3u8"],
                   cwd=args.out, check=True)
    at = args.start.astimezone(dt.timezone.utc)
    lines = ["#EXTM3U"]
    length = None
    for line in (args.out/"raw.m3u8").read_text().splitlines():
        if line.startswith("#EXTINF:"):
            length = float(line[8:].rstrip(","))
        elif line and not line.startswith("#"):
            lines += [f"#EXTINF:{length:.6f},",
                      f"#EXT-X-PROGRAM-DATE-TIME:{at.strftime('%Y-%m-%dT%H:%M:%S.%f')[:-3]}+0000", line]
            at += dt.timedelta(seconds=length)
    (args.out/"live.m3u8").write_text("\n".join(lines) + "\n")
    (args.out/"raw.m3u8").unlink()
    print(f"{(len(lines)-1)//3} segments through {at.isoformat()}")


if __name__ == "__main__":
    main()
