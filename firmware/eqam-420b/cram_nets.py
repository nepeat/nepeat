#!/usr/bin/env python3
"""Group selected Cyclone routes and LAB inputs by their physical driver."""

import argparse
from collections import defaultdict
from itertools import zip_longest
import json
from pathlib import Path
import re
from shutil import copytree
from tempfile import TemporaryDirectory

from cram_features import FEATURE_VALUES, FEATURE_VERSION
from cram_routes import (
    CLOCK_LINK, CLOCK_SINKS, EDGE, FIXED_CLOCKS, GLOBAL_CLK_H, GLOBAL_CLK_V, ROUTE_HEADER,
    ROW_CLOCK, kind, read_route_listing, verify_source,
)
from epcs_codec import GEOMETRIES, require


LE_BUFFER = 45
LAB_LINE = 276
WIRE = re.compile(r"([A-Za-z0-9_]+):([0-9]+):X(-?[0-9]+)Y(-?[0-9]+)S(-?[0-9]+)I(-?[0-9]+)")
LUT_INPUT = re.compile(r"LCCOMB_X([0-9]+)_Y([0-9]+)_N([0-9]+)\.DATA[A-D]")
INPUT_SOURCE = re.compile(r"(LOCAL_INTERCONNECT|LOCAL_LINE)\.I([0-9]+)")
SINK_WIRE = re.compile(r"(LOCAL_INTERCONNECT|LOCAL_LINE):X([0-9]+)Y([0-9]+)S0I([0-9]+)")
OUTPUT_CONTROLS = ("LE_BUFFER_EVEN_USES_LUT", "LE_BUFFER_ODD_USES_LUT", "LOCAL_LINE_USES_LUT")
NET_HEADER = "# Cyclone physical nets v1\n"


def input_location(pin, selector):
    location = LUT_INPUT.fullmatch(pin)
    source = INPUT_SOURCE.fullmatch(selector)
    require(location and source, f"invalid LUT input {pin} / {selector}")
    x, y, site = map(int, location.groups())
    route_type, index = source.groups()
    limit = 38 if route_type == "LOCAL_INTERCONNECT" else 16
    require(site in range(0, 32, 2) and int(index) < limit, f"invalid LUT input {pin} / {selector}")
    return route_type, x, y, int(index)


def le_driver(x, y, index, group, controls):
    site = f"X{x}_Y{y}_N{index * 2}"
    if f"LCCOMB_{site}.{OUTPUT_CONTROLS[group]}" in controls:
        return f"LCCOMB_{site}.COMBOUT"
    return f"FF_X{x}_Y{y}_N{index * 2 + 1}.Q"


def trace_roots(incoming, wires):
    """Resolve each selected wire to its root. A routed mux has one parent."""
    resolved = {}
    for wire in wires:
        path = []
        seen = set()
        current = wire
        while current in incoming and current not in resolved:
            require(current not in seen, f"selected routing cycle at {current}")
            seen.add(current)
            path.append(current)
            current = incoming[current]
        root = resolved.get(current, current)
        resolved[current] = root
        for node in path:
            resolved[node] = root
    return resolved


def group_nets(arcs, inputs, controls, fixed_clocks=()):
    incoming = {}
    wires = set()
    for src, dst, _ in arcs:
        require(dst not in incoming, f"multiple route sources for {dst}")
        incoming[dst] = src
        wires.update((src, dst))
    used_rows = {src for src, dst, _ in arcs if kind(src) == ROW_CLOCK and kind(dst) in CLOCK_SINKS}
    for src, dst in fixed_clocks:
        require(kind(src) == GLOBAL_CLK_V and kind(dst) == ROW_CLOCK and dst in used_rows and
                dst not in incoming and src in incoming and kind(incoming[src]) == GLOBAL_CLK_H,
                f"unqualified fixed row clock {src} -> {dst}")
        incoming[dst] = src
    roots = trace_roots(incoming, wires)
    controls = set(controls)
    lab_lines = {}
    drivers = {}
    for wire in wires:
        name = WIRE.fullmatch(wire)
        require(name, f"invalid routing wire {wire}")
        wire_type, x, y, subindex, index = map(int, name.groups()[1:])
        if wire_type == LAB_LINE and subindex == 0:
            key = x, y, index
            require(key not in lab_lines, f"multiple routing wires for LAB line {key}")
            lab_lines[key] = wire
        if wire_type == LE_BUFFER and roots[wire] == wire:
            require(subindex == 0 and 0 <= index < 32, f"invalid LE buffer {wire}")
            slot, group = divmod(index, 2)
            drivers[wire] = le_driver(x, y, slot, group, controls)

    arc_groups = defaultdict(list)
    sink_groups = defaultdict(list)
    for src, dst, bits in arcs:
        root = roots[dst]
        arc_groups[drivers.get(root, root)].append((src, dst, bits))
    for src, dst in fixed_clocks:
        root = roots[dst]
        arc_groups[drivers.get(root, root)].append((src, dst, None))
    for pin, selector in inputs.items():
        route_type, x, y, index = input_location(pin, selector)
        wire = f"{route_type}:X{x}Y{y}S0I{index}"
        if route_type == "LOCAL_LINE":
            driver = le_driver(x, y, index, 2, controls)
        else:
            routed = lab_lines.get((x, y, index))
            root = roots.get(routed, wire)
            driver = drivers.get(root, root)
        sink_groups[driver].append((wire, pin))
    return arc_groups, sink_groups


