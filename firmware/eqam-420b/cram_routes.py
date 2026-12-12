#!/usr/bin/env python3
"""Give selected programmable routing edges names while preserving other CRAM bits."""

import argparse
from collections import Counter, defaultdict
import csv
from pathlib import Path
import re
from shutil import copytree
from tempfile import TemporaryDirectory

from cram_address import CRAM_ROWS, cram_to_wire, read_fabric_rows, render_fabric_rows, row_to_wire_bit
from cram_features import FEATURE_VALUES, convert, load_controls, load_input_selectors, load_layouts
import epcs_codec
from epcs_codec import GEOMETRIES, require


RESIDUAL = ".routes-residual.frames"
FIXED_CLOCKS = ".fixed-clocks"
WIRE_NAME = r"[A-Za-z0-9_]+:[0-9]+:X-?[0-9]+Y-?[0-9]+S-?[0-9]+I-?[0-9]+"
EDGE = re.compile(rf"({WIRE_NAME}) -> ({WIRE_NAME})\t([+-][0-9]+(?: [+-][0-9]+)*)")
CLOCK_LINK = re.compile(rf"({WIRE_NAME}) -> ({WIRE_NAME})")
ROUTE_HEADER = "# source -> destination<TAB>flat CRAM addresses, + means set and - means clear\n"
EXPECTED_CANDIDATES = ("image", "classification", "source", "destination",
                       "source_edge", "requirements")
GLOBAL_CLK_H = 292
GLOBAL_CLK_V = 293
ROW_CLOCK = 659
CLOCK_SINKS = (294, 298)


def write_flat(source, output):
    # The scanner consumes the flat order matching SOF section 0x11.
    import numpy as np

    output.mkdir(parents=True)
    for body, geometry in GEOMETRIES.items():
        _, rows = read_fabric_rows(source / f"{body}.frames", geometry)
        frame_bytes = b"".join(rows[frame][1] for frame in reversed(range(geometry.fabric_frames)))
        wire = np.unpackbits(np.frombuffer(frame_bytes, dtype=np.uint8), bitorder="little")
        wire = wire.reshape(geometry.fabric_frames, (geometry.pitch - 2) * 8)
        order = [row_to_wire_bit(geometry, row) for row in range(CRAM_ROWS[geometry.pitch])]
        flat_bits = np.packbits(wire[:, order].T, bitorder="little")
        (output / f"{body}.cram").write_bytes(flat_bits.tobytes())


def bit_conditions(text, separator):
    pairs = {}
    for token in text.split(separator):
        require(token and token[0] in "+-" and token[1:].isascii() and token[1:].isdigit(),
                f"invalid route condition {token!r}")
        address = int(token[1:])
        value = token[0] == "+"
        require(address not in pairs or pairs[address] == value, f"conflicting bit {address}")
        pairs[address] = value
    require(pairs, "route has no bit conditions")
    return pairs


def candidate_edges(path):
    high = defaultdict(list)
    low = defaultdict(list)
    with path.open() as source:
        rows = csv.DictReader(source, delimiter="\t")
        require(tuple(rows.fieldnames or ()) == EXPECTED_CANDIDATES, "invalid selector TSV header")
        for row in rows:
            body = row["image"]
            require(body in GEOMETRIES, f"unknown body {body}")
            conditions = bit_conditions(row["requirements"], ",")
            classification = "high" if any(conditions.values()) else "all_low"
            require(row["classification"] == classification, "incorrect selector classification")
            table = high if classification == "high" else low
            table[body].append((int(row["source"]), int(row["destination"]), conditions))
    require(set(high) == set(GEOMETRIES), "expected high selectors for every EQAM body")
    return high, low


def wire_names(path, ids, enums):
    columns = ("element_enum", "x", "y", "z", "index")
    result = {}
    with path.open() as source:
        for row in csv.DictReader(source):
            node = int(row["node"])
            if node in ids:
                kind, x, y, z, index = (int(row[key]) for key in columns)
                prefix = enums.get(kind, f"enum{kind}")
                result[node] = f"{prefix}:{kind}:X{x}Y{y}S{z}I{index}"
    require(set(result) == ids, "missing selected wire names")
    return result


def kind(name):
    return int(name.split(":", 2)[1])


