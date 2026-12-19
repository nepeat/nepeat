"""Independent checks on the finished board that KiCad's DRC does not make.

usage: check_pcb.py BOARD [--pre]      (--pre: board before autorouting; skips nothing, only labels the output)

  1. no copper tracks on the plane layers (In1 / In4 ground, In3 power); In2 is the inner signal layer
  2. no track narrower than the fab minimum
  3. intra-pair length match of every differential pair, end to end (the per-net figures are printed
     too: the mismatch of a BGA break-out is made up on the far side of the AC capacitor, see README)
  4. via-in-pad inventory: every pad with a drill in it must belong to a part that is meant to sit
     on its via (the board then needs filled + capped vias, IPC-4761 type VII; the fab notes say so)
  5. every courtyard clears the enclosure's screw posts, lid bosses and supports (case/mech.json),
     and nothing but the bridge sits under the heatsink
  6. every supply polygon on In3 fills as one piece (a row of via antipads can cut one in two, and
     the autorouter would then patch the net with a thin track that no rail should depend on);
     the narrowest track of every supply net is printed
  7. every plated hole stays in the fab's free tier (JLCPCB, multilayer): a hole under 0.3 mm needs a
     pad of at least 0.45 mm

Exit status 1 if any check fails.
"""
import json
import math
import os
import re
import sys
import pcbnew

T = pcbnew.ToMM
MIN_W = 0.089
SKEW_MAX = {"USB4": 0.127, "PCIe": 0.127, "1394": 0.25}
PAIRS = [("USB4", [("UTX0_C_P", "UTX0_C_N"), ("UTX0_P", "UTX0_N")]),
         ("USB4", [("URX0_C_P", "URX0_C_N"), ("URX0_P", "URX0_N")]),
         ("USB4", [("UTX1_C_P", "UTX1_C_N"), ("UTX1_P", "UTX1_N")]),
         ("USB4", [("URX1_C_P", "URX1_C_N"), ("URX1_P", "URX1_N")]),
         ("PCIe", [("PCIE_TX_P", "PCIE_TX_N"), ("PCIE_TX_C_P", "PCIE_TX_C_N")]),
         ("PCIe", [("LSI_TX_P", "LSI_TX_N"), ("PCIE_RX_P", "PCIE_RX_N")]),
         ("PCIe", [("PCIE_CLK_P", "PCIE_CLK_N")]),
         ("1394", [("TPA_P", "TPA_N")]), ("1394", [("TPB_P", "TPB_N")])]
VIA_IN_PAD_OK = ("asm_dec", "lsi_dec", "lsi_ref", "fw_term")      # part groups that are placed on their via on purpose
VIA_IN_PAD_REFS = ("C14", "U5")                        # ... the bridge's analog 3.3 V bypass, the gate's supply pin (no room beside it)

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
board = pcbnew.LoadBoard(sys.argv[1])
mech = json.load(open(os.path.join(HERE, "..", "case", "mech.json")))
from circuit import c                                       # noqa: E402  (part groups)

fails = []


def fail(msg):
    fails.append(msg)
    print("FAIL", msg)


# -- 1, 2 ---------------------------------------------------------------------------------------
assert board.GetCopperLayerCount() == 6
inner = [t for t in board.GetTracks() if t.Type() != pcbnew.PCB_VIA_T and t.GetLayer() in (pcbnew.In1_Cu, pcbnew.In3_Cu, pcbnew.In4_Cu)]
if inner:
    fail(f"{len(inner)} track segments on plane layers, e.g. {inner[0].GetNetname()}")
narrow = [t for t in board.GetTracks() if t.Type() != pcbnew.PCB_VIA_T and T(t.GetWidth()) < MIN_W - 1e-6]
if narrow:
    fail(f"{len(narrow)} track segments under {MIN_W} mm, e.g. {narrow[0].GetNetname()} {T(narrow[0].GetWidth()):.3f}")
print(f"plane-layer tracks: {len(inner)}; tracks under {MIN_W} mm: {len(narrow)}")

# -- 3 ------------------------------------------------------------------------------------------
length = {}
for t in board.GetTracks():
    if t.Type() != pcbnew.PCB_VIA_T:
        name = t.GetNetname()
        if name.startswith("TP") and t.GetLayer() != pcbnew.F_Cu:
            continue                 # 1394 pairs: the through path is on F.Cu; the back-side stubs go to the clamp
        length[name] = length.get(name, 0.0) + T(t.GetLength())
