#!/usr/bin/env python3
"""Create fixed placements that exercise both register controls per LAB."""

import argparse
from pathlib import Path

SITES = [(14,12,n) for n in range(0,16,2)] + [(26,11,n) for n in range(14,30,2)]
MASKS = [0x8B37,0x4AFC,0x3680,0x85CE,0xFBA7,0x5E74,0xF687,0x3406]
MODES = ("basic", "async", "async-inverted", "async-single", "async-mixed", "sync", "sync-inverted", "enable", "enable-inverted", "clock-inverted", "global", "global-inverted", "global-clear")


def write_probe(path, variant, part="EP3C25F256C6", seed=11):
    path.mkdir(exist_ok=True, parents=True)
    family, primitive = ("Cyclone III", "cycloneiii") if part.startswith("EP3") else ("Cyclone IV E", "cycloneive")
    nets = ["in_a", "in_b", "in_c", "in_d", "clk0", "clk1", "reset0", "reset1", "enable0", "enable1"]
    rtl = [
        f"module top(input {', '.join(nets)}, output [{len(SITES)-1}:0] q);",
        f"wire [{len(SITES)-1}:0] d;",
    ]
    qsf = [
        f'set_global_assignment -name FAMILY "{family}"',
        f"set_global_assignment -name DEVICE {part}",
        "set_global_assignment -name TOP_LEVEL_ENTITY top",
        "set_global_assignment -name VERILOG_FILE top.v",
        "set_global_assignment -name PROJECT_OUTPUT_DIRECTORY output_files",
        "set_global_assignment -name NUM_PARALLEL_PROCESSORS 1",
        f"set_global_assignment -name SEED {seed}",
        'set_global_assignment -name RESERVE_ALL_UNUSED_PINS "AS INPUT TRI-STATED"',
    ]
    promoted = ("clk0", "clk1") if variant in ("global", "global-inverted") else ("reset0",) if variant == "global-clear" else ()
    declines = [net for net in nets[4:] if net not in promoted]
    for net in declines:
        qsf.append(f"set_instance_assignment -name GLOBAL_SIGNAL OFF -to {net}")
    for net in promoted:
        qsf.append(f'set_instance_assignment -name GLOBAL_SIGNAL "GLOBAL CLOCK" -to {net}')
    for index, (x,y,n) in enumerate(SITES):
        domain = (index % 4) // 2
        clock = f"clk{domain}"
        if variant in ("clock-inverted", "global-inverted") and domain == 0:
            clock = "~" + clock
        clear, sclr, enable = "1'b1", "1'b0", "1'b1"
        if variant.startswith("async") or variant in ("global", "global-inverted"):
            if variant != "async-single" or index % 2:
                clear = f"reset{index%2}"
                if variant == "async-inverted" or (variant == "async-mixed" and index%2):
                    clear = "~" + clear
        if variant == "global-clear" and index % 2:
            clear = "reset0" if index < 8 else "~reset0"
        if variant.startswith("sync") and index % 2:
            sclr = "~reset0" if variant == "sync-inverted" else "reset0"
        if variant.startswith("enable"):
            enable = f"enable{domain}"
            if variant == "enable-inverted" and domain == 0:
                enable = "~" + enable
        rtl.extend((
            f"{primitive}_lcell_comb #(.lut_mask(16'h{MASKS[(index+index//8)%len(MASKS)]:04x}), .sum_lutc_input(\"datac\")) lut{index}",
            f"  (.dataa(in_a), .datab(in_b), .datac(in_c), .datad(in_d), .cin(1'b0), .combout(d[{index}]));",
            f"{primitive}_ff #(.power_up(\"low\")) reg{index}",
            f"  (.d(d[{index}]), .clk({clock}), .clrn({clear}), .aload(1'b0), .sclr({sclr}), .sload(1'b0), .asdata(1'b0), .ena({enable}), .q(q[{index}]));",
        ))
        qsf.extend((
            f"set_location_assignment LCCOMB_X{x}_Y{y}_N{n} -to lut{index}",
            f"set_location_assignment FF_X{x}_Y{y}_N{n+1} -to reg{index}",
        ))
    rtl.append("endmodule")
    for name, content in (("top.v",rtl), ("top.qsf",qsf), ("top.qpf",['PROJECT_REVISION = "top"'])):
        (path / name).write_text("\n".join(content) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("mode", choices=MODES, nargs="+")
    parser.add_argument("--part", default="EP3C25F256C6")
    parser.add_argument("--seed", type=int, default=11)
    args = parser.parse_intermixed_args()
    for variant in args.mode:
        if args.part.startswith("EP4"):
            name = f"{args.part}-{variant}"
        elif variant in ("async", "async-inverted", "async-single"):
            name = f"{variant}-v2"
        else:
            name = variant
        path = args.root / name
        if path.exists():
            parser.error(f"project directory already exists: {path}")
        write_probe(path, variant, args.part, args.seed)
