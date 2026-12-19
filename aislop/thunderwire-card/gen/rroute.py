"""Hand the open connections to router/ (twroute, Rust) and merge what it returns.

usage: rroute.py export BOARD DUMP | rroute.py import BOARD ROUTES

Export writes a plain text dump: nets with the rules of their net class (read from the .kicad_pro
next to the board), every pad, track and via with the connectivity cluster KiCad puts it in, holes,
keep-out areas, the board outline, the local copper pours on the signal layers and the filled plane
polygons, island by island.  twroute routes on F.Cu, In2.Cu and B.Cu only; In1, In3 and In4 stay
planes.  The differential pairs that mkpcb.py routes by hand (classes HS85 and FW110) are obstacles
with an extra guard distance and are never touched.

Import adds the returned segments and vias (unlocked, so a later run can tell them from the
hand-specified copper), floods the unused part of In2 with ground and refills every zone.
"""
import fnmatch
import json
import os
import sys
import zlib
import pcbnew

TOMM = pcbnew.ToMM
MM = pcbnew.FromMM
SIG = [("F.Cu", pcbnew.F_Cu), ("In2.Cu", pcbnew.In2_Cu), ("B.Cu", pcbnew.B_Cu)]
SIGIDX = {l: i for i, (_, l) in enumerate(SIG)}
PLANE_LAYER = {"GND": pcbnew.In1_Cu}          # every other plane net lives on In3
HAND = ("HS85", "FW110")
RELAXED = ("PCIE_CLK_*",)                     # hand-routed too, but slow enough to have a via next to it
GRID = 0.05
MIN_W = 0.089
# margins on top of the board rules: copper to edge, copper to hole, hole to hole; then the solder
# mask web between a via and any pad, the guard around the hand-routed pairs (tracks, vias) and how
# far inside its plane polygon a plane via has to sit
RULE_MARGIN = (0.05, 0.01, 0.01)
PADWEB, HS_GUARD, HS_VIA, PLANE_MARGIN = 0.1, 0.15, 0.175, 0.3
NECK = 0.75

mode, board_path, other = sys.argv[1:4]
board = pcbnew.LoadBoard(board_path)


def ring(chain):
    pts = []
    for i in range(chain.PointCount()):
        p = chain.CPoint(i)
        pts += [TOMM(p.x), TOMM(p.y)]
    return f"{len(pts) // 2} " + " ".join(f"{v:.4f}" for v in pts)