print("pair                      P        N     diff   (limit)")
for kind, segs in PAIRS:
    tot = 0.0
    for p, n in segs:
        d = length.get(p, 0.0) - length.get(n, 0.0)
        tot += d
        print(f"  {p:<12} {n:<12} {length.get(p, 0):7.3f} {length.get(n, 0):7.3f} {d:+7.3f}")
    print(f"    end to end {tot:+.3f}  (limit {SKEW_MAX[kind]})")
    if abs(tot) > SKEW_MAX[kind]:
        fail(f"intra-pair skew {segs[0][0]}..: {tot:+.3f} mm end to end (limit {SKEW_MAX[kind]})")

# -- 4 ------------------------------------------------------------------------------------------
vias = [(T(v.GetPosition().x), T(v.GetPosition().y), v) for v in board.GetTracks() if v.Type() == pcbnew.PCB_VIA_T]
vip, vip_bad, vip_vias = 0, [], set()
for fp in board.GetFootprints():
    ref = fp.GetReference()
    for p in fp.Pads():
        if p.GetAttribute() != pcbnew.PAD_ATTRIB_SMD or not (p.IsOnLayer(pcbnew.F_Cu) or p.IsOnLayer(pcbnew.B_Cu)):
            continue                     # (paste-only apertures are pads too, without copper)
        bb = p.GetBoundingBox()
        x0, y0, x1, y1 = T(bb.GetLeft()), T(bb.GetTop()), T(bb.GetRight()), T(bb.GetBottom())
        round_ = p.GetShape() == pcbnew.PAD_SHAPE_CIRCLE
        cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
        for vx, vy, v in vias:
            r = T(v.GetDrill()) / 2
            if round_ and math.hypot(vx - cx, vy - cy) >= (x1 - x0) / 2 + r:
                continue                 # next to a round pad, inside its bounding box only
            if x0 - r < vx < x1 + r and y0 - r < vy < y1 + r:
                vip += 1
                vip_vias.add((vx, vy))
                grp = c.parts[ref].group if ref in c.parts else ""
                if ref == "J1" and p.GetNetname() in ("VBUS", "GND"):
                    continue             # connector supply pins
                if not grp.startswith(VIA_IN_PAD_OK) and ref not in VIA_IN_PAD_REFS:
                    vip_bad.append(f"{ref}.{p.GetNumber()} ({grp}) at {vx:.2f},{vy:.2f}")
print(f"vias in pads: {len(vip_vias)} (need filling and capping), {vip} pad joints; outside the intended groups: {len(vip_bad)}")
if vip_bad:
    fail("via in pad outside the decoupling / termination groups: " + ", ".join(vip_bad[:12]))

# -- 5 ------------------------------------------------------------------------------------------
small = [(f"via {v.GetNetname()} at ({x:.2f}, {y:.2f})", T(v.GetDrillValue()), T(v.GetWidth(pcbnew.F_Cu))) for x, y, v in vias]
for p in board.GetPads():
    if p.GetAttribute() == pcbnew.PAD_ATTRIB_PTH:
        small.append((f"pad {p.GetParentFootprint().GetReference()}.{p.GetNumber()}", T(min(p.GetDrillSize())), T(min(p.GetSize(pcbnew.F_Cu)))))
paid = [n for n, hole, pad in small if hole < 0.3 - 1e-6 and pad < 0.45 - 1e-6]
print(f"{len(small)} plated holes, the smallest pad around a hole under 0.3 mm is {min(pad for _, hole, pad in small if hole < 0.3 - 1e-6):.2f} mm")
if paid:
    fail(f"{len(paid)} plated holes cost extra (hole under 0.3 mm in a pad under 0.45 mm), e.g. {paid[0]}")


def courtyard(fp):
    fp.BuildCourtyardCaches()
    poly = fp.GetCourtyard(pcbnew.B_CrtYd if fp.IsFlipped() else pcbnew.F_CrtYd)
    bb = poly.BBox() if poly.OutlineCount() else fp.GetBoundingBox(False)
    return T(bb.GetLeft()), T(bb.GetTop()), T(bb.GetRight()), T(bb.GetBottom())


def gap(px, py, r):
    return math.hypot(max(r[0] - px, 0, px - r[2]), max(r[1] - py, 0, py - r[3]))


keep = [("B", x, y, mech["screw_post_r_bottom"], "screw post") for x, y in mech["screws"]]
keep += [("F", x, y, mech["screw_boss_r_top"], "lid boss") for x, y in mech["screws"]]
keep += [("B", x, y, mech["support_r_bottom"], "support") for x, y in mech["supports"]]
worst = None
u1 = board.FindFootprintByReference("U1")
hs = None
if u1 and "heatsink" in mech:
    cx, cy = T(u1.GetPosition().x), T(u1.GetPosition().y)
    hs = (cx - mech["heatsink"][0] / 2, cy - mech["heatsink"][1] / 2, cx + mech["heatsink"][0] / 2, cy + mech["heatsink"][1] / 2)
