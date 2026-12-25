"""Parametric 1U melondock chassis. `uv run chassis.py` writes print/stl/ and print/step.zip."""
# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["build123d==0.15.0", "trimesh==5.*", "manifold3d==3.*", "numpy==2.*"]
# ///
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
FRONT_Y = [101.0, 45.0, 4.6, -88.0, -150.8]                  # front panel into the trays, at SCREW_Z
REAR_Y = [-23.5, -44.0, -130.0, -150.8]                      # rear panel into the trays, at SCREW_Z
SIDE_X, SIDE_Z = [15.0, 150.0], 6.8                          # lid wall into the card tray
FLANGE_X = 210.2                                             # rear panel's side flange, low into the tray, high into the lid; between the fan screws
FLANGE_Z = (SIDE_Z, 33.6)
LUGS = [(4.8, SENSOR[1]), (4.8, -61.5)]                          # card lid into the front panel
POSTS_A = [(190.0, -22.3), (212.0, -76.2)]                   # card lid into the card tray
POSTS_B = [(212.0, -92.0), (222.0, -150.8)]                  # Thunderbolt lid into its tray
FEET_A = [(20, 60), (20, -72), (112, 92), (112, -72), (195, -72), (212, 40), (212, -8)]
FEET_B = [(20, -120), (112, -120), (190, -146), (226, -105)]
CLAMP_Y = (EPS_Y - 12.7, EPS_Y + 12.7)
EPS_X0 = X1 - EPS[0]                                         # wire end of the 12 V socket
CABLE_NOTCH = (205.5, 218.5, 26.0)                           # fan leads and a card's own 8-pin cable: X, and Z from
BUTTON = (-72.4, 26.5)
LEDS = [(-61.5, 20.8), (-61.5, 25.2), (-61.5, 29.6)]         # power, host, fan fault
USB = (MODULE["yc"] + MODULE["usb_y"], MODULE["z0"] + MODULE["usb_z"])
TIE_Y = (USB[0] - 12.5, USB[0] + 12.5)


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


