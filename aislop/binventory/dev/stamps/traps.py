"""Draws photos of packages with print that must never give a sure date: days that do not exist, hours, codes and telephone numbers.

Usage: traps.py FOLDER [COUNT]    writes the photos and key.jsonl for score.ts. Every third one has a real date, to see that not everything is refused.
"""
import json
import random
import sys
from datetime import date, timedelta
from pathlib import Path

import cv2
import numpy as np

from draw import MONTHS, dotted, no_date, printed, surface


def trap(rng):
    d, m, y = no_date(rng)
    name, mark = MONTHS[m - 1], rng.choice("./-")
    h, mi = rng.randrange(1, 24), rng.randrange(60)
    return rng.choice([
        f"{y}{mark}{m:02}{mark}{d:02}", f"{d:02}{mark}{m:02}{mark}{y}", f"{d:02} {name} {y}", f"{name} {d:02} {y}", f"EXP {y}{mark}{m:02}{mark}{d:02}",
        f"{rng.randrange(1, 13):02}.{rng.randrange(1, 13):02}. {h:02}:{mi:02} M{rng.randrange(10)}", f"BB {rng.randrange(13, 29)}.{rng.randrange(1, 13):02} {h:02}:{mi:02}",
        f"L{rng.randrange(1000, 9999)} {h:02}:{mi:02}", f"LOT {rng.randrange(10**6, 10**7)}", f"TEL {rng.randrange(20, 80)} {rng.randrange(10, 99)} {rng.randrange(10, 99)} {rng.randrange(10, 99)}",
        f"{rng.randrange(100, 999)}/{rng.randrange(1, 13):02}/{rng.randrange(2024, 2032)}", f"1{rng.randrange(10, 29)}.{rng.randrange(1, 13):02}.{rng.randrange(2024, 2032)}",
    ])


def photo(text, rng):
    np_rng = np.random.default_rng(rng.randrange(1 << 60))
    h, w = 1200, 1600
    ink = dotted(text, rng, np_rng, rng.uniform(4, 9)) if rng.random() < .6 else printed(text, rng, rng.randrange(38, 80))
    if ink.shape[1] > w * .85:
        ink = cv2.resize(ink, None, fx=w * .85 / ink.shape[1], fy=w * .85 / ink.shape[1], interpolation=cv2.INTER_AREA)
    sheet = np.zeros((h, w), np.float32)
    y, x = (h - ink.shape[0]) // 2 + rng.randrange(-200, 200), rng.randrange(20, w - ink.shape[1] - 10)
    sheet[y:y + ink.shape[0], x:x + ink.shape[1]] = ink
    sheet = cv2.warpAffine(sheet, cv2.getRotationMatrix2D((w / 2, h / 2), rng.gauss(0, 6), .9), (w, h))
    back = cv2.resize(surface(rng, np_rng, 300, 400), (w, h), interpolation=cv2.INTER_CUBIC)
    color = np.full(3, .05 if back.mean() > .4 else .95, np.float32)
    im = np.clip(back * (1 - sheet[..., None]) + color * sheet[..., None], 0, 1)
    im = cv2.GaussianBlur(im, (0, 0), rng.uniform(.4, 1.6)) + np_rng.normal(0, rng.uniform(.002, .03), im.shape)
    return (np.clip(im, 0, 1) * 255).astype(np.uint8)


if __name__ == "__main__":
    folder, count = Path(sys.argv[1]), int(sys.argv[2]) if len(sys.argv) > 2 else 300
    folder.mkdir(parents=True, exist_ok=True)
    rng, key = random.Random(283), []
    for n in range(count):
        day = date(2024, 1, 1) + timedelta(days=rng.randrange(365 * 8)) if n % 3 == 0 else None
        text = f"{day.year}.{day.month:02}.{day.day:02}" if day and n % 2 else f"{day.day:02} {MONTHS[day.month - 1]} {day.year}" if day else trap(rng)
        cv2.imwrite(str(folder / f"{n:04}.jpg"), photo(text, rng), [cv2.IMWRITE_JPEG_QUALITY, 88])
        key.append({"file": f"{n:04}.jpg", "days": [str(day)] if day else [], "view": "real" if day else "trap", "kind": "drawn", "print": None, "form": text})
    (folder / "key.jsonl").write_text("".join(json.dumps(row) + "\n" for row in key))