def net_lines(arc_groups, sink_groups):
    yield NET_HEADER
    for driver in sorted(arc_groups.keys() | sink_groups.keys()):
        yield f"net {driver}\n"
        for src, dst, bits in sorted(arc_groups.get(driver, ()), key=lambda arc: (arc[1], arc[0])):
            if bits is None:
                yield f"  fixed {src} -> {dst}\n"
            else:
                yield f"  arc {src} -> {dst}\t{bits}\n"
        for wire, pin in sorted(sink_groups.get(driver, ()), key=lambda sink: sink[1]):
            yield f"  sink {wire} -> {pin}\n"


def read_net_records(path):
    arcs = []
    inputs = {}
    links = []
    with path.open(encoding="ascii") as stream:
        for line in stream:
            record = line.rstrip("\n")
            if record.startswith("  arc "):
                arc = EDGE.fullmatch(record.removeprefix("  arc "))
                require(arc, f"{path.name}: invalid arc {record}")
                arcs.append(arc.groups())
            elif record.startswith("  fixed "):
                links.append(parse_clock_link(path, record.removeprefix("  fixed ")))
            elif record.startswith("  sink "):
                wire, _, pin = record.removeprefix("  sink ").partition(" -> ")
                source = SINK_WIRE.fullmatch(wire)
                require(source and pin not in inputs, f"{path.name}: invalid or repeated sink {record}")
                route_type, x, y, index = source.groups()
                selector = f"{route_type}.I{index}"
                require(input_location(pin, selector) == (route_type, int(x), int(y), int(index)),
                        f"{path.name}: sink and LAB wire coordinates differ")
                inputs[pin] = selector
    return arcs, inputs, links


def grouped_arcs(path):
    """Yield named programmable arcs together with the root in their net listing."""
    driver = None
    with path.open(encoding="ascii") as stream:
        for line in stream:
            if line.startswith("net "):
                driver = line.strip().removeprefix("net ")
            elif line.startswith("  arc "):
                arc = EDGE.fullmatch(line.rstrip("\n").removeprefix("  arc "))
                require(arc and driver, f"{path}: unexpected arc")
                yield driver, *arc.groups()


def parse_clock_link(path, record):
    link = CLOCK_LINK.fullmatch(record)
    require(link, f"{path.name}: invalid fixed clock link {record}")
    return link.groups()


def feature_document(source):
    document = json.loads((source / FEATURE_VALUES).read_text("ascii"))
    require(document.get("version") == FEATURE_VERSION and
            set(document.get("le_controls", {})) == GEOMETRIES.keys(),
            "expected LUT masks and LE controls for all EQAM bodies")
    return document


def split_nets(source, output):
    document = feature_document(source)
    lut_inputs = document.pop("lut_inputs")
    require(set(lut_inputs) == GEOMETRIES.keys(), "expected LUT inputs for all EQAM bodies")
    copytree(source, output)
    for body in GEOMETRIES:
        listing = output / f"{body}.routes"
        clock_path = output / f"{body}{FIXED_CLOCKS}"
        links = []
        if clock_path.exists():
            links = [parse_clock_link(clock_path, line)
                     for line in clock_path.read_text("ascii").splitlines()]
            clock_path.unlink()
        arcs = list(read_route_listing(listing))
        nets = group_nets(arcs, lut_inputs[body], document["le_controls"][body], links)
        with (output / f"{body}.nets").open("x", encoding="ascii") as stream:
            stream.writelines(net_lines(*nets))
        listing.unlink()
        print(f"{body}: {len(nets[0].keys() | nets[1].keys()):,} net roots, "
              f"{len(arcs):,} programmable edges, {len(links):,} fixed clock links, "
              f"{len(lut_inputs[body]):,} LAB data inputs")
    (output / FEATURE_VALUES).write_text(json.dumps(document, indent=2) + "\n", encoding="ascii")


def join_nets(source, output):
    document = feature_document(source)
    require("lut_inputs" not in document, "both net sinks and LUT input settings present")
    copytree(source, output)
    document["lut_inputs"] = {}
    for body in GEOMETRIES:
        path = output / f"{body}.nets"
        arcs, inputs, links = read_net_records(path)
        nets = group_nets(arcs, inputs, document["le_controls"][body], links)
        with path.open(encoding="ascii") as stream:
            require(all(line == expected for line, expected in zip_longest(stream, net_lines(*nets))),
                    f"{path.name}: invalid net grouping or noncanonical rows")
        with (output / f"{body}.routes").open("x", encoding="ascii") as stream:
            stream.write(ROUTE_HEADER)
            for src, dst, bits in sorted(arcs, key=lambda arc: (arc[1], arc[0])):
                stream.write(f"{src} -> {dst}\t{bits}\n")
        if links:
            with (output / f"{body}{FIXED_CLOCKS}").open("x", encoding="ascii") as stream:
                stream.writelines(f"{src} -> {dst}\n" for src, dst in sorted(links))
        document["lut_inputs"][body] = inputs
        path.unlink()
    (output / FEATURE_VALUES).write_text(json.dumps(document, indent=2) + "\n", encoding="ascii")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("split", "join", "verify"):
        sub = commands.add_parser(command)
        sub.add_argument("source", type=Path)
        sub.add_argument("original" if command == "verify" else "output", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "verify":
            with TemporaryDirectory(prefix="eqam-net-verify-") as directory:
                routes = Path(directory) / "routes"
                join_nets(args.source, routes)
                verify_source(routes, args.original)
            return
        require(not args.output.resolve().is_relative_to(args.source.resolve()),
                "output must be outside the source")
        if args.command == "split":
            split_nets(args.source, args.output)
        else:
            join_nets(args.source, args.output)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
