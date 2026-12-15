"""thunderwire enclosure + 3D helper models.  Run with:  freecadcmd case/shell.py

Coordinates follow the PCB: x along the board (USB-C end at x = 0, FireWire end at x = PCB_L), y across
(as in the KiCad file, y grows "down" in the top view), z up with the PCB bottom at z = 0.  Shapes
are mirrored in y on export so the files are right-handed and line up with KiCad's STEP export
(x, -y, z).

Outputs
  case/out/shell_top.{step,stl}, shell_bottom.{step,stl}     the two printable halves
  hw/lib/3d/*.step + *.wrl                                    board models for the custom footprints
  render/props/*.stl                                          heatsink, cable plugs (render props)
"""
import json
import os
import math
import FreeCAD
import Part
import MeshPart
from FreeCAD import Vector as V

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "out")
LIB3D = os.path.join(HERE, "..", "hw", "lib", "3d")
PROPS = os.path.join(HERE, "..", "render", "props")
for d in (OUT, LIB3D, PROPS):
    os.makedirs(d, exist_ok=True)

# ----------------------------------------------------------------------------- parameters
PCB_T = 1.6
MECH = json.load(open(os.path.join(HERE, "mech.json")))
PCB_L, PCB_W = MECH["board"]
BODY_X0, BODY_X1 = 1.45, PCB_L - 0.85  # PCB main body; the connector tongues run out to x = 0 and x = PCB_L
YC = 16.0                             # connector centre line
USB_FACE, FW_FACE = -0.17, PCB_L + 0.83   # receptacle front faces (they overhang the tongues)
USB_W, USB_H = 8.94, 3.26             # Molex 105450-0101 shell
USB_ZC = PCB_T + 1.62                 # receptacle centre line above the PCB bottom
FW_W, FW_H = 11.8, 8.5                # YWF PI4FW-R22B-003 shell incl. side tabs
LOCK_OFFSET = 6.8                     # USB Type-C Locking Connector Spec 1.0, single screw: hole axis above the port centre
LOCK_MODE = os.environ.get("TW_LOCK", "insert")   # "insert": 3.2 mm bore for an M2 heat-set insert; "tap": 1.6 mm pilot for an M2 tap

FIT = 0.35                            # clearance on every sliding / dropping fit (FDM: +/-0.2 mm parts)
WALL = 1.6
WALL_END = 1.4                        # end walls: leaves FIT between the PCB body and the wall
GAP = FIT                             # PCB to side wall
X0, X1 = USB_FACE - 0.13, FW_FACE + 0.07          # outer faces: receptacle faces sit ~0.1 mm behind them
Y0, Y1 = -GAP - WALL, PCB_W + GAP + WALL
Z_FLOOR_IN = -2.6                     # clearance under the PCB (tallest part: 2.1 mm inductor)
Z0 = Z_FLOOR_IN - 1.4
Z_ROOF_IN = PCB_T + FW_H + 1.1        # 1.1 mm over the FireWire shell: leaves 1.6 mm of lid over the lock-insert bore
Z1 = Z_ROOF_IN + 2.0
SPLIT = PCB_T                         # parting plane = PCB top surface
LAP = 1.0                             # half-lap joint height
LAP_PLAY = 0.2                        # radial play in the lap
SCREWS = [tuple(p) for p in MECH["screws"]]       # M2 through the PCB (the board's mounting holes)
UT, FT = MECH["usb_tongue"], MECH["fw_tongue"]    # y range of the two PCB tongues
LED_USB, LED_FW = MECH["led_usb"], MECH["led_fw"]  # status LEDs beside the ports (footprint origins)
POSTS = [tuple(p) for p in MECH["supports"]]      # plain supports under the PCB
ASM = (18.5, 12.78)                   # hot chip (vents + heatsink)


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


def slot_x(x0, x1, y0, y1, z0, z1, r=0.6):
    """Opening through an end wall, rounded in the y-z plane."""
    b = box(x0, y0, z0, x1, y1, z1)
    edges = [e for e in b.Edges if abs(e.Vertexes[0].Point.x - e.Vertexes[1].Point.x) > 1e-6]
    return b.makeFillet(r, edges)


def slot_xy(x0, x1, y0, y1, z0, z1, r):
    """Box running along y whose x-z cross-section is rounded (USB-C shell)."""
    b = box(x0, y0, z0, x1, y1, z1)
    edges = [e for e in b.Edges if abs(e.Vertexes[0].Point.y - e.Vertexes[1].Point.y) > 1e-6]
    return b.makeFillet(r, edges)


