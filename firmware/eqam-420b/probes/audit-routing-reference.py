#!/usr/bin/env python3
"""Check named fitted routes against the exported EP3C25/EP4CE22 DDB graph."""

import argparse
import csv
from pathlib import Path
import re
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from cram_address import CRAM_ROWS, read_sof_cram
from epcs_codec import GEOMETRIES, require


WIRE_TYPES = {
    "LE_BUFFER": 45,
    "R4": 264,
    "R24": 268,
    "C4": 269,
    "C16": 275,
    "LOCAL_INTERCONNECT": 276,
    "IO_DATAIN": 301,
}
WIRE = re.compile(r"([A-Z_0-9]+):X(\d+)Y(\d+)S(\d+)I(\d+);")
SIGNAL = re.compile(r"signal_name = (\S+) \{")


def read_routes(path):
    routes = {}
    signal = None
    omitted = 0
    for line in path.read_text().splitlines():
        line = line.strip()
        if match := SIGNAL.fullmatch(line):
            signal = match[1]
        elif line == "}":
            signal = None
        elif signal and (match := WIRE.fullmatch(line)):
            wire, *coordinates = match.groups()
            if wire == "BLOCK_INPUT_MUX":
                omitted += 1
                continue
            require(wire in WIRE_TYPES, f"unrecognized wire at {signal}: {wire}")
            address = (WIRE_TYPES[wire], *(int(component) for component in coordinates))
            routes.setdefault(signal, []).append(address)
    require(len(routes) == 5, "expected the single-LUT probe's five fitted paths")
    return routes, omitted


def route_nodes(path, routes):
    addresses = {address for route in routes.values() for address in route}
    nodes = {}
    with path.open() as source:
        for row in csv.DictReader(source):
            address = tuple(int(row[key]) for key in ("element_enum", "x", "y", "z", "index"))
            if address in addresses:
                require(address not in nodes, f"ambiguous DDB wire address {address}")
                nodes[address] = int(row["node"])
    require(set(nodes) == addresses, "some reference wires are absent from the DDB export")
    return {signal: [nodes[address] for address in route] for signal, route in routes.items()}


def matches(cram, bit_count, conditions):
    if not conditions:
        return None
    expected_bits = []
    for condition in conditions.split():
        match = re.fullmatch(r"(-?\d+)(e|eh)?", condition)
        if not match:
            return None
        address = int(match[1])
        if not 0 <= address < bit_count:
            return None
        expected_bits.append((address, int(match[2] != "e")))
    return all((cram[address // 8] >> (address % 8) & 1) == expected
               for address, expected in expected_bits)


def audit(export, fit):
    geometry = GEOMETRIES["chain-5-8"]
    bit_count = CRAM_ROWS[geometry.pitch] * geometry.fabric_frames
    cram = read_sof_cram(fit / "output_files/top.sof", bit_count)
    routes, omitted = read_routes(fit / "top.rcf")
    nodes = route_nodes(export / "nodes.csv", routes)
    chosen = {(src, dst): name for name, path in nodes.items() for src, dst in zip(path, path[1:])}
    destinations = {dst for _, dst in chosen}
    checked = set()
    other_matches = 0
    unclassified = 0
    with (export / "edges.csv").open() as source:
        next(source)
        for line in source:
            dst, src, _, _, conditions = line.strip().split(",", 4)
            dst, src = int(dst), int(src)
            if dst not in destinations:
                continue
            edge = (src, dst)
            result = matches(cram, bit_count, conditions)
            if edge in chosen:
                require(result is True, f"{fit}: invalid CRAM for {chosen[edge]} edge {edge}")
                checked.add(edge)
            elif result is True:
                other_matches += 1
            elif result is None:
                unclassified += 1
    require(checked == set(chosen), "some RCF edges are absent from the DDB export")
    print(f"{fit.parent.name}: {len(routes)} fitted paths, {len(checked)} edges match CRAM")
    print(f"  {omitted} block input mux entry left outside the wire graph")
    print(f"  other incoming edges: {other_matches} match CRAM, {unclassified} unclassified")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path, help="directory from ddb export")
    parser.add_argument("fits", type=Path, nargs="+", help="locked baselines from build-lut-reference.sh")
    args = parser.parse_args()
    for fit in args.fits:
        audit(args.export, fit)


if __name__ == "__main__":
    main()

