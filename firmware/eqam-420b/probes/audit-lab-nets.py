#!/usr/bin/env python3
"""Compare decoded LAB signal drivers and data-pin attachments with fitted RCF."""

import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cram_address import CRAM_ROWS, read_sof_cram
from cram_features import load_controls, load_input_selectors, load_layouts
from cram_nets import LAB_LINE, LE_BUFFER, WIRE, group_nets
from cram_routes import bit_conditions, unambiguous_edges, wire_names
from epcs_codec import GEOMETRIES, require


PLACEMENT = re.compile(r"^set_location_assignment ((?:LCCOMB|FF)_X\d+_Y\d+_N\d+) -to (\S+)$", re.M)
RESOURCE = re.compile(r"(?:(?:label = ([^,]+), )?([A-Z_0-9]+:X\d+Y\d+S\d+I\d+));")
DESTINATION = re.compile(r"dest = \( (\S+), (DATA[A-D]) \)(?:, route_port = (DATA[A-D]))?;")


def read_fit(fit):
    placements = {name: physical for physical, name in PLACEMENT.findall((fit / "top.qsf").read_text())}
    pin_drivers = {}
    outputs = {}
    signal = root = current = None
    branches = {}
    rcf = (fit / "top.rcf").read_bytes()
    for row in rcf.decode("ascii").splitlines():
        row = row.strip()
        if row.startswith("signal_name = "):
            signal = row.removeprefix("signal_name = ").removesuffix(" {")
            root = current = None
            branches.clear()
        elif row == "}":
            signal = None
        elif signal and (resource := RESOURCE.fullmatch(row)):
            label, current = resource.groups()
            root = root or current
            if label:
                branches[label] = current
            if current.startswith("LE_BUFFER:") and signal in placements:
                site = placements[signal]
                outputs[current] = site + (".Q" if site.startswith("FF_") else ".COMBOUT")
        elif signal and row.startswith("branch_point = "):
            current = branches[row.removeprefix("branch_point = ").removesuffix(";")]
        elif signal and (dest := DESTINATION.fullmatch(row)):
            node, logical_port, physical_port = dest.groups()
            site = placements.get(node, "")
            if not site.startswith("LCCOMB_"):
                continue
            require(current and current.startswith(("LOCAL_INTERCONNECT:", "LOCAL_LINE:")),
                    f"{fit}: missing fitted terminal LAB wire for {node}")
            if driver := placements.get(signal):
                driver += ".Q" if driver.startswith("FF_") else ".COMBOUT"
            else:
                require(root and root.startswith("IO_DATAIN:"), f"{fit}: unclassified fitted root {root}")
                driver = root
            pin = f"{site}.{physical_port or logical_port}"
            require(pin not in pin_drivers, f"{fit}: duplicate fitted sink {pin}")
            pin_drivers[pin] = driver, current
    require(pin_drivers and outputs, f"{fit}: no placed LUT sinks or drivers")
    return pin_drivers, outputs, sha256(rcf).hexdigest()


def lab_features(cram, layout, columns):
    selectors = load_input_selectors(layout)
    controls = load_controls(layout, selectors)
    width, height = layout["lab_width"], layout["lab_height"]

    def positions(offsets):
        return [(offset // width) * columns + offset % width for offset in offsets]

    by_input = [(suffix, positions(a), positions(b), codes) for suffix, (a, b), codes, _ in selectors]
    by_control = [(suffix, positions([offset])[0]) for suffix, offset in controls]
    inputs, asserted = {}, set()
    for x, (column, ranges) in layout["lab_columns"].items():
        for lo, hi in ranges:
            for y in range(lo, hi + 1):
                base = (layout["lab_row_anchor"] - y * height) * columns + column
                prefix = f"LCCOMB_X{x}_Y{y}"

                def read(offset):
                    address = base + offset
                    return (cram[address // 8] >> (address % 8)) & 1

                for suffix, a, b, codes in by_input:
                    key = (sum(read(bit) << i for i, bit in enumerate(a)),
                           sum(read(bit) << i for i, bit in enumerate(b)))
                    if key != (0, 0):
                        inputs[prefix + suffix] = codes[key]
                asserted.update(prefix + suffix for suffix, offset in by_control if read(offset))
    return inputs, asserted


def route_candidates(path, nodes):
    fits = defaultdict(list)
    with path.open() as stream:
        for row in csv.DictReader(stream, delimiter="\t"):
            if row["classification"] == "high":
                fits[row["image"]].append((int(row["source"]), int(row["destination"]),
                                            bit_conditions(row["requirements"], ",")))
    ids = {node for edges in fits.values() for src, dst, _ in edges for node in (src, dst)}
    names = wire_names(nodes, ids, {LE_BUFFER: "LE_BUFFER", LAB_LINE: "LAB_LINE", 301: "IO_DATAIN"})
    return fits, names


def audit(fits, candidates, nodes, body):
    layout = load_layouts()[body]
    geometry = GEOMETRIES[body]
    matches, names = route_candidates(candidates, nodes)
    for name, fit in fits.items():
        expected, outputs, digest = read_fit(fit)
        cram = fit_cram(fit, geometry)
        inputs, controls = lab_features(cram, layout, geometry.fabric_frames)
        arcs = [(names[src], names[dst], "") for src, dst, _ in
                unambiguous_edges(matches[name], layout, geometry)]
        arc_groups, sink_groups = group_nets(arcs, inputs, controls)
        actual = {pin: (driver.replace("IO_DATAIN:301:", "IO_DATAIN:"), wire)
                  for driver, sinks in sink_groups.items() for wire, pin in sinks}
        for pin in expected.keys() | actual.keys():
            require(expected.get(pin) == actual.get(pin),
                    f"{fit}: {pin} expected {expected.get(pin)}, got {actual.get(pin)}")
        decoded_outputs = {}
        for driver, edges in arc_groups.items():
            for source, _, _ in edges:
                if int(WIRE.fullmatch(source)[2]) == LE_BUFFER:
                    decoded_outputs[source.replace("LE_BUFFER:45:", "LE_BUFFER:")] = driver
        require(decoded_outputs == outputs, f"{fit}: fitted LE buffer drivers differ")
        driver_counts = Counter(driver.split("_X")[0].split(":")[0] for driver, _ in actual.values())
        print(f"{name}: {len(actual)} DATA connections {dict(sorted(driver_counts.items()))}, "
              f"{len(outputs)} LE buffer drivers match; RCF SHA-256 {digest}")


def fit_cram(fit, geometry):
    return read_sof_cram(fit / "output_files/top.sof", CRAM_ROWS[geometry.pitch] * geometry.fabric_frames)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("body", choices=GEOMETRIES)
    parser.add_argument("fits", nargs="+", metavar="NAME=DIRECTORY")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--flat-output", type=Path)
    mode.add_argument("--candidates", type=Path)
    parser.add_argument("--nodes", type=Path)
    args = parser.parse_args()
    try:
        fits = {}
        for spec in args.fits:
            name, _, path = spec.partition("=")
            require(re.fullmatch("[A-Za-z0-9_-]+", name) and path and name not in fits,
                    f"invalid or duplicate fit {spec}")
            fits[name] = Path(path)
        if args.flat_output:
            args.flat_output.mkdir(parents=True, exist_ok=True)
            for name, fit in fits.items():
                (args.flat_output / f"{name}.cram").write_bytes(fit_cram(fit, GEOMETRIES[args.body]))
        else:
            require(args.nodes, "audit requires --nodes")
            audit(fits, args.candidates, args.nodes, args.body)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
