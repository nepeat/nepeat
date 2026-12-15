"""Collision-free placement of the non-critical parts, each next to what it connects to.

Hand placement in mkpcb.py covers the connectors, the BGAs, everything on a controlled-impedance
pair and the switching cells.  Everything else goes through Placer.place(): the part is tried at
growing distance from its anchor (the pads it shares a signal net with), on both sides and in four
rotations, and the cheapest spot is kept that

  * keeps its courtyard off every other courtyard, off the enclosure posts and inside the outline,
  * keeps its pads clear of all copper already on the board (other nets: clearance; any via: no
    via-in-pad).
"""
from __future__ import annotations
import fnmatch
import math
import pcbnew

TOMM = pcbnew.ToMM
PLANES = {"GND", "+5V", "+3V3", "+3V3_FW", "+1V05", "+1V9", "+1V0_FW", "VBUS"}
CLR = 0.13                      # pad to foreign copper
HS_KEEP = 0.45                  # pad to a hand-routed high-speed pair: no parts in the pockets between pairs
HS_NETS = ("UTX?_*", "URX?_*", "PCIE_*", "LSI_TX_*", "TPA_?", "TPB_?")     # the HS85 / FW110 classes of mkproj.py
CELL = 1.0


def _bb(box):
    return (TOMM(box.GetLeft()), TOMM(box.GetTop()), TOMM(box.GetRight()), TOMM(box.GetBottom()))


def courtyard(fp):
    fp.BuildCourtyardCaches()
    poly = fp.GetCourtyard(pcbnew.B_CrtYd if fp.IsFlipped() else pcbnew.F_CrtYd)
    if poly.OutlineCount():
        return _bb(poly.BBox())
    return _bb(fp.GetBoundingBox(False))


def pt_rect(px, py, r):
    return math.hypot(max(r[0] - px, 0.0, px - r[2]), max(r[1] - py, 0.0, py - r[3]))


VIA_COST = 1.2            # mm of detour that a layer change is worth


