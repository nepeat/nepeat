#!/usr/bin/env python3
"""Compare Quartus reference RBFs with the EQAM-420B record headers."""

import argparse
import sys
from collections import defaultdict
from hashlib import sha256
from pathlib import Path

release = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(release))
from epcs_codec import (
    MARKER, RBF_NAMES, GEOMETRIES, FRAME_SEED, crc, header_info,
    declared_bits, decode_body, pack_fabric, require,
)


def planes(header):
    return tuple(sum((byte >> plane & 1) << index for index, byte in enumerate(header))
                 for plane in (1, 2, 3))


def describe(values):
    return " ".join(f"{value:010x}" for value in values)


CANDIDATES = {
    "EP3C25E144C8": "chain-5-8",
    "EP4CE22E22C8": "chain-5-8",
    "EP3C80F484C8": "host",
    "EP4CE75F23C8": "host",
    "EP3C120F780C7": "input-bank0",
    "EP4CE115F29C7": "input-bank0",
}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("tests", type=Path, help="directory from build-header-references.sh")
tests = parser.parse_args().tests
for device, label in CANDIDATES.items():
    path = tests / device
    geometry = GEOMETRIES[label]
    compressed = (path / "compressed.rbf").read_bytes()
    plain = (path / "plain.rbf").read_bytes()
    setup, fabric, erased = decode_body(compressed, geometry)
    end = len(compressed) - erased
    require(pack_fabric(fabric) == compressed[geometry.fabric_start:end],
            f"{device}: compressed fabric differs after re-encoding")
    plain_header = header_info(plain)
    for frames, count in ((setup, geometry.setup_frames), (fabric, geometry.fabric_frames)):
        require(len(frames) == geometry.pitch * count and
                all(crc(frames[i:i + geometry.pitch], FRAME_SEED) == 0
                    for i in range(0, len(frames), geometry.pitch)), f"{device}: invalid frames")
    plain_setup = plain[geometry.setup_start:geometry.fabric_start]
    require(all(plain_setup[lane::4] == setup for lane in range(4)), f"{device}: setup differs")
    require(plain[geometry.fabric_start:geometry.fabric_start + len(fabric)] == fabric,
            f"{device}: fabric differs")
    plain_tail = plain[geometry.fabric_start + len(fabric):]
    require(plain_tail == b"\xff" * 59, f"{device}: unexpected uncompressed trailer")

    compressed_header = header_info(compressed)
    compressed_planes, plain_planes = planes(compressed_header), planes(plain_header)
    require((compressed_planes[0] ^ plain_planes[0]) & 0xff0000 == 0,
            f"{device}: part tag differs between compression modes")
    print(f"{device} {len(plain) * 8} plain bits, {len(plain_tail)} FF tail bytes; "
          f"{len(compressed)} compressed bytes, {erased} FF tail bytes")
    print(f"  compressed length field {declared_bits(compressed_header):#x}")
    print(f"  planes 1-3 compressed {describe(compressed_planes)}")
    print(f"  planes 1-3 plain      {describe(plain_planes)}")
    print(f"  SHA256 plain {sha256(plain).hexdigest()}")
    print(f"  SHA256 packed {sha256(compressed).hexdigest()}")

seen = defaultdict(set)
print("EQAM records (header planes 1-3, duplicates collapsed)")
for i, name in enumerate(RBF_NAMES):
    image = (release / "1.1.13" / name).read_bytes()
    record = [0]
    while (next_ := image.find(MARKER, record[-1] + len(MARKER))) != -1:
        record.append(next_)
    for position, offset in enumerate(record, start=1):
        header = header_info(image[offset:])
        value = planes(header)
        key = "host" if i == 0 else "input" if position <= 2 else "middle" if position <= 4 else "last"
        if value not in seen[key]:
            seen[key].add(value)
            print(f"  {name} record {position} {key:6} {describe(value)}")

