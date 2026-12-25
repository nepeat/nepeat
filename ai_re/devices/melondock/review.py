"""Check the melondock board. Run inside ai_re#pcb:

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py

Runs ERC, DRC and schematic parity, then compares the netlist and the copper with tables kept in this
file: OCuLink and slot pins, what the cable can reach, pair lengths, ground under the pairs, and the space
the chassis leaves. Passing does not show that the board works.
"""
from collections import Counter, defaultdict
import csv
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
SCHEMATIC, BOARD = ROOT / "melondock.kicad_sch", ROOT / "melondock.kicad_pcb"
RISER_LINK = ROOT.parent / "r640-u2-riser" / "rev-b" / "link.csv"
DO_NOT_FIT = {"R24", "R25"}


def fail(text):
    raise SystemExit(f"FAIL: {text}")


def expect(ok, text):
    if not ok:
        fail(text)


# ---------------------------------------------------------------- KiCad's own checks and netlist

def kicad(directory):
    erc, drc, xml = directory / "erc.json", directory / "drc.json", directory / "net.xml"
    run = lambda *a: subprocess.run(["kicad-cli", *map(str, a)], check=True, stdout=subprocess.DEVNULL)
    run("sch", "erc", "--severity-all", "--format", "json", "-o", erc, SCHEMATIC)
    run("pcb", "drc", "--severity-all", "--schematic-parity", "--refill-zones", "--format", "json", "-o", drc, BOARD)
    run("sch", "export", "netlist", "--format", "kicadxml", "-o", xml, SCHEMATIC)
    counts = {"ERC": sum(len(s["violations"]) for s in json.loads(erc.read_text())["sheets"])}
    report = json.loads(drc.read_text())
    counts |= {"DRC": len(report["violations"]), "unconnected": len(report["unconnected_items"]),
               "schematic parity": len(report["schematic_parity"])}
    print(", ".join(f"{k} {v}" for k, v in counts.items()))
    expect(not any(counts.values()), "KiCad reports problems; open the project and run ERC and DRC")
    tree = ElementTree.parse(xml)
    parts = {}
    for c in tree.iter("comp"):
        fields = {f.get("name"): f.text for f in c.iter("field")}
        parts[c.get("ref")] = {"value": c.findtext("value"), "footprint": c.findtext("footprint", "").split(":")[-1], "dnp": any(p.get("name") == "dnp" for p in c.findall("property")), **fields}
    nodes = [(net.get("name"), n) for net in tree.iter("net") for n in net.findall("node")]
    pins = {(n.get("ref"), n.get("pin")): net for net, n in nodes}
    return parts, pins


# ---------------------------------------------------------------- netlist

def check_pins(pins, ref, names, wanted):
    for name in names.split():
        got = pins.get((ref, name), "")
        expect(got == wanted, f"{ref}.{name} is on {got!r}, expected {wanted!r}")


def check_open(pins, ref, names):
    for name in names.split():
        expect(pins[ref, name].startswith("unconnected-"), f"{ref}.{name} should be open")


def check_inlet(parts, pins, on_net):
    """OCuLink inlet: what each contact is, and everything the cable can reach."""
    # Lanes, against the riser's cable schedule, which came from SFF-9639, SFF-9402 and the CEM slot table.
    with RISER_LINK.open() as source:
        rows = [r for r in csv.DictReader(source) if "_TX" in r["signal"]]
    expect(len(rows) == 16, "riser cable schedule changed")
    guards = {"CARD_TX0": "D20", "CARD_TX1": "D20", "CARD_TX2": "D21", "CARD_TX3": "D21", "HOST_TX0": "D22", "HOST_TX1": "D22", "HOST_TX2": "D23", "HOST_TX3": "D23"}
    for r in rows:
        net, guard = r["signal"], guards[r["signal"][:8]]
        nodes = on_net[net]
        both = {pin for ref, pin in nodes if ref == guard}
        expect(both in ({"1", "10"}, {"2", "9"}, {"4", "7"}, {"5", "6"}), f"{net} does not run straight through {guard}")
        expect(nodes - {(guard, p) for p in both} == {("J1", r["dock_oculink"]), ("J12", r["slot"])}, f"{net} is wrong or has a branch")
    for ref in ("D20", "D21", "D22", "D23"):
        expect(parts[ref]["value"] == "TPD4E02B04", f"{ref} is not the 0.25 pF protection part")
        check_pins(pins, ref, "3 8", "GND")

    # Every other contact is ground, open, or one of four slow signals.
    check_pins(pins, "J1", "A2 A5 A8 A11 A14 A17 A20 B2 B5 B8 B11 B14 B17 B20 SH", "GND")
    check_open(pins, "J1", "A1 A9 A10 A21 B1 B9 B10 B21")
    for pin, net, allowed in (("A12", "HOST_PERST_N", {"D24", "R65", "R32", "TP11"}), ("A13", "HOST_CPRSNT_N", {"R33"}),
                              ("B12", "HOST_CLK_P", {"R24"}), ("B13", "HOST_CLK_N", {"R25"})):
        check_pins(pins, "J1", pin, net)
        reached = {ref for ref, _ in on_net[net]} - {"J1"}
        expect(reached == allowed, f"{net} reaches {sorted(reached)}, expected {sorted(allowed)}")
    check_pins(pins, "R33", "2", "GND")
    check_pins(pins, "D24", "2", "GND")
    expect(parts["R24"]["dnp"] and parts["R25"]["dnp"], "the cable's clock must be off by default")
    expect(not parts["R22"]["dnp"] and not parts["R23"]["dnp"], "the local clock must be on by default")