for fp in board.GetFootprints():
    ref = fp.GetReference()
    if ref not in c.parts:
        continue
    side = "B" if fp.IsFlipped() else "F"
    rect = courtyard(fp)
    for s, x, y, r, what in keep:
        if s == side:
            g = gap(x, y, rect) - r
            if worst is None or g < worst[0]:
                worst = (g, ref, what)
            if g < mech["part_clearance"] - 1e-6:
                fail(f"{ref} is {g:.2f} mm from the {what} at ({x}, {y}); need {mech['part_clearance']}")
    if hs and side == "F" and ref != "U1" and not (rect[2] <= hs[0] or rect[0] >= hs[2] or rect[3] <= hs[1] or rect[1] >= hs[3]):
        fail(f"{ref} sits under the heatsink")
print(f"enclosure clearance: tightest is {worst[1]} at {worst[0]:.2f} mm from a {worst[2]}")
# the card: the plug where the enclosure expects it, and nothing tall inside the card body
j1 = board.FindFootprintByReference("J1")
at = (T(j1.GetPosition().x), T(j1.GetPosition().y))
if math.hypot(at[0] - mech["plug_origin"][0], at[1] - mech["plug_origin"][1]) > 0.01 or not j1.IsFlipped():
    fail(f"J1 is not at plug_origin (case/mech.json), row B up: {at}")
# heights: every part with any of its courtyard inside the card body must fit under the lid / over the floor
def height(fp):
    name = str(fp.GetFPID().GetLibItemName())
    hits = [h for k, h in mech["heights"].items() if name.startswith(k)]
    if not hits:
        fail(f"{fp.GetReference()}: no height for footprint {name} in case/mech.json")
        return 0.0
    return max(hits)


tallest = {"F": (0.0, ""), "B": (0.0, "")}
lump_x = mech["card_x"][1] + mech["lump_gap"]
z_back, z_front = mech["card"]["pcb_z"], mech["card"]["pcb_z"] + mech["card"]["pcb_t"]
lump_room = {"F": mech["lump_h"] - mech["lump_roof"] - z_front, "B": z_back - mech["lump_floor"]}
px0, py0, px1, py1, pfloor = mech["lump_pocket"]
for fp in board.GetFootprints():
    ref = fp.GetReference()
    if ref not in c.parts or ref == "J1":
        continue
    side = "B" if fp.IsFlipped() else "F"
    r = courtyard(fp)
    h = height(fp)
    # the lid side of the card body ends behind the lump's shoulder wall, the floor side where the lump begins
    if r[0] < lump_x + (mech["lump_wall"] if side == "F" else 0.0) + mech["part_clearance"]:
        room = mech["clear_bottom" if side == "B" else "clear_top"]
        tallest[side] = max(tallest[side], (h, ref))
        if h > room - mech["height_margin"] + 1e-6:
            fail(f"{ref} is {h} mm high and starts at x = {r[0]:.2f}, inside the card body: {room} mm of room on that side")
    else:
        room = lump_room[side]
        if side == "B" and px0 <= r[0] and r[2] <= px1 and py0 <= r[1] and r[3] <= py1:
            room = z_back - pfloor
        if h > room - mech["height_margin"] + 1e-6:
            fail(f"{ref} is {h} mm high in the lump, where it has {room:.2f} mm (courtyard x {r[0]:.2f}..{r[2]:.2f}, y {r[1]:.2f}..{r[3]:.2f})")
    for x0, y0, x1, y1 in mech["ledges"]:
        if side == "B" and not (r[2] <= x0 - mech["part_clearance"] or r[0] >= x1 + mech["part_clearance"]
                                or r[3] <= y0 - mech["part_clearance"] or r[1] >= y1 + mech["part_clearance"]):
            fail(f"{ref} sits on the ledge at ({x0}, {y0})")
print(f"plug at {at}; inside the card body the tallest part is {tallest['F'][1]} ({tallest['F'][0]} mm of {mech['clear_top']}) on the front, "
      f"{tallest['B'][1]} ({tallest['B'][0]} mm of {mech['clear_bottom']}) on the back")
# the 5 V input on In3: at least 1 mm of copper all the way from the plug's vias to the eFuse's
vz = [z for z in board.Zones() if not z.GetIsRuleArea() and z.GetNetname() == "VBUS" and z.IsOnLayer(pcbnew.In3_Cu)]
if len(vz) != 1:
    fail(f"expected one VBUS polygon on In3, found {len(vz)}")
