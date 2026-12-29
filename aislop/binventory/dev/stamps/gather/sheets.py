"""Contact sheets for the readers. They show numbers only: no name, no label and no other reading.

Usage: sheets.py lines BATCH READER...      cut-out lines that nobody has read yet, each reader in another order
       sheets.py photos BATCH READER        whole photos with the date framed, to name the package and to find people and receipts
Writes readings/BATCH/READER/NNN.jpg for the reader, and readings/BATCH/READER.key.jsonl, which the reader is not told about.
"""
import random
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

from common import ROOT, rows, save

FONT = cv2.FONT_HERSHEY_SIMPLEX


def grid(cells, columns, tall, wide):
    """Pictures in numbered cells, never made larger than three times."""
    cell = wide // columns
    sheet = np.full((-(-len(cells) // columns) * tall, wide, 3), 255, np.uint8)
    for i, im in enumerate(cells):
        y, x = i // columns * tall, i % columns * cell
        scale = min((cell - 74) / im.shape[1], (tall - 12) / im.shape[0], 3)
        im = cv2.resize(im, (max(1, int(im.shape[1] * scale)), max(1, int(im.shape[0] * scale))), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
        sheet[y + 6:y + 6 + im.shape[0], x + 68:x + 68 + im.shape[1]] = im
        cv2.putText(sheet, str(i + 1), (x + 6, y + tall // 2 + 10), FONT, 1, (0, 0, 200), 2, cv2.LINE_AA)
        cv2.rectangle(sheet, (x, y), (x + cell - 1, y + tall - 1), (190, 190, 190), 1)
    return sheet


def framed(photo):
    im = cv2.imread(str(ROOT / photo["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if im.shape[1::-1] != (photo["w"], photo["h"]):
        im = cv2.imread(str(ROOT / photo["file"]))
    for line in photo["lines"]:
        x, y, w, h, angle = line["frame"]
        corners = cv2.boxPoints(((x, y), (w + 2 * h, 2.4 * h), np.degrees(angle)))
        cv2.polylines(im, [np.int32(corners)], True, (0, 0, 255), max(2, max(im.shape) // 250))
    return im


def draw(job):
    path, what, part, *shape = job
    cells = [framed(p) for p in part] if what == "photos" else [cv2.imread(str(ROOT / line["file"])) for line in part]
    cv2.imwrite(str(path), grid(cells, *shape), [cv2.IMWRITE_JPEG_QUALITY, 92])


def main(what, batch, readers):
    photos, home = [p for p in rows(ROOT / "sources" / "all.jsonl") if not p["copy_of"]], ROOT / "readings" / batch
    shown = {row["what"] for path in (ROOT / "readings").glob("*/*.key.jsonl") for row in rows(path) if row["kind"] == what}
    if what == "photos":
        photos = [p for p in rows(ROOT / "manifest.jsonl") if not p["copy_of"] and (p.get("status") == "counterexample" or any(line["status"] == "accepted" for line in p["lines"]))]
        for photo in photos:
            photo["lines"] = [line for line in photo["lines"] if line["status"] == "accepted"]
    items = [p for p in photos if p["id"] not in shown] if what == "photos" else [line for p in photos for line in p["lines"] if line["file"] not in shown]
    for number, reader in enumerate(readers):
        # Some models look at no more than 768 pixels across, so their sheets are narrow and long.
        size, columns, tall, wide = (20, 5, 380, 1500) if what == "photos" else (18, 1, 106, 768) if reader.startswith("luna") else (28, 2, 104, 1500)
        random.Random(f"{batch}{number}").shuffle(items)
        (home / reader).mkdir(parents=True, exist_ok=True)
        key, jobs = [], []
        for n in range(0, len(items), size):
            part = items[n:n + size]
            jobs.append((home / reader / f"{n // size:03}.jpg", what, part, columns, tall, wide))
            key += [{"kind": what, "sheet": n // size, "cell": i + 1, "what": item["id"] if what == "photos" else item["file"]} for i, item in enumerate(part)]
        with ProcessPoolExecutor(10) as pool:
            list(pool.map(draw, jobs))
        save(home / f"{reader}.key.jsonl", key)
        print(reader, len(items), "in", -(-len(items) // size), "sheets")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3:])
