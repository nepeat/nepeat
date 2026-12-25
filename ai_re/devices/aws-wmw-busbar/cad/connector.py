# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0"]
# ///
"""Parametric model of the WMW 12 V bus bar connector and its panel cut-out.

    uv run connector.py              write connector.step and housing.stl
    uv run connector.py --scale 1.004   the same, with the scan's sizes corrected

Sizes come from ../measurements.csv, by row ID. Values below that have no row are guesses and are named ASSUMED.

Frame, in mm: x across the slots, y along the rack bars, z out of the device. The origin is on the
panel face, in the middle of the connector. The bars enter towards -z.
"""

import argparse
import csv
import math
from pathlib import Path

import cadquery as cq

HERE = Path(__file__).resolve().parent

# True size divided by scanned size. 1.0 until caliper readings 1 to 3 are in (../caliper-checklist.md).
SCALE = 1.0

ASSUMED = {
    "flange_length": 70.0,      # over the ends; hidden behind the panel
    "flange_thickness": 3.0,    # hidden
    "screw_pad_diameter": 7.0,  # the bosses the screws go into; hidden under the washers
    "panel_thickness": 1.2,     # cannot exceed W11, the gap from panel face to flange
    "panel_screw_hole": 12.0,   # hidden under the washers
    "panel_corner_radius": 2.0,
    "wall_tip_radius": 0.5,
    "window_floor": 0.0,        # nothing was captured in the centre window; its real depth is unknown
    "contact_thickness": 0.5,   # C9 gives 0.73 as an upper limit
}


def load(scale):
    """Row values by ID. Lengths from the scan are scaled; rows whose source is 'caliper' are used as they are."""
    rows = {}
    with open(HERE.parent / "measurements.csv", newline="") as f:
        for r in csv.DictReader(f):
            k = scale if r["unit"] == "mm" and r["source"] == "scan" else 1.0
            rows[r["id"]] = float(r["value"]) * k
    return rows


def tan(deg):
    return math.tan(math.radians(deg))


def mean(*v):
    return sum(v) / len(v)


def extrude_xz(points, y0, y1):
    """Prism with an x-z outline between two y values."""
    return cq.Workplane("XZ", origin=(0, y0, 0)).polyline(points).close().extrude(-(y1 - y0))


def round_y_edges(body, radius, corners):
    """Fillet the edges parallel to y that pass through the given (x, z) corners."""
    def hit(e):
        c = e.Center()
        return any(math.hypot(c.x - x, c.z - z) < 0.02 for x, z in corners)
    return body.edges("|Y").filter(hit).fillet(radius)