def export():
    pro = json.load(open(os.path.splitext(board_path)[0] + ".kicad_pro"))
    ns = pro["net_settings"]
    rules = pro["board"]["design_settings"]["rules"]
    classes = {c["name"]: c for c in ns["classes"]}

    def cls(name):
        for p in ns["netclass_patterns"]:
            if fnmatch.fnmatchcase(name, p["pattern"]):
                return p["netclass"]
        return "Default"

    # A pad that reaches ground only through a pour on a signal layer is not tied yet: the first
    # track across that pour cuts it off.  So the clusters are taken without those pours.
    # (The board comes filled from mkpcb.py / stitch.py; the pours are emptied here, nothing is saved.)
    for z in board.Zones():
        if z.GetNetname() == "GND" and not z.GetIsRuleArea() and any(l in SIGIDX for l in z.GetLayerSet().Seq()):
            z.UnFill()
    board.BuildConnectivity()
    conn = board.GetConnectivity()
    out = [f"grid {GRID}"]
    bb = board.GetBoardEdgesBoundingBox()
    out.append(f"bbox {TOMM(bb.GetLeft()):.4f} {TOMM(bb.GetTop()):.4f} {TOMM(bb.GetRight()):.4f} {TOMM(bb.GetBottom()):.4f}")
    out.append("rule %.3f %.3f %.3f %.3f %.3f %.3f %.3f" % (
        rules["min_copper_edge_clearance"] + RULE_MARGIN[0], rules["min_hole_clearance"] + RULE_MARGIN[1],
        rules["min_hole_to_hole"] + RULE_MARGIN[2], PADWEB, HS_GUARD, HS_VIA, PLANE_MARGIN))
    out.append("layers " + " ".join(n for n, _ in SIG))

    # KiCad writes a board ordered by its random item ids.  Everything is put in an order of its own
    # here, so that the same copper always gives the same dump and the same dump the same route.
    def pad_key(pad):
        p = pad.GetPosition()
        return (pad.GetParentFootprint().GetReference(), pad.GetNumber(), p.x, p.y)

    def track_key(t):
        s, e = t.GetStart(), t.GetEnd()
        a, b = sorted([(s.x, s.y), (e.x, e.y)])
        return (t.Type(), t.GetNetname(), t.GetLayer(), a, b, t.GetWidth(pcbnew.F_Cu) if t.Type() == pcbnew.PCB_VIA_T else t.GetWidth())

    def zone_key(z):
        b = z.GetBoundingBox()
        return (z.GetNetname(), z.GetZoneName(), tuple(z.GetLayerSet().Seq()), b.GetLeft(), b.GetTop(), b.GetRight(), b.GetBottom())

    pads = sorted(board.GetPads(), key=pad_key)
    tracks = sorted(board.GetTracks(), key=track_key)

    nid, ncls = {}, {}
    for name, code in sorted((ni.GetNetname(), code) for code, ni in board.GetNetsByNetcode().items()):
        if code <= 0 or not name:
            continue
        assert not any(ch.isspace() for ch in name), name
        k = cls(name)
        c = classes[k]
        nid[code] = len(nid)
        ncls[code] = k
        flags = 1 if k not in HAND else 0 if any(fnmatch.fnmatchcase(name, p) for p in RELAXED) else 2
        out.append(f"net {nid[code]} {name} {c['track_width']} {c['clearance']} {c['via_diameter']} {c['via_drill']} {flags}")

    # connectivity clusters, exactly as KiCad sees them
    cid, n = {}, 0
    for it in pads + tracks:
        key = it.m_Uuid.AsString()
        if it.GetNetCode() <= 0 or key in cid:
            continue
        cid[key] = n
        for g in conn.GetConnectedItems(it, 0):
            cid[g.m_Uuid.AsString()] = n
        n += 1

    def ids(it):
        code = it.GetNetCode()
        return (nid[code], cid[it.m_Uuid.AsString()]) if code in nid else (-1, -1)

    probe = {}                                     # net code -> [(position, cluster)] of plated holes
    for pad in pads:
        attr = pad.GetAttribute()
        lay = pcbnew.F_Cu if pad.IsOnLayer(pcbnew.F_Cu) else pcbnew.B_Cu
        pos = pad.ShapePos(lay)
        drill = max(pad.GetDrillSize().x, pad.GetDrillSize().y)
        if attr == pcbnew.PAD_ATTRIB_NPTH:
            out.append(f"hole {TOMM(pos.x):.4f} {TOMM(pos.y):.4f} {TOMM(drill) / 2:.4f}")
            continue
        mask = sum(1 << i for i, (_, l) in enumerate(SIG) if pad.IsOnLayer(l))
        if not mask:
            continue
        rot = pad.GetOrientationDegrees() % 180.0
        assert min(abs(rot), abs(rot - 90), abs(rot - 180)) < 1e-6, f"{pad.GetParentFootprint().GetReference()}: pads at odd angles are not handled"
        hw, hh = TOMM(pad.GetSize(lay).x) / 2, TOMM(pad.GetSize(lay).y) / 2
        if abs(rot - 90) < 1e-6:
            hw, hh = hh, hw
        shape = pad.GetShape(lay)
        if shape in (pcbnew.PAD_SHAPE_CIRCLE, pcbnew.PAD_SHAPE_OVAL):
            r = min(hw, hh)
        elif shape == pcbnew.PAD_SHAPE_RECT:
            r = 0.0
        elif shape == pcbnew.PAD_SHAPE_ROUNDRECT:
            r = TOMM(pad.GetRoundRectCornerRadius(lay))
        else:
            sys.exit(f"rroute.py: pad shape {shape} is not handled")
        box = pad.GetBoundingBox()
        assert abs(TOMM(box.GetWidth()) - 2 * hw) < 0.003 and abs(TOMM(box.GetHeight()) - 2 * hh) < 0.003, "pad geometry does not match its bounding box"
        net, cl = ids(pad)
        out.append(f"pad {net} {cl} {mask} {TOMM(pos.x):.4f} {TOMM(pos.y):.4f} {hw:.4f} {hh:.4f} {r:.4f} {TOMM(drill):.4f}")
        if drill and net >= 0:
            probe.setdefault(pad.GetNetCode(), []).append((pos, cl))
    for t in tracks:
        net, cl = ids(t)
        if t.Type() == pcbnew.PCB_VIA_T:
            p = t.GetPosition()
            out.append(f"via {net} {cl} {TOMM(p.x):.4f} {TOMM(p.y):.4f} {TOMM(t.GetWidth(pcbnew.F_Cu)):.4f} {TOMM(t.GetDrillValue()):.4f}")
            if net >= 0:
                probe.setdefault(t.GetNetCode(), []).append((p, cl))
        elif t.Type() == pcbnew.PCB_TRACE_T:
            if t.GetLayer() not in SIGIDX:
                sys.exit(f"rroute.py: track on {board.GetLayerName(t.GetLayer())}, a plane layer")
            s, e = t.GetStart(), t.GetEnd()
            out.append(f"seg {net} {cl} {SIGIDX[t.GetLayer()]} {TOMM(s.x):.4f} {TOMM(s.y):.4f} {TOMM(e.x):.4f} {TOMM(e.y):.4f} {TOMM(t.GetWidth()):.4f}")
        else:
            sys.exit("rroute.py: arcs are not handled")

    zones = sorted(board.Zones(), key=zone_key)
    for fp in sorted(board.GetFootprints(), key=lambda f: f.GetReference()):
        zones += sorted(fp.Zones(), key=zone_key)
    nplane = 0
    for z in zones:
        layers = list(z.GetLayerSet().Seq())
        if z.GetIsRuleArea():
            mask = sum(1 << SIGIDX[l] for l in layers if l in SIGIDX)
            if mask and (z.GetDoNotAllowTracks() or z.GetDoNotAllowVias()):
                out.append(f"keepout {mask} {int(z.GetDoNotAllowTracks())} {int(z.GetDoNotAllowVias())} " + ring(z.Outline().Outline(0)))
            continue
        code, name = z.GetNetCode(), z.GetNetname()
        if code not in nid:
            continue
        for l in layers:
            if l in SIGIDX:
                if name != "GND":             # ground pours give way to tracks; a switch node or supply island must not be cut
                    fill = z.GetFilledPolysList(l)
                    for i in range(fill.OutlineCount()):
                        out.append(f"zone {nid[code]} {SIGIDX[l]} {TOMM(z.GetLocalClearance() or 0):.3f}")
                        out.append("ring " + ring(fill.Outline(i)))
                        for h in range(fill.HoleCount(i)):
                            out.append("ring " + ring(fill.Hole(i, h)))
                continue
            if l != PLANE_LAYER.get(name, pcbnew.In3_Cu) or (name == "GND" and l != pcbnew.In1_Cu):
                continue
            fill = z.GetFilledPolysList(l)
            for i in range(fill.OutlineCount()):
                inside = [cl for (p, cl) in probe.get(code, []) if fill.Contains(p, i)]
                if not inside:
                    continue                   # an island nothing is tied to yet is no use as a target
                cl = max(sorted(set(inside)), key=inside.count)
                out.append(f"plane {nid[code]} {cl}")
                out.append("ring " + ring(fill.Outline(i)))
                for h in range(fill.HoleCount(i)):
                    out.append("ring " + ring(fill.Hole(i, h)))
                nplane += 1

    # A supply polygon on the power layer is only as good as its narrowest part, and the antipad of
    # one via is enough to cut a narrow one.  Where a polygon is under 2 x NECK wide, no new vias.
    nneck = 0
    for z in zones:
        if z.GetIsRuleArea() or z.GetNetname() in ("", "GND") or not z.IsOnLayer(pcbnew.In3_Cu):
            continue
        neck = pcbnew.SHAPE_POLY_SET(z.Outline())
        core = pcbnew.SHAPE_POLY_SET(z.Outline())
        core.Deflate(MM(NECK), pcbnew.CORNER_STRATEGY_ALLOW_ACUTE_CORNERS, MM(0.005))
        core.Inflate(MM(NECK + 0.02), pcbnew.CORNER_STRATEGY_ALLOW_ACUTE_CORNERS, MM(0.005))
        neck.BooleanSubtract(core)
        neck.Simplify()
        for i in range(neck.OutlineCount()):
            if neck.Outline(i).Area() / 1e12 >= 0.3:
                piece = pcbnew.SHAPE_POLY_SET(neck.Outline(i))
                piece.Inflate(MM(0.1), pcbnew.CORNER_STRATEGY_ALLOW_ACUTE_CORNERS, MM(0.005))
                out.append(f"keepout {(1 << len(SIG)) - 1} 0 1 " + ring(piece.Outline(0)))
                nneck += 1

    edge = pcbnew.SHAPE_POLY_SET()
    ok = False
    for args in ((edge, True), (edge,)):
        try:
            ok = board.GetBoardPolygonOutlines(*args)
            break
        except TypeError:
            continue
    if not ok or edge.OutlineCount() == 0:
        sys.exit("rroute.py: no closed board outline")
    for i in range(edge.OutlineCount()):
        out.append("edge " + ring(edge.Outline(i)))
        for h in range(edge.HoleCount(i)):
            out.append("edge " + ring(edge.Hole(i, h)))
    open(other, "w").write("\n".join(out) + "\n")
    print(f"dump: {len(nid)} nets, {n} clusters, {nplane} plane islands, {nneck} plane necks kept free of vias, {len(out)} records")


