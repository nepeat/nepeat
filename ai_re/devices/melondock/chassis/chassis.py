"""Parametric melondock chassis. `uv run chassis.py` writes print/stl/ and print/step.zip."""
# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["build123d==0.15.0", "trimesh==5.*", "manifold3d==3.*", "numpy==2.*"]
# ///
import math
import shutil
import zipfile

from build123d import (Align, Axis, Box, Cylinder, Plane, Polygon, Pos, RegularPolygon, Rot, chamfer,
                       export_step, export_stl, extrude)

from params import *

LOW = (Align.MIN, Align.MIN, Align.MIN)


def box(x0, x1, y0, y1, z0, z1):
    return Pos(x0, y0, z0) * Box(x1 - x0, y1 - y0, z1 - z0, align=LOW)


def rod(axis, p, d, length):
    """Cylinder from point p along +axis."""
    c = Cylinder(d / 2, length, align=(Align.CENTER, Align.CENTER, Align.MIN))
    turn = {"x": Rot(0, 90, 0), "y": Rot(-90, 0, 0), "z": Rot(0, 0, 0)}[axis]
    return Pos(*p) * turn * c


def prism(points, y0, y1):
    """Polygon in x and z, extruded from y0 to y1."""
    s = extrude(Plane.XZ * Polygon(*points, align=None), y1 - y0)
    return Pos(0, y0 - s.bounding_box().min.Y, 0) * s


def fuse(items):
    items = list(items)
    return items[0] + items[1:] if len(items) > 1 else items[0]


def hexes(axis, u0, u1, v0, v1, at, depth, d=6.0, web=2.0, keep=lambda u, v: True):
    """Hexagonal holes through a wall normal to axis; u, v follow the other two axes in order."""
    pitch = d + web
    r = d / math.sqrt(3)
    cols, rows = int((u1 - u0 - d) / pitch) + 1, int((v1 - v0 - d) / (pitch * 0.866)) + 1
    cu, cv = (u0 + u1) / 2, (v0 + v1) / 2
    out = []
    solid = {"x": Plane.YZ, "y": Plane.XZ, "z": Plane.XY}[axis] * RegularPolygon(r, 6, rotation=30)
    sign = -1 if axis == "y" else 1
    solid = extrude(solid, sign * depth)
    for j in range(rows):
        for i in range(cols):
            u = cu + (i - (cols - 1) / 2) * pitch + (pitch / 2 if j % 2 else 0)
            v = cv + (j - (rows - 1) / 2) * pitch * 0.866
            if u + d / 2 > u1 + 1e-6 or not keep(u, v):
                continue
            pos = {"x": (at, u, v), "y": (u, at, v), "z": (u, v, at)}[axis]
            out.append(Pos(*pos) * solid)
    return out


def fan_corners():
    h = FAN_HOLES / 2
    return [(FAN_X + a * h, FAN_Z + b * h) for a in (-1, 1) for b in (-1, 1)]


PANEL_Y = [IN_Y0 + 12, -70.0 + 38, 14.0]      # panel screws into the floor
LUG_Y = [IN_Y0 + LUG / 2, IN_Y1 - LUG / 2]


FOOT_SCREWS = [(177.5, -48.0), (190.0, -49.2), (179.0, -8.0), (201.0, -8.0)]


