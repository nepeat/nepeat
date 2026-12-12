"""Contact sheets for visual review. Cat-face proposals are separate from Emma identity scores."""

import argparse
import json
import threading
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

local = threading.local()


def propose(pair, work, cascade):
    row, candidate = pair
    if not hasattr(local, "cascade"):
        local.cascade = cv2.CascadeClassifier(str(cascade))
        if local.cascade.empty():
            raise ValueError(f"unreadable cascade: {cascade}")
    name = candidate["id"]
    image = cv2.imread(str(work / "crops" / (name + ".jpg")), cv2.IMREAD_GRAYSCALE)
    scale = 230 / max(image.shape)
    small = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    faces = local.cascade.detectMultiScale(
        cv2.equalizeHist(small), 1.08, 3, minSize=(27, 27)
    )
    if len(faces) == 0:
        return {"id": name, "rect": None}
    x, y, w, h = max(faces, key=lambda r: r[2])
    pad = 0.30 * w
    face = [
        max(0, int((x - pad) / scale)),
        max(0, int((y - pad) / scale)),
        min(image.shape[1], int((x + w + pad) / scale)),
        min(image.shape[0], int((y + h + pad) / scale)),
    ]
    detail = float(cv2.Laplacian(small[y : y + h, x : x + w], cv2.CV_32F).var())
    quality = candidate["emma"] * min(w / 120, 1) * min(detail / 450, 1)
    face_pixels = image[face[1] : face[3], face[0] : face[2]]
    thumb = cv2.resize(face_pixels, (9, 8), interpolation=cv2.INTER_AREA)
    fingerprint = np.packbits(thumb[:, 1:] > thumb[:, :-1]).tobytes().hex()
    return {
        "id": name,
        "source": row["source"],
        "key": row["key"],
        "rect": face,
        "rank": quality,
        "dhash": fingerprint,
        "gray": int(thumb.mean()),
    }


def sheets(rows, work, output):
    out = work / "review"
    out.mkdir(exist_ok=True)
    for page in range(0, len(rows), 64):
        tile = Image.new("RGB", (1024, 8 * 120), "#282828")
        labels = ImageDraw.Draw(tile)
        for i, row in enumerate(rows[page : page + 64]):
            with Image.open(work / "crops" / (row["id"] + ".jpg")) as im:
                chip = ImageOps.contain(im.crop(row["rect"]), (126, 99))
            x, y = i % 8 * 128, i // 8 * 120
            tile.paste(chip, (x + (128 - chip.width) // 2, y))
            labels.text(
                (x + 4, y + 100), f"{page + i + 1:03d}  {row['id'][:6]}", fill="white"
            )
        tile.save(out / f"{output}-{page // 64 + 1:02d}.jpg", quality=89)


def review_book(work):
    pages = []
    names = {
        "emma_pet": "emma.pet gallery",
        "protect": "indoor camera footage",
        "reaction": "emma reaction clips",
    }
    for source, title in names.items():
        rows = json.loads((work / f"{source}-faces.json").read_text())
        for number in range((len(rows) + 63) // 64):
            with Image.open(
                work / "review" / f"{source}-{number + 1:02d}.jpg"
            ) as sheet:
                page = Image.new("RGB", (sheet.width, sheet.height + 56), "#282828")
                page.paste(sheet, (0, 56))
            heading = f"{title}   /   {64 * number + 1}–{min(64 * (number + 1), len(rows))} of {len(rows)}"
            ImageDraw.Draw(page).text(
                (12, 14), heading, font=ImageFont.load_default(size=22), fill="white"
            )
            pages.append(page)
    if pages:
        pages[0].save(
            work / "face-review.pdf",
            save_all=True,
            append_images=pages[1:],
            resolution=120,
            quality=92,
            title="Emma crop candidates",
        )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--work", type=Path, required=True)
    p.add_argument("--cascade", type=Path)
    p.add_argument(
        "--source", choices=["emma_pet", "protect", "reaction"], required=True
    )
    p.add_argument(
        "--book",
        action="store_true",
        help="assemble the three completed source reviews into one PDF",
    )
    args = p.parse_args()
    if args.cascade is None:
        name = "haarcascade_frontalcatface_extended.xml"
        bundled = getattr(getattr(cv2, "data", None), "haarcascades", None)
        args.cascade = (
            Path(bundled) / name
            if bundled
            else Path(cv2.samples.findFile("haarcascades/" + name))
        )
    cv2.setNumThreads(1)
    cache = args.work / f"{args.source}-proposals.jsonl"
    completed = {}
    if cache.exists():
        completed = {r["id"]: r for line in cache.open() if (r := json.loads(line))}
    pairs = []
    for line in (args.work / "samples.jsonl").open():
        r = json.loads(line)
        if r["source"] == args.source:
            pairs.extend((r, c) for c in r["candidates"] if c["id"] not in completed)
    detect = partial(propose, work=args.work, cascade=args.cascade)
    with ThreadPoolExecutor(8) as pool, cache.open("a") as log:
        for result in pool.map(detect, pairs, buffersize=64):
            completed[result["id"]] = result
            log.write(json.dumps(result) + "\n")
    ranked = sorted(
        (r for r in completed.values() if r["rect"]), key=lambda r: -r["rank"]
    )
    # Spread camera events across pages, then suppress near-identical frontal proposals.
    seen = Counter()

    def round_number(r):
        group = r["key"].rsplit("/", 1)[0] if args.source != "emma_pet" else r["key"]
        order = seen[group]
        seen[group] += 1
        return order

    buckets = defaultdict(list)
    distinct = []
    for r in sorted(ranked, key=round_number):
        code = int(r["dhash"], 16)
        bands = [(shift, (code >> shift) & 0xFFFF) for shift in range(0, 64, 16)]
        if any(
            (code ^ other).bit_count() <= 3 and abs(r["gray"] - gray) <= 12
            for band in bands
            for other, gray in buckets[band]
        ):
            continue
        distinct.append(r)
        for band in bands:
            buckets[band].append((code, r["gray"]))
    (args.work / f"{args.source}-faces.json").write_text(json.dumps(distinct))
    sheets(distinct, args.work, args.source)
    if args.book:
        review_book(args.work)
    print(
        f"{args.source}: {len(distinct)} review tiles, {len(ranked)} frontal proposals, {len(completed)} identity-positive crops"
    )
