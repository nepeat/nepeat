"""thunderwire card: enclosure, 3D models for the custom footprints, render props.  Run with:  freecadcmd case/shell.py

The card body is a port of Framework's open Expansion Card geometry to FreeCAD:
    "Parametric Expansion Card" (c) 2021 by Nirav Patel at Framework Computer LLC,
    licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
    https://creativecommons.org/licenses/by/4.0/
    (ExpansionCards/Mechanical/OpenSCAD/ExpansionCard.scad, module expansion_card_base, open_end = true,
    make_printable = true, pcb_mount = "": 30 x 32 x 6.8 body, 1.5 mm walls and floor, the two sliding
    rails with their latch pockets, ramps and 45-degree print cuts, the wall thickening at the latch
    pockets, the ledge cut and the USB-C cut-out; not its rounded front edge, see build_bottom().)
Changes made here: the body is turned into the board frame below, its open end carries on into a neck
and the "lump" that holds the FireWire socket outside the laptop, a lid of our own closes it, and the
features listed under build_bottom() / build_top() are added.  The outside of the card body is Framework's.

Coordinates are the board's (case/mech.json): x from the USB-C plug to the FireWire socket, y across,
z = 0 at the card's outer bottom face, mm.  In the SCAD file's frame: x_scad = y - 1, y_scad = 34.16 - x.
Shapes are mirrored in y on export so the files are right-handed and line up with KiCad's STEP/GLB export
(x, -y, z).

Outputs
  case/out/shell_bottom.{step,stl}   tray: Framework card body + neck + lower half of the lump, one piece
  case/out/shell_top.{step,stl}      lid over the card body + upper half of the lump, one piece
  case/out/report.txt                fit numbers and interference checks (the script exits 1 if one fails)
  hw/lib/3d/*.step + *.wrl           models for the custom footprints
  render/props/*.stl                 FireWire plug and cable, thermal plate, gap pad
Environment: TW_SCREW = "insert" (default: 3.2 mm bore for an M2 x 3 heat-set insert in the lid's boss) or
"tap" (1.6 mm pilot for a thread-forming M2 screw; the boss is printed lying down, so a formed thread
pulls its layers apart: the insert is the better joint).
"""
import json
import math
import os
import re
import sys
import FreeCAD
import Part
import MeshPart
from FreeCAD import Vector as V

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
OUT = os.path.join(HERE, "out")
LIB3D = os.path.join(ROOT, "hw", "lib", "3d")
PROPS = os.path.join(ROOT, "render", "props")
for d in (OUT, LIB3D, PROPS):
    os.makedirs(d, exist_ok=True)
sys.path.insert(0, os.path.join(ROOT, "gen"))
import outline                                             # noqa: E402  (board outline from mech.json)

# ----------------------------------------------------------------------------- parameters
MECH = json.load(open(os.path.join(HERE, "mech.json")))
CARD = MECH["card"]
CX0, CX1 = MECH["card_x"]                 # plug-end face, outer end face (flush with the laptop's side)
YC = MECH["plug_origin"][1]               # centre line
Y0, Y1 = YC - CARD["width"] / 2, YC + CARD["width"] / 2      # card sides, y = 1 .. 31
T = CARD["thickness"]                     # 6.8
WALL, FLOOR, LID = CARD["wall"], CARD["floor"], CARD["lid"]
PCB_Z, PCB_T = CARD["pcb_z"], CARD["pcb_t"]
PCB_TOP = PCB_Z + PCB_T                   # 3.85, the board's front
PLUG_Z = PCB_Z + PCB_T / 2                # 3.45: plug centred on the board's mid-plane
FW_PLUG_Z = CARD["plug_z"]                # 3.515: centre of Framework's cut-out
NECK = CX1 + MECH["lump_gap"]             # 34.66: the lump starts here
LUMP_H = MECH["lump_h"]
LW = MECH["lump_wall"]                    # shoulder, end wall, top half's side walls
LUMP_FLOOR, LUMP_ROOF = MECH["lump_floor"], MECH["lump_roof"]
LGAP = 0.3                                # board to lump wall
LWB = MECH["lump_y"][0] - LGAP - Y0       # 1.1: lump side walls of the bottom half, beside the board edge
FW_FACE = MECH["board_end"] + 0.83        # socket front face (overhangs the tongue, as in the parent)
FW_W, FW_H = 11.8, MECH["socket_h"]       # YWF PI4FW-R22B-003 shell incl. side tabs; 8.5 above the board
FW_ZC = PCB_TOP + 3.8                     # centre of the socket's mouth
LX1 = FW_FACE + 0.07                      # lump end face, just proud of the socket face
END_IN = LX1 - LW                         # inside of the end wall
ROOF_IN = LUMP_H - LUMP_ROOF              # 12.6
SPLIT_B, SPLIT_T = PCB_TOP - 0.05, PCB_TOP   # lump parting plane: bottom half up to 3.80, top half from 3.85
SEAM_X = NECK - 0.15                      # the bottom's neck walls end here above SPLIT_B (vertical seam)
LID_GAP = 0.25                            # lid to wall, as in Framework's lid
LID_Z0 = T - LID                          # 6.0
CAV_X0 = CX0 + WALL                       # 3.66: inside of the plug-end wall
SCREW = tuple(MECH["screws"][0])
SUPPORT = tuple(MECH["supports"][0])
SCREW_MODE = os.environ.get("TW_SCREW", "insert")
PLATE_T = MECH["plate_t"]
TW = MECH["thermal_window"]
PLATE = MECH["thermal_plate"]             # the plate that closes the window from outside, [x0, y0, x1, y1]
PLUG_CUT_R = MECH["plug_cut_r"]           # opening for the plug's shell, centred on the board's mid-plane
STOP_GAP = MECH["board_stop_gap"]
REBATE_FIT = 0.15                         # plate to rebate, per side (room for glue, corner radius slack)
HOOKS = [(3.6, 10.7), (21.3, 28.4)]       # y ranges of the lid's hooks under the plug-end wall
# USB-C plug (Molex 105444): metal shell 10 mm from the tongue edge, 8.25 x 2.4, rear 2.3 mm flared
PLUG_X0, PLUG_X1 = MECH["plug_origin"][0] - 0.96 - 10.0, MECH["plug_origin"][0] - 0.96   # -4.80 .. 5.20
PLUG_HL, PLUG_R = 4.125 - 1.2, 1.2        # stadium: half distance of the end centres, end radius
PLUG_FLARE, PLUG_FR, PLUG_FHW = 2.3, 3.84 / 2, 4.5   # flare length, radius, half width (fits the 9.4 slot)


def box(x0, y0, z0, x1, y1, z1):
    return Part.makeBox(x1 - x0, y1 - y0, z1 - z0, V(x0, y0, z0))


def rbox(x0, y0, z0, x1, y1, z1, rv, rh=0.0):
    """Box with rounded vertical edges (rv) and optionally rounded top/bottom edges (rh)."""
    b = box(x0, y0, z0, x1, y1, z1)
    vert = [e for e in b.Edges if abs(e.Vertexes[0].Point.z - e.Vertexes[1].Point.z) > 1e-6]
    b = b.makeFillet(rv, vert)
    if rh > 0:
        hor = [e for e in b.Edges if abs(e.Vertexes[0].Point.z - e.Vertexes[1].Point.z) < 1e-6
               and (abs(e.Vertexes[0].Point.z - z0) < 1e-6 or abs(e.Vertexes[0].Point.z - z1) < 1e-6)]
        b = b.makeFillet(rh, hor)
    return b


