"""Tie supply / ground pads to their plane with a via and a short stub, before routing.

usage: stitch.py BOARD

Every capacitor, IC, diode, inductor, bead and transistor pad on a plane net gets its own via, so that
a bypass capacitor never shares its way to the plane with anything.  The two BGAs and the connectors
are skipped: mkpcb.py ties those itself, as it does the pads inside the local supply pours of the
converters.  Resistors, and the pads this script finds no room for (it lists them), are left to the
router, which may tie them to a neighbour instead of the plane.

For a pad the script tries rings of via positions around it and keeps the first one that (a) lies in
that net's filled plane, (b) is outside every footprint keep-out and every local pour of another net,
and (c) clears all other copper on every layer, as does the stub.  The result is checked by the next DRC.
"""
import math
import re
import sys
import pcbnew
import outline

# KiCad orders a saved board by its item ids and fills zones in that order, so random ids give a
# slightly different board, and a different route, on every run.  Seeded, the build repeats.
pcbnew.KIID.SeedGenerator(0x7457_0002)

MM, TOMM = pcbnew.FromMM, pcbnew.ToMM
PLANES = {"GND": pcbnew.In1_Cu, "+5V": pcbnew.In3_Cu, "+3V3": pcbnew.In3_Cu, "+3V3_FW": pcbnew.In3_Cu, "+1V05": pcbnew.In3_Cu,
          "VBUS": pcbnew.In3_Cu}
ALL_CU = (pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.In3_Cu, pcbnew.In4_Cu, pcbnew.B_Cu)
VIA_D, VIA_H, TRK, CLR = 0.45, 0.2, 0.2, 0.13
RINGS = (0.6, 0.75, 0.9, 1.1, 1.4, 1.8, 2.3)
OWN_VIA = ("C", "U", "D", "L", "FB", "Q")          # reference prefixes that get their own via
HAND_TIED = ("U1", "U20")                          # BGAs: fan-out and links are in mkpcb.py

board = pcbnew.LoadBoard(sys.argv[1])
pads = [(p, p.GetBoundingBox()) for fp in board.GetFootprints() for p in fp.Pads()]
tracks = list(board.GetTracks())
keepouts = [z.GetBoundingBox() for fp in board.GetFootprints() for z in fp.Zones() if z.GetIsRuleArea() and z.GetDoNotAllowVias()]
# rule areas of the board itself (the narrow parts of the 5 V input on In3, a lane's length-matching bump)
novia = [z.Outline() for z in board.Zones() if z.GetIsRuleArea() and z.GetDoNotAllowVias()]
# the local pours on the outer layers (switch nodes, converter inputs and outputs) are rectangles: a via
# of another net dropped into one would cut it in two
local = [(z.GetNetname(), z.GetBoundingBox()) for z in board.Zones()
         if not z.GetIsRuleArea() and z.GetAssignedPriority() > 0 and z.GetLayer() in (pcbnew.F_Cu, pcbnew.B_Cu)]


def box(bb):
    return TOMM(bb.GetLeft()), TOMM(bb.GetTop()), TOMM(bb.GetRight()), TOMM(bb.GetBottom())


def seg_dist(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    if dx == dy == 0:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - x1 - t * dx, py - y1 - t * dy)


def box_dist(px, py, bb):
    x0, y0, x1, y1 = box(bb)
    return math.hypot(max(x0 - px, 0, px - x1), max(y0 - py, 0, py - y1))


def clear(px, py, radius, net, layers, skip=None):
    """True if a disc of 'radius' at (px, py) keeps CLR from all other-net copper on the given layers."""
    for p, bb in pads:
        if p is skip or not any(p.IsOnLayer(l) for l in layers):
            continue
        d = box_dist(px, py, bb)
        if p.GetNetname() != net:
            if d < radius + CLR:
                return False
        elif len(layers) > 1 and d < radius + 0.1:
            return False                          # no via in or against a pad: leave a solder-mask web
    for t in tracks:
        same = t.GetNetname() == net
        if t.Type() == pcbnew.PCB_VIA_T:
            pos = t.GetPosition()
            d = math.hypot(px - TOMM(pos.x), py - TOMM(pos.y)) - TOMM(t.GetWidth(pcbnew.F_Cu)) / 2
            if d < radius + (0.05 if same else CLR):
                return False
        elif t.GetLayer() in layers and not same:
            s, e = t.GetStart(), t.GetEnd()
            if seg_dist(px, py, TOMM(s.x), TOMM(s.y), TOMM(e.x), TOMM(e.y)) - TOMM(t.GetWidth()) / 2 < radius + CLR:
                return False
    return True


def in_plane(px, py, net):
    layer = PLANES[net]
    pt = pcbnew.VECTOR2I(MM(px), MM(py))
    return any(z.GetNetname() == net and z.GetLayer() == layer and z.HitTestFilledArea(layer, pt, MM(0.3)) for z in board.Zones())