def tray_card():
    """Floor under the card, our board and the inner fans."""
    p = box(0, TRAY_X1, SEAM + 0.1, Y1, FEET, FLOOR)
    solid = [box(0, 204, SEAM + 0.1, SEAM + 1.7, FEET, 16)]                              # rib along the seam, stop for the board
    solid += [box(COIL[0] - 7, COIL[0] + 7, SEAM + 0.1, SEAM + 2.0, 15.9, LID - 4.9)]       # tab for the tie around the spare fan leads
    solid += [box(0, 175, 103.9, 105.2, FEET, 5.5)]                                      # stiffens the edge under the lid's wall
    solid += [low_block(0, 8.5, y - 4.2, y + 4.2) for y in FRONT_Y[:3]]
    solid += [low_block(x - 5, x + 5, 97, 105.2) for x in SIDE_X]
    solid += [low_block(FLANGE_X - 5, FLANGE_X + 5, 98, 105.2)]
    solid += [rod("z", (x, y, FEET), 7.2, FLOOR + UNDER - FEET) for x, y in HOLES]
    solid += [rod("z", (*REST, FEET), 6, FLOOR + UNDER - FEET)]
    solid += [box(x - 4.5, x + 4.5, max(y - 3.6, SEAM + 0.1), min(y + 5.4, DUCT_Y[0] + 0.1), FEET, WALL_TOP) for x, y in POSTS_A]
    # Bracket: a sill under its edge, a low lip behind it, and a pocket for its tongue.
    solid += [box(0, 3.2, 0.3, 97.5, FEET, BRACKET_Z[0] - 0.15), box(1.15, 3.2, 0.3, 97.5, FEET, CARD_LOW - 0.4)]
    solid += [box(0, 3.3, -24.6, -23.0, FEET, 26), box(1.15, 3.3, -24.6, -13.2, FEET, 26)]
    # Foam seat below the heatsink's tail end, wall to the board, rests under the tail.
    solid += [box(*GATE_X, 0.5, 105.2, FEET, CARD_LOW - 4.0), box(GATE_X[0], 171.2, *SIDE_Y, FEET, CARD_LOW - 0.4)]
    solid += [box(164.6, 171.0, y, y + 12, FEET, CARD_LOW - PAD) for y in (12, 47, 88)]
    # Walls around the fans. The slanted piece passes the board's corner.
    solid += [plan([(171.0, SIDE_Y[0]), (172.5, SIDE_Y[0]), (178.0, DUCT_Y[0]), (182, DUCT_Y[0]), (182, DUCT_Y[1]), (179.6, DUCT_Y[1]),
                    (174.6, SIDE_Y[1]), (171.0, SIDE_Y[1])], FEET, WALL_TOP)]
    solid += [box(178, TRAY_X1, *DUCT_Y, FEET, WALL_TOP), box(175, ROW1[1] + 0.8, 105.5, Y1, FEET, WALL_TOP)]
    # Cradle for the 12 V socket, and an anchor for its wires.
    z0 = EPS_Z - EPS[2] / 2
    solid += [box(218.6, TRAY_X1, EPS_Y - 15.4, DUCT_Y[0] + 0.1, FEET, z0 + 6.5)]
    solid += [box(203, 212, EPS_Y - 9, EPS_Y + 9, FEET, 13.5)]
    solid += [tie_bar(184, -58)]
    p = p + solid
    cut = [box(PLATE_X[0] - 0.15, ROW1[1] + 0.3, *STRIP_Y, 0, 60), box(ROW2[0] - 0.3, 260, STRIP_Y[0], Y1 + 1, 0, 60)]
    cut += [box(PLATE_X[0] - 0.15, PLATE_X[1] + 0.15, -17.0, 106.6, FLOOR, 60)]          # grooves for the inner fan plate
    cut += [box(ROW1[1] + 0.7, 260, 105.3, Y1 + 1, 0, 60)]                               # the rear panel's flange goes here
    cut += [box(CABLE_NOTCH[0], CABLE_NOTCH[1], -20, -15, CABLE_NOTCH[2], 60)]
    cut += [box(a, b, -1, 4, c, d) for a, b, c, d in BLEED]
    cut += [box(EPS_X0 - 0.1, 250, EPS_Y - 9.15, EPS_Y + 9.15, z0, 60), box(210, EPS_X0, EPS_Y - 7.8, EPS_Y + 7.8, z0 + 1.2, 60)]
    cut += [box(205, 210, -60, -20, 10.0, 11.6)]
    cut += [rod("x", (-0.1, y, SCREW_Z), INSERT, DEPTH) for y in FRONT_Y[:3]]
    cut += [rod("-x", (TRAY_X1 + 0.1, y, SCREW_Z), INSERT, DEPTH) for y in REAR_Y[:2]]
    cut += [rod("-y", (x, 105.3, SIDE_Z), INSERT, DEPTH) for x in (*SIDE_X, FLANGE_X)]
    cut += [rod("z", (x, y, FLOOR + UNDER - SHORT), INSERT, 9) for x, y in HOLES]
    cut += [rod("-z", (x, y, WALL_TOP + 0.1), INSERT, DEPTH) for x, y in POSTS_A]
    cut += [rod("-z", (EPS_X0 + 8, y, z0 + 6.6), INSERT, DEPTH) for y in CLAMP_Y]
    cut += [box(COIL[0] - 1.8, COIL[0] + 1.8, SEAM, SEAM + 3, 18.4, 20.6), box(COIL[0] - 1.8, COIL[0] + 1.8, SEAM, SEAM + 1.3, 18.4, 40)]
    cut += [box(ROW1[1] - FAN_PAD - INNER_SCREW - 0.4, PLATE_X[0], y - 3.6, y + 3.6, z, 60) for y, z in FAN_SCREWS[:1]]    # the first fan's nut lifts out here
    return p - cut - fan_screw_room() - feet(FEET_A)


