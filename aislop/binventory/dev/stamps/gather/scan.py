"""Reads the OCR results that Open Food Facts publishes on AWS and keeps the photos whose text holds a date.

Usage: scan.py KEYS OUT PART PARTS [RATE]     KEYS has one data/.../N.json.gz on each line. PART of PARTS is this process's share.
Nothing of a photo without a date is kept. OUT/PART.done holds how many keys are done, to go on from.
"""
import asyncio
import gzip
import json
import sys
import time
from pathlib import Path

import aiohttp
import orjson

from dates import find

BUCKET = "https://openfoodfacts-images.s3.eu-west-3.amazonaws.com/"
AGENT = "binventory-expiration-dataset/1.0 (+https://github.com/nepeat/nepeat)"


def corners(shape):
    return [[p.get("x", 0), p.get("y", 0)] for p in shape["vertices"]]


def look(key, raw):
    """The dates of one OCR result with the boxes of their words, or None."""
    try:
        answer = orjson.loads(gzip.decompress(raw))["responses"][0]
        words = answer["textAnnotations"]
        text = words[0]["description"]
    except (KeyError, IndexError, TypeError, orjson.JSONDecodeError, OSError):
        return None
    hits = find(text)
    if not hits:
        return None
    places, at = [], 0
    for word in words[1:]:
        start = text.find(word["description"], at, at + 200)
        if start < 0:
            continue
        at = start + len(word["description"])
        places.append((start, at, word["description"], corners(word["boundingPoly"])))
    out = []
    for start, end, kind, possible, near in hits[:12]:
        left, right = text.rfind("\n", 0, start) + 1, text.find("\n", end)
        right = len(text) if right < 0 else right
        before = text.rfind("\n", 0, max(0, left - 1)) + 1
        out.append({"text": text[start:end], "kind": kind, "days": possible, "near": near, "row": text[left:right][:200], "above": text[before:max(before, left - 1)][:120],
                    "date_boxes": [[w, c] for a, b, w, c in places if a < end and b > start],
                    "row_boxes": [[w, c] for a, b, w, c in places if a < right and b > left][:40]})
    page = (answer.get("fullTextAnnotation", {}).get("pages") or [{}])[0]
    return {"key": key[:-8], "w": page.get("width"), "h": page.get("height"), "words": len(words) - 1, "locale": words[0].get("locale"),
            "labels": [l["description"] for l in answer.get("labelAnnotations", [])], "dates": out}


async def main(keys, folder, part, parts, rate):
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    mine = [k for i, k in enumerate(open(keys)) if i % parts == part]
    mark = folder / f"{part}.done"
    first = int(mark.read_text()) if mark.exists() else 0
    count = {"read": 0, "kept": 0, "failed": 0, "bytes": 0}
    began = time.time()
    out = open(folder / f"{part}.jsonl", "a")
    async with aiohttp.ClientSession(connector=aiohttp.TCPConnector(limit=48), headers={"User-Agent": AGENT}, timeout=aiohttp.ClientTimeout(total=60)) as web:
        async def one(key):
            for attempt in range(4):
                try:
                    async with web.get(BUCKET + key) as answer:
                        if answer.status in (403, 404):
                            return None
                        answer.raise_for_status()
                        raw = await answer.read()
                    count["bytes"] += len(raw)
                    return look(key, raw)
                except (aiohttp.ClientError, asyncio.TimeoutError):
                    await asyncio.sleep(2 ** attempt)
            count["failed"] += 1
            return None

        size = 480
        for start in range(first, len(mine), size):
            tick = time.time()
            for found in await asyncio.gather(*(one(k.strip()) for k in mine[start:start + size])):
                count["read"] += 1
                if found:
                    count["kept"] += 1
                    out.write(json.dumps(found, ensure_ascii=False) + "\n")
            out.flush()
            mark.write_text(str(start + size))
            if start // size % 20 == 0:
                print(part, start + size, len(mine), count, round(count["read"] / (time.time() - began)), "/s", flush=True)
            await asyncio.sleep(max(0, size / rate - (time.time() - tick)))
    print(part, "finished", count, flush=True)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), float(sys.argv[5]) if len(sys.argv) > 5 else 100))