def build():
    outer = rbox(X0, Y0, Z0, X1, Y1, Z1, 3.0, 1.2)
    cavity = rbox(X0 + WALL_END, Y0 + WALL, Z_FLOOR_IN, X1 - WALL_END, Y1 - WALL, Z_ROOF_IN, 1.6)
    shell = outer.cut(cavity)

    # ---- features that belong to the top half ------------------------------------------------
    lock_z = USB_ZC + LOCK_OFFSET
    boss = box(X0 + 0.2, YC - 3.6, lock_z - 2.9, X0 + 5.6, YC + 3.6, Z_ROOF_IN + 0.1)
    top_add = [boss]
    for (x, y) in SCREWS:
        top_add.append(cyl(x, y, SPLIT, Z_ROOF_IN + 0.1, MECH["screw_boss_r_top"]))
    # ---- features that belong to the bottom half ---------------------------------------------
    bot_add = []
    for (x, y) in SCREWS:
        bot_add.append(cyl(x, y, Z_FLOOR_IN - 0.1, 0.0, MECH["screw_post_r_bottom"]))
    for (x, y) in POSTS:
        bot_add.append(cyl(x, y, Z_FLOOR_IN - 0.1, 0.0, MECH["support_r_bottom"]))

    # ---- cuts --------------------------------------------------------------------------------
    cuts = []
    # USB-C: opening for the receptacle shell, and the slot the PCB tongue passes through
    cuts.append(slot_x(X0 - 1, X0 + WALL + 0.5, YC - USB_W / 2 - 0.3, YC + USB_W / 2 + 0.3, SPLIT - 0.6, PCB_T + USB_H + 0.3, 0.5))
    usb_tongue = (X0 - 1, UT[0] - FIT, BODY_X0 + 0.2, UT[1] + FIT)
    cuts.append(box(usb_tongue[0], usb_tongue[1], -0.15, usb_tongue[2], usb_tongue[3], SPLIT))
    # FireWire: opening for the shell, and the tongue slot
    cuts.append(slot_x(X1 - WALL - 0.5, X1 + 1, YC - FW_W / 2 - FIT, YC + FW_W / 2 + FIT, SPLIT - 0.6, PCB_T + FW_H + FIT, 0.5))
    fw_tongue = (BODY_X1 - 0.2, FT[0] - FIT, X1 + 1, FT[1] + FIT)
    cuts.append(box(fw_tongue[0], fw_tongue[1], -0.15, fw_tongue[2], fw_tongue[3], SPLIT))
    # status LEDs (side-view parts).  USB-C end: the LED sits on the tongue beside the receptacle with its lens
    # at the tongue's end, so the port opening gets a low wing over it (LED 0.6 high).  FireWire end: the LED
    # sits behind the end wall north of the socket, its lens over the edge of the board, and looks out of a
    # window of its own (lens 2.0 wide, 1.0 high).
    cuts.append(box(X0 - 1, YC + USB_W / 2, SPLIT, BODY_X0 + 0.2, UT[1] + FIT, SPLIT + 1.2))
    cuts.append(box(X1 - WALL_END - 0.6, LED_FW[1] - 1.3, SPLIT, X1 + 1, LED_FW[1] + 1.3, SPLIT + 1.6))
    # locking-screw hole above the USB-C port
    if LOCK_MODE == "insert":
        cuts.append(xcyl(X0 - 0.1, X0 + 4.0, YC, lock_z, 1.6))       # 3.2 mm bore, 4 mm deep: M2 x 3 heat-set insert (OD 3.5 knurl)
        cuts.append(Part.makeCone(1.95, 1.6, 0.5, V(X0 - 0.01, YC, lock_z), V(1, 0, 0)))   # lead-in
        cuts.append(xcyl(X0 + 3.9, X0 + 5.0, YC, lock_z, 1.1))       # relief for the screw tip (3.5 mm protrusion)
    else:
        cuts.append(xcyl(X0 - 0.1, X0 + 5.0, YC, lock_z, 0.8))       # 1.6 mm pilot: cut M2x0.4 with a tap
    # case screws: clearance through the bottom posts, counterbore from below, insert bore in the top bosses
    for (x, y) in SCREWS:
        cuts.append(cyl(x, y, Z0 - 1, 0.1, 1.15))
        cuts.append(cyl(x, y, Z0 - 1, Z0 + 1.6, 2.1))
        cuts.append(cyl(x, y, SPLIT - 0.1, SPLIT + 4.2, 1.6 if LOCK_MODE == "insert" else 0.8))   # insert bore, or M2 tap pilot
    # vents over the bridge chip
    for i in range(-2, 3):
        cx = ASM[0] + i * 2.6
        v = box(cx - 0.7, ASM[1] - 5.2, Z_ROOF_IN - 1, cx + 0.7, ASM[1] + 5.2, Z1 + 1)
        cuts.append(v.makeFillet(0.65, [e for e in v.Edges if abs(e.Vertexes[0].Point.z - e.Vertexes[1].Point.z) > 1e-6]))
    # paw print on the lid (0.5 mm deboss)
    px, py, pz = PCB_L - 15.0, 15.6, Z1 - 0.5
    paw = Part.makeCylinder(1.0, 2.0, V(0, 0, 0), V(0, 0, 1))
    m = FreeCAD.Matrix(); m.scale(3.2, 2.5, 1.0)
    pad = paw.transformGeometry(m); pad.translate(V(px + 1.2, py, pz))
    cuts.append(pad)
    for dx, dy in ((-3.2, -3.4), (-4.4, -1.1), (-4.4, 1.3), (-3.2, 3.6)):
        m2 = FreeCAD.Matrix(); m2.scale(1.35, 1.1, 1.0)
        toe = paw.transformGeometry(m2); toe.translate(V(px + dx, py + dy, pz))
        cuts.append(toe)

    cutter = cuts[0]
    for cshape in cuts[1:]:
        cutter = cutter.fuse(cshape)

    half_top = box(X0 - 5, Y0 - 5, SPLIT, X1 + 5, Y1 + 5, Z1 + 5)
    half_bot = box(X0 - 5, Y0 - 5, Z0 - 5, X1 + 5, Y1 + 5, SPLIT)
    # half-lap: the bottom keeps the outer half of the wall up to SPLIT + LAP, the top keeps the inner half
    lap_zone = box(X0 - 5, Y0 - 5, SPLIT, X1 + 5, Y1 + 5, SPLIT + LAP)
    inner_keep = rbox(X0 + WALL / 2 + LAP_PLAY, Y0 + WALL / 2 + LAP_PLAY, SPLIT - 1, X1 - WALL / 2 - LAP_PLAY, Y1 - WALL / 2 - LAP_PLAY, SPLIT + LAP + 1, 2.2)
    outer_keep = outer.cut(rbox(X0 + WALL / 2, Y0 + WALL / 2, SPLIT - 1, X1 - WALL / 2, Y1 - WALL / 2, SPLIT + LAP + 1, 2.3))

    # Where a PCB tongue passes through an end wall the lap is reversed: the lid keeps the full wall
    # there and the base has no rim, so the board with both connectors drops straight in.
    drop = box(usb_tongue[0], usb_tongue[1], SPLIT, usb_tongue[2], usb_tongue[3], SPLIT + LAP).fuse(
        box(fw_tongue[0], fw_tongue[1], SPLIT, fw_tongue[2], fw_tongue[3], SPLIT + LAP))
    top = shell.common(half_top)
    top = top.cut(lap_zone.common(shell).cut(inner_keep).cut(drop))  # remove the outer half inside the lap zone
    for a in top_add:
        top = top.fuse(a.common(outer))
    top = top.cut(cutter).removeSplitter()

    bottom = shell.common(half_bot)
    bottom = bottom.fuse(lap_zone.common(shell).common(outer_keep).cut(drop))   # add the outer half rim
    for a in bot_add:
        bottom = bottom.fuse(a)
    bottom = bottom.cut(cutter).removeSplitter()
    return top, bottom