def base():
    y0, y1 = IN_Y0 + FIT, IN_Y1 - FIT
    p = box(0, LEN, y0, y1, BOTTOM, RIM_TOP)
    p -= box(RIM, LEN - RIM, y0 + RIM, y1 - RIM, FLOOR_TOP, 0)
    p = p + [rod("z", (x, y, FLOOR_TOP - .1), 8, -BOARD["t"] - FLOOR_TOP + .1) for x, y in BOARD["holes"]]
    # Cable anchor for the 12 V lead: a bar with two tie slots under it.
    ey = EPS_Y
    p += box(206, 216, ey - 16, ey + 16, FLOOR_TOP, .5)
    # Pads for the feet of the partition and the tail duct.
    p += box(174, 196, -56, -39.5, FLOOR_TOP - .1, RIM_TOP)
    p += box(174, 208, -13.3, 5, FLOOR_TOP - .1, RIM_TOP)
    cut = [rod("z", (x, y, -BOARD["t"] - M3_DEPTH), M3_INSERT, 20) for x, y in BOARD["holes"]]
    cut += [box(205, 217, ey + s - 2.5, ey + s + 2.5, -6.5, -3.5) for s in (-10, 10)]
    for y in PANEL_Y:
        cut += [rod("x", (-1, y, RIM_Z), M3_INSERT, 1 + M3_DEPTH), rod("x", (LEN - M3_DEPTH, y, RIM_Z), M3_INSERT, 9)]
    for x in SIDE_X:
        cut += [rod("y", (x, y0 - 1, RIM_Z), M3_INSERT, 1 + M3_DEPTH), rod("y", (x, y1 - M3_DEPTH, RIM_Z), M3_INSERT, 9)]
    # The feet are screwed from below, before the bay goes on. Oversize holes leave 0.4 mm to shift.
    for x, y in FOOT_SCREWS:
        cut += [rod("z", (x, y, BOTTOM - 1), 4.2, 20), rod("z", (x, y, BOTTOM - 1), 6.6, 4.4)]
    # The bracket tongue drops into a pocket.
    cut.append(box(-1, 2.6, -36, 5, BOTTOM + .8, 0))
    # Inserts for the bay below, or for feet if the bay is left out.
    cut += [rod("z", (x, y, BOTTOM - 1), M3_INSERT, 1 + 6) for x in BAY_POST_X for y in (y0 + 5, y1 - 5)]
    # The OCuLink cable turns down to the bay here.
    cut.append(box(184, 216, J1_Y - 11.5, max(J1_Y + 11.5, -13.5), BOTTOM - 1, 0))
    floor_air = hexes("z", 26, 160, -80, 0, BOTTOM - 1, 8,
                      keep=lambda u, v: all(math.hypot(u - a, v - b) > 9 for a, b in BOARD["holes"]))
    return p - cut - floor_air


LEDGE = (-48.0, 12.0)
NOTCH = (-38.5, 5.0)
WINDOWS = [(-14.2, 1.6), (-14.2 - SLOT_PITCH, 1.6 - SLOT_PITCH)]
CLAMP_Y = (-43.5, 8.6)
BUTTON = (-96.0, 26.0)
LEDS = [(-82.0, 26.0), (-74.0, 26.0), (-66.0, 26.0)]   # power, host, fan fault


def panel_blank(x0):
    return box(x0, x0 + PANEL, IN_Y0 + FIT, IN_Y1 - FIT, BOTTOM, IN_Z1 - FIT)


def panel_screws(x0):
    pts = [(y, RIM_Z) for y in PANEL_Y] + [(y, IN_Z1 - LUG / 2) for y in LUG_Y]
    return [rod("x", (x0 - 1, y, z), M3_HOLE, PANEL + 2) for y, z in pts]


def port_panel():
    p = panel_blank(-PANEL)
    p += box(-17, -PANEL + .1, *LEDGE, BRACKET_TOP - 8, BRACKET_TOP)
    p -= box(-20, 1, *NOTCH, BRACKET_TOP, IN_Z1 + 1)
    for y0, y1 in WINDOWS:
        p -= box(-PANEL - 1, 1, y0, y1, 6, BRACKET_TOP - 8)
        # Port cages stand about 3 mm proud of the bracket; this lets them pass when the card lifts out.
        p -= box(-3.6, 1, y0, y1, BRACKET_TOP - 9, BRACKET_TOP + 1)
    cut = panel_screws(-PANEL)
    cut += [rod("z", (-11, y, BRACKET_TOP - M3_DEPTH), M3_INSERT, 9) for y in CLAMP_Y]
    cut.append(rod("x", (-PANEL - 1, *BUTTON), 12.2, 9))
    cut += [rod("x", (-PANEL - 1, *l), 3.1, 9) for l in LEDS]
    cut += [rod("x", (-PANEL - 1, PART_Y0 - 5, z), M3_HOLE, 9) for z in PART_TAB_Z]
    p -= cut
    return p - hexes("x", 8, IN_Y1 - 3, 8, 128, -PANEL - 1, PANEL + 2)


