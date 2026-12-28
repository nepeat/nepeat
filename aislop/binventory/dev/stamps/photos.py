"""Draws whole photos of cans and bags with a stamp, to test the reader. The letters come from a font that is not in training."""
import json
import math
import random
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

import draw

DEJAVU = "/usr/share/fonts/truetype/dejavu/"
W, H = 2500, 1875


def dots(text, rng, pitch, rows=9):
    """Dotted letters from a font that the network was never trained on, or its 5 by 7 letters with other dots."""
    np_rng = np.random.default_rng(rng.randrange(1 << 60))
    if rng.random() < .5:
        glyphs = [np.zeros((8, 4)) if c == " " else np.pad(rng.choice(draw.GLYPHS[c]), ((0, 0), (0, 1))) for c in text]
        grid = np.hstack(glyphs)
    else:
        font = ImageFont.truetype(DEJAVU + "DejaVuSansMono-Bold.ttf", 60)
        sheet = Image.new("L", (int(font.getlength(text)) + 8, 62))
        ImageDraw.Draw(sheet).text((4, 52), text, font=font, fill=255, anchor="ls")
        a = np.array(sheet)[6:54]
        grid = cv2.resize(a, (round(a.shape[1] * rows / 48), rows), interpolation=cv2.INTER_AREA) > 95
    y, x = np.nonzero(grid)
    keep = np_rng.random(len(y)) > rng.choice([0, .03, .06])
    y, x = y[keep], x[keep]
    ink = np.zeros((int((grid.shape[0] + 2) * pitch), int((grid.shape[1] + 5) * pitch)), np.float32)
    lean = rng.uniform(0, .3)
    for cy, cx in zip(y, x):
        at = ((cx + 1 + lean * (grid.shape[0] - cy)) * pitch * .9 + np_rng.normal(0, .08 * pitch), (cy + 1) * pitch + np_rng.normal(0, .08 * pitch))
        cv2.circle(ink, (int(at[0] * 16), int(at[1] * 16)), int(pitch * .47 * 16), float(np_rng.uniform(.75, 1)), -1, cv2.LINE_AA, 4)
    return ink


def lay(photo, ink, color, x, y, angle):
    """Prints the ink with its centre at x, y."""
    h, w = ink.shape
    m = cv2.getRotationMatrix2D((w / 2, h / 2), -angle, 1)
    m[:, 2] += [x - w / 2, y - h / 2]
    a = cv2.warpAffine(ink, m, (photo.shape[1], photo.shape[0]))[..., None]
    photo[:] = photo * (1 - a) + np.array(color, np.float32) * a