def cyl(x, y, z0, z1, r):
    return Part.makeCylinder(r, z1 - z0, V(x, y, z0), V(0, 0, 1))


def xcyl(x0, x1, y, z, r):
    return Part.makeCylinder(r, x1 - x0, V(x0, y, z), V(1, 0, 0))


def ycyl(y0, y1, x, z, r):
    return Part.makeCylinder(r, y1 - y0, V(x, y0, z), V(0, 1, 0))


def slot_x(x0, x1, y0, y1, z0, z1, r=0.6):
    """Opening through an end wall, rounded in the y-z plane."""
    b = box(x0, y0, z0, x1, y1, z1)
    edges = [e for e in b.Edges if abs(e.Vertexes[0].Point.x - e.Vertexes[1].Point.x) > 1e-6]
    return b.makeFillet(r, edges)


def prism(pts, axis, a0, a1):
    """Polygon pts (2D, in the plane normal to axis 'x'|'y'|'z') extruded from a0 to a1 along that axis."""
    def p3(u, v, w):
        return {"x": V(w, u, v), "y": V(u, w, v), "z": V(u, v, w)}[axis]
    wire = Part.makePolygon([p3(u, v, a0) for u, v in pts] + [p3(pts[0][0], pts[0][1], a0)])
    d = {"x": V(a1 - a0, 0, 0), "y": V(0, a1 - a0, 0), "z": V(0, 0, a1 - a0)}[axis]
    return Part.Face(wire).extrude(d)


def stadium_x(x, yc, zc, hl, r):
    """Stadium-shaped wire in the plane x = const: end centres at yc +- hl, end radius r."""
    a, b = yc - hl, yc + hl
    e = [Part.LineSegment(V(x, a, zc - r), V(x, b, zc - r)).toShape(),
         Part.Arc(V(x, b, zc - r), V(x, b + r, zc), V(x, b, zc + r)).toShape(),
         Part.LineSegment(V(x, b, zc + r), V(x, a, zc + r)).toShape(),
         Part.Arc(V(x, a, zc + r), V(x, a - r, zc), V(x, a, zc - r)).toShape()]
    return Part.Wire(e)


def fuse_all(shapes):
    s = shapes[0]
    for t in shapes[1:]:
        s = s.fuse(t)
    return s


# ----------------------------------------------------------------------------- Framework card body (SCAD frame)
# Everything in this section is in the SCAD file's frame (x_scad across 0..30, y_scad along 0..32 with the
# plug end at 32, z up) and follows expansion_card_base() line by line; to_board() turns it into ours.
BASE = (30.0, 32.0, 6.8)
SIDE_WALL = 1.5
USB_C_R = 1.315
USB_C_W = 5.86 + USB_C_R * 2
USB_C_H = 2.2
RAIL_H = 4.25


def to_board(s):
    s = s.copy()
    s.rotate(V(0, 0, 0), V(0, 0, 1), 90)          # (xs, ys) -> (-ys, xs)
    s.translate(V(CX1, Y0, 0))                    # x = 34.16 - ys, y = xs + 1
    return s


def scad_rail():
    """module rail(make_printable = true), left side, in the SCAD frame (placed at [0, 32, rail_h])."""
    rail_depth, rail_flat_h = 0.81, 0.32
    L = BASE[1] - SIDE_WALL
    # the rail that holds the card: a cube turned by 180 + 43.54 degrees and a flat strip, cut at z = 0
    c = Part.makeBox(2, L, 2)
    c.rotate(V(0, 0, 0), V(0, 1, 0), 180 + 43.54)
    c.translate(V(rail_depth, 0, -rail_flat_h))
    flat = Part.makeBox(2, L, rail_flat_h, V(-2 + rail_depth, 0, -rail_flat_h))
    groove = c.fuse(flat).cut(Part.makeBox(5, L, 5, V(-5 + rail_depth, 0, 0)))
    # the ramps that lead into the latch (square frustum + square prism, and the prism again 0.1414 outward)
    pb, pt, ph = 3.23, 1.75, 1.0
    inset, step = 1.3 + 0.5, 3.06
    cx, cz = -pt / 2 + inset, -pt / 2

    def sq(y, half, dx=0.0):
        return Part.makePolygon([V(cx + dx - half, y, cz - half), V(cx + dx + half, y, cz - half),
                                 V(cx + dx + half, y, cz + half), V(cx + dx - half, y, cz + half),
                                 V(cx + dx - half, y, cz - half)])
    frustum = Part.makeLoft([sq(0, pb / 2), sq(ph, pt / 2)], True, True)
    pr1 = Part.Face(sq(0, pt / 2)).extrude(V(0, step + ph, 0))
    shift = -0.1 * math.sqrt(2)                   # translate([-0.1, 0.1, 0]) inside rotate([0, 0, 45])
    pr2 = Part.Face(sq(0, pt / 2, shift)).extrude(V(0, step + ph, 0))
    # the pocket the latch bar drops into, with the 45-degree cut for printing upright
    latch_l, latch_d, latch_h, latch_wall = 2.67, inset, 2.85, 1.39
    pocket = Part.makeBox(latch_d, latch_l, latch_h, V(0, latch_wall, -latch_h))
    k = math.sqrt(0.5)
    px, py = latch_d, latch_wall + latch_l
    a, b = latch_d * 2, latch_l
    pts = [(px, py), (px - a * k, py - a * k), (px - a * k - b * k, py - a * k + b * k), (px - b * k, py + b * k)]
    printcut = prism(pts, "z", -latch_h, 0)
    rail = fuse_all([groove, frustum, pr1, pr2, pocket, printcut])
    rail = rail.mirror(V(0, 0, 0), V(0, 1, 0))    # mirror([0, 1, 0])
    rail.translate(V(0, BASE[1], RAIL_H))
    return rail


def scad_thickening():
    """Extra wall thickness where the latch cutouts are (notch 1.0 x 3.0 x 3.8 + 45-degree rib), both sides.
    In the SCAD file this is subtracted from the hollow; here it is added back after the hollow is cut,
    overlapping the wall and floor by 0.1 so that no faces coincide."""
    notch, notch_l, notch_h = 1.0, 3.0, 3.8
    yi = BASE[1] - SIDE_WALL                      # 30.5, inside of the plug-end wall
    xw = SIDE_WALL
    pts = [(xw - 0.1, yi - notch_l - notch - 0.1), (xw + notch, yi - notch_l), (xw + notch, yi + 0.1), (xw - 0.1, yi + 0.1)]
    left = prism(pts, "z", SIDE_WALL - 0.1, SIDE_WALL + notch_h)
    right = left.mirror(V(BASE[0] / 2, 0, 0), V(1, 0, 0))
    return left.fuse(right)


