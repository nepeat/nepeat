#!/usr/bin/env python3
"""Separate verified Cyclone fabric fields from unassigned frame bits."""

import argparse
import json
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory

import epcs_codec
from cram_address import CRAM_ROWS, read_fabric_rows, render_fabric_rows, row_to_wire_bit


FEATURE_VALUES = "features.json"
MAP_FILE = Path(__file__).with_name("feature-bits.json")
INPUT_MAP_FILE = Path(__file__).with_name("lut-input-bits.json")
CONTROL_MAP_FILE = Path(__file__).with_name("lab-control-bits.json")
FEATURE_VERSION = 2
CONTROL_NAMES = {
    "carry_input": "CARRY_INPUT_BYPASS",
    "buffer_n_uses_lut": "LE_BUFFER_EVEN_USES_LUT",
    "buffer_n_plus_1_uses_lut": "LE_BUFFER_ODD_USES_LUT",
    "local_line_uses_lut": "LOCAL_LINE_USES_LUT",
}


def load_layouts():
    data = json.loads(MAP_FILE.read_text("ascii"))
    by_pitch = data["lab_layouts"]
    sites = data["lut_sites"]
    offsets = [offset for group in sites.values() for offset in group]
    epcs_codec.require(all(len(group) == 16 for group in sites.values()) and
                       len(set(offsets)) == len(offsets), "invalid or overlapping LUT offsets")
    for layout in by_pitch.values():
        area = layout["lab_width"] * layout["lab_height"]
        epcs_codec.require(all(0 <= bit < area for bit in offsets), "invalid LUT offsets")
    return {body: {**by_pitch[str(geometry.pitch)], "lut_sites": sites}
            for body, geometry in epcs_codec.GEOMETRIES.items()}


def input_source_name(index):
    if index < 38:
        return f"LOCAL_INTERCONNECT.I{index}"
    return f"LOCAL_LINE.I{index - 38}"


def load_input_selectors(layout):
    data = json.loads(INPUT_MAP_FILE.read_text("ascii"))
    width = layout["lab_width"]
    height = layout["lab_height"]
    epcs_codec.require((data["lab_width"], data["lab_height"]) == (width, height),
                       "input selectors and LUTs have different LAB shapes")
    seen = {bit for offsets in layout["lut_sites"].values() for bit in offsets}
    selectors = []
    for port, spec in data["ports"].items():
        decode = {(onehot, binary): input_source_name(index)
                  for onehot, binary, index in spec["select_codes"]}
        encode = {name: words for words, name in decode.items()}
        epcs_codec.require(len(encode) == len(decode) == len(spec["select_codes"]) and
                           all(first > 0 and first.bit_count() == 1 and second >= 0
                               for first, second in decode), f"invalid DATA{port} source codes")
        for site, (first, second) in spec["selectors"].items():
            for bit in first + second:
                epcs_codec.require(0 <= bit < width * height and bit not in seen,
                                   f"invalid or shared DATA{port} bit in N{site}")
                seen.add(bit)
            epcs_codec.require(all(a < 1 << len(first) and b < 1 << len(second)
                                   for a, b in decode), f"invalid DATA{port} word size")
            selectors.append((f"_N{site}.DATA{port}", (first, second), decode, encode))
    return selectors


def load_controls(layout, selectors):
    data = json.loads(CONTROL_MAP_FILE.read_text("ascii"))
    seen = {bit for offsets in layout["lut_sites"].values() for bit in offsets}
    for _, (first, second), _, _ in selectors:
        seen.update(first)
        seen.update(second)
    area = layout["lab_width"] * layout["lab_height"]
    controls = []
    for site, fields in data.items():
        epcs_codec.require(set(fields) == set(CONTROL_NAMES), f"invalid N{site} controls")
        for field, address in fields.items():
            epcs_codec.require(address not in seen and 0 <= address < area,
                               f"invalid or shared N{site} control bit")
            seen.add(address)
            controls.append((f"_N{site}.{CONTROL_NAMES[field]}", address))
    return controls


def lut_bit_positions(offsets, width, frame, row_bits):
    for offset in offsets:
        dy, dx = divmod(offset, width)
        byte, bit = row_bits[dy]
        yield frame - dx, byte, bit