def check_netlist(parts, pins):
    on_net = defaultdict(set)
    for (ref, pin), net in pins.items():
        on_net[net].add((ref, pin))
    check_inlet(parts, pins, on_net)

    # Slot power, ground and sidebands, from the PCI Express card electromechanical pin table.
    check_pins(pins, "J12", "A2 A3 B1 B2 B3", "+12V_SLOT")
    check_pins(pins, "J12", "A9 A10 B8", "+3V3_SLOT")
    check_pins(pins, "J12", "B10", "+3V3_AUX")
    check_pins(pins, "J12", "A11", "PERST_SLOT_N")
    check_pins(pins, "J12", "A13", "REFCLK_P")
    check_pins(pins, "J12", "A14", "REFCLK_N")
    check_pins(pins, "J12", "A1 A4 A12 A15 A18 A20 A23 A24 A27 A28 A31 A34 B4 B7 B13 B16 B18 B21 B22 B25 B26 B29 B32", "GND")
    check_pins(pins, "J12", "B17 B31 B48 B81", "CARD_PRSNT_N")
    check_open(pins, "J12", "A5 A6 A7 A8 B9 B30 A19 A32 A33 A50")
    unused = [n for n in range(33, 81) for side in "AB" if pins["J12", f"{side}{n}"] not in ("GND", "CARD_PRSNT_N")
              and not pins["J12", f"{side}{n}"].startswith("unconnected-")]
    expect(not unused, f"lanes 4 to 15 are not open at {unused}")

    # EPS polarity: ground on 1 to 4.
    check_pins(pins, "J2", "1 2 3 4", "GND")
    check_pins(pins, "J2", "5 6 7 8", "+12V_IN")

    follow = {ref for ref, _ in on_net["FOLLOW"]}
    expect(follow == {"JP1", "D5"}, "host reset may reach the card only through JP1")
    expect(on_net["HOST_PERST_IN"] == {("R65", "2"), ("U9", "2")}, "U9 must see the cable's reset only through R65")
    check_pins(pins, "U9", "5", "+3V3_AUX")

    # One switch feeds the slot and every converter.
    check_pins(pins, "F1", "1", "+12V_SW")
    check_pins(pins, "F1", "2", "+12V_SLOT")
    check_pins(pins, "Q1", "1 2 3", "+12V_FUSED")
    check_pins(pins, "Q1", "5", "+12V_PROT")
    check_pins(pins, "RS1", "1", "+12V_PROT")
    check_pins(pins, "RS1", "2", "HS_SENSE")
    check_pins(pins, "Q2", "5", "HS_SENSE")
    check_pins(pins, "Q2", "1 2 3", "+12V_SW")
    check_pins(pins, "U2", "2", "+12V_PROT")
    check_pins(pins, "U2", "1", "HS_SENSE")
    for ref in ("U6", "U7"):
        check_pins(pins, ref, "2", "+12V_SW")
    expect({ref for ref, _ in on_net["+12V_IN"]} == {"J2", "F7"}, "something draws from the 12 V input ahead of the fuse F7")
    check_pins(pins, "F7", "2", "+12V_FUSED")
    before = {ref for net in ("+12V_FUSED", "+12V_PROT") for ref, _ in on_net[net]}
    expect(before == {"F7", "D1", "C1", "Q1", "U1", "C3", "C4", "C5", "RS1", "U2", "R1", "R3", "U3", "C8", "R9"},
           f"unexpected load ahead of the switch: {sorted(before)}")

    # While the switch is off, one transistor per rail pulls the slot's 12 V and both 3.3 V rails down.
    for switch, resistor, rail, middle in (("Q3", "R14", "DISCH_A", "DISCH_K"), ("Q6", "R63", "+3V3_SLOT", "DISCH3_S"), ("Q7", "R64", "+3V3_AUX", "DISCH3_A")):
        for ref, pin, net in ((switch, "1", "PWR_OFF"), (switch, "2", "GND"), (switch, "3", middle), (resistor, "1", rail), (resistor, "2", middle)):
            check_pins(pins, ref, pin, net)
    check_pins(pins, "F3", "1", "+12V_SW")
    check_pins(pins, "F3", "2", "DISCH_A")

    # Six fans, a speed signal each, two speed outputs.
    for i in range(6):
        row, ref = "AB"[i // 3], f"J2{i + 1}"
        for pin, net in zip("1234", ("GND", f"+12V_FAN{row}", f"TACH{i + 1}", f"FAN_PWM_{row}")):
            check_pins(pins, ref, pin, net)
    for net, watcher in zip((f"TACH{i}" for i in range(1, 7)), ("U10 7", "U10 9", "U12 1", "U12 9", "U13 1", "U13 9")):
        check_pins(pins, *watcher.split(), net)
    check_pins(pins, "D9", "3", "FAULT_N")
    check_pins(pins, "D10", "3", "FAULT_N")
    check_pins(pins, "Q5", "1", "FAULT_N")

    dnp = {ref for ref, p in parts.items() if p["dnp"]}
    expect(dnp == DO_NOT_FIT, f"unfitted parts are {sorted(dnp)}, expected {sorted(DO_NOT_FIT)}")
    no_number = [r for r, p in parts.items() if not p.get("MPN") and not re.match(r"(TP|H|JP[234]$|#)", r)]
    expect(not no_number, f"no part number on {no_number}")
    print(f"netlist: 16 lane wires run from the inlet through their protection to the slot; besides them the cable reaches only a light, "
          f"a pull-down and two unfitted clock links; {len(parts)} parts, {len(dnp)} unfitted")


# ---------------------------------------------------------------- copper

def parse(text):
    stack, out = [], []
    for token in re.finditer(r'\(|\)|"(?:[^"\\]|\\.)*"|[^\s()]+', text):
        t = token.group()
        if t == "(":
            stack.append(out)
            out = []
        elif t == ")":
            done, out = out, stack.pop()
            out.append(done)
        else:
            out.append(t.strip('"'))
    return out[0]


def every(node, name):
    return [n for n in node if isinstance(n, list) and n and n[0] == name]


def one(node, name):
    found = every(node, name)
    return found[0][1:] if found else None


def numbers(values):
    return [float(v) for v in values]


class Board:
    def __init__(self):
        tree = parse(BOARD.read_text())
        self.tracks = defaultdict(list)
        for s in every(tree, "segment"):
            a, b = numbers(one(s, "start")), numbers(one(s, "end"))
            self.tracks[one(s, "net")[0]].append((one(s, "layer")[0], a, b))
        expect(not every(tree, "arc"), "track arcs are not handled here")
        self.vias = defaultdict(list)
        for v in every(tree, "via"):
            self.vias[one(v, "net")[0]].append(numbers(one(v, "at")))
        self.edges = [e for kind in ("gr_line", "gr_arc") for e in every(tree, kind) if one(e, "layer") == ["Edge.Cuts"]]
        self.planes = defaultdict(list)
        for z in every(tree, "zone"):
            for f in every(z, "filled_polygon"):
                points = [numbers(p[1:]) for p in every(every(f, "pts")[0], "xy")]
                self.planes[one(f, "layer")[0], (one(z, "net") or [""])[0]].append(points)
        self.places, self.areas, self.pads, self.back, self.holes = {}, {}, {}, set(), {}
        for f in every(tree, "footprint"):
            ref = next(p[2] for p in every(f, "property") if p[1] == "Reference")
            x, y, *turn = numbers(one(f, "at"))
            angle = math.radians(turn[0] if turn else 0)
            def spot(p, x=x, y=y, c=math.cos(angle), s=math.sin(angle)):
                return x + p[0] * c + p[1] * s, y - p[0] * s + p[1] * c
            corners = []
            for kind in ("fp_line", "fp_rect", "fp_circle", "fp_poly", "fp_arc"):
                for g in every(f, kind):
                    if one(g, "layer") not in (["F.CrtYd"], ["B.CrtYd"]):
                        continue
                    if kind == "fp_circle":
                        c, e = numbers(one(g, "center")), numbers(one(g, "end"))
                        r = math.dist(c, e)
                        corners += [(c[0] + i * r, c[1] + j * r) for i in (-1, 1) for j in (-1, 1)]
                    elif kind == "fp_poly":
                        corners += [numbers(p[1:]) for p in every(every(g, "pts")[0], "xy")]
                    else:
                        corners += [numbers(one(g, "start")), numbers(one(g, "end"))]
            self.places[ref] = (x, y, turn[0] if turn else 0)
            if one(f, "layer") == ["B.Cu"]:
                self.back.add(ref)
            self.holes[ref] = [float(one(p, "drill")[0]) for p in every(f, "pad") if p[2] == "np_thru_hole"]
            pads = []
            for pad in every(f, "pad"):
                if pad[2] == "np_thru_hole":
                    continue
                px, py, *turned = numbers(one(pad, "at"))
                w, h = numbers(one(pad, "size"))
                if round(((turned[0] if turned else 0) - self.places[ref][2]) / 90) % 2:
                    w, h = h, w
                pads += [spot((px + i * w / 2, py + j * h / 2)) for i in (-1, 1) for j in (-1, 1)]
            if pads:
                xs, ys = zip(*pads)
                self.pads[ref] = (min(xs), min(ys), max(xs), max(ys))
            if corners:
                xs, ys = zip(*map(spot, corners))
                self.areas[ref] = (min(xs), min(ys), max(xs), max(ys))


def inside(x, y, polygon):
    hit = False
    x1, y1 = polygon[-1]
    for x2, y2 in polygon:
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            hit = not hit
        x1, y1 = x2, y2
    return hit


def check_pairs(board):
    pairs = {name: (name + "_{}",) for name in (*(f"{side}_TX{i}" for side in ("HOST", "CARD") for i in range(4)), "REFCLK", "CLK_LOCAL", "HOST_CLK")}
    under = {"F.Cu": "In1.Cu", "B.Cu": "In4.Cu"}
    # Within 0.5 mm of a wire's own via the plane has to be open, so those points do not count.
    hop = dict.fromkeys("PN", 0)
    print("pair        length mm   P/N difference   vias P/N   over ground %")
    for pair, nets in pairs.items():
        lengths, over, total = [], 0, 0
        for sign in "PN":
            tracks = [t for net in nets for t in board.tracks[net.format(sign)]]
            lengths.append(sum(math.dist(a, b) for _, a, b in tracks))
            for layer, a, b in tracks:
                if (pair, layer) == ("HOST_CLK", "In3.Cu"):      # the unfitted clock passes below two lanes
                    hop[sign] += math.dist(a, b)
                    continue
                expect(layer in under, f"{pair} runs on {layer}")
                n = max(1, math.ceil(math.dist(a, b) / 0.5))
                for i in range(n):
                    x, y = (a[k] + (i + 0.5) / n * (b[k] - a[k]) for k in (0, 1))
                    if any(math.dist((x, y), v) < 0.5 for net in nets for v in board.vias[net.format(sign)]):
                        continue
                    total += 1
                    over += any(inside(x, y, p) for p in board.planes[under[layer], "GND"])
        vias = [sum(len(board.vias[net.format(sign)]) for net in nets) for sign in "PN"]
        delta, share = abs(lengths[0] - lengths[1]), 100 * over / total
        print(f"{pair:10} {max(lengths):10.2f} {delta:16.3f} {vias[0]:>8}/{vias[1]} {share:14.1f}")
        expect(delta <= 0.12, f"{pair} legs differ by {delta:.3f} mm")
        expect(vias[0] == vias[1], f"{pair} legs have different via counts")
        expect(share >= 95, f"{pair} runs off its ground plane")
    expect(max(hop.values()) <= 7, f"the cable's clock runs {hop} mm on an inner layer")


# ---------------------------------------------------------------- space left by the chassis, chassis-interface.md 1.0 and its two limits for the card

HEIGHT = {"J1": 3.92, "J2": 14, "J12": 9.45, "J9": 9.8, "C14": 10.5, "C15": 10.5, **{r: 17 for r in ("J7", "J8", "J10", "J11")},
          "JP1": 8.6, **{f"J2{i}": 16 for i in range(1, 7)}}
OTHERS = 4.0          # the converter inductors; everything else is lower
ZONES = [("J2 plug", (118, 23, 146, 44), 0, {"J2"}), ("12 V wires", (75, 23, 118, 44), 6, set()),
         ("inlet, air and a finger on the latch", (0, 33, 12, 51), 4, set()), ("button and lights", (0, 56, 20, 80), 8, set()),
         ("button pocket", (0, 56, 1, 76), 6.5, set()), ("card bracket", (0, 0, 7, 24), 20, set()),
         ("card, first tab", (0, 0, 15.5, 5.2), 2.8, set()), ("card, second tab", (29, 0, 40.5, 5.2), 2.8, {"J12"}),      # J12's body starts at 40.5
         ("temperature sensor", (0, 14, 16, 25), 18.5, set()), ("parts on the board in general", (0, 0, 168, 80), 25, set()),
         *((f"front lug at {y}", (0, y - 4.5, 8.9, y + 4.5), 0, set()) for y in (28.5, 55, 75.8))]
PLACES = {"J1": (0, 42, 90), "J2": (159.9, 39.8, 90), "J12": (43.5, 14.05, 0), "C14": (15.7, 11.2, None), "C15": (15.7, 22.5, None),
          **{f"J2{i + 1}": ((147.2, 158.5)[i // 3], (68.4, 61.2, 54.0)[i % 3], None) for i in range(6)}}
HOLES = ((4.2, 4.2), (35.5, 4.2), (152, 46.4), (89.5, 76), (4.2, 75.8), (163.8, 75.8), (4.2, 28.5), (4.2, 55))


def touches(area, zone):
    return area[0] < zone[2] and area[2] > zone[0] and area[1] < zone[3] and area[3] > zone[1]


def check_space(board, parts):
    points = [numbers(one(e, k)) for e in board.edges for k in ("start", "end")]
    xs, ys = zip(*points)
    expect((min(xs), min(ys), max(xs), max(ys)) == (0, 0, 168, 80), "outline is not 168 x 80 mm")
    expect(all(min(x, 168 - x) <= 1 or min(y, 80 - y) <= 1 for x, y in points), "the outline is not a plain rectangle")
    for ref, (x, y, turn) in PLACES.items():
        px, py, a = board.places[ref]
        expect((px, py) == (x, y) and turn in (None, a % 360), f"{ref} is at {(px, py, a)}, expected {(x, y, turn)}")
    for i, at in enumerate(HOLES, 1):
        expect(board.places.get(f"H{i}", ())[:2] == at, f"H{i} is missing or moved")
        expect(board.holes[f"H{i}"] == [3.2], f"H{i} has no 3.2 mm hole")
    top = {ref: area for ref, area in board.areas.items() if ref[0] != "H" and ref not in board.back and not parts.get(ref, {}).get("dnp")}
    for name, zone, limit, allowed in ZONES:
        for ref, area in top.items():
            if ref not in allowed and touches(area, zone) and HEIGHT.get(ref, OTHERS) > limit:
                fail(f"{ref} ({HEIGHT.get(ref, OTHERS)} mm) is in the {name} space, limit {limit} mm")
    tall_behind = {ref for ref in board.back if parts.get(ref, {}).get("footprint", "").startswith(("CP_", "L_Changjiang", "PinHeader"))}
    expect(not tall_behind, f"tall parts on the back: {sorted(tall_behind)}")
    print(f"space: outline, {len(PLACES)} fixed parts, {len(HOLES)} drilled screw holes and {len(ZONES)} height limits agree with "
          f"chassis-interface.md 1.0 and the card's tabs; {len(board.back)} small parts on the back")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        parts, pins = kicad(Path(temp))
    check_netlist(parts, pins)
    board = Board()
    check_pairs(board)
    check_space(board, parts)
    print(f"tracks {sum(map(len, board.tracks.values()))}, vias {sum(map(len, board.vias.values()))}, "
          f"footprints by kind {dict(Counter(re.match('[A-Z]+', r).group() for r in board.places))}")
