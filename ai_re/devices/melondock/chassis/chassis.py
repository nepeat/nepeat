"""Parametric 1U melondock chassis. `uv run chassis.py` writes print/stl/ and print/step.zip."""
# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["build123d==0.15.0", "trimesh==5.*", "manifold3d==3.*", "numpy==2.*"]
# ///
import math
import shutil
import zipfile

from build123d import (Align, Axis, Box, Cone, Cylinder, Plane, Polygon, Pos, RegularPolygon, Rot, chamfer, export_step, export_stl,
                       extrude, fillet)

from params import *

LOW = (Align.MIN, Align.MIN, Align.MIN)
BASE = (Align.CENTER, Align.CENTER, Align.MIN)
TURN = {"x": Rot(0, 90, 0), "-x": Rot(0, -90, 0), "y": Rot(-90, 0, 0), "-y": Rot(90, 0, 0), "z": Rot(0, 0, 0), "-z": Rot(180, 0, 0)}


def box(x0, x1, y0, y1, z0, z1):
    return Pos(x0, y0, z0) * Box(x1 - x0, y1 - y0, z1 - z0, align=LOW)


def rod(axis, p, d, length):
    """Cylinder from point p along the axis."""
    return Pos(*p) * TURN[axis] * Cylinder(d / 2, length, align=BASE)


def sunk(axis, p, length):
    """Clearance hole for a countersunk M3 screw; p is the middle of the screw head's face."""
    s = Cylinder(M3_HOLE / 2, length, align=BASE) + Cone(3.25, M3_HOLE / 2, 1.55, align=BASE)
    return Pos(*p) * TURN[axis] * (s + Pos(0, 0, -1) * Cylinder(3.25, 1.001, align=BASE))


def plan(points, z0, z1):
    """Polygon in X and Y, extruded from z0 to z1."""
    return Pos(0, 0, z0) * extrude(Polygon(*points, align=None), z1 - z0)


def fuse(items):
    items = list(items)
    return items[0] + items[1:] if len(items) > 1 else items[0]


def slots(y0, y1, z0, z1, x0, x1, w=5.0, web=1.5, r=2.4):
    """Upright slots with round corners through a wall normal to X."""
    n = int((y1 - y0 + web) / (w + web) + 1e-6)
    first = (y0 + y1) / 2 - (n - 1) * (w + web) / 2
    out = []
    for i in range(n):
        y = first + i * (w + web)
        s = box(x0, x1, y - w / 2, y + w / 2, z0, z1)
        out.append(fillet(s.edges().filter_by(Axis.X), r))
    return out


# Screws. Everything is M3 countersunk into heat-set inserts.
FRONT_Y = [101.0, 45.0, 4.6]                                 # front panel into the tray, at SCREW_Z
REAR_Y = [-23.5, -44.0, -76.3]                               # rear panel into the tray, at SCREW_Z
SIDE_X, SIDE_Z = [15.0, 150.0], 6.8                          # lid wall into the tray
FLANGE_X = 210.2                                             # rear panel's side flange, low into the tray, high into the lid; between the fan screws
FLANGE_Z = (SIDE_Z, 33.6)
LUGS = [(4.8, SENSOR[1]), (4.8, -63.1)]                      # lid into the front panel
POSTS = [(190.0, -22.3), (227.0, -76.3)]                     # lid into the tray
FEET_AT = [(20, 60), (20, -72), (112, 92), (112, -72), (195, -72), (212, 40), (212, -8)]
CLAMP_Y = (EPS_Y - 12.7, EPS_Y + 12.7)
EPS_X0 = X1 - EPS[0]                                         # wire end of the 12 V socket
CABLE_NOTCH = (205.5, 218.5, 26.0)                           # fan leads: X, and Z from
BUTTON = (-65.4, 24.4)
LEDS = [(-77.9, 20.8), (-77.9, 25.2), (-77.9, 29.6)]         # power, host, fan fault
TIE_Y = (PORT[1] - 13.0, PORT[1] + 13.0)                      # cable support into the front panel


FAN_SCREWS = [(y + a * FAN_HOLES / 2, FAN_Z + a * FAN_HOLES / 2) for y in FAN_Y for a in (-1, 1)]    # Y and Z, two per fan


