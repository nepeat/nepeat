"""Gets the picked photos from the published copy on AWS, checks them and cuts their dates out.

Usage: fetch.py [RATE]    reads sources/off/picked.jsonl, writes photos/off/, lines/off/ and sources/off/fetched.jsonl
"""
import asyncio
import hashlib
import io
import math
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import aiohttp
import cv2
import numpy as np
from PIL import Image, ImageOps

from common import AGENT, ROOT, rows, save

BUCKET = "https://openfoodfacts-images.s3.eu-west-3.amazonaws.com/"
HOME = ROOT / "sources" / "off"


def look_alike(gray):
    """64 bits that stay nearly the same when a photo is made smaller or saved again."""
    small = cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    low = cv2.dct(small)[:8, :8].flatten()
    return f"{int(''.join('1' if v > np.median(low[1:]) else '0' for v in low), 2):016x}"


def upright(raw, w, h):
    """The photo as the OCR service saw it, so that its boxes fit."""
    im = Image.open(io.BytesIO(raw))
    turned = ImageOps.exif_transpose(im)
    im = turned if turned.size == (w, h) else im
    return cv2.cvtColor(np.asarray(im.convert("RGB")), cv2.COLOR_RGB2BGR) if im.size == (w, h) else None


def frame(date, is_alone=False):
    """The line of print that the date stands in, or the date alone: middle, size and angle."""
    own = [np.float32(c) for _, c in date["date_boxes"] if len(c) == 4]
    first, last = own[0], own[-1]
    along = (first[1] - first[0]) + (first[2] - first[3]) if len(own) == 1 else (last[1] + last[2]) - (first[0] + first[3])
    angle = math.atan2(along[1], along[0])
    turn = np.float32([[math.cos(angle), -math.sin(angle)], [math.sin(angle), math.cos(angle)]])
    boxes = [c @ turn for c in own]
    left, right = min(b[:, 0].min() for b in boxes), max(b[:, 0].max() for b in boxes)
    top, bottom = np.median([b[:2, 1].mean() for b in boxes]), np.median([b[2:, 1].mean() for b in boxes])
    tall = bottom - top
    others = sorted((c for c in (np.float32(c) @ turn for _, c in date["row_boxes"] if len(c) == 4)), key=lambda b: b[:, 0].min())
    for box in [] if is_alone else others + others[::-1]:
        a, b, up, down = box[:, 0].min(), box[:, 0].max(), box[:2, 1].mean(), box[2:, 1].mean()
        if abs((up + down) / 2 - (top + bottom) / 2) < .35 * tall and .5 * tall < down - up < 1.7 * tall and a < right + 2 * tall and b > left - 2 * tall and max(b, right) - min(a, left) < 28 * tall:
            left, right = min(a, left), max(b, right)
    middle = turn @ np.float32([(left + right) / 2, (top + bottom) / 2])
    return [round(float(v), 4) for v in (*middle, right - left, tall, angle)]


def cut(im, place, side=.35, over=.22):
    x, y, w, h, angle = place
    w, h = w + 2 * side * h, h * (1 + 2 * over)
    c, s = math.cos(angle), math.sin(angle)
    corners = np.float32([[x + u * w / 2 * c - v * h / 2 * s, y + u * w / 2 * s + v * h / 2 * c] for u, v in ((-1, -1), (1, -1), (-1, 1))])
    size = max(8, round(w)), max(8, round(h))
    return cv2.warpAffine(im, cv2.getAffineTransform(corners, np.float32([[0, 0], [size[0], 0], [0, size[1]]])), size, flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)


def work(row, raw):
    try:
        im = upright(raw, row["w"], row["h"])
    except (OSError, SyntaxError, ValueError):
        return None
    if im is None:
        return None
    name = f"{row['code']}-{row['id']}"
    (ROOT / "photos" / "off" / f"{name}.jpg").write_bytes(raw)
    lines = []
    for i, date in enumerate(row["dates"]):
        place = frame(date)
        if place[3] < 10:
            continue
        file = f"lines/off/{name}-{i}.png"
        cv2.imwrite(str(ROOT / file), cut(im, place))
        # Only when its words are the date and nothing else, the date can be cut out alone.
        is_alone = "".join(w for w, _ in date["date_boxes"]).replace(" ", "") == date["text"].replace(" ", "")
        lines.append({"file": file, "frame": place, "date_frame": frame(date, True) if is_alone else None, "ocr": date["row"], "ocr_date": date["text"], "days": date["days"], "near": date["near"]})
    if not lines:
        return None
    gray = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    return {"id": f"off/{name}", "file": f"photos/off/{name}.jpg", "source": "Open Food Facts", "address": BUCKET + row["key"] + ".jpg", "page": f"https://world.openfoodfacts.org/product/{row['code']}",
            "author": row["author"], "license": "CC BY-SA 3.0", "license_address": "https://creativecommons.org/licenses/by-sa/3.0/", "product": row["code"], "uploaded": row["uploaded"], "typed": row["typed"],
            "sha256": hashlib.sha256(raw).hexdigest(), "alike": look_alike(gray), "bytes": len(raw), "w": row["w"], "h": row["h"], "guess": row["kind"], "view": row["view"], "locale": row["locale"],
            "countries": row["countries"], "lines": lines}


async def main(rate):
    for folder in ("photos/off", "lines/off"):
        (ROOT / folder).mkdir(parents=True, exist_ok=True)
    done = rows(HOME / "fetched.jsonl")
    known = {row["id"] for row in done}
    todo = [row for row in rows(HOME / "picked.jsonl") if f"off/{row['code']}-{row['id']}" not in known]
    lost, began, loop = 0, time.time(), asyncio.get_running_loop()
    with ProcessPoolExecutor(6) as pool:
        async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=24), headers={"User-Agent": AGENT}, timeout=aiohttp.ClientTimeout(total=180)) as web:
            async def one(row):
                for attempt in range(4):
                    try:
                        async with web.get(BUCKET + row["key"] + ".jpg") as answer:
                            if answer.status in (403, 404):
                                return None
                            answer.raise_for_status()
                            raw = await answer.read()
                        return await loop.run_in_executor(pool, work, row, raw)
                    except (aiohttp.ClientError, asyncio.TimeoutError):
                        await asyncio.sleep(2 ** attempt)
                return None

            size = 200
            for start in range(0, len(todo), size):
                tick = time.time()
                got = await asyncio.gather(*map(one, todo[start:start + size]))
                done += [row for row in got if row]
                lost += sum(row is None for row in got)
                save(HOME / "fetched.jsonl", done)
                print(len(done), "photos", round(sum(r["bytes"] for r in done) / 1e9, 2), "GB", lost, "lost", round(time.time() - began), "s", flush=True)
                await asyncio.sleep(max(0, size / rate - (time.time() - tick)))


if __name__ == "__main__":
    asyncio.run(main(float(sys.argv[1]) if len(sys.argv) > 1 else 40))
