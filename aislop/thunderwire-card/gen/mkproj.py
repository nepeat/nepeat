"""Write hw/thunderwire.kicad_pro: design rules and net classes.

The outer layers keep the 1080 prepreg (0.076 mm to the nearest plane) of the stackup that the open
Leaves232 ASM2464PD board was built on (Huaqiu 04161H02-1080, 1.6 mm, 4 layers); this board has 6 layers
in 0.8 mm (see board.py), and since the outer prepreg decides the outer-layer impedance, the pair
geometry is the parent's: 85 ohm differential = 4.36 mil trace / 4 mil gap, 3.5 mil minimum clearance.  110 ohm (1394) and 90 ohm (USB 2.0) are scaled with the usual edge-coupled microstrip
formulas for h = 0.08 mm; have the fab confirm them.
"""
from __future__ import annotations
import json
import sys

CLASSES = {
    #  name      track  clear  dp_w   dp_gap  via    drill
    "Default": (0.100, 0.089, 0.111, 0.102, 0.45, 0.20),
    "HS85":    (0.111, 0.089, 0.111, 0.102, 0.45, 0.20),   # USB4/TB3 lanes, PCIe lane + REFCLK
    "FW110":   (0.090, 0.089, 0.090, 0.250, 0.45, 0.20),   # 1394b TPA/TPB (0.089: B5 / B6 leave between the row-A balls)
    "USB2":    (0.105, 0.089, 0.105, 0.120, 0.45, 0.20),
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
# No via pad under 0.45 mm: with one, JLCPCB charges a multilayer board with 0.2 mm holes extra (README.md).
RULES = {
    "max_error": 0.005, "min_clearance": 0.089, "min_connection": 0.0, "min_copper_edge_clearance": 0.2,
    "min_groove_width": 0.0, "min_hole_clearance": 0.15, "min_hole_to_hole": 0.2, "min_microvia_diameter": 0.2,
    "min_microvia_drill": 0.1, "min_resolved_spokes": 1, "min_silk_clearance": 0.0, "min_text_height": 0.5,
    "min_text_thickness": 0.08, "min_through_hole_diameter": 0.2, "min_track_width": 0.089,
    "min_via_annular_width": 0.1, "min_via_diameter": 0.45, "solder_mask_to_copper_clearance": 0.0,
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
    # The plug's outermost contacts lie 0.11 mm from the sides of the tongue they straddle (pads to 2.94 mm
    # from the centre line, tongue 3.05 mm: Molex's own board layout, and Framework's).  Everything else
    # keeps the 0.2 mm.
    dru = path.replace(".kicad_pro", ".kicad_dru")
    with open(dru, "w") as f:
        f.write('(version 1)\n\n(rule "plug contacts beside the edges of their tongue"\n'
                "  (condition \"A.memberOfFootprint('J1') && A.Type == 'Pad'\")\n"
                "  (constraint edge_clearance (min 0.1mm)))\n")
    print("wrote", dru)


if __name__ == "__main__":
    main(sys.argv[1])