def fan_screw_room():
    """Room in the lid and the tray's floor for the ends of the fan screws, open towards the fans."""
    a, b = PLATE_X[0], ROW1[1] - FAN_PAD
    c, d = ROW2[0] + FAN_PAD, X1 - OUTER_SCREW
    out = []
    for y, z in FAN_SCREWS:
        out += [rod("x", (b - INNER_SCREW - 0.4, y, z), 7.2, 5), rod("x", (b, y, z), 6.4, PAN_H + 0.4)]
        out += [rod("-x", (c + 1, y, z), 7.2, 1 + NUT_H + 0.4), rod("-x", (c, y, z), 4.0, c - d + 0.4)]
    return out


def feet(points):
    return [rod("z", (x, y, FEET - 1), 7.0, 1.9) for x, y in points]


def low_block(x0, x1, y0, y1):
    return box(x0, x1, y0, y1, FEET, BLOCK_TOP)


def tie_bar(x, y, wide=12.0, top=6.4):
    """Low bar with a tunnel for a cable tie."""
    return box(x - 4.5, x + 4.5, y - wide / 2, y + wide / 2, FLOOR - 0.1, top) - box(x - 2.2, x + 2.2, y - wide, y + wide, FLOOR + 0.6, FLOOR + 2.2)


def tray():
    """Floor under the card, our board and the inner fans, with the wall beside our board."""
    p = box(0, TRAY_X1, Y0, Y1, FEET, FLOOR)
    solid = [box(0, TRAY_X1, Y0, WALL_Y, FEET, WALL_TOP)]
    solid += [box(0, 175, 103.9, 105.2, FEET, 5.5)]                                      # stiffens the edge under the lid's wall
    solid += [low_block(0, 8.5, y - 4.2, y + 4.2) for y in FRONT_Y]
    solid += [low_block(x - 5, x + 5, 97, 105.2) for x in SIDE_X]
    solid += [low_block(FLANGE_X - 5, FLANGE_X + 5, 98, 105.2)]
    solid += [rod("z", (x, y, FEET), 7.2, FLOOR + UNDER - FEET) for x, y in HOLES]
    solid += [rod("z", (*q, FEET), 6, FLOOR + UNDER - FEET) for q in REST]
    solid += [box(x - 4.5, x + 4.5, max(y - 3.6, WALL_Y - 0.1) if y > -50 else WALL_Y - 0.1, min(y + 5.4, DUCT_Y[0] + 0.1), FEET, WALL_TOP) for x, y in POSTS]
    solid += [low_block(TRAY_X1 - 8.5, TRAY_X1, WALL_Y - 0.1, REAR_Y[2] + 4.6)]
    # Bracket: a sill under its edge, a low lip behind it, and a pocket for its tongue.
    solid += [box(0, 3.2, 0.3, 97.5, FEET, BRACKET_Z[0] - 0.15), *(box(1.15, 3.2, *y, FEET, CARD_LOW - 0.4) for y in LIP)]
    solid += [box(0, 3.3, -24.6, -23.0, FEET, 26), box(1.15, 3.3, -24.6, -13.2, FEET, 26)]
    # Foam seat below the heatsink's tail end, wall to the board, rests under the tail.
    solid += [box(*GATE_X, 0.5, 105.2, FEET, RIB_Z), box(GATE_X[0], 171.2, *SIDE_Y, FEET, LOW_WALL[0])]
    solid += [box(x, 171.0, *y, FEET, CARD_LOW - PAD) for x, *y in RESTS]
    # Walls around the fans. The slanted piece passes the board's corner.
    solid += [plan([(171.0, SIDE_Y[0]), (172.5, SIDE_Y[0]), (178.0, DUCT_Y[0]), (182, DUCT_Y[0]), (182, DUCT_Y[1]), (179.6, DUCT_Y[1]),
                    (174.6, SIDE_Y[1]), (171.0, SIDE_Y[1])], FEET, WALL_TOP)]
    solid += [box(178, TRAY_X1, *DUCT_Y, FEET, WALL_TOP), box(175, ROW1[1] + 0.8, 105.5, Y1, FEET, WALL_TOP)]
    # Cradle for the 12 V socket, and an anchor for its wires.
    z0 = EPS_Z - EPS[2] / 2
    solid += [box(218.6, TRAY_X1, EPS_Y - 15.4, DUCT_Y[0] + 0.1, FEET, z0 + 6.5)]
    solid += [box(203, 212, EPS_Y - 9, EPS_Y + 9, FEET, 13.5)]
    solid += [tie_bar(200, -66)]                                                          # for the spare length of the fan leads
    p = p + solid
    cut = [box(PLATE_X[0] - 0.15, ROW1[1] + 0.3, *STRIP_Y, 0, 60), box(ROW2[0] - 0.3, 260, STRIP_Y[0], Y1 + 1, 0, 60)]
    cut += [box(PLATE_X[0] - 0.15, PLATE_X[1] + 0.15, -17.0, 106.6, FLOOR, 60)]          # grooves for the inner fan plate
    cut += [box(ROW1[1] + 0.7, 260, 105.3, Y1 + 1, 0, 60)]                               # the rear panel's flange goes here
    cut += [box(CABLE_NOTCH[0], CABLE_NOTCH[1], -20, -15, CABLE_NOTCH[2], 60)]
    cut += [box(a, b, -1, 4, c, d) for a, b, c, d in BLEED]
    cut += [box(EPS_X0 - 0.1, 250, EPS_Y - 9.15, EPS_Y + 9.15, z0, 60), box(210, EPS_X0, EPS_Y - 7.8, EPS_Y + 7.8, z0 + 1.2, 60)]
    cut += [box(205, 210, -60, -20, 10.0, 11.6)]
    cut += [rod("x", (-0.1, y, SCREW_Z), INSERT, DEPTH) for y in FRONT_Y]
    cut += [rod("-x", (TRAY_X1 + 0.1, y, SCREW_Z), INSERT, DEPTH) for y in REAR_Y]
    cut += [rod("-y", (x, 105.3, SIDE_Z), INSERT, DEPTH) for x in (*SIDE_X, FLANGE_X)]
    cut += [rod("z", (x, y, FLOOR + UNDER - SHORT), INSERT, 9) for x, y in HOLES]
    cut += [rod("-z", (x, y, WALL_TOP + 0.1), INSERT, DEPTH) for x, y in POSTS]
    cut += [rod("-z", (EPS_X0 + 8, y, z0 + 6.6), INSERT, DEPTH) for y in CLAMP_Y]
    cut += [box(ROW1[1] - FAN_PAD - INNER_SCREW - 0.4, PLATE_X[0], y - 3.6, y + 3.6, z, 60) for y, z in FAN_SCREWS[:1]]    # the first fan's nut lifts out here
    return p - cut - fan_screw_room() - feet(FEET_AT)


