#!/usr/bin/env python3
"""Decode and rebuild the EQAM-420B 1.1.13 FPGA records and EPCS images."""

import argparse
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import re
from struct import Struct
from tempfile import TemporaryDirectory


PROM1 = "EPCS_1_1113.bin"
PROM2 = "EPCS_2_1113.bin"
RBF_NAMES = ("fpga1.rbf", "fpga2_img0.rbf", "fpga2_img1.rbf")
BANK_BYTES = 0x800000
MARKER = b"\xff" * 32 + b"\x6a"
HEADER_END = len(MARKER) + 40 + 2
BOOT_RECORD = Struct("<II")
REVERSE_BITS = bytes(int(f"{byte:08b}"[::-1], 2) for byte in range(256))
LOW_NIBBLE = bytes(byte & 15 for byte in range(256))
HIGH_NIBBLE = bytes(byte >> 4 for byte in range(256))
FRAME_SEED = 0xfe54


@dataclass(frozen=True)
class Geometry:
    pitch: int
    setup_frames: int
    fabric_frames: int

    @property
    def setup_start(self):
        return 32 + self.pitch

    @property
    def fabric_start(self):
        return self.setup_start + 4 * self.pitch * self.setup_frames


GEOMETRIES = {
    "host": Geometry(543, 5, 4575),
    "input-bank0": Geometry(639, 5, 5568),
    "input-bank1": Geometry(639, 5, 5568),
    "chain-3-4": Geometry(543, 5, 4575),
    "chain-5-8": Geometry(298, 6, 2386),
}


def bank_bodies(bank):
    return (f"input-bank{bank}",) * 2 + ("chain-3-4",) * 2 + ("chain-5-8",) * 4


def crc_table():
    entries = []
    for value in range(256):
        for _ in range(8):
            value = (value >> 1) ^ (0xa001 if value & 1 else 0)
        entries.append(value)
    return entries


CRC_TABLE = crc_table()


def crc(data, seed):
    for byte in data:
        seed = (seed >> 8) ^ CRC_TABLE[(seed ^ byte) & 255]
    return seed


def with_crc(data, seed):
    return data + crc(data, seed).to_bytes(2, "little")


def header_info(record):
    require(record.startswith(MARKER), "missing FPGA record marker")
    require(len(record) >= HEADER_END, "truncated FPGA header")
    header = record[len(MARKER):HEADER_END - 2]
    require(with_crc(header, 0xffff) == record[len(MARKER):HEADER_END],
            "FPGA header CRC mismatch")
    return header


