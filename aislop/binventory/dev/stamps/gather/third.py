"""Contact sheets for the lines on which the first two readers and the label did not agree, and their neighbors to the full size.

Usage: third.py BATCH READER...    each reader gets those that its family can settle, larger than the first time
"""
import random
import sys

import cv2

from common import ROOT, rows, save
from sheets import grid

if __name__ == "__main__":
    batch, readers = sys.argv[1], sys.argv[2:]
    home = ROOT / "readings" / batch
    for reader in readers:
        family = reader.split("-")[0]
        seen = {row["what"] for path in (ROOT / "readings").glob(f"t*/{family}-*.key.jsonl") if path.parent.name != batch for row in rows(path)}
        items = [row["file"] for row in rows(ROOT / "readings" / "third.jsonl") if family in row["ask"] and row["file"] not in seen]
        random.Random(f"{batch}{reader}").shuffle(items)
        (home / reader).mkdir(parents=True, exist_ok=True)
        key, size = [], 12
        for n in range(0, len(items), size):
            part = items[n:n + size]
            cells = []
            for file in part:
                im = cv2.imread(str(ROOT / file))
                # More contrast for the pale ones, and the colors stay.
                low, high = (float(v) for v in cv2.minMaxLoc(cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY), (0, 0), 1))[:2])
                cells.append(cv2.convertScaleAbs(im, alpha=230 / max(40, high - low), beta=12 - low * 230 / max(40, high - low)) if high - low < 150 else im)
            cv2.imwrite(str(home / reader / f"{n // size:03}.jpg"), grid(cells, 1, 150, 768 if reader.startswith("luna") else 1100), [cv2.IMWRITE_JPEG_QUALITY, 93])
            key += [{"kind": "lines", "sheet": n // size, "cell": i + 1, "what": file} for i, file in enumerate(part)]
        save(home / f"{reader}.key.jsonl", key)
        print(reader, len(items), "in", -(-len(items) // size), "sheets")