def tray_tb():
    """Floor under the Thunderbolt enclosure and its cable."""
    m = MODULE
    a, b = m["yc"] - m["w"] / 2, m["yc"] + m["w"] / 2
    end = m["x0"] + m["l"] + 1.0
    p = box(0, TRAY_X1, Y0, SEAM - 0.1, FEET, FLOOR)
    solid = [box(0, TRAY_X1, Y0, Y0 + WALL, FEET, WALL_TOP)]
    solid += [box(10, 131, y - 1.2, y + 1.2, FEET, m["z0"]) for y in (a + 6, m["yc"], b - 6)]
    solid += [box(end, end + 4, a - 0.4, a + 10, FEET, 14.5), box(end, end + 4, b - 10, b, FEET, 14.5)]
    solid += [low_block(0, 8.5, y - 4.2, y + 4.2) for y in FRONT_Y[3:]]
    solid += [low_block(TRAY_X1 - 8.5, TRAY_X1, y - 4.2, y + 4.2) for y in REAR_Y[2:]]
    solid += [box(x - 4.5, x + 4.5, max(y - 5, Y0), min(y + 4.7, SEAM - 0.1), FEET, WALL_TOP) for x, y in POSTS_B]
    solid += [tie_bar(184, m["yc"])]
    cut = [rod("x", (-0.1, y, SCREW_Z), INSERT, DEPTH) for y in FRONT_Y[3:]]
    cut += [rod("-x", (TRAY_X1 + 0.1, y, SCREW_Z), INSERT, DEPTH) for y in REAR_Y[2:]]
    cut += [rod("-z", (x, y, WALL_TOP + 0.1), INSERT, DEPTH) for x, y in POSTS_B]
    return p + solid - cut - feet(FEET_B)


PORTS_Y = (-3.7, 89.9)                       # opening for the card's ports; the lid closes its upper part
SILL = 12.0
GRILLE = (-58.4, -24.8, 9.5, 36.6)                          # warm air: Y and Z
LOW_VENT = (TIE_Y[1] + 3.4, FRONT_Y[3] - 4.4, 3.6, 10.6)     # below the Thunderbolt enclosure
TONGUES = [(-154.8, -140.5), (-101.0, -88.8)]                # front edge of its lid
TOP_VENT = (-139.4, -102.0, 34.8, 37.2)                      # above it


def front_panel():
    p = box(X0, 0, Y0, Y1, FEET, TOP)
    p = chamfer(p.edges().group_by(Axis.X)[0], 0.8)
    p += [box(-0.1, 9.5, y - 4, y + 4, 31.9, WALL_TOP) for _, y in LUGS]
    x, y, z = SENSOR
    p += rod("x", (-0.1, *BUTTON), RECESS[0] + 3.6, RECESS[1] + 2.6)                       # floor of the button's pocket
    p += box(9.4, x + 3.2, y - 4, y + 4, z, z + 2) - [box(x - 1.5, x + 1.5, y + a, y + a + 1.3, z - 1, z + 3) for a in (-4.1, 2.8)]
    cut = [box(-9, 1, *PORTS_Y, SILL, 60), box(-9, 1, BRACKET_Y[1] - 0.15, 120, BRACKET_Z[0] - 0.3, 60)]
    cut += [sunk("x", (X0, y, SCREW_Z), 9) for y in FRONT_Y]
    cut += [rod("-z", (x, y, WALL_TOP + 0.1), INSERT, 4.7) for x, y in LUGS]
    cut += [rod("x", (X0 - 1, *BUTTON), 12.2, 12), rod("x", (X0 - 1, *BUTTON), RECESS[0], RECESS[1] - X0 + 1)]
    cut += [Pos(RECESS[1] - 0.001, *BUTTON) * TURN["x"] * Cone(RECESS[0] / 2, 7.2, RECESS[0] / 2 - 7.2, align=BASE)] + [rod("x", (X0 - 1, *l), 3.1, 9) for l in LEDS]
    cut += [box(X0 - 1, 1, USB[0] - 7.5, USB[0] + 7.5, USB[1] - 5.3, USB[1] + 5.3)]
    cut += [rod("x", (X0 - 1, y, SCREW_Z), INSERT, 9) for y in TIE_Y]
    cut += [box(-1.6, 1, a - 0.3, b + 0.3, LID - 1.35, LID + 0.15) for a, b in TONGUES]   # for the Thunderbolt lid
    p -= cut
    p -= slots(*GRILLE, X0 - 1, 1, w=5.6, web=1.3)
    p -= slots(*TOP_VENT, X0 - 1, 1, w=5.6, web=1.3, r=1.0)
    return p - slots(*LOW_VENT, X0 - 1, 1, w=5.6, web=1.3)