def tied(pad, bb, net, layer):
    """Does the pad already reach its plane: a via in or at it, a stub to a via, or a local supply pour?"""
    x0, y0, x1, y1 = box(bb)
    vias = [(TOMM(t.GetPosition().x), TOMM(t.GetPosition().y)) for t in tracks if t.Type() == pcbnew.PCB_VIA_T and t.GetNetname() == net]
    if any(x0 - 0.1 <= vx <= x1 + 0.1 and y0 - 0.1 <= vy <= y1 + 0.1 for vx, vy in vias):
        return True
    for t in tracks:
        if t.Type() == pcbnew.PCB_VIA_T or t.GetNetname() != net or t.GetLayer() != layer:
            continue
        ends = [(TOMM(t.GetStart().x), TOMM(t.GetStart().y)), (TOMM(t.GetEnd().x), TOMM(t.GetEnd().y))]
        for a, b in (ends, ends[::-1]):
            if x0 <= a[0] <= x1 and y0 <= a[1] <= y1 and any(math.hypot(b[0] - vx, b[1] - vy) < 0.06 for vx, vy in vias):
                return True
    if net != "GND":
        c = pad.GetPosition()
        if any(z.GetNetname() == net and z.GetLayer() == layer and z.HitTestFilledArea(layer, c, 0) for z in board.Zones()):
            return True
    return False


todo = []
for fp in board.GetFootprints():
    ref = fp.GetReference()
    m = re.match(r"[A-Z]+", ref)
    if not m or m.group(0) not in OWN_VIA or ref in HAND_TIED:
        continue
    for p in fp.Pads():
        if p.GetNetname() in PLANES and p.GetAttribute() == pcbnew.PAD_ATTRIB_SMD:
            todo.append((ref, p))

done, skipped, failed = 0, 0, []
for ref, pad in sorted(todo, key=lambda t: (t[0], t[1].GetNumber())):
    net = pad.GetNetname()
    bb = pad.GetBoundingBox()
    layer = pcbnew.F_Cu if pad.IsOnLayer(pcbnew.F_Cu) else pcbnew.B_Cu
    if tied(pad, bb, net, layer):
        skipped += 1
        continue
    cx, cy = TOMM(pad.GetPosition().x), TOMM(pad.GetPosition().y)
    placed = False
    for dist in RINGS:
        for k in range(16):
            a = k * math.pi / 8
            vx, vy = cx + dist * math.cos(a), cy + dist * math.sin(a)
            if outline.edge_distance(vx, vy) < VIA_D / 2 + 0.3 or vx > outline.MECH["body_end"] - 0.5:
                continue
            if any(box_dist(vx, vy, kb) < VIA_D / 2 + 0.1 for kb in keepouts):
                continue
            if any(o.Contains(pcbnew.VECTOR2I(pcbnew.FromMM(vx), pcbnew.FromMM(vy)), -1, pcbnew.FromMM(VIA_D / 2 + 0.05)) for o in novia):
                continue
            if any(zn != net and box_dist(vx, vy, zb) < VIA_D / 2 + CLR for zn, zb in local):
                continue
            if not in_plane(vx, vy, net):
                continue
            if not clear(vx, vy, VIA_D / 2, net, ALL_CU):
                continue
            n = max(6, int(dist / 0.1))
            if not all(clear(cx + (vx - cx) * i / n, cy + (vy - cy) * i / n, TRK / 2, net, (layer,), skip=pad) for i in range(1, n)):
                continue
            ni = board.FindNet(net)
            v = pcbnew.PCB_VIA(board)
            v.SetPosition(pcbnew.VECTOR2I(MM(vx), MM(vy)))
            v.SetViaType(pcbnew.VIATYPE_THROUGH)
            v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
            v.SetWidth(pcbnew.F_Cu, MM(VIA_D))
            v.SetDrill(MM(VIA_H))
            v.SetNet(ni)
            v.SetLocked(True)
            board.Add(v)
            t = pcbnew.PCB_TRACK(board)
            t.SetStart(pad.GetPosition())
            t.SetEnd(pcbnew.VECTOR2I(MM(vx), MM(vy)))
            t.SetWidth(MM(TRK))
            t.SetLayer(layer)
            t.SetNet(ni)
            t.SetLocked(True)
            board.Add(t)
            tracks += [v, t]
            placed = True
            break
        if placed:
            break
    done += placed
    if not placed:
        failed.append(f"{ref}.{pad.GetNumber()}[{net}]")
pcbnew.ZONE_FILLER(board).Fill(board.Zones())
pcbnew.SaveBoard(sys.argv[1], board)
print(f"stitched {done} pads to their planes ({skipped} already tied), {len(failed)} left to the router: {' '.join(failed)}")
