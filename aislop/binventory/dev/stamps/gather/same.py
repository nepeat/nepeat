"""Finds photos that are a part of another one, or the same one again under another product: their lines look alike, dot by dot.

Usage: same.py    reads sources/all.jsonl, writes sources/same.jsonl. Run it before merge.py.
"""
import collections
import hashlib
import itertools
import re
from concurrent.futures import ProcessPoolExecutor

import cv2

from common import ROOT, rows, save

ALIKE, NEAR = .9, .8


def small(file):
    im = cv2.imread(str(ROOT / file), cv2.IMREAD_GRAYSCALE)
    return cv2.GaussianBlur(cv2.resize(im, (max(24, round(im.shape[1] * 40 / im.shape[0])), 40), interpolation=cv2.INTER_AREA), (0, 0), .7)


def compare(lines):
    """Every two lines of different photos with the same text, and how much they look alike."""
    pictures, out = [(photo, small(file)) for photo, file in lines], []
    for (a, one), (b, two) in itertools.combinations(pictures, 2):
        if a == b or abs(one.shape[1] / two.shape[1] - 1) > .15:
            continue
        two = cv2.resize(two, one.shape[::-1])
        out.append((a, b, float(cv2.matchTemplate(one, two[4:-4, 8:-8], cv2.TM_CCOEFF_NORMED).max())))
    return out


if __name__ == "__main__":
    photos = {photo["id"]: photo for photo in rows(ROOT / "sources" / "all.jsonl") if not photo["copy_of"]}
    groups = collections.defaultdict(list)
    for photo in photos.values():
        for line in photo["lines"]:
            text = re.sub(r"\W", "", line.get("ocr") or "").upper()
            if len(text) >= 5:
                groups[text].append((photo["id"], line["file"]))
    with ProcessPoolExecutor(12) as pool:
        pairs = [pair for part in pool.map(compare, [lines for lines in groups.values() if len(lines) > 1], chunksize=16) for pair in part]
    root = {}

    def first(name):
        while name in root:
            name = root[name]
        return name

    def rank(name):
        """Which one stays: that of a test photo first, then the larger one."""
        photo = photos[name]
        share = int(hashlib.sha256(photo["product"].encode()).hexdigest(), 16) % 60
        return photo.get("split") == "test", share % 10 == 0, share % 12 == 1, photo["w"] * photo["h"], name

    for a, b, alike in pairs:
        a, b = first(a), first(b)
        if alike >= ALIKE and a != b:
            stay, go = (a, b) if rank(a) > rank(b) else (b, a)
            root[go] = stay
    held = {name for name in photos if any(rank(name)[:3])}
    near = {(b if a in held else a) for a, b, alike in pairs if alike >= NEAR and (a in held) != (b in held)} - set(root)
    save(ROOT / "sources" / "same.jsonl", [{"id": name, "copy_of": first(name)} for name in root] + [{"id": name, "copy_of": None} for name in sorted(near)])
    save(ROOT / "sources" / "same-pairs.jsonl", [{"a": a, "b": b, "alike": round(alike, 4)} for a, b, alike in sorted(pairs, key=lambda pair: -pair[2]) if alike > .6])
    print(len(pairs), "pairs with the same text,", len(root), "photos are the same as another,", len(near), "show a package of a test photo")