ROUTED = set()        # ids of the track segments merge() added: the router's, as opposed to the hand-drawn ones


def merge():
    # Seeded item ids make the build repeat (see mkpcb.py); the seed comes from the routes, so that
    # a second pass over the same board never hands out the ids of the first again.
    pcbnew.KIID.SeedGenerator(zlib.crc32(open(other, "rb").read()) ^ 0x7457_0003)
    layers = {n: l for n, l in SIG}
    nw = nv = 0
    left = []
    for line in open(other):
        f = line.split()
        if not f:
            continue
        if f[0] == "open":
            left.append(f"{f[1]} near ({f[2]}, {f[3]})")
            continue
        if f[0] in ("boxed", "stuck"):         # diagnostics for tune.py
            continue
        ni = board.FindNet(f[1])
        assert ni is not None, f"routed net {f[1]!r} is not on the board"
        if f[0] == "seg":
            x1, y1, x2, y2, w = map(float, f[3:8])
            if f[2] not in layers or w < MIN_W - 1e-6:
                sys.exit(f"rroute.py: refused {line.strip()!r} (plane layer or under {MIN_W} mm); nothing merged")
            t = pcbnew.PCB_TRACK(board)
            t.SetStart(pcbnew.VECTOR2I(MM(x1), MM(y1)))
            t.SetEnd(pcbnew.VECTOR2I(MM(x2), MM(y2)))
            t.SetWidth(MM(w))
            t.SetLayer(layers[f[2]])
            t.SetNet(ni)
            board.Add(t)
            ROUTED.add(t.m_Uuid.AsString())
            nw += 1
        elif f[0] == "via":
            x, y, dia, drill = map(float, f[2:6])
            v = pcbnew.PCB_VIA(board)
            v.SetPosition(pcbnew.VECTOR2I(MM(x), MM(y)))
            v.SetViaType(pcbnew.VIATYPE_THROUGH)
            v.SetLayerPair(pcbnew.F_Cu, pcbnew.B_Cu)
            v.SetWidth(pcbnew.F_Cu, MM(dia))
            v.SetDrill(MM(drill))
            v.SetNet(ni)
            board.Add(v)
            nv += 1
        else:
            sys.exit(f"rroute.py: unknown record {f[0]!r}")
    if not any(z.GetLayer() == pcbnew.In2_Cu and not z.GetIsRuleArea() for z in board.Zones()):
        bb = board.GetBoardEdgesBoundingBox()
        z = pcbnew.ZONE(board)
        z.SetNet(board.FindNet("GND"))
        z.SetLayer(pcbnew.In2_Cu)
        o = z.Outline()
        o.NewOutline()
        for x, y in ((bb.GetLeft(), bb.GetTop()), (bb.GetRight(), bb.GetTop()), (bb.GetRight(), bb.GetBottom()), (bb.GetLeft(), bb.GetBottom())):
            o.Append(x, y)
        z.SetAssignedPriority(0)
        z.SetLocalClearance(MM(0.2))
        z.SetMinThickness(MM(0.2))
        z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL)
        z.SetIslandRemovalMode(pcbnew.ISLAND_REMOVAL_MODE_ALWAYS)
        z.SetZoneName("GND fill (inner signal layer)")
        board.Add(z)
    pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pruned = prune()
    if pruned:
        pcbnew.ZONE_FILLER(board).Fill(board.Zones())
    pcbnew.SaveBoard(board_path, board)
    print(f"merged {nw} track segments and {nv} vias; pruned {pruned} unused vias and stubs; the router left {len(left)} open"
          + (": " + "; ".join(left[:12]) if left else ""))


