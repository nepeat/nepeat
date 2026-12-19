"""Build hw/thunderwire.kicad_pcb: placement, BGA fan-out, planes and the hand-specified
high-speed pairs.  The remaining low-speed nets are finished by the router in ../thunderwire/router (./run route).

The card's board, 0.8 mm thick, 6 layers (F.Cu signal / In1 GND / In2 signal / In3 power / In4 GND / B.Cu signal).
This is a fork of ../thunderwire, and the middle of that board is kept as it was routed there: bridge,
PCIe link, FireWire controller, 1394 pairs, socket, the four bucks and the boost.  So the coordinates are
still the parent's (mm, +x towards the FireWire end), and the card's board is a window in them, written
down in case/mech.json: x from 4.16 (the tips of the two ears beside the plug) to 53, y from 3 to 29
inside the card and from 2.4 to 29.6 in the lump.  What is new is the plug end, the 5 V input in the SW
corner, the place of the flash and of the test pads, and the outline.
The front (F.Cu: both BGAs and the socket) faces the lid; the back faces the card's outer bottom face.
"""
from __future__ import annotations
import json
import math
import os
import sys
import pcbnew
from model import NC, natural, load_balls

# KiCad orders a saved board by its item ids and fills zones in that order, so random ids give a
# slightly different board, and a different route, on every run.  Seeded, the build repeats.
pcbnew.KIID.SeedGenerator(0x7457_0001)
from board import Board, V, MM
import outline
import mkfp
from autoplace import Placer
import silk
from mksch import uid
from circuit import c

MECH = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "case", "mech.json")))
L, W = MECH["parent_board"]    # the parent's board: positions below are written against its size
YC = 16.0                      # connector centre line
ASM = (18.5, 12.78)            # U1 centre
LSI = (32.0, 14.39)            # U20 centre.  Rotated: row N (PCIe) faces the bridge, row A (1394) the socket;
                               # y puts ball N7 on the line the bridge's TX pair leaves on
LROWS = "ABCDEFGHJKLMN"
PLUG = tuple(MECH["plug_origin"])   # J1: floor of the slot in the board; the plug points to -x
BX0, BX1 = MECH["bay_x"][0], MECH["body_end"]   # ear tips / end of the body; the socket's tongue reaches x = L
BY0, BY1 = MECH["bay_y"]
HOLES = [tuple(p) for p in MECH["screws"]]   # M2 case screws; posts and bosses of the enclosure: case/mech.json
SHEET_TITLE = {"usbc": "USB-C port, ESD, AC coupling, 5 V input", "tb": "ASM2464PD USB4 / Thunderbolt to PCIe bridge",
               "fw": "FW643E-2 PCIe to 1394b OHCI + PHY", "port": "1394b port, termination, protection, cable power",
               "power": "Power tree"}

ASMB = {b["ball"]: b for b in load_balls("asm2464pd_balls.json")}


def asm(ball):
    b = ASMB[ball]
    return ASM[0] + b["x"], ASM[1] + b["y"]


def lsi(site):
    """Centre of a position of U20's 13 x 13 grid, with or without a ball on it, e.g. "M8"."""
    return LSI[0] - (LROWS.index(site[0]) - 6) * 0.5, LSI[1] + (int(site[1:]) - 7) * 0.5


def asm_slot(ball):
    """Dog-bone via position for an inner-matrix ball: one 0.65 mm grid step diagonally outward."""
    b = ASMB[ball]
    sx = 0.325 if b["x"] >= 0 else -0.325
    sy = 0.325 if b["y"] >= 0 else -0.325
    return ASM[0] + b["x"] + sx, ASM[1] + b["y"] + sy


def uuids():
    out = {}
    for ref, p in c.parts.items():
        out[ref] = (uid("sheetsym", p.sheet), uid("sym", ref, 1), SHEET_TITLE[p.sheet], f"{p.sheet}.kicad_sch")
    return out


def group(name, prefix=None):
    refs = sorted([r for r, p in c.parts.items() if p.group == name], key=natural)
    return [r for r in refs if prefix is None or (r.startswith(prefix) and r[len(prefix):].isdigit())]


