#!/usr/bin/env python3
"""Build and audit nine coded LUT-mask variations on one fixed Cyclone LAB."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
from random import Random
import re
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from cram_address import CRAM_ROWS, cram_to_wire, read_sof_cram
from epcs_codec import GEOMETRIES, require


PARTS = {
    "EP3C25F256C6": ("Cyclone III", "cycloneiii", "chain-5-8"),
    "EP4CE75F23C8": ("Cyclone IV E", "cycloneive", "host"),
    "EP4CE115F29C7": ("Cyclone IV E", "cycloneive", "input-bank0"),
}
SITE_COUNT = 16
VARIANTS = 9
LAB_WIDTH = 35
LAB_HEIGHT = 70
PORT_ORDER = "ABCD"
MASK = re.compile(r"\.lut_mask\(16'h([0-9a-f]+)\).*?\s+lut_(\d+)")
INPUT_ROUTE = re.compile(r"dest = \( lut_(\d+), DATA([A-D]) \)(?:, route_port = DATA([A-D]))?;")
BUILD = """#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

quartus() {
    local tool=$1
    if ! "$@" > "$tool.log" 2>&1; then
        tail -40 "$tool.log" >&2
        return 1
    fi
}

for variant in route base v{0..8}; do
    (
        cd "$variant"
        echo "$variant"
        if [[ $variant != route ]]; then
            cp ../route/top.rcf routing.rcf
            awk '/^set_location_assignment (IOIBUF_|IOOBUF_|PIN_)/' ../route/top.qsf >> top.qsf
        fi
        quartus quartus_map top --read_settings_files=on
        quartus quartus_fit top --read_settings_files=on
        quartus quartus_asm top --read_settings_files=on
        quartus quartus_cpf -o options.txt -c output_files/top.sof top.rbf
        quartus quartus_cdb top --back_annotate=routing
    )
done
"""

HOLDOUT = """#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
quartus_map top > quartus_map.log 2>&1
quartus_fit top > quartus_fit.log 2>&1
quartus_cdb top --back_annotate=routing > quartus_cdb.log 2>&1
printf '%s\\n' PDB_ASCII_DUMP=on > quartus.ini
quartus_asm top > quartus_asm.log 2>&1
"""


def varies(mask, argument):
    return any((mask >> index & 1) != (mask >> (index ^ (1 << argument)) & 1)
               for index in range(16))


def mask_sets():
    rng = Random(420)
    flips = [[sum((((site * 16 + bit + 1) >> variant) & 1) << bit for bit in range(16))
              for site in range(SITE_COUNT)] for variant in range(VARIANTS)]

    while True:
        baseline = [rng.randrange(65536) for _ in range(SITE_COUNT)]
        variants = [baseline] + [[mask ^ flip for mask, flip in zip(baseline, group)]
                                 for group in flips]
        if all(len(set(group)) == SITE_COUNT and
               all(varies(mask, port) for mask in group for port in range(4))
               for group in variants):
            return [baseline] + variants


def verilog(primitive, masks):
    lines = [f"module top(input in_a, in_b, in_c, in_d, output [{len(masks) - 1}:0] q);"]
    for site, mask in enumerate(masks):
        lines.extend((f"  {primitive}_lcell_comb #(.lut_mask(16'h{mask:04x}), .sum_lutc_input(\"datac\"))",
                      f"    lut_{site} (.dataa(in_a), .datab(in_b), .datac(in_c), .datad(in_d),",
                      f"              .cin(1'b0), .combout(q[{site}]));"))
    return "\n".join([*lines, "endmodule", ""])


def project_settings(part):
    family, _, _ = PARTS[part]
    return f"""set_global_assignment -name FAMILY "{family}"
