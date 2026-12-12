#!/usr/bin/env python3
"""Check carry geometry and prove the fitted reference adders from SOF masks."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from cram_address import CRAM_ROWS, read_sof_cram
from cram_features import load_layouts
from epcs_codec import GEOMETRIES


PARTS = {"ep3c25": "chain-5-8", "ep4ce75": "host", "ep4ce115": "input-bank0"}
COMB = re.compile(
    r"// Location: LCCOMB_X(\d+)_Y(\d+)_N(\d+)\s+"
    r"cyclone(?:iii|ive)_lcell_comb [^\n(]+\(\s*(.*?)\);\s*// synopsys translate_off\s*"
    r"defparam [^;\n]*\.lut_mask = 16'h([0-9A-Fa-f]+);\s*"
    r'defparam [^;\n]*\.sum_lutc_input = "(\w+)";',
    re.S,
)
PORT = re.compile(r"^\s*\.([a-z]+)\(([^)]*)\)", re.M)
INPUT_BUFFER = re.compile(
    r"cyclone(?:iii|ive)_io_ibuf [^\n]+\(\s*\.i\(([^)]*)\),\s*"
    r"\.ibar\([^)]*\),\s*\.o\(([^)]*)\)",
    re.S,
)
OUTPUT_BUFFER = re.compile(
    r"cyclone(?:iii|ive)_io_obuf [^\n]+\(\s*\.i\(([^)]*)\),"
    r"(?:(?!\);).)*?\.o\(([^)]*)\)",
    re.S,
)
OUTPUT_ASSIGN = re.compile(r"^assign (q\[\d+\])\s*=\s*(.*?)\s*;", re.M)


def predecessor(site):
    x, y, n = site
    return (x, y, n - 2) if n else (x, y + 1, 30)


def read_luts(sof, netlist, layout, geometry, controls):
    """Read the SOF masks and carry controls at the fitter's occupied sites."""
    luts = {}
    for x, y, n, assignments, mask, mode in COMB.findall(netlist):
        x, y, n = map(int, (x, y, n))
        tile_col = layout["lab_columns"][str(x)][0]
        tile_row = layout["lab_row_anchor"] - layout["lab_height"] * y

        def read_bit(offset):
            row, col = divmod(offset, layout["lab_width"])
            address = (tile_row + row) * geometry.fabric_frames + tile_col + col
            return sof[address // 8] >> (address % 8) & 1

        source_mask = sum(read_bit(offset) << i
                          for i, offset in enumerate(layout["lut_sites"][str(n)]))
        site = x, y, n
        assert source_mask == int(mask, 16), (site, source_mask, mask)
        bypass = bool(read_bit(controls[str(n)]["carry_input"]))
        ports = {port: wire.strip() for port, wire in PORT.findall(assignments)}
        luts[site] = ports, source_mask, bypass, mode
    assert len(luts) == 39, f"expected 39 fitted LUTs, got {len(luts)}"
    return luts


def compare_carry_edges(luts):
    drivers = {ports["cout"]: site for site, (ports, _, _, _) in luts.items()
               if ports["cout"]}
    counts = Counter()
    for site, (ports, _, bypass, mode) in luts.items():
        assert mode == "cin", (site, mode)
        if bypass:
            assert ports["cin"] == "gnd", (site, ports["cin"])
            counts["grounded chain head"] += 1
            continue
        source = predecessor(site)
        assert drivers[ports["cin"]] == source, (site, source, drivers[ports["cin"]])
        if source[1] != site[1]:
            print(f"  cross-LAB edge {source} -> {site}", flush=True)
            counts["cross-LAB edges"] += 1
        else:
            counts["intra-LAB edges"] += 1
    assert counts == {"grounded chain head": 1, "cross-LAB edges": 2, "intra-LAB edges": 36}
    print(f"  {dict(counts)}", flush=True)


def site_signal(site, port):
    x, y, n = site
    return f"x{x}_y{y}_n{n}_{port}"


def build_miter(netlist, luts):
    lines = ["module decoded(input [37:0] a, b, output [38:0] q);"]
    names = {"gnd": "1'b0", "vcc": "1'b1"}
    names.update({signal.strip(): pad.strip() for pad, signal in INPUT_BUFFER.findall(netlist)})
    for site, (ports, _, _, _) in luts.items():
        for port in ("combout", "cout"):
            if ports[port]:
                names[ports[port]] = site_signal(site, port)

    for site, (ports, mask, bypass, _) in luts.items():
        dataa, datab, datac, datad = (names[ports[f"data{letter}"]] for letter in "abcd")
        cin = "1'b0" if bypass else site_signal(predecessor(site), "cout")
        lut_c = datac if bypass else cin
        lut_mask = site_signal(site, "mask")
        combout = site_signal(site, "combout")
        cout = site_signal(site, "cout")
        lines.extend([
            f"    localparam [15:0] {lut_mask} = 16'h{mask:04x};",
            f"    wire {combout} = {lut_mask}[{{{datad}, {lut_c}, {datab}, {dataa}}}];",
            f"    wire {cout} = {lut_mask}[{{1'b0, {cin}, {datab}, {dataa}}}];",
        ])

    output_buffers = {pad.strip(): source.strip()
                      for source, pad in OUTPUT_BUFFER.findall(netlist)}
    outputs = {output.strip(): signal.strip()
               for output, signal in OUTPUT_ASSIGN.findall(netlist)}
    assert len(outputs) == 39, "missing reference output"
    for output, pad in outputs.items():
        lines.append(f"    assign {output} = {names[output_buffers[pad]]};")
    lines += [
        "endmodule",
        "",
        "module miter(input [37:0] a, b, output ok);",
        "    wire [38:0] actual;",
        "    wire [38:0] expected = {1'b0, a} + {1'b0, b};",
        "    decoded impl(a, b, actual);",
        "    assign ok = actual == expected;",
        "endmodule",
    ]
    return "\n".join(lines) + "\n"


def audit_part(part, path, layouts, controls):
    body = PARTS[part]
    geometry = GEOMETRIES[body]
    sof_file = path / "output_files/top.sof"
    netlist_file = path / "simulation/modelsim/top.vo"
    data = read_sof_cram(sof_file, geometry.fabric_frames * CRAM_ROWS[geometry.pitch])
    netlist = netlist_file.read_text("ascii")
    luts = read_luts(data, netlist, layouts[body], geometry, controls)
    print(f"{part}: {len(luts)} fitted LUT masks agree", flush=True)
    compare_carry_edges(luts)
    (path / "decoded-carry.v").write_text(build_miter(netlist, luts), "ascii")
    with (path / "carry-proof.txt").open("w", encoding="ascii") as transcript:
        process = subprocess.run(
            ["yosys", "-Q", "-T", "-p",
             "read_verilog decoded-carry.v; hierarchy -top miter; flatten; proc; opt; "
             "sat -verify -prove ok 1 -set-def-inputs"],
            cwd=path, stdout=transcript, stderr=subprocess.STDOUT, check=False,
        )
    if process.returncode:
        raise ValueError(f"{part}: carry proof failed, see {path / 'carry-proof.txt'}")
    print("  Yosys SAT proved all 39 outputs equal the unsigned sum of the 38-bit inputs.")
    for file in (path / "top.v", path / "top.qsf", sof_file, netlist_file,
                 path / "decoded-carry.v"):
        print(f"  {sha256(file.read_bytes()).hexdigest()}  {file.relative_to(path)}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build_root", type=Path, help="directory created by build-carry-references.sh")
    args = parser.parse_args()
    controls = json.loads((ROOT / "lab-control-bits.json").read_text("ascii"))
    layouts = load_layouts()
    for part in PARTS:
        audit_part(part, args.build_root / part, layouts, controls)


if __name__ == "__main__":
    main()