def declared_bits(header):
    return sum(((header[bit % 40] >> (bit // 40)) & 1) << (bit - 95)
               for bit in range(95, 121))


def host_config_end(header):
    return ((declared_bits(header) + 15) // 16) * 2


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unpack_fabric(packed, size):
    """Return the expanded fabric frames and the number of consumed nibbles."""
    nibbles = bytearray(2 * len(packed))
    nibbles[::2] = packed.translate(LOW_NIBBLE)
    nibbles[1::2] = packed.translate(HIGH_NIBBLE)
    expanded = bytearray()
    pos = 0
    while len(expanded) < size:
        require(pos < len(nibbles), "truncated fabric token")
        mask = nibbles[pos]
        pos += 1
        first_byte = second_byte = 0
        end = pos + mask.bit_count()
        require(end <= len(nibbles), "truncated fabric literals")
        require(0 not in nibbles[pos:end], "explicit zero in fabric literals")
        if mask & 1:
            first_byte = nibbles[pos]
            pos += 1
        if mask & 2:
            first_byte |= nibbles[pos] << 4
            pos += 1
        if mask & 4:
            second_byte = nibbles[pos]
            pos += 1
        if mask & 8:
            second_byte |= nibbles[pos] << 4
            pos += 1
        expanded.extend((first_byte, second_byte))

    require(expanded[size:] in (b"", b"\xff"), "unexpected final word fill")
    return bytes(expanded[:size]), pos


def pack_fabric(fabric):
    """Encode 16-bit words as a mask followed by their nonzero nibbles."""
    if len(fabric) % 2:
        fabric += b"\xff"
    nibbles = bytearray()
    for low, high in zip(fabric[::2], fabric[1::2]):
        values = (low & 15, low >> 4, high & 15, high >> 4)
        mask_pos = len(nibbles)
        nibbles.append(0)
        mask = 0
        for index, value in enumerate(values):
            if value:
                nibbles.append(value)
                mask |= 1 << index
        nibbles[mask_pos] = mask
    if len(nibbles) % 2:
        nibbles.append(15)
    return bytes(low | high << 4 for low, high in zip(nibbles[::2], nibbles[1::2]))


def decode_body(record, geometry):
    setup_start = geometry.setup_start
    fabric_start = geometry.fabric_start
    require(record[HEADER_END:setup_start] == b"\xff" * (setup_start - HEADER_END),
            "unexpected fill after FPGA header")
    repeated = record[setup_start:fabric_start]
    setup = repeated[::4]
    require(all(repeated[lane::4] == setup for lane in (1, 2, 3)),
            "setup byte copies disagree")
    packed = record[fabric_start:]
    # The final compressed word can consume bits in an apparent erased byte.
    fabric, consumed = unpack_fabric(packed, geometry.pitch * geometry.fabric_frames)
    end = (consumed + 1) // 2
    if consumed % 2:
        require(packed[end - 1] >> 4 == 15, "unexpected high-nibble fill")
    erased = packed[end:]
    require(erased == b"\xff" * len(erased), "unexpected bytes after fabric")
    return setup, fabric, len(erased)


def write_frames(path, label, setup, fabric, geometry):
    with path.open("w", encoding="ascii") as output:
        output.write(f"# {label}: setup and fabric frame payloads in wire byte order\n")
        output.write("# Section  Ordinal (hex)  Data (hex, groups of up to 8 bytes)\n")
        for section, data in (("setup", setup), ("fabric", fabric)):
            for number, offset in enumerate(range(0, len(data), geometry.pitch)):
                frame = data[offset:offset + geometry.pitch]
                require(len(frame) == geometry.pitch and crc(frame, FRAME_SEED) == 0,
                        f"{label}: {section} frame {number:#x} has invalid CRC")
                output.write(f"{section:6} {number:04x} {frame[:-2].hex(' ', -8)}\n")


def encode_body(path, geometry):
    rows = (line.split("#", 1)[0].split() for line in path.read_text("ascii").splitlines())
    rows = (row for row in rows if row)
    sections = []
    for section, count in (("setup", geometry.setup_frames), ("fabric", geometry.fabric_frames)):
        data = bytearray()
        for index in range(count):
            row = next(rows, ())
            label = f"{path.name}: {section} {index:04x}"
            require(list(row[:2]) == [section, f"{index:04x}"], f"{label}: expected row")
            frame = bytes.fromhex("".join(row[2:]))
            require(len(frame) == geometry.pitch - 2, f"{label}: wrong payload width")
            data.extend(with_crc(frame, FRAME_SEED))
        sections.append(data)
    require(next(rows, None) is None, f"{path.name}: unexpected extra rows")
    setup, fabric = sections
    return b"".join(bytes((byte,)) * 4 for byte in setup) + pack_fabric(fabric)


def decode_chain(image, bodies, out, seen):
    starts = [match.start() for match in re.finditer(MARKER, image)]
    require(starts and starts[0] == 0 and len(starts) == len(bodies),
            f"expected {len(bodies)} FPGA record markers")
    records = []
    for body, start, end in zip(bodies, starts, starts[1:] + [len(image)]):
        record = image[start:end]
        header = header_info(record)
        geometry = GEOMETRIES[body]
        setup, fabric, erased = decode_body(record, geometry)
        if body in seen:
            require(seen[body] == (setup, fabric), f"{body}: repeated body differs")
        else:
            write_frames(out / f"{body}.frames", body, setup, fabric, geometry)
            seen[body] = setup, fabric
        records.append({"body": body, "header": header.hex(" ", -8),
                        "erased_bytes": erased})
    return records


def encode_chain(records, bodies, encoded):
    require([record["body"] for record in records] == list(bodies),
            "unexpected FPGA record body order")
    result = bytearray()
    for record in records:
        body = record["body"]
        header = bytes.fromhex(record["header"])
        pad = record["erased_bytes"]
        require(len(header) == 40 and pad >= 0, f"{body}: invalid header or erased byte count")
        result.extend(MARKER)
        result.extend(with_crc(header, 0xffff))
        result.extend(b"\xff" * (GEOMETRIES[body].setup_start - HEADER_END))
        result.extend(encoded[body])
        result.extend(b"\xff" * pad)
    return bytes(result)


def decode_boot(raw, out):
    data = raw.translate(REVERSE_BITS)
    records = []
    pos = 0
    while pos + BOOT_RECORD.size <= len(data):
        length, address = BOOT_RECORD.unpack_from(data, pos)
        pos += BOOT_RECORD.size
        if length == 0:
            erased = data[pos:]
            require(erased == b"\xff" * len(erased), "unexpected bytes after boot terminator")
            return {"records": records, "entry": f"{address:#010x}", "erased_bytes": len(erased)}
        require(pos + length <= len(data), "truncated boot payload")
        name = f"boot-{len(records)}-{address:08x}.bin"
        (out / name).write_bytes(data[pos:pos + length])
        records.append({"address": f"{address:#010x}", "file": name})
        pos += length
    raise ValueError("missing boot terminator")


def encode_boot(boot, source):
    result = bytearray()
    for record in boot["records"]:
        data = (source / record["file"]).read_bytes()
        require(bool(data), "boot record payload is empty")
        result.extend(BOOT_RECORD.pack(len(data), int(record["address"], 0)))
        result.extend(data)
    result.extend(BOOT_RECORD.pack(0, int(boot["entry"], 0)))
    pad = boot["erased_bytes"]
    require(pad >= 0, "negative boot padding")
    result.extend(b"\xff" * pad)
    return result.translate(REVERSE_BITS)


def decode(original, out):
    host = (original / PROM1).read_bytes()
    other = (original / PROM2).read_bytes()
    require(len(other) == BANK_BYTES * 2, "expected two complete PROM2 banks")
    split = host_config_end(header_info(host))
    seen = {}
    out.mkdir(parents=True)
    manifest = {
        "format": 1,
        "host": decode_chain(host[:split], ("host",), out, seen),
        "boot": decode_boot(host[split:], out),
        "banks": [],
    }
    for bank in range(2):
        image = other[bank * BANK_BYTES:(bank + 1) * BANK_BYTES]
        trimmed = image.rstrip(b"\xff")
        fill = (declared_bits(header_info(image)) + 7) // 8
        require(len(trimmed) <= fill <= len(image), f"PROM2 bank {bank}: invalid bit count")
        manifest["banks"].append(decode_chain(image, bank_bodies(bank), out, seen))
    (out / "layout.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="ascii")


def encode(source, out):
    manifest = json.loads((source / "layout.json").read_text("ascii"))
    require(manifest["format"] == 1, "unsupported manifest format")
    require(len(manifest["banks"]) == 2, "expected two PROM2 banks")
    encoded = {body: encode_body(source / f"{body}.frames", geometry)
               for body, geometry in GEOMETRIES.items()}
    host = encode_chain(manifest["host"], ("host",), encoded)
    require(len(host) == host_config_end(header_info(host)), "host FPGA/boot boundary moved")
    banks = [encode_chain(records, bank_bodies(bank), encoded)
             for bank, records in enumerate(manifest["banks"])]
    require(all(len(bank) == BANK_BYTES for bank in banks), "PROM2 bank boundary moved")
    out.mkdir(parents=True)
    (out / PROM1).write_bytes(host + encode_boot(manifest["boot"], source))
    (out / PROM2).write_bytes(b"".join(banks))
    rbf_images = [host, *(bank.rstrip(b"\xff") for bank in banks)]
    for name, image in zip(RBF_NAMES, rbf_images):
        (out / name).write_bytes(image)


def verify(original, rebuilt):
    for name in (PROM1, PROM2, *RBF_NAMES):
        expected = (original / name).read_bytes()
        actual = (rebuilt / name).read_bytes()
        require(expected == actual,
                f"{name}: differs (expected {sha256(expected).hexdigest()}, "
                f"got {sha256(actual).hexdigest()})")
        print(f"{name}: identical ({len(actual):,} bytes, {sha256(actual).hexdigest()})")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    for command, source_help, output_help in (
        ("decode", "directory containing the vendor PROMs", "new directory for the decoded files"),
        ("encode", "directory containing layout.json", "new directory for rebuilt PROMs/RBFs"),
        ("verify", "directory containing both vendor PROMs and all three RBFs", None),
    ):
        sub = commands.add_parser(command)
        sub.add_argument("source", type=Path, help=source_help)
        if output_help:
            sub.add_argument("output", type=Path, help=output_help)
    args = parser.parse_args()
    try:
        if args.command == "decode":
            decode(args.source, args.output)
        elif args.command == "encode":
            encode(args.source, args.output)
        else:
            with TemporaryDirectory(prefix="eqam-roundtrip-") as tmp:
                source = Path(tmp) / "source"
                rebuilt = Path(tmp) / "rebuilt"
                decode(args.source, source)
                encode(source, rebuilt)
                verify(args.source, rebuilt)
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()