class Placer:
    def __init__(self, B, bounds, corner_r, keepouts):
        """keepouts: (side, 'c', x, y, r) or (side, 'r', x0, y0, x1, y1); side is 'F', 'B' or '*'."""
        self.B = B
        self.bounds = bounds
        self.corner_r = corner_r
        self.keep = list(keepouts)
        self.rects = {"F": {}, "B": {}}          # cell -> [rect]
        self.copper = {}                          # cell -> [(x, y, r, net, side)]
        self.netpads = {}
        self.hs = {}
        self.log = []
        for fp in B.b.GetFootprints():
            self.index_fp(fp)
        for t in B.b.GetTracks():
            net = t.GetNetname()
            if t.Type() == pcbnew.PCB_VIA_T:
                p = t.GetPosition()
                self._pt(TOMM(p.x), TOMM(p.y), TOMM(t.GetWidth(pcbnew.F_Cu)) / 2, net, "*")
            else:
                side = "F" if t.GetLayer() == pcbnew.F_Cu else "B" if t.GetLayer() == pcbnew.B_Cu else None
                if side is None:
                    continue
                s, e = t.GetStart(), t.GetEnd()
                x1, y1, x2, y2 = TOMM(s.x), TOMM(s.y), TOMM(e.x), TOMM(e.y)
                n = max(1, int(math.hypot(x2 - x1, y2 - y1) / 0.12))
                for i in range(n + 1):
                    self._pt(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n, TOMM(t.GetWidth()) / 2, net, side)

    # -- index ----------------------------------------------------------------
    def _pt(self, x, y, r, net, side):
        self.copper.setdefault((int(x // CELL), int(y // CELL)), []).append((x, y, r, net, side))

    def _add_rect(self, side, rect):
        for ix in range(int(rect[0] // 2), int(rect[2] // 2) + 1):
            for iy in range(int(rect[1] // 2), int(rect[3] // 2) + 1):
                self.rects[side].setdefault((ix, iy), []).append(rect)

    def index_fp(self, fp):
        side = "B" if fp.IsFlipped() else "F"
        npth_only = all(p.GetAttribute() == pcbnew.PAD_ATTRIB_NPTH for p in fp.Pads()) and fp.Pads()
        rect = courtyard(fp)
        if npth_only:
            self._add_rect("F", rect); self._add_rect("B", rect)
        else:
            self._add_rect(side, rect)
        for p in fp.Pads():
            pos = p.GetPosition()
            x, y = TOMM(pos.x), TOMM(pos.y)
            if p.GetDrillSize().x > 0:                       # through hole: copper / hole on both sides
                sz = p.GetSize(pcbnew.F_Cu)
                self._pt(x, y, max(TOMM(sz.x), TOMM(sz.y)) / 2, p.GetNetname(), "*")
            if p.GetNetname():
                self.netpads.setdefault(p.GetNetname(), []).append((x, y, fp.GetReference(), "*" if p.GetDrillSize().x > 0 else side))

    # -- geometry of one part in its four rotations ---------------------------
    def _shapes(self, fp):
        out = {}
        pos0 = fp.GetPosition()
        for a in (0, 90, 180, 270):
            fp.SetOrientationDegrees(a)
            ox, oy = TOMM(fp.GetPosition().x), TOMM(fp.GetPosition().y)
            c = courtyard(fp)
            pads = []
            for p in fp.Pads():
                b = _bb(p.GetBoundingBox())
                pads.append((p.GetNetname(), (b[0] - ox, b[1] - oy, b[2] - ox, b[3] - oy)))
            out[a] = ((c[0] - ox, c[1] - oy, c[2] - ox, c[3] - oy), pads)
        return out

    def _free(self, side, crt, pads):
        x0, y0, x1, y1 = self.bounds
        if crt[0] < x0 or crt[1] < y0 or crt[2] > x1 or crt[3] > y1:
            return False
        cr = self.corner_r
        for cx, cy in ((x0 + cr, y0 + cr), (x1 - cr, y0 + cr), (x0 + cr, y1 - cr), (x1 - cr, y1 - cr)):
            for px, py in ((crt[0], crt[1]), (crt[2], crt[1]), (crt[0], crt[3]), (crt[2], crt[3])):
                if (px - cx) * (1 if cx < (x0 + x1) / 2 else -1) < 0 and (py - cy) * (1 if cy < (y0 + y1) / 2 else -1) < 0:
                    if math.hypot(px - cx, py - cy) > cr:
                        return False
        for k in self.keep:
            if k[0] not in ("*", side):
                continue
            if k[1] == "c":
                if pt_rect(k[2], k[3], crt) < k[4]:
                    return False
            elif not (crt[2] <= k[2] or crt[0] >= k[4] or crt[3] <= k[3] or crt[1] >= k[5]):
                return False
        seen = set()
        for ix in range(int(crt[0] // 2), int(crt[2] // 2) + 1):
            for iy in range(int(crt[1] // 2), int(crt[3] // 2) + 1):
                for r in self.rects[side].get((ix, iy), ()):
                    if id(r) in seen:
                        continue
                    seen.add(id(r))
                    if not (crt[2] <= r[0] + 0.01 or crt[0] >= r[2] - 0.01 or crt[3] <= r[1] + 0.01 or crt[1] >= r[3] - 0.01):
                        return False
        for net, pr in pads:
            for ix in range(int((pr[0] - 0.6) // CELL), int((pr[2] + 0.6) // CELL) + 1):
                for iy in range(int((pr[1] - 0.6) // CELL), int((pr[3] + 0.6) // CELL) + 1):
                    for (x, y, r, cnet, cside) in self.copper.get((ix, iy), ()):
                        if cside not in ("*", side):
                            continue
                        gap = pt_rect(x, y, pr) - r
                        if cnet != net:
                            if gap < (HS_KEEP if self._hs(cnet) else CLR):
                                return False
                        elif cside == "*" and gap < 0.05:        # same net, but no via / hole in a pad
                            return False
        return True

    def _hs(self, net):
        v = self.hs.get(net)
        if v is None:
            v = self.hs[net] = any(fnmatch.fnmatchcase(net, p) for p in HS_NETS)
        return v

    def _cost(self, ref, cx, cy, pads, anchor, side="F"):
        tot, n = 0.0, 0
        for net, pr in pads:
            if not net or net in PLANES or net.startswith("unconnected-"):
                continue
            best = None
            px, py = (pr[0] + pr[2]) / 2, (pr[1] + pr[3]) / 2
            for (x, y, r, s) in self.netpads.get(net, ()):
                if r == ref:
                    continue
                d = math.hypot(px - x, py - y)
                if s not in ("*", side):
                    # the other side of the board costs a via, and the via needs room next to both pads:
                    # right underneath the pad it connects to is the worst place of all
                    d = d + VIA_COST + max(0.0, 1.0 - d) * 3.0
                if best is None or d < best:
                    best = d
            if best is not None:
                tot += best
                n += 1
        if anchor is not None:
            tot += (1.0 if n == 0 else 0.05) * math.hypot(cx - anchor[0], cy - anchor[1])
        return tot

    def seed(self, ref):
        """Centroid of the placed pads this part shares a signal net with; None if there are none."""
        part = self.B.c.parts[ref]
        pts = []
        for net in set(part.pins.values()):
            if isinstance(net, str) and net not in PLANES:
                near = [(x, y) for (x, y, r, _s) in self.netpads.get(net, ()) if r != ref]
                if near:
                    pts.append((sum(p[0] for p in near) / len(near), sum(p[1] for p in near) / len(near)))
        if not pts:
            return None
        return sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)

    def place(self, ref, anchor=None, sides=("F", "B"), rmax=16.0, back_penalty=0.8, step=0.2):
        seed = anchor or self.seed(ref)
        assert seed is not None, f"{ref}: nothing to anchor to, give an anchor"
        shapes = {}
        for side in sides:
            fp = self.B.place(ref, -30.0 - 10 * len(shapes), -30.0, 0, side) if ref not in self.B.fps else self.B.fps[ref]
            if side != ("B" if fp.IsFlipped() else "F"):
                p = fp.GetPosition()
                fp.Flip(p, pcbnew.FLIP_DIRECTION_TOP_BOTTOM)
            shapes[side] = self._shapes(fp)
        fp = self.B.fps[ref]
        best, found_at = None, None
        k = 0
        while k * step <= rmax:
            ring = [(0, 0)] if k == 0 else (
                [(i, -k) for i in range(-k, k + 1)] + [(i, k) for i in range(-k, k + 1)] +
                [(-k, j) for j in range(-k + 1, k)] + [(k, j) for j in range(-k + 1, k)])
            for (i, j) in ring:
                cx, cy = seed[0] + i * step, seed[1] + j * step
                for si, side in enumerate(sides):
                    for a, (crt, pads) in shapes[side].items():
                        c2 = (crt[0] + cx, crt[1] + cy, crt[2] + cx, crt[3] + cy)
                        p2 = [(n, (r[0] + cx, r[1] + cy, r[2] + cx, r[3] + cy)) for n, r in pads]
                        if not self._free(side, c2, p2):
                            continue
                        cost = self._cost(ref, cx, cy, p2, anchor or seed, side) + (back_penalty if si else 0.0)
                        if best is None or cost < best[0]:
                            best = (cost, side, a, cx, cy)
                        if found_at is None:
                            found_at = k
            if found_at is not None and k >= found_at + 4:
                break
            k += 1
        assert best is not None, f"{ref}: no free spot within {rmax} mm of {seed}"
        _, side, a, cx, cy = best
        if side != ("B" if fp.IsFlipped() else "F"):
            fp.Flip(fp.GetPosition(), pcbnew.FLIP_DIRECTION_TOP_BOTTOM)
        fp.SetOrientationDegrees(a)
        fp.SetPosition(pcbnew.VECTOR2I(pcbnew.FromMM(cx), pcbnew.FromMM(cy)))
        self.index_fp(fp)
        self.log.append((ref, side, round(cx, 2), round(cy, 2), a, round(best[0], 2)))
        return best