def clock_paths(high, low, names, fixed):
    rows_in_use = {src for src, dst, _ in high
                   if kind(names[src]) == ROW_CLOCK and kind(names[dst]) in CLOCK_SINKS}
    incoming = defaultdict(set)
    with fixed.open() as source:
        reader = csv.DictReader(source, delimiter="\t")
        require(reader.fieldnames == ["source", "destination"], "invalid fixed-edge TSV")
        for row in reader:
            dst = int(row["destination"])
            if dst in rows_in_use:
                incoming[dst].add(int(row["source"]))
    links = [(next(iter(sources)), row) for row, sources in incoming.items() if len(sources) == 1]
    verticals = {src for src, _ in links}
    selectors = [(src, dst, bits) for src, dst, bits in low if dst in verticals
                 and kind(names[src]) == GLOBAL_CLK_H and kind(names[dst]) == GLOBAL_CLK_V]
    selected = {dst for _, dst, _ in selectors}
    return selectors, [(src, dst) for src, dst in links if src in selected]


def lab_fields(layout, geometry):
    """Index the LAB-owned slots so an edge cannot claim a LUT or input-mux field."""
    offsets = {offset for bits in layout["lut_sites"].values() for offset in bits}
    selectors = load_input_selectors(layout)
    for _, (a, b), _, _ in selectors:
        offsets.update(a)
        offsets.update(b)
    offsets.update(address for _, address in load_controls(layout, selectors))
    columns = [None] * geometry.fabric_frames
    width = layout["lab_width"]
    height = layout["lab_height"]
    for column, ranges in layout["lab_columns"].values():
        ys = {y for lo, hi in ranges for y in range(lo, hi + 1)}
        for dx in range(width):
            columns[column + dx] = dx, ys

    def owns(address):
        row, column = divmod(address, geometry.fabric_frames)
        item = columns[column]
        if item is None:
            return False
        dx, ys = item
        reverse_row = layout["lab_row_anchor"] - 1 - row
        y, dy = divmod(reverse_row, height)
        return y + 1 in ys and (height - 1 - dy) * width + dx in offsets

    return owns


def unambiguous_edges(candidates, layout, geometry):
    destinations = Counter(dst for _, dst, _ in candidates)
    owners = Counter(address for _, _, conditions in candidates for address in conditions)
    belongs_to_lab = lab_fields(layout, geometry)
    limit = CRAM_ROWS[geometry.pitch] * geometry.fabric_frames
    approved = []
    for src, dst, conditions in candidates:
        require(all(0 <= address < limit for address in conditions), "invalid route address")
        if destinations[dst] != 1:
            continue
        if any(owners[address] != 1 or belongs_to_lab(address) for address in conditions):
            continue
        approved.append((src, dst, conditions))
    return approved


def replay(rows, conditions, geometry, split, seen, belongs_to_lab):
    for address, desired in conditions.items():
        require(address not in seen and not belongs_to_lab(address), f"shared route bit {address}")
        seen.add(address)
        frame, byte, bit = cram_to_wire(geometry, address)
        payload = rows[frame][1]
        present = bool(payload[byte] & (1 << bit))
        if split:
            require(present == desired, f"route condition differs at bit {address}")
            payload[byte] &= ~(1 << bit)
        else:
            require(not present, f"route residual overlaps bit {address}")
            payload[byte] |= int(desired) << bit


def split_routes(source, output, selections, nodes, enums, include_clocks):
    layouts = load_layouts()
    require(set(nodes) == {geometry.pitch for geometry in GEOMETRIES.values()},
            "provide the nodes.csv path for each of the three pitches")
    high, low = selections
    copytree(source, output)
    for body, geometry in GEOMETRIES.items():
        path = output / f"{body}.residual.frames"
        lines, rows = read_fabric_rows(path, geometry)
        candidates = high[body]
        ids = {node for src, dst, _ in candidates + low[body] for node in (src, dst)}
        names = wire_names(nodes[geometry.pitch], ids, enums)
        clock_links = []
        if include_clocks:
            fixed = nodes[geometry.pitch].with_name("fixed.tsv")
            selectors, clock_links = clock_paths(candidates, low[body], names, fixed)
            candidates = candidates + selectors
        approved = unambiguous_edges(candidates, layouts[body], geometry)
        verticals = {dst for src, dst, _ in approved
                     if kind(names[src]) == GLOBAL_CLK_H and kind(names[dst]) == GLOBAL_CLK_V}
        rows_in_use = {src for src, dst, _ in approved
                       if kind(names[src]) == ROW_CLOCK and kind(names[dst]) in CLOCK_SINKS}
        links = sorted((names[src], names[dst]) for src, dst in clock_links
                       if src in verticals and dst in rows_in_use)
        if links:
            (output / f"{body}{FIXED_CLOCKS}").write_text(
                "".join(f"{src} -> {dst}\n" for src, dst in links), encoding="ascii")
        used = {node for src, dst, _ in approved for node in (src, dst)}
        require(len({names[node] for node in used}) == len(used), "aliased selected wire name")
        named = sorted(((names[src], names[dst], bits) for src, dst, bits in approved),
                       key=lambda row: (row[1], row[0]))
        seen = set()
        owns = lab_fields(layouts[body], geometry)
        with (output / f"{body}.routes").open("x", encoding="ascii") as stream:
            stream.write(ROUTE_HEADER)
            for src, dst, bits in named:
                replay(rows, bits, geometry, True, seen, owns)
                text = " ".join(f"{'+' if value else '-'}{address}"
                                for address, value in sorted(bits.items()))
                stream.write(f"{src} -> {dst}\t{text}\n")
        (output / f"{body}{RESIDUAL}").write_text(render_fabric_rows(lines, rows), encoding="ascii")
        path.unlink()
        clocks = sum(not any(bits.values()) for _, _, bits in approved)
        print(f"{body}: {len(approved):,} programmable edges ({clocks:,} all-low clocks), "
              f"{len(candidates) - len(approved):,} conflicting matches left in frames")