def tail_panel():
    p = panel_blank(LEN)
    ey = EPS_Y
    cut = panel_screws(LEN) + [box(LEN - 1, LEN + 9, ey - 14, ey + 14, 2, 20)]
    return p - cut - hexes("x", -37, IN_Y1 - 3, 8, 128, LEN - 1, PANEL + 2)


def hood():
    x0, x1 = -PANEL, LEN + PANEL
    p = box(x0, x1, IN_Y0 - WALL, IN_Y1 + WALL, BOTTOM, IN_Z1 + WALL)
    p = chamfer(p.edges().filter_by(Axis.X).group_by(Axis.Z)[-1], 2.0)
    p -= box(x0 - 1, x1 + 1, IN_Y0, IN_Y1, BOTTOM - 1, IN_Z1)
    # Corner lugs take the panel screws. The upper pair has a 45 degree underside; the pair near
    # the bed needs a 4 mm high support.
    for y0, y1 in ((IN_Y0 - .1, IN_Y0 + LUG), (IN_Y1 - LUG, IN_Y1 + .1)):
        p += box(0, 9, y0, y1, IN_Z1 - LUG, IN_Z1 + .1)
        p += box(LEN - 9, LEN, y0, y1, IN_Z1 - LUG, IN_Z1 + .1)
        p += prism([(LEN - 8.9, IN_Z1 + .1), (LEN - 8.9, IN_Z1 - LUG), (LEN - 20, IN_Z1 + .1)], y0, y1)
    cut = []
    for y in LUG_Y:
        cut += [rod("x", (-1, y, IN_Z1 - LUG / 2), M3_INSERT, 1 + M3_DEPTH),
                rod("x", (LEN - M3_DEPTH, y, IN_Z1 - LUG / 2), M3_INSERT, 9)]
    for x in SIDE_X:
        cut += [rod("y", (x, IN_Y0 - WALL - 1, RIM_Z), M3_HOLE, WALL + 2), rod("y", (x, IN_Y1 - 1, RIM_Z), M3_HOLE, WALL + 2)]
    r = 58
    cut += hexes("y", FAN_X - r, FAN_X + r, FAN_Z - r, FAN_Z + r, IN_Y0 - WALL - 1, WALL + 2, d=8, web=1.8,
                 keep=lambda u, v: math.hypot(u - FAN_X, v - FAN_Z) < r - 4)
    cut += hexes("z", 24, LEN - 24, -38, 24, IN_Z1 - 1, WALL + 2, d=4.5, web=2.0)
    cut += hexes("y", 24, 192, 14, 128, IN_Y1 - 1, WALL + 2)
    return p - cut


PART_TAB_Z = (30.0, 75.0, 95.0)
DUCT_SCREWS = [(201.5, 27.0), (201.5, 96.5)]        # partition to tail duct, x and z
TAB_X = (101.0, 113.0)
WEB = (-.6, 2.6)                                    # wall in the plane of the card, behind its tail