def metal(rng, np_rng):
    grain = cv2.GaussianBlur(np_rng.normal(0, 1, (H, W)).astype(np.float32), (0, 0), sigmaX=14, sigmaY=.8) * 5
    light = cv2.resize(np_rng.random((4, 5), np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
    base = rng.uniform(.35, .7) + (light - .5) * rng.uniform(.2, .7) + grain * rng.uniform(.01, .05)
    x, y = W / 2 + rng.uniform(-90, 90), H / 2 + rng.uniform(-60, 60)
    away = np.hypot(np.arange(W)[None] - x, np.arange(H)[:, None] - y)
    for r in (560, 640, 800, 880):
        base += np.exp(-((away - r) / 14) ** 2) * rng.uniform(-.2, .3)
    base[away > 960] *= .3
    return np.clip(base, 0, 1.2)[..., None] * np.array([1, rng.uniform(.95, 1), rng.uniform(.88, 1.04)], np.float32), x, y


def finish(photo, rng, np_rng):
    if rng.random() < .4:
        photo = photo * rng.uniform(.25, .6)
    if rng.random() < .4:
        x, y = np.meshgrid(np.arange(W), np.arange(H))
        photo = photo + np.exp(-((x - rng.uniform(0, W)) ** 2 + (y - rng.uniform(0, H)) ** 2) / rng.uniform(120, 420) ** 2)[..., None] * rng.uniform(.3, .9)
    photo = cv2.GaussianBlur(photo.astype(np.float32), (0, 0), rng.uniform(.5, 2.2)) + np_rng.normal(0, rng.uniform(.004, .03), photo.shape)
    return (np.clip(photo, 0, 1) * 255).astype(np.uint8)


def can(seed):
    rng, np_rng = random.Random(seed), np.random.default_rng(seed)
    photo, x, y = metal(rng, np_rng)
    day = draw.date(2024, 1, 1) + draw.timedelta(days=rng.randrange(365 * 6))
    name = draw.MONTHS[day.month - 1]
    text = rng.choice([f"{name} {day.day:02} {day.year}", f"{day.day:02}{name}{day.year}", f"BEST BY {name} {day.day:02} {day.year}", f"{day.day:02} {name} {day.year}"])
    lot = "".join(rng.choice("ABCDEFGHJKLMNPRSTUVWXYZ") for _ in range(rng.randrange(1, 4))) + str(rng.randrange(10, 9999)) + rng.choice(["", " " + rng.choice("ABCEFHK") + rng.choice("KRWY")])
    pitch = rng.uniform(7, 11) if len(text) < 14 else rng.uniform(5.5, 7.5)
    lines = [dots(text, rng, pitch), dots(lot, rng, pitch)]
    sheet = np.zeros((lines[0].shape[0] + lines[1].shape[0], max(line.shape[1] for line in lines)), np.float32)
    sheet[:lines[0].shape[0], :lines[0].shape[1]] = lines[0]
    sheet[lines[0].shape[0]:, :lines[1].shape[1]] = lines[1]
    ink = rng.choice([(.08, .16, .5), (.08, .16, .5), (.62, .1, .13), (.08, .08, .1)])
    angle = rng.uniform(-180, 180)
    if rng.random() < .15:
        other = (.1, .2, .55) if ink[0] > .5 else (.62, .1, .13)
        lay(photo, dots(draw.date_text(rng), rng, pitch), other, x + rng.uniform(-60, 60), y + 330, angle + 90)
    lay(photo, sheet * rng.uniform(.6, 1), ink, x + rng.uniform(-150, 150), y + rng.uniform(-150, 150), angle)
    return finish(photo, rng, np_rng), day.isoformat(), lot


def bag(seed):
    rng, np_rng = random.Random(seed), np.random.default_rng(seed)
    tone = [rng.uniform(.1, .9) for _ in range(3)]
    photo = np.full((H, W, 3), .12, np.float32)
    sheet = Image.new("RGB", (1100, 1650), tuple(int(c * 255) for c in tone))
    pen = ImageDraw.Draw(sheet)
    ink = "white" if sum(tone) < 1.5 else "black"
    words = "STIR COOK SERVE WATER MINUTES SODIUM SUGAR 120 45 GRAMS PROTEIN CUP ENJOY SIMMER 230 POUCH TASTE FRESH".split()
    for y in range(120, 1500, 46):
        if not 700 < y < 860:
            pen.text((70, y), " ".join(rng.choice(words) for _ in range(7)).capitalize(), font=ImageFont.truetype(DEJAVU + "DejaVuSans.ttf", rng.randrange(20, 34)), fill=ink)
    day = draw.date(2024, 1, 1) + draw.timedelta(days=rng.randrange(365 * 6))
    name = draw.MONTHS[day.month - 1]
    date = rng.choice([f"{name} {day.day:02} {day.year}", f"{day.day:02} {name} {day.year}", f"{name}{day.day:02}{day.year % 100:02}"])
    lot = "".join(rng.choice("0123456789") for _ in range(rng.randrange(5, 9)))
    line = rng.choice(["BEST IF USED BY ", "BEST BY ", ""]) + date + " " + lot
    photo_of = np.array(sheet, np.float32) / 255
    stamp = dots(line, rng, rng.uniform(3, 4.2))
    lay(photo_of, stamp, (.05, .05, .08) if sum(tone) > 1 else (.95, .95, .95), 550, 780, rng.uniform(-3, 3))
    m = cv2.getRotationMatrix2D((550, 825), rng.choice([0, 90, -90, 180]) + rng.uniform(-14, 14), 1)
    m[:, 2] += [W / 2 - 550, H / 2 - 825]
    mask = cv2.warpAffine(np.ones(photo_of.shape[:2], np.float32), m, (W, H))[..., None]
    photo = photo * (1 - mask) + cv2.warpAffine(photo_of, m, (W, H)) * mask
    return finish(photo, rng, np_rng), day.isoformat(), lot


if __name__ == "__main__":
    folder, count, first = Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
    folder.mkdir(parents=True, exist_ok=True)
    key = {}
    for i in range(first, first + count):
        for kind, make in (("can", can), ("bag", bag)):
            photo, day, lot = make(i)
            Image.fromarray(photo).save(folder / f"{kind}{i}.jpg", quality=85)
            key[f"{kind}{i}.jpg"] = {"best_by": day, "lot": lot}
    (folder / "key.json").write_text(json.dumps(key, indent=1))