def scad_cuts():
    """The outside cuts of expansion_card_base(), SCAD frame: rails, ledge cut, its fillet."""
    left = scad_rail()
    right = left.mirror(V(BASE[0] / 2, 0, 0), V(1, 0, 0))
    ledge_cut, ledge_cut_d, ledge_r = 0.6, 3.2, 0.3
    ledge = Part.makeBox(BASE[0] + 2, ledge_cut_d + 1, ledge_cut + 1, V(-1, BASE[1] - ledge_cut_d, -1))
    yf = BASE[1] - ledge_cut_d
    lf = Part.makeBox(BASE[0] + 2, ledge_r + 0.1, ledge_r + 1, V(-1, yf - ledge_r, -1)).cut(
        Part.makeCylinder(ledge_r, BASE[0] + 4, V(-2, yf - ledge_r, ledge_r), V(1, 0, 0)))
    return [left, right, ledge, lf]


def usb_c_cutout():
    """module usb_c_cutout(open_top = false), board frame: a stadium hole along x, pushed 0.6 mm in for
    print tolerance (starts at y_scad = 29.6), the rear 2.3 mm flared to 3.84 mm.  Framework's hole has
    r = 1.315 around z = 3.515, 0.065 mm above the mid-plane of its board.  This board carries the plug
    the other way up, so if that offset belongs to the plug it is below the mid-plane here: the hole is
    centred on the mid-plane and has r = plug_cut_r, which clears the shell (r 1.2) either way."""
    xs = CX1 - (BASE[1] + 7 - 10 + 0.6)          # 4.56, the inner start of the cut-out
    zc = PLUG_Z                                   # 3.45
    hl = USB_C_W / 2 - USB_C_R                    # 2.93
    main = Part.Face(stadium_x(xs, YC, zc, hl, PLUG_CUT_R)).extrude(V(-10, 0, 0))
    fl = 10 - 7.7                                 # 2.3
    r1 = 3.84 / 2
    # the flare runs on 0.1 mm past its end (same taper) so that it meets the straight part at an angle
    # instead of tangent to it, which the boolean kernel does not survive
    ex = 0.1
    r2 = PLUG_CUT_R - (r1 - PLUG_CUT_R) * ex / fl
    cones = [Part.makeCone(r1, r2, fl + ex, V(xs, YC + s * hl, zc), V(-1, 0, 0)) for s in (-1, 1)]

    def rect(x, hy, hz):
        return Part.makePolygon([V(x, YC - hy, zc - hz), V(x, YC + hy, zc - hz), V(x, YC + hy, zc + hz),
                                 V(x, YC - hy, zc + hz), V(x, YC - hy, zc - hz)])
    # (the middle part's top and bottom faces would hold the cones' top and bottom lines exactly: 2 microns less)
    mid = Part.makeLoft([rect(xs, 1.8 * r1, r1 - 0.002), rect(xs - fl - ex, 1.8 * r2, r2 - 0.002)], True, True)
    return fuse_all([main] + cones + [mid])


# ----------------------------------------------------------------------------- the two parts
def lump_outer():
    b = box(NECK, Y0, 0, LX1, Y1, LUMP_H)
    vert = [e for e in b.Edges if abs(e.Vertexes[0].Point.z - e.Vertexes[1].Point.z) > 1e-6
            and abs(e.Vertexes[0].Point.x - LX1) < 1e-6]
    b = b.makeFillet(1.5, vert)
    top = [e for e in b.Edges if all(abs(v.Point.z - LUMP_H) < 1e-6 for v in e.Vertexes)]
    return b.makeFillet(1.0, top)


def build_bottom():
    lump = lump_outer()
    outer = fuse_all([box(CX0, Y0, 0, SEAM_X, Y1, T),
                      box(SEAM_X - 0.2, Y0, 0, NECK + 0.1, Y1, SPLIT_B),
                      lump.common(box(NECK - 1, Y0 - 1, -1, LX1 + 1, Y1 + 1, SPLIT_B))])
    card_hollow = box(CAV_X0, Y0 + WALL, FLOOR, NECK + 0.2, Y1 - WALL, T + 0.2)
    lump_hollow = box(NECK, Y0 + LWB, LUMP_FLOOR, END_IN, Y1 - LWB, T + 0.2)
    b = outer.cut(card_hollow.fuse(lump_hollow))
    adds = [to_board(scad_thickening())]
    # ledges under the tips of the board's ears (mech "ledges"), grown out of the plug-end wall and the thickening
    for (x0, y0, x1, y1) in MECH["ledges"]:
        ya, yb = (y0 - 0.6, y1) if y0 < YC else (y0, y1 + 0.6)
        adds.append(box(CAV_X0 - 0.1, ya, FLOOR - 0.1, x1, yb, PCB_Z))
    # screw post: radius screw_post_r_bottom under the board, a wider foot round the counterbore, a web to the wall
    sx, sy = SCREW
    rp = MECH["screw_post_r_bottom"]
    # (the foot stays below the 0805s C97/C98 that hang 1.45 mm down from the board next to it)
    adds += [cyl(sx, sy, LUMP_FLOOR - 0.1, 1.5, 2.5), Part.makeCone(2.2, rp, 0.5, V(sx, sy, 1.49)),
             cyl(sx, sy, 1.9, PCB_Z, rp), box(sx - 1.2, Y0 + LWB - 0.2, LUMP_FLOOR - 0.1, sx + 1.2, sy, PCB_Z - 0.5)]
    adds.append(cyl(SUPPORT[0], SUPPORT[1], LUMP_FLOOR - 0.1, PCB_Z, MECH["support_r_bottom"]))
    # Stops for the board, so that a push or a pull on the FireWire plug goes into the tray (and from there
    # into the bay's latch) instead of into the screw's hole, which has half a millimetre of board around
    # it, or into the USB-C plug.  Push: two blocks on the plug-end wall, in front of the ears' west edges.
    # Pull: two ribs on the end wall, behind the board's east edge, either side of the socket.
    ex0, ey0, ey1 = MECH["bay_x"][0], MECH["ear_y"][0], MECH["ear_y"][1]
    for ya, yb in ((ey0 + 2.0, ey0 + 4.5), (ey1 - 4.5, ey1 - 2.0)):
        adds.append(box(CAV_X0 - 0.1, ya, FLOOR - 0.1, ex0 - STOP_GAP, yb, PCB_TOP))
    ft0, ft1 = MECH["fw_tongue"]
    for ya, yb in ((ft0 - 4.0, ft0 - 1.5), (ft1 + 1.5, ft1 + 4.0)):
        adds.append(box(MECH["body_end"] + STOP_GAP, ya, LUMP_FLOOR - 0.1, END_IN + 0.1, yb, SPLIT_B))
    b = b.fuse(fuse_all(adds))

    cuts = [to_board(c) for c in scad_cuts()]
    cuts.append(usb_c_cutout())
    # Framework rounds the bottom edge of the outer end face (r 0.8) to match the laptop's edge.  Here the
    # floor carries on into the neck and the lump, where that rounding would be a groove that leaves 0.7 mm
    # of floor exactly where a pull on the cable bends the card: it is left out.
    # thermal window under the bridge, and a rebate in the outside of the floor for the plate that closes it:
    # the plate is far larger than the window, so that it spreads the heat over most of the card's underside
    # (a plate the size of the window alone would have about a fifth of the area to give it off from)
    wx0, wy0, wx1, wy1 = TW
    px0, py0, px1, py1 = PLATE
    cuts.append(rbox(px0 - REBATE_FIT, py0 - REBATE_FIT, -1, px1 + REBATE_FIT, py1 + REBATE_FIT, PLATE_T, 1.0 + REBATE_FIT))
    cuts.append(rbox(wx0, wy0, PLATE_T - 0.1, wx1, wy1, FLOOR + 0.5, 0.5))
    # the lump: thinner floor under the boost inductor, the slot for the board's tongue in the end wall
    px0, py0, px1, py1, pf = MECH["lump_pocket"]
    cuts.append(box(px0, py0, pf, px1, py1, LUMP_FLOOR + 0.3))
    ft0, ft1 = MECH["fw_tongue"]
    cuts.append(box(END_IN - 0.1, ft0 - LGAP, PCB_Z - 0.15, MECH["board_end"] + LGAP, ft1 + LGAP, SPLIT_B + 1))
    # a shallow relief in the floor under the rim at the back of the plug's shell, which is modelled as large
    # as the flare Framework cuts for it and would otherwise sit 0.03 mm above the floor
    cuts.append(box(CAV_X0 - 0.01, YC - 4.6, FLOOR - 0.15, PLUG_X1 + 0.4, YC + 4.6, FLOOR + 0.1))
    # screw: clearance through the post, counterbore for an ISO 7380 M2 button head (3.5 x 1.1) from below
    cuts.append(cyl(sx, sy, -1, PCB_Z + 0.2, 1.05))
    cuts.append(cyl(sx, sy, -1, 1.3, 1.9))
    # slots in the plug-end wall for the lid's hooks
    for ya, yb in HOOKS:
        cuts.append(box(CAV_X0 - 0.6, ya, 5.2, CAV_X0 + 0.1, yb, LID_Z0))
    return b.cut(fuse_all(cuts)).removeSplitter()