set_global_assignment -name DEVICE {part}
set_global_assignment -name TOP_LEVEL_ENTITY top
set_global_assignment -name VERILOG_FILE top.v
set_global_assignment -name PROJECT_OUTPUT_DIRECTORY output_files
set_global_assignment -name SEED 1
set_global_assignment -name NUM_PARALLEL_PROCESSORS 1
set_global_assignment -name RESERVE_ALL_UNUSED_PINS "AS INPUT TRI-STATED"
set_global_assignment -name STRATIX_DEVICE_IO_STANDARD "3.3-V LVTTL"
set_global_assignment -name USE_CHECKSUM_AS_USERCODE OFF
set_global_assignment -name STRATIX_JTAG_USER_CODE FFFFFFFF
"""


def write_project(root, primitive, qsf, masks):
    root.mkdir(parents=True)
    (root / "top.qpf").write_text('PROJECT_REVISION = "top"\n')
    (root / "top.qsf").write_text(qsf)
    (root / "top.v").write_text(verilog(primitive, masks))


def prepare(root, part, x, y):
    _, primitive, _ = PARTS[part]
    qsf = project_settings(part)
    qsf += "".join(f"set_location_assignment LCCOMB_X{x}_Y{y}_N{site * 2} -to lut_{site}\n"
                   for site in range(SITE_COUNT))
    locked = ('set_global_assignment -name ROUTING_BACK_ANNOTATION_MODE NORMAL\n'
              'set_global_assignment -name ROUTING_BACK_ANNOTATION_FILE routing.rcf\n')
    labels = ("route", "base", *(f"v{index}" for index in range(VARIANTS)))
    for label, masks in zip(labels, mask_sets(), strict=True):
        variant = root / label
        write_project(variant, primitive, qsf if label == "route" else qsf + locked, masks)
        (variant / "options.txt").write_text("bitstream_compression=off\n")
    (root / "build.sh").write_text(BUILD)


def prepare_holdout(root, part, grid):
    _, primitive, _ = PARTS[part]
    layout = json.loads(grid.read_text())
    rng = Random(11575)
    masks = []
    qsf = project_settings(part)
    for index, (x, ys) in enumerate(layout["ys"].items()):
        y = rng.choice(ys)
        site = 2 * (index % SITE_COUNT)
        qsf += f"set_location_assignment LCCOMB_X{x}_Y{y}_N{site} -to lut_{index}\n"
        mask = rng.randrange(65536)
        while mask in masks or not all(varies(mask, port) for port in range(4)):
            mask = rng.randrange(65536)
        masks.append(mask)
    write_project(root, primitive, qsf, masks)
    (root / "build.sh").write_text(HOLDOUT)


def rcf(root):
    return [line for raw in (root / "top.rcf").read_text().splitlines()
            if (line := raw.strip()) and not line.startswith("#")]


def minterm_permutations(route):
    ports = defaultdict(dict)
    for line in route:
        if match := INPUT_ROUTE.fullmatch(line):
            site, logical, physical = match.groups()
            ports[int(site)][logical] = PORT_ORDER.index(physical or logical)
    require(set(ports) == set(range(SITE_COUNT)), "RCF has incomplete LUT inputs")
    permutations = {}
    for site, pins in ports.items():
        require(set(pins) == set(PORT_ORDER) and set(pins.values()) == set(range(4)),
                f"RCF has no bijective input permutation for lut_{site}")
        order = [pins[pin] for pin in PORT_ORDER]
        permutations[site] = [sum((minterm >> index & 1) << pin for index, pin in enumerate(order))
                              for minterm in range(16)]
    return permutations


def read_reference(path, geometry):
    bits = CRAM_ROWS[geometry.pitch] * geometry.fabric_frames
    return read_sof_cram(path / "output_files/top.sof", bits), (path / "top.rbf").read_bytes()


def audit(root, part, x, y, grid):
    _, _, body = PARTS[part]
    geometry = GEOMETRIES[body]
    count = geometry.fabric_frames
    layout = json.loads(grid.read_text())
    require(y in layout["ys"][str(x)], "the requested LAB is absent from the grid")
    row_start = layout["row_anchor"] - LAB_HEIGHT * y
    column_start = layout["cols"][str(x)]
    route = rcf(root / "base")
    permutations = minterm_permutations(route)
    masks = {int(site): int(mask, 16)
             for mask, site in MASK.findall((root / "base/top.v").read_text())}
    require(set(masks) == set(permutations), "missing baseline masks")
    baseline, base_rbf = read_reference(root / "base", geometry)
    signatures = defaultdict(int)
    for index in range(VARIANTS):
        variant = root / f"v{index}"
        require(rcf(variant) == route, f"{variant}: routing changed")
        cram, rbf = read_reference(variant, geometry)
        changes = 0
        for position, (a, b) in enumerate(zip(baseline, cram, strict=True)):
            difference = a ^ b
            while difference:
                bit = (difference & -difference).bit_length() - 1
                address = 8 * position + bit
                frame, byte, lane = cram_to_wire(geometry, address)
                offset = geometry.fabric_start + frame * geometry.pitch + byte
                require((base_rbf[offset] >> lane & 1) == (a >> bit & 1) and
                        (rbf[offset] >> lane & 1) == (b >> bit & 1),
                        f"{variant}: CRAM and RBF mask bits disagree")
                signatures[address] |= 1 << index
                changes += 1
                difference &= difference - 1
        print(f"v{index}: {changes} changed bits, SHA-256 SOF CRAM {sha256(cram).hexdigest()}",
              file=sys.stderr)
    require(len(signatures) == SITE_COUNT * 16 and set(signatures.values()) == set(range(1, 257)),
            f"{part}: missing, duplicate or extra CRAM change signatures")
    recovered = {str(site * 2): [None] * 16 for site in range(SITE_COUNT)}
    for address, signature in signatures.items():
        site, logical = divmod(signature - 1, 16)
        location = permutations[site][logical]
        row, column = divmod(address, count)
        require(row_start <= row < row_start + LAB_HEIGHT and
                column_start <= column < column_start + LAB_WIDTH,
                f"{part}: changed mask bit outside LAB ({x},{y})")
        value = baseline[address // 8] >> (address % 8) & 1
        require(value == (masks[site] >> logical & 1), f"{part}: inverted mask bit")
        recovered[str(site * 2)][location] = (row - row_start) * LAB_WIDTH + column - column_start
    print(json.dumps(recovered, indent=2))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("prepare", "prepare-holdout", "audit"))
    parser.add_argument("part", choices=PARTS)
    parser.add_argument("scratch", type=Path)
    parser.add_argument("--lab", nargs=2, type=int, metavar=("X", "Y"), default=(10, 10))
    parser.add_argument("--grid", type=Path, help="grid from derive-lab-grid.py, required for audit")
    args = parser.parse_args()
    x, y = args.lab
    if args.mode == "prepare":
        prepare(args.scratch, args.part, x, y)
    else:
        require(args.grid is not None, "--grid is required")
        if args.mode == "prepare-holdout":
            prepare_holdout(args.scratch, args.part, args.grid)
        else:
            audit(args.scratch, args.part, x, y, args.grid)


if __name__ == "__main__":
    main()

