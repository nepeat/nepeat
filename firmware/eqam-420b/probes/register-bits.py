#!/usr/bin/env python3
"""Export Quartus v20 LAB register fields or show their fitted values."""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
from struct import unpack_from

ARCH = {
    6: "LE_CLEAR_SELECT",
    7: "LE_CLOCK_SELECT",
    9: "LE_USE_SYNC_CLEAR",
    10: "LE_USE_SYNC_LOAD",
    15: "LE_USE_REG_CASCADE_ARM",
    18: "LE_USE_REGISTER_FEEDBACK",
    53: "LAB_ENABLE_CE",
    59: "LAB_ENABLE_SYNC_SIGNALS",
    60: "LAB_PIA_TO_INPUT",
    61: "LAB_CE_FAST_MUX",
    62: "LAB_CLEAR_FAST_MUX",
    63: "LAB_CLOCK_FAST_MUX",
    67: "LAB_SYNC_CLR_FAST_MUX",
    69: "LAB_INVERT",
    70: "LAB_CLR_INVERT_PAIR",
    74: "LAB_SYNC_LOAD_FAST_MUX_MAG",
}
NODE = re.compile(r"(?:(?:label = (?P<label>[^,]+), ))?(?P<kind>[A-Z][A-Z0-9_]*):X(?P<x>\d+)Y(?P<y>\d+)S(?P<slot>\d+)I(?P<index>\d+);")
DEST = re.compile(r"dest = \( (reg\d+), ([A-Z_]+) \)(?:, route_port = \w+)?;")
REG_QSF = re.compile(r"^set_location_assignment FF_X(\d+)_Y(\d+)_N(\d+) -to (reg\d+)$", re.M)
VO_FF = re.compile(r"// Location: FF_X(\d+)_Y(\d+)_N(\d+)\n(?:cycloneiii|cycloneive)_ff (reg\d+)\s*\((.*?)\);", re.S)


def extract(document):
    db = document["base"]
    lab = db["block_infos"][dict(db["block_info_map"])[18]]
    pitch = lab["num_ram_cols"]
    height, width = divmod(lab["simple_block_lists"]["2"], 1 << 16)
    assert (width, height) == (35, 70)
    muxes = db["muxes"]

    def local_offset(bit):
        if bit < 0:
            return bit
        row, col = divmod(bit, pitch)
        assert row < height and col < width
        return row * width + col

    fields = {}
    for group in db["arch_groups"]:
        key = group["arch_type"]
        if group["block_type"] != 18 or key not in ARCH:
            continue
        data = group["body"]["Muxed"]
        fields.setdefault(ARCH[key], {})[group["group_index"]] = {
            "sites": [
                [{"kind": next(iter(muxes[id]["kind"])) if isinstance(muxes[id]["kind"], dict) else muxes[id]["kind"],
                  "bits": [local_offset(bit) for bit in muxes[id]["bits"]]}
                 for id in path]
                for path in data["paths"]
            ],
            "values": [{word: muxes[id]["bits"] if id is not None else None
                        for word,id in setting.items() if word in ("aux", "next_selection")}
                       for setting in data["data"]],
        }
    return fields


def sof_cram(path, size):
    blob = path.read_bytes()
    assert blob[:4] == b"SOF\0"
    pos = 12
    while pos + 6 <= len(blob):
        tag, length = unpack_from("<HI", blob, pos)
        pos += 6
        if tag == 0x11:
            assert length == 12 + (size + 7) // 8
            return blob[pos+12:pos+length]
        pos += length
    raise ValueError("SOF has no CRAM tag")


def rcf_endpoints(path):
    nets = {}
    labels = {}
    way = []
    net = None
    restart = False
    for row in path.read_text().splitlines():
        line = row.strip()
        if line.startswith("signal_name = "):
            net, labels, way, restart = line[14:].removesuffix(" {"), {}, [], False
        elif line.startswith("branch_point = "):
            way = labels[line[15:].removesuffix(";")][:]
            restart = False
        elif match := NODE.fullmatch(line):
            if restart:
                way = []
            restart = False
            point = (match["kind"], int(match["x"]), int(match["y"]), int(match["index"]))
            way.append(point)
            if match["label"]:
                labels[match["label"]] = way[:]
        elif line.startswith("dest = "):
            restart = True
            if match := DEST.fullmatch(line):
                assert match.groups() not in nets
                nets[match.groups()] = (net, way[:])
    return nets


def field_value(data, base, pitch, word, skip_special=False):
    value = 0
    for i, bit in enumerate(word["bits"]):
        if bit < 0:
            if skip_special:
                continue
            raise ValueError(bit)
        dy, dx = divmod(bit, 35)
        address = base + dy * pitch + dx
        value |= ((data[address // 8] >> (address % 8)) & 1) << i
    return value


def survey(mapping, geo, path):
    pitch, height = geo["geometry"] if "geometry" in geo else ((2386,2354) if geo["labs"] == 1539 else (4575,4314) if geo["labs"] == 5079 else (5568,5084))
    placements = {name: (int(x),int(y),(int(n)-1)//2) for x,y,n,name in REG_QSF.findall((path/"top.qsf").read_text())}
    endpoints = rcf_endpoints(path/"top.rcf")
    sof = path/"output_files/top.sof"
    data = sof_cram(sof, pitch*height)
    vo = path/"simulation/modelsim/top.vo"
    print(path.name)
    print("  endpoint classes", sorted(Counter((port,way[-1][0] if way else "~") for (_,port),(_,way) in endpoints.items()).items()))
    for x,y in sorted({site[:2] for site in placements.values()}):
        print(f"  LAB X{x}Y{y}")
        base = (geo["row_anchor"] - y * 70) * pitch + geo["cols"][str(x)]
        for field, groups in mapping.items():
            lab_words = [(g, [field_value(data,base,pitch,word) for word in entry["sites"][0]]) 
                         for g,entry in groups.items() if len(entry["sites"])==1]
            if lab_words:
                print(f"    {field} {sorted(lab_words)}")
        for name, site in sorted(placements.items(),key=lambda row: row[1]):
            if site[:2] != (x,y):
                continue
            n=site[2]
            words = [field_value(data,base,pitch,word,True) for field in ("LE_CLOCK_SELECT","LE_CLEAR_SELECT","LE_USE_SYNC_CLEAR") for word in mapping[field][-1]["sites"][n]]
            print(f"    {name} N{2*n+1} clock/clear/sync={words}")
            for (wire,port),(net,way) in endpoints.items():
                if wire==name and port in ("CLK","ACLR","CLRN","SCLR","ENA","SLOAD"):
                    print(f"      {port} {net}: {[(node[0],node[3]) for node in way[-3:]]}")
    for name in ("top.v", "top.qsf", "top.rcf", "output_files/top.sof", "simulation/modelsim/top.vo"):
        file = path/name
        if file.exists():
            print(f"  {hashlib.sha256(file.read_bytes()).hexdigest()}  {name}")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("asmdb", type=Path)
    cli.add_argument("--geometry", type=Path)
    cli.add_argument("project", type=Path, nargs="*")
    args = cli.parse_intermixed_args()
    mapping = extract(json.loads(args.asmdb.read_text()))
    if args.project:
        geometry = json.loads(args.geometry.read_text())
        for project in args.project:
            survey(mapping, geometry, project)
    else:
        print(json.dumps(mapping,sort_keys=True,indent=2))


if __name__ == "__main__":
    main()