def free_end(t, p):
    """True if no copper of the track's net meets its end point p."""
    net, layer = t.GetNetCode(), t.GetLayer()
    me = t.m_Uuid.AsString()
    for pad in board.GetPads():
        if pad.GetNetCode() == net and pad.IsOnLayer(layer) and pad.HitTest(p):
            return False
    for o in board.GetTracks():
        if o.GetNetCode() != net or o.m_Uuid.AsString() == me:
            continue
        if o.Type() == pcbnew.PCB_VIA_T:
            if (o.GetPosition() - p).EuclideanNorm() <= o.GetWidth(layer) / 2:
                return False
        elif o.GetLayer() == layer and o.HitTest(p):
            return False
    for z in board.Zones():
        if z.GetNetCode() == net and z.IsOnLayer(layer) and z.HitTestFilledArea(layer, p, 0):
            return False
    return True


def open_count():
    board.BuildConnectivity()
    conn = board.GetConnectivity()
    conn.RecalculateRatsnest()
    return conn.GetUnconnectedCount(False)


def prune():
    """Take out what the routing left without a job: vias that meet copper on one layer only (a
    hand-placed dog-bone the router did not need), track stubs that then lead nowhere, and routed
    slivers shorter than their own width (the last grid step of a path that joins another track of
    its net between two cells: it lies inside the copper at both of its ends).  KiCad calls a via dangling
    by the layers of what touches it, not by whether anything depends on it, so each one is taken
    out on its own and put back if a connection opens."""
    n = 0
    base = open_count()
    for _ in range(6):
        conn = board.GetConnectivity()
        cand = []
        for t in board.GetTracks():
            if not conn.TestTrackEndpointDangling(t, False):
                continue
            sliver = t.m_Uuid.AsString() in ROUTED and t.GetLength() <= t.GetWidth()
            if t.Type() == pcbnew.PCB_VIA_T or sliver or free_end(t, t.GetStart()) or free_end(t, t.GetEnd()):
                cand.append(t)
        took = 0
        for t in cand:
            p = t.GetStart()
            what = (f"{'via' if t.Type() == pcbnew.PCB_VIA_T else 'stub'} [{t.GetNetname()}] at ({TOMM(p.x):.3f}, {TOMM(p.y):.3f})"
                    + ("" if t.Type() == pcbnew.PCB_VIA_T else f" on {board.GetLayerName(t.GetLayer())}"))
            board.Remove(t)
            if open_count() > base:
                board.Add(t)
                print(f"  kept {what}: a connection runs through it")
            else:
                print(f"  pruned {what}")
                took += 1
        n += took
        open_count()
        if not took:
            break
    return n


if mode == "export":
    export()
elif mode == "import":
    merge()
else:
    sys.exit(__doc__)