def rear_panel():
    """Closes the back, carries the outer fans, and holds the two trays together."""
    p = box(TRAY_X1 + 0.1, X1, Y0, DUCT_Y[1], FEET, TOP)
    p += box(X1 - REAR_T, X1, DUCT_Y[1] - 0.1, Y1, *STRIP_Z) + box(TRAY_X1 + 0.1, X1, STRIP_Y[1] + 0.2, Y1, FEET, STRIP_Z[1])
    p = chamfer(p.edges().group_by(Axis.X)[-1], 0.8)
    p += box(RIM_X, TRAY_X1 + 0.2, Y0, DUCT_Y[1] - 0.2, LID, TOP)
    p += box(ROW1[1] + 0.9, TRAY_X1 + 0.2, 105.5, Y1, FEET, WALL_TOP) + box(ROW2[0], TRAY_X1 + 0.2, 105.5, Y1, FEET, TOP)
    z0, z1 = EPS_Z - EPS[2] / 2, EPS_Z + EPS[2] / 2
    cut = [box(230, 250, EPS_Y - 9.4, EPS_Y + 9.4, z0 - 0.3, z1 + 0.4), box(230, 250, EPS_Y - 5, EPS_Y + 5, z1, z1 + 5.5)]
    cut += [box(TRAY_X1, X1 - REAR_T, SEAM - 40, SEAM + 31, FLOOR + 0.4, WALL_TOP - 0.4)]            # room for the OCuLink cable's turn
    cut += [sunk("-x", (X1, y, SCREW_Z), 9) for y in REAR_Y]
    cut += [sunk("-y", (FLANGE_X, Y1, z), 9) for z in FLANGE_Z]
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
    """Carries the inner fans. Drops into grooves; leave it out for a card with its own 8-pin plug."""
    p = box(*PLATE_X, STRIP_Y[0] + 0.15, STRIP_Y[1] - 0.15, FAN_Z - 20, FAN_Z + 20)
    p += box(*PLATE_X, -16.8, 106.4, FLOOR + 0.1, WALL_TOP - 0.1)
    h = FAN_HOLES / 2
    cut = [rod("x", (170, y, FAN_Z), FAN_BORE, 20) for y in FAN_Y]
    cut += [rod("x", (170, y + a * h, FAN_Z + b * h), M3_HOLE, 20) for y in FAN_Y for a in (-1, 1) for b in (-1, 1)]
    cut += [Pos(PLATE_X[0] - 1, y + a * h, FAN_Z + b * h) * TURN["x"] * extrude(RegularPolygon((NUT + 0.2) / 2, 6, major_radius=False), 1 + NUT_SUNK)
            for y in FAN_Y for a in (-1, 1) for b in (-1, 1)]
    return p - cut