def build():
    B = Board(c, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "hw"), uuids())
    P = B.place
    placed = B.fps

    def grid(refs, x, y, dx, dy, cols, rot=0, side="F"):
        if dx == 0:
            cols = 1
        elif dy == 0:
            cols = 10 ** 6
        for i, r in enumerate([r for r in refs if r not in placed]):
            P(r, x + (i % cols) * dx, y + (i // cols) * dy, rot, side)

    def byn(prefix, *nets):
        return B.part_by_nets(prefix, *nets)

    def pads_of(ref):
        return {p.GetNumber(): (pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y))
                for p in B.fps[ref].Pads() if p.GetNumber()}

    def put2(ref, net, x, y, out, side="F"):
        """Place a two-pad part so the pad on 'net' sits at (x, y) and the other pad points along 'out'."""
        part = c.parts[ref]
        pin = [n for n, v in part.pins.items() if v == net][0]
        other = [n for n in part.pins if n != pin][0]
        if ref not in placed:
            P(ref, x, y, 0, side)
        fp = B.fps[ref]
        best = None
        for rot in (0, 90, 180, 270):
            fp.SetOrientationDegrees(rot)
            pp = pads_of(ref)
            vx, vy = pp[other][0] - pp[pin][0], pp[other][1] - pp[pin][1]
            n = math.hypot(vx, vy)
            score = (vx * out[0] + vy * out[1]) / n
            if best is None or score > best[0]:
                best = (score, rot)
        fp.SetOrientationDegrees(best[1])
        pp = pads_of(ref)
        pos = fp.GetPosition()
        fp.SetPosition(V(pcbnew.ToMM(pos.x) + x - pp[pin][0], pcbnew.ToMM(pos.y) + y - pp[pin][1]))
        return pads_of(ref)[other]

    N, S, E, Wd = (0, -1), (0, 1), (1, 0), (-1, 0)
    HS, NK = 0.111, 0.09            # 85 ohm pair width (0.102 gap), BGA neck width
    HSU = 0.13                      # the same wires where they run 0.5 mm apart (uncoupled): ~42 ohm each (estimate)
    T = B.track

    def plen(pts):
        return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))

    def solve(f, lo, hi):
        """Root of an increasing function by bisection."""
        assert f(lo) < 0 < f(hi), (f(lo), f(hi))
        for _ in range(60):
            mid = (lo + hi) / 2
            lo, hi = (mid, hi) if f(mid) < 0 else (lo, mid)
        return (lo + hi) / 2

    def bumps(pts, i, extra, out, n=1, start=0.3, flat=0.15, gap=0.3):
        """Lengthen a polyline by 'extra' with n trapezoid bumps (45 degree flanks) on its straight segment i,
        towards 'out' (unit vector square to the segment).  Intra-pair length compensation."""
        (x1, y1), (x2, y2) = pts[i], pts[i + 1]
        seg = math.hypot(x2 - x1, y2 - y1)
        ux, uy = (x2 - x1) / seg, (y2 - y1) / seg
        assert abs(ux * out[0] + uy * out[1]) < 1e-6
        h = extra / (n * 2 * (math.sqrt(2) - 1))
        assert start + n * (2 * h + flat) + (n - 1) * gap < seg - 0.1, (extra, seg)
        new, s = [], start
        for _ in range(n):
            for d, off in ((s, 0), (s + h, h), (s + h + flat, h), (s + 2 * h + flat, 0)):
                new.append((x1 + ux * d + out[0] * off, y1 + uy * d + out[1] * off))
            s += 2 * h + flat + gap
        return pts[:i + 1] + new + pts[i + 1:]

    def match(pts, i, extra, out, hmax=0.5, start=0.3, flat=0.15, gap=0.3):
        """bumps() with as few bumps as segment i and the height limit allow."""
        seg = math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1])
        for n in range(1, 9):
            h = extra / (n * 2 * (math.sqrt(2) - 1))
            if h <= hmax and start + n * (2 * h + flat) + (n - 1) * gap < seg - 0.1:
                return bumps(pts, i, extra, out, n=n, start=start, flat=flat, gap=gap)
        raise AssertionError(("no room to match lengths", pts[i], pts[i + 1], extra))

    # ------------------------------------------------------------------ outline
    # (outline.py has the shape: Framework's card board with the plug's slot, and the lump's board behind it)
    for sh in outline.shapes():
        if sh[0] == "seg":
            B.seg(*sh[1:])
        else:
            B.arc(*sh[1:])
    xs, xn = PLUG[0], MECH["ear_x1"]
    (ey0, ey1), (sy0, sy1) = MECH["ear_y"], MECH["slot_y"]
    for hx, hy in HOLES:
        B.hole(hx, hy, 2.2)

    # --------------------------------------------------------------- big parts
    # The plug is mounted with row B up: then the front carries B11/B10 and B3/B2, which are the bridge's
    # UTX0 and URX1 (see circuit.py for the crossing), and the back A2/A3 and A10/A11, its URX0 and UTX1.
    # That is the parent's split of the four lanes over the two layers, wire for wire and pad for pad.
    P("J1", PLUG[0], YC, 0, "B")
    for rot in (0, 90, 180, 270):
        B.fps["J1"].SetOrientationDegrees(rot)
        if abs(B.pad("J1", "B12")[0] - (PLUG[0] + 0.04)) < 1e-6 and abs(B.pad("J1", "B12")[1] - (YC - 2.75)) < 1e-6:
            break
    else:
        raise AssertionError("J1: no rotation puts B12 at the north end of the pad row")
    j1l = {p.GetNumber(): ("F" if p.IsOnLayer(pcbnew.F_Cu) else "B") for p in B.fps["J1"].Pads() if p.GetNumber() != "SH"}
    assert all(l == ("F" if n[0] == "B" else "B") for n, l in j1l.items()), j1l
    assert abs(B.pad("J1", "A2")[1] - (YC - 2.25)) < 1e-6 and abs(B.pad("J1", "B2")[1] - (YC + 2.25)) < 1e-6
    P("U1", *ASM)
    P("U20", *LSI, 270)
    for b in ("A1", "G7", "N13"):
        assert math.hypot(B.pad("U20", b)[0] - lsi(b)[0], B.pad("U20", b)[1] - lsi(b)[1]) < 1e-6, (b, B.pad("U20", b), lsi(b))
    P("J2", L, YC, 90)
    U1N = c.parts["U1"].pins
    U20N = c.parts["U20"].pins

    # =========================================================================
    # USB4 / TB3 lanes
    # =========================================================================
    def jp(n):
        return B.pad("J1", n)

    # ---- top lanes (row B of the plug, F.Cu all the way): UTX0 (to T1/T2) and URX1 (to Y1/Y2)
    # Every wire carries in line, on the 0.5 mm connector pitch: ESD diode, bleed resistor, AC capacitor.
    # Both wires of a pair use the same stations.  In the wedge between the two lanes the four parts that
    # face each other take four separate slots and share one ground spine with a via at either end.
    # In each pair the wire to the ring-2 ball is 0.67 mm longer at the bridge; the other wire makes that
    # up in its side-step next to the connector, so the pair is matched end to end.
    XJ, XC = 8.0, 11.88             # wires leave the pad row / AC capacitor station
    XK = XC + 0.64                  # far pad of the 0201 capacitor

    def lane_parts(padn, xd, xr, xc, yrun, out, side="F"):
        conn = c.parts["J1"].pins[padn]
        put2(byn("D", conn, "GND"), conn, xd, yrun, out, side)
        put2(byn("R", conn, "GND"), conn, xr, yrun, out, side)
        put2(byn("C", conn, conn.replace("_C_", "_")), conn, xc, yrun, E, side)
        return conn, conn.replace("_C_", "_")

    # UTX0: P (north wire) -> T1 (ring 1);  N -> T2 (ring 2) through the T1/U1 gap
    t1, t2 = asm("T1"), asm("T2")
    chip_p = [(XK, 15.08), t1]
    chip_n = [(XK, 15.58), (12.6, 15.58), (12.87, 15.31), (13.5, 15.31), (t2[0] - 0.23, 15.31), t2]
    a = (plen(chip_n) - plen(chip_p)) / (2 - math.sqrt(2))
    assert 0 < a < 1.5, a
    conn, chip = lane_parts("B11", 10.13, 10.76, XC, 15.08, N)    # resistor pads are 0.46 tall: staggered within a pair
    (x0, y0), dy = jp("B11"), 15.08 - jp("B11")[1]
    # trailing wire of the side-step: runs on by a, drops square by a, then joins the 45 degree line
    T(conn, [(x0, y0), (XJ + a, y0), (XJ + a, y0 + a), (XJ + dy, 15.08), (XC, 15.08)], HSU)
    T(chip, chip_p, HS)
    conn, chip = lane_parts("B10", 10.13, 11.29, XC, 15.58, S)
    (x0, y0), dy = jp("B10"), 15.58 - jp("B10")[1]
    T(conn, [(x0, y0), (XJ, y0), (XJ + dy, 15.58), (XC, 15.58)], HSU)
    T(chip, chip_n[:4], HS)
    T(chip, chip_n[3:], NK)

    # URX1: N (north wire) -> Y1 (ring 1);  P -> Y2 (ring 2) through the Y1/AA1 gap
    y1, y2 = asm("Y1"), asm("Y2")
    chip_n = [(XK, 16.92), y1]
    chip_p = [(XK, 17.42), (12.6, 17.42), (12.87, 17.15), (13.5, 17.15), (y2[0] - 0.23, 17.15), y2]
    conn, chip = lane_parts("B3", 9.4, 10.76, XC, 16.92, N)
    (x0, y0), dy = jp("B3"), jp("B3")[1] - 16.92
    base = [(x0, y0), (XJ, y0), (XJ + dy, 16.92), (XC, 16.92)]

    def over(o):
        # leading wire of the side-step: turns square early and overshoots its row by o
        return [(x0, y0), (XJ, y0), (8.75, y0 - 0.75), (8.75, 16.92 - o), (8.85, 16.92 - o), (8.85 + o, 16.92), (XC, 16.92)]

    o = solve(lambda o: plen(over(o)) - plen(base) - (plen(chip_p) - plen(chip_n)), 0.0, 0.6)
    T(conn, over(o), HSU)
    T(chip, chip_n, HS)
    conn, chip = lane_parts("B2", 9.4, 10.1, XC, 17.42, S)
    (x0, y0), dy = jp("B2"), jp("B2")[1] - 17.42
    T(conn, [(x0, y0), (XJ, y0), (XJ + dy, 17.42), (XC, 17.42)], HSU)
    T(chip, chip_p[:4], HS)
    T(chip, chip_p[3:], NK)
    # ground spine through the four ground pads in the wedge; its two vias are also the lanes' return vias
    # (XG: far enough from SBU1's via, and that one from CC1's, for a wire through each gap on In2; its hole
    # stays off the ground pad of the diode east of it)
    XG = 9.02
    B.via("GND", XG, 16.1)
    B.via("GND", 12.6, 16.3)          # (east of the parent's: UTX1_N passes x 12.1 on the back)
    T("GND", [(XG, 16.1), (XG + 0.15, 16.25), (11.29, 16.25), (12.6, 16.3)], 0.2)

    # ---- bottom lanes (row A of the plug, on B.Cu from the pad on -> via at the BGA): URX0 (P1/P2) and UTX1 (V1/V2)
    BS = 0.6                        # the stations sit this much further east than on the parent: the 1.4 mm
                                    # right behind the pads belong to the vias of the plug's middle contacts

    def bot_wire(padn, out, inner, cx=9.8 + BS):
        conn = c.parts["J1"].pins[padn]
        chip = conn.replace("_C_", "_")
        x0, y0 = jp(padn)
        put2(byn("D", conn, "GND"), conn, 7.75 + BS, y0, out, "B")
        put2(byn("R", conn, "GND"), conn, (9.05 if inner else 8.45) + BS, y0, out, "B")
        put2(byn("C", conn, chip), conn, cx, y0, E, "B")
        T(conn, [(x0, y0), (cx, y0)], HSU, "B")
        return chip, y0

    def flare(y0, via, x0=10.44 + BS, knee=12.9):
        return [(x0, y0), (knee - abs(via[1] - y0), y0), (knee, via[1])] + ([via] if knee < via[0] else [])

    # URX0: P (north) -> P1 (ring 1), N -> P2 (ring 2).  P is the short wire: one bump away from N on B.Cu;
    # its capacitor sits 0.2 mm before N's (as far as N's resistor lets it), which is the room the bump needs.
    net_p, yp_ = bot_wire("A2", N, False, 9.6 + BS)
    net_n, yn_ = bot_wire("A3", S, True)
    vp, vn = (13.3, 13.93), (13.3, 14.63)
    p1, p2 = asm("P1"), asm("P2")
    f_p, f_n = [vp, (13.53, 14.16), p1], [vn, (13.54, 14.39), (p2[0] - 0.23, 14.39), p2]
    b_p, b_n = flare(yp_, vp, 10.24 + BS), flare(yn_, vn)
    e = plen(f_n) + plen(b_n) - plen(f_p) - (plen(b_p) - 0.2)
    assert e > 0, e
    T(net_p, bumps(b_p, 0, e, N, n=1, start=0.1, flat=0.1), HSU, "B")
    T(net_n, b_n, HSU, "B")
    for net, via, f in ((net_p, vp, f_p), (net_n, vn, f_n)):
        B.via(net, *via)
        T(net, f, NK)
    # UTX1: N (north) -> V1 (ring 1), P -> V2 (ring 2).  N leads the 2 mm side-step: it turns square first.
    net_n, yn_ = bot_wire("A10", N, True)
    net_p, yp_ = bot_wire("A11", S, False)
    vn, vp = (13.3, 15.77), (13.3, 16.47)
    v1, v2 = asm("V1"), asm("V2")
    f_n, f_p = [vn, (13.53, 16.0), v1], [vp, (13.54, 16.23), (v2[0] - 0.23, 16.23), v2]
    b_p = flare(yp_, vp, knee=vp[0])          # P runs its diagonal straight into the via, clear of N's corner

    def lead(a):
        return [(10.44 + BS, yn_), (10.8 + BS, yn_), (10.8 + BS, yn_ - a), (10.8 + BS + (yn_ - vn[1] - a), vn[1]), vn]

    a = solve(lambda a: plen(f_n) + plen(lead(a)) - plen(f_p) - plen(b_p), 0.0, 1.8)
    T(net_n, lead(a), HSU, "B")
    T(net_p, b_p, HSU, "B")
    for net, via, f in ((net_n, vn, f_n), (net_p, vp, f_p)):
        B.via(net, *via)
        T(net, f, NK)
    B.via("GND", 13.3, 13.25)       # return via north of the lane vias (the AA1 ground via does it on the south side)
    # Ground of the protection parts on the back.  The two inner diodes go to the spine via between the
    # pairs; the outer diodes and resistors hang on the ground track of the plug's outermost contacts
    # (drawn below), whose vias are half a millimetre away.  None of them gets a via of its own: the 5 V
    # input passes here on In3 (see main()).
    def gpad(pn, kind):
        ref = byn(kind, c.parts["J1"].pins[pn], "GND")
        return B.pad(ref, B.pin_on(ref, "GND"))

    for pn, sy in (("A3", 1), ("A10", -1)):
        gx, gy = gpad(pn, "D")
        T("GND", [(gx, gy), (gx + 0.4, gy + sy * 0.4), (XG, 16.1 - sy * 0.6), (XG, 16.1)], 0.2, "B")
    OUTER = {pn: [gpad(pn, "D"), gpad(pn, "R")] for pn in ("A2", "A11")}

    # ---- the middle of the plug: supply, CC, USB 2.0, sideband.  The two rows lie back to back, so all of
    # it leaves through vias in the 1.4 mm between the pads and the first lane parts: three columns 0.6 mm
    # apart and staggered, so that a wire gets through between two vias of the column before it.
    #   column 1: VBUS, D+ (A6), the sideband wire of A8, VBUS      column 2: VBUS, CC (A5), D- (A7), VBUS
    #   column 3: the sideband wire of B8, which is the only wire on the front and dodges the CC via
    X1, X2, X3 = 7.1, 7.7, 8.3
    OUTW = 1 if jp("A9")[1] > jp("A4")[1] else -1

    def lyr(pn):
        return "F" if pn[0] == "B" else "B"

    for pns in (("A4", "B9"), ("A9", "B4")):
        for pn in pns:
            x0, y0 = jp(pn)
            T("VBUS", [(x0, y0), (X2, y0)], 0.25, lyr(pn))
        # The contacts are 0.5 mm apart, two 0.45 mm vias of different nets need 0.54: each side gives 0.02.
        for xv in (X1, X2):                       # two vias per row: 2.4 A worst case over four contacts
            B.via("VBUS", xv, jp(pns[0])[1] + (0.02 if pns[0] == "A9" else -0.02) * OUTW)
    for pn, xv in (("A5", X2), ("A6", X1), ("A7", X2), ("A8", X1)):
        x0, y0 = jp(pn)
        net = c.parts["J1"].pins[pn]
        T(net, [(x0, y0), (xv, y0)], 0.15, "B")
        B.via(net, xv, y0 + {"A5": 0.02, "A8": -0.02}.get(pn, 0.0) * OUTW)
    x0, y0 = jp("B8")
    net = c.parts["J1"].pins["B8"]
    T(net, [(x0, y0), (X1 + 0.05, y0), (X2 - 0.05, y0 + 0.5), (X3 + 0.04, y0 + 0.5)], 0.1)
    B.via(net, X3 + 0.04, y0 + 0.48)
    # VCONN (B5), the other wire on the front: through the gap between the D+ and A8 vias of column 1, back
    # down between the D- and VBUS vias of column 2, and up again to a via in column 3 (straight on, the
    # ground pad of a lane diode has the back).  From there the router takes it to the marker chip.
    x0, y0 = jp("B5")
    T("VCONN", [(x0, y0), (x0 + 0.35, y0), (X1 - 0.05, y0 - 0.5), (X1 + 0.05, y0 - 0.5), (X2 - 0.05, y0), (X2 + 0.05, y0),
                (X3 - 0.05, y0 - 0.5), (X3, y0 - 0.5)], 0.1)
    B.via("VCONN", X3, y0 - 0.48)
    # ground: the outermost contacts of both rows, two vias each side, outside the lanes; on the back the
    # track goes on to the ground pads of the outer lane's diode and resistor
    for pns, lane in ((("A1", "B12"), "A2"), (("A12", "B1"), "A11")):
        for pn in pns:
            x0, y0 = jp(pn)
            T("GND", [(x0, y0), (X2, y0)], 0.25, lyr(pn))
        for xv in (X1, X2):
            B.via("GND", xv, jp(pns[0])[1])
        T("GND", [(X2, jp(pns[0])[1])] + OUTER[lane], 0.2, "B")

    # ESD array for the middle contacts: on the back, north of the lanes, beside the path these five nets
    # take from their vias (under the lanes on In2) to the west column of the bridge's balls.  The front
    # of that strip stays free: it is where those balls escape.
    P("U3", 9.6, 10.5, 0, "B")

    # =========================================================================
    # ASM2464PD fan-out: sparse vias at interstitial sites of the 0.65 mm matrix
    # =========================================================================
    RW = ["D", "E", "F", "H", "J", "L", "N", "P", "T", "U", "V"]
    CL = [4, 5, 6, 8, 9, 11, 13, 14, 16, 17, 18]
    NETSHORT = {"+1V05": "V", "+1V9": "L", "+3V3": "H", "+3V3A": "A", "GND": "g"}

    def cell(r, k):
        return f"{RW[r]}{CL[k]}"

    def site(r, k):
        return ASM[0] + (k + 0.5 - 5) * 0.65, ASM[1] + (r + 0.5 - 5) * 0.65

    sites = {}
    for net, lst in (("+1V05", [(0, 7), (2, 7), (2, 4), (3, 6), (4, 8), (4, 9), (4, 3), (5, 3), (8, 3), (7, 6), (5, 7), (4, 5), (8, 5)]),
                     ("+1V9", [(5, 1), (8, 1), (5, 8), (5, 9), (8, 8), (9, 5)]),
                     ("+3V3", [(0, 2), (2, 2), (1, 5)]),
                     ("+3V3A", [(3, 0)]),
                     ("GND", [(1, 0), (4, 0), (6, 0), (8, 0), (9, 0), (6, 4), (5, 5), (3, 5), (0, 5), (2, 3), (1, 9), (3, 9),
                              (6, 9), (8, 9), (9, 3), (9, 6), (5, 4), (5, 6), (2, 8), (0, 8), (5, 0), (6, 8), (0, 1), (2, 1)])):
        for s in lst:
            assert s not in sites, s
            corners = [cell(s[0] + a, s[1] + b) for a in (0, 1) for b in (0, 1)]
            assert any(U1N[x] == net for x in corners), (net, s, corners)
            sites[s] = net
            vx, vy = site(*s)
            if math.hypot(vx - 20.775, vy - 13.755) < 0.01:      # half a micron short of the 1.9 V wire from the next ball
                vx, vy = vx + 0.003, vy + 0.003
            B.via(net, vx, vy)
    # link every inner ball to a via (directly, or through same-net neighbours)
    anchored = {}
    for r in range(11):
        for k in range(11):
            ball = cell(r, k)
            net = U1N[ball]
            for a in (-1, 0):
                for b in (-1, 0):
                    s = (r + a, k + b)
                    if sites.get(s) == net and ball not in anchored:
                        anchored[ball] = True
                        T(net, [asm(ball), site(*s)], 0.13)
    def flank_ok(r, k, dr, dk, net):
        """A ball-to-ball link passes 0.325 mm from the two sites beside it: both must be free or same-net."""
        fl = [(r - 1, k + min(dk, 0)), (r, k + min(dk, 0))] if dk else [(r + min(dr, 0), k - 1), (r + min(dr, 0), k)]
        return all(sites.get(s) in (None, net) for s in fl)

    changed = True
    while changed:
        changed = False
        for r in range(11):
            for k in range(11):
                ball = cell(r, k)
                if ball in anchored:
                    continue
                net = U1N[ball]
                for dr, dk in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                    rr, kk = r + dr, k + dk
                    if (0 <= rr < 11 and 0 <= kk < 11 and cell(rr, kk) in anchored and U1N[cell(rr, kk)] == net
                            and flank_ok(r, k, dr, dk, net)):
                        T(net, [asm(ball), asm(cell(rr, kk))], 0.13)
                        anchored[ball] = True
                        changed = True
                        break
        if not changed:
            # give one stranded ball its own via at a free site, then keep linking
            for r in range(11):
                for k in range(11):
                    ball = cell(r, k)
                    if ball in anchored or changed:
                        continue
                    for a in (-1, 0):
                        for b in (-1, 0):
                            s = (r + a, k + b)
                            if 0 <= s[0] < 10 and 0 <= s[1] < 10 and s not in sites and not changed:
                                sites[s] = U1N[ball]
                                B.via(U1N[ball], *site(*s))
                                T(U1N[ball], [asm(ball), site(*s)], 0.13)
                                anchored[ball] = True
                                changed = True
    missing = [cell(r, k) for r in range(11) for k in range(11) if cell(r, k) not in anchored]
    assert not missing, f"unanchored ASM inner balls: {missing}"

    # 0201 decoupling across (power via, ground via) pairs on the back
    pairs = {"asm_dec_1v05": [((2, 4), (2, 3)), ((3, 6), (3, 5)), ((5, 3), (5, 4)), ((8, 3), (9, 3)), ((5, 7), (5, 6)),
                              ((2, 7), (2, 8)), ((0, 7), (0, 8)), ((4, 5), (5, 5))],
             "asm_dec_1v9": [((5, 1), (5, 0)), ((8, 1), (8, 0)), ((5, 8), (6, 8)), ((8, 8), (8, 9)), ((9, 5), (9, 6))],
             "asm_dec_3v3": [((0, 2), (0, 1)), ((2, 2), (2, 1)), ((1, 5), (0, 5))]}
    for grp, pl in pairs.items():
        caps = [r for r in group(grp, "C") if "C_0201_" in c.parts[r].footprint]
        assert len(caps) == len(pl), (grp, len(caps), len(pl))
        for r, (ps, gs) in zip(caps, pl):
            (x1, y1), (x2, y2) = site(*ps), site(*gs)
            net = [v for v in c.parts[r].pins.values() if v != "GND"][0]
            assert sites[ps] == net and sites[gs] == "GND", (r, ps, gs)
            put2(r, net, x1, y1, (round((x2 - x1) / 0.65), round((y2 - y1) / 0.65)), "B")
    a33 = byn("C", "+3V3A", "GND")
    put2(a33, "+3V3A", *site(3, 0), (0, 1), "B")
    P(byn("R", "+3V3", "+3V3A"), 11.6, 10.6, 90, "B")
    bulk = [r for g in ("asm_dec_1v05", "asm_dec_1v9", "asm_dec_3v3") for r in group(g, "C") if "C_0603_" in c.parts[r].footprint]
    for r, (x, y) in zip(bulk, ((25.0, 10.2), (25.0, 12.0), (22.6, 19.6), (16.6, 6.2))):
        P(r, x, y, 0, "B")

    # perimeter-ring supply / ground balls -> vias in the moat between ring 2 and the matrix
    MO = 3.695

    def ringvia(net, lx, ly, balls):
        x, y = ASM[0] + lx, ASM[1] + ly
        B.via(net, x, y)
        for b in balls:
            assert U1N[b] == net, (b, U1N[b], net)
            T(net, [asm(b), (x, y)], 0.13)

    def link(a, b):
        assert U1N[a] == U1N[b], (a, b)
        T(U1N[a], [asm(a), asm(b)], 0.13)

    ringvia("GND", -MO, -0.23, ["K2", "L2"]); link("L1", "L2")
    for row, y in (("N", 0.92), ("R", 1.84), ("U", 2.76), ("W", 3.68)):
        ringvia("GND", -MO, y, [f"{row}2"]); link(f"{row}1", f"{row}2")
    T("GND", [asm("Y3"), (ASM[0] - MO, ASM[1] + 3.68)], 0.13)          # Y3 shares W2's via
    for col in (5, 9, 12, 14, 16, 18):
        x = (col - 11) * 0.46
        ringvia("GND", x, MO, [f"Y{col}"])
        link(f"AA{col}", f"Y{col}")
    ringvia("GND", MO, 3.22, ["V20"]); link("V21", "V20")
    link("Y21", "Y20"); link("AA20", "Y20"); link("AA21", "AA20")
    sx, sy = asm("AA21")[0] + 0.5, asm("AA21")[1] + 0.55
    B.via("GND", sx, sy)
    T("GND", [asm("AA21"), (sx, sy)], 0.13)
    ringvia("+1V05", MO, -0.69, ["J20", "K20"]); link("J21", "J20"); link("K21", "K20")
    ringvia("+1V9", MO, 0.0, ["L20"]); link("L21", "L20")
    ringvia("GND", MO, 0.69, ["M20"]); link("M21", "M20")
    for row, y in (("P", 1.38), ("T", 2.30)):
        ringvia("GND", MO, y, [f"{row}20"]); link(f"{row}21", f"{row}20")
    # AA1/AA2 corner ground: out to a via beyond the corner
    link("AA1", "AA2")
    gx, gy = asm("AA1")[0] - 0.45, asm("AA1")[1] + 0.6
    B.via("GND", gx, gy)
    T("GND", [asm("AA1"), (gx, gy)], 0.13)

    # =========================================================================
    # PCIe lane 0 + REFCLK (top): straight across, from the bridge's east edge to row N of the FW643E
    # =========================================================================
    # The six wires arrive on the FW643E's 0.5 mm ball pitch, each a single 0.13 mm line over the plane
    # (as the USB4 lanes do next to the connector).  In each pair the wire with the ring-1 ball is
    # shorter; it gets bumps on its long straight until the pair is matched end to end.
    n21, n20, r21, r20 = asm("N21"), asm("N20"), asm("R21"), asm("R20")
    XCAP, XLC = 24.18, 28.05        # AC capacitors: bridge side (bridge pad), FW643E side (chip pad, clear of the package)
    # ASM TX -> FW643E RX:  P = R20 (ring 2, leaves through the P21/R21 gap) -> N7,  N = R21 (ring 1) -> N8
    (bx, yp), (_, yn) = lsi("N7"), lsi("N8")
    assert abs(yp - (r20[1] - 0.23)) < 1e-6, (yp, r20)
    tp = byn("C", "PCIE_TX_P", "PCIE_TX_C_P")
    tn = byn("C", "PCIE_TX_N", "PCIE_TX_C_N")
    put2(tp, "PCIE_TX_P", XCAP, yp, E)
    put2(tn, "PCIE_TX_N", XCAP, yn, E)
    txp0, txp1 = [r20, (r20[0] + 0.23, yp), (23.4, yp)], [(23.4, yp), (XCAP, yp)]
    txn = [r21, (23.45, r21[1]), (23.45 + (yn - r21[1]), yn), (XCAP, yn)]
    tcp, tcn = [(XCAP + 0.64, yp), (bx, yp)], [(XCAP + 0.64, yn), (bx, yn)]
    e = plen(txp0) + plen(txp1) + plen(tcp) - plen(txn) - plen(tcn)
    assert e > 0, e
    T("PCIE_TX_P", txp0, NK)
    T("PCIE_TX_P", txp1, HSU)
    T("PCIE_TX_N", txn, HSU)
    T("PCIE_TX_C_P", tcp, HSU)
    T("PCIE_TX_C_N", match(tcn, 0, e, S, hmax=0.25, start=0.5), HSU)
    # FW643E TX -> ASM RX:  N6 -> P = N21 (ring 1),  N5 -> N = N20 (ring 2).  N20 leaves through the M21/N21
    # gap, north of N21: the order the pair has at the FW643E, so nothing crosses and nothing is inverted.
    (_, yp), (_, yn) = lsi("N6"), lsi("N5")
    cp = byn("C", "LSI_TX_P", "PCIE_RX_P")
    cn = byn("C", "LSI_TX_N", "PCIE_RX_N")
    fpp = put2(cp, "LSI_TX_P", XLC, yp, Wd)
    fpn = put2(cn, "LSI_TX_N", XLC, yn, Wd)
    T("LSI_TX_P", [(bx, yp), (XLC, yp)], HSU)
    T("LSI_TX_N", [(bx, yn), (XLC, yn)], HSU)
    yg = n20[1] - 0.23
    rxp = [n21, (23.45, n21[1]), (23.45 + (yp - n21[1]), yp), fpp]
    rxn0 = [n20, (n20[0] + 0.23, yg), (23.45, yg)]
    rxn = [(23.45, yg), (23.45 + (yg - yn), yn), fpn]
    e = plen(rxn0) + plen(rxn) - plen(rxp)
    assert e > 0, e
    T("PCIE_RX_N", rxn0, NK)
    T("PCIE_RX_N", rxn, HSU)
    T("PCIE_RX_P", match(rxp, 2, e, S, hmax=0.25, start=1.45, flat=0.1, gap=0.2), HSU)   # starts east of the TX capacitor
    # REFCLK: P = AA8 (ring 1) -> N10,  N = Y8 (ring 2) -> N9.  N leaves through the AA8/AA9 gap, on the inside
    # of the first two turns, and so arrives north of P.
    aa8, y8 = asm("AA8"), asm("Y8")
    (_, ckp), (_, ckn) = lsi("N10"), lsi("N9")
    YE, XN, xg = 18.7, 27.3, y8[0] + 0.23
    clkn0 = [y8, (xg, y8[1] + 0.23), (xg, 17.95)]
    clkn = [(xg, 17.95), (xg, YE - 0.15), (xg + 0.15, YE), (XN - 0.15, YE), (XN, YE - 0.15), (XN, ckn + 0.15), (XN + 0.15, ckn), (bx, ckn)]
    clkp = [aa8, (aa8[0], YE + 0.08), (aa8[0] + 0.15, YE + 0.23), (XN + 0.08, YE + 0.23), (XN + 0.23, YE + 0.08),
            (XN + 0.23, ckp + 0.15), (XN + 0.38, ckp), (bx, ckp)]
    e = plen(clkn0) + plen(clkn) - plen(clkp)
    assert e > 0, e
    T("PCIE_CLK_N", clkn0, NK)
    T("PCIE_CLK_N", clkn, HS)
    T("PCIE_CLK_P", match(clkp, 2, e, S, hmax=0.3, start=1.0), HS)
    # PERST#: ball N4 is shut in between the 1.0 V via of N3 and the capacitor of the lane next to it, so its
    # way out is drawn here: west along the capacitors to the gate (U5), the pull-down on a branch.
    P("U5", 25.95, 11.915, 0)
    g4, n4, xk = B.pad("U5", "4"), lsi("N4"), 27.55
    T("LSI_PERST#", [n4, (xk + (n4[1] - g4[1]), n4[1]), (xk, g4[1]), g4], 0.1)
    put2(byn("R", "LSI_PERST#", "GND"), "LSI_PERST#", 27.97, 11.77, N)
    # the gate's bypass capacitor: on the back, under its supply pin
    u5v = [r for r in group(c.parts["U5"].group, "C") if sorted(c.parts[r].pins.values()) == ["+3V3_FW", "GND"]]
    cb5 = [r for r in u5v if c.parts[r].group == c.parts["U5"].group][0]
    p5 = B.pad("U5", "5")
    B.via("+3V3_FW", 27.32, p5[1] - 0.06)
    T("+3V3_FW", [p5, (27.32, p5[1] - 0.06)], 0.2)
    put2(cb5, "+3V3_FW", 27.32, 11.2, N, "B")
    T("+3V3_FW", [(27.32, p5[1] - 0.06), (27.32, 11.2)], 0.2, "B")
    T("LSI_PERST#", [(xk, g4[1]), (xk, 12.15), (27.93, 11.77)], 0.1)

    # =========================================================================
    # FW643E fan-out (0.5 mm pitch, through vias only)
    # =========================================================================
    # The package leaves 42 grid positions empty: a ring three rows in (row C, column 3, column 11, row M)
    # and a second ring around the centre.  A 0.45 mm via fits on an empty position with 0.16 mm to the
    # balls around it, and every supply and ground ball is either next to one or on the outer two rows.
    # Two such vias of different nets on neighbouring positions would be 0.05 mm apart.  The rings are lanes,
    # though: a via can slide along one and stay as far from the balls on both sides.  SHIFT moves the vias
    # off their positions until any two nets are 0.54 mm apart; where the lane is too short for that, every
    # other via also leans towards the ball it belongs to.
    #   front    ball to via stubs, ball to ball links, 0.09 mm necks between the outer balls
    #   In2      the 1.0 V core: a ring between the two via rings, spokes to the vias outside; VDDH
    #   In3      3.3 V: the polygon that is there anyway, every VDD33 via drops into it
    #   back     one 0201 capacitor on each supply via; VP / VP25 run west of row M to their beads
    LV = {}
    SHIFT = {"M5": (0.14, -0.056), "M6": (0, -0.034), "M7": (0.14, -0.011), "M8": (0, 0.011), "M9": (0.14, 0.034), "M10": (0, 0.056),
             "L4": (0, -0.08),
             "C4": (0, -0.12), "C5": (0, -0.08), "C6": (0, -0.08), "C7": (-0.14, -0.055), "C8": (0, -0.03),
             "C9": (-0.14, -0.005), "C10": (0, 0.02), "C11": (0, 0.06),
             "D11": (-0.04, 0), "E11": (-0.08, 0), "G11": (0.12, 0), "H11": (0.08, 0), "J11": (0.04, 0),
             "E3": (-0.04, 0), "G3": (0.02, 0), "H3": (-0.02, 0), "K3": (0.04, 0)}

    def lv(site):
        """Where the via of an empty position is."""
        return LV[site][:2]

    def lvia(key, net, x, y, balls=(), w=0.2):
        B.via(net, x, y)
        LV[key] = (x, y, net)
        for b in balls:
            assert U20N[b] == net, (b, U20N[b], net)
            T(net, [lsi(b), (x, y)], w)

    def lsite(site, net, balls, w=0.2):
        assert site not in U20N, site                       # an empty position
        lvia(site, net, *at(site, *SHIFT.get(site, (0, 0))), balls, w)

    def llink(a, b, w=0.2):
        assert U20N[a] == U20N[b], (a, b)
        T(U20N[a], [lsi(a), lsi(b)], w)

    def lneck(ball, pts):
        T(U20N[ball], [lsi(ball)] + pts, NK)

    def at(site, dx=0.0, dy=0.0):
        return lsi(site)[0] + dx, lsi(site)[1] + dy

    # ---- ground: the inner ring of empty positions, two more for the capacitors of column 3
    for site, balls in (("E6", ["E5", "F6"]), ("E7", ["D7", "F7"]), ("E8", ["E9", "F8"]), ("F5", ["F4"]), ("G5", ["G4", "G6"]),
                        ("H5", ["H4", "H6"]), ("F9", ["F10"]), ("G9", ["G8", "G10"]), ("H9", ["H8", "H10"]),
                        ("J6", ["J5", "K6"]), ("J7", ["H7", "K7"]), ("J8", ["J9", "K8"]), ("D3", ["D4"]), ("G3", ["G4"])):
        lsite(site, "GND", balls)
    # four more on the outer ring of empty positions, for the capacitors of rows C and M and column 11
    for site, balls in (("C7", ["D7"]), ("C9", ["D9"]), ("J11", ["J10"]), ("M7", ["L7"])):
        lsite(site, "GND", balls)
    for a, b in (("E4", "E5"), ("D9", "E9"), ("D10", "D9"), ("K4", "K5"), ("K5", "K6"), ("K9", "K8"), ("K10", "K9"), ("G7", "G6"),
                 ("J4", "J5"), ("J10", "J9"), ("L7", "K7")):
        llink(a, b)
    # B2 and L12 have neither: a neck out between two outer balls to a via beyond the package
    lneck("B2", [at("B2", 0.25, 0.25), at("A2", 0.45, 0.25)])
    lvia("gB2", "GND", *at("A2", 0.75, 0.25))
    T("GND", [at("A2", 0.45, 0.25), at("A2", 0.75, 0.25)], 0.15)
    lneck("L12", [at("L12", -0.25, 0.25), at("L13", -0.25, 0.45)])
    lvia("gL12", "GND", *at("L13", -0.25, 0.71))
    T("GND", [at("L13", -0.25, 0.45), at("L13", -0.25, 0.71)], 0.15)
    # ---- 1.0 V core
    for site, balls in (("E3", ["E2"]), ("H3", ["H2"]), ("K3", ["K2"]), ("E11", ["E10"]), ("H11", ["H12"])):
        lsite(site, "+1V0_FW", balls)
    lvia("vNE", "+1V0_FW", *at("A1", -0.15, -0.64), ["A1", "B1"])
    lvia("vL1", "+1V0_FW", *at("L1", -0.3, -0.64), ["L1"])
    lvia("vN3", "+1V0_FW", *at("N3", -0.9, 0.0), ["N3"])
    lvia("vN11", "+1V0_FW", *at("N11", -0.9, -0.12))
    T("+1V0_FW", [lsi("N11"), at("N11", -0.5, 0.0), at("N11", -0.9, -0.12)], 0.2)
    lvia("vM12", "+1V0_FW", *at("N13", -0.45, 0.16))
    T("+1V0_FW", [lsi("M12"), at("M12", -0.25, 0.25), at("N12", -0.3, 0.25)], NK)        # between N12 and N13
    T("+1V0_FW", [at("N12", -0.3, 0.25), at("N13", -0.45, 0.16)], 0.15)
    lvia("vSE", "+1V0_FW", *at("C13", 0.0, 0.71), ["C13"])
    llink("B12", "C13", 0.15)
    # ---- 3.3 V I/O and regulator supply: straight into the In3 polygon
    lsite("L4", "+3V3_FW", ["L3"])
    llink("M2", "L3", 0.15)
    lsite("D11", "+3V3_FW", [])
    T("+3V3_FW", [lsi("C12"), at("C12", -0.25, 0.0), at("C12", -0.25, -0.14), lv("D11")], NK)   # around the via of R0
    lsite("G11", "+3V3_FW", ["G12"])
    lsite("K11", "+3V3_FW", ["K12", "L11"])
    lvia("vC1", "+3V3_FW", *at("C1", 0.3, -0.7), ["C1"])
    lvia("vF1", "+3V3_FW", *at("F1", 0.0, -0.75), ["F1"])
    lvia("vJ1", "+3V3_FW", *at("J1", 0.0, -0.75), ["J1"])
    # ---- filtered supplies
    lsite("C5", "+3V3A_FW", ["D5"]); lsite("C6", "+3V3A_FW", ["D6"]); lsite("C8", "+3V3A_FW", ["D8"])
    lvia("vA12", "+3V3A_FW", *at("A12", 0.75, 0.0), ["A12"])
    lsite("M5", "+1V0A_FW", ["L5"]); lsite("M10", "+1V0A_FW", ["L10"])
    lsite("M6", "+3V3P_FW", ["L6"]); lsite("M9", "+3V3P_FW", ["L9"])
    # ---- signals that are not on an outer row
    lsite("C4", "TPBIAS", ["C3"], 0.15)
    lsite("C10", "LSI_CPS", ["B10"], 0.15)
    # cable-power sense: both 100k next to that via ("place close to the PHY"), so the long wire is the
    # cable-power rail and not the 200 k node
    P(byn("R", "LSI_CPS_M", "LSI_CPS"), 37.1, 16.75, 0, "B")
    P(byn("R", "FW_VP_SW", "LSI_CPS_M"), 37.1, 17.65, 0, "B")
    lsite("C11", "LSI_R0", ["B11"], 0.15)
    lsite("M8", "LSI_REXT", ["L8"], 0.15)
    lneck("F12", [lsi("E13")])                                                             # DS0 to DS2: one strap for both unused ports
    lneck("L2", [at("L2", 0.25, -0.25), at("L1", 0.25, -1.1)])                             # CLKREQN, between K1 and L1
    lneck("E12", [at("E12", 0.25, 0.25), at("E13", 0.25, 0.36), at("E13", 0.45, 0.56), at("E13", 0.45, 0.96), at("E13", 0.7, 1.21), at("E13", 1.6, 1.21)])   # DS1
    # both straps on the back, each beside a via at the end of its neck (DS1's beyond the 1.0 V spoke on In2)
    sx, sy = at("E13", 1.6, 1.21)
    B.via("LSI_DS1", sx, sy)
    put2(byn("R", "LSI_DS1", "GND"), "LSI_DS1", sx + 0.6, sy + 0.1, E, "B")
    T("LSI_DS1", [(sx, sy), (sx + 0.6, sy + 0.1)], 0.1, "B")
    sx, sy = at("E13", 0.3, 1.46)
    B.via("LSI_DS02", sx, sy)
    T("LSI_DS02", [at("E13", 0.0, 1.16), (sx, sy)], NK)
    put2(byn("R", "+3V3_FW", "LSI_DS02"), "LSI_DS02", sx - 0.62, sy, Wd, "B")
    T("LSI_DS02", [(sx, sy), (sx - 0.62, sy)], 0.1, "B")
    lneck("E13", [at("E13", 0.0, 1.1)])                                                    # DS0 and DS2
    # SDA and SCL leave westwards and turn south before the REFCLK pair
    lneck("M11", [at("M11", -0.25, 0.25), (27.8 + 0.25, at("N11", 0, 0.25)[1]), (27.8, at("N11", 0, 0.5)[1]), (27.8, 18.4)])
    lneck("N12", [(28.05 + 0.2, lsi("N12")[1]), (28.05, lsi("N12")[1] + 0.2), (28.05, 18.4)])

    # ---- In2: the 1.0 V ring with its stubs and spokes, and the VDDH links
    V10, I2 = "+1V0_FW", "In2"
    xw, xe_, yn_, ys_ = lsi("K4")[0], lsi("D4")[0] - 0.07, lsi("K4")[1], lsi("K10")[1]
    T(V10, [(xe_, yn_), (xw, yn_), (xw, ys_), (xe_, ys_)], 0.25, I2)
    T(V10, [(xe_, yn_), (xe_, ys_)], 0.23, I2)                 # between the two rings of vias, 0.09 mm to each
    for s in ("E3", "H3", "K3"):
        T(V10, [lv(s), (lv(s)[0], yn_)], 0.25, I2)
    for s in ("E11", "H11"):
        T(V10, [lv(s), (lv(s)[0], ys_)], 0.25, I2)
    T(V10, [lsi("K3"), LV["vN3"][:2]], 0.2, I2)                # (0.09 mm north of L4's via)
    T(V10, [(LV["vL1"][0], lsi("K3")[1]), LV["vL1"][:2]], 0.25, I2)
    ne = LV["vNE"][:2]
    T(V10, [lv("E3"), (lv("E3")[0], at("E3", 0.0, -0.89)[1]), (ne[0] - 0.45, at("E3", 0.0, -0.89)[1]), (ne[0], ne[1] + 0.3), ne], 0.25, I2)
    sw, sm = LV["vN11"][:2], LV["vM12"][:2]
    ysp = lsi("H11")[1] + 0.61
    T(V10, [lv("H11"), (lv("H11")[0], ysp), (sw[0] + 0.35, ysp), (sw[0], ysp - 0.35), sw], 0.25, I2)
    T(V10, [(sm[0] + (sm[1] - ysp), ysp), sm], 0.25, I2)
    se = LV["vSE"][:2]
    T(V10, [lv("E11"), (lv("E11")[0], at("E11", 0.0, 1.21)[1]), (se[0] - 0.5, se[1]), se], 0.25, I2)
    VH = "+3V3A_FW"
    xb = lsi("B6")[0]
    T(VH, [lv("C5"), lv("C6"), (xb, lv("C6")[1]), (xb, lv("C8")[1]), lv("C8")], 0.2, I2)
    T(VH, [(xb, lv("C8")[1]), (xb, LV["vA12"][1]), LV["vA12"][:2]], 0.2, I2)

    # ---- VP and VP25 (row M): each pair of vias is joined west of the row, VP on In2 and VP25 on the back
    # (one inside the other, so not on the same layer), and each gets its bead by hand: there is no room
    # for a through via between the PCIe wires just west of here.
    xv, xq = 28.75, 29.0
    T("+1V0A_FW", [lv("M5"), (xv, lv("M5")[1]), (xv, lv("M10")[1]), lv("M10")], 0.2, I2)
    T("+3V3P_FW", [lv("M6"), (xq, lv("M6")[1]), (xq, lv("M9")[1]), lv("M9")], 0.2, "B")
    fbx = 28.55
    w10 = put2(byn("FB", "+1V0_FW", "+1V0A_FW"), "+1V0A_FW", fbx, lv("M5")[1], Wd, "B")
    T("+1V0A_FW", [lv("M5"), (fbx, lv("M5")[1])], 0.2, "B")
    n3 = LV["vN3"][:2]
    T("+1V0_FW", [w10, (w10[0], n3[1] + (n3[0] - w10[0])), n3], 0.2, "B")
    put2(byn("FB", "+3V3_FW", "+3V3P_FW"), "+3V3P_FW", 29.25, 16.6, S, "B")
    T("+3V3P_FW", [(xq, lv("M9")[1]), (xq, 16.25), (29.25, 16.45), (29.25, 16.6)], 0.2, "B")
    put2(byn("FB", "+3V3_FW", "+3V3A_FW"), "+3V3A_FW", *LV["vA12"][:2], S, "B")       # VDDH: on the via that ends its In2 link

    # ---- back: decoupling.  One 0201 per supply via, the supply pad on the via (0.03 mm off centre, away
    # from its neighbours), the other pad in the ground pour; on column 3 two of them reach a ground via.
    def dcaps(net):
        return [r for r in group("lsi_dec_10", "C") + group("lsi_dec_33", "C")
                if sorted(c.parts[r].pins.values()) == sorted([net, "GND"]) and "C_0201_" in c.parts[r].footprint]

    dec = {"+1V0_FW": [("E3", E, "D3"), ("H3", E, "G3"), ("K3", N, None), ("E11", S, None), ("H11", S, None), ("vN3", N, None),
                       ("vM12", S, None)],
           "+1V0A_FW": [("M5", E, None), ("M10", E, None)],
           "+3V3_FW": [("L4", N, None), ("D11", S, None), ("G11", S, None), ("K11", S, None), ("vF1", N, None)],
           "+3V3A_FW": [("C5", E, None), ("C6", E, None), ("C8", E, None)],
           "+3V3P_FW": [("M6", E, None), ("M9", E, None)]}
    GP = {}                                          # ground pad of the capacitor on each via
    for net, lst in dec.items():
        caps = dcaps(net)
        assert len(caps) == len(lst), (net, len(caps), len(lst))
        for r, (key, out, gkey) in zip(caps, lst):
            x, y, vn = LV[key] if key in LV else (*lsi(key), U20N.get(key))
            if key not in LV:
                x, y, vn = *lsi(key), net
            # between a via pair: centred on the pair; M10 and K11 meet at a corner and give way to each other
            off = -0.05 if gkey else {"M10": -0.08, "K11": 0.09}.get(key, 0.03)
            far = put2(r, net, x + out[0] * off, y + out[1] * off, out, "B")
            GP[key] = far
            if gkey:
                gx, gy = lv(gkey)
                assert math.hypot(far[0] - gx, far[1] - gy) < 0.1, (r, far, gkey)
    # reference resistors: 0201, on their vias
    GP["M8"] = put2(byn("R", "LSI_REXT", "GND"), "LSI_REXT", lv("M8")[0] + 0.03, lv("M8")[1], E, "B")
    g0 = put2(byn("R", "LSI_R0", "GND"), "LSI_R0", lv("C11")[0] + 0.05, lv("C11")[1], E, "B")
    # ground returns on the back: the far pads of each row of capacitors on one short bus, each bus on
    # the ground via of the empty position in its row (rows C and M, column 11)
    xg = GP["C6"][0]
    T("GND", [GP["C5"], GP["C6"], GP["C8"], (xg, lv("C9")[1]), lv("C9")], 0.15, "B")
    T("GND", [lv("C7"), (xg, lv("C7")[1])], 0.15, "B")
    xg = GP["M6"][0]
    T("GND", [GP["M5"], GP["M6"], GP["M8"], GP["M9"], GP["M10"]], 0.15, "B")
    T("GND", [lv("M7"), (xg, lv("M7")[1]), lsi("J7")], 0.15, "B")
    yg = GP["K11"][1]
    T("GND", [GP["K11"], (lv("J11")[0], yg), GP["H11"], GP["G11"], GP["E11"], GP["D11"]], 0.15, "B")
    T("GND", [lv("J11"), (lv("J11")[0], yg)], 0.15, "B")
    T("GND", [GP["D11"], (g0[0], yg), g0], 0.15, "B")                # R0's resistor returns on the same bus
    # cable-power sense: from its via, south of the bulk capacitor's via and into the first 100k
    rcps = byn("R", "LSI_CPS_M", "LSI_CPS")
    rc, c10, ycp = B.pad(rcps, B.pin_on(rcps, "LSI_CPS")), lv("C10"), 16.41
    T("LSI_CPS", [c10, (35.0, c10[1]), (35.0 + (ycp - c10[1]), ycp), (rc[0] - (rc[1] - ycp), ycp), rc], 0.1, "B")

    # =========================================================================
    # 1394 port 1: out of rows A / B, straight onto the socket's pad rows
    # =========================================================================
    # The two pads of a pair are 1.3 mm apart at the socket, so every wire runs on its own (class FW110).
    # A5 leaves straight for its pad; the other three turn south-east one after the other, southernmost
    # first, and their 45 degree runs all end at x = XF.  Just west of the pads each wire has one via to
    # the back: its termination resistor lies west of the via, under the wire, and the clamp east of it,
    # under the pads.  In both pairs the wire from the row-A ball is 1 mm shorter and gets the bumps.
    tp_ball = {"TPA_P": "A5", "TPA_N": "B5", "TPB_P": "A6", "TPB_N": "B6"}
    tp_pad = {"TPA_P": "9", "TPA_N": "7", "TPB_P": "3", "TPB_N": "1"}
    FWW = 0.09
    PX = B.pad("J2", "9")[0]                      # pad centres; the pads begin 1.2 mm west of them
    XC = PX - 1.58                                # vias of the socket's other pads
    XV = XC - 0.5                                 # vias of the four wires
    XF = XV - 0.4
    tp_pts, tp_via = {}, {}
    for net, ball in tp_ball.items():
        bx_, by_ = lsi(ball)
        lead = [(bx_, by_)] if ball[0] == "A" else [(bx_, by_), (bx_ + 0.25, by_ + 0.25)]
        ye = lead[-1][1]
        px, py = B.pad("J2", tp_pad[net])
        if py - ye < 0.05:                          # A5 is on the row of its pad
            tp_via[net] = (XV, ye)
            tp_pts[net] = lead + [(XV, ye), (px, py)]
        else:
            tp_via[net] = (XV, py)
            tp_pts[net] = lead + [(XF - (py - ye), ye), (XF, py), (XV, py), (px, py)]
    D45 = math.sqrt(0.5)
    # TPA_P is matched on its straight (once clear of the package), TPB_P on its 45 degree run; both away from the partner
    for pp_, nn_, i, out, start in (("TPA_P", "TPA_N", 0, N, 1.2), ("TPB_P", "TPB_N", 1, (D45, -D45), 0.5)):
        e = plen(tp_pts[nn_]) - plen(tp_pts[pp_])
        assert e > 0.02, (pp_, e)
        tp_pts[pp_] = match(tp_pts[pp_], i, e, out, hmax=0.45, start=start, gap=0.3)
    far = {}
    for net in tp_ball:
        T(net, tp_pts[net], FWW)
        B.via(net, *tp_via[net])
        far[net] = put2(byn("R", net, "TPBIAS" if net.startswith("TPA") else "TPB_CM"), net, *tp_via[net], Wd, "B")
    # the clamp, under the pads: a stub from each via, the outer two around the inner two
    P("U23", PX + 1.35, 16.0, 0, "B")
    for net in tp_ball:
        vx, vy = tp_via[net]
        cx, cy = B.pad("U23", [n for n, v in c.parts["U23"].pins.items() if v == net][0])
        T(net, [(vx, vy), (cx - 0.3 - abs(cy - vy), vy), (cx - 0.3, cy), (cx, cy)], FWW, "B")
    # common-mode nodes: TPBIAS and its capacitor north of the TPA resistors, the TPB network south of the TPB ones
    xb, ybi = far["TPA_P"][0], far["TPA_P"][1] - 0.95
    put2(byn("C", "TPBIAS", "GND"), "TPBIAS", xb, ybi, N, "B")
    T("TPBIAS", [(xb, ybi), far["TPA_P"], far["TPA_N"]], 0.15, "B")
    cm_r = [r for r in group("fw_term", "R") if sorted(c.parts[r].pins.values()) == ["GND", "TPB_CM"]]
    ycm = far["TPB_N"][1] + 1.0
    for r, dx in zip(cm_r + [byn("C", "TPB_CM", "GND")], (-1.02, 0.0, 1.02)):
        put2(r, "TPB_CM", xb + dx, ycm, S, "B")
    T("TPB_CM", [far["TPB_P"], far["TPB_N"], (xb, ycm)], 0.15, "B")
    T("TPB_CM", [(xb - 1.02, ycm), (xb + 1.02, ycm)], 0.15, "B")
    # connector: VP, VG and the two pair-shield pads get a via just west of the pads
    for padn, net in (("8", "TPA_REF"), ("4", "FW_VP"), ("6", "GND"), ("2", "GND")):
        px, py = B.pad("J2", padn)
        B.via(net, XC, py)
        T(net, [(XC, py), (px, py)], 0.25 if net == "FW_VP" else 0.2)

    # =========================================================================
    # everything else: placement only (routed by the autorouter)
    # =========================================================================
    def orient(ref, pin, vec):
        """Rotate a placed part so that pad 'pin' points along vec, seen from the part centre."""
        fp = B.fps[ref]
        best = None
        for a in (0, 90, 180, 270):
            fp.SetOrientationDegrees(a)
            px, py = B.pad(ref, pin)
            pos = fp.GetPosition()
            s = (px - pcbnew.ToMM(pos.x)) * vec[0] + (py - pcbnew.ToMM(pos.y)) * vec[1]
            if best is None or s > best[0]:
                best = (s, a)
        fp.SetOrientationDegrees(best[1])

    # the cable marker: on the back of the north ear, west of U3 where CC surfaces; CC pin towards it
    P("U6", 6.3, 7.6, 0, "B")
    orient("U6", B.pin_on("U6", "CC1"), E)
    vcc = put2(byn("C", "VCONN", "GND"), "VCONN", 8.15, 6.3, N, "B")
    T("VCONN", [B.pad("U6", B.pin_on("U6", "VCONN")), (7.6, 6.7), (8.15, 6.3)], 0.15, "B")

    # 5 V input: in the SW corner, on the ear south of the plug.  VBUS comes down from the plug's vias on
    # its own In3 strip (see main()) and surfaces through three vias on the ear, south of the land that the
    # plug's shell is soldered to: the one stretch of this corner where the back is free (east of x 7.5 the
    # 3.3 V buck has it).  The eFuse sits on the front right below them, the TVS on the back under the
    # eFuse; +5V goes down again through two vias south of the buck's inductor, into the band on In3 that
    # feeds the four bucks.
    VBV = [(5.0, 22.95), (5.7, 22.95), (6.4, 22.95)]
    for vx, vy in VBV:
        B.via("VBUS", vx, vy, 0.5, 0.3)
    T("VBUS", [VBV[0], VBV[-1]], 0.5)
    T("VBUS", [VBV[0], VBV[-1]], 0.5, "B")
    P("U4", 5.9, 24.55, 0)
    orient("U4", B.pin_on("U4", "VBUS"), N)
    uin, uout = B.pad("U4", B.pin_on("U4", "VBUS")), B.pad("U4", B.pin_on("U4", "+5V"))
    T("VBUS", [(uin[0], VBV[0][1]), uin], 0.35)
    P("D20", 5.9, 24.9, 0, "B")
    orient("D20", "5", N)                       # its three input pins north, towards the vias
    din = B.pad("D20", "5")
    T("VBUS", [(din[0], VBV[0][1]), din], 0.35, "B")
    V5V = [(8.0, 26.6), (8.7, 26.6)]
    for vx, vy in V5V:
        B.via("+5V", vx, vy, 0.5, 0.3)
    T("+5V", [uout, (uout[0], 26.6), V5V[1]], 0.56)          # 2.4 A
    cb = [r for r in group("vbus_in", "C") if "C_0805_" in c.parts[r].footprint][0]
    P(cb, 10.6, 27.4, 0)
    orient(cb, B.pin_on(cb, "+5V"), Wd)
    T("+5V", [B.pad(cb, B.pin_on(cb, "+5V")), (V5V[1][0], B.pad(cb, B.pin_on(cb, "+5V"))[1]), V5V[1]], 0.4)
    # the flash: a 150 mil SOIC on the front, north-east of the bridge (1.75 mm high under a 2.15 mm lid)
    P("U2", 30.5, 6.15, 0)
    # Y1: XO (second ball ring) leaves west of XI, so the crystal stands with XO at its north-west and XI at
    # its south-east corner: two short wires on the front, no via, the differential load right under the balls.
    P("Y1", 13.9, 21.3, 90)
    y1i, y1o = B.pad("Y1", B.pin_on("Y1", "ASM_XI")), B.pad("Y1", B.pin_on("Y1", "ASM_XO"))
    assert y1o[0] < y1i[0] and y1o[1] < y1i[1], (y1i, y1o)
    cxi = put2(byn("C", "ASM_XI", "ASM_XO"), "ASM_XO", 14.24, 18.75, E)
    aa4 = asm("AA4")
    T("ASM_XO", [(15.05, 17.95), (14.24, 18.75), (y1o[0] + 0.55, 18.95), y1o], 0.1)
    T("ASM_XI", [aa4, (aa4[0], 18.2), (cxi[0] + 0.02, 18.45), cxi, (15.75, 19.24), (15.75, 21.8), (15.15, 22.4), y1i], 0.1)
    # crystal: XI is the amplifier input and gets the short straight wire; XO goes through its series resistor,
    # in line under the ball, and around the crystal's ground pad
    P("Y2", 31.65, 22.0, 270)
    xi, xox = B.pad("Y2", B.pin_on("Y2", "LSI_XI")), B.pad("Y2", B.pin_on("Y2", "LSI_XO_X"))
    assert xi[0] < xox[0] and xi[1] < xox[1], (xi, xox)
    g13, f13 = lsi("G13"), lsi("F13")
    rx = put2(byn("R", "LSI_XO", "LSI_XO_X"), "LSI_XO", f13[0], 18.42, S)
    T("LSI_XO", [f13, (f13[0], 18.42)], 0.1)
    T("LSI_XI", [g13, (g13[0], xi[1] - (g13[0] - xi[0])), xi], 0.1)
    put2(byn("C", "LSI_XI", "GND"), "LSI_XI", 30.52, 19.34, E)                      # its load capacitor, in the corner of the wire
    T("LSI_XI", [(30.52, 19.34), (30.36, 19.6), (30.36, 20.3), xi], 0.1)
    xe = xox[0] + 0.85
    T("LSI_XO_X", [rx, (rx[0] + 0.45, rx[1]), (xe, rx[1] + (xe - rx[0] - 0.45)), (xe, xox[1] - 0.6), (xe - 0.35, xox[1] - 0.25), xox], 0.1)
    put2(byn("C", "LSI_XO_X", "GND"), "LSI_XO_X", 33.75, xox[1] + 0.25, S)          # its load capacitor, beside the pad
    T("LSI_XO_X", [xox, (33.3, xox[1]), (33.75, xox[1] + 0.25)], 0.1)
    # cable power (top, south of the socket)
    P("U24", L - 10.8, W - 2.86, 0)
    P("D22", L - 3.7, W - 4.45, 0)
    # the clamp of the cable power: on the back under the socket, beside the bead that feeds the VP contact
    put2(byn("FB", "FW_VP_F", "FW_VP"), "FW_VP", 43.84, 18.32, S, "B")
    P("D23", 47.4, 17.75, 0, "B")
    orient("D23", B.pin_on("D23", "FW_VP"), Wd)
    dk, da = B.pad("D23", B.pin_on("D23", "FW_VP")), B.pad("D23", B.pin_on("D23", "GND"))
    T("FW_VP", [(43.84, 18.32), (44.4, 17.75), dk], 0.4, "B")
    for dy in (-0.45, 0.45):
        B.via("GND", da[0] + 1.1, da[1] + dy, 0.5, 0.3)
        T("GND", [da, (da[0] + 1.1, da[1] + dy)], 0.5, "B")
    # 100 nF at the eFuse's input pin
    vin = B.pad("U24", B.pin_on("U24", "+12V_BST"))
    cin24 = [r for r in group("fw_vp", "C") if sorted(c.parts[r].pins.values()) == ["+12V_BST", "GND"]][0]
    put2(cin24, "+12V_BST", vin[0], vin[1] + 1.2, Wd)
    T("+12V_BST", [vin, (vin[0], vin[1] + 1.2)], 0.25)

    B.hulls = []

    def padxy(ref, net):
        return B.pad(ref, B.pin_on(ref, net))

    def pcell(u, grp, x, y, rail, plane):
        """Buck cell on the back: input cap towards the 5 V band (south), inductor + output cap to the north.
        plane: where the output vias into the rail's In3 polygon go, as offsets from the output capacitor."""
        P(u, x, y, 0, "B")
        ind = group(grp, "L")[0]
        P(ind, x - 3.1, y - 0.2, 0, "B")
        cs = [[r for r in group(grp, "C") if sorted(c.parts[r].pins.values()) == sorted([n, "GND"])][0] for n in ("+5V", rail)]
        P(cs[0], x + 0.3, y + 2.3, 0, "B")          # input cap
        P(cs[1], x - 3.2, y - 2.3, 0, "B")          # output cap (feedback parts: placed automatically at FB)
        sw = f"SW_{u}"
        B.hulls.append((sw, [padxy(u, sw), padxy(ind, sw)], 0.22))
        B.hulls.append(("+5V", [B.pad(u, "7"), padxy(cs[0], "+5V")], 0.25))      # pin 7 = VIN
        ox, oy = padxy(cs[1], rail)
        vias = [(ox + dx, oy + dy) for dx, dy in plane]
        B.hulls.append((rail, [padxy(ind, rail), (ox, oy)] + vias, 0.3))
        cx, cy = padxy(cs[0], "+5V")
        B.via("+5V", cx, cy + 0.75, 0.5, 0.3)
        T("+5V", [(cx, cy), (cx, cy + 0.75)], 0.4, "B")
        # The whole rail leaves through these: three vias from the output capacitor into its polygon on
        # In3 (1 A each is a comfortable figure for a 0.25 mm hole), not whatever a router picks.
        for vx, vy in vias:
            B.via(rail, vx, vy, 0.45, 0.25)
            T(rail, [(ox, oy), (vx, vy)], 0.35, "B")

    NORTH = [(-0.9, -0.95), (0.0, -0.95), (0.9, -0.95)]
    EAST = [(0.95, -1.2), (0.95, -0.3), (0.95, 0.6)]      # (as on the parent; the 5 V input now sits west of this cell)
    pcell("U10", "pwr_3v3", 12.0, 24.0, "+3V3", EAST)
    pcell("U11", "pwr_1v9", 18.4, 24.0, "+1V9", [])       # no polygon on In3:
    # ... a wide track on In2, straight from the output capacitor to the bridge's nearest VCCL via.  (Left to the
    # router it went round the east side in 0.25 mm and lost 20 mV of the 24 mV that the rail has to spare.)
    c19 = [r for r in group("pwr_1v9", "C") if sorted(c.parts[r].pins.values()) == ["+1V9", "GND"] and "0603" in c.parts[r].footprint][0]
    x19, y19 = padxy(c19, "+1V9")
    for vx in (x19 + 0.28, x19 + 0.88):
        B.via("+1V9", vx, y19 - 1.05, 0.45, 0.25)
        T("+1V9", [(x19, y19), (vx, y19 - 1.05)], 0.4, "B")
    T("+1V9", [(x19 + 0.88, y19 - 1.05), (x19 + 0.28, y19 - 1.05), (16.42, y19 - 1.25), (16.42, 15.75), (16.23, 15.5), (16.23, 15.05)], 0.4, "In2")
    pcell("U12", "pwr_1v05", 27.4, 24.0, "+1V05", NORTH)
    pcell("U13", "pwr_1v0", 36.4, 24.0, "+1V0_FW", [(0.0, -0.95)])
    # the 1.0 V leaves through that one via (0.14 A) and runs up on In2 to the ring under the FW643E
    co = [r for r in group("pwr_1v0", "C") if sorted(c.parts[r].pins.values()) == ["+1V0_FW", "GND"]][0]
    fx, fy = padxy(co, "+1V0_FW")[0], padxy(co, "+1V0_FW")[1] - 0.95
    se = LV["vSE"][:2]
    T("+1V0_FW", [(fx, fy), (se[0], fy - abs(se[0] - fx)), se], 0.3, "In2")
    P("U15", 39.6, 22.6, 0, "B")

    # ---- boost cell (back, NE): inductor | IC | output caps in one row, SW towards the inductor,
    # VOUT / PGND pads straight into the first output capacitor (TPS61089 layout example).
    P("U16", L - 8.7, 7.8, 0, "B")
    orient("U16", "11", Wd)
    bl = group("pwr_boost", "L")[0]
    P(bl, L - 12.8, 7.8, 0, "B")
    orient(bl, B.pin_on(bl, "SW_BST"), E)
    B.hulls.append(("SW_BST", [padxy("U16", "SW_BST"), padxy(bl, "SW_BST")], 0.35))
    # the small parts at the pins they belong to: feedback divider and VCC capacitor north of the chip, boot,
    # input and current-limit parts south of it (left to the placer, the feedback wire was 12 mm long and ran
    # beside the switch node)
    def u16(net):
        return padxy("U16", net)
    fsw = byn("R", "BST_FSW", "SW_BST")
    fs = put2(fsw, "BST_FSW", 42.98, 5.68, N, "B")
    T("BST_FSW", [u16("BST_FSW"), (42.98, 6.05), (42.98, 5.68)], 0.1, "B")
    T("SW_BST", [fs, (42.4, fs[1] + 0.62), (41.9, 6.6)], 0.15, "B")
    put2(byn("C", "BST_VCC", "GND"), "BST_VCC", 44.09, 5.2, N, "B")
    T("BST_VCC", [u16("BST_VCC"), (44.05, 5.5)], 0.2, "B")
    put2(byn("R", "BST_COMP", "BST_COMP_RC"), "BST_COMP", 45.25, 5.6, E, "B")
    T("BST_COMP", [u16("BST_COMP"), (45.05, 5.8), (45.25, 5.6)], 0.1, "B")
    put2(byn("R", "BST_FB", "GND"), "BST_FB", 45.2, 4.86, E, "B")
    put2(byn("R", "+12V_BST", "BST_FB"), "BST_FB", 45.2, 4.12, E, "B")
    T("BST_FB", [u16("BST_FB"), (44.55, 6.05), (44.76, 5.84), (44.76, 5.3), (45.2, 4.86), (45.2, 4.12)], 0.1, "B")
    # (a shell leg of the socket comes through at (44.47, 10.6): only vias fit between it and the south pins)
    cbs = put2(byn("C", "BST_BOOT", "SW_BST"), "BST_BOOT", 43.15, 10.65, Wd, "B")
    T("BST_BOOT", [u16("BST_BOOT"), (43.4, 9.5), (43.15, 10.2), (43.15, 10.65)], 0.15, "B")
    T("SW_BST", [cbs, (41.8, 10.2), (41.6, 9.3)], 0.2, "B")
    cvin = [r for r in group("pwr_boost", "C") if sorted(c.parts[r].pins.values()) == ["+5V", "GND"] and "C_0402_" in c.parts[r].footprint][0]
    B.via("+5V", 43.98, 9.45)
    T("+5V", [B.pad("U16", "9"), (43.98, 9.45)], 0.2, "B")
    put2(cvin, "+5V", 42.9, 8.93, Wd)
    T("+5V", [(43.98, 9.45), (43.5, 8.97), (42.9, 8.93)], 0.2)
    for net, vx, vy in (("BST_ILIM", 44.62, 9.45), ("BST_EN", 45.3, 9.5)):
        B.via(net, vx, vy)
        T(net, [u16(net), (u16(net)[0], 9.2), (vx, vy)], 0.1, "B")
    vo, gd = padxy("U16", "+12V_BST"), B.pad("U16", "5")
    side = (0, 1) if vo[1] > gd[1] else (0, -1)
    couts = [r for r in group("pwr_boost", "C") if sorted(c.parts[r].pins.values()) == ["+12V_BST", "GND"]]
    pts12 = [vo]
    for i, r in enumerate(couts):
        P(r, L - 6.1 + i * 2.1, 7.8, 90, "B")
        orient(r, B.pin_on(r, "+12V_BST"), side)
        pts12.append(padxy(r, "+12V_BST"))
        gx, gy = padxy(r, "GND")
        gv = 1.15
        B.via("GND", gx, gy - side[1] * gv, 0.5, 0.3)
        T("GND", [(gx, gy), (gx, gy - side[1] * gv)], 0.5, "B")
    B.hulls.append(("+12V_BST", pts12, 0.42))
    T("GND", [gd, (padxy(couts[0], "GND")[0], padxy(couts[0], "GND")[1])], 0.4, "B")
    cin = [r for r in group("pwr_boost", "C") if sorted(c.parts[r].pins.values()) == ["+5V", "GND"] and "C_0805_" in c.parts[r].footprint][0]
    P(cin, L - 14.0, 4.25, 0, "B")
    lx, ly = padxy(bl, "+5V")
    orient(cin, B.pin_on(cin, "+5V"), (-1 if lx < L - 12.8 else 1, 0))
    cx, cy = padxy(cin, "+5V")
    B.hulls.append(("+5V", [(cx, cy - 0.4), (cx, cy), (lx, ly - 1.3), (lx, ly + 1.3)], 0.3))
    for vx, vy in ((cx - 0.95, cy), (lx - 0.85, ly - 1.2), (lx - 0.85, ly + 1.2)):
        B.via("+5V", vx, vy, 0.5, 0.3)
        T("+5V", [(vx, vy), (cx if vy == cy else lx, vy)], 0.5, "B")
    gx, gy = padxy(cin, "GND")
    B.via("GND", gx + (gx - cx) * 0.6, gy, 0.5, 0.3)
    T("GND", [(gx, gy), (gx + (gx - cx) * 0.6, gy)], 0.5, "B")
    # test pads: three rows of five on the back, north-east of the bridge, each with its name under it.
    # The pitch leaves room for four letters, so five names are shortened (the README has the list).
    tps = sorted([r for r in c.parts if r.startswith("TP") and c.parts[r].group != "usbc_tp"], key=natural)
    assert len(tps) == 15, tps
    TPX, TPY, TPP, TPR = 26.0, 4.0, 2.25, 2.05
    SHORT = {"UART_TX": "TX", "UART_RX": "RX", "3V3_FW": "3V3F", "1V0_FW": "1V0F", "FW_EN": "FWEN"}
    keep = []
    for i, r in enumerate(tps):
        x, y = TPX + (i % 5) * TPP, TPY + (i // 5) * TPR
        P(r, x, y, 0, "B")
        name = SHORT.get(c.parts[r].value, c.parts[r].value)
        assert len(name) <= 4, name
        hw = 0.26 * len(name) + 0.1
        B.text(name, x, y + 1.02, 0.8, pcbnew.B_SilkS, thick=0.13, mirror=True, width=0.5)
        keep.append(("B", "c", x, y, 0.8))
        keep.append(("B", "r", x - hw, y + 0.6, x + hw, y + 1.4))
    # CC and VCONN for a USB-PD analyser: on the front of the north ear (the marker is under them)
    for r, (x, y) in zip(sorted(group("usbc_tp"), key=natural), ((5.9, 5.1), (5.9, 7.4))):
        P(r, x, y, 0)
        B.text(c.parts[r].value, x, y + 1.02, 0.8, pcbnew.F_SilkS, thick=0.13, width=0.6)
        keep.append(("F", "c", x, y, 0.8))
        keep.append(("F", "r", x - 0.8, y + 0.6, x + 0.8, y + 1.4))
    # the lands on the ears that the plug's shell is soldered to, both faces
    for side in "FB":
        for sgn in (-1, 1):
            lx, ly, lh = PLUG[0] + mkfp.PLUG_LAND_Y, PLUG[1] + sgn * mkfp.PLUG_LAND_X, mkfp.PLUG_LAND / 2 + 0.6   # room for an iron
            keep.append((side, "r", lx - lh, ly - lh, lx + lh, ly + lh))
    # room for a SOIC clip on the flash: nothing within 1.1 mm of the tips of its leads (x 27.05 and 33.95)
    for x0 in (30.5 - 3.0 - 1.6, 30.5 + 3.0):
        keep.append(("F", "r", x0, 6.15 - 2.6, x0 + 1.6, 6.15 + 2.6))
    # front silkscreen texts: (text, x, y, size, stroke); no part goes on them
    SILK = [("look at my cat at emma.pet", 25.0, 27.35, 1.1, 0.17), ("FW800", L - 12.5, 3.6, 1.0, 0.15)]
    REV = ("thunderwire card rev A", 22.0, BY1 - 0.95, 1.0, 0.15)
    keep.append(("B", "r", 22.0 - 10.2, BY1 - 1.6, 22.0 + 10.2, BY1))
    for s, x, y, size, _ in SILK:
        hw = 0.42 * size * len(s) + 0.2
        keep.append(("F", "r", x - hw, y - 0.75 * size, x + hw, y + 0.75 * size))
    # the board's own shape: the slot of the plug, the corners the two ears lack, and the plug's pads with
    # the via columns behind them (the placer knows the outline only as a rectangle)
    for side in "FB":
        keep.append((side, "r", BX0 - 1, sy0 - 0.3, xs + 0.3, sy1 + 0.3))
        keep.append((side, "r", BX0 - 1, 0, xn + 0.3, ey0 + 0.3))
        keep.append((side, "r", BX0 - 1, ey1 - 0.3, xn + 0.3, W + 3))
        keep.append((side, "r", xs, YC - 4.0, X3 + 0.35, YC + 4.0))
        for vx, vy in VBV + V5V:
            keep.append((side, "c", vx, vy, 0.45))
    # ASM_XO sits on the second ball ring (Y4).  Its way out is the 0.28 mm gap between AA3 and AA4,
    # which only a 0.09 mm track on the exact centre line clears: drawn here, the router's grid cannot.
    T("ASM_XO", [(15.28, 16.92), (15.05, 17.15), (15.05, 17.95)], NK)
    # ---- everything else: next to what it connects to (autoplace.py)
    for (x, y) in MECH["screws"]:
        keep.append(("B", "c", x, y, MECH["screw_post_r_bottom"] + MECH["part_clearance"]))
        keep.append(("F", "c", x, y, MECH["screw_boss_r_top"] + MECH["part_clearance"]))
    for (x0, y0, x1, y1) in MECH["ledges"]:
        keep.append(("B", "r", x0 - MECH["part_clearance"], y0 - MECH["part_clearance"], x1 + MECH["part_clearance"], y1 + MECH["part_clearance"]))
    for (x, y) in MECH["supports"]:
        keep.append(("B", "c", x, y, MECH["support_r_bottom"] + MECH["part_clearance"]))
    for j in ("J1", "J2"):                                   # shell legs and pegs come through to the back
        for p in B.fps[j].Pads():
            if p.GetDrillSize().x > 0:
                pos, sz = p.GetPosition(), p.GetSize(pcbnew.F_Cu)
                keep.append(("B", "c", pcbnew.ToMM(pos.x), pcbnew.ToMM(pos.y), max(pcbnew.ToMM(sz.x), pcbnew.ToMM(sz.y)) / 2 + 0.25))
    for net, pts, mrg in B.hulls:                            # local supply / switch-node pours on the back
        xs_, ys_ = [p[0] for p in pts], [p[1] for p in pts]
        keep.append(("B", "r", min(xs_) - mrg - 0.15, min(ys_) - mrg - 0.15, max(xs_) + mrg + 0.15, max(ys_) + mrg + 0.15))
    for fp in B.b.GetFootprints():                           # printed outlines and pin-1 marks stay readable
        for g in fp.GraphicalItems():
            if g.GetLayer() in (pcbnew.F_SilkS, pcbnew.B_SilkS):
                bb = g.GetBoundingBox()
                keep.append(("B" if g.GetLayer() == pcbnew.B_SilkS else "F", "r",
                             pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetTop()), pcbnew.ToMM(bb.GetRight()), pcbnew.ToMM(bb.GetBottom())))
    PL = Placer(B, (BX0 + 0.3, BY0 + 0.3, BX1 - 0.3, BY1 - 0.3), 0.3, keep)
    BACK_FIRST = ("lsi_dec", "pwr_", "fw_esd", "fw_conn", "fw_term")

    def sides_of(ref):
        if c.parts[ref].group == "lsi_xtal":
            return ("F",)                                     # the load capacitors stay on the crystal's side
        return ("B", "F") if c.parts[ref].group.startswith(BACK_FIRST) else ("F", "B")

    def fallback(ref):
        """Anchor for a part that only touches plane nets: its group's IC pin on the same rail."""
        part = c.parts[ref]
        rails = [n for n in part.pins.values() if isinstance(n, str) and n != "GND"]
        ics = [r for r in group(part.group) if r in placed and r != ref and len(c.parts[r].pins) > 2]
        for ic in ics:
            for num, net in c.parts[ic].pins.items():
                if net in rails:
                    return B.pad(ic, num)
        if ics:
            pos = B.fps[ics[0]].GetPosition()
            return pcbnew.ToMM(pos.x), pcbnew.ToMM(pos.y)
        return LSI if part.group.startswith("lsi") else ASM if part.group.startswith("asm") else None

    todo = sorted([r for r in c.parts if r not in placed], key=lambda r: (-len(c.parts[r].pins), natural(r)))
    learned = None
    while todo:
        if learned is None:
            # spots where an earlier routing run found a pad boxed in (tune.py): no free-placed part there
            kp = os.path.join(os.path.dirname(os.path.abspath(__file__)), "placement_keepouts.json")
            learned = json.load(open(kp)) if os.path.exists(kp) else []
            PL.keep.extend(("*", "c", k["x"], k["y"], k["r"]) for k in learned)
        ready = [r for r in todo if PL.seed(r) is not None]
        batch = ready or todo
        for r in batch:
            seed = PL.seed(r)
            PL.place(r, anchor=None if seed else fallback(r), sides=sides_of(r),
                     back_penalty=1.5 if sides_of(r)[0] == "B" else 3.0)   # a part on the far side costs a via
            todo.remove(r)
            if not ready:
                break
    far = sorted(PL.log, key=lambda e: -e[5])[:12]
    print("autoplaced", len(PL.log), "parts; worst fits (ref, side, x, y, rot, cost):", far)

    B.rest = [r for r in c.parts if r not in placed]
    assert not B.rest, f"unplaced parts: {B.rest}"
    assert not B.unmapped, f"copper pads without a net in the model: {B.unmapped}"

    # ---------------------------------------------------------------- silkscreen
    for s, x, y, size, th in SILK:
        B.text(s, x, y, size, pcbnew.F_SilkS, thick=th)
    B.text(*REV[:4], pcbnew.B_SilkS, thick=REV[4], mirror=True)
    silk.label(B)
    tb = B.b.GetTitleBlock()
    tb.SetTitle("thunderwire card")
    tb.SetRevision("A")
    B.b.SetTitleBlock(tb)
    return B


