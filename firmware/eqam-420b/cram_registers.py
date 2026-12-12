#!/usr/bin/env python3
"""Read physical register controls from EQAM net sources and residual frames."""

import argparse
from collections import Counter, defaultdict
from pathlib import Path

from cram_address import read_fabric_rows
from cram_features import lab_tiles, load_layouts, lut_bit_positions
from cram_nets import LAB_LINE, grouped_arcs
from cram_routes import RESIDUAL, kind
from epcs_codec import GEOMETRIES, require
from register_topology import REGISTER_Q, decode_register, load_fields, register_sites


REGISTER_MAP = Path(__file__).with_name("lab-register-bits.json")


def frame_register_links(path, layout, geometry, fields, drivers):
    """Decode only those FFs referred to by the selected physical nets."""
    pending = defaultdict(list)
    for driver, (x, y, slot) in register_sites(drivers):
        pending[f"LCCOMB_X{x}_Y{y}"].append((driver, slot))
    if not pending:
        return {}

    _, rows = read_fabric_rows(path, geometry)
    width = layout["lab_width"]
    result = {}
    for prefix, frame, row_bits in lab_tiles(layout, geometry):
        sites = pending.pop(prefix, ())
        if not sites:
            continue

        def read(field, group, slot):
            words = fields[field][group]["sites"][slot]
            values = []
            for word in words:
                bits = word["bits"]
                physical = [(index, bit) for index, bit in enumerate(bits) if bit >= 0]
                positions = lut_bit_positions((bit for _, bit in physical), width, frame, row_bits)
                value = sum(((rows[col][1][byte] >> lane) & 1) << index
                            for (index, _), (col, byte, lane) in zip(physical, positions, strict=True))
                values.append(value)
            return values

        for driver, slot in sites:
            result[driver] = decode_register(fields, read, slot)
    if pending:
        raise ValueError(f"FF site is outside the LAB layout: {next(iter(pending))}")
    return result


def write_registers(source, output, original_frames):
    output.mkdir(parents=True)
    layouts = load_layouts()
    fields = load_fields(REGISTER_MAP)
    for body, geometry in GEOMETRIES.items():
        path = source / f"{body}.nets"
        with path.open(encoding="ascii") as stream:
            drivers = {line.strip().removeprefix("net ") for line in stream
                       if line.startswith("net FF_")}
        line_roots = {dst.rsplit(":", 1)[1]: root for root, _, dst, _ in grouped_arcs(path)
                      if kind(dst) == LAB_LINE}
        residual = source / f"{body}{RESIDUAL}"
        registers = frame_register_links(residual, layouts[body], geometry, fields, drivers)
        if original_frames:
            raw = original_frames / f"{body}.frames"
            require(registers == frame_register_links(raw, layouts[body], geometry, fields, drivers),
                    f"{body}: register controls differ between original and residual frames")
        resolved = Counter()
        routed = Counter()
        unresolved = Counter()
        with (output / f"{body}.register-controls.tsv").open("x", encoding="ascii") as stream:
            stream.write("register\tport\tterminal\tinverted\tnet\n")
            for driver, controls in sorted(registers.items()):
                x, y, _ = REGISTER_Q.fullmatch(driver).groups()
                register = driver.removesuffix(".Q")
                for port, link in sorted(controls.links.items()):
                    coordinates = f"X{x}Y{y}S0I{link.index}"
                    root = line_roots.get(coordinates) if link.wire == "LOCAL_INTERCONNECT" else None
                    stream.write(f"{register}\t{port}\t{link.wire}:{coordinates}\t"
                                 f"{int(link.inverted)}\t{root or '?'}\n")
                    resolved[port] += 1
                    if root:
                        routed[port] += 1
                for port in sorted(controls.unresolved):
                    stream.write(f"{register}\t{port}\t?\t?\t?\n")
                    unresolved[port] += 1
        print(f"{body}: {len(registers):,} routed registers, "
              f"resolved {dict(sorted(resolved.items()))}, "
              f"local terminals with nets {dict(sorted(routed.items()))}, "
              f"unresolved {dict(sorted(unresolved.items()))}")
    if original_frames:
        print("All register observations match the original frames.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing the *.nets and residuals")
    parser.add_argument("output", type=Path, help="new directory for the derived TSV files")
    parser.add_argument("--compare-frames", type=Path, help="optionally check original decoded frames")
    args = parser.parse_args()
    try:
        write_registers(args.source, args.output, args.compare_frames)
    except (KeyError, OSError, ValueError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