def read_route_listing(path):
    destinations = set()
    with path.open(encoding="ascii") as stream:
        for number, line in enumerate(stream, 1):
            if not line.strip() or line.startswith("#"):
                continue
            match = EDGE.fullmatch(line.rstrip("\n"))
            require(match is not None, f"{path.name}:{number}: invalid arc")
            src, dst, bits = match.groups()
            require(dst not in destinations, f"{path.name}:{number}: destination repeated")
            destinations.add(dst)
            yield src, dst, bits


def join_routes(source, output):
    layouts = load_layouts()
    copytree(source, output)
    for body, geometry in GEOMETRIES.items():
        residual = output / f"{body}{RESIDUAL}"
        path = output / f"{body}.residual.frames"
        require(not path.exists(), f"both plain and routed residual present for {body}")
        lines, rows = read_fabric_rows(residual, geometry)
        owns = lab_fields(layouts[body], geometry)
        seen = set()
        listing = output / f"{body}.routes"
        for src, dst, bits in read_route_listing(listing):
            conditions = bit_conditions(bits, " ")
            require(any(conditions.values()) or
                    (kind(src), kind(dst)) == (GLOBAL_CLK_H, GLOBAL_CLK_V),
                    f"{listing.name}: all-low edge lacks clock types")
            replay(rows, conditions, geometry, False, seen, owns)
        path.write_text(render_fabric_rows(lines, rows), encoding="ascii")
        residual.unlink()
        listing.unlink()
        (output / f"{body}{FIXED_CLOCKS}").unlink(missing_ok=True)


def verify_source(source, original):
    with TemporaryDirectory(prefix="eqam-route-verify-") as directory:
        root = Path(directory)
        features = root / "features"
        frames = root / "frames"
        rebuilt = root / "rebuilt"
        join_routes(source, features)
        convert(features, frames, load_layouts(), extracting=False)
        epcs_codec.encode(frames, rebuilt)
        epcs_codec.verify(original, rebuilt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("flat", "split", "join"):
        sub = commands.add_parser(command)
        sub.add_argument("source", type=Path)
        sub.add_argument("output", type=Path)
        if command == "split":
            sub.add_argument("candidates", type=Path, help="output from scan-route-selectors")
            sub.add_argument("--nodes", nargs=2, action="append", required=True,
                             metavar=("PITCH", "NODES_CSV"))
            sub.add_argument("--enum-names", type=Path, help="optional ordinal-to-wire-type list")
            sub.add_argument("--include-clocks", action="store_true",
                             help="include corroborated all-low clocks using fixed.tsv beside nodes.csv")
    verify = commands.add_parser("verify", help="rebuild a saved readable source and compare all five images")
    verify.add_argument("source", type=Path)
    verify.add_argument("original", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "verify":
            verify_source(args.source, args.original)
            return
        require(not args.output.resolve().is_relative_to(args.source.resolve()),
                "output must be outside the source")
        if args.command == "flat":
            write_flat(args.source, args.output)
        elif args.command == "split":
            require((args.source / FEATURE_VALUES).is_file(), "split the LUT features first")
            enums = {}
            if args.enum_names:
                for line in args.enum_names.read_text().splitlines():
                    key, _, name = line.partition(" ")
                    if name and re.fullmatch(r"[A-Za-z0-9_]+", name):
                        enums[int(key)] = name
            nodes = {int(pitch): Path(path) for pitch, path in args.nodes}
            split_routes(args.source, args.output, candidate_edges(args.candidates), nodes, enums,
                         args.include_clocks)
        else:
            join_routes(args.source, args.output)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()