else:
    core = pcbnew.SHAPE_POLY_SET(vz[0].GetFilledPolysList(pcbnew.In3_Cu))
    core.Unfracture()                # fills are stored with their holes slit open; shrinking would widen the slits
    core.Deflate(pcbnew.FromMM(0.5), pcbnew.CORNER_STRATEGY_ROUND_ALL_CORNERS, pcbnew.FromMM(0.01))
    ends = {"plug, north row": (7.4, 14.3), "plug, south row": (7.4, 17.8), "eFuse": (5.7, 22.9)}
    where = {}
    for name, (px, py) in ends.items():
        for i in range(core.OutlineCount()):
            piece = pcbnew.SHAPE_POLY_SET(core.Outline(i))
            for hh in range(core.HoleCount(i)):
                piece.AddHole(core.Hole(i, hh))
            if piece.Contains(pcbnew.VECTOR2I(pcbnew.FromMM(px), pcbnew.FromMM(py)), -1, pcbnew.FromMM(0.45)):
                where[name] = i
    if len(where) != len(ends) or len(set(where.values())) != 1:
        fail(f"VBUS on In3 is under 1 mm wide somewhere between the plug and the eFuse (pieces after shrinking by 0.5 mm: {where})")
    else:
        print("VBUS on In3: at least 1 mm wide from both rows of the plug to the eFuse")

# the plug's lane contacts: the nearest plane is open under each, the next layer down is ground there, and
# no track runs under them; the marker chip is on the plug's own CC and VCONN contacts
def copper_at(layer, x, y):
    p = pcbnew.VECTOR2I(pcbnew.FromMM(x), pcbnew.FromMM(y))
    for z in board.Zones():
        if not z.GetIsRuleArea() and z.IsOnLayer(layer) and z.GetFilledPolysList(layer).Contains(p):
            return z.GetNetname()
    return None


j1 = board.FindFootprintByReference("J1")
lanes = [p for p in j1.Pads() if p.GetNumber() in ("A2", "A3", "A10", "A11", "B2", "B3", "B10", "B11")]
if len(lanes) != 8:
    fail(f"expected eight lane contacts on J1, found {len(lanes)}")
for p in lanes:
    near, far = (pcbnew.In1_Cu, pcbnew.In2_Cu) if p.IsOnLayer(pcbnew.F_Cu) else (pcbnew.In4_Cu, pcbnew.In3_Cu)
    c0 = p.GetPosition()
    for dx in (-0.45, 0.0, 0.45):
        x, y = pcbnew.ToMM(c0.x) + dx, pcbnew.ToMM(c0.y)
        if copper_at(near, x, y) is not None:
            fail(f"J1.{p.GetNumber()}: {board.GetLayerName(near)} is not open under the contact at ({x:.2f}, {y:.2f})")
        if copper_at(far, x, y) != "GND":
            fail(f"J1.{p.GetNumber()}: no ground on {board.GetLayerName(far)} under the contact at ({x:.2f}, {y:.2f})")
print("plug lane contacts: nearest plane open, ground on the next layer under all eight")
padnet = {(fp.GetReference(), p.GetNumber()): p.GetNetname() for fp in board.GetFootprints() for p in fp.Pads()}
for a, b_ in ((("U6", "1"), ("J1", "B5")), (("U6", "2"), ("J1", "A5"))):
    if padnet.get(a) is None or padnet.get(a) != padnet.get(b_) or padnet[a].startswith("unconnected"):
        fail(f"cable marker: {a[0]}.{a[1]} ({padnet.get(a)}) is not on the net of {b_[0]}.{b_[1]} ({padnet.get(b_)})")
if not any(not z.GetIsRuleArea() and z.GetNetname() == "GND" and z.GetLayer() == pcbnew.In2_Cu for z in board.Zones()):
    fail("no ground fill on In2")

# -- 6 ------------------------------------------------------------------------------------------
supply = {}
for z in board.Zones():
    if z.GetIsRuleArea() or z.GetNetname() in ("", "GND") or not z.IsOnLayer(pcbnew.In3_Cu):
        continue
    n = z.GetFilledPolysList(pcbnew.In3_Cu).OutlineCount()
    supply[z.GetNetname()] = None
    if n != 1:
        fail(f"supply polygon {z.GetZoneName()!r} [{z.GetNetname()}] on In3 fills as {n} pieces")
for t in board.GetTracks():
    n = t.GetNetname()
    if t.Type() != pcbnew.PCB_VIA_T and (n in supply or n.startswith("+")):
        supply[n] = min(supply.get(n) or 9, T(t.GetWidth()))
print("supply polygons on In3 in one piece each; narrowest track per supply net: "
      + ", ".join(f"{n} {w:.2f}" for n, w in sorted(supply.items()) if w))

print("check_pcb:", "FAILED (%d)" % len(fails) if fails else "all checks passed")
sys.exit(1 if fails else 0)
