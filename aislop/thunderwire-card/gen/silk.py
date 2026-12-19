"""Put every printed reference designator where it can be read.

label(B) runs after all parts are placed.  For each visible reference it looks for the nearest spot beside
its part where the text (1.0 mm high, 0.15 mm stroke, the fab's minimum; 0.8 mm if nothing else fits) lies
on no land, no part, no other silkscreen and 0.3 mm inside the board's edge.  Small parts carry no printed
designator at all: there is no room for one at a size the fab prints (docs: the KiCad board has them all).
"""
from __future__ import annotations
import math
import pcbnew

T, MM = pcbnew.ToMM, pcbnew.FromMM
PAD_GAP, SILK_GAP, EDGE_GAP = 0.15, 0.15, 0.3


def _r(b, m=0.0):
    return T(b.GetLeft()) - m, T(b.GetTop()) - m, T(b.GetRight()) + m, T(b.GetBottom()) + m


def _hit(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def _gap(a, b):
    return math.hypot(max(a[0] - b[2], b[0] - a[2], 0.0), max(a[1] - b[3], b[1] - a[3], 0.0))


def label(B):
    b = B.b
    edge = pcbnew.SHAPE_POLY_SET()
    assert b.GetBoardPolygonOutlines(edge, True), "board outline is not closed"
    out = []
    for side, silk, copper, yard in (("F", pcbnew.F_SilkS, pcbnew.F_Cu, pcbnew.F_CrtYd), ("B", pcbnew.B_SilkS, pcbnew.B_Cu, pcbnew.B_CrtYd)):
        taken, body = [], {}
        for fp in b.GetFootprints():
            for p in fp.Pads():
                if p.IsOnLayer(copper) or p.GetDrillSize().x > 0:
                    taken.append(_r(p.GetBoundingBox(), PAD_GAP))
            for g in fp.GraphicalItems():
                if g.GetLayer() == silk:
                    taken.append(_r(g.GetBoundingBox(), SILK_GAP))
            if fp.IsFlipped() == (side == "B") and fp.GetReference():
                fp.BuildCourtyardCaches()
                poly = fp.GetCourtyard(yard)
                if poly.OutlineCount():
                    body[fp.GetReference()] = _r(poly.BBox())
        for d in b.GetDrawings():
            if d.GetLayer() == silk:
                taken.append(_r(d.GetBoundingBox(), 0.05))
        todo = [fp for fp in b.GetFootprints() if fp.GetReference() and fp.IsFlipped() == (side == "B") and fp.Reference().IsVisible()]
        todo.sort(key=lambda fp: fp.GetReference())
        for fp in todo:
            ref, t = fp.GetReference(), fp.Reference()
            own = body[ref]
            cx, cy = (own[0] + own[2]) / 2, (own[1] + own[3]) / 2
            best = None
            for size in (1.0, 0.8):
                t.SetTextSize(pcbnew.VECTOR2I(MM(size), MM(size)))
                t.SetTextThickness(MM(0.15 if size == 1.0 else 0.13))
                t.SetKeepUpright(False)
                for ang in (0, 90):
                    t.SetTextAngleDegrees(ang)
                    t.SetPosition(pcbnew.VECTOR2I(MM(cx), MM(cy)))
                    bb = _r(t.GetEffectiveTextShape().BBox())
                    ox0, oy0, ox1, oy1 = bb[0] - cx, bb[1] - cy, bb[2] - cx, bb[3] - cy
                    reach = 6.0
                    nx, ny = int((own[2] - own[0]) / 2 / 0.1 + reach / 0.1), int((own[3] - own[1]) / 2 / 0.1 + reach / 0.1)
                    for ix in range(-nx, nx + 1):
                        for iy in range(-ny, ny + 1):
                            x, y = cx + ix * 0.1, cy + iy * 0.1
                            r = (x + ox0, y + oy0, x + ox1, y + oy1)
                            g = _gap(r, own)
                            cost = g + 0.08 * math.hypot(x - cx, y - cy) + (1.0 if size < 1.0 else 0.0) + (0.15 if ang else 0.0)
                            if g > reach or (best and cost >= best[0]) or _hit(r, own):
                                continue
                            if any(_hit(r, o) for o in taken) or any(_hit(r, o) for o in body.values()):
                                continue
                            e = EDGE_GAP
                            pts = [(r[0] - e, r[1] - e), (r[2] + e, r[1] - e), (r[0] - e, r[3] + e), (r[2] + e, r[3] + e), (x, r[1] - e), (x, r[3] + e)]
                            if not all(edge.Contains(pcbnew.VECTOR2I(MM(px), MM(py))) for px, py in pts):
                                continue
                            # a label nearer to another labelled part would be read as that part's
                            cost += sum(1.5 for o in todo if o.GetReference() != ref and _gap(r, body[o.GetReference()]) < g + 0.1)
                            if best is None or cost < best[0]:
                                best = (cost, size, ang, x, y, r, g)
            assert best, f"no room for the label of {ref}"
            _, size, ang, x, y, r, g = best
            t.SetTextSize(pcbnew.VECTOR2I(MM(size), MM(size)))
            t.SetTextThickness(MM(0.15 if size == 1.0 else 0.13))
            t.SetTextAngleDegrees(ang)
            t.SetPosition(pcbnew.VECTOR2I(MM(x), MM(y)))
            taken.append((r[0] - SILK_GAP, r[1] - SILK_GAP, r[2] + SILK_GAP, r[3] + SILK_GAP))
            out.append(f"{ref} {size:.1f} mm, {g:.1f} away")
    print("labels:", "; ".join(out))
