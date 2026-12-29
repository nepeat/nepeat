"""Trains the network that tells what a date on a package is for from the print around it, and writes it as ONNX. See README.md.

Usage: purpose.py crops FOLDER                  cuts out the dates of FOLDER's purposes.jsonl with their surroundings
       purpose.py train FOLDER OUT --net EYES   EYES is the folder of a published text detector
"""
import argparse
import hashlib
import json
import math
import random
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

import captions
import draw
from train import pack

# The cut-out that src/reader/purpose.hpp makes: the date is TALL high and its middle is at MIDDLE.
WIDE, HIGH, TALL, MIDDLE = 640, 128, 24, 380
# The three rows that are read: above the date, the date and below it. They overlap, because lines are not all as far apart.
ROWS, ROW = (4, 40, 76), 48
# The kept cut-out is larger, so that it can be moved, turned and made smaller.
SCALE, KEPT_W, KEPT_H, KEPT_MIDDLE = 32, 1472, 352, 832
GOOD, MADE, OPEN = range(3)
KINDS = {"good": GOOD, "made": MADE, "open": OPEN}


def crop(job):
    folder, row, known = job
    im, out = None, []
    for i, line in enumerate(row["lines"]):
        if i not in known:
            continue
        path = Path(folder) / "purpose" / f"{row['id'].replace('/', '_')}-{i}.jpg"
        x, y, w, h, angle = line.get("date_frame") or line["frame"]
        zoom = SCALE / h
        c, s = math.cos(angle) * zoom, math.sin(angle) * zoom
        matrix = np.float32([[c, s, KEPT_MIDDLE - c * x - s * y], [-s, c, KEPT_H / 2 + s * x - c * y]])
        if not path.exists():
            if im is None:
                im = cv2.imread(str(Path(folder) / row["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
                if im.shape[1::-1] != (row["w"], row["h"]):
                    im = cv2.imread(str(Path(folder) / row["file"]))
            blurred = cv2.GaussianBlur(im, (0, 0), .4 / zoom) if zoom < .7 else im
            cv2.imwrite(str(path), cv2.warpAffine(blurred, matrix, (KEPT_W, KEPT_H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE), [cv2.IMWRITE_JPEG_QUALITY, 92])
        captions = None
        if "captions" in known[i]:
            # Where somebody marked the captions, as corners of upright boxes on the cut-out.
            captions = []
            for a, b, right, low, kind in known[i]["captions"]:
                corners = np.float32([[a, b, 1], [right, b, 1], [right, low, 1], [a, low, 1]]) @ matrix.T
                captions.append([*map(float, corners.min(0)), *map(float, corners.max(0)), KINDS[kind]])
        out.append({"file": path.name, "id": row["id"], "kind": KINDS[known[i]["kind"]], "split": row["split"], "wide": w * zoom, "tall": h, "captions": captions})
    return out


def crops(folder):
    (Path(folder) / "purpose").mkdir(exist_ok=True)
    known = {}
    for date in map(json.loads, (Path(folder) / "purposes.jsonl").open()):
        known.setdefault(date["id"], {})[date["line"]] = date
    rows = [row for row in map(json.loads, (Path(folder) / "manifest.jsonl").open()) if row["id"] in known and row["split"] in ("train", "tune")]
    with ProcessPoolExecutor(6) as pool:
        found = [line for lines in pool.map(crop, [(folder, row, known[row["id"]]) for row in rows], chunksize=16) for line in lines]
    (Path(folder) / "purpose" / "key.jsonl").write_text("".join(json.dumps(line) + "\n" for line in found))
    print(len(found), "dates")


fonts, covered = {}, {}


def font_for(text, rng):
    """One of the fonts that have every letter of a text."""
    if text not in covered:
        from fontTools.ttLib import TTFont
        if not fonts:
            for path in [*draw.font_files(), *draw.font_files("dots/*.ttf"), *map(str, sorted((draw.FONTS / "captions").glob("*.ttf")))]:
                fonts[path] = set(TTFont(path, lazy=True).getBestCmap())
        covered[text] = [path for path, letters in fonts.items() if all(ord(c) in letters for c in text)]
    path = rng.choice(covered[text]) if covered[text] else None
    if not path:
        return None
    weight = rng.choice([400, 500, 700])
    if (path, weight) not in loaded:
        font = draw.ImageFont.truetype(path, 48)
        try:
            axes = font.get_variation_axes()
            font.set_variation_by_axes([min(max(weight, a["minimum"]), a["maximum"]) if b"eight" in bytes(a["name"]) else a["default"] for a in axes])
        except OSError:
            pass
        loaded[path, weight] = font
    return loaded[path, weight]


loaded = {}


def written(text, language, rng):
    """The ink of a text, from 0 to 1 and as high as its letters, printed or made of dots."""
    if language in ("ar", "fa", "he"):
        from arabic_reshaper import reshape
        from bidi.algorithm import get_display
        text = get_display(reshape(text))
    font = font_for(text, rng)
    if not font:
        return None
    sheet = draw.Image.new("L", (int(font.getlength(text)) + 40, 110))
    draw.ImageDraw.Draw(sheet).text((20, 72), text, font=font, fill=255, anchor="ls")
    ink = np.array(sheet, np.float32) / 255
    rows, columns = np.nonzero(ink.any(1))[0], np.nonzero(ink.any(0))[0]
    if not len(rows):
        return None
    ink = ink[rows[0]:rows[-1] + 1, columns[0]:columns[-1] + 1]
    if rng.random() < .45:
        # A dot printer: few rows, and each dot apart from the next.
        count = rng.choice([12, 14, 16, 16, 20, 24])
        few = cv2.resize(ink, (max(4, round(ink.shape[1] * count / ink.shape[0] * rng.uniform(.8, 1.1))), count), interpolation=cv2.INTER_AREA)
        few = (few > rng.uniform(.3, .5)).astype(np.float32) * np.random.default_rng(rng.getrandbits(32)).uniform(rng.uniform(.5, 1), 1, few.shape)
        dot = 6
        v, u = np.mgrid[:dot, :dot] - (dot - 1) / 2
        ink = np.kron(few, np.clip(1.5 - np.hypot(u, v) / rng.uniform(1.6, 3.4), 0, 1)).astype(np.float32)
    return ink


def inks(im, wide):
    """The color of a date and of what is behind it."""
    y, x = KEPT_H // 2, KEPT_MIDDLE
    part = im[y - 16:y + 16, max(0, int(x - wide / 2)):int(x + wide / 2)].reshape(-1, 3).astype(np.float32)
    gray = part.mean(1)
    level, _ = cv2.threshold(gray.astype(np.uint8)[None], 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)
    dark, light = part[gray <= level], part[gray > level]
    if not len(dark) or not len(light):
        return np.zeros(3, np.float32), np.full(3, 200, np.float32)
    few, many = (dark, light) if len(dark) < len(light) else (light, dark)
    return np.median(few, 0), np.median(many, 0)


def put(im, ink, x, y, color, back, rng):
    """Writes ink with its upper left corner at x, y, now and then on a cleared patch."""
    h, w = ink.shape
    x0, y0, x1, y1 = max(0, x), max(0, y), min(im.shape[1], x + w), min(im.shape[0], y + h)
    if x1 - x0 < w * .5 or y1 - y0 < h * .7:
        return False
    place = im[y0:y1, x0:x1].astype(np.float32)
    if place.std() > 22 or rng.random() < .3:
        # What was printed there goes, but the light stays.
        room = 5
        a, b, c, d = max(0, y0 - room), min(im.shape[0], y1 + room), max(0, x0 - room), min(im.shape[1], x1 + room)
        old = im[a:b, c:d].astype(np.float32)
        light = cv2.GaussianBlur(old, (0, 0), 24)
        light = back + (light - light.mean((0, 1))) * .5 + np.random.default_rng(rng.getrandbits(32)).normal(0, rng.uniform(1, 6), old.shape[:2])[..., None]
        soft = np.zeros(old.shape[:2], np.float32)
        soft[2:-2, 2:-2] = 1
        soft = cv2.GaussianBlur(soft, (0, 0), 2)[..., None]
        im[a:b, c:d] = np.clip(old * (1 - soft) + light * soft, 0, 255).astype(np.uint8)
        place = im[y0:y1, x0:x1].astype(np.float32)
    amount = (ink[y0 - y:y1 - y, x0 - x:x1 - x] * rng.uniform(.6, 1))[..., None]
    im[y0:y1, x0:x1] = np.clip(place * (1 - amount) + color * amount, 0, 255).astype(np.uint8)
    return True


PHRASES = {phrase: i for i, phrase in enumerate(captions.words(captions.GOOD) + captions.words(captions.MADE))}


def stamped(im, wide, rng):
    """A date without a caption gets one, and sometimes a second date with the opposite caption above or below."""
    kind, places = rng.choice([GOOD, GOOD, MADE, MADE, OPEN]), []
    tables = {GOOD: captions.GOOD, MADE: captions.MADE, OPEN: captions.OTHER}
    # The languages first, so that a language with few forms comes as often as another.
    language = rng.choice(["ko", "ko", "ru", "ru", "ja", "zh", *tables[kind]])
    color, back = inks(im, wide)
    if np.abs(color - back).mean() < 45:
        # A caption that nobody can see teaches nothing.
        color = np.full(3, 20 if back.mean() > 110 else 235, np.float32)
    tall = 32 * rng.uniform(.6, 1.15)
    spot = "after" if rng.random() < (.55 if language in ("ko", "ja") else .06) else rng.choice(["above", "above", "below", *["before"] * 5])
    gap = rng.uniform(.15, 1.4) * 32
    space = int(32 * rng.uniform(1.05, 1.9)) * rng.choice([-1, 1])
    shape = rng.getrandbits(32)

    def label(kind, dy, spot=spot, spoken=language):
        table = tables[kind]
        spoken = spoken if spoken in table else "en"
        text = rng.choice(table[spoken].split("|"))
        number = PHRASES[spoken, text] if kind != OPEN else -1
        if spoken not in ("ko", "ja", "zh", "ar", "fa", "he", "th", "ka", "hi") and rng.random() < .5:
            text = text.upper()
        ink = written(text, spoken, random.Random(shape))
        if ink is None:
            return False
        scale = tall / ink.shape[0] * (1.2 if any(c in text for c in "gjpqyцщруф") else 1)
        ink = cv2.resize(ink, (max(6, round(ink.shape[1] * scale * rng.uniform(.8, 1.1))), max(6, round(ink.shape[0] * scale))), interpolation=cv2.INTER_AREA)
        middle = KEPT_H / 2 + dy + rng.uniform(-3, 3)
        left = KEPT_MIDDLE - wide / 2 - gap - ink.shape[1]
        if spot == "after":
            left = KEPT_MIDDLE + wide / 2 + gap
        elif spot == "above":
            left, middle = KEPT_MIDDLE - wide / 2 + rng.uniform(-60, 40), middle - abs(space) - tall * .1
        elif spot == "below":
            left, middle = KEPT_MIDDLE - wide / 2 + rng.uniform(-60, 40), middle + abs(space) + tall * .1
        left, top = round(left), round(middle - ink.shape[0] / 2)
        if not put(im, ink, left, top, color, back, rng):
            return False
        places.append((left, top, left + ink.shape[1], top + ink.shape[0], kind, number))
        return True

    if kind != OPEN and spot in ("above", "below") and rng.random() < .4:
        # The same in a second language on the other side.
        label(kind, 0, "below" if spot == "above" else "above", rng.choice(list(tables[kind])))
    elif kind != OPEN and spot not in ("above", "below") and rng.random() < .4:
        # The other date looks like this one, so it is a copy of it.
        half = min(int(wide / 2) + 4, KEPT_W - KEPT_MIDDLE)
        date = im[KEPT_H // 2 - 17:KEPT_H // 2 + 17, KEPT_MIDDLE - half:KEPT_MIDDLE + half].copy()
        y = KEPT_H // 2 + space
        if 17 <= y <= KEPT_H - 17 and date.shape[1] == 2 * half:
            im[y - 17:y + 17, KEPT_MIDDLE - half:KEPT_MIDDLE + half] = date
            if rng.random() < .8:
                label(GOOD if kind == MADE else MADE, space)
    return (kind, places) if label(kind, 0) else None


def vary(im, rng):
    """The cut-out as the reader may make it: not quite level, not quite on the date, and as a camera saw it."""
    zoom = TALL / SCALE * math.exp(rng.gauss(0, .16))
    matrix = cv2.getRotationMatrix2D((KEPT_MIDDLE, KEPT_H / 2), rng.gauss(0, 2), zoom)
    matrix[:, 2] += [MIDDLE - KEPT_MIDDLE + rng.gauss(0, 14), HIGH / 2 - KEPT_H / 2 + rng.gauss(0, 3)]
    if rng.random() < .3:
        # A small date on the photo.
        small = rng.uniform(.3, .8)
        im = cv2.resize(cv2.resize(im, None, fx=small, fy=small, interpolation=cv2.INTER_AREA), (KEPT_W, KEPT_H), interpolation=cv2.INTER_LINEAR)
    out = cv2.warpAffine(cv2.GaussianBlur(im, (0, 0), .4 / zoom), matrix, (WIDE, HIGH), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype(np.float32) / 255
    out = out ** rng.uniform(.6, 1.6) * rng.uniform(.6, 1.1)
    if rng.random() < .25:
        out = np.repeat(out.mean(2, keepdims=True), 3, 2)
    elif rng.random() < .3:
        out = out * np.float32([rng.uniform(.75, 1.25) for _ in range(3)])
    if rng.random() < .1:
        out = 1 - np.clip(out, 0, 1)
    if rng.random() < .3:
        out = cv2.GaussianBlur(out, (0, 0), rng.uniform(.3, 1.2))
    if rng.random() < .4:
        out += np.random.default_rng(rng.getrandbits(32)).normal(0, rng.uniform(.005, .05), out.shape)
    if rng.random() < .15:
        # Something hides a part that is not the date.
        a = rng.choice([rng.randrange(0, 160), rng.randrange(520, 620)])
        out[:, a:a + rng.randrange(20, 90)] = rng.random()
    return np.clip(out, 0, 1), matrix


def middle(im):
    """The cut-out as it is when nothing is off."""
    zoom = TALL / SCALE
    matrix = np.float32([[zoom, 0, MIDDLE - zoom * KEPT_MIDDLE], [0, zoom, HIGH / 2 - zoom * KEPT_H / 2]])
    return cv2.warpAffine(cv2.GaussianBlur(im, (0, 0), .4 / zoom), matrix, (WIDE, HIGH), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).astype(np.float32) / 255


def key(folder):
    return [json.loads(line) for line in (Path(folder) / "purpose" / "key.jsonl").open()]


def fold(line, most):
    return int(hashlib.sha256(line["id"].encode()).hexdigest(), 16) % most


def parts(folder, hold):
    """What to learn from and what to test on: the tuning photos, and a share of the ExpDate ones, whose captions are Korean."""
    lines = key(folder)
    number, most = map(int, hold.split("/")) if hold else (-1, 1)
    is_held = lambda line: line["split"] == "train" and line["id"].startswith("expdate/") and fold(line, most) == number
    return [line for line in lines if line["split"] == "train" and not is_held(line)], {"tune": [line for line in lines if line["split"] == "tune"], "held": [line for line in lines if is_held(line)]}


class Dates(IterableDataset):
    def __init__(self, folder, hold, seed):
        self.folder, self.hold, self.seed = folder, hold, seed

    def __iter__(self):
        cv2.setNumThreads(1)
        rng = random.Random(self.seed * 1000 + (get_worker_info().id if get_worker_info() else 0))
        lines, _ = parts(self.folder, self.hold)
        by_kind = [[line for line in lines if line["kind"] == kind] for kind in range(3)]
        while True:
            pick = rng.random()
            kind = MADE if pick < .22 else GOOD if pick < .42 else OPEN
            line = rng.choice(by_kind[kind])
            im = cv2.cvtColor(cv2.imread(str(Path(self.folder) / "purpose" / line["file"])), cv2.COLOR_BGR2RGB)
            # Where a drawn caption is and what it says helps the network to learn what to look at. Of a real one only the kind is known.
            where, spots, phrases = np.full((HIGH // 8, WIDE // 8), -1, np.int64), np.zeros((2, HIGH // 8, WIDE // 8), np.float32), np.full(2, -1, np.int64)
            places = []
            if pick > .52:
                drawn = stamped(im, line["wide"], rng)
                if drawn is None:
                    continue
                kind, places = drawn
                where[:] = 0
            elif line["captions"] is not None:
                places = [(*box, -1) for box in line["captions"]]
                where[:] = 0
            im, matrix = vary(im, rng)
            for i, (x0, y0, x1, y1, what, number) in enumerate(places[:9]):
                (x0, y0), (x1, y1) = matrix @ [x0, y0, 1] / 8, matrix @ [x1, y1, 1] / 8
                a, b, c, d = max(0, round(y0)), max(round(y0) + 1, round(y1)), max(0, round(x0)), max(round(x0) + 1, round(x1))
                if what == OPEN or c >= WIDE // 8 or d <= 0:
                    continue
                where[a:b, c:d] = 1 + what
                # Half a word is no word.
                if number >= 0 and x0 > -2 and x1 < WIDE / 8 + 2:
                    spots[i, a:b, c:d], phrases[i] = 1, number
            yield torch.from_numpy((im * 255 + .5).astype(np.uint8).transpose(2, 0, 1)), kind, torch.from_numpy(where), torch.from_numpy(spots), torch.from_numpy(phrases)


class Reading(nn.Module):
    """Three rows through the eyes of a PP-OCRv6 recognizer (Apache-2.0), which know the letters of many languages. What is new learns which words mean what."""

    def __init__(self, folder, size=192):
        super().__init__()
        from transformers import AutoModelForTextRecognition
        self.eyes = AutoModelForTextRecognition.from_pretrained(folder).model
        self.narrow = nn.Sequential(nn.Conv1d(384, size, 1, bias=False), nn.BatchNorm1d(size), nn.ReLU(inplace=True))
        self.words = nn.Sequential(*(Along(size, reach) for reach in (1, 2, 4)))
        self.where, self.phrase = nn.Conv1d(size, 3, 1), nn.Linear(size, len(PHRASES))
        self.place = nn.Parameter(torch.randn(1, size, len(ROWS), WIDE // 8) * .02)
        self.look = nn.Conv1d(size, 4, 1)
        self.out = nn.Sequential(nn.Linear(size * 4, 128), nn.ReLU(inplace=True), nn.Dropout(.2), nn.Linear(128, 3))

    def forward(self, x, spots=None):
        count = x.shape[0]
        # Brightness and contrast as the recognizer had them, but for all rows together.
        x = torch.cat([x[:, :, top:top + ROW] for top in ROWS]) * 2
        x = self.words(self.narrow(self.eyes(x).last_hidden_state.squeeze(2)))
        size, wide = x.shape[1:]
        x = x.view(len(ROWS), count, size, wide).permute(1, 2, 0, 3)
        flat = (x + self.place).flatten(2)
        look = self.look(flat).softmax(2)
        said = self.out((look @ flat.transpose(1, 2)).flatten(1))
        if spots is None:
            return said
        spots = self.rows(spots)
        words = torch.einsum("bcrw,bkrw->bkc", x, spots) / spots.sum((2, 3)).clamp(min=1)[..., None]
        return said, self.where(x.flatten(2)).view(count, 3, len(ROWS), wide), self.phrase(words)

    @staticmethod
    def rows(cells):
        """What the rows see of a map with a cell for each 8 pixels: only what is well inside of one."""
        return torch.stack([cells[..., top // 8 + 2:(top + ROW) // 8 - 1, :].amax(-2) for top in ROWS], -2)


class Along(nn.Module):
    def __init__(self, size, reach):
        super().__init__()
        self.body = nn.Sequential(nn.Conv1d(size, size, 5, padding=2 * reach, dilation=reach, bias=False), nn.BatchNorm1d(size), nn.ReLU(inplace=True))

    def forward(self, x):
        return x + self.body(x)


class Purpose(nn.Module):
    """The eyes of a PP-OCRv6 detector (Apache-2.0) see letters of every kind. What is new learns which words they make, and where."""

    def __init__(self, folder):
        super().__init__()
        from finder import conv, Block
        from transformers import AutoModelForObjectDetection
        self.eyes = AutoModelForObjectDetection.from_pretrained(folder).model
        self.first = nn.Sequential(conv(66, 96, 1, 1), Block(96, 128, 2), Block(128, 128), Block(128, 128))
        # Only for the training: what is printed where.
        self.where, self.phrase = nn.Conv2d(128, 3, 1), nn.Linear(128, len(PHRASES))
        self.next = nn.Sequential(Block(128, 160, 2), Block(160, 160), Block(160, 160))
        self.look = nn.Conv2d(162, 4, 1)
        self.out = nn.Sequential(nn.Linear(160 * 4 + 160, 128), nn.ReLU(inplace=True), nn.Dropout(.2), nn.Linear(128, 3))
        for name, (h, w) in (("near", (HIGH // 4, WIDE // 4)), ("far", (HIGH // 16, WIDE // 16))):
            v, u = torch.meshgrid(torch.linspace(-1, 1, h), torch.linspace(-1, 1, w), indexing="ij")
            self.register_buffer(name, torch.stack([u, v])[None], persistent=False)
        self.register_buffer("mean", torch.tensor([.406, .456, .485]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("spread", torch.tensor([.225, .224, .229]).view(1, 3, 1, 1), persistent=False)

    @staticmethod
    def rows(cells):
        return cells

    def forward(self, x, spots=None):
        x = self.eyes((x.flip(1) + .5 - self.mean) / self.spread).last_hidden_state
        x = print_ = self.first(torch.cat([x, self.near.expand(x.shape[0], -1, -1, -1)], 1))
        x = self.next(x)
        look = self.look(torch.cat([x, self.far.expand(x.shape[0], -1, -1, -1)], 1)).flatten(2).softmax(2)
        seen = x.flatten(2)
        said = self.out(torch.cat([(look @ seen.transpose(1, 2)).flatten(1), seen.mean(2)], 1))
        if spots is None:
            return said
        words = torch.einsum("bchw,bkhw->bkc", print_, spots) / spots.sum((2, 3)).clamp(min=1)[..., None]
        return said, self.where(print_), self.phrase(words)


def test(model, folder, lines, device):
    model.eval()
    said = []
    for i in range(0, len(lines), 64):
        batch = np.stack([middle(cv2.cvtColor(cv2.imread(str(Path(folder) / "purpose" / line["file"])), cv2.COLOR_BGR2RGB)) for line in lines[i:i + 64]])
        with torch.no_grad():
            said.append(model(torch.from_numpy(batch.transpose(0, 3, 1, 2)).to(device) - .5).float().softmax(1).cpu().numpy())
    model.train()
    return np.concatenate(said) if said else np.zeros((0, 3))


def report(name, lines, said):
    """How many dates of production are caught at the limit that lets 1, 2 or 4 % of the others look like one."""
    made = said[:, MADE]
    is_made = np.array([line["kind"] == MADE for line in lines], bool)
    if not is_made.any() or is_made.all():
        return
    limits = [float(np.quantile(made[~is_made], 1 - share)) for share in (.01, .02, .04)]
    print(f"  {name}: {is_made.sum()} made, {(~is_made).sum()} other; caught at 1, 2, 4 % false:", *(f"{(made[is_made] > limit).mean():.3f} (>{limit:.2f})" for limit in limits),
          "| above .5:", f"{(made[is_made] > .5).mean():.3f} caught, {(made[~is_made] > .5).mean():.3f} false", flush=True)


def export(model, path):
    model.eval()
    torch.onnx.export(model.cpu(), (torch.zeros(1, 3, HIGH, WIDE),), path, input_names=["x"], output_names=["y"], opset_version=17, dynamo=False)
    pack(path)


def train(args):
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda":
        # Others use the card too.
        torch.cuda.set_per_process_memory_fraction(args.memory)
    model = (Reading if "_rec" in args.net else Purpose)(args.net).to(device)
    if args.start:
        model.load_state_dict(torch.load(args.start, map_location=device))
    slow = torch.optim.swa_utils.AveragedModel(model, multi_avg_fn=torch.optim.swa_utils.get_ema_multi_avg_fn(.998), use_buffers=True)
    groups = [{"params": model.eyes.parameters(), "lr": args.rate * .3}, {"params": [p for n, p in model.named_parameters() if not n.startswith("eyes.")], "lr": args.rate}]
    optimizer = torch.optim.AdamW(groups, args.rate, weight_decay=.05)
    plan = torch.optim.lr_scheduler.OneCycleLR(optimizer, [args.rate * .3, args.rate], args.steps, pct_start=.08, div_factor=10, final_div_factor=100)
    data = iter(DataLoader(Dates(args.folder, args.hold, args.seed), batch_size=args.batch, num_workers=args.workers, prefetch_factor=2 if args.workers else None, pin_memory=device == "cuda"))
    _, tests = parts(args.folder, args.hold)
    began, total = time.time(), np.zeros(3)
    for step in range(1, args.steps + 1):
        x, y, where, spots, phrases = (part.to(device, non_blocking=True) for part in next(data))
        with torch.autocast(device, torch.bfloat16):
            said, seen, words = model(x.float() / 255 - .5, spots)
        # What only one reader of the photo said is wrong now and then, so it is learned with some doubt.
        main = nn.functional.cross_entropy(said.float(), y, label_smoothing=.06)
        side = [nn.functional.cross_entropy(seen.float(), model.rows(where), torch.tensor([.3, 1, 1], device=device), ignore_index=-1), nn.functional.cross_entropy(words.float().flatten(0, 1), phrases.flatten(), ignore_index=-1)]
        loss = main + side[0] + .3 * side[1]
        optimizer.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 5)
        optimizer.step()
        plan.step()
        slow.update_parameters(model)
        total += np.array([main.item(), side[0].item(), side[1].item()])
        if step % 200 == 0:
            print(step, "loss", *(f"{part:.3f}" for part in total / 200), f"{step * args.batch / (time.time() - began):.0f} dates a second", flush=True)
            total = np.zeros(3)
        if step % 1000 == 0 or step == args.steps:
            for name, lines in tests.items():
                if lines:
                    said = test(slow.module, args.folder, lines, device)
                    report(name, lines, said)
                    if step == args.steps:
                        Path(f"{args.out}-{name}.jsonl").write_text("".join(json.dumps({**line, "said": [round(float(v), 4) for v in row]}) + "\n" for line, row in zip(lines, said)))
            torch.save(slow.module.state_dict(), args.out + ".pt")
    export(slow.module, args.out + ".onnx")


if __name__ == "__main__":
    ask = argparse.ArgumentParser()
    ask.add_argument("what", choices=["crops", "train", "show"])
    ask.add_argument("folder")
    ask.add_argument("out", nargs="?")
    ask.add_argument("--net")
    ask.add_argument("--start", help="weights to go on from")
    ask.add_argument("--hold", help="1/3 leaves out the second third of the ExpDate photos and tests on it")
    ask.add_argument("--steps", type=int, default=6000)
    ask.add_argument("--batch", type=int, default=64)
    ask.add_argument("--workers", type=int, default=6)
    ask.add_argument("--rate", type=float, default=1.5e-3)
    ask.add_argument("--seed", type=int, default=1)
    ask.add_argument("--memory", type=float, default=.3, help="how much of the memory of the card to use")
    args = ask.parse_args()
    if args.what == "crops":
        crops(args.folder)
    elif args.what == "train":
        train(args)
    else:
        # A sheet of what the training sees, to look at.
        names, sheet = ["good", "made", "open"], []
        for (im, kind, *_), _ in zip(Dates(args.folder, args.hold, args.seed), range(36)):
            im = im.numpy().transpose(1, 2, 0)[..., ::-1].copy()
            cv2.putText(im, names[kind], (4, 14), 0, .5, (0, 0, 255), 2)
            sheet.append(im)
        cv2.imwrite(args.out, np.vstack([np.hstack(sheet[i:i + 3]) for i in range(0, 36, 3)]))