def partition():
    p = box(FIT, PART_X1, PART_Y0, PART_Y1, PART_Z0, PART_Z1)
    # Plenum: the first fan sits on its rim.
    o, i = FAN / 2 + 1.5, FAN / 2 - 2.5
    ring = box(FAN_X - o, FAN_X + o, FAN_Y, PART_Y0 + .1, FAN_Z - o, FAN_Z + o)
    ring -= box(FAN_X - i, FAN_X + i, FAN_Y - 1, PART_Y0 + 1, FAN_Z - i, FAN_Z + i)
    p += ring
    p += [rod("y", (x, FAN_Y, z), 13, PLENUM + .1) & box(FAN_X - o, FAN_X + o, -99, 0, FAN_Z - o, FAN_Z + o)
          for x, z in fan_corners()]
    # Channel from the plenum to the jet over the port cages. Its roof slopes 45 degrees, no supports.
    x0, x1, (za, zb) = JET_X - 14, FAN_X - o + .1, (JET_Z - 12, JET_Z + 12)

    def tube(x0, x1, g):
        s = extrude(Plane.YZ * Polygon((PART_Y0 + g, za - g), (PART_Y0 + g, zb + g), (PART_Y0 - 4 - .4 * g, zb + g),
                                       (PART_Y0 - 13 - g, zb - 9 + .4 * g), (PART_Y0 - 13 - g, za + 9 - .4 * g),
                                       (PART_Y0 - 4 - .4 * g, za - g), align=None), x1 - x0)
        return Pos(x0 - s.bounding_box().min.X, 0, 0) * s

    p += tube(x0 - 2.4, x1, 2.4) & box(0, 200, -99, PART_Y0 + .1, 0, 200)
    # Flange to the port panel, foot to the base.
    p += box(FIT, 8, PART_Y0 - 10, PART_Y0 + .1, PART_Z0, 100)
    p += box(174, 196, PART_Y0, PART_Y1, RIM_TOP, PART_Z0 + .1)
    p += box(174, 196, PART_Y0 - 10, PART_Y1, RIM_TOP, RIM_TOP + 8)
    p += box(182.8, 185.8, PART_Y0 - 10, PART_Y0 + .1, RIM_TOP, 20)
    cut = [box(OPENING[0], OPENING[1], PART_Y0 - 1, 0, OPENING[2], OPENING[3])]
    cut += [rod("y", (x, FAN_Y - 1, z), M4_INSERT, 1 + M4_DEPTH) for x, z in fan_corners()]
    cut += [rod("x", (-1, PART_Y0 - 5, z), M3_INSERT, 1 + M3_DEPTH) for z in PART_TAB_Z]
    cut += [rod("z", (x, y, RIM_TOP - 1), M3_INSERT, 1 + M3_DEPTH) for x, y in FOOT_SCREWS[:2]]
    cut += [rod("y", (x, PART_Y0 - 1, z), M3_HOLE, 9) for x, z in DUCT_SCREWS]
    cut.append(box(TAB_X[0] - FIT, TAB_X[1] + FIT, PART_Y0 - 1, 0, 11, DUCT_Z0 + DUCT_T + FIT))
    cut += [tube(x0, x1 + 4, 0) & box(0, 200, -99, PART_Y0, 0, 200), rod("y", (JET_X, PART_Y0 - 1, JET_Z), JET_D, 9)]
    # Bleed: cooling air down to the board.
    cut.append(box(BLEED[0], BLEED[1], FAN_Y + 4, FAN_Y + 4 + BLEED[2], 10, 24))
    return p - cut


