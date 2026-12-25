"""Check the melondock board. Run inside ai_re#pcb:

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py

Runs ERC, DRC and schematic parity, then compares the netlist and the copper with tables kept in this
file: slot and OCuLink pin maps, what may cross between the laptop side and the card side, pair lengths,
ground under the pairs, and the space the chassis leaves. Passing does not show that the board works.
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
RISER_LINK = ROOT.parent / "r640-u2-riser" / "rev-b" / "link.csv"
SCHEMATIC, BOARD = ROOT / "melondock.kicad_sch", ROOT / "melondock.kicad_pcb"
DO_NOT_FIT = {"R24", "R25", "F6", "D4", "J4", "J3", "F2"}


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
        parts[c.get("ref")] = {"value": c.findtext("value"), "dnp": any(p.get("name") == "dnp" for p in c.findall("property")), **fields}
    pins = {(n.get("ref"), n.get("pin")): net.get("name") for net in tree.iter("net") for n in net.findall("node")}
    return parts, pins


# ---------------------------------------------------------------- netlist

def check_pins(pins, ref, names, wanted):
    for name in names.split():
        got = pins.get((ref, name), "")
        expect(got == wanted, f"{ref}.{name} is on {got!r}, expected {wanted!r}")


def check_open(pins, ref, names):
    for name in names.split():
        expect(pins[ref, name].startswith("unconnected-"), f"{ref}.{name} should be open")


def check_netlist(parts, pins):
    on_net = defaultdict(set)
    for (ref, pin), net in pins.items():
        on_net[net].add((ref, pin))

    # Lanes, against the riser's cable schedule, which came from SFF-9639, SFF-9402 and the CEM slot table.
    with RISER_LINK.open() as source:
        rows = [r for r in csv.DictReader(source) if "_TX" in r["signal"]]
    expect(len(rows) == 16, "riser cable schedule changed")
    for r in rows:
        check_pins(pins, "J1", r["dock_oculink"], r["signal"])
        check_pins(pins, "J12", r["slot"], r["signal"])
        expect(on_net[r["signal"]] == {("J1", r["dock_oculink"]), ("J12", r["slot"])}, f"{r['signal']} has a branch")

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

    # EPS input and PCIe output have opposite polarity.
    check_pins(pins, "J2", "1 2 3 4", "GND")
    check_pins(pins, "J2", "5 6 7 8", "+12V_IN")
    check_pins(pins, "J3", "1 2 3", "+12V_AUX")
    check_pins(pins, "J3", "4 5 6 7 8", "GND")

    # What the laptop side can reach. Every other J1 pin is a data pair, ground, or open.
    check_pins(pins, "J1", "A2 A5 A8 A11 A14 A17 A20 B2 B5 B8 B11 B14 B17 B20 SH", "GND")
    check_open(pins, "J1", "A1 A9 A10 A21 B1 B9 B10 B21")
    for pin, net, allowed in (("A12", "HOST_PERST_N", {"U9", "R32", "TP11"}), ("A13", "HOST_CPRSNT_N", {"R33"}),
                              ("B12", "HOST_CLK_P", {"R24"}), ("B13", "HOST_CLK_N", {"R25"})):
        check_pins(pins, "J1", pin, net)
        reached = {ref for ref, _ in on_net[net]} - {"J1"}
        expect(reached == allowed, f"{net} reaches {sorted(reached)}, expected {sorted(allowed)}")
    expect(parts["R24"]["dnp"] and parts["R25"]["dnp"], "the host clock must be off by default")
    expect(not parts["R22"]["dnp"] and not parts["R23"]["dnp"], "the local clock must be on by default")
    follow = {ref for ref, _ in on_net["FOLLOW"]}
    expect(follow == {"JP1", "D5"}, "host reset may reach the card only through JP1")
    check_pins(pins, "U9", "2", "HOST_PERST_N")
    check_pins(pins, "U9", "5", "+3V3_AUX")

    # One switch feeds the slot, the 8-pin output and every converter. F1 opening would leave J3 live, so J3 and F2 stay off.
    for ref, pin_in, net_out in (("F1", "1", "+12V_SLOT"), ("F2", "1", "+12V_AUX")):
        check_pins(pins, ref, pin_in, "+12V_SW")
        check_pins(pins, ref, "2", net_out)
    check_pins(pins, "Q1", "1 2 3", "+12V_IN")
    check_pins(pins, "Q1", "5", "+12V_PROT")
    check_pins(pins, "RS1", "1", "+12V_PROT")
    check_pins(pins, "RS1", "2", "HS_SENSE")
    check_pins(pins, "Q2", "5", "HS_SENSE")
    check_pins(pins, "Q2", "1 2 3", "+12V_SW")
    check_pins(pins, "U2", "2", "+12V_PROT")
    check_pins(pins, "U2", "1", "HS_SENSE")
    for ref in ("U6", "U7"):
        check_pins(pins, ref, "2", "+12V_SW")
    before = {ref for net in ("+12V_IN", "+12V_PROT") for ref, _ in on_net[net]}
    expect(before == {"J2", "D1", "C1", "Q1", "U1", "C3", "C4", "C5", "RS1", "U2", "R1", "R3", "U3", "C8", "R9"},
           f"unexpected load ahead of the switch: {sorted(before)}")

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
    print(f"netlist: 16 lane ends match the riser map; laptop side reaches only U9, R32, R33 and the two unfitted clock links; "
          f"{len(parts)} parts, {len(dnp)} unfitted")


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
        self.places, self.areas, self.pads = {}, {}, {}
        for f in every(tree, "footprint"):
            ref = next(p[2] for p in every(f, "property") if p[1] == "Reference")
            x, y, *turn = numbers(one(f, "at"))
            angle = math.radians(turn[0] if turn else 0)
            def spot(p, x=x, y=y, c=math.cos(angle), s=math.sin(angle)):
                return x + p[0] * c + p[1] * s, y - p[0] * s + p[1] * c
            corners = []
            for kind in ("fp_line", "fp_rect", "fp_circle", "fp_poly", "fp_arc"):
                for g in every(f, kind):
                    if one(g, "layer") != ["F.CrtYd"]:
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
    pairs = [f"{side}_TX{i}" for side in ("CARD", "HOST") for i in range(4)] + ["REFCLK", "CLK_LOCAL", "HOST_CLK"]
    under = {"F.Cu": "In1.Cu", "B.Cu": "In4.Cu"}
    print("pair        length mm   P/N difference   vias P/N   over ground %")
    for pair in pairs:
        lengths, over, total = [], 0, 0
        for sign in "PN":
            net = f"{pair}_{sign}"
            lengths.append(sum(math.dist(a, b) for _, a, b in board.tracks[net]))
            for layer, a, b in board.tracks[net]:
                if layer not in under:
                    continue
                n = max(1, math.ceil(math.dist(a, b) / 0.5))
                for i in range(n):
                    x, y = (a[k] + (i + 0.5) / n * (b[k] - a[k]) for k in (0, 1))
                    total += 1
                    over += any(inside(x, y, p) for p in board.planes[under[layer], "GND"])
        vias = [len(board.vias[f"{pair}_{sign}"]) for sign in "PN"]
        delta, share = abs(lengths[0] - lengths[1]), 100 * over / total
        print(f"{pair:10} {max(lengths):10.2f} {delta:16.3f} {vias[0]:>8}/{vias[1]} {share:14.1f}")
        expect(delta <= 0.12, f"{pair} legs differ by {delta:.3f} mm")
        expect(vias[0] == vias[1], f"{pair} legs have different via counts")
        expect(share >= 95, f"{pair} runs off its ground plane")


# ---------------------------------------------------------------- space left by the chassis, chassis-interface.md 0.6

HEIGHT = {"J2": 14, "J3": 14, "J4": 14, "J1": 9.8, "J12": 9.45, "J9": 9.8, "C14": 10.5, "C15": 10.5,
          **{r: 17 for r in ("J7", "J8", "J10", "J11")}, "JP1": 8.6, **{f"J2{i}": 16 for i in range(1, 7)}}
OTHERS = 4.0
ZONES = [("J2 plug", (118, 23, 146, 44), 0, {"J2"}), ("12 V wires", (75, 23, 118, 44), 6, set()),
         ("cable loop", (130, 45, 168, 80), 10, {"J1"}), ("grille", (0, 24, 30, 58), 8, set()),
         ("button and lights", (0, 58, 22, 80), 11, set()), ("front corner", (0, 0, 7, 24), 20, set()),
         ("temperature sensor", (0, 14, 13, 25), 18.5, set())]


def check_space(board, parts):
    points = [numbers(one(e, k)) for e in board.edges for k in ("start", "end")]
    xs, ys = zip(*points)
    expect((min(xs), min(ys), max(xs), max(ys)) == (0, 0, 168, 80), "outline is not 168 x 80 mm")
    notch = [p for p in points if 49 <= p[1] <= 67 and 155 < p[0] < 167]
    expect(notch and min(p[0] for p in notch) == 156, "notch for the OCuLink plug is missing")
    # Each footprint's own origin and the mating face it puts on the board.
    for ref, wanted in (("J1", (156, 58, 270)), ("J2", (159.9, 39.8, 90)), ("J3", (137.1, 6.2, 270)), ("J12", (43.5, 14.05, 0))):
        x, y, a = board.places[ref]
        expect((x, y, a % 360) == wanted, f"{ref} is at {(x, y, a)}, expected {wanted}")
    for i, at in enumerate(((4.2, 4.2), (35.5, 4.2), (152, 46.4), (89.5, 76), (4.2, 75.8), (163.8, 75.8)), 1):
        expect(board.places[f"H{i}"][:2] == at, f"H{i} moved")
    for name, (x1, y1, x2, y2), limit, allowed in ZONES:
        for ref, (a, b, c, d) in board.areas.items():
            if ref in allowed or ref[0] == "H" or parts.get(ref, {}).get("dnp"):
                continue
            if a < x2 and c > x1 and b < y2 and d > y1 and HEIGHT.get(ref, OTHERS) > limit:
                fail(f"{ref} ({HEIGHT.get(ref, OTHERS)} mm) is in the {name} space, limit {limit} mm")
    tallest = max(HEIGHT.values())
    expect(tallest <= 25, "something is above the 25 mm limit")
    print(f"space: outline, four connectors, six screws and {len(ZONES)} height limits agree with chassis-interface.md 0.6; tallest {tallest} mm with its plug")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        parts, pins = kicad(Path(temp))
    check_netlist(parts, pins)
    board = Board()
    check_pairs(board)
    check_space(board, parts)
    print(f"tracks {sum(map(len, board.tracks.values()))}, vias {sum(map(len, board.vias.values()))}, "
          f"footprints by kind {dict(Counter(re.match('[A-Z]+', r).group() for r in board.places))}")
