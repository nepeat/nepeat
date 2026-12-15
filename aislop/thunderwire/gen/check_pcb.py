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
VIA_IN_PAD_REFS = ("C14",)                             # ... and the bridge's analog 3.3 V bypass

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
vip, vip_bad = 0, []
for fp in board.GetFootprints():
    ref = fp.GetReference()
    for p in fp.Pads():
        if p.GetAttribute() != pcbnew.PAD_ATTRIB_SMD:
            continue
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
                grp = c.parts[ref].group if ref in c.parts else ""
                if ref == "J1" and p.GetNetname() in ("VBUS", "GND"):
                    continue             # connector supply pins
                if not grp.startswith(VIA_IN_PAD_OK) and ref not in VIA_IN_PAD_REFS:
                    vip_bad.append(f"{ref}.{p.GetNumber()} ({grp}) at {vx:.2f},{vy:.2f}")
print(f"via-in-pad joints: {vip} (need filled + capped vias); outside the intended groups: {len(vip_bad)}")
if vip_bad:
    fail("via in pad outside the decoupling / termination groups: " + ", ".join(vip_bad[:12]))

# -- 5 ------------------------------------------------------------------------------------------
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
if u1:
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
for ref, key, rot in (("D21", "led_usb", 90.0), ("D24", "led_fw", 0.0)):
    fp = board.FindFootprintByReference(ref)
    at = (T(fp.GetPosition().x), T(fp.GetPosition().y)) if fp else None
    if not fp or math.hypot(at[0] - mech[key][0], at[1] - mech[key][1]) > 0.01 or abs(fp.GetOrientationDegrees() - rot) > 0.1:
        fail(f"{ref} is not where the enclosure has its light opening ({key} in case/mech.json): {at}")
print("status LEDs: D21 and D24 sit at the enclosure's light openings")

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