PORTS_Y = (-3.7, 89.9)                       # opening for the card's ports; the lid closes its upper part
SILL = 12.0
GRILLE = (PORT[1] - 12.0, PORT[1] + 12.0, PORT_HOLE[2] + 1.6, 36.7)     # warm air, above the port: Y and Z
SIDE_SLOT = (-28.7, -24.7, 13.0, 36.7)       # and beside it


def port_hole(x0, x1):
    """Opening for the housing of the OCuLink plug."""
    w, z0, z1 = PORT_HOLE
    s = box(x0, x1, PORT[1] - w / 2, PORT[1] + w / 2, z0, z1)
    return fillet(s.edges().filter_by(Axis.X), 1.0)


def finger_recess():
    """The grille above the port sits further in, so that a finger reaches the latch on top of the plug."""
    (z0, z1, x), y, w = FINGER, PORT[1], PORT_HOLE[0] / 2
    d = x - X0 + 1
    s = plan([(x, y - w), (x, y + w), (x - d, y + w + d), (x - d, y - w - d)], z0, 60)
    return s & Pos(0, y, 0) * Rot(90, 0, 0) * extrude(Polygon((x, z0), (x, z1), (x - d, z1 + d), (x - d, z0), align=None), 40, both=True)


def front_panel():
    p = box(X0, 0, Y0, Y1, FEET, TOP)
    p = chamfer(p.edges().group_by(Axis.X)[0], 0.8)
    p += [box(-0.1, 9.5, y - 4, y + 4, 31.9, WALL_TOP) for _, y in LUGS]
    p += [box(-0.1, x + 3.8, y - 3.6, y + 3.6, BOARD_TOP + 0.1, BOARD_TOP + LUG_T) for x, y in FRONT_HOLES]    # these lie on our board and share its screws
    z0, z1, x = FINGER
    p += box(x, 2.5, PORT[1] - PORT_HOLE[0] / 2 - 2.4, PORT[1] + PORT_HOLE[0] / 2 + 2.4, z0 - 2.2, z1 + 2.4)     # carries the grille behind the recess
    x, y, z = SENSOR
    p += rod("x", (-0.1, *BUTTON), RECESS[0] + 3.6, RECESS[1] + 2.6)                       # floor of the button's pocket
    p += box(9.4, x + 3.2, y - 4, y + 4, z, z + 2) - [box(x - 1.5, x + 1.5, y + a, y + a + 1.3, z - 1, z + 3) for a in (-4.1, 2.8)]
    cut = [box(-9, 1, *PORTS_Y, SILL, 60), box(-9, 1, BRACKET_Y[1] - 0.15, 120, BRACKET_Z[0] - 0.3, 60)]
    cut += [sunk("x", (X0, y, SCREW_Z), 9) for y in FRONT_Y]
    cut += [rod("-z", (x, y, WALL_TOP + 0.1), INSERT, 4.7) for x, y in LUGS] + [rod("z", (x, y, BOARD_TOP), M3_HOLE, 9) for x, y in FRONT_HOLES]
    cut += [rod("x", (X0 - 1, *BUTTON), 12.2, 12), rod("x", (X0 - 1, *BUTTON), RECESS[0], RECESS[1] - X0 + 1)]
    cut += [Pos(RECESS[1] - 0.001, *BUTTON) * TURN["x"] * Cone(RECESS[0] / 2, 7.2, RECESS[0] / 2 - 7.2, align=BASE)] + [rod("x", (X0 - 1, *l), 3.1, 9) for l in LEDS]
    cut += [port_hole(X0 - 1, 4), finger_recess()]
    cut += [rod("x", (X0 - 1, y, SCREW_Z), INSERT, 9) for y in TIE_Y]
    return p - cut - slots(*GRILLE, X0 - 1, 4, w=7.0, web=1.4) - slots(*SIDE_SLOT, X0 - 1, 4, w=4.0, r=1.6)