def main(out):
    B = build()
    full = [(BX0 - 1, 1.0), (L + 1, 1.0), (L + 1, W + 3), (BX0 - 1, W + 3)]      # KiCad clips the fills to the outline
    # Six layers: F signal | In1 GND | In2 signal (autorouted, low speed) | In3 power | In4 GND | B signal.
    # In1 is the reference of everything on F.Cu, In4 of everything on B.Cu (two of the USB4 lanes).
    B.zone("GND", "In1", full, prio=0, clearance=0.15, name="GND plane (top reference)")
    B.zone("GND", "In4", full, prio=0, clearance=0.15, name="GND plane (bottom reference)")
    # ---- In3: power polygons; everything not claimed below is ground
    IN2 = dict(clearance=0.1, minw=0.1)       # 0.1 mm keeps copper webs between the vias under the two BGAs
    B.zone("GND", "In3", full, prio=0, name="GND fill (power layer)", **IN2)
    # The 1.05 V leg ends just south of the buck's three output vias (y 20.75): the 3.3 V polygon needs
    # the room below it.
    B.zone("+1V05", "In3", [(15.9, 9.0), (22.6, 9.0), (22.6, 16.5), (26.2, 16.5), (26.2, 22.0), (23.0, 22.0), (23.0, 19.6),
                            (15.9, 19.6)], prio=2, name="1V05 core", **IN2)       # leg meets core over 3 mm
    # 3.3 V under the bridge: its four vias sit among 1.05 V ones.  The slot at x 17.75-18.55 is left to the
    # core polygon: it ties the 1.05 V ball via at (18.18, 9.85), which this polygon used to swallow, to the
    # core.  The one free via site in that slot stays free, or the ball hangs on a routed track again.
    B.zone("+3V3", "In3", [(15.9, 8.6), (19.85, 8.6), (19.85, 10.83), (18.55, 10.83), (18.55, 9.45), (17.75, 9.45), (17.75, 10.83),
                           (17.3, 10.83), (17.3, 11.6), (15.9, 11.6)], prio=3, name="3V3 under the bridge (VCCH balls)", **IN2)
    B.no_vias([(17.85, 10.15), (18.5, 10.15), (18.5, 10.85), (17.85, 10.85)], name="1V05 ball link under the bridge")
    # 3.3 V: buck (SW block) -> east under the 1.05 V leg -> north column to the bridge and flash, and
    # on east along the south edge to the FireWire load switch (SE block).  Nowhere under 1.25 mm wide:
    # a 0.5 mm strip here once carried both halves, and one routed via was enough to cut it.
    B.zone("+3V3", "In3", [(12.2, 0.8), (28.3, 0.8), (28.3, 22.9), (36.6, 22.9), (36.6, 24.6), (41.9, 24.6), (41.9, 20.6),
                           (47.5, 20.6), (47.5, 25.85), (10.05, 25.85), (10.05, 19.9), (22.8, 19.9), (22.8, 22.3), (26.5, 22.3),
                           (26.5, 6.3), (22.6, 6.3), (22.6, 8.8), (12.2, 8.8)], prio=2, name="3V3", **IN2)
    B.zone("+3V3_FW", "In3", [(28.6, 0.8), (36.3, 0.8), (36.3, 9.9), (40.2, 9.9), (40.2, 20.4), (41.6, 20.4), (41.6, 24.3),
                              (36.9, 24.3), (36.9, 22.6), (28.6, 22.6)], prio=2, name="3V3_FW", **IN2)
    # +5V: eFuse output (SW corner) -> south band (buck inputs) -> east column -> boost (NE)
    B.zone("+5V", "In3", [(7.4, 26.05), (L - 4.8, 26.05), (L - 4.8, 9.6), (L - 16.4, 9.6), (L - 16.4, 0.8), (L - 1.4, 0.8),
                          (L - 1.4, W + 3), (7.4, W + 3)], prio=2, name="5V bus", **IN2)
    # VBUS: from the plug's four vias (two per row, at y 14.75 and 17.25) east past the signal vias of the
    # middle contacts into a 4 mm wide field under the lane parts, where the two rows join; south under the
    # south lanes through a 1.65 mm channel, and west along the ear to the eFuse's vias.  The field takes the
    # ground vias of the lane parts without harm; the two arms, the channel and the run along the ear are
    # too narrow for that and stay free of vias (the router keeps out of necks under 1.5 mm by itself,
    # stitch.py and the 1.65 mm channel need the rule areas).
    B.zone("VBUS", "In3", [(6.95, 13.7), (12.7, 13.7), (12.7, 19.75), (9.85, 19.75), (9.85, 22.15), (7.3, 22.15), (7.3, 23.6), (4.3, 23.6), (4.3, 20.9),
                           (8.2, 20.9), (8.2, 18.3), (6.95, 18.3), (6.95, 17.0), (8.65, 17.0), (8.65, 14.85), (6.95, 14.85)],   # (west edge: clear of the plug's contacts, which end at x 6.7)
           prio=3, name="VBUS in", **IN2)
    for nm, (x0, y0, x1, y1) in (("north arm", (6.9, 13.72, 8.6, 14.5)), ("south arm", (6.9, 17.5, 8.6, 18.3)),
                                 ("channel", (8.05, 18.3, 10.0, 20.9)), ("ear, east", (6.75, 20.9, 10.0, 22.3)),
                                 ("ear, north of the vias", (4.3, 20.75, 6.75, 22.55)), ("ear, south of the vias", (4.3, 23.35, 7.45, 23.75)),
                                 ("ear, east of the vias", (6.8, 22.3, 7.45, 23.35))):
        B.no_vias([(x0, y0), (x1, y0), (x1, y1), (x0, y1)], name="VBUS on In3: " + nm)
    # Openings in the nearest plane under the plug's lane contacts.  A 0.38 x 1.0 mm pad 0.076 mm above solid
    # ground is about 50 ohm across the pair (one review computed that, another put the whole plug end at
    # 70): with In1 open under the row on the front and In4 under the row on the back, the pads look at
    # the ground on In2 / In3, 0.24 mm away, and come out near 84 ohm by the same calculation.
    for pns, layer in ((("B11", "B10"), "In1"), (("B3", "B2"), "In1"), (("A2", "A3"), "In4"), (("A10", "A11"), "In4")):
        pts = [B.pad("J1", p) for p in pns]
        x0, ya, yb = pts[0][0], min(p[1] for p in pts), max(p[1] for p in pts)
        B.no_fill(layer, [(x0 - 1.3, ya - 0.28), (x0 + 0.62, ya - 0.28), (x0 + 0.62, yb + 0.28), (x0 - 1.3, yb + 0.28)],
                  name=f"{layer} open under plug contacts {pns[0]}/{pns[1]}")
    # ... which makes the ground fill on In2 the reference of the front row: no track may run through it
    # there.  (Left alone, the router takes exactly this channel west of the via columns to go north.)
    x0, y0 = B.pad("J1", "B12")
    x1, y1 = B.pad("J1", "B1")
    B.no_tracks("In2", [(x0 - 1.3, y0 - 0.5), (x0 + 0.66, y0 - 0.5), (x0 + 0.66, y1 + 0.5), (x0 - 1.3, y1 + 0.5)],
                name="In2 ground under the plug contacts")
    # ... and no via in the length-matching bump of URX0_P on the back
    B.no_vias([(10.8, 12.8), (13.0, 12.8), (13.0, 14.0), (10.8, 14.0)], name="URX0 lane bump")
    for net, pts, mrg in B.hulls:
        xs_ = [p[0] for p in pts]
        ys_ = [p[1] for p in pts]
        B.zone(net, "B", [(min(xs_) - mrg, min(ys_) - mrg), (max(xs_) + mrg, min(ys_) - mrg), (max(xs_) + mrg, max(ys_) + mrg),
                          (min(xs_) - mrg, max(ys_) + mrg)], prio=5, clearance=0.15, name=f"{net} local")
    B.zone("GND", "B", full, prio=0, clearance=0.15, name="GND back")
    B.zone("GND", "F", full, prio=0, clearance=0.2, name="GND front")
    B.fill()
    B.save(out)
    print("placed", len(B.fps), "of", len(c.parts), "; parked:", len(B.rest), B.rest[:40])


if __name__ == "__main__":
    main(sys.argv[1])