def lab_tiles(layout, geometry):
    width = layout["lab_width"]
    height = layout["lab_height"]
    columns = layout["lab_columns"]
    ordered = sorted(column for column, _ in columns.values())
    epcs_codec.require(ordered and 0 <= ordered[0] and ordered[-1] + width <= geometry.fabric_frames
                       and all(a + width <= b for a, b in zip(ordered, ordered[1:])),
                       "invalid or overlapping LAB columns")
    rows = CRAM_ROWS[geometry.pitch]
    row_bits = tuple(divmod(row_to_wire_bit(geometry, row), 8) for row in range(rows))
    for x, (column, ranges) in columns.items():
        ys = [y for start, end in ranges for y in range(start, end + 1)]
        epcs_codec.require(len(set(ys)) == len(ys), f"overlapping LABs in X{x}")
        frame = geometry.fabric_frames - 1 - column
        for y in ys:
            row = layout["lab_row_anchor"] - height * y
            epcs_codec.require(0 <= row <= rows - height, f"invalid LAB X{x} Y{y}")
            yield f"LCCOMB_X{x}_Y{y}", frame, row_bits[row:row + height]


def lut_fields(layout, geometry):
    width = layout["lab_width"]
    for prefix, frame, tile_bits in lab_tiles(layout, geometry):
        for site, group in layout["lut_sites"].items():
            yield f"{prefix}_N{site}.LUT_MASK", lut_bit_positions(group, width, frame, tile_bits)


def read_word(rows, positions):
    return sum((rows[frame][1][byte] >> bit & 1) << offset
               for offset, (frame, byte, bit) in enumerate(positions))


def write_word(rows, positions, word):
    for offset, (frame, byte, bit) in enumerate(positions):
        _, row = rows[frame]
        row[byte] = (row[byte] & ~(1 << bit)) | ((word >> offset & 1) << bit)


def convert_inputs(rows, layout, geometry, selectors, values):
    extracting = values is None
    width = layout["lab_width"]
    result = {}
    opaque = 0
    if not selectors:
        return result, opaque
    for prefix, frame, tile_bits in lab_tiles(layout, geometry):
        for suffix, (first, second), decode, encode in selectors:
            field = prefix + suffix
            if not extracting and field not in values:
                continue
            a = tuple(lut_bit_positions(first, width, frame, tile_bits))
            b = tuple(lut_bit_positions(second, width, frame, tile_bits))
            words = read_word(rows, a), read_word(rows, b)
            if extracting:
                if words == (0, 0):
                    continue
                source = decode.get(words)
                if source is None:
                    opaque += 1
                    continue
                write_word(rows, a, 0)
                write_word(rows, b, 0)
            else:
                epcs_codec.require(words == (0, 0), f"residual overlaps {field}")
                source = values[field]
                first_word, second_word = encode[source]
                write_word(rows, a, first_word)
                write_word(rows, b, second_word)
            result[field] = source
    if not extracting:
        epcs_codec.require(len(result) == len(values), "unknown LUT input fields")
    return result, opaque


def convert_controls(rows, layout, geometry, controls, values):
    if not controls:
        return []
    wanted = None if values is None else set(values)
    epcs_codec.require(wanted is None or len(wanted) == len(values), "duplicate LE controls")
    width = layout["lab_width"]
    result = []
    for prefix, frame, tile_bits in lab_tiles(layout, geometry):
        for suffix, address in controls:
            field = prefix + suffix
            if wanted is not None and field not in wanted:
                continue
            col, byte, bit = next(lut_bit_positions((address,), width, frame, tile_bits))
            payload = rows[col][1]
            mask = 1 << bit
            if wanted is None:
                if not payload[byte] & mask:
                    continue
                payload[byte] &= ~mask
            else:
                epcs_codec.require(not payload[byte] & mask, f"residual overlaps {field}")
                payload[byte] |= mask
            result.append(field)
    epcs_codec.require(wanted is None or len(result) == len(wanted), "unknown LE controls")
    return result


def convert_body(path, layout, geometry, values, input_values, control_values,
                 selectors, controls):
    """Read or insert feature values and return normalized residual/complete frame rows."""
    lines, rows = read_fabric_rows(path, geometry)

    extracting = values is None
    result = {}
    for field, addresses in lut_fields(layout, geometry):
        mask = 0 if extracting else int(values[field], 16)
        epcs_codec.require(0 <= mask <= 0xffff, f"{field}: invalid value")
        for mask_bit, (frame, byte, bit) in enumerate(addresses):
            _, row = rows[frame]
            if extracting:
                mask |= (row[byte] >> bit & 1) << mask_bit
                row[byte] &= ~(1 << bit)
            else:
                epcs_codec.require(not row[byte] & (1 << bit),
                                   f"{path.name}: residual bit overlaps {field}")
                row[byte] |= (mask >> mask_bit & 1) << bit
        result[field] = f"0x{mask:04x}"
    if not extracting:
        epcs_codec.require(len(result) == len(values), f"{path.name}: feature names differ")

    inputs, opaque = convert_inputs(rows, layout, geometry, selectors, input_values)
    outputs = convert_controls(rows, layout, geometry, controls, control_values)
    return render_fabric_rows(lines, rows), result, inputs, outputs, opaque


