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

from draw import CHARS, HEIGHT, WIDEST, code_text, dotted, printed


def load(folder, split="train"):
    """The lines of a folder with lines.jsonl, as (picture, text). A line that is not certain is left out."""
    lines = []
    for row in map(json.loads, Path(folder, "lines.jsonl").read_text().splitlines()):
        text = " ".join(row["text"].upper().split())
        if row.get("sure") is False or row.get("split", "train") != split or not text or not set(text) <= set(CHARS):
            continue
        im = cv2.imread(str(Path(folder, row["file"])))
        if im is not None and im.shape[0] >= 14 and im.shape[1] >= 24:
            im = cv2.cvtColor(im, cv2.COLOR_BGR2RGB)
            lines.append((kept(im) if split == "train" else im, text))
    return lines


def kept(im):
    """A line as large as it is of use, so that ten thousand of them fit into the memory."""
    scale = 3 * HEIGHT / im.shape[0]
    return cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else im


def vary(im, rng, np_rng):
    """The same line as another photo or another cut-out would have it."""
    im = kept(im)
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
    if rng.random() < .15:
        x, y, long, high, angle = rng.uniform(0, wide), rng.uniform(0, tall), rng.uniform(.3, 2.5) * tall, rng.uniform(.08, .5) * tall, rng.uniform(0, 180)
        light = cv2.ellipse(np.zeros((tall, wide), np.float32), ((x, y), (long, high), angle), 1, -1)
        im = im + cv2.GaussianBlur(light, (0, 0), rng.uniform(.03, .25) * tall)[..., None] * rng.uniform(.2, 1.1)
    if rng.random() < .35:
        im = cv2.GaussianBlur(im, (0, 0), rng.uniform(.3, 1.6) * tall / 64)
    low = max(12, int(HEIGHT * rng.uniform(.6, 1.6)))
    im = cv2.resize(im, (max(8, wide * low // tall), low), interpolation=cv2.INTER_AREA)
    im = np.clip(im + np_rng.normal(0, rng.uniform(.001, .04), im.shape), 0, 1)
    im = (im * 255).astype(np.uint8)
    if rng.random() < .5:
        im = cv2.imdecode(cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, rng.randrange(45, 95)])[1], cv2.IMREAD_COLOR)
    return cv2.resize(im, (min(WIDEST, max(16, round(wide * HEIGHT / tall))), HEIGHT), interpolation=cv2.INTER_AREA)


def beside(im, text, rng, np_rng):
    """More print right behind or before a line, in its ink and on its ground. The published lines end with the date, but many real ones do not."""
    h = im.shape[0]
    ground = np.median(im, (0, 1))
    away = np.abs(im.astype(np.float32) - ground).sum(2)
    ink = im[away >= np.quantile(away, .93)].mean(0)
    grain = im[away <= np.quantile(away, .4)].std(0).mean()
    more = code_text(rng, 6)[:8]
    mask = dotted(more, rng, np_rng, rng.uniform(4.5, 7)) if rng.random() < .5 else printed(more, rng, 42)
    rows, columns = np.nonzero(mask.max(1) > .3)[0], np.nonzero(mask.max(0) > .3)[0]
    if not len(rows) or np.abs(ink - ground).max() < 25:
        return im, text
    mask = mask[rows[0]:rows[-1] + 1, columns[0]:columns[-1] + 1]
    tall = int(h * rng.uniform(.68, .9))
    mask = cv2.resize(mask, (max(4, mask.shape[1] * tall // mask.shape[0]), tall), interpolation=cv2.INTER_AREA)
    is_apart = rng.random() < .5
    gap = int(h * (rng.uniform(.4, 1.1) if is_apart else rng.uniform(.04, .14)))
    is_after = rng.random() < .8
    if not is_apart:
        inked = np.nonzero((away > np.abs(ink - ground).sum() * .5).mean(0) > .06)[0]
        if len(inked):
            im = im[:, :inked[-1] + 2] if is_after else im[:, max(0, inked[0] - 1):]
    end = int(h * rng.uniform(.08, .4))
    sheet = np.zeros((h, mask.shape[1] + gap + end), np.float32)
    top, left = rng.randint(0, h - tall), gap if is_after else end
    sheet[top:top + tall, left:left + mask.shape[1]] = mask
    piece = ground * (1 - sheet[..., None]) + ink * sheet[..., None] + np_rng.normal(0, max(1, grain), (*sheet.shape, 1))
    # The ground goes over from the line to the new piece, so that there is no edge to see.
    near = im[:, -max(2, h // 12):] if is_after else im[:, :max(2, h // 12)]
    shift = cv2.GaussianBlur((np.median(near, 1, keepdims=True) - ground).astype(np.float32), (1, h // 4 * 2 + 1), 0)
    fade = np.linspace(1, 0, sheet.shape[1], dtype=np.float32)
    piece = piece + shift.reshape(h, 1, 3) * (fade if is_after else fade[::-1])[None, :, None] * (1 - sheet[..., None])
    piece = np.clip(piece, 0, 255).astype(np.uint8)
    space = " " if is_apart else ""
    return (np.hstack([im, piece]), text + space + more) if is_after else (np.hstack([piece, im]), more + space + text)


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
