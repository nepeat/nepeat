#!/usr/bin/env python3
"""Export physical Cyclone III/IV E LUT input fields from a Quartus ASM database decode."""

import argparse
import json
from pathlib import Path


def build_mapping(document):
    db = document["base"]
    lab = db["block_infos"][dict(db["block_info_map"])[18]]
    geometry = lab["num_ram_cols"]
    block_height, block_width = divmod(lab["simple_block_lists"]["2"], 1 << 16)
    assert (block_width, block_height) == (35, 70)
    groups = {
        group["group_index"]: group["body"]["Muxed"]
        for group in db["arch_groups"]
        if (group["block_type"], group["arch_type"]) == (18, 21)
    }
    assert set(groups) == {0,1,2,3}
    muxes = db["muxes"]
    mapped_addresses = set()
    ports = {}
    for port, group in sorted(groups.items()):
        setting = group["data"][0]
        assert setting["arch_value"] and setting["aux"] is not None and setting["next_selection"] is not None
        primary = muxes[setting["aux"]]["bits"]
        secondary = muxes[setting["next_selection"]]["bits"]
        assert len(primary) == len(secondary) == 54
        words = {
            (1 << index, code): source
            for source, (index, code) in enumerate(zip(primary, secondary, strict=True))
            if index >= 0
        }
        assert len(words) == sum(index >= 0 for index in primary)
        assert len(group["paths"]) == 16
        paths = {}
        for n, (onehot_id, binary_id) in enumerate(group["paths"]):
            assert muxes[onehot_id]["kind"] == {"MappedSimple": {"map": setting["aux"]}}
            assert muxes[binary_id]["kind"] == "Encoded"
            onehot = muxes[onehot_id]["bits"]
            binary = muxes[binary_id]["bits"]
            assert all(first < 1 << len(onehot) and 0 <= second < 1 << len(binary)
                       for first, second in words)
            local = []
            for offset in [*onehot, *binary]:
                row, column = divmod(offset, geometry)
                assert 0 <= row < block_height and 0 <= column < block_width
                bit = row * block_width + column
                assert bit not in mapped_addresses, (port,n,bit)
                mapped_addresses.add(bit)
                local.append(bit)
            paths[str(n*2)] = [local[:len(onehot)],local[len(onehot):]]
        ports["ABCD"[port]] = {
            "selectors": paths,
            # Address (onehot, binary) -> raw ASMDB source number.
            "select_codes": [[first,second,source] for (first,second),source in sorted(words.items())],
        }
    return {"arch_type": "LE_LUT_INPUT", "lab_width": block_width, "lab_height": block_height, "ports": ports}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("asmdb_json", type=Path)
    args = parser.parse_args()
    data = json.loads(args.asmdb_json.read_text())
    print(json.dumps(build_mapping(data), indent=2))


if __name__ == "__main__":
    main()

