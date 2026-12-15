"""Ground vias along the board's edges, after routing.

usage: fence.py BOARD

The two ground planes (In1, In4) and the ground fills on the other layers meet only where a part's via
happens to be.  Along the edges that leaves strips of plane, and on In3 whole islands of ground fill,
that hang on one via: at the lanes' frequencies the pair of planes radiates from its open edge, and a
strip on one via is a stub.  This pass walks the outline 0.6 mm inside it and drops a ground via every
1.5 mm wherever one fits: clear of every pad and of all copper of other nets on all six layers, outside
the supply polygons on In3 (a ground via through one costs it copper where it is narrowest) and outside
the rule areas that keep vias out.  It adds nothing where there is no room; the next DRC checks the rest.
"""
import math
import sys
import pcbnew
import outline

pcbnew.KIID.SeedGenerator(0x7457_0004)
MM, TOMM = pcbnew.FromMM, pcbnew.ToMM
VIA_D, VIA_H = 0.45, 0.2
INSET, PITCH = 0.6, 1.5
CLR = 0.2                      # to copper of other nets (more than the rules ask: stay out of the pairs' fields)
ALL_CU = (pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.In3_Cu, pcbnew.In4_Cu, pcbnew.B_Cu)

board = pcbnew.LoadBoard(sys.argv[1])
gnd = board.FindNet("GND")
pads = [(p, p.GetBoundingBox()) for fp in board.GetFootprints() for p in fp.Pads()]
tracks = list(board.GetTracks())
novia = [z.Outline() for z in board.Zones() if z.GetIsRuleArea() and z.GetDoNotAllowVias()]
novia += [z.Outline() for fp in board.GetFootprints() for z in fp.Zones() if z.GetIsRuleArea() and z.GetDoNotAllowVias()]
other = [(z, l) for z in board.Zones() if not z.GetIsRuleArea() and z.GetNetname() != "GND" for l in ALL_CU if z.IsOnLayer(l)]
added = []


def seg_dist(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    if dx == dy == 0:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - x1 - t * dx, py - y1 - t * dy)


def fits(px, py):
    r = VIA_D / 2
    if outline.edge_distance(px, py) < INSET - 0.01:
        return False                                  # (an inside corner: nearer to the other edge)
    pt = pcbnew.VECTOR2I(MM(px), MM(py))
    if any(o.Collide(pt, MM(r + 0.1)) for o in novia):
        return False
    for z, l in other:
        if z.HitTestFilledArea(l, pt, MM(r + 0.35)):
            return False
    for p, bb in pads:
        x0, y0, x1, y1 = TOMM(bb.GetLeft()), TOMM(bb.GetTop()), TOMM(bb.GetRight()), TOMM(bb.GetBottom())
        if math.hypot(max(x0 - px, 0, px - x1), max(y0 - py, 0, py - y1)) < r + CLR:
            return False                              # no via in or against any pad, ground pads included
    for t in tracks:
        if t.Type() == pcbnew.PCB_VIA_T:
            pos = t.GetPosition()
            if math.hypot(px - TOMM(pos.x), py - TOMM(pos.y)) < r + TOMM(t.GetWidth(pcbnew.F_Cu)) / 2 + CLR:
                return False
        elif t.GetNetname() != "GND":
            s, e = t.GetStart(), t.GetEnd()
            if seg_dist(px, py, TOMM(s.x), TOMM(s.y), TOMM(e.x), TOMM(e.y)) - TOMM(t.GetWidth()) / 2 < r + CLR:
                return False
    return all(math.hypot(px - ax, py - ay) >= PITCH - 0.3 for ax, ay in added)


# the outline, walked as a closed polygon; candidates sit INSET inside it (left or right of the walk,
# whichever is on the board)
vs = [(v[0], v[1]) for v in outline.vertices()]
n = len(vs)
for i in range(n):
    (x1, y1), (x2, y2) = vs[i], vs[(i + 1) % n]
    L = math.hypot(x2 - x1, y2 - y1)
    if L < 1.0:
        continue
    ux, uy = (x2 - x1) / L, (y2 - y1) / L
    k = max(1, int((L - 2 * INSET) / PITCH))
    for j in range(k + 1):
        s = INSET + (L - 2 * INSET) * j / k if k else L / 2
        for side in (1, -1):
            px, py = x1 + ux * s - side * uy * INSET, y1 + uy * s + side * ux * INSET
            if abs(outline.edge_distance(px, py) - INSET) < 0.02 and fits(px, py):
                added.append((round(px, 3), round(py, 3)))
                break

for px, py in added:
    v = pcbnew.PCB_VIA(board)
    v.SetPosition(pcbnew.VECTOR2I(MM(px), MM(py)))
    v.SetWidth(pcbnew.F_Cu, MM(VIA_D))
    v.SetDrill(MM(VIA_H))
    v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
    v.SetNet(gnd)
    board.Add(v)
pcbnew.ZONE_FILLER(board).Fill(board.Zones())
pcbnew.SaveBoard(sys.argv[1], board)
print(f"edge fence: {len(added)} ground vias along the outline ({INSET} mm in, {PITCH} mm apart where they fit)")