def build_top():
    lump = lump_outer().common(box(NECK - 1, Y0 - 1, SPLIT_T, LX1 + 1, Y1 + 1, LUMP_H + 1))
    lump = lump.cut(box(NECK + LW, Y0 + LW, SPLIT_T - 1, END_IN, Y1 - LW, ROOF_IN))           # lump cavity
    lump = lump.cut(box(NECK - 1, Y0 + LW, SPLIT_T - 1, NECK + LW + 0.1, Y1 - LW, LID_Z0))    # under the shoulder
    ly0, ly1 = Y0 + WALL + LID_GAP, Y1 - WALL - LID_GAP
    lx0 = CAV_X0 + LID_GAP
    adds = [box(lx0, ly0, LID_Z0, NECK + 0.6, ly1, T)]                                         # lid
    # stiffening ribs along the lid's sides (clear of the latch thickening, which ends at x = 7.66)
    for ya, yb in ((ly0, ly0 + 0.8), (ly1 - 0.8, ly1)):
        adds.append(box(7.9, ya, 5.0, NECK + 0.6, yb, LID_Z0 + 0.05))
    # hooks: tongues that slide into the slots of the plug-end wall, on a 45-degree wedge under the lid
    for ya, yb in HOOKS:
        adds.append(box(CAV_X0 - 0.5, ya + 0.1, 5.3, lx0 + 0.05, yb - 0.1, 5.9))
        adds.append(prism([(lx0 - 0.05, 5.3), (lx0 + 0.7, LID_Z0 + 0.05), (lx0 - 0.05, LID_Z0 + 0.05)], "y", ya + 0.1, yb - 0.1))
    sx, sy = SCREW
    rb = MECH["screw_boss_r_top"]
    adds.append(cyl(sx, sy, SPLIT_T, ROOF_IN + 0.2, rb))
    adds.append(box(sx - 1.2, Y0 + LW - 0.3, SPLIT_T + 1.0, sx + 1.2, sy, ROOF_IN + 0.2))       # web to the side wall
    t = lump.fuse(fuse_all(adds))
    cuts = [slot_x(END_IN - 0.3, LX1 + 1, YC - FW_W / 2 - 0.35, YC + FW_W / 2 + 0.35, SPLIT_T - 1, ROOF_IN - 0.05, 0.5)]
    if SCREW_MODE == "tap":
        cuts.append(cyl(sx, sy, SPLIT_T - 0.1, SPLIT_T + 7.5, 0.8))            # 1.6 mm pilot, 7.5 deep
    else:
        cuts.append(cyl(sx, sy, SPLIT_T - 0.1, SPLIT_T + 4.2, 1.6))            # M2 x 3 insert (OD 3.5 knurl)
        cuts.append(Part.makeCone(1.95, 1.6, 0.5, V(sx, sy, SPLIT_T - 0.01)))
        cuts.append(cyl(sx, sy, SPLIT_T + 4.1, SPLIT_T + 6.5, 1.1))
    return t.cut(fuse_all(cuts)).removeSplitter()


# ----------------------------------------------------------------------------- the board and what is on it
def board_slab():
    edges = []
    for sh in outline.shapes():
        if sh[0] == "seg":
            edges.append(Part.LineSegment(V(sh[1], sh[2], PCB_Z), V(sh[3], sh[4], PCB_Z)).toShape())
        else:
            _, cx, cy, r, a0, a1 = sh
            p = [V(cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a)), PCB_Z) for a in (a0, (a0 + a1) / 2, a1)]
            edges.append(Part.Arc(*p).toShape())
    w = Part.Wire(Part.__sortEdges__(edges))
    return Part.Face(w).extrude(V(0, 0, PCB_T)).cut(cyl(SCREW[0], SCREW[1], 0, 10, 1.1))


def plug_body():
    """Molex 105444 shell in board coordinates (for the checks and the props)."""
    xf = PLUG_X1 - PLUG_FLARE
    straight = Part.Face(stadium_x(PLUG_X0, YC, PLUG_Z, PLUG_HL, PLUG_R)).extrude(V(xf - PLUG_X0, 0, 0))
    flare = Part.makeLoft([stadium_x(xf, YC, PLUG_Z, PLUG_HL, PLUG_R),
                           stadium_x(PLUG_X1, YC, PLUG_Z, PLUG_FHW - PLUG_FR, PLUG_FR)], True, True)
    return straight.fuse(flare)


def socket_body():
    """The socket's envelope: shell with side tabs, the raised middle of its roof, the four legs."""
    xb = MECH["board_end"] - (10.42 - 0.85)
    s = box(xb, YC - FW_W / 2, PCB_TOP, FW_FACE, YC + FW_W / 2, PCB_TOP + 8.2)
    s = s.fuse(box(xb, YC - 3.88, PCB_TOP + 8.0, FW_FACE, YC + 3.88, PCB_TOP + FW_H))
    for dy in (1.89, 3.89):
        for sy in (-5.4, 5.4):
            s = s.fuse(cyl(MECH["board_end"] - 10.42 + dy, YC + sy, PCB_TOP - 1.75, PCB_TOP + 0.01, 0.55))
    return s


