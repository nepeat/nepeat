#!/usr/bin/env python3
"""Export die-independent LE carry and output selector positions from Quartus ASMDB."""

import argparse
import json
from pathlib import Path


def build_mapping(document):
    db = document["base"]
    lab = db["block_infos"][dict(db["block_info_map"])[18]]
    frame_count = lab["num_ram_cols"]
    height, width = divmod(lab["simple_block_lists"]["2"], 1 << 16)
    assert (width, height) == (35, 70)

    def local_offsets(arch_type, group_index):
        groups = [
            group
            for group in db["arch_groups"]
            if (group["block_type"], group["arch_type"], group["group_index"]) == (18, arch_type, group_index)
        ]
        (group,) = groups
        paths = group["body"]["Muxed"]["paths"]
        assert len(paths) == 16
        offsets = []
        for (mux_id,) in paths:
            mux = db["muxes"][mux_id]
            (offset,) = mux["bits"]
            row, col = divmod(offset, frame_count)
            assert 0 <= row < height and 0 <= col < width
            offsets.append(row * width + col)
        return offsets

    fields = {
        "carry_input": local_offsets(11, -1),
        "buffer_n_uses_lut": local_offsets(19, 0),
        "buffer_n_plus_1_uses_lut": local_offsets(19, 1),
        "local_line_uses_lut": local_offsets(19, 2),
    }
    assert len({offset for slots in fields.values() for offset in slots}) == 64
    return {str(n * 2): {name: slots[n] for name, slots in fields.items()} for n in range(16)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("asmdb_json", type=Path)
    args = parser.parse_args()
    print(json.dumps(build_mapping(json.loads(args.asmdb_json.read_text())), indent=2))