# Letters as strokes on a grid 2 wide and 4 high, so that the print files need no font.
STROKES = {"E": ["22 02 00 20", "04 24", "02 04"], "P": ["00 04 24 22 02"], "S": ["00 20 22 02 04 24"], "C": ["20 00 04 24"], "U": ["04 00 20 24"],
           "1": ["03 14 10"], "2": ["04 24 22 02 00 20"], "V": ["04 10 24"], "O": ["00 04 24 20 00"], "N": ["00 04 20 24"], "L": ["04 00 20"],
           "Y": ["04 12 24", "12 10"]}


def engraved(text, y, z, high=5.0, wide=2.6, pitch=4.3, line=0.9, deep=0.6):
    """Text cut into the outside of the rear panel. y and z are its lower left corner, seen from outside."""
    out = []
    for i, c in enumerate(text):
        for s in STROKES.get(c, []):
            pts = [(y + i * pitch + int(a) * wide / 2, z + int(b) * high / 4) for a, b in s.split()]
            out += [rod("-x", (X1 + 1, *p), line, 1 + deep) for p in pts]
            for (a, b), (c_, d) in zip(pts, pts[1:]):
                long = math.hypot(c_ - a, d - b)
                out.append(Pos(X1 - deep, a, b) * Rot(math.degrees(math.atan2(d - b, c_ - a)), 0, 0) * box(0, 1 + deep, 0, long, -line / 2, line / 2))
    return out