def footprints():
    """(ref, footprint name, side, courtyard bbox in board coordinates) for every footprint on the board."""
    text = open(os.path.join(ROOT, "hw", "thunderwire.kicad_pcb")).read()
    out, i = [], 0
    while True:
        i = text.find("\n\t(footprint ", i)
        if i < 0:
            break
        depth, j = 0, i + 1
        while True:
            c = text[j]
            if c == "(":
                depth += 1
            elif c == ")":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        blk = text[i + 1:j + 1]
        i = j
        name = re.match(r'\s*\(footprint "([^"]*)"', blk).group(1)
        layer = re.search(r'\(layer "([^"]+)"\)', blk).group(1)
        at = re.search(r'\(at ([-\d.]+) ([-\d.]+)(?: ([-\d.]+))?\)', blk)
        ref = (re.search(r'\(property "Reference" "([^"]*)"', blk) or [None, ""])[1]
        x0, y0, rot = float(at.group(1)), float(at.group(2)), float(at.group(3) or 0)
        pts = []
        for g in re.finditer(r'\(fp_(?:rect|line|circle|arc|poly)\b((?:(?!\(fp_|\(pad ).)*?)\(layer "([^"]+)"\)', blk, re.S):
            body = g.group(1)
            if not g.group(2).endswith(".CrtYd"):
                continue
            pts += [(float(a), float(b)) for a, b in re.findall(r'\((?:start|end|mid|center|xy) ([-\d.]+) ([-\d.]+)\)', body)]
        if not pts:
            continue
        c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
        bp = [(x0 + px * c + py * s, y0 - px * s + py * c) for px, py in pts]
        xs, ys = [p[0] for p in bp], [p[1] for p in bp]
        out.append((ref, name.split(":")[-1], "B" if layer.startswith("B") else "F", (min(xs), min(ys), max(xs), max(ys))))
    return out


def height(fpname):
    best = None
    for k, h in MECH["heights"].items():
        if fpname.startswith(k) and (best is None or len(k) > len(best[0])):
            best = (k, h)
    return best[1] if best else None


def component_boxes(shrink=0.15):
    """Courtyard boxes (shrunk by 0.15 mm a side) as tall as mech.json says, on their side of the board.
    J1 and J2 are checked with their own bodies; test pads have no height."""
    boxes, missing = [], []
    for ref, name, side, (x0, y0, x1, y1) in footprints():
        if ref in ("J1", "J2") or not ref:
            continue
        h = height(name)
        if h is None:
            missing.append(ref + " " + name)
            h = 1.5
        if h <= 0:
            continue
        x0, y0, x1, y1 = x0 + shrink, y0 + shrink, x1 - shrink, y1 - shrink
        zz = (PCB_TOP, PCB_TOP + h) if side == "F" else (PCB_Z - h, PCB_Z)
        boxes.append((ref, name, side, box(x0, y0, zz[0], x1, y1, zz[1])))
    return boxes, missing


# ----------------------------------------------------------------------------- export helpers
def mirror_y(s):
    return s.mirror(V(0, 0, 0), V(0, 1, 0))


def export(shape, base, deflection=0.03):
    shape = mirror_y(shape)
    shape.exportStep(base + ".step")
    MeshPart.meshFromShape(Shape=shape, LinearDeflection=deflection, AngularDeflection=0.25).write(base + ".stl")
    return shape


def wrl(path, parts):
    """Minimal VRML2 writer (KiCad convention: 1 unit = 2.54 mm).  parts: [(shape, (r, g, b), shininess)]"""
    with open(path, "w") as f:
        f.write("#VRML V2.0 utf8\n")
        for shape, col, shin in parts:
            pts, tris = shape.tessellate(0.03)
            f.write("Shape { appearance Appearance { material Material { diffuseColor %.3f %.3f %.3f specularColor 0.3 0.3 0.3 shininess %.2f } }\n" % (*col, shin))
            f.write(" geometry IndexedFaceSet { solid FALSE creaseAngle 0.5 coord Coordinate { point [\n")
            f.write(",".join("%.4f %.4f %.4f" % (p.x / 2.54, p.y / 2.54, p.z / 2.54) for p in pts))
            f.write("] } coordIndex [\n")
            f.write(",".join("%d,%d,%d,-1" % t for t in tris))
            f.write("] } }\n")


def model(name, parts):
    """parts in footprint coordinates (x, y down, z up from the board surface); export STEP + WRL."""
    solids = [(mirror_y(s), c, sh) for s, c, sh in parts]
    comp = Part.makeCompound([s for s, _, _ in solids])
    comp.exportStep(os.path.join(LIB3D, name + ".step"))
    wrl(os.path.join(LIB3D, name + ".wrl"), solids)


def board_models():
    black, dark, metal, gold, lcp = (0.08, 0.08, 0.09), (0.25, 0.27, 0.3), (0.78, 0.78, 0.8), (0.85, 0.7, 0.3), (0.1, 0.1, 0.1)
    # ASM2464PD: 10x10 FCCSP, substrate + bare flip-chip die
    model("ASM2464PD", [(box(-5, -5, 0.15, 5, 5, 0.5), (0.05, 0.25, 0.12), 0.2),
                        (box(-3.6, -3.6, 0.5, 3.6, 3.6, 0.98), dark, 0.7)])
    # FW643E-2: 7x7 mm moulded BGA.  No package drawing is public: 1.2 mm is the usual height of a 0.5 mm pitch part
    body = rbox(-3.5, -3.5, 0.2, 3.5, 3.5, 1.2, 0.2)
    model("FW643E_BGA127", [(body, black, 0.3), (cyl(-2.9, -2.9, 1.2, 1.22, 0.25), (0.5, 0.5, 0.5), 0.1)])
    # 1394b 9-pin bilingual receptacle (YWF PI4FW-R22B-003): shell 11.1 x 10.4 x 8.5, opening 7.65 x 4.5
    yb, yf = -(10.42 - 0.85), 0.83               # rear / front of the shell in footprint y
    shell = box(-5.55, yb, 0.0, 5.55, yf, 8.2)
    shell = shell.fuse(box(-3.88, yb, 8.2, 3.88, yf, 8.5))
    window = box(-3.825, yf - 1.3, 1.55, 3.825, yf + 1, 6.05)
    shell = shell.cut(box(-4.5, yb + 1.2, 1.0, 4.5, yf - 1.2, 7.3)).cut(window)
    face = box(-4.5, yf - 1.2, 1.0, 4.5, yf - 0.9, 7.3).cut(window)
    tongue = box(-2.9, yb + 1.2, 3.45, 2.9, yf - 0.9, 4.25)
    back = box(-4.4, yb + 1.2, 1.0, 4.4, yb + 2.4, 7.2)
    legs = [cyl(x, -10.42 + dy, -1.75, 0.0, 0.55) for x in (-5.4, 5.4) for dy in (1.89, 3.89)]
    tails = [box(-2.6 + 0.65 * i - 0.15, -10.42 - 1.2, 0.0, -2.6 + 0.65 * i + 0.15, yb + 0.2, 0.25) for i in range(9)]
    model("FW800_Receptacle", [(shell, metal, 0.8), (face, lcp, 0.1), (tongue, lcp, 0.1), (back, lcp, 0.1)] +
          [(l, metal, 0.8) for l in legs] + [(t, gold, 0.8) for t in tails])
    # Plain bodies for packages the stock KiCad library has a footprint but no model for.  Sizes from the datasheets.
    model("X1SON_DPY_1.0x0.6", [(box(-0.5, -0.3, 0.02, 0.5, 0.3, 0.4), black, 0.3)])
    model("X2SON_DQL_1.4x2.0", [(box(-0.7, -1.0, 0.02, 0.7, 1.0, 0.4), black, 0.3)])
    model("VQFN_RNR_2.5x2.0", [(box(-1.25, -1.0, 0.02, 1.25, 1.0, 0.9), black, 0.3)])
    # USB-C plug, Molex 105444 (footprint frame as in gen/mkfp.py: origin at the floor of the board slot, plug
    # towards -y, tongue edge at y = -0.96, the board's surface at z = 0 and the board below it, so the shell is
    # centred at z = -0.4 on the board's mid-plane).  The footprint sits on the back; KiCad turns the model with it.
    zc, y1, y0 = -PCB_T / 2, -0.96, -0.96 - 10.0
    yfl = y1 - PLUG_FLARE

    def st(y, hl, r):
        a, b = -hl, hl
        e = [Part.LineSegment(V(a, y, zc - r), V(b, y, zc - r)).toShape(),
             Part.Arc(V(b, y, zc - r), V(b + r, y, zc), V(b, y, zc + r)).toShape(),
             Part.LineSegment(V(b, y, zc + r), V(a, y, zc + r)).toShape(),
             Part.Arc(V(a, y, zc + r), V(a - r, y, zc), V(a, y, zc - r)).toShape()]
        return Part.Wire(e)
    outer = Part.Face(st(y0, PLUG_HL, PLUG_R)).extrude(V(0, yfl - y0, 0))
    hollow = Part.Face(st(y0 - 0.1, PLUG_HL, PLUG_R - 0.25)).extrude(V(0, 6.6, 0))
    flare = Part.makeLoft([st(yfl, PLUG_HL, PLUG_R), st(y1, PLUG_FHW - PLUG_FR, PLUG_FR)], True, True)
    shell = outer.cut(hollow).fuse(flare)
    insul = Part.Face(st(y0 + 6.4, PLUG_HL, PLUG_R - 0.26)).extrude(V(0, 0.4, 0))
    contacts = []
    for i in range(12):
        x = -2.75 + 0.5 * i
        contacts.append(box(x - 0.1, y1, 0.0, x + 0.1, 0.45, 0.08))                  # row on this face
        contacts.append(box(x - 0.1, y1, -PCB_T - 0.08, x + 0.1, 0.45, -PCB_T))      # row on the other face
    model("USB_C_Plug_105444", [(shell, metal, 0.8), (insul, lcp, 0.1)] + [(c, gold, 0.8) for c in contacts])


