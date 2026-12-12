#!/usr/bin/env python3
"""Translate Quartus flat CRAM addresses and EQAM fabric frame positions."""

from struct import Struct

from epcs_codec import require


CRAM_ROWS = {298: 2354, 543: 4314, 639: 5084}
SOF_SECTION = Struct("<HI")


def row_to_wire_bit(geometry, row):
    rows = CRAM_ROWS[geometry.pitch]
    require(0 <= row < rows, "CRAM row is outside the die")
    group_size, longer = divmod(rows, 8)
    cutoff = longer * (group_size + 1)
    if row < cutoff:
        lane, offset = divmod(row, group_size + 1)
    else:
        lane, offset = divmod(row - cutoff, group_size)
        lane += longer
    return (geometry.pitch - 3 - offset) * 8 + lane


def cram_to_wire(geometry, address):
    """Return the zero-based fabric frame, payload byte and LSB-first bit."""
    require(address >= 0, "negative CRAM address")
    row, column = divmod(address, geometry.fabric_frames)
    byte, bit = divmod(row_to_wire_bit(geometry, row), 8)
    return geometry.fabric_frames - 1 - column, byte, bit


def wire_to_cram(geometry, frame, byte, bit):
    """Return the flat CRAM address, or None for a reserved fabric bit."""
    require(0 <= frame < geometry.fabric_frames and 0 <= byte < geometry.pitch - 2
            and 0 <= bit < 8, "invalid fabric position")
    group_size, longer = divmod(CRAM_ROWS[geometry.pitch], 8)
    offset = geometry.pitch - 3 - byte
    if offset >= group_size + (bit < longer):
        return None
    row = bit * group_size + min(bit, longer) + offset
    return row * geometry.fabric_frames + geometry.fabric_frames - 1 - frame


def read_fabric_rows(path, geometry):
    """Load the frame text and index each mutable fabric payload by wire ordinal."""
    lines = path.read_text("ascii").splitlines()
    rows = {}
    for index, line in enumerate(lines):
        words = line.partition("#")[0].split()
        if len(words) < 2 or words[0] != "fabric":
            continue
        frame = int(words[1], 16)
        row = bytearray.fromhex("".join(words[2:]))
        require(len(row) == geometry.pitch - 2 and frame not in rows,
                f"{path.name}: invalid fabric row {frame:04x}")
        rows[frame] = index, row
    require(set(rows) == set(range(geometry.fabric_frames)),
            f"{path.name}: missing or out-of-range fabric rows")
    return lines, rows


def render_fabric_rows(lines, rows):
    for frame, (index, row) in rows.items():
        lines[index] = f"fabric {frame:04x} {row.hex(' ', -8)}"
    return "\n".join(lines) + "\n"


def read_sof_cram(path, bits):
    raw = path.read_bytes()
    require(raw.startswith(b"SOF\x00"), f"{path}: invalid SOF magic")
    position = 12
    while position + SOF_SECTION.size <= len(raw):
        kind, size = SOF_SECTION.unpack_from(raw, position)
        start = position + SOF_SECTION.size
        end = start + size
        require(end <= len(raw), f"{path}: truncated SOF section")
        if kind == 0x11:
            count = int.from_bytes(raw[start + 6:start + 10], "little")
            require(count == bits and size == 12 + (bits + 7) // 8,
                    f"{path}: invalid flat CRAM length")
            return raw[start + 12:end]
        position = end
    raise ValueError(f"{path}: SOF has no CRAM section")

