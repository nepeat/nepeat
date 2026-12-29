"""Puts the photos of all sources into one list, and marks those that look like one that is already in it.

Usage: join.py    reads sources/*/fetched.jsonl, writes sources/all.jsonl
"""
import collections

import numpy as np

from common import ROOT, rows, save

if __name__ == "__main__":
    photos, codes, sums, copies = [], np.zeros(0, np.uint64), {}, collections.Counter()
    # The published sets come first, so that their test photos are never taken for copies of a photo to train on.
    for path in sorted((ROOT / "sources").glob("*/fetched.jsonl"), key=lambda p: p.parent.name != "sets"):
        for photo in rows(path):
            code = np.uint64(int(photo["alike"], 16))
            near = np.nonzero(np.bitwise_count(codes ^ code) <= 5)[0]
            # An even picture looks like every other even one, so the shape has to fit as well.
            twin = sums.get(photo["sha256"]) or next((photos[i]["id"] for i in near if abs(photos[i]["w"] / photos[i]["h"] - photo["w"] / photo["h"]) < .03), None)
            photo["copy_of"] = twin
            copies[photo["source"]] += bool(twin)
            sums[photo["sha256"]] = sums.get(photo["sha256"]) or photo["id"]
            photos.append(photo)
            codes = np.append(codes, code)
    save(ROOT / "sources" / "all.jsonl", photos)
    print(len(photos), "photos,", sum(len(p["lines"]) for p in photos if not p["copy_of"]), "lines, copies", dict(copies), round(sum(p["bytes"] for p in photos if not p["copy_of"]) / 1e9, 2), "GB without them")