def lid_card():
    """Lid over the card and the board. Its side wall, gate and pins hold the card and close the air path."""
    p = box(FIT, RIM_X - FIT, SEAM + 0.1, Y1, LID, TOP)
    p += box(FIT, 174.8, 105.5, Y1, FLOOR + 0.1, LID + 0.1)
    # Front: a vented bar over the bracket, and the corner that holds the bracket's tab.
    p += box(X0, 0, PORTS_Y[0] + FIT, PORTS_Y[1] - FIT, BRACKET_Z[1] - 0.7, TOP) + box(-1, FIT + 0.1, PORTS_Y[0] + FIT, PORTS_Y[1] - FIT, LID, TOP)
    p += box(X0, FIT + 0.1, BRACKET_Y[1] + 1.1, Y1, BRACKET_Z[0], TOP)
    # Gate over the heatsink's roof, and the upper half of the wall beside it.
    roof = SINK_TOP + 2.3
    p += box(*GATE_X, SIDE_Y[1] - 0.1, 105.6, roof, LID + 0.1)
    p += box(134.2, 170.8, *SIDE_Y, CARD_HIGH + 0.6, LID + 0.1) + box(GATE_X[0], 134.3, *SIDE_Y, BOARD_TOP + 9.45 + 0.5, LID + 0.1)
    p += [box(163.6, 168.4, y - 2.4, y + 2.4, CARD_HIGH + 1.6, LID + 0.1) for y in (18, 62)]
    p += box(FLANGE_X - 4.2, FLANGE_X + 4.2, 98, 105.2, 30.2, LID + 0.1)                 # between the ends of the fan screws
    p += box(24, 200, SEAM + 0.1, SEAM + 2.1, LID - 4.5, LID + 0.1)                      # stiffens the edge at the seam
    cut = [box(PLATE_X[0] - 0.15, ROW1[1] + 0.3, *STRIP_Y, 0, 60), box(ROW2[0] - 0.3, 260, STRIP_Y[0], Y1 + 1, 0, 60)]
    cut += [box(COIL[0] - 5, COIL[0] + 5, SEAM, SEAM + 3, 20, LID)]                       # gap in the stiffener for that tie
    cut += [sunk("-z", (x, y, TOP), 9) for x, y in LUGS + POSTS_A]
    cut += [sunk("-y", (x, Y1, SIDE_Z), 9) for x in SIDE_X] + [rod("-y", (FLANGE_X, 105.3, FLANGE_Z[1]), INSERT, DEPTH)]
    cut += [box(GATE_X[0] - 1, GATE_X[1] + 1, *j) for j in JETS]
    cut += slots(PORTS_Y[0] + 2.5, PORTS_Y[1] - 2.5, BRACKET_Z[1] + 0.4, LID - 0.3, X0 - 1, 1, w=7.8, web=1.6, r=1.0)
    return p - cut - fan_screw_room()


def lid_tb():
    p = box(0.5, RIM_X - FIT, Y0, SEAM - 0.1, LID, TOP)
    p += [box(-1.4, 6, a, b, LID - 1.15, LID - 0.05) + box(1.4, 6, a, b, LID - 0.1, LID + 0.1) for a, b in TONGUES]
    p += box(24, 200, SEAM - 2.1, SEAM - 0.1, LID - 2.2, LID + 0.1)                      # stiffens the edge at the seam
    return p - [sunk("-z", (x, y, TOP), 9) for x, y in POSTS_B]


def socket_clamp():
    """Presses the 12 V socket into its cradle."""
    z = EPS_Z + EPS[2] / 2
    x = EPS_X0 + 8
    p = box(x - 6, x + 6, EPS_Y - 15.2, DUCT_Y[0] - FIT, z + 0.3, z + 4.3)
    return p - [rod("z", (x, y, z - 1), M3_HOLE, 9) for y in CLAMP_Y]


def usb_rest():
    """Tongue under the USB-C plug with two slots for a cable tie. Can be left off."""
    y, z = USB[0], USB[1] - 5.6
    p = box(X0 - 26, X0, y - 8, y + 8, z - 3.4, z) + box(X0 - 3, X0, TIE_Y[0] - 4.5, TIE_Y[1] + 4.5, 2.6, z)
    p -= [sunk("x", (X0 - 3, t, SCREW_Z), 9) for t in TIE_Y]
    return p - [box(X0 - 21, X0 - 17, y + s * 5.6 - 1.2, y + s * 5.6 + 1.2, 0, 30) for s in (-1, 1)]


# name -> (builder, rotation that puts the part on the bed, turn on the bed, copies)
PARTS = {
    "tray_card": (tray_card, Rot(0, 0, 0), 0, 1),
    "tray_tb": (tray_tb, Rot(0, 0, 0), 0, 1),
    "front_panel": (front_panel, Rot(0, -90, 0), 45, 1),
    "rear_panel": (rear_panel, Rot(0, 90, 0), 45, 1),
    "lid_card": (lid_card, Rot(180, 0, 0), 0, 1),
    "lid_tb": (lid_tb, Rot(180, 0, 0), 0, 1),
    "fan_plate": (fan_plate, Rot(0, 90, 0), 0, 1),
    "socket_clamp": (socket_clamp, Rot(0, 0, 0), 0, 1),
    "usb_rest": (usb_rest, Rot(180, 0, 0), 0, 1),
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