def rear_panel():
    """Closes the back and carries the outer fans."""
    p = box(TRAY_X1 + 0.1, X1, Y0, DUCT_Y[1], FEET, TOP)
    p += box(X1 - REAR_T, X1, DUCT_Y[1] - 0.1, Y1, *STRIP_Z) + box(TRAY_X1 + 0.1, X1, STRIP_Y[1] + 0.2, Y1, FEET, STRIP_Z[1])
    p = chamfer(p.edges().group_by(Axis.X)[-1], 0.8)
    p += box(RIM_X, TRAY_X1 + 0.2, Y0, DUCT_Y[1] - 0.2, LID, TOP)
    p += box(ROW1[1] + 0.9, TRAY_X1 + 0.2, 105.5, Y1, FEET, WALL_TOP) + box(ROW2[0], TRAY_X1 + 0.2, 105.5, Y1, FEET, TOP)
    z0, z1 = EPS_Z - EPS[2] / 2, EPS_Z + EPS[2] / 2
    cut = [box(230, 250, EPS_Y - 9.4, EPS_Y + 9.4, z0 - 0.3, z1 + 0.4), box(230, 250, EPS_Y - 5, EPS_Y + 5, z1, z1 + 5.5)]
    cut += [sunk("-x", (X1, y, SCREW_Z), 9) for y in REAR_Y]
    cut += [sunk("-y", (FLANGE_X, Y1, z), 9) for z in FLANGE_Z]
    cut += engraved("EPS CPU", -78.0, 25.0) + engraved("12V ONLY", -80.0, 17.0)
    h = FAN_HOLES / 2
    for y in FAN_Y:
        cut += [guard(y)] + [sunk("-x", (X1, y + a * h, FAN_Z + b * h), 9) for a in (-1, 1) for b in (-1, 1)]
    return p - cut


def guard(y):
    """Opening of an outer fan: bore, less a ring, three spokes and a disc over the hub."""
    c = rod("x", (X1 - REAR_T - 1, y, FAN_Z), FAN_BORE, REAR_T + 2)
    keep = [rod("x", (240, y, FAN_Z), 18, 9), rod("x", (240, y, FAN_Z), 30.0, 9) - rod("x", (239, y, FAN_Z), 27.2, 11)]
    keep += [Pos(0, y, FAN_Z) * Rot(a, 0, 0) * box(240, 249, -0.9, 0.9, 0, 20) for a in (0, 120, 240)]
    return c - keep


def fan_plate():
    """Carries the inner fans. Drops into grooves."""
    p = box(*PLATE_X, STRIP_Y[0] + 0.15, STRIP_Y[1] - 0.15, FAN_Z - 20, FAN_Z + 20)
    p += box(*PLATE_X, -16.8, 106.4, FLOOR + 0.1, WALL_TOP - 0.1)
    h = FAN_HOLES / 2
    cut = [rod("x", (170, y, FAN_Z), FAN_BORE, 20) for y in FAN_Y]
    cut += [rod("x", (170, y + a * h, FAN_Z + b * h), M3_HOLE, 20) for y in FAN_Y for a in (-1, 1) for b in (-1, 1)]
    cut += [Pos(PLATE_X[0] - 1, y + a * h, FAN_Z + b * h) * TURN["x"] * extrude(RegularPolygon((NUT + 0.2) / 2, 6, major_radius=False), 1 + NUT_SUNK)
            for y in FAN_Y for a in (-1, 1) for b in (-1, 1)]
    return p - cut