def mirror_y(s):
    return s.mirror(V(0, 0, 0), V(0, 1, 0))


def export(shape, base, deflection=0.06):
    shape = mirror_y(shape)
    shape.exportStep(base + ".step")
    MeshPart.meshFromShape(Shape=shape, LinearDeflection=deflection, AngularDeflection=0.35).write(base + ".stl")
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
    # USB-C receptacle (Molex 105450-0101 outline: 8.94 wide, 3.26 high, 8.46 deep; front at footprint y = +4.5)
    ur, uf = -3.96, 4.50
    us = slot_xy(-4.47, 4.47, ur, uf, 0.0, 3.26, 1.25)
    ucav = slot_xy(-4.17, 4.17, ur + 2.4, uf + 1, 0.3, 2.96, 1.0)
    utongue = box(-3.35, ur + 2.4, 1.28, 3.35, uf - 0.6, 1.98)
    uback = box(-4.1, ur + 0.1, 0.25, 4.1, ur + 2.5, 3.0)
    model("USBC_Receptacle", [(us.cut(ucav), metal, 0.8), (utongue, lcp, 0.1), (uback, lcp, 0.1)])
    # FW643E-2: 7x7 mm moulded BGA.  No package drawing is public: 1.2 mm is the usual height of a 0.5 mm pitch part
    body = rbox(-3.5, -3.5, 0.2, 3.5, 3.5, 1.2, 0.2)
    model("FW643E_BGA127", [(body, black, 0.3), (cyl(-2.9, -2.9, 1.2, 1.22, 0.25), (0.5, 0.5, 0.5), 0.1)])
    # 1394b 9-pin bilingual receptacle (YWF PI4FW-R22B-003): shell 11.1 x 10.4 x 8.5, opening 7.65 x 4.5
    yb, yf = -(10.42 - 0.85), 0.83               # rear / front of the shell in footprint y
    shell = box(-5.55, yb, 0.0, 5.55, yf, 8.2)
    bump = box(-3.88, yb, 8.2, 3.88, yf, 8.5)
    shell = shell.fuse(bump)
    hollow = box(-4.5, yb + 1.2, 1.0, 4.5, yf + 1, 7.3)
    window = slot_x(-3.825, 3.825, yf - 1.3, yf + 1, 1.55, 6.05, 0.01) if False else box(-3.825, yf - 1.3, 1.55, 3.825, yf + 1, 6.05)
    shell = shell.cut(hollow.common(box(-4.5, yb + 1.2, 1.0, 4.5, yf - 1.2, 7.3))).cut(window)
    face = box(-4.5, yf - 1.2, 1.0, 4.5, yf - 0.9, 7.3).cut(window)
    tongue = box(-2.9, yb + 1.2, 3.45, 2.9, yf - 0.9, 4.25)
    back = box(-4.4, yb + 1.2, 1.0, 4.4, yb + 2.4, 7.2)
    legs = [cyl(x, -10.42 + dy, -1.75, 0.0, 0.55) for x in (-5.4, 5.4) for dy in (1.89, 3.89)]
    tails = [box(-2.6 + 0.65 * i - 0.15, -10.42 - 1.2, 0.0, -2.6 + 0.65 * i + 0.15, yb + 0.2, 0.25) for i in range(9)]
    model("FW800_Receptacle", [(shell, metal, 0.8), (face, lcp, 0.1), (tongue, lcp, 0.1), (back, lcp, 0.1)] +
          [(l, metal, 0.8) for l in legs] + [(t, gold, 0.8) for t in tails])
    # Plain bodies for the packages the stock KiCad library has a footprint but no model for (gen/board.py
    # MODELS_FP), so that they show up in the renders and in the STEP export.  Sizes from the datasheets.
    model("X1SON_DPY_1.0x0.6", [(box(-0.5, -0.3, 0.02, 0.5, 0.3, 0.4), black, 0.3)])
    model("X2SON_DQL_1.4x2.0", [(box(-0.7, -1.0, 0.02, 0.7, 1.0, 0.4), black, 0.3)])
    model("VQFN_RNR_2.5x2.0", [(box(-1.25, -1.0, 0.02, 1.25, 1.0, 0.9), black, 0.3)])
    # status LEDs, side view: Kingbright APA1606 (body 1.6 x 0.6, lens 0.6 in front of it, 0.6 high) and Lite-On
    # LTST-S326 (body 3.0 x 1.0, 1.0 high, half-round lens of 1.0 radius in front of it)
    white, clear = (0.92, 0.92, 0.88), (0.72, 0.9, 0.72)
    model("LED_APA1606", [(box(-0.8, -0.3, 0.0, 0.8, 0.3, 0.6), white, 0.2), (box(-0.55, -0.9, 0.05, 0.55, -0.3, 0.55), clear, 0.9)])
    dome = cyl(0.5, 0.0, 0.0, 1.0, 1.0).common(box(0.5, -2.0, -1.0, 3.0, 2.0, 2.0))   # the half in front of the body
    model("LED_S326", [(box(-0.5, -1.5, 0.0, 0.5, 1.5, 1.0), white, 0.2), (dome, clear, 0.9)])


