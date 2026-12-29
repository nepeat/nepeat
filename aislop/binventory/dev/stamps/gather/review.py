"""Larger pictures of the photos that need a second look: those whose date may not be the package's, and those with a face.

Usage: review.py BATCH READER    each cell has the whole photo and, beside it, the part around the date or the face
"""
import re
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np

from common import ROOT, rows, save
from merge import readings
from sheets import framed, grid


def cell(job):
    photo, face = job
    im = framed(photo)
    h, w = im.shape[:2]
    if face:
        x, y, wide, tall = (v * side for v, side in zip(face[:4], (w, h, w, h)))
        reach = max(wide, tall) * 1.6
        cv2.rectangle(im, (int(x), int(y)), (int(x + wide), int(y + tall)), (255, 0, 255), max(2, max(w, h) // 300))
        x, y = x + wide / 2, y + tall / 2
    else:
        x, y, wide, tall, _ = photo["lines"][0]["frame"]
        reach = max(wide * .75, tall * 5)
    left, top = int(max(0, x - reach)), int(max(0, y - reach))
    part = im[top:int(min(h, y + reach)), left:int(min(w, x + reach))]
    out = np.full((470, 640, 3), 255, np.uint8)
    for piece, at, room in ((im, 0, 300), (part, 306, 334)):
        scale = min(room / piece.shape[1], 470 / piece.shape[0])
        piece = cv2.resize(piece, (max(1, int(piece.shape[1] * scale)), max(1, int(piece.shape[0] * scale))), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
        out[:piece.shape[0], at:at + piece.shape[1]] = piece
    return out


if __name__ == "__main__":
    batch, reader = sys.argv[1:]
    said, _ = readings()
    faces = {row["id"]: max(row["faces"], key=lambda f: f[-1]) for row in rows(ROOT / "readings" / "faces.jsonl")}
    jobs = []
    for photo in rows(ROOT / "manifest.jsonl"):
        if photo["copy_of"]:
            continue
        first = said.get(photo["id"], [])
        lines = [line for line in photo["lines"] if line["status"] in ("accepted", "other date")]
        doubt = any(len(look) > 3 and look[3].strip().lower() == "n" for look in first)
        # The clock of a camera: all digits, with a time, and no word such as EXP near it.
        clock = any(re.search(r"\d\d?:\d\d", line.get("ocr") or "") and line.get("print") == "printed" and not line.get("near") for line in lines)
        words = any(re.search(r"jusqu'?au \d|du \d.* au |vom |gültig|valid|concours|offre", line.get("ocr") or "", re.I) and not re.search("consommer|consomm", line.get("ocr") or "", re.I) for line in lines)
        if photo["id"] in faces:
            jobs.append(({**photo, "lines": lines}, faces[photo["id"]]))
        elif lines and (doubt or clock or words):
            jobs.append(({**photo, "lines": lines}, None))
    home = ROOT / "readings" / batch
    (home / reader).mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(10) as pool:
        cells = list(pool.map(cell, jobs, chunksize=4))
    key = []
    for n in range(0, len(cells), 4):
        cv2.imwrite(str(home / reader / f"{n // 4:03}.jpg"), grid(cells[n:n + 4], 1, 490, 768), [cv2.IMWRITE_JPEG_QUALITY, 90])
        key += [{"kind": "photos", "sheet": n // 4, "cell": i + 1, "what": photo["id"]} for i, (photo, _) in enumerate(jobs[n:n + 4])]
    save(home / f"{reader}.key.jsonl", key)
    print(len(jobs), "photos,", sum(bool(face) for _, face in jobs), "with a face, in", -(-len(jobs) // 4), "sheets")