def housing(m):
    flange, tip = -m["W11"], m["W9"]
    nose = flange + m["N1"]
    slot, pitch = mean(m["S1"], m["S2"]), m["S3"]
    column = (pitch - slot) / 2            # slot face on the cage side
    wall = (pitch + slot) / 2              # slot face on the side wall
    floor = tip - mean(m["S5"], m["S6"])
    bevel = tip - m["S7"]                  # where the lead-ins start
    window = m["G11"] / 2
    plate_in, plate_out = m["G4"] / 2, m["G1"] / 2
    base, taper = m["W1"] / 2, tan(mean(m["W7"], m["W8"]))
    top = m["N17"] / 2
    knee = tip - (base - top) / taper
    wall_len = mean(m["W3"], m["W4"]) / 2

    # Side walls. Their outer faces lean in above the knee.
    lead = wall + m["S7"] * tan(mean(m["S9"], m["S12"]))
    body = None
    for s in (-1, 1):
        w = extrude_xz([(s * x, z) for x, z in ((wall, flange), (base, flange), (base, knee), (top, tip), (lead, tip), (wall, bevel))],
                       -wall_len, wall_len)
        w = round_y_edges(w, ASSUMED["wall_tip_radius"], [(s * top, tip), (s * lead, tip)])
        body = w if body is None else body.union(w)
    # Floor of the slots.
    body = body.union(cq.Workplane("XY", origin=(0, 0, flange)).rect(2 * base, 2 * wall_len).extrude(floor - flange))

    # Cage: two columns joined by the block below them.
    lead = column - m["S7"] * tan(mean(m["S10"], m["S11"]))
    step = m["N5"]
    body = body.union(extrude_xz([(-column, flange), (column, flange), (column, bevel), (lead, tip), (-lead, tip), (-column, bevel)],
                                 -plate_in, plate_in))
    # Beyond the window the cage continues at slot width, then narrows to the guide plates.
    half = m["G5"] / 2
    shoulder = bevel + (column - half) / tan(mean(m["S10"], m["S11"]))
    slope = tan(mean(m["G7"], m["G8"], m["G9"], m["G10"]))
    tip_half = m["N16"] / 2
    start = nose - (half - tip_half) / slope
    low = m["N4"] / 2
    outline = [(-low, flange), (low, flange), (half, shoulder), (half, start), (tip_half, nose), (-tip_half, nose), (-half, start), (-half, shoulder)]
    for y0, y1 in ((-plate_out, -plate_in), (plate_in, plate_out)):
        p = extrude_xz(outline, y0, y1)
        body = body.union(round_y_edges(p, m["N8"], [(-tip_half, nose), (tip_half, nose)]))
    block = [(-column, flange), (column, flange), (column, bevel), (half, shoulder), (-half, shoulder), (-column, bevel)]
    for y0, y1 in ((-step, -plate_in), (plate_in, step)):
        body = body.union(extrude_xz(block, y0, y1))

    # Centre window.
    z0 = ASSUMED["window_floor"]
    body = body.cut(cq.Workplane("XY", origin=(0, 0, z0)).rect(2 * window, 2 * plate_in).extrude(nose))

    # Rib, on +y only.
    y1, z1 = m["K2"], m["N7"]
    z2 = z1 + (y1 - plate_out) / tan(m["K1"])
    rib = (cq.Workplane("YZ", origin=(-m["K3"] / 2, 0, 0))
           .polyline([(plate_out - 1, flange), (y1, flange), (y1, z1), (plate_out, z2), (plate_out - 1, z2)]).close().extrude(m["K3"]))
    return body.union(rib)


def flange(m):
    """Drawn as a slot shape. The scan only shows it inside the panel opening."""
    a = ASSUMED
    z = -m["W11"]
    body = (cq.Workplane("XY", origin=(0, 0, z - a["flange_thickness"]))
            .slot2D(a["flange_length"], 2 * m["N6"]).extrude(a["flange_thickness"]))
    pads = (cq.Workplane("XY", origin=(0, 0, z)).pushPoints([(-m["M1"] / 2, 0), (m["M1"] / 2, 0)])
            .circle(a["screw_pad_diameter"] / 2).extrude(m["N11"] - z))
    return body.union(pads)


def contacts(m):
    """28 bent strips at the measured pitch, gap and depth. Placeholders: neither the curve nor the thickness is good enough to copy."""
    tip, t = m["W9"], ASSUMED["contact_thickness"]
    slot = mean(m["S1"], m["S2"])
    floor = tip - mean(m["S5"], m["S6"])
    front, rear = m["C12"] / 2, mean(m["C5"], m["C6"]) / 2
    # (half gap, z), read from the raw depth points and the photos, front to back.
    line = [(slot / 2 - t, tip - 3.4), (front, tip - m["C11"]), (slot / 2 - t - 0.2, tip - 8.0), (rear, tip - m["C7"]), (slot / 2 - t, floor)]
    strip = line + [(x + t, z) for x, z in reversed(line)]
    solids = []
    for cx in (-m["S3"] / 2, m["S3"] / 2):
        for s in (-1, 1):
            for i in range(int(m["C1"])):
                y = (i - (m["C1"] - 1) / 2) * m["C2"]
                solids.append(extrude_xz([(cx + s * x, z) for x, z in strip], y - m["C4"] / 2, y + m["C4"] / 2).val())
    return cq.Workplane(obj=cq.Compound.makeCompound(solids))