def props():
    def save(shape, name):
        MeshPart.meshFromShape(Shape=mirror_y(shape), LinearDeflection=0.05, AngularDeflection=0.3).write(os.path.join(PROPS, name + ".stl"))

    # stick-on heatsink on the ASM2464PD, no larger than the 10 x 10 package so it clears the parts around it
    # (chip top at PCB_T + 0.98)
    hw, hd, hh = MECH["heatsink"]
    zt = PCB_T + 0.98 + 0.1
    hs = box(ASM[0] - hw / 2, ASM[1] - hd / 2, zt, ASM[0] + hw / 2, ASM[1] + hd / 2, zt + 1.5)
    for i in range(5):
        x = ASM[0] - hw / 2 + i * (hw - 0.9) / 4
        hs = hs.fuse(box(x, ASM[1] - hd / 2, zt + 1.5, x + 0.9, ASM[1] + hd / 2, zt + hh))
    save(hs, "heatsink")
    # USB-C plug with a single locking screw (overmold 12.35 x 6.5 max per the Type-C spec, plus the screw tab)
    lock_z = USB_ZC + LOCK_OFFSET
    xf = X0 - 0.45                                   # overmold front face, 0.45 mm off the case
    metal = slot_x(xf - 0.1, USB_FACE + 6.2, YC - 4.125, YC + 4.125, USB_ZC - 1.2, USB_ZC + 1.2, 1.1)
    save(metal, "usbc_plug_metal")
    over = slot_x(xf - 24, xf, YC - 6.1, YC + 6.1, USB_ZC - 3.2, USB_ZC + 3.2, 2.0)
    tab = slot_x(xf - 9, xf, YC - 3.6, YC + 3.6, USB_ZC + 2.0, lock_z + 3.0, 1.5)
    over = over.fuse(tab)
    strain = Part.makeCone(3.6, 2.6, 9, V(xf - 24, YC, USB_ZC), V(-1, 0, 0))
    save(over.fuse(strain), "usbc_plug_overmold")
    screw = xcyl(xf - 9.0, X0 + 3.4, YC, lock_z, 1.0).fuse(xcyl(xf - 15.0, xf - 9.0, YC, lock_z, 2.6))
    save(screw, "usbc_lock_screw")
    cable = xcyl(xf - 75, xf - 32, YC, USB_ZC, 2.3)
    save(cable, "usbc_cable")
    # FireWire 800 plug
    zc = PCB_T + 3.8
    xr = X1 + 0.6
    fmet = box(FW_FACE - 7.5, YC - 3.7, zc - 2.15, xr + 0.1, YC + 3.7, zc + 2.15)
    save(fmet, "fw_plug_metal")
    fover = slot_x(xr, xr + 30, YC - 8.2, YC + 8.2, zc - 5.2, zc + 5.2, 2.5)
    fstrain = Part.makeCone(4.6, 3.4, 12, V(xr + 30, YC, zc), V(1, 0, 0))
    save(fover.fuse(fstrain), "fw_plug_overmold")
    save(xcyl(xr + 42, xr + 85, YC, zc, 3.0), "fw_cable")
    # a slab standing in for the PCB when KiCad's own export is not at hand
    save(box(BODY_X0, 0, 0, BODY_X1, PCB_W, PCB_T), "pcb_slab")


