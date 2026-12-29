"""Contact sheets that show a line with what stands around it, so that a reader can say what kind of date it is.

Usage: context.py BATCH READER hard|accepted|tests|FILE    "hard" are the lines that were given up, "accepted" those that count, FILE lists lines
Lines of test photos are only shown with "tests" or a FILE, to check their labels. They are never trained on.
"""
import math
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np

from common import ROOT, rows, save

WIDE = 700


def around(im, place, is_hard):
    """The line upright in the middle of its surroundings, between two red marks, and above it the line alone if it is a hard one."""
    x, y, w, h, angle = place
    scale = min(WIDE / (w + 7 * h), 3.5, 70 / h if not is_hard else 90 / h)
    wide, tall = int(min(WIDE, (w + 14 * h) * scale)), int(min(7.5 * h * scale, 230 if is_hard else 180))
    turn = np.float32([[math.cos(angle), math.sin(angle)], [-math.sin(angle), math.cos(angle)]]) * scale
    matrix = np.column_stack([turn, np.float32([wide / 2, tall / 2]) - turn @ np.float32([x, y])])
    source = cv2.GaussianBlur(im, (0, 0), .4 / scale) if scale < .6 else im
    view = cv2.warpAffine(source, matrix, (wide, tall), flags=cv2.INTER_CUBIC if scale > 1 else cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255))
    for side in (-1, 1):
        at = int(wide / 2 + side * (w / 2 + .5 * h) * scale)
        cv2.line(view, (at, int(tall / 2 - .75 * h * scale)), (at, int(tall / 2 + .75 * h * scale)), (0, 0, 255), 2)
    if not is_hard:
        return view
    scale = min(WIDE / (w + .8 * h), 110 / (1.6 * h), 6)
    turn = turn / np.linalg.norm(turn[0]) * scale
    size = int((w + .8 * h) * scale), int(1.6 * h * scale)
    line = cv2.warpAffine(im, np.column_stack([turn, np.float32(size) / 2 - turn @ np.float32([x, y])]), size, flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    low, high = np.percentile(line, (1, 99))
    if high - low < 140:
        line = np.clip((line.astype(np.float32) - low) * 225 / max(30, high - low) + 15, 0, 255).astype(np.uint8)
    out = np.full((line.shape[0] + 8 + view.shape[0], WIDE, 3), 255, np.uint8)
    out[:line.shape[0], :line.shape[1]] = line
    out[line.shape[0] + 8:, :view.shape[1]] = view
    return out


def work(job):
    photo, lines, is_hard = job
    im = cv2.imread(str(ROOT / photo["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if im.shape[1::-1] != (photo["w"], photo["h"]):
        im = cv2.imread(str(ROOT / photo["file"]))
    return [(line["file"], cv2.imencode(".png", around(im, line["frame"], is_hard))[1]) for line in lines]


def sheet(job):
    path, cells = job
    cells = [cv2.imdecode(cell, cv2.IMREAD_COLOR) for cell in cells]
    out = np.full((sum(c.shape[0] + 14 for c in cells), 768, 3), 255, np.uint8)
    y = 0
    for i, cell in enumerate(cells):
        out[y + 6:y + 6 + cell.shape[0], 64:64 + cell.shape[1]] = cell
        cv2.putText(out, str(i + 1), (6, y + cell.shape[0] // 2 + 16), cv2.FONT_HERSHEY_SIMPLEX, 1, (0, 0, 200), 2, cv2.LINE_AA)
        y += cell.shape[0] + 14
        cv2.line(out, (0, y - 2), (768, y - 2), (180, 180, 180), 2)
    cv2.imwrite(str(path), out, [cv2.IMWRITE_JPEG_QUALITY, 92])


if __name__ == "__main__":
    batch, reader, what = sys.argv[1:]
    is_hard = what not in ("accepted", "tests")
    chosen = {row["file"] for row in rows(what)} if Path(what).is_file() else None
    jobs = []
    for photo in rows(ROOT / "manifest.jsonl"):
        lines = [line for line in photo["lines"] if (line["file"] in chosen if chosen is not None else line["status"] in (("out", "third", "open") if is_hard else ("accepted",)))]
        if lines and not photo["copy_of"] and (chosen is not None or (photo["split"] == "test") == (what == "tests")):
            jobs.append((photo, lines, is_hard))
    home = ROOT / "readings" / batch
    (home / reader).mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(16) as pool:
        cells = [cell for part in pool.map(work, jobs, chunksize=8) for cell in part]
        random.Random(batch).shuffle(cells)
        size = 6 if is_hard else 10
        parts = [cells[n:n + size] for n in range(0, len(cells), size)]
        list(pool.map(sheet, [(home / reader / f"{n:04}.jpg", [c for _, c in part]) for n, part in enumerate(parts)], chunksize=4))
    save(home / f"{reader}.key.jsonl", [{"kind": "lines", "sheet": n, "cell": i + 1, "what": file} for n, part in enumerate(parts) for i, (file, _) in enumerate(part)])
    print(len(cells), "lines in", len(parts), "sheets")
