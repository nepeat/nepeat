#!/usr/bin/env python3
"""Join Quartus routing LAB locations to ASMDB tile origins."""

import argparse
from array import array
import json
from pathlib import Path
import subprocess
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
from epcs_codec import require


LAB_ENUMS = (43, 45, 358)
LAB_BLOCK_TYPE = 18
LAB_HEIGHT = 70


def lab_locations(ddb, routing):
    xs = array("h")
    ys = array("h")
    templates = array("I")
    types = array("h")
    with subprocess.Popen([ddb, "routing-canon", str(routing)], text=True, stdout=subprocess.PIPE) as tool:
        for line in tool.stdout:
            parts = line.split(maxsplit=5)
            if parts[0] == "E":
                xs.append(int(parts[1]))
                ys.append(int(parts[2]))
                templates.append(int(parts[4]) - 1)
            elif parts[0] == "T":
                types.append(int(parts[1]))
        require(tool.wait() == 0, f"{routing}: routing export failed")

    groups = {enum: set() for enum in LAB_ENUMS}
    for x, y, index in zip(xs, ys, templates, strict=True):
        group = groups.get(types[index])
        if group is not None:
            group.add((x, y))
    labs = groups[LAB_ENUMS[0]]
    require(labs and all(group == labs for group in groups.values()),
            f"{routing}: LAB location groups differ")
    return sorted(labs)


def lab_origins(ddb, asmdb):
    result = subprocess.check_output([ddb, "asmdb-canon", str(asmdb)], text=True)
    types = []
    origins = []
    for line in result.splitlines():
        if line.startswith("B "):
            types.append(int(line.split(maxsplit=2)[1]))
        elif line.startswith("L "):
            origins.append([int(value) for value in line.split()[1:]])
    return dict(zip(types, origins, strict=True))[LAB_BLOCK_TYPE]


def derive_layout(locations, origins):
    cols = {}
    ys = {}
    anchors = set()
    for (x, y), origin in zip(locations, origins, strict=True):
        row, column = divmod(origin, 65536)
        require(cols.setdefault(x, column) == column, f"LAB column X{x} has mixed origins")
        ys.setdefault(x, []).append(y)
        anchors.add(row + LAB_HEIGHT * y)
    require(len(anchors) == 1, "LAB rows do not share a common origin rule")
    return {"labs": len(locations), "row_anchor": anchors.pop(), "cols": cols, "ys": ys}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ddb", help="patched ddb executable")
    parser.add_argument("devinfo", type=Path, help="Quartus family directory containing .ddb files")
    parser.add_argument("die", help="Quartus die key")
    args = parser.parse_args()
    prefix = args.devinfo / f"ddb_{args.die}"
    locations = lab_locations(args.ddb, f"{prefix}_routing.ddb")
    origins = lab_origins(args.ddb, f"{prefix}_asmdb.ddb")
    print(json.dumps(derive_layout(locations, origins), indent=2))


if __name__ == "__main__":
    main()