def tail_duct():
    """Floor, tail wall and web around the card's tail, with a groove that holds the card's edge.
    Prints on its tail wall."""
    tail, y0, x1, z1 = CARD_X0 + CARD_LEN, PART_Y1 + FIT, DUCT_X1, LID_Z0
    zf = DUCT_Z0 + DUCT_T
    edge = BOARD["x1"] + 1.2                                                  # clears the board
    p = box(136, x1, y0, -3, DUCT_Z0, zf) + box(TAB_X[0] - 1, 136.1, y0, -18, DUCT_Z0, zf)
    p += box(118, 136.1, -18.1, -5.4, DUCT_Z0, zf)                            # beside the slot
    p += box(*TAB_X, PART_Y0 + .4, y0 + .1, DUCT_Z0, zf)
    p += box(x1 - 2.4, x1, y0, WEB[1], DUCT_Z0, z1)
    p += box(x1 - 2.4, x1, -12.5, WEB[1], RIM_TOP, DUCT_Z0 + .1)
    p += box(tail + .8, x1, *WEB, DUCT_Z0, z1) + box(edge, x1, *WEB, RIM_TOP, DUCT_Z0 + .1)
    p += box(150, x1, -3.1, WEB[0] + .1, DUCT_Z0, zf) - box(150, tail + .8, -1.2, 0, 0, 99)
    lips = Polygon((tail - 2.5, -3.6), (tail + 5, -3.6), (tail + 8, WEB[0]), (tail + 8, WEB[1]), (tail + 6.5, 3.6),
                   (tail - 2.5, 3.6), align=None)
    p += Pos(0, 0, 24) * extrude(lips, 38)
    p += box(edge, x1, -12.5, WEB[1], RIM_TOP, RIM_TOP + 8)
    # Rails that hold the lower end of the gate.
    p += [box(a, a + 2.4, y0, -18.5, zf - .1, zf + 1.7) for a in (GATE_X - 2.7, GATE_X + GATE_T + .3)]
    # Blocks on the tail wall for the lid and partition screws.
    p += [box(x1 - 10, x1, y0, y0 + 9, z - 4.5, z + 4.5) for _, z in DUCT_SCREWS]
    p += [box(x1 - 10, x1, a, b, z1 - 10, z1) for a, b in ((y0, y0 + 10), (-10.6, WEB[0] + .1))]
    cut = [box(tail - 3, tail + .8, -CARD_T / 2 - .4, CARD_T / 2 + .4, 0, 99)]
    cut += [rod("y", (x, y0 - 1, z), M3_INSERT, 1 + M3_DEPTH) for x, z in DUCT_SCREWS]
    cut += [rod("z", (*s, z1 - M3_DEPTH), M3_INSERT, 9) for s in LID_SCREWS]
    cut += [rod("z", (x, y, RIM_TOP - 1), M3_INSERT, 1 + M3_DEPTH) for x, y in FOOT_SCREWS[2:]]
    cut.append(box(CABLE_NOTCH[0], CABLE_NOTCH[1], -5, 5, CABLE_NOTCH[2], z1 + 1))
    return p - cut


LID_SCREWS = [(DUCT_X1 - 5, PART_Y1 + FIT + 5), (DUCT_X1 - 5, -5.6)]


def duct_lid(slots):
    """Top of the tail duct with the gate that closes the gap over the heatsink. Prints upside down."""
    y0, y1, z0 = PART_Y1 + FIT, WEB[1] + 1, LID_Z0
    end = -CARD_T / 2 - (ONE_SLOT if slots == 1 else TWO_SLOT) - (GATE_GAP if slots == 1 else .6)
    p = box(GATE_X, DUCT_X1, y0, y1, z0, z0 + LID_T)
    p += box(GATE_X, GATE_X + GATE_T, y0, end, DUCT_Z0 + DUCT_T + .4, z0 + .1)
    p += box(GATE_X, DUCT_X1 - 11, y0, y0 + 2.4, z0 - 8, z0 + .1)
    if slots == 1:
        a, b, z = CABLE_NOTCH
        p += box(a + FIT, b - FIT, 0, WEB[1], z + FIT, z0 + .1)
    return p - [rod("z", (*s, z0 - 1), M3_HOLE, 9) for s in LID_SCREWS]


def fan_spacer():
    o, y1 = FAN / 2, FAN_Y - FAN_T
    p = box(FAN_X - o, FAN_X + o, y1 - FAN_GAP, y1, FAN_Z - o, FAN_Z + o)
    p -= rod("y", (FAN_X, y1 - FAN_GAP - 1, FAN_Z), 116, FAN_GAP + 2)
    return p - [rod("y", (x, y1 - FAN_GAP - 1, z), M4_HOLE, FAN_GAP + 2) for x, z in fan_corners()]


def bracket_clamp():
    top = BRACKET_TOP + .9
    p = box(-17, -PANEL, *LEDGE, top, top + 6)
    p += box(-PANEL - .1, 0, NOTCH[0] + FIT, NOTCH[1] - FIT, top, IN_Z1 - FIT)
    p -= [rod("z", (-11, y, top - 1), M3_HOLE, 9) for y in CLAMP_Y]
    return p - hexes("x", NOTCH[0] + 4, NOTCH[1] - 4, top + 8, IN_Z1 - 4, -PANEL - 1, PANEL + 2)


