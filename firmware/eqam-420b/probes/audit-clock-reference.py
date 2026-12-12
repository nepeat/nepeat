#!/usr/bin/env python3
"""Compare corroborated clock selections with the fitted RCF clock routes."""

import argparse
from collections import defaultdict
import csv
from hashlib import sha256
from pathlib import Path
import re
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from cram_routes import bit_conditions, clock_paths, wire_names
from epcs_codec import require

REF_TYPES = {"GLOBAL_CLK_H": "292", "GLOBAL_CLK_V": "293", "SCLK_TO_ROWCLK_BUF": "659"}
REF_CLOCK = re.compile(rf"({'|'.join(REF_TYPES)}):(X\d+Y\d+S\d+I\d+);")


def from_rcf(path):
    expected = set()
    fixed = set()
    source = None
    for line in path.read_text().splitlines():
        match = REF_CLOCK.fullmatch(line.strip())
        if match is None:
            source = None
            continue
        role, coordinates = match.groups()
        wire = f"{REF_TYPES[role]}:{coordinates}"
        if role == "GLOBAL_CLK_V":
            require(source and source.startswith("292:"), f"{path}: unexpected vertical clock")
            expected.add((source, wire))
        elif role == "SCLK_TO_ROWCLK_BUF" and source and source.startswith("293:"):
            fixed.add((source, wire))
        source = wire
    return expected, fixed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("nodes", type=Path)
    parser.add_argument("fixed", type=Path)
    parser.add_argument("candidates", type=Path, help="scan-route-selectors output for the references")
    parser.add_argument("fits", type=Path, nargs="+", help="build directories named as in candidate TSV")
    args = parser.parse_args()
    states = defaultdict(lambda: ([], []))
    with args.candidates.open() as source:
        for row in csv.DictReader(source, delimiter="\t"):
            sides = states[row["image"]]
            side = 0 if row["classification"] == "high" else 1
            sides[side].append((int(row["source"]), int(row["destination"]),
                                bit_conditions(row["requirements"], ",")))
    for fit in args.fits:
        high, low = states[fit.name]
        ids = {n for src, dst, _ in high + low for n in (src, dst)}
        names = wire_names(args.nodes, ids, {})
        edges, links = clock_paths(high, low, names, args.fixed)
        actual = {(names[src].split(":", 1)[1], names[dst].split(":", 1)[1])
                  for src, dst, _ in edges}
        path = fit / "top.rcf"
        expected, expected_links = from_rcf(path)
        require(actual == expected, f"{fit}: expected {expected}, got {actual}")
        actual_links = {(names[src].split(":", 1)[1], names[dst].split(":", 1)[1])
                        for src, dst in links}
        require(actual_links == expected_links,
                f"{fit}: expected fixed edges {expected_links}, got {actual_links}")
        print(f"{fit.name}: all {len(expected)} clock selectors and {len(links)} fixed row links match")
        for src, dst, bits in edges:
            require(len(bits) == 1 and not any(bits.values()), f"{fit}: invalid low selector")
            print(f"  {names[src]} -> {names[dst]} address {next(iter(bits))}")
        print(f"  SHA-256 RCF {sha256(path.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()

