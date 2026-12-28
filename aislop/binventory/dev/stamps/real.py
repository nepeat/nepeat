"""Real lines of print for the training, varied a little each time so that a few thousand go a long way. See README.md.

Usage: real.py FOLDER gets the photos of real.csv from where they were published, and cuts the lines out."""
import csv
import hashlib
import json
import math
import sys
import urllib.request
import zipfile
from pathlib import Path

import cv2
import numpy as np

from draw import CHARS, HEIGHT, WIDEST


def load(folder, split="train"):
    """The lines of a folder with lines.jsonl, as (picture, text). A line that is not certain is left out."""
    lines = []
    for row in map(json.loads, Path(folder, "lines.jsonl").read_text().splitlines()):
        text = " ".join(row["text"].upper().split())
        if row.get("sure") is False or row.get("split", "train") != split or not text or not set(text) <= set(CHARS):
            continue
        im = cv2.imread(str(Path(folder, row["file"])))
        if im is not None and im.shape[0] >= 14 and im.shape[1] >= 24:
            lines.append((cv2.cvtColor(im, cv2.COLOR_BGR2RGB), text))
    return lines


def vary(im, rng, np_rng):
    """The same line as another photo or another cut-out would have it."""
    if im.shape[0] > 3 * HEIGHT:
        scale = 3 * HEIGHT / im.shape[0]
        im = cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    h, w = im.shape[:2]
    pad = h // 2
    im = cv2.copyMakeBorder(im, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    up, down = rng.uniform(-.06, .16) * h, rng.uniform(-.06, .16) * h
    left, right = rng.uniform(-.1, .5) * h, rng.uniform(-.1, .5) * h
    turn = math.radians(rng.gauss(0, 1.2)) * w / 2
    lean = rng.gauss(0, .08) * h
    corners = np.float32([[pad - left + lean, pad - up - turn], [pad + w + right + lean, pad - up + turn],
                          [pad + w + right - lean, pad + h + down + turn], [pad - left - lean, pad + h + down - turn]])
    tall = max(HEIGHT, int(h * rng.uniform(.8, 1)))
    wide = max(16, int((w + left + right) / (h + up + down) * tall * rng.uniform(.8, 1.35)))
    im = cv2.warpPerspective(im, cv2.getPerspectiveTransform(corners, np.float32([[0, 0], [wide, 0], [wide, tall], [0, tall]])), (wide, tall))
    im = im.astype(np.float32) / 255
    if rng.random() < .3:
        im = im[..., rng.sample(range(3), 3)]
    if rng.random() < .15:
        im = 1 - im
    if rng.random() < .2:
        im = np.repeat(im.mean(2, keepdims=True), 3, 2)
    im = im ** rng.uniform(.6, 1.6) * rng.uniform(.35, 1)
    if rng.random() < .3:
        shade = cv2.resize(np_rng.random((2, 4), np.float32), (wide, tall), interpolation=cv2.INTER_CUBIC)
        im = im * (1 + (shade[..., None] - .5) * rng.uniform(.2, 1.2))
    if rng.random() < .35:
        im = cv2.GaussianBlur(im, (0, 0), rng.uniform(.3, 1.6) * tall / 64)
    low = max(12, int(HEIGHT * rng.uniform(.6, 1.6)))
    im = cv2.resize(im, (max(8, wide * low // tall), low), interpolation=cv2.INTER_AREA)
    im = np.clip(im + np_rng.normal(0, rng.uniform(.001, .04), im.shape), 0, 1)
    im = (im * 255).astype(np.uint8)
    if rng.random() < .5:
        im = cv2.imdecode(cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, rng.randrange(45, 95)])[1], cv2.IMREAD_COLOR)
    return cv2.resize(im, (min(WIDEST, max(16, round(wide * HEIGHT / tall))), HEIGHT), interpolation=cv2.INTER_AREA)


EXPDATE = "https://huggingface.co/datasets/12343111huhu/ExpirationDate/resolve/39dc614cd48e358323524e64c4a8142447a9150f/Products-Real.zip"
EXPDATE_SUM = "31dff6e0045ab6f4683c9e20b5dd04fedd751c174b681193744a013637e38da6"
CAPS = "https://huggingface.co/datasets/aihpi/bottle-cap-date-stamps/resolve/f7c308b4355232ef4e6fb06a2d8957cb79b14bfa"


def get(address, path):
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        urllib.request.urlretrieve(address, part)
        part.rename(path)
    return path


def cut(folder):
    """Each row of real.csv is a line: the photo, how far it is turned around which point, and the box on it."""
    folder = Path(folder)
    (folder / "lines").mkdir(parents=True, exist_ok=True)
    archive = get(EXPDATE, folder / "photos" / "expdate.zip")
    if hashlib.sha256(archive.read_bytes()).hexdigest() != EXPDATE_SUM:
        raise SystemExit(f"{archive} is not the file that real.csv was made for")
    photos, rows = zipfile.ZipFile(archive), []
    for i, row in enumerate(csv.DictReader(Path(__file__).with_suffix(".csv").open())):
        if row["set"] == "expdate":
            im = cv2.imdecode(np.frombuffer(photos.read("Products-Real/" + row["photo"]), np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        else:
            im = cv2.imread(str(get(f"{CAPS}/{row['photo']}", folder / "photos" / row["photo"])))
            turn = cv2.getRotationMatrix2D((float(row["x"]), float(row["y"])), float(row["angle"]), 1)
            im = cv2.warpAffine(im, turn, im.shape[1::-1], flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
        left, top, right, bottom = (int(row[side]) for side in ("left", "top", "right", "bottom"))
        name = f"lines/{i:04}.png"
        cv2.imwrite(str(folder / name), im[top:bottom, left:right])
        rows.append({"file": name, "text": row["text"], "split": row["split"], "kind": row["set"]})
    (folder / "lines.jsonl").write_text("".join(json.dumps(row) + "\n" for row in rows))
    print(len(rows), "lines in", folder)


if __name__ == "__main__":
    cut(sys.argv[1])