def slot_blank():
    """Vented cover for the second slot position with a single-slot card."""
    y = -SLOT_PITCH
    p = box(0, 1.6, y - 15.6, y + 2.8, BRACKET_BOTTOM + 7.4, BRACKET_TOP)
    p += box(-12, 1.6, y - 15.6, y + 2.8, BRACKET_TOP, BRACKET_TOP + .86)
    return p - hexes("x", y - 14, y + 1.4, 8, 99, -1, 4, d=5, web=1.6)


PLATE_Y = (MODULE["yc"] - 50, MODULE["yc"] + 50)
PLATE_Z = (BAY_IN + 2, BAY_TOP - .4)
PLATE_HOLES = [(y, z) for y in (PLATE_Y[0] + 5, PLATE_Y[1] - 5) for z in (PLATE_Z[0] + 5, PLATE_Z[1] - 5)]
STOP_X, STRAP_X = (22.0, 108.0), (50.0, 82.0)


def bay():
    """Open box under the base for the bought Thunderbolt enclosure."""
    y0, y1 = IN_Y0 - WALL, IN_Y1 + WALL
    x0, x1 = -PANEL, LEN + PANEL
    yc = MODULE["yc"]
    p = box(x0, x1, y0, y1, BAY_BOTTOM, BAY_TOP)
    p -= box(x0 + BAY_WALL, x1 - BAY_WALL, y0 + BAY_WALL, y1 - BAY_WALL, BAY_IN, BAY_TOP + 1)
    for x in BAY_POST_X:
        p += box(x - 5, x + 5, y0 + 1, IN_Y0 + FIT + 10, BAY_IN - .1, BAY_TOP)
        p += box(x - 5, x + 5, IN_Y1 - FIT - 10, y1 - 1, BAY_IN - .1, BAY_TOP)
    # Ribs lift the enclosure so air passes below it.
    p += [box(x - 1.5, x + 1.5, yc - 26, yc + 26, BAY_IN - .1, BAY_IN + BAY_RIB) for x in (12, 66, 122)]
    # Bosses behind the front wall for the port plate.
    p += [box(x0 + 1, x0 + 9, y - 5, y + 5, BAY_IN - .1, BAY_TOP) for y in (PLATE_Y[0] + 5, PLATE_Y[1] - 5)]
    cut = [box(x0 - 1, x0 + BAY_WALL + 1, PLATE_Y[0] + 11, PLATE_Y[1] - 11, BAY_IN + 3, BAY_TOP + 1)]
    cut += [rod("x", (x0 - 1, y, z), M3_INSERT, 1 + M3_DEPTH) for y, z in PLATE_HOLES]
    for x in BAY_POST_X:
        for y in (IN_Y0 + FIT + 5, IN_Y1 - FIT - 5):
            cut += [rod("z", (x, y, BAY_BOTTOM - 1), 7, BAY_H + BAY_FLOOR - 3), rod("z", (x, y, BAY_TOP - 5), M3_HOLE, 9)]
    # Slots for the side stops, and for two 20 mm hook-and-loop straps.
    for s in (-1, 1):
        for x in STOP_X:
            a, b = sorted((yc + s * 29, yc + s * 50))
            cut.append(box(x - 1.7, x + 1.7, a, b, BAY_BOTTOM - 1, BAY_IN + 1))
        cut += [box(x - 11, x + 11, *sorted((yc + s * 40, yc + s * 44)), BAY_BOTTOM - 1, BAY_IN + 1) for x in STRAP_X]
    cut += hexes("y", 60, 156, BAY_IN + 4, BAY_TOP - 4, y0 - 1, WALL + 2)
    cut += hexes("y", 60, 156, BAY_IN + 4, BAY_TOP - 4, y1 - BAY_WALL - 1, WALL + 2)
    cut += hexes("x", -100, 10, BAY_IN + 4, BAY_TOP - 4, x1 - BAY_WALL - 1, WALL + 2)
    # 10 mm rubber feet.
    cut += [rod("z", (x, y, BAY_BOTTOM - .1), 10.6, 1.1) for x in (14, LEN - 14) for y in (y0 + 12, y1 - 12)]
    return p - cut


