#!/usr/bin/env python3
"""Validate the LAB layout and fitted masks against independent builds."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from cram_address import CRAM_ROWS, read_sof_cram
from cram_features import load_layouts
from epcs_codec import GEOMETRIES, require

BODY = "chain-5-8"
MASK = re.compile(r"\.lut_mask\(16'h([0-9a-f]+)\).*?\s+(lut\w+)")
PLACEMENT = re.compile(r"LCCOMB_X(\d+)_Y(\d+)_N(\d+) -to (lut\w+)")
INPUT = re.compile(r"dest = \( (lut\w+), DATA([A-D]) \), route_port = DATA([A-D]);")


def read_labs(path):
    labs = {}
    coordinates = []
    settings = bytearray()
    with path.open(encoding="latin-1") as stream:
        for line in stream:
            if line.startswith("@") and line.rstrip().endswith(": ASM_LAB_BITS"):
                if settings:
                    labs[tuple(coordinates)] = bytes(settings)
                coordinates = []
                settings = bytearray()
            elif line.rstrip().endswith(("ptr.m_x", "ptr.m_y")):
                coordinates.append(int(line.split()[0], 16))
            elif "ptr.m_settings[" in line:
                settings.append(int(line.split()[0], 16))
    if settings:
        labs[tuple(coordinates)] = bytes(settings)
    return labs


def check_masks(fit, tiles, layout):
    masks = {name: int(mask, 16) for mask, name in MASK.findall((fit / "top.v").read_text())}
    placements = {name: (int(x), int(y), site)
                  for x, y, site, name in PLACEMENT.findall((fit / "top.qsf").read_text())}
    require(masks and masks.keys() == placements.keys(), f"{fit}: incomplete LUT placements")
    ports = defaultdict(dict)
    for name, logical, physical in INPUT.findall((fit / "top.rcf").read_text()):
        require(logical not in ports[name], f"{fit}: repeated fitted input {name} {logical}")
        ports[name][logical] = "ABCD".index(physical)

    for name, (x, y, site) in placements.items():
        order = ports[name]
        require(set(order) == set("ABCD") and set(order.values()) == set(range(4)),
                f"{fit}: invalid fitted input order for {name}")
        lut_bits = layout["lut_sites"][site]
        lab = int.from_bytes(tiles[x, y], "little")
        result = 0
        for logical in range(16):
            physical = sum((logical >> index & 1) << order[port]
                           for index, port in enumerate("ABCD"))
            result |= (lab >> lut_bits[physical] & 1) << logical
        require(result == masks[name], f"{fit}: recovered {name} mask differs")
    return len(masks)


def audit(fit, layout, geometry, verify_masks):
    frames = geometry.fabric_frames
    row_count = CRAM_ROWS[geometry.pitch]
    sof = fit / "output_files/top.sof"
    cram = int.from_bytes(read_sof_cram(sof, row_count * frames), "little")
    row_mask = (1 << frames) - 1
    rows = [(cram >> (row * frames)) & row_mask for row in range(row_count)]
    tiles = read_labs(fit / "db/top.asm_labs.ddb.dmp")
    width = layout["lab_width"]
    height = layout["lab_height"]
    tile_row_mask = (1 << width) - 1
    tile_count = 0
    for x, (column, ranges) in layout["lab_columns"].items():
        for first, last in ranges:
            for y in range(first, last + 1):
                raw = tiles[int(x), y]
                tile_count += 1
                row_start = layout["lab_row_anchor"] - height * y
                require(0 <= row_start <= row_count - height and 0 <= column <= frames - width,
                        f"{fit}: LAB ({x},{y}) extends outside CRAM")
                expect = int.from_bytes(raw, "little")
                for dy, row in enumerate(rows[row_start:row_start + height]):
                    section = (row >> column) & tile_row_mask
                    require(section == (expect >> (dy * width)) & tile_row_mask,
                            f"{fit}: LAB ({x},{y}) row {dy} differs")
    require(tile_count == len(tiles), f"{fit}: published LAB coverage differs")
    checked = f"{tile_count:,} LABs, {tile_count * width * height:,} bits match"
    if verify_masks:
        masks = check_masks(fit, tiles, layout)
        checked += f", {masks} RTL masks match"
    print(f"{fit.name}: {checked}")
    print(f"  SHA-256 {sha256(sof.read_bytes()).hexdigest()}  top.sof")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fits", type=Path, nargs="+", help="reference build dirs with SOF, RCF and LAB dump")
    parser.add_argument("--body", choices=GEOMETRIES, default=BODY)
    parser.add_argument("--grid", type=Path, help="validate only the geometry from derive-lab-grid.py")
    args = parser.parse_args()
    if args.grid:
        grid = json.loads(args.grid.read_text("ascii"))
        layout = {
            "lab_width": 35,
            "lab_height": 70,
            "lab_row_anchor": grid["row_anchor"],
            "lab_columns": {x: (column, [(y, y) for y in grid["ys"][x]])
                            for x, column in grid["cols"].items()},
        }
    else:
        layout = load_layouts()[args.body]
    for fit in args.fits:
        audit(fit, layout, GEOMETRIES[args.body], verify_masks=args.grid is None)


if __name__ == "__main__":
    main()

