"""Write hw/thunderwire.kicad_pro: design rules and net classes.

The outer layers follow the 1.6 mm, 1080-prepreg stackup that the open Leaves232 ASM2464PD board was
built on (Huaqiu 04161H02-1080; that board has 4 layers, this one 6 with the same outer prepreg, see
board.py): 85 ohm differential = 4.36 mil trace / 4 mil gap on the outer layers, 3.5 mil minimum
clearance.  110 ohm (1394) and 90 ohm (USB 2.0) are scaled with the usual edge-coupled microstrip
formulas for h = 0.08 mm; have the fab confirm them.
"""
from __future__ import annotations
import json
import sys

CLASSES = {
    #  name      track  clear  dp_w   dp_gap  via    drill
    "Default": (0.100, 0.089, 0.111, 0.102, 0.40, 0.20),
    "HS85":    (0.111, 0.089, 0.111, 0.102, 0.40, 0.20),   # USB4/TB3 lanes, PCIe lane + REFCLK
    "FW110":   (0.090, 0.089, 0.090, 0.250, 0.40, 0.20),   # 1394b TPA/TPB (0.089: B5 / B6 leave between the row-A balls)
    "USB2":    (0.105, 0.089, 0.105, 0.120, 0.40, 0.20),
    "PWR":     (0.250, 0.089, 0.250, 0.150, 0.45, 0.20),
    # nets with a plane or plane polygon.  A class of their own so that the autorouter can be told to leave
    # them alone: every pad is tied by a pour, by mkpcb.py or by stitch.py.
    "PLANE":   (0.250, 0.089, 0.250, 0.150, 0.45, 0.20),   # 0.089: signals leave the FW643E between its outer balls
    "GND":     (0.200, 0.089, 0.200, 0.150, 0.45, 0.20),   # ground links between 0.46 mm ring balls need the minimum
}
PATTERNS = [
    ("HS85", "UTX?_*"), ("HS85", "URX?_*"), ("HS85", "PCIE_TX_*"), ("HS85", "PCIE_RX_*"), ("HS85", "PCIE_CLK_*"),
    ("HS85", "LSI_TX_*"),
    ("FW110", "TPA_?"), ("FW110", "TPB_?"),
    ("USB2", "USB_D?"),
    ("GND", "GND"), ("PLANE", "VBUS"), ("PLANE", "+5V"), ("PLANE", "+3V3"), ("PLANE", "+3V3_FW"), ("PLANE", "+1V05"),
    ("PWR", "+3V3A*"), ("PWR", "+3V3P_FW"), ("PWR", "+1V0*"), ("PWR", "+1V9*"), ("PWR", "+12V_BST"), ("PWR", "FW_VP*"),
    ("PWR", "SW_*"),
]
RULES = {
    "max_error": 0.005, "min_clearance": 0.089, "min_connection": 0.0, "min_copper_edge_clearance": 0.2,
    "min_groove_width": 0.0, "min_hole_clearance": 0.15, "min_hole_to_hole": 0.2, "min_microvia_diameter": 0.2,
    "min_microvia_drill": 0.1, "min_resolved_spokes": 1, "min_silk_clearance": 0.0, "min_text_height": 0.5,
    "min_text_thickness": 0.08, "min_through_hole_diameter": 0.2, "min_track_width": 0.089,
    "min_via_annular_width": 0.1, "min_via_diameter": 0.4, "solder_mask_to_copper_clearance": 0.0,
    "use_height_for_length_calcs": True,
}


def main(path):
    classes = []
    for i, (name, (tw, cl, dw, dg, vd, vr)) in enumerate(CLASSES.items()):
        classes.append({
            "bus_width": 12, "clearance": cl, "diff_pair_gap": dg, "diff_pair_via_gap": 0.25, "diff_pair_width": dw,
            "line_style": 0, "microvia_diameter": 0.3, "microvia_drill": 0.1, "name": name,
            "pcb_color": "rgba(0, 0, 0, 0.000)", "priority": 2147483647 if name == "Default" else i,
            "schematic_color": "rgba(0, 0, 0, 0.000)", "track_width": tw, "via_diameter": vd, "via_drill": vr,
            "wire_width": 6})
    pro = {
        "board": {"3dviewports": [], "design_settings": {
            "defaults": {}, "diff_pair_dimensions": [], "drc_exclusions": [], "rules": RULES,
            # board.py redraws the courtyards of 0201 / 0402 chips at pad outline + 0.04 mm (dense placement),
            # so those footprints differ from the library on purpose
            "rule_severities": {"lib_footprint_mismatch": "ignore"},
            "track_widths": [0.0, 0.09, 0.111, 0.127, 0.2, 0.3, 0.5], "via_dimensions": []},
            "ipc2581": {}, "layer_pairs": [], "layer_presets": [], "viewports": []},
        "boards": [],
        "libraries": {"pinned_footprint_libs": ["thunderwire"], "pinned_symbol_libs": ["thunderwire"]},
        "meta": {"filename": "thunderwire.kicad_pro", "version": 3},
        "net_settings": {"classes": classes, "meta": {"version": 4}, "net_colors": None, "netclass_assignments": None,
                         "netclass_patterns": [{"netclass": c, "pattern": p} for c, p in PATTERNS]},
        "pcbnew": {"last_paths": {}, "page_layout_descr_file": ""},
        "schematic": {"legacy_lib_dir": "", "legacy_lib_list": []},
        "sheets": [], "text_variables": {},
    }
    with open(path, "w") as f:
        json.dump(pro, f, indent=2)
        f.write("\n")
    print("wrote", path)


if __name__ == "__main__":
    main(sys.argv[1])
