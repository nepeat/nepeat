"""Build hw/thunderwire.kicad_pcb: placement, BGA fan-out, planes and the hand-specified
high-speed pairs.  The remaining low-speed nets are finished by the router in router/ (./run route).

Board: 58 x 30 mm, 6 layers (F.Cu signal / In1 GND / In2 signal / In3 power / In4 GND / B.Cu signal).
All coordinates in mm, origin = top-left board corner, +x towards the FireWire end.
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
from autoplace import Placer
from mksch import uid
from circuit import c

L, W = 58.0, 30.0
YC = 16.0                      # connector centre line
ASM = (18.5, 12.78)            # U1 centre
XIO = (34.0, 12.8)             # U20 centre
J1X = 4.33                     # Molex 105450: footprint origin sits 4.33 mm inside the edge
BX0, BX1 = 1.45, 57.15         # main body edges; the connector tongues reach x = 0 and x = L
MECH = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "case", "mech.json")))
HOLES = [tuple(p) for p in MECH["screws"]]   # M2 case screws; posts and bosses of the enclosure: case/mech.json
SHEET_TITLE = {"usbc": "USB-C port, ESD, AC coupling, 5 V input", "tb": "ASM2464PD USB4 / Thunderbolt to PCIe bridge",
               "fw": "XIO2213B PCIe to 1394b OHCI + PHY", "port": "1394b port, termination, protection, cable power",
               "power": "Power tree"}

ASMB = {b["ball"]: b for b in load_balls("asm2464pd_balls.json")}
XIOB = {b["ball"]: b for b in load_balls("xio2213_zay_balls.json")}


def asm(ball):
    b = ASMB[ball]
    return ASM[0] + b["x"], ASM[1] + b["y"]


def xio(ball):
    b = XIOB[ball]
    return XIO[0] + b["x"], XIO[1] + b["y"]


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

    # ------------------------------------------------------------------ outline
    # outline: main body plus two tongues that carry the connectors through the enclosure end walls
    r = 1.5
    pts = [(BX0 + r, 0), (BX1 - r, 0), "arc", (BX1, r), (BX1, 10.1), (L, 10.1), (L, 21.9), (BX1, 21.9), (BX1, W - r), "arc",
           (BX1 - r, W), (BX0 + r, W), "arc", (BX0, W - r), (BX0, 21.4), (0, 21.4), (0, 10.6), (BX0, 10.6), (BX0, r), "arc",
           (BX0 + r, 0)]
    centers = iter([(BX1 - r, r, r, 270, 360), (BX1 - r, W - r, r, 0, 90), (BX0 + r, W - r, r, 90, 180), (BX0 + r, r, r, 180, 270)])
    prev = pts[0]
    for p in pts[1:]:
        if p == "arc":
            B.arc(*next(centers))
            prev = None
            continue
        if prev is not None:
            B.seg(prev[0], prev[1], p[0], p[1])
        prev = p
    for hx, hy in HOLES:
        B.hole(hx, hy, 2.2)

    # --------------------------------------------------------------- big parts
    P("J1", J1X, YC, 270)
    P("U1", *ASM)
    P("U20", *XIO)
    P("J2", L, YC, 90)
    U1N = c.parts["U1"].pins
    U20N = c.parts["U20"].pins

    # =========================================================================
    # USB4 / TB3 lanes
    # =========================================================================
    def jp(n):
        return B.pad("J1", n)

    # ---- top lanes (A-row pads, F.Cu all the way): UTX0 (to T1/T2) and URX1 (to Y1/Y2)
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
    conn, chip = lane_parts("A2", 10.13, 10.76, XC, 15.08, N)     # resistor pads are 0.46 tall: staggered within a pair
    (x0, y0), dy = jp("A2"), 15.08 - jp("A2")[1]
    # trailing wire of the side-step: runs on by a, drops square by a, then joins the 45 degree line
    T(conn, [(x0, y0), (XJ + a, y0), (XJ + a, y0 + a), (XJ + dy, 15.08), (XC, 15.08)], HSU)
    T(chip, chip_p, HS)
    conn, chip = lane_parts("A3", 10.13, 11.29, XC, 15.58, S)
    (x0, y0), dy = jp("A3"), 15.58 - jp("A3")[1]
    T(conn, [(x0, y0), (XJ, y0), (XJ + dy, 15.58), (XC, 15.58)], HSU)
    T(chip, chip_n[:4], HS)
    T(chip, chip_n[3:], NK)

    # URX1: N (north wire) -> Y1 (ring 1);  P -> Y2 (ring 2) through the Y1/AA1 gap
    y1, y2 = asm("Y1"), asm("Y2")
    chip_n = [(XK, 16.92), y1]
    chip_p = [(XK, 17.42), (12.6, 17.42), (12.87, 17.15), (13.5, 17.15), (y2[0] - 0.23, 17.15), y2]
    conn, chip = lane_parts("A10", 9.4, 10.76, XC, 16.92, N)
    (x0, y0), dy = jp("A10"), jp("A10")[1] - 16.92
    base = [(x0, y0), (XJ, y0), (XJ + dy, 16.92), (XC, 16.92)]

    def over(o):
        # leading wire of the side-step: turns square early (east of the SBU1 via) and overshoots its row by o
        return [(x0, y0), (XJ, y0), (8.75, y0 - 0.75), (8.75, 16.92 - o), (8.85, 16.92 - o), (8.85 + o, 16.92), (XC, 16.92)]

    o = solve(lambda o: plen(over(o)) - plen(base) - (plen(chip_p) - plen(chip_n)), 0.0, 0.6)
    T(conn, over(o), HSU)
    T(chip, chip_n, HS)
    conn, chip = lane_parts("A11", 9.4, 10.1, XC, 17.42, S)
    (x0, y0), dy = jp("A11"), jp("A11")[1] - 17.42
    T(conn, [(x0, y0), (XJ, y0), (XJ + dy, 17.42), (XC, 17.42)], HSU)
    T(chip, chip_p[:4], HS)
    T(chip, chip_p[3:], NK)
    # ground spine through the four ground pads in the wedge; its two vias are also the lanes' return vias
    B.via("GND", 8.95, 16.1)
    B.via("GND", 12.1, 16.3)
    T("GND", [(8.95, 16.1), (9.1, 16.25), (11.29, 16.25), (12.1, 16.3)], 0.2)

    # ---- bottom lanes (B-row pads -> via -> B.Cu -> via at the BGA): URX0 (P1/P2) and UTX1 (V1/V2)
    VX = 6.895                      # via column between the connector's two pad rows

    def bot_wire(padn, out, inner):
        conn = c.parts["J1"].pins[padn]
        chip = conn.replace("_C_", "_")
        x0, y0 = jp(padn)
        T(conn, [(x0, y0), (VX, y0)], HS)
        B.via(conn, VX, y0)
        put2(byn("D", conn, "GND"), conn, 7.75, y0, out, "B")
        put2(byn("R", conn, "GND"), conn, 9.05 if inner else 8.45, y0, out, "B")
        put2(byn("C", conn, chip), conn, 9.8, y0, E, "B")
        T(conn, [(VX, y0), (9.8, y0)], HSU, "B")
        return chip, y0

    def flare(y0, via):
        return [(10.44, y0), (12.9 - abs(via[1] - y0), y0), (12.9, via[1]), via]

    # URX0: P (north) -> P1 (ring 1), N -> P2 (ring 2).  P is the short wire: one bump away from N on B.Cu.
    net_p, yp_ = bot_wire("B11", N, False)
    net_n, yn_ = bot_wire("B10", S, True)
    vp, vn = (13.3, 13.93), (13.3, 14.63)
    p1, p2 = asm("P1"), asm("P2")
    f_p, f_n = [vp, (13.53, 14.16), p1], [vn, (13.54, 14.39), (p2[0] - 0.23, 14.39), p2]
    b_p, b_n = flare(yp_, vp), flare(yn_, vn)
    e = plen(f_n) + plen(b_n) - plen(f_p) - plen(b_p)
    assert e > 0, e
    T(net_p, bumps(b_p, 0, e, N, n=1, start=0.36), HSU, "B")
    T(net_n, b_n, HSU, "B")
    for net, via, f in ((net_p, vp, f_p), (net_n, vn, f_n)):
        B.via(net, *via)
        T(net, f, NK)
    # UTX1: N (north) -> V1 (ring 1), P -> V2 (ring 2).  N leads the 2 mm side-step: it turns square first.
    net_n, yn_ = bot_wire("B3", N, True)
    net_p, yp_ = bot_wire("B2", S, False)
    vn, vp = (13.3, 15.77), (13.3, 16.47)
    v1, v2 = asm("V1"), asm("V2")
    f_n, f_p = [vn, (13.53, 16.0), v1], [vp, (13.54, 16.23), (v2[0] - 0.23, 16.23), v2]
    b_p = flare(yp_, vp)

    def lead(a):
        return [(10.44, yn_), (10.8, yn_), (10.8, yn_ - a), (10.8 + (yn_ - vn[1] - a), vn[1]), vn]

    a = solve(lambda a: plen(f_n) + plen(lead(a)) - plen(f_p) - plen(b_p), 0.0, 1.8)
    T(net_n, lead(a), HSU, "B")
    T(net_p, b_p, HSU, "B")
    for net, via, f in ((net_n, vn, f_n), (net_p, vp, f_p)):
        B.via(net, *via)
        T(net, f, NK)
    B.via("GND", 13.3, 13.25)       # return via north of the lane vias (the AA1 ground via does it on the south side)

    # ---- connector power / ground: two vias per pin pair (2.4 A worst case over four pins each way).
    # The second via sits in the B-row pad (filled + capped like the other pad vias); the connector's
    # copper keep-out starts just west of that row and the B.Cu lanes pass under the A row.
    for net, rows in (("VBUS", ((14.75, "B9", "A4"), (17.25, "B4", "A9"))), ("GND", ((12.9, "B12", "A1"), (19.1, "B1", "A12")))):
        for vy, pb, pa in rows:
            (bx, by), (ax, ay) = jp(pb), jp(pa)
            B.via(net, VX, vy)
            T(net, [(bx, by), (VX, vy)], 0.25)
            T(net, [(VX, vy), (ax - 0.3, ay), (ax, ay)], 0.2)
            B.via(net, bx, by)
    # low-speed pads: B row drops between the rows, A row drops just east of the pads (inside the lane wedge)
    for pn in ("B5", "B6", "B7", "B8"):
        x0, y0 = jp(pn)
        net = c.parts["J1"].pins[pn]
        B.via(net, VX, y0)
        T(net, [(x0, y0), (VX, y0)], 0.15)
    for pn in ("A5", "A6", "A7", "A8"):
        x0, y0 = jp(pn)
        net = c.parts["J1"].pins[pn]
        B.via(net, 8.3, y0)
        T(net, [(x0, y0), (8.3, y0)], 0.15)

    P("U3", 3.4, 16.0, 0, "B")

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
            B.via(net, *site(*s))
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
    # PCIe lane 0 + REFCLK (top)
    # =========================================================================
    n21, n20, r21, r20 = asm("N21"), asm("N20"), asm("R21"), asm("R20")
    a03, a04, a08, a09, a01, b01 = xio("A03"), xio("A04"), xio("A08"), xio("A09"), xio("A01"), xio("B01")
    # The three pairs run north side by side (x = RXX, TXX, 27.3) and turn east above the PHY.  In each
    # pair the wire on the inside of the turns (and/or with the ring-1 ball) is shorter; it gets bumps on
    # the long straight, on the side away from its partner, until the pair is matched end to end.
    RXX, TXX, YR = 25.3, 26.1, 4.2
    # PRX pair (XIO TX -> ASM RX):  P = N21 (ring 1), N = N20 (ring 2, leaves through the N21/P21 gap)
    cp = byn("C", "XIO_TX_P", "PCIE_RX_P")
    cn = byn("C", "XIO_TX_N", "PCIE_RX_N")
    fpp = put2(cp, "XIO_TX_P", a09[0], 5.95, N)      # 0402: clear of the PHY's body
    fpn = put2(cn, "XIO_TX_N", a08[0], 5.95, N)
    T("XIO_TX_P", [a09, (a09[0], 5.95)], HS)
    T("XIO_TX_N", [a08, (a08[0], 5.95)], HS)
    rxp = [n21, (RXX - 0.15, n21[1]), (RXX, n21[1] - 0.15), (RXX, YR + 0.15), (RXX + 0.15, YR), (a09[0] - 0.15, YR),
           (a09[0], YR + 0.15), fpp]
    yg = n20[1] + 0.23
    rxn0 = [n20, (n20[0] + 0.23, yg), (23.4, yg)]
    rxn = [(23.4, yg), (RXX + 0.06, yg), (RXX + 0.21, yg - 0.15), (RXX + 0.21, YR + 0.36), (RXX + 0.36, YR + 0.21),
           (a08[0] - 0.15, YR + 0.21), (a08[0], YR + 0.36), fpn]
    e = plen(rxp) - plen(rxn0) - plen(rxn)
    assert e > 0, e
    T("PCIE_RX_P", rxp, HS)
    T("PCIE_RX_N", rxn0, NK)
    T("PCIE_RX_N", bumps(rxn, 2, e, E, n=2, start=1.0), HS)
    # PTX pair (ASM TX -> XIO RX):  N = R21 (ring 1), P = R20 (ring 2, leaves through the P21/R21 gap)
    tp = byn("C", "PCIE_TX_P", "PCIE_TX_C_P")
    tn = byn("C", "PCIE_TX_N", "PCIE_TX_C_N")
    yp = r20[1] - 0.23
    yn = r21[1] + 0.37
    yq = yp + 0.21
    put2(tp, "PCIE_TX_P", 24.18, yp, E)
    put2(tn, "PCIE_TX_N", 24.18, yn, E)
    txp0, txp1 = [r20, (r20[0] + 0.23, yp), (23.4, yp)], [(23.4, yp), (24.18, yp)]
    txn = [r21, (23.45, r21[1]), (23.82, yn), (24.18, yn)]
    tcp = [(24.82, yp), (TXX - 0.15, yp), (TXX, yp - 0.15), (TXX, 6.15), (TXX + 0.15, 6.0), (a04[0] - 0.15, 6.0), (a04[0], 6.15), a04]
    tcn = [(24.82, yn), (25.0, yn), (25.0 + (yn - yq), yq), (TXX + 0.06, yq), (TXX + 0.21, yq - 0.15), (TXX + 0.21, 6.36),
           (TXX + 0.36, 6.21), (a03[0] - 0.15, 6.21), (a03[0], 6.36), a03]
    e = plen(txp0) + plen(txp1) + plen(tcp) - plen(txn) - plen(tcn)
    assert e > 0, e
    T("PCIE_TX_P", txp0, NK)
    T("PCIE_TX_P", txp1, HS)
    T("PCIE_TX_N", txn, HS)
    T("PCIE_TX_C_P", tcp, HS)
    T("PCIE_TX_C_N", bumps(tcn, 4, e, E, n=3, start=1.0), HS)
    # REFCLK: P = AA8 (ring 1), N = Y8 (ring 2, leaves through the AA7/AA8 gap)
    aa8, y8 = asm("AA8"), asm("Y8")
    clkp = [aa8, (aa8[0], 18.55), (aa8[0] + 0.15, 18.7), (27.15, 18.7), (27.3, 18.55), (27.3, a01[1] + 0.15), (27.45, a01[1]), a01]
    clkn0 = [y8, (y8[0] - 0.23, y8[1] + 0.23), (y8[0] - 0.23, 17.95)]
    clkn = [(y8[0] - 0.23, 17.95), (y8[0] - 0.23, 18.78), (y8[0] - 0.08, 18.93), (27.38, 18.93), (27.53, 18.78),
            (27.53, b01[1] + 0.15), (27.68, b01[1]), b01]
    e = plen(clkn0) + plen(clkn) - plen(clkp)
    assert e > 0, e
    T("PCIE_CLK_P", bumps(clkp, 4, e, Wd, n=2, start=0.5), HS)
    T("PCIE_CLK_N", clkn0, NK)
    T("PCIE_CLK_N", clkn, HS)

    # =========================================================================
    # XIO2213B fan-out (0.8 mm pitch): vias at interstitial sites and in the empty rows/columns
    # =========================================================================
    def xs(col, row):                 # fractional column 1..14, row 1..14 (A=1)
        return XIO[0] + (col - 7.5) * 0.8, XIO[1] + (row - 7.5) * 0.8

    XV = {}

    def xvia(key, net, col, row, balls):
        x, y = xs(col, row)
        B.via(net, x, y, 0.45, 0.2)
        XV[key] = (x, y, net)
        for b in balls:
            assert U20N[b] == net, (b, U20N[b], net)
            T(net, [xio(b), (x, y)], 0.2)

    xvia("B05", "+1V5A_FW", 4.5, 2.5, ["B05"]); xvia("B07", "+1V5A_FW", 6.5, 2.5, ["B07"])
    xvia("B08", "+1V5_FW", 7.5, 2.5, ["B08"]); xvia("B09", "+1V5A_FW", 9.5, 2.5, ["B09", "B10"])
    xvia("B11", "XIO_33COMB", 10.5, 2.5, ["B11"]); xvia("B12", "XIO_B12", 11.5, 2.5, ["B12"])
    xvia("C03", "+3V3A_FW", 3.5, 3.5, ["C03"]); xvia("C08", "+3V3_FW", 8, 4, ["C08"]); xvia("C09", "PHY_CORE", 9, 4, ["C09"])
    xvia("C11", "XIO_33COMBIO", 11, 4, ["C11"]); xvia("C12", "XIO_15COMB", 12.5, 3.5, ["C12"])
    xvia("A10", "+3V3A_FW", 10.5, 1.5, ["A10"])
    xvia("E03", "+3V3_FW", 4, 5, ["E03"]); xvia("F03", "PHY_CORE", 4, 6, ["F03"]); xvia("G03", "+1V5_FW", 4, 7, ["G03"])
    xvia("H03", "+1V5_FW", 4, 8, ["H03"]); xvia("J03", "+3V3_FW", 4, 9, ["J03"]); xvia("K03", "+3V3_FW", 4, 10, ["K03"])
    xvia("E10", "+3V3P_FW", 11, 5, ["E10"]); xvia("F10", "+3V3P_FW", 11, 6, ["F10"]); xvia("G10", "+3V3_FW", 11, 7, ["G10"])
    xvia("H10", "+3V3_FW", 11, 8, ["H10"]); xvia("J10", "+3V3_FW", 11, 9, ["J10"]); xvia("K10", "+1V5_FW", 11, 10, ["K10"])
    xvia("J09", "+3V3P_FW", 9.5, 9.5, ["J09", "K09"])
    xvia("M04", "+3V3P_FW", 4, 11, ["M04"]); xvia("M05", "+3V3_FW", 5, 11, ["M05"]); xvia("M06", "+1V5_FW", 6, 11, ["M06"])
    xvia("M07", "PHY_PLL", 7, 11, ["M07"]); xvia("M09", "PHY_CORE", 9, 11, ["M09"]); xvia("M10", "+3V3P_FW", 10, 11, ["M10"])
    xvia("N07", "+3V3P_FW", 6.5, 12.5, ["N07"]); xvia("P07", "+1V5_FW", 7.5, 13.5, ["P07"])
    gi = 0
    for (col, row, balls) in ((5.5, 6.5, ["F05", "F06", "G05", "G06"]), (7.5, 6.5, ["F07", "F08", "G07", "G08"]),
                              (5.5, 8.5, ["H05", "H06", "J05", "J06"]), (7.5, 8.5, ["H07", "H08", "J07", "J08"]),
                              (6.5, 7.5, ["G06", "G07", "H06", "H07"]), (8.5, 7.5, ["G08", "G09", "H08", "H09"]),
                              (6.5, 9.5, ["J06", "J07", "K06", "K07"]), (8.5, 6.5, ["F09", "G09"]),
                              (5.5, 9.5, ["K05", "K06", "J05"]), (7.5, 9.5, ["K08", "K07"]),
                              (6.5, 5.5, ["E06", "E07", "F06", "F07"]),
                              (5.5, 2.5, ["B06", "C05", "C06"]), (7, 4, ["C07"]), (10, 4, ["C10"]), (6.5, 1.5, ["A07"]),
                              (12.5, 4.5, ["D12", "D13"]), (12.5, 6.5, ["G12"]), (8, 11, ["M08"]), (4.5, 12.5, ["N05"]),
                              (13.5, 1.5, ["A14"]), (13.5, 13.5, ["P13", "P14"]), (2.5, 2.5, ["B03"])):
        xvia(f"g{gi}", "GND", col, row, balls); gi += 1
    xvia("gC04", "GND", 4.5, 3.5, ["C04"])
    # power-class straps, hardwired low: PC0 / PC1 (E09, E08) and PC2 (A11)
    xvia("gPC01", "GND", 8.5, 5.5, ["E08", "E09"]); xvia("gPC2", "GND", 11.5, 1.5, ["A11"])
    # decoupling: pad 1 on the supply via, pad 2 into the back-side ground pour
    dec = {"+1V5_FW": [("G03", E), ("K10", S), ("M06", N), ("B08", N), ("P07", S)],
           "+1V5A_FW": [("B05", N), ("B07", N), ("B09", N)],
           "+3V3_FW": [("E03", E), ("J03", Wd), ("G10", Wd), ("M05", S), ("C08", S)],
           "+3V3A_FW": [("C03", Wd), ("A10", N)],
           "+3V3P_FW": [("E10", E), ("J09", Wd), ("M04", S), ("M10", S)],
           "PHY_CORE": [("F03", E), ("C09", S), ("M09", S)],
           "PHY_PLL": [("M07", N)]}
    for net, lst in dec.items():
        caps = [r for r, p in c.parts.items() if r.startswith("C") and sorted(p.pins.values()) == sorted([net, "GND"])
                and "C_0402_" in p.footprint and p.group.startswith("xio_dec")]
        # which value sits on the ball's own via: TI wants 1 uF on each PHY core ball, 100 nF elsewhere
        pref = ["1u", "100n", "1n"] if net.startswith("PHY_") else ["100n", "1n", "1u"]
        caps.sort(key=lambda r: (pref.index(c.parts[r].value) if c.parts[r].value in pref else 9, natural(r)))
        assert len(caps) >= len(lst), (net, len(caps), len(lst))
        for r, (key, out) in zip(caps, lst):
            x, y, vn = XV[key]
            assert vn == net
            put2(r, net, x, y, out, "B")

    # 1394 pairs: straight out of the PHY, one via per wire for the back-side termination + clamp
    tp_b = {"TPA_P": "K14", "TPA_N": "L14", "TPB_P": "M14", "TPB_N": "N14"}
    tp_pad = {"TPA_P": "9", "TPA_N": "7", "TPB_P": "3", "TPB_N": "1"}
    tp_via = {"TPA_P": 40.75, "TPA_N": 42.6, "TPB_P": 42.6, "TPB_N": 40.75}
    tp_brk = {"TPA_P": 42.6, "TPA_N": 43.1, "TPB_P": 43.1, "TPB_N": 42.6}
    tp_stub = {"TPA_P": 15.1, "TPB_N": 16.9}          # outer wires: stub row that clears the inner legs
    FWW = 0.09
    P("U23", 44.55, 16.0, 0, "B")
    for net, ball in tp_b.items():
        bx, by = xio(ball)
        px, py = B.pad("J2", tp_pad[net])
        vx = tp_via[net]
        xk = tp_brk[net]
        T(net, [(bx, by), (vx, by), (xk, by), (xk + abs(py - by), py), (px, py)], FWW)
        B.via(net, vx, by)
        cm = "TPBIAS" if net.startswith("TPA") else "TPB_CM"
        out = N if net.startswith("TPA") else S
        r = byn("R", net, net + "_T")
        l = byn("L", net + "_T", cm)
        far = put2(r, net, vx, by, out, "B")
        far2 = put2(l, net + "_T", far[0], far[1] + out[1] * 0.95, out, "B")
        T(net + "_T", [far, (far[0], far[1] + out[1] * 0.95)], 0.2, "B")
        # stub to the clamp on the back
        pin = [n for n, v in c.parts["U23"].pins.items() if v == net][0]
        cx, cy = B.pad("U23", pin)
        if net in tp_stub:
            ys = tp_stub[net]
            T(net, [(vx, by), (vx + abs(ys - by), ys), (cx - 0.5 - abs(cy - ys), ys), (cx - 0.5, cy), (cx, cy)], FWW, "B")
        else:
            T(net, [(vx, by), (vx + abs(cy - by), cy), (cx, cy)], FWW, "B")
    P(byn("C", "TPBIAS", "GND"), 41.7, 12.0, 90, "B")
    cm_r = [r for r in group("fw_term", "R") if sorted(c.parts[r].pins.values()) == ["GND", "TPB_CM"]]
    P(cm_r[0], 41.7, 20.0, 90, "B")              # the other one of the pair is placed automatically, next to this one
    P(byn("C", "TPB_CM", "GND"), 43.9, 20.0, 90, "B")
    # connector: VP, VG and the two pair-shield pads get a via just west of the pads
    for padn, net in (("8", "TPA_REF"), ("4", "FW_VP"), ("6", "GND"), ("2", "GND")):
        px, py = B.pad("J2", padn)
        B.via(net, 46.0, py, 0.45 if net == "FW_VP" else 0.4)
        T(net, [(46.0, py), (px, py)], 0.25 if net == "FW_VP" else 0.2)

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

    # 5 V input: TVS and eFuse in the NW corner.  VBUS comes up from the connector vias on its own
    # In3 strip (see main()), surfaces through three vias right at the eFuse input.
    P("D20", 3.5, 6.6, 0)
    P("U4", 7.3, 7.0, 0)
    orient("U4", B.pin_on("U4", "VBUS"), (-1, 1))
    uin, uout = B.pad("U4", B.pin_on("U4", "VBUS")), B.pad("U4", B.pin_on("U4", "+5V"))
    for vx in (4.9, 5.6, 6.3):
        B.via("VBUS", vx, 8.85, 0.5, 0.3)
    T("VBUS", [(4.9, 8.85), (6.3, 8.85)], 0.5)
    T("VBUS", [(6.3, 8.85), (uin[0], 8.85), uin], 0.35)
    for vx in (8.9, 9.6):
        B.via("+5V", vx, 8.85, 0.5, 0.3)
    T("+5V", [uout, (uout[0], 8.85), (9.6, 8.85)], 0.35)
    cb = [r for r in group("vbus_in", "C") if "C_0805_" in c.parts[r].footprint][0]
    P(cb, 10.6, 7.0, 90)
    orient(cb, B.pin_on(cb, "+5V"), S)
    T("+5V", [B.pad(cb, B.pin_on(cb, "+5V")), (9.6, 8.85)], 0.4)
    P("U2", 18.2, 3.6, 0)
    P("Y1", 13.3, 20.7, 0)
    for i, d in enumerate(("D21", "D24", "D25")):          # status LEDs in a row, clear of the lid boss
        P(d, 46.0 + i * 2.2, 1.5, 0)
    P("X1", 31.2, 21.6, 0)
    # cable power (top, SE corner)
    P("U24", 47.0, 26.4, 0)
    P("D22", 53.4, 24.0, 0)
    P("D23", 53.4, 27.2, 0)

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
    EAST = [(0.95, -1.2), (0.95, -0.3), (0.95, 0.6)]      # north of U10's capacitor is J1's shell leg
    pcell("U10", "pwr_3v3", 10.5, 24.0, "+3V3", EAST)     # its inductor clears the screw post at (4.0, 27.2)
    pcell("U11", "pwr_1v9", 18.4, 24.0, "+1V9", [])       # no polygon: 1 A rails, routed as 0.25 mm tracks
    pcell("U12", "pwr_1v05", 27.4, 24.0, "+1V05", NORTH)
    pcell("U13", "pwr_1v5", 36.4, 24.0, "+1V5_FW", [])
    P("U15", 42.9, 22.6, 0, "B")
    P("U14", 43.2, 27.0, 0, "B")

    # ---- boost cell (back, NE): inductor | IC | output caps in one row, SW towards the inductor,
    # VOUT / PGND pads straight into the first output capacitor (TPS61089 layout example).
    P("U16", 49.3, 7.8, 0, "B")
    orient("U16", "11", Wd)
    bl = group("pwr_boost", "L")[0]
    P(bl, 45.2, 7.8, 0, "B")
    orient(bl, B.pin_on(bl, "SW_BST"), E)
    B.hulls.append(("SW_BST", [padxy("U16", "SW_BST"), padxy(bl, "SW_BST")], 0.35))
    vo, gd = padxy("U16", "+12V_BST"), B.pad("U16", "5")
    side = (0, 1) if vo[1] > gd[1] else (0, -1)
    couts = [r for r in group("pwr_boost", "C") if sorted(c.parts[r].pins.values()) == ["+12V_BST", "GND"]]
    pts12 = [vo]
    for i, r in enumerate(couts):
        P(r, 51.9 + i * 2.1, 7.8, 90, "B")
        orient(r, B.pin_on(r, "+12V_BST"), side)
        pts12.append(padxy(r, "+12V_BST"))
        gx, gy = padxy(r, "GND")
        B.via("GND", gx, gy - side[1] * 1.15, 0.5, 0.3)
        T("GND", [(gx, gy), (gx, gy - side[1] * 1.15)], 0.5, "B")
    B.hulls.append(("+12V_BST", pts12, 0.42))
    T("GND", [gd, (padxy(couts[0], "GND")[0], padxy(couts[0], "GND")[1])], 0.4, "B")
    cin = [r for r in group("pwr_boost", "C") if sorted(c.parts[r].pins.values()) == ["+5V", "GND"] and "C_0805_" in c.parts[r].footprint][0]
    P(cin, 44.0, 4.25, 0, "B")
    lx, ly = padxy(bl, "+5V")
    orient(cin, B.pin_on(cin, "+5V"), (-1 if lx < 45.2 else 1, 0))
    cx, cy = padxy(cin, "+5V")
    B.hulls.append(("+5V", [(cx, cy - 0.4), (cx, cy), (lx, ly - 1.3), (lx, ly + 1.3)], 0.3))
    for vx, vy in ((cx - 0.95, cy), (lx - 0.85, ly - 1.2), (lx - 0.85, ly + 1.2)):
        B.via("+5V", vx, vy, 0.5, 0.3)
        T("+5V", [(vx, vy), (cx if vy == cy else lx, vy)], 0.5, "B")
    gx, gy = padxy(cin, "GND")
    B.via("GND", gx + (gx - cx) * 0.6, gy, 0.5, 0.3)
    T("GND", [(gx, gy), (gx + (gx - cx) * 0.6, gy)], 0.5, "B")
    tps = sorted([r for r in c.parts if r.startswith("TP")], key=natural)
    grid(tps, 6.7, 1.7, 2.25, 2.2, 13, 0, "B")
    # ASM_XO sits on the second ball ring (Y4).  Its way out is the 0.28 mm gap between AA3 and AA4,
    # which only a 0.09 mm track on the exact centre line clears: drawn here, the router's grid cannot.
    T("ASM_XO", [(15.28, 16.92), (15.05, 17.15), (15.05, 17.95)], NK)
    # ---- everything else: next to what it connects to (autoplace.py)
    keep = []
    for (x, y) in MECH["screws"]:
        keep.append(("B", "c", x, y, MECH["screw_post_r_bottom"] + MECH["part_clearance"]))
        keep.append(("F", "c", x, y, MECH["screw_boss_r_top"] + MECH["part_clearance"]))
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
    PL = Placer(B, (BX0 + 0.3, 0.3, BX1 - 0.3, W - 0.3), 1.5, keep)
    BACK_FIRST = ("xio_dec", "pwr_", "fw_esd", "fw_conn", "fw_term")

    def sides_of(ref):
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
        return XIO if part.group.startswith("xio") else ASM if part.group.startswith("asm") else None

    # COMB bypass stacks sit on their balls' vias, smallest value first (SCPA048 2.4)
    for net, key in (("XIO_33COMB", "B11"), ("XIO_33COMBIO", "C11"), ("XIO_15COMB", "C12")):
        vx, vy, _ = XV[key]
        for val in ("1n", "10n", "1u"):
            r = [r for r in group("xio_dec_core", "C") if net in c.parts[r].pins.values() and c.parts[r].value == val][0]
            PL.place(r, anchor=(vx, vy), sides=("B",), back_penalty=0.0)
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
    B.text("look at my cat at emma.pet", 23.0, 28.3, 1.2, pcbnew.F_SilkS, thick=0.18)
    B.text("thunderwire rev A", 12.0, 29.0, 0.8, pcbnew.B_SilkS, mirror=True)
    B.text("TB3/4", 5.0, 22.8, 0.9, pcbnew.F_SilkS)
    B.text("FW800", 51.5, 8.4, 0.9, pcbnew.F_SilkS)
    return B


def main(out):
    B = build()
    full = [(0.3, 0.3), (L - 0.3, 0.3), (L - 0.3, W - 0.3), (0.3, W - 0.3)]
    # Six layers: F signal | In1 GND | In2 signal (autorouted, low speed) | In3 power | In4 GND | B signal.
    # In1 is the reference of everything on F.Cu, In4 of everything on B.Cu (two of the USB4 lanes).
    B.zone("GND", "In1", full, prio=0, clearance=0.15, name="GND plane (top reference)")
    B.zone("GND", "In4", full, prio=0, clearance=0.15, name="GND plane (bottom reference)")
    # ---- In3: power polygons; everything not claimed below is ground
    IN2 = dict(clearance=0.1, minw=0.1)       # 0.1 mm keeps copper webs between the 0.65 / 0.8 mm via fields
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
    B.zone("+3V3", "In3", [(12.2, 0.8), (28.3, 0.8), (28.3, 22.9), (39.9, 22.9), (39.9, 24.6), (45.2, 24.6), (45.2, 20.6),
                           (52.5, 20.6), (52.5, 25.85), (5.8, 25.85), (5.8, 19.9), (22.8, 19.9), (22.8, 22.3), (26.5, 22.3),
                           (26.5, 6.3), (22.6, 6.3), (22.6, 8.8), (12.2, 8.8)], prio=2, name="3V3", **IN2)
    B.zone("+3V3_FW", "In3", [(28.6, 0.8), (41.3, 0.8), (41.3, 9.3), (40.2, 9.3), (40.2, 20.4), (44.9, 20.4), (44.9, 24.3),
                              (40.2, 24.3), (40.2, 22.6), (28.6, 22.6)], prio=2, name="3V3_FW", **IN2)
    # +5V: eFuse output (NW) -> west column -> south band (buck inputs) -> east column -> boost (NE)
    B.zone("+5V", "In3", [(1.9, 0.8), (12.0, 0.8), (12.0, 9.6), (6.9, 9.6), (6.9, 8.0), (4.0, 8.0), (4.0, 26.05), (53.2, 26.05),
                          (53.2, 9.6), (41.6, 9.6), (41.6, 0.8), (56.6, 0.8), (56.6, 29.5), (1.9, 29.5)],
           prio=2, name="5V bus", **IN2)
    # VBUS: its own 2.2 mm strip from the two connector vias (tabs at x 6.55-7.35) up to the eFuse,
    # west of the B.Cu lane vias so the lanes keep ground under them
    B.zone("VBUS", "In3", [(4.3, 8.3), (6.6, 8.3), (6.6, 14.3), (7.35, 14.3), (7.35, 15.2), (6.6, 15.2), (6.6, 16.8), (7.35, 16.8),
                           (7.35, 17.7), (4.3, 17.7)], prio=3, name="VBUS in", **IN2)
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
