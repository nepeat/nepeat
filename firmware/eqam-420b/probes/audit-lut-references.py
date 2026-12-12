#!/usr/bin/env python3
"""Audit the fixed-placement LUT probes and check the published bit map."""

import argparse
from hashlib import sha256
from pathlib import Path
import re
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from epcs_codec import GEOMETRIES, FRAME_SEED, crc, header_info, require
from cram_features import load_layouts, lut_fields

GEOMETRY = GEOMETRIES["chain-5-8"]
POSTAMBLE_BYTES = 59
REFERENCE_MASK = 0x6996
SITE = "LCCOMB_X10_Y10_N0.LUT_MASK"


def read_fixture(folder):
    raw = (folder / "top.rbf").read_bytes()
    expected_size = GEOMETRY.fabric_start + GEOMETRY.pitch * GEOMETRY.fabric_frames + POSTAMBLE_BYTES
    require(len(raw) == expected_size and raw.endswith(b"\xff" * POSTAMBLE_BYTES),
            f"{folder}: invalid uncompressed RBF size or postamble")
    header_info(raw)
    packed_setup = raw[GEOMETRY.setup_start:GEOMETRY.fabric_start]
    setup = packed_setup[::4]
    require(all(setup == packed_setup[lane::4] for lane in range(1, 4)),
            f"{folder}: setup copies differ")
    fabric = raw[GEOMETRY.fabric_start:-POSTAMBLE_BYTES]
    for section in (setup, fabric):
        require(all(crc(section[start:start + GEOMETRY.pitch], FRAME_SEED) == 0
                    for start in range(0, len(section), GEOMETRY.pitch)),
                f"{folder}: invalid frame CRC")
    return setup, fabric, sha256(raw).hexdigest()


def routing(folder):
    rows = (line.strip() for line in (folder / "top.rcf").read_text().splitlines())
    return [line for line in rows if line and not line.startswith("#")]


def input_permutation(routes):
    connection = re.compile(r"dest = \( my_lut, DATA([A-D]) \)(?:, route_port = DATA([A-D]))?;")
    ports = dict((match[1], match[2] or match[1])
                 for line in routes if (match := connection.fullmatch(line)))
    require(set(ports) == set("ABCD") and set(ports.values()) == set("ABCD"),
            "expected a bijective LUT input permutation in the RCF")
    return tuple(ord(ports[port]) - ord("A") for port in "ABCD")


def differences(baseline, variant):
    for index, (left, right) in enumerate(zip(baseline, variant, strict=True)):
        if left == right:
            continue
        frame, byte = divmod(index, GEOMETRY.pitch)
        if byte < GEOMETRY.pitch - 2:
            for bit in range(8):
                if (left ^ right) & (1 << bit):
                    yield frame, byte, bit, (left >> bit) & 1


def audit(part):
    setup, fabric, digest = read_fixture(part / "base")
    baseline_route = routing(part / "base")
    permutation = input_permutation(baseline_route)
    print(f"{part.name} baseline SHA-256 {digest}")
    print("Logical A/B/C/D uses physical " + "/".join("ABCD"[port] for port in permutation))
    locations = {}
    seen = set()
    for logical in range(16):
        variant = part / f"flip-{logical}"
        require(routing(variant) == baseline_route, f"{variant}: routing differs")
        new_setup, new_fabric, new_digest = read_fixture(variant)
        require(new_setup == setup, f"{variant}: setup differs")
        changes = list(differences(fabric, new_fabric))
        require(len(changes) == 1, f"{variant}: expected one fabric bit, got {len(changes)}")
        frame, byte, bit, base_value = changes[0]
        position = (frame, byte, bit)
        require(position not in seen, f"{variant}: repeated CRAM location {position}")
        seen.add(position)
        inverted = base_value ^ ((REFERENCE_MASK >> logical) & 1)
        physical = sum((logical >> index & 1) << port for index, port in enumerate(permutation))
        locations[physical] = [frame, byte, bit, inverted]
        print(f"  logical {logical:2}, physical {physical:2}: {frame:3} {byte:3} {bit} {inverted}"
              f" SHA-256 {new_digest}")
    return [locations[index] for index in range(16)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("parts", type=Path, nargs="+", help="directories from build-lut-reference.sh")
    args = parser.parse_args()
    layout = load_layouts()["chain-5-8"]
    positions = next(bits for name, bits in lut_fields(layout, GEOMETRY) if name == SITE)
    expected = [[*position, 0] for position in positions]
    for part in args.parts:
        require(audit(part) == expected, f"{part}: published map differs")
    print(f"{SITE}: all 16 physical mask locations matched")


if __name__ == "__main__":
    main()