def washers(m):
    """The top and the diameter are measured. The underside is drawn on the raised pads of the panel."""
    return (cq.Workplane("XY", origin=(0, 0, m["N11"])).pushPoints([(-m["M1"] / 2, 0), (m["M1"] / 2, 0)])
            .circle(m["M3"] / 2).extrude(m["N9"] - m["N11"]))


def screws(m):
    """Heads only, without the drive recess. The shank and thread are hidden."""
    r, z0, z1 = m["M4"] / 2, m["N9"], m["N10"]
    side = z0 + 0.35 * (z1 - z0)
    head = (cq.Workplane("XZ").moveTo(0, z0).lineTo(r, z0).lineTo(r, side)
            .threePointArc((0.75 * r, z0 + 0.82 * (z1 - z0)), (0.4 * r, z1)).lineTo(0, z1).close().revolve(360, (0, 0, 0), (0, 1, 0)))
    return head.translate((-m["M1"] / 2, 0, 0)).union(head.translate((m["M1"] / 2, 0, 0)))


def panel(m):
    """The panel around the opening, drawn square to the connector and in the middle of its float."""
    t, x = ASSUMED["panel_thickness"], m["M1"] / 2
    top, bottom = m["N14"], -m["N15"]
    notch = top + m["M8"]
    plate = cq.Workplane("XY", origin=(0, 0, -t)).center(0, (notch + 3 + bottom) / 2).rect(2 * (x + 16), notch + 3 - bottom).extrude(t)
    for s in (-1, 1):
        plate = plate.union(cq.Workplane("XY", origin=(s * x, 0, -t)).rect(m["N13"], m["N12"]).extrude(t + m["N11"]).edges("|Z").fillet(3.0))
        plate = plate.cut(cq.Workplane("XY", origin=(s * x, 0, -t)).circle(ASSUMED["panel_screw_hole"] / 2).extrude(2 * t))
    r = ASSUMED["panel_corner_radius"]
    hole = cq.Workplane("XY", origin=(0, 0, -t)).center(0, (top + bottom) / 2).rect(m["M5"], top - bottom).extrude(3 * t).edges("|Z and >Y").fillet(r)
    hole = hole.union(cq.Workplane("XY", origin=(0, 0, -t)).center(0, (top + notch) / 2 - 1).rect(m["M9"], m["M8"] + 2).extrude(3 * t).edges("|Z and >Y").fillet(r))
    return plate.cut(hole)


PARTS = {
    "housing__measured": (housing, (0.25, 0.28, 0.33, 1.0)),
    "flange__seen_only_in_opening": (flange, (0.86, 0.55, 0.20, 1.0)),
    "contacts__position_only_do_not_copy": (contacts, (0.80, 0.50, 0.25, 1.0)),
    "washers__measured_top": (washers, (0.62, 0.64, 0.67, 1.0)),
    "screw_heads__measured": (screws, (0.80, 0.78, 0.70, 1.0)),
    "panel__thickness_and_screw_holes_assumed": (panel, (0.80, 0.82, 0.84, 1.0)),
}


def build(scale=SCALE):
    m = load(scale)
    return {name: (make(m).val(), colour) for name, (make, colour) in PARTS.items()}


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--scale", type=float, default=SCALE)
    ap.add_argument("--out", type=Path, default=HERE)
    args = ap.parse_args()
    parts = build(args.scale)
    asm = cq.Assembly(name="wmw_12v_busbar_connector")
    for name, (shape, colour) in parts.items():
        box = shape.BoundingBox()
        assert shape.isValid(), name
        print(f"{name:42} solids {len(shape.Solids()):2}  {box.xlen:6.2f} x {box.ylen:6.2f} x {box.zlen:6.2f}")
        asm.add(shape, name=name, color=cq.Color(*colour))
    args.out.mkdir(parents=True, exist_ok=True)
    asm.export(str(args.out / "connector.step"))
    dummy = cq.Workplane(obj=parts["housing__measured"][0]).union(cq.Workplane(obj=parts["flange__seen_only_in_opening"][0]))
    cq.exporters.export(dummy, str(args.out / "housing.stl"), tolerance=0.02, angularTolerance=0.2)


if __name__ == "__main__":
    main()