def lid():
    """Lid over the card and the board. Its side wall, gate and pins hold the card and close the air path."""
    p = box(FIT, RIM_X - FIT, Y0, Y1, LID, TOP)
    p += box(FIT, 174.8, LID_WALL, Y1, FLOOR + 0.1, LID + 0.1)
    # Front: a vented bar over the bracket, and the corner that holds the bracket's tab.
    p += box(X0, 0, PORTS_Y[0] + FIT, PORTS_Y[1] - FIT, BRACKET_Z[1] - 0.7, TOP) + box(-1, FIT + 0.1, PORTS_Y[0] + FIT, PORTS_Y[1] - FIT, LID, TOP)
    p += box(X0, FIT + 0.1, BRACKET_Y[1] + 1.1, Y1, BRACKET_Z[0], TOP)
    # Gate over the heatsink's roof, and the upper half of the wall beside it.
    p += box(*GATE_X, SIDE_Y[1] - 0.1, LID_WALL + 0.1, GATE_Z, LID + 0.1) + box(GATE_X[0], 170.8, *SIDE_Y, LOW_WALL[1], LID + 0.1)
    p += [box(*PIN_X, y - PIN_W / 2, y + PIN_W / 2, CARD_HIGH + PIN_GAP, LID + 0.1) for y in PIN_Y]
    p += box(FLANGE_X - 4.2, FLANGE_X + 4.2, 98, 105.2, 30.2, LID + 0.1)                 # between the ends of the fan screws
    p += box(24, 218, WALL_Y + 0.2, WALL_Y + 2.2, LID - 4.5, LID + 0.1)                  # stiffens the free edge and keeps it in line with the tray's wall
    cut = [box(PLATE_X[0] - 0.15, ROW1[1] + 0.3, *STRIP_Y, 0, 60), box(ROW2[0] - 0.3, 260, STRIP_Y[0], Y1 + 1, 0, 60)]
    cut += [sunk("-z", (x, y, TOP), 9) for x, y in LUGS + POSTS]
    cut += [sunk("-y", (x, Y1, SIDE_Z), 9) for x in SIDE_X] + [rod("-y", (FLANGE_X, 105.3, FLANGE_Z[1]), INSERT, DEPTH)]
    cut += [box(GATE_X[0] - 1, GATE_X[1] + 1, *j) for j in JETS]
    cut += [box(GATE_X[0] - 0.2, GATE_X[1] + 0.2, LID_WALL - 0.1, LID_WALL + POCKET, RIB_Z, GATE_Z)]       # holds the strip beside the heatsink
    cut += slots(PORTS_Y[0] + 2.5, PORTS_Y[1] - 2.5, BRACKET_Z[1] + 0.4, LID - 0.3, X0 - 1, 1, w=7.8, web=1.6, r=1.0)
    return p - cut - fan_screw_room()


def socket_clamp():
    """Presses the 12 V socket into its cradle."""
    z = EPS_Z + EPS[2] / 2
    x = EPS_X0 + 8
    p = box(x - 6, x + 6, EPS_Y - 15.2, DUCT_Y[0] - FIT, z + 0.3, z + 4.3)
    return p - [rod("z", (x, y, z - 1), M3_HOLE, 9) for y in CLAMP_Y]


def cable_support():
    """Shelf under the OCuLink plug, screwed to the front panel. Two cable ties hold the cable down on it, so a pull goes into the
    panel; the cheeks take a push to the side, and the shelf takes the finger that presses the latch."""
    _, y, z = PORT
    w, end = PORT_HOLE[0] / 2, X0 - SHELF
    p = box(end, X0, y - w - 2.4, y + w + 2.4, SHELF_Z, SHELF_TOP) + box(X0 - 3, X0, TIE_Y[0] - 4.6, TIE_Y[1] + 4.6, SHELF_Z, z + 1.5)
    p += [box(end, X0, *sorted((y + s * w, y + s * (w + 2.4))), SHELF_Z, z) for s in (-1, 1)]
    cut = [box(X0 - 4, X0 + 1, y - w, y + w, SHELF_TOP, 40)] + [sunk("x", (X0 - 3, t, SCREW_Z), 9) for t in TIE_Y]
    for x in TIE_X:
        cut += [box(X0 - x - 1.5, X0 - x + 1.5, *sorted((y + s * a, y + s * b)), 0, SHELF_TOP + 1) for s in (-1, 1) for a, b in TIE_SLOTS]
        cut += [box(X0 - x - 1.5, X0 - x + 1.5, y - w, y + w, 0, SHELF_Z + 1.3)]
    mid = sum(TIE_X) / 2
    cut += [box(X0 - x - .5, X0 - x + .5, y - 7, y + 7, SHELF_TOP - .6, 40) for x in (mid - 5.5, mid, mid + 5.5)]     # grip
    return p - cut


# name -> (builder, rotation that puts the part on the bed, turn on the bed, copies)
PARTS = {
    "tray": (tray, Rot(0, 0, 0), 0, 1),
    "front_panel": (front_panel, Rot(0, -90, 0), 0, 1),
    "rear_panel": (rear_panel, Rot(0, 90, 0), 0, 1),
    "lid": (lid, Rot(180, 0, 0), 0, 1),
    "fan_plate": (fan_plate, Rot(0, 90, 0), 0, 1),
    "socket_clamp": (socket_clamp, Rot(0, 0, 0), 0, 1),
    "cable_support": (cable_support, Rot(0, 0, 0), 0, 1),
}


def on_bed(name, solid):
    s = Rot(0, 0, PARTS[name][2]) * PARTS[name][1] * solid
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