def props():
    def save(shape, name):
        MeshPart.meshFromShape(Shape=mirror_y(shape), LinearDeflection=0.05, AngularDeflection=0.3).write(os.path.join(PROPS, name + ".stl"))

    # FireWire 800 plug in the socket, straight cable
    xr = LX1 + 0.6
    fmet = box(FW_FACE - 7.5, YC - 3.7, FW_ZC - 2.15, xr + 0.1, YC + 3.7, FW_ZC + 2.15)
    save(fmet, "fw_plug_metal")
    fover = slot_x(xr, xr + 30, YC - 8.2, YC + 8.2, FW_ZC - 5.2, FW_ZC + 5.2, 2.5)
    fstrain = Part.makeCone(4.6, 3.4, 12, V(xr + 30, YC, FW_ZC), V(1, 0, 0))
    save(fover.fuse(fstrain), "fw_plug_overmold")
    save(xcyl(xr + 41.5, xr + 85, YC, FW_ZC, 3.0), "fw_cable")
    # thermal plate (outer face flush with z = 0) and the gap pad between it and the back of the board
    save(plate_shape(), "thermal_plate")
    save(pad_shape(), "gap_pad")


def plate_shape():
    px0, py0, px1, py1 = PLATE
    return rbox(px0, py0, 0, px1, py1, PLATE_T, 1.0)


PAD_RELIEF = []                    # filled by main(): parts on the back inside the window that the pad is cut around


def pad_shape():
    wx0, wy0, wx1, wy1 = TW
    p = rbox(wx0 + 0.25, wy0 + 0.25, PLATE_T, wx1 - 0.25, wy1 - 0.25, PCB_Z, 0.5)
    for (x0, y0, x1, y1) in PAD_RELIEF:
        p = p.cut(box(x0 - 0.3, y0 - 0.3, PLATE_T - 1, x1 + 0.3, y1 + 0.3, PCB_Z + 1))
    return p


# ----------------------------------------------------------------------------- measuring
def spans(shape, p0, p1):
    """Intervals (distance from p0) where the straight line p0-p1 runs inside shape."""
    d = p1.sub(p0)
    L = d.Length
    d.normalize()
    out = []
    for e in shape.common(Part.makeLine(p0, p1)).Edges:
        a = (e.Vertexes[0].Point - p0).dot(d)
        b = (e.Vertexes[-1].Point - p0).dot(d)
        out.append((min(a, b), max(a, b)))
    return sorted(out), L


def z_below(shape, x, y, z):
    """Highest material face below z on the vertical through (x, y)."""
    sp, _ = spans(shape, V(x, y, -1), V(x, y, 30))
    tops = [b - 1 for a, b in sp if b - 1 <= z + 1e-6]
    return max(tops) if tops else None


def z_above(shape, x, y, z):
    sp, _ = spans(shape, V(x, y, -1), V(x, y, 30))
    bots = [a - 1 for a, b in sp if a - 1 >= z - 1e-6]
    return min(bots) if bots else None


def thickness(shape, p0, p1, near):
    """Length of the material interval along p0-p1 that contains the point at distance 'near' from p0."""
    sp, _ = spans(shape, p0, p1)
    for a, b in sp:
        if a - 1e-6 <= near <= b + 1e-6:
            return b - a
    return 0.0


def vol(a, b):
    try:
        return a.common(b).Volume
    except Exception as e:                        # a boolean that fails is a failed check, not a zero
        return float("nan")


