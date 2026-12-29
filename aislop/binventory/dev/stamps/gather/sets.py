"""Adds the photos of the two published sets that real.csv lists, in the form that the other programs use.

Usage: sets.py    writes photos/expdate, photos/caps, their cut-outs in lines/ and sources/sets/fetched.jsonl
"""
import csv
import hashlib
import math
import sys
import zipfile
from pathlib import Path

import cv2
import numpy as np

sys.path.append(str(Path(__file__).resolve().parent.parent))

from common import ROOT, save
from dates import find
from fetch import cut, look_alike
from real import CAPS, EXPDATE, EXPDATE_SUM, get

ABOUT = {
    "expdate": {"source": "ExpDate", "page": "https://felizang.github.io/expdate/", "address": EXPDATE, "author": "Ahmet Cagatay Seker and Sang Chul Ahn (KIST)"},
    "caps": {"source": "Preussenquelle Bottle-Cap Date Stamps", "page": "https://huggingface.co/datasets/aihpi/bottle-cap-date-stamps", "address": CAPS,
             "author": "David Goll and Leonie Weber (Hasso Plattner Institute), with Rheinsberger Preussenquelle GmbH"},
}


def main():
    archive = get(EXPDATE, ROOT / "sources" / "sets" / "expdate.zip")
    if hashlib.sha256(archive.read_bytes()).hexdigest() != EXPDATE_SUM:
        raise SystemExit(f"{archive} is not the file that real.csv was made for")
    zipped, photos = zipfile.ZipFile(archive), {}
    for row in csv.DictReader((Path(__file__).resolve().parent.parent / "real.csv").open()):
        photos.setdefault((row["set"], row["photo"]), []).append(row)
    done = []
    for (kind, name), lines in photos.items():
        raw = zipped.read("Products-Real/" + name) if kind == "expdate" else get(f"{CAPS}/{name}", ROOT / "sources" / "sets" / "caps" / name).read_bytes()
        file = f"photos/{kind}/{name.replace('/images/', '-').replace('/', '-')}"
        (ROOT / file).parent.mkdir(parents=True, exist_ok=True)
        (ROOT / file).write_bytes(raw)
        # The boxes of ExpDate are on the photo as it is stored, those of the caps on the photo as it is shown.
        im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION if kind == "expdate" else cv2.IMREAD_COLOR)
        rows = []
        for i, row in enumerate(lines):
            left, top, right, bottom = (int(row[side]) for side in ("left", "top", "right", "bottom"))
            x, y, angle = (left + right) / 2, (top + bottom) / 2, 0
            if row["angle"]:
                angle = math.radians(float(row["angle"]))
                turn = cv2.invertAffineTransform(cv2.getRotationMatrix2D((float(row["x"]), float(row["y"])), float(row["angle"]), 1))
                x, y = turn @ [x, y, 1]
            # real.csv has some room around the letters, and cut() adds its own.
            tall = (bottom - top) / 1.3
            place = [round(float(v), 4) for v in (x, y, max(tall, right - left - .8 * tall), tall, angle)]
            shown = f"lines/{kind}/{Path(file).stem}-{i}.png"
            (ROOT / shown).parent.mkdir(parents=True, exist_ok=True)
            cv2.imwrite(str(ROOT / shown), cut(im, place))
            hits = find(row["text"], True)
            is_alone = len(hits) == 1 and hits[0][1] - hits[0][0] == len(row["text"].strip())
            rows.append({"file": shown, "frame": place, "date_frame": place if is_alone else None, "ocr": row["text"], "ocr_date": row["text"][hits[0][0]:hits[0][1]] if hits else "", "days": hits[0][3] if hits else [], "near": True})
        done.append({"id": f"{kind}/{Path(file).stem}", "file": file, **ABOUT[kind], "license": "CC BY 4.0", "license_address": "https://creativecommons.org/licenses/by/4.0/", "name_in_set": name,
                     "product": f"{kind}-{Path(file).stem}", "uploaded": None, "sha256": hashlib.sha256(raw).hexdigest(), "alike": look_alike(cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)), "bytes": len(raw),
                     "w": im.shape[1], "h": im.shape[0], "guess": "cap or lid" if kind == "caps" else "unknown", "view": "near" if kind == "caps" else "middle", "locale": "", "split": next(split for split in ("test", "train", "unused") if any(row["split"] == split for row in lines)), "lines": rows})
    save(ROOT / "sources" / "sets" / "fetched.jsonl", done)
    print(len(done), "photos", round(sum(p["bytes"] for p in done) / 1e9, 2), "GB")


if __name__ == "__main__":
    main()
