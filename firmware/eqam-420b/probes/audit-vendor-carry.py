#!/usr/bin/env python3
"""Count vendor carry candidates whose programmed masks depend on input C."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re


SITE = re.compile(r"LCCOMB_X(\d+)_Y(\d+)_N(\d+)\.")


def location(feature):
    match = SITE.match(feature)
    if not match:
        raise ValueError(f"invalid logic cell name: {feature}")
    return tuple(int(coordinate) for coordinate in match.groups())


def site_name(site):
    x, y, n = site
    return f"LCCOMB_X{x}_Y{y}_N{n}"


def audit(masks, inputs, bypass, links):
    counts = Counter()
    for site, mask in masks.items():
        if site in bypass or not ((mask ^ (mask >> 4)) & 0x0f0f):
            continue
        counts["candidates"] += 1

        x, y, n = site
        predecessor = (x, y, n - 2) if n else (x, y + 1, 30)
        if links is not None:
            links.write(f"{site_name(predecessor)}.COUT\t{site_name(site)}.CIN\n")
        if n == 0:
            counts["cross-LAB"] += 1
        if predecessor not in masks:
            counts["missing predecessors"] += 1
            continue
        if masks[predecessor] == 0 and predecessor not in inputs:
            counts["default predecessors"] += 1
        if predecessor in bypass:
            counts["bypass-set predecessors"] += 1
            carry_table = masks[predecessor] & 0xff
            if (carry_table & 0xf) != carry_table >> 4:
                counts["ambiguous carry heads"] += 1
    return counts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("features", type=Path, help="generated features.json")
    parser.add_argument("--links", type=Path, help="new directory for per-body candidate TSV files")
    args = parser.parse_args()
    document = json.loads(args.features.read_text("ascii"))
    columns = [
        "candidates", "cross-LAB", "missing predecessors", "default predecessors",
        "bypass-set predecessors", "ambiguous carry heads",
    ]
    print("\t".join(["body", *columns]))
    total = Counter()
    if args.links:
        args.links.mkdir(parents=True)
    for body, body_masks in document["lut_masks"].items():
        masks = {location(feature): int(mask, 16) for feature, mask in body_masks.items()}
        inputs = {location(feature) for feature in document["lut_inputs"][body]}
        bypass = {location(feature) for feature in document["le_controls"][body]
                  if feature.endswith(".CARRY_INPUT_BYPASS")}
        if args.links:
            with (args.links / f"{body}.carry-candidates.tsv").open("x", encoding="ascii") as stream:
                stream.write("candidate_driver\tcandidate_receiver\n")
                counts = audit(masks, inputs, bypass, stream)
        else:
            counts = audit(masks, inputs, bypass, None)
        total.update(counts)
        print("\t".join([body, *(str(counts[column]) for column in columns)]))
    print("\t".join(["total", *(str(total[column]) for column in columns)]))


if __name__ == "__main__":
    main()
