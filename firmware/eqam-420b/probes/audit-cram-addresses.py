#!/usr/bin/env python3
"""Compare the flat CRAM in each reference SOF with every mapped RBF bit."""

import argparse
from hashlib import sha256
from pathlib import Path
import sys

import numpy as np

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from cram_address import CRAM_ROWS, cram_to_wire, read_sof_cram, row_to_wire_bit, wire_to_cram
from epcs_codec import GEOMETRIES, require


REFERENCES = {
    "EP3C25E144C8": "chain-5-8",
    "EP4CE22E22C8": "chain-5-8",
    "EP3C80F484C8": "host",
    "EP4CE75F23C8": "host",
    "EP3C120F780C7": "input-bank0",
    "EP4CE115F29C7": "input-bank0",
}


def compare(geometry, base, rbf_name):
    row_count = CRAM_ROWS[geometry.pitch]
    bit_count = geometry.fabric_frames * row_count
    cram = read_sof_cram(base / "output_files/top.sof", bit_count)
    expected = np.unpackbits(np.frombuffer(cram, dtype=np.uint8),
                             bitorder="little", count=bit_count)
    expected = expected.reshape(row_count, geometry.fabric_frames)
    start = geometry.fabric_start
    end = start + geometry.pitch * geometry.fabric_frames
    rbf = (base / rbf_name).read_bytes()
    require(rbf[end:] == b"\xff" * 59, f"{base}: unexpected uncompressed RBF postamble")
    wire = np.unpackbits(np.frombuffer(rbf[start:end], dtype=np.uint8), bitorder="little")
    wire = wire.reshape(geometry.fabric_frames, 8 * geometry.pitch)
    rows = [row_to_wire_bit(geometry, row) for row in range(row_count)]
    require(len(set(rows)) == row_count and max(rows) < (geometry.pitch - 2) * 8,
            f"{base}: CRAM map overlaps payload bits or CRC")
    for row, wire_bit in enumerate(rows):
        address = row * geometry.fabric_frames
        coordinate = cram_to_wire(geometry, address)
        require(coordinate == (geometry.fabric_frames - 1, *divmod(wire_bit, 8))
                and wire_to_cram(geometry, *coordinate) == address, "CRAM inverse mismatch")
    actual = wire[::-1, rows].T
    require(np.array_equal(expected, actual), f"{base}: CRAM map differs from SOF")
    print(f"{base.parent.name}/{base.name}: {bit_count:,} CRAM bits match; "
          f"SOF CRAM SHA-256 {sha256(cram).hexdigest()}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("headers", type=Path, help="directory from build-header-references.sh")
    parser.add_argument("lut_probes", type=Path, nargs="*", help="directories from build-lut-reference.sh")
    args = parser.parse_args()
    for device, body in REFERENCES.items():
        compare(GEOMETRIES[body], args.headers / device, "plain.rbf")
    for part in args.lut_probes:
        for variant in ("route", "base", *(f"flip-{bit}" for bit in range(16))):
            compare(GEOMETRIES["chain-5-8"], part / variant, "top.rbf")


if __name__ == "__main__":
    main()