def main():
    report = os.path.join(OUT, "report.txt")
    if os.path.exists(report):
        os.remove(report)                    # never leave a stale report behind a failed run
    top, bottom = build()
    t = export(top, os.path.join(OUT, "shell_top"))
    b = export(bottom, os.path.join(OUT, "shell_bottom"))
    board_models()
    props()
    with open(os.path.join(OUT, "report.txt"), "w") as f:
        bb = t.fuse(b).BoundBox
        f.write("lock mode: %s\n" % LOCK_MODE)
        f.write("assembled outer size: %.2f x %.2f x %.2f mm\n" % (bb.XLength, bb.YLength, bb.ZLength))
        f.write("top:    volume %.0f mm3, valid %s, solids %d\n" % (t.Volume, t.isValid(), len(t.Solids)))
        f.write("bottom: volume %.0f mm3, valid %s, solids %d\n" % (b.Volume, b.isValid(), len(b.Solids)))
        f.write("locking screw axis: y = %.2f (port centre), z = %.2f above PCB bottom = %.2f above port centre\n" % (YC, USB_ZC + LOCK_OFFSET, LOCK_OFFSET))


try:
    main()
except Exception:                             # freecadcmd exits 0 on a script error: make it loud
    import traceback
    traceback.print_exc()
    os._exit(1)
