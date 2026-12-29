"""Writes the confirmed lines as the training of the reader wants them: upright cut-outs with their text.

Usage: lines.py    reads manifest.jsonl, writes real/ with lines.jsonl
"""
import hashlib
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2

sys.path.append(str(Path(__file__).resolve().parent.parent))

from common import ROOT, rows, save
from draw import CHARS
from fetch import cut

LONGEST = 15


def plain(text):
    for letters, base in (("ÀÂÃ", "A"), ("ËĒ", "E"), ("ÎÏ", "I"), ("ÔÓÖÕØ", "O"), ("Ñ", "N"), ("Š", "S"), ("Ž", "Z"), ("Č", "C"), ("Ř", "R")):
        for letter in letters:
            text = text.replace(letter, base)
    return " ".join(text.split())


def work(photo):
    im, out = None, []
    for i, line in enumerate(photo["lines"]):
        if line["status"] != "accepted":
            continue
        # The whole line if both read all of it alike, and otherwise only the date.
        for text, place, part in ((line["text"] if line["is_whole"] else None, line["frame"], "line"), (line["date_text"], line.get("date_frame"), "date")):
            if not text or not place or not set(plain(text)) <= set(CHARS) or place[2] > LONGEST * place[3]:
                continue
            if im is None:
                im = cv2.imread(str(ROOT / photo["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
                if im.shape[1::-1] != (photo["w"], photo["h"]):
                    im = cv2.imread(str(ROOT / photo["file"]))
            file = f"lines/{photo['id'].replace('/', '-')}-{i}-{part}.png"
            cv2.imwrite(str(ROOT / "real" / file), cut(im, place, .3, .14))
            out.append({"file": file, "photo": photo["id"], "text": plain(text), "split": photo["split"], "kind": photo.get("kind") or photo["guess"], "print": line.get("print"), "source": photo["source"], "part": part, "means": line["means"]})
            break
    return out


if __name__ == "__main__":
    # Nothing of an older list stays behind.
    shutil.rmtree(ROOT / "real", ignore_errors=True)
    (ROOT / "real" / "lines").mkdir(parents=True)
    # The lines of the published sets come from real.py, cut and tested as before.
    photos = [p for p in rows(ROOT / "manifest.jsonl") if not p["copy_of"] and p["source"] == "Open Food Facts" and any(line["status"] == "accepted" for line in p["lines"])]
    with ProcessPoolExecutor(8) as pool:
        lines = [row for part in pool.map(work, photos, chunksize=16) for row in part]
    save(ROOT / "real" / "lines.jsonl", lines)
    # Which list it was made from.
    (ROOT / "real" / "manifest.sha256").write_text(hashlib.sha256((ROOT / "manifest.jsonl").read_bytes()).hexdigest() + "\n")
    print(len(lines), "lines,", sum(row["split"] == "train" for row in lines), "to train on,", sum(row["part"] == "line" for row in lines), "whole")