def port_plate():
    """Replaceable front plate of the bay, with the USB-C opening and a cable tie-down."""
    uy, uz = MODULE["yc"] + MODULE["usb_y"], BAY_IN + BAY_RIB + MODULE["usb_z"]
    x1 = -PANEL
    p = box(x1 - 3, x1, *PLATE_Y, *PLATE_Z)
    p += box(x1 - 27, x1 - 2.9, uy - 9, uy + 9, PLATE_Z[0], uz - 6)
    p -= [rod("x", (x1 - 4, y, z), M3_HOLE, 9) for y, z in PLATE_HOLES]
    p -= box(x1 - 4, x1 + 1, uy - 7.2, uy + 7.2, uz - 5.1, uz + 5.1)
    p -= hexes("x", uy + 12, PLATE_Y[1] - 11, PLATE_Z[0] + 3, PLATE_Z[1] - 3, x1 - 4, 9)
    p -= hexes("x", PLATE_Y[0] + 11, uy - 12, PLATE_Z[0] + 3, PLATE_Z[1] - 3, x1 - 4, 9)
    return p - [box(x1 - 21, x1 - 17, uy + s * 5.5 - 1.2, uy + s * 5.5 + 1.2, PLATE_Z[0] - 1, uz) for s in (-1, 1)]


def module_stop():
    """Side stop for the Thunderbolt enclosure; print four. The straps hold it down."""
    y, x = MODULE["yc"] + MODULE["w"] / 2 + .3, STOP_X[0]
    p = box(x - 8, x + 8, y, y + 13, BAY_IN, BAY_IN + 3) + box(x - 8, x + 8, y, y + 3, BAY_IN, BAY_IN + 18)
    return p - rod("z", (x, y + 8, BAY_IN - 1), M3_HOLE, 9)


# name -> (builder, rotation that puts the part on the bed, copies)
PARTS = {
    "base": (base, Rot(0, 0, 0), 1),
    "port_panel": (port_panel, Rot(0, 90, 0), 1),
    "tail_panel": (tail_panel, Rot(0, -90, 0), 1),
    "hood": (hood, Rot(0, -90, 0), 1),
    "partition": (partition, Rot(-90, 0, 0), 1),
    "fan_spacer": (fan_spacer, Rot(90, 0, 0), 1),
    "tail_duct": (tail_duct, Rot(0, 90, 0), 1),
    "duct_lid_1slot": (lambda: duct_lid(1), Rot(180, 0, 0), 1),
    "duct_lid_2slot": (lambda: duct_lid(2), Rot(180, 0, 0), 0),
    "bracket_clamp": (bracket_clamp, Rot(0, 0, 0), 1),
    "slot_blank": (slot_blank, Rot(0, 90, 0), 1),
    "bay": (bay, Rot(0, 0, 0), 1),
    "port_plate": (port_plate, Rot(0, 90, 0), 1),
    "module_stop": (module_stop, Rot(0, 90, 0), 4),
}


def on_bed(name, solid):
    s = PARTS[name][1] * solid
    b = s.bounding_box()
    return Pos(-(b.min.X + b.max.X) / 2, -(b.min.Y + b.max.Y) / 2, -b.min.Z) * s


def build(names=None):
    return {n: PARTS[n][0]() for n in (names or PARTS)}


def main():
    out = HERE / "print"
    shutil.rmtree(out, ignore_errors=True)
    (out / "stl").mkdir(parents=True)
    step = out / "part.step"
    for name, solid in build().items():
        s = on_bed(name, solid)
        size = s.bounding_box().size
        export_step(s, str(step))
        with zipfile.ZipFile(out / "step.zip", "a", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            z.write(step, f"{name}.step")
        step.unlink()
        export_stl(s, str(out / "stl" / f"{name}.stl"), tolerance=0.05, angular_tolerance=0.3)
        print(f"{name:18} {size.X:6.1f} {size.Y:6.1f} {size.Z:6.1f}  {solid.volume / 1000:6.1f} cm3  solids {len(solid.solids())}")


if __name__ == "__main__":
    main()