def convert(source, output, layouts, extracting):
    epcs_codec.require(not output.resolve().is_relative_to(source.resolve()),
                       "output must be outside the source directory")
    values = {}
    inputs = {}
    controls = {}
    opaque = {}
    if extracting:
        epcs_codec.require(not (source / FEATURE_VALUES).exists(), "source already has features")
        bodies = layouts
        legacy = False
        has_controls = True
    else:
        document = json.loads((source / FEATURE_VALUES).read_text("ascii"))
        legacy = "version" not in document
        has_controls = "le_controls" in document
        if legacy:
            values = document
        else:
            epcs_codec.require(document["version"] == FEATURE_VERSION, "unknown feature version")
            values = document["lut_masks"]
            inputs = document["lut_inputs"]
            epcs_codec.require(set(inputs) == set(values), "LUT input body names differ")
            if has_controls:
                controls = document["le_controls"]
                epcs_codec.require(set(controls) == set(values), "LE control body names differ")
        residuals = {path.name.removesuffix(".residual.frames")
                     for path in source.glob("*.residual.frames")}
        epcs_codec.require(set(values) == residuals and residuals <= layouts.keys(),
                           "feature body names differ")
        bodies = values

    copytree(source, output)
    for body in list(bodies):
        geometry = epcs_codec.GEOMETRIES[body]
        raw = output / f"{body}.frames"
        residual = output / f"{body}.residual.frames"
        old, new = (raw, residual) if extracting else (residual, raw)
        epcs_codec.require(not new.exists(), f"{body}: both raw and residual files present")
        selectors = () if legacy else load_input_selectors(layouts[body])
        control_map = load_controls(layouts[body], selectors) if has_controls else ()
        rows, values[body], inputs[body], controls[body], opaque[body] = convert_body(
            old, layouts[body], geometry, None if extracting else values[body],
            None if extracting or legacy else inputs[body],
            None if extracting or not has_controls else controls[body],
            selectors, control_map,
        )
        new.write_text(rows, encoding="ascii")
        old.unlink()

    if extracting:
        document = {"version": FEATURE_VERSION, "lut_masks": values, "lut_inputs": inputs,
                    "le_controls": controls}
        (output / FEATURE_VALUES).write_text(json.dumps(document, indent=2) + "\n",
                                             encoding="ascii")
    else:
        (output / FEATURE_VALUES).unlink()
    return opaque


def verify(original, layouts):
    with TemporaryDirectory(prefix="eqam-features-") as tmp:
        stage = Path(tmp)
        original_frames = stage / "frames"
        feature_files = stage / "features"
        rebuilt_frames = stage / "rebuilt-frames"
        rebuilt = stage / "rebuilt"
        epcs_codec.decode(original, original_frames)
        opaque = convert(original_frames, feature_files, layouts, extracting=True)
        convert(feature_files, rebuilt_frames, layouts, extracting=False)
        for body in layouts:
            name = f"{body}.frames"
            expected = (original_frames / name).read_bytes()
            actual = (rebuilt_frames / name).read_bytes()
            epcs_codec.require(expected == actual, f"{name}: frame round trip differs")
        epcs_codec.encode(rebuilt_frames, rebuilt)
        epcs_codec.verify(original, rebuilt)
        values = json.loads((feature_files / FEATURE_VALUES).read_text("ascii"))
        for body, fields in values["lut_masks"].items():
            nonzero = sum(int(mask, 16) != 0 for mask in fields.values())
            print(f"{body}: {len(fields):,} LUT masks ({nonzero:,} nonzero), "
                  f"{len(values['lut_inputs'][body]):,} named inputs ({opaque[body]:,} opaque), "
                  f"{len(values['le_controls'][body]):,} asserted LE controls")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command in ("split", "join", "verify"):
        sub = commands.add_parser(command)
        sub.add_argument("source", type=Path)
        if command != "verify":
            sub.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        layouts = load_layouts()
        if args.command == "verify":
            verify(args.source, layouts)
        else:
            convert(args.source, args.output, layouts, extracting=args.command == "split")
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()