# ----------------------------------------------------------------------------- main
def main():
    report = os.path.join(OUT, "report.txt")
    if os.path.exists(report):
        os.remove(report)                    # never leave a stale report behind a failed run
    lines, fails = [], []

    def out(s=""):
        lines.append(s)

    def check(ok, what):
        out(("  ok    " if ok else "  FAIL  ") + what)
        if not ok:
            fails.append(what)

    bottom = build_bottom()
    top = build_top()
    slab = board_slab()
    plug = plug_body()
    sock = socket_body()
    comps, missing = component_boxes()
    comp = Part.makeCompound([c[3] for c in comps])

    # gap pad: cut around parts on the back that stand taller than 0.6 mm inside the window
    wx0, wy0, wx1, wy1 = TW
    in_window = []
    for ref, name, side, b in comps:
        bb = b.BoundBox
        if side == "B" and bb.XMax > wx0 and bb.XMin < wx1 and bb.YMax > wy0 and bb.YMin < wy1:
            in_window.append((ref, name, PCB_Z - bb.ZMin, bb))
            if PCB_Z - bb.ZMin > 0.6:
                PAD_RELIEF.append((bb.XMin, bb.YMin, bb.XMax, bb.YMax))

    t = export(top, os.path.join(OUT, "shell_top"))
    b = export(bottom, os.path.join(OUT, "shell_bottom"))
    board_models()
    props()

    out("thunderwire card enclosure (case/shell.py)")
    out("card body: port of Framework's Parametric Expansion Card, (c) 2021 Nirav Patel, Framework Computer LLC, CC BY 4.0")
    out("screw mode: %s" % SCREW_MODE)
    out()
    out("parts")
    for name, s in (("shell_bottom", bottom), ("shell_top", top)):
        bb = s.optimalBoundingBox()
        out("  %-12s volume %6.0f mm3  valid %s  solids %d  bbox x %.2f..%.2f y %.2f..%.2f z %.2f..%.2f"
            % (name, s.Volume, s.isValid(), len(s.Solids), bb.XMin, bb.XMax, bb.YMin, bb.YMax, bb.ZMin, bb.ZMax))
        check(s.isValid() and len(s.Solids) == 1, "%s is one valid solid" % name)
    out()
    out("card body envelope (both parts, x <= card_x[1])")
    env = top.fuse(bottom).common(box(CX0 - 20, -20, -20, CX1, 60, 60)).optimalBoundingBox()
    out("  length (x) %.3f  width (y) %.3f  thickness (z) %.3f   Framework: 32.0 x 30.0 x 6.8" % (env.XLength, env.YLength, env.ZLength))
    out("  x %.3f..%.3f (card_x %.2f..%.2f)  y %.3f..%.3f  z %.3f..%.3f" % (env.XMin, env.XMax, CX0, CX1, env.YMin, env.YMax, env.ZMin, env.ZMax))
    check(abs(env.XLength - 32) < 0.01 and abs(env.YLength - 30) < 0.01 and abs(env.ZLength - 6.8) < 0.01, "envelope 32.0 x 30.0 x 6.8")
    lump_bb = top.fuse(bottom).common(box(CX1, -20, -20, 100, 60, 60)).optimalBoundingBox()
    out("  lump: x %.2f..%.2f, width %.2f, height %.2f (lump_h %.1f), bottom at z %.3f" % (lump_bb.XMin, lump_bb.XMax, lump_bb.YLength, lump_bb.ZMax, LUMP_H, lump_bb.ZMin))
    check(abs(lump_bb.ZMin) < 1e-6 and abs(lump_bb.ZMax - LUMP_H) < 1e-6, "lump bottom flush with z = 0, top at lump_h")
    out()
    out("USB-C plug")
    pb = plug.optimalBoundingBox()
    out("  plug shell x %.2f..%.2f (%.2f beyond the plug-end face), centre z %.3f, the board's mid-plane (Framework's opening: %.3f)"
        % (pb.XMin, pb.XMax, CX0 - pb.XMin, (pb.ZMin + pb.ZMax) / 2, FW_PLUG_Z))
    dmin, dpts = plug.distToShape(bottom)[:2]
    out("  smallest gap plug to tray %.3f mm at (%.2f, %.2f, %.2f) (opening r %.3f around z %.3f against shell r %.2f; Framework: r %.3f around %.3f)"
        % (dmin, dpts[0][1].x, dpts[0][1].y, dpts[0][1].z, PLUG_CUT_R, PLUG_Z, PLUG_R, USB_C_R, FW_PLUG_Z))
    check(dmin > 0.1, "plug clears the opening by more than 0.1 mm")
    out()
    out("free height (measured on the solids along verticals)")
    pts = [("card body", 20.0, 24.0, MECH["clear_top"], MECH["clear_bottom"]), ("card body", 28.0, 10.0, MECH["clear_top"], MECH["clear_bottom"]),
           ("lump", 40.0, 22.0, FW_H + 0.25, None), ("lump", 47.0, 14.0, FW_H + 0.25, None)]
    for where, x, y, need_top, need_bot in pts:
        za, zb = z_above(top, x, y, PCB_TOP), z_below(bottom, x, y, PCB_Z)
        over, under = za - PCB_TOP, PCB_Z - zb
        nb = need_bot if need_bot is not None else 2.1
        out("  %-9s at (%.1f, %.1f): over the front %.3f (needs %.2f), under the back %.3f (needs %.2f)" % (where, x, y, over, need_top, under, nb))
        check(over >= need_top - 1e-6 and under >= nb - 1e-6, "free height at (%.1f, %.1f)" % (x, y))
    pk = MECH["lump_pocket"]
    zb = z_below(bottom, (pk[0] + pk[2]) / 2, (pk[1] + pk[3]) / 2, PCB_Z)
    out("  inductor pocket: under the back %.3f; XAL4020 %.2f + margin %.2f" % (PCB_Z - zb, MECH["heights"]["L_Coilcraft_XAL4020"], MECH["height_margin"]))
    check(PCB_Z - zb >= MECH["heights"]["L_Coilcraft_XAL4020"] + MECH["height_margin"] - 1e-6, "inductor pocket depth")
    zsock = z_above(top, MECH["board_end"] - 4, YC, PCB_TOP + 1)
    out("  over the socket: roof underside %.3f, socket top %.3f, gap %.3f" % (zsock, PCB_TOP + FW_H, zsock - PCB_TOP - FW_H))
    check(zsock - PCB_TOP - FW_H >= MECH["height_margin"] - 1e-6, "roof clears the socket")
    out()
    out("walls (measured)")
    walls = [
        ("card side wall (x 20, z 5.5)", bottom, V(20, Y0 - 1, 5.5), V(20, YC, 5.5), 1.0 + 0.5, WALL),
        ("card side wall at the latch thickening (x 5.0, z 5.0)", bottom, V(5.0, Y0 - 1, 5.0), V(5.0, YC, 5.0), 1.0 + 0.5, WALL + 1.0),
        ("card floor (x 28, y 24)", bottom, V(28, 24, -1), V(28, 24, 3), 1.0 + 0.5, FLOOR),
        ("plug-end wall (y 6, z 3)", bottom, V(CX0 - 1, 6, 3), V(10, 6, 3), 1.0 + 0.5, WALL),
        ("lid (x 20, y 16)", top, V(20, 16, 4.5), V(20, 16, 8), 6.4 - 4.5, LID),
        ("thermal rebate ledge (x 12.0, y 12.8)", bottom, V(12.0, 12.8, -1), V(12.0, 12.8, 3), 2.25, FLOOR - PLATE_T),
        ("lump floor (x 47, y 20)", bottom, V(47, 20, -1), V(47, 20, 3), 1.4, LUMP_FLOOR),
        ("lump floor under the inductor", bottom, V(40.2, 7.8, -1), V(40.2, 7.8, 3), 1.2, MECH["lump_pocket"][4]),
        ("lump side wall, bottom half (x 45, z 2)", bottom, V(45, Y0 - 1, 2), V(45, YC, 2), 1.5, LWB),
        ("lump side wall, top half (x 45, z 8)", top, V(45, Y0 - 1, 8), V(45, YC, 8), 1.5, LW),
        ("lump roof (x 45, y 16)", top, V(45, 16, 10), V(45, 16, 15), 3.0, LUMP_ROOF),
        ("shoulder (y 8, z 10)", top, V(NECK - 1, 8, 10), V(40, 8, 10), 1.5, LW),
        ("end wall, top half (y 8, z 8)", top, V(45, 8, 8), V(LX1 + 1, 8, 8), LX1 - 45 - 0.5, LW),
        ("end wall, bottom half (y 5, z 2)", bottom, V(45, 5, 2), V(LX1 + 1, 5, 2), LX1 - 45 - 0.5, LW),   # (clear of the pull-stop ribs)
    ]
    for what, s, p0, p1, near, want in walls:
        th = thickness(s, p0, p1, near)
        out("  %-55s %.3f (designed %.2f)" % (what, th, want))
        check(abs(th - want) < 0.01, what)
    out("  board to wall: card body %.2f (Framework), lump %.2f" % (WALL and (Y1 - WALL - (YC + 13)), LGAP))
    out("  note: lump side walls are %.2f in the bottom half (beside the board edge, gap %.2f) and lump_wall = %.2f above it" % (LWB, LGAP, LW))
    out()
    out("interference (volume of the boolean common, mm3; all must be ~0)")
    pairs = [("shell_top    x board slab", top, slab), ("shell_bottom x board slab", bottom, slab),
             ("shell_top    x socket", top, sock), ("shell_bottom x socket", bottom, sock),
             ("shell_top    x shell_bottom", top, bottom),
             ("shell_top    x plug", top, plug), ("shell_bottom x plug", bottom, plug),
             ("shell_top    x components (%d courtyard boxes)" % len(comps), top, comp),
             ("shell_bottom x components", bottom, comp)]
    for what, a_, b_ in pairs:
        v = vol(a_, b_)
        out("  %-48s %.4f" % (what, v))
        check(v == v and v < 0.01, what)
    if missing:
        out("  (no height in mech.json, checked as 1.5 mm: %s)" % ", ".join(missing))
    out()
    out("assembly paths (volume of the common at each pose, mm3)")
    assy = Part.makeCompound([slab, plug, sock] + [c[3] for c in comps])
    out("  board in: plug first through the cut-out, socket end raised (turned about the cut-out), slid home, lowered")
    for s_, th in ((8.4, 3.0), (6.0, 3.0), (3.0, 3.0), (0.0, 3.0), (0.0, 1.5)):
        m = assy.copy()
        m.translate(V(s_, 0, 0))
        m.rotate(V(2.9, 0, PLUG_Z), V(0, 1, 0), -th)
        v = vol(bottom, m)
        out("    shifted %.1f mm, tilted %.1f deg: %.4f" % (s_, th, v))
        check(v == v and v < 0.01, "board path at %.1f mm / %.1f deg" % (s_, th))
    out("  lid on: hooks into the plug-end wall with the lump end raised, then swung down about the hooks")
    fixed = Part.makeCompound([bottom, slab, plug, sock] + [c[3] for c in comps])
    for s_, th in ((0.7, 4.0), (0.0, 4.0), (0.0, 2.0), (0.0, 0.7)):
        m = top.copy()
        m.translate(V(s_, 0, 0))
        m.rotate(V(3.4, 0, 5.6), V(0, 1, 0), -th)
        v = vol(fixed, m)
        out("    shifted %.1f mm, tilted %.1f deg: %.4f" % (s_, th, v))
        check(v == v and v < 0.01, "lid path at %.1f mm / %.1f deg" % (s_, th))
    out()
    out("thermal plate and gap filler")
    pl = plate_shape().BoundBox
    out("  window in the floor %.1f x %.1f mm at x %.1f..%.1f, y %.1f..%.1f (under U1)" % (wx1 - wx0, wy1 - wy0, wx0, wx1, wy0, wy1))
    out("  plate %.1f x %.1f x %.1f mm at x %.1f..%.1f, y %.1f..%.1f (corners r 1.0), glued from outside into a %.2f x %.2f x %.1f rebate,"
        % (pl.XLength, pl.YLength, PLATE_T, pl.XMin, pl.XMax, pl.YMin, pl.YMax, pl.XLength + 2 * REBATE_FIT, pl.YLength + 2 * REBATE_FIT, PLATE_T))
    out("    outer face flush.  Alumina (a TO-3P insulator plate is this size) is the default: it conducts heat well enough")
    out("    for this and is no floating piece of metal 2 mm from the bridge.  An aluminium plate works too if it is")
    out("    anodised or bonded to ground (copper tape to the GND test pad).")
    gap = PCB_Z - PLATE_T
    out("  plate to the back of the board %.2f mm, filled through the window with a dispensed, non-setting thermal gap" % gap)
    out("    filler (putty).  Not a pad: %.2f mm of pad squeezed into that gap pushes on a %.1f mm board for good, with" % (2.5, PCB_T))
    out("    nothing above the bridge to hold it down.")
    out("  parts on the back inside the window, which the filler flows around (height):")
    for ref, name, h, bb in sorted(in_window, key=lambda r: -r[2]):
        out("    %-5s %-34s %.2f" % (ref, name, h))
    out()
    out("printing (FDM, 0.4 mm nozzle)")
    out("  shell_bottom: outer bottom face on the bed.  Support from the build plate only: under the ledge cut at")
    out("    the plug end (3.2 mm deep, 0.6 high) and in the two latch pockets / ramps (ceiling at z 4.25, 1.8 deep).")
    out("    The rail grooves (0.81 overhang), the hook slots (0.6) and the plug opening print without support.")
    out("    The plate's rebate is a pocket 1 mm deep in the face that lies on the bed, with a 0.5 mm ceiling 20 mm")
    out("    across: print it over support, or bridge it and accept a rough face that the plate hides.")
    out("    Material: the card runs warm in a closed bay.  PLA softens there; use PETG at least, ASA/ABS or PA12 for choice.")
    out("  shell_top: stands on the end wall's outer face (x = %.2f on the bed), lid pointing up: no support.  The" % LX1)
    out("    shoulder's underside bridges 27.6 mm between the side walls; the hook wedges are 45 degrees; brim advised")
    out("    (52 mm tall).")
    out("assembly")
    out("  1. board: feed the plug through the opening from inside with the socket end raised ~2.5 mm, slide it home")
    out("     until the ears meet their stops, lower the socket end (the tongue drops into the slot in the end wall,")
    out("     the ears onto the ledges, the east edge in front of the two ribs on the end wall);")
    out("  2. lid: push its two hooks under the plug-end wall with the lump end raised, swing the lump down over the socket;")
    out("  3. one M2 screw from below through the post and the board into the lid's boss: %s;" %
        ("thread-forming screw for plastics, M2 x 8, button head (ISO 7380 size), 1.6 mm pilot" if SCREW_MODE == "tap"
         else "M2 x 6 button head into an M2 x 3 heat-set insert (set into the lid first)"))
    out("  4. turn the card over, press gap filler through the window onto the back of the board until it stands a")
    out("     little proud of the rebate's floor, and glue the plate in (it squeezes the filler flat).")
    out("  board stops: %.2f mm of play each way between the ears and the blocks on the plug-end wall, and between the" % STOP_GAP)
    out("    board's east edge and the ribs on the end wall; file them if the print comes out tight.")
    out()
    out("result: %s" % ("all checks passed" if not fails else "%d check(s) FAILED: %s" % (len(fails), "; ".join(fails))))
    with open(report, "w") as f:
        f.write("\n".join(lines) + "\n")
    if fails:
        os._exit(1)


if os.environ.get("TW_SHELL_LIB"):              # imported by a test harness: define only
    pass
else:
  try:
    main()
  except Exception:                             # freecadcmd exits 0 on a script error: make it loud
    import traceback
    traceback.print_exc()
    os._exit(1)
  os._exit(0)
