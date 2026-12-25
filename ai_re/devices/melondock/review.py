"""Check the melondock board. Run inside ai_re#pcb:

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/review.py

Runs ERC, DRC and schematic parity, then compares the netlist and the copper with tables kept in this
file: USB-C, controller and slot pins, what may cross between the controller side and the card side, pair
lengths, ground under the pairs, and the space the chassis leaves. Passing does not show that the board works.
"""
from collections import Counter, defaultdict
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
SCHEMATIC, BOARD = ROOT / "melondock.kicad_sch", ROOT / "melondock.kicad_pcb"
DO_NOT_FIT = {"R24", "R25", "R85", "R87", "R91"}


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
    balls = {n.get("pinfunction").removesuffix("_" + n.get("pin")): [] for _, n in nodes if n.get("ref") == "U20"}
    for _, n in nodes:
        if n.get("ref") == "U20":
            balls[n.get("pinfunction").removesuffix("_" + n.get("pin"))].append(n.get("pin"))
    return parts, pins, balls


# ---------------------------------------------------------------- netlist

def check_pins(pins, ref, names, wanted):
    for name in names.split():
        got = pins.get((ref, name), "")
        expect(got == wanted, f"{ref}.{name} is on {got!r}, expected {wanted!r}")


def check_open(pins, ref, names):
    for name in names.split():
        expect(pins[ref, name].startswith("unconnected-"), f"{ref}.{name} should be open")


def in_controller_block(ref):
    kind, number = re.match(r"([A-Z#]+)(\d*)", ref).groups()
    ranges = {"U": (20, 25), "D": (20, 28), "C": (60, 121), "R": (70, 101), "L": (3, 5), "TP": (15, 19), "J": (14, 14), "Y": (1, 1)}
    low, high = ranges.get(kind, (1, 0))
    return ref == "J1" or low <= int(number or 0) <= high


def check_front(parts, pins, balls, on_net):
    """USB-C receptacle, controller and its supplies."""
    refs = lambda net: {ref for ref, _ in on_net[net]}

    # Receptacle, from the USB Type-C contact table. The laptop's 5 V is only sensed.
    check_pins(pins, "J1", "A1 A12 B1 B12 SH", "GND")
    check_pins(pins, "J1", "A4 A9 B4 B9", "VBUS_USB")
    for net, contacts in (("CC1", "A5"), ("CC2", "B5"), ("USB_DP", "A6 B6"), ("USB_DM", "A7 B7"), ("SBU1", "A8"), ("SBU2", "B8")):
        check_pins(pins, "J1", contacts, net)
        expect(refs(net) == {"J1", "U20", "U25"}, f"{net} reaches {sorted(refs(net))}")
    expect(refs("VBUS_USB") == {"J1", "D28", "C68", "R78"}, f"the laptop's 5 V reaches {sorted(refs('VBUS_USB'))}")
    expect(refs("VBUS_SNS") == {"R78", "R79", "C69", "U20"}, "the 5 V sense divider has a branch")

    # High-speed wires: controller ball, coupling capacitor, protection and bleed resistor, contact.
    ball = lambda name: (expect(len(balls[name]) == 1, f"{name} is not a single ball"), balls[name][0])[1]
    lanes = {"UTX{}0": ("A2", "A3", "220nF"), "URX{}0": ("B11", "B10", "330nF"), "UTX{}1": ("B2", "B3", "220nF"), "URX{}1": ("A11", "A10", "330nF")}
    for name, (plus, minus, size) in lanes.items():
        for sign, contact in (("P", plus), ("N", minus)):
            chip, outer = pins["U20", ball(name.format(sign))], pins["J1", contact]
            caps = {r for r in refs(chip) & refs(outer) if r[0] == "C"}
            expect(refs(chip) == {"U20"} | caps and len(caps) == 1, f"{chip} has a branch")
            expect(parts[min(caps)]["value"].startswith(size), f"{min(caps)} on {chip} is not {size}")
            expect(Counter(re.match("[A-Z]+", r).group() for r in refs(outer)) == {"J": 1, "C": 1, "D": 1, "R": 1}, f"{outer} reaches {sorted(refs(outer))}")

    # PCI Express, lane by lane from the ball to the socket contact.
    slot = {"PTX": ("B14 B15", "B19 B20", "B23 B24", "B27 B28"), "PRX": ("A16 A17", "A21 A22", "A25 A26", "A29 A30")}
    for lane in range(4):
        for i, sign in enumerate("PN"):
            chip, socket = pins["U20", ball(f"PTX{sign}{lane}")], pins["J12", slot["PTX"][lane].split()[i]]
            caps = refs(chip) - {"U20"}
            expect(len(caps) == 1 and refs(socket) == caps | {"J12"} and parts[min(caps)]["value"].startswith("220nF"), f"{chip} to {socket} is wrong")
            net = pins["U20", ball(f"PRX{sign}{lane}")]
            expect(on_net[net] == {("U20", ball(f"PRX{sign}{lane}")), ("J12", slot["PRX"][lane].split()[i])}, f"{net} is wrong")

    # Supplies: every ball on its rail, each converter where it belongs.
    expect(sum(map(len, balls.values())) == 273, "the controller does not have 273 balls")
    for name, net in (("VDD", "+1V05_TB"), ("VCCL", "+1V9_TB"), ("VCCH", "+3V3_TB"), ("VCCA33", "+3V3A_TB"), ("GND", "GND"), ("GNDA", "GND")):
        check_pins(pins, "U20", " ".join(balls[name]), net)
    check_open(pins, "U20", " ".join(balls["NC"] + [balls[f"{n}{i}"][0] for n in ("REFCLKP", "REFCLKN") for i in (1, 2, 3)] + [balls[f"PERST{i}#"][0] for i in (1, 2, 3)]))
    check_pins(pins, "U21", "2", "+12V_SW")
    for ref, rail in (("U22", "+1V9_TB"), ("U23", "+1V05_TB")):
        check_pins(pins, ref, "7", "+3V3_TB")
        check_pins(pins, ref, "1", "TB_33_PG")
        check_pins(pins, ref, "8", "TB_CORE_PG")
        coil = refs(pins[ref, "6"]) - {ref}
        expect(len(coil) == 1 and coil <= refs(rail), f"{ref} does not feed {rail}")
    check_pins(pins, "U21", "4", "TB_33_PG")
    expect({"R83"} == refs("TB_CORE_PG") & refs("TB_RST_N"), "the controller's reset does not wait for its supplies")
    for ref, nets in (("R81", {"TB_TEST_EN", "GND"}), ("R84", {"+3V3_TB", "SPI_MOSI"}), ("R86", {"+3V3_TB", "TB_UART_TX"}), ("R88", {"TB_PRSNT_N", "GND"}), ("R89", {"TB_CLKREQ_N", "GND"})):
        expect({pins[ref, "1"], pins[ref, "2"]} == nets, f"strap {ref} is wrong")

    # Everything that crosses between the controller's block and the rest of the board.
    crossing = {net for net, nodes in on_net.items() if len({in_controller_block(ref) for ref, _ in nodes if ref[0] != "#"}) == 2}
    data = {f"{side}_TX{i}_{sign}" for side in ("CARD", "HOST") for i in range(4) for sign in "PN"}
    allowed = data | {"GND", "+12V_SW", "SW_PG", "HOST_PERST_N", "HOST_CLK_P", "HOST_CLK_N"}
    expect(crossing == allowed, f"nets that cross to the controller: {sorted(crossing ^ allowed)}")
    expect(refs("+12V_SW") & {r for r in parts if in_controller_block(r)} == {"U21", "C82", "C83"}, "the controller has another tap on 12 V")


def check_netlist(parts, pins, balls):
    on_net = defaultdict(set)
    for (ref, pin), net in pins.items():
        on_net[net].add((ref, pin))
    check_front(parts, pins, balls, on_net)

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

    # The controller's own reset and clock end here by default.
    for net, allowed in (("HOST_PERST_N", {"U20", "U9", "R32", "TP11"}), ("HOST_CLK_P", {"U20", "R24", "TP15"}), ("HOST_CLK_N", {"U20", "R25", "TP16"})):
        reached = {ref for ref, _ in on_net[net]}
        expect(reached == allowed, f"{net} reaches {sorted(reached)}, expected {sorted(allowed)}")
    expect(parts["R24"]["dnp"] and parts["R25"]["dnp"], "the controller's clock must be off by default")
    expect(not parts["R22"]["dnp"] and not parts["R23"]["dnp"], "the local clock must be on by default")
    follow = {ref for ref, _ in on_net["FOLLOW"]}
    expect(follow == {"JP1", "D5"}, "host reset may reach the card only through JP1")
    check_pins(pins, "U9", "2", "HOST_PERST_N")
    check_pins(pins, "U9", "5", "+3V3_AUX")

    # One switch feeds the slot and every converter.
    check_pins(pins, "F1", "1", "+12V_SW")
    check_pins(pins, "F1", "2", "+12V_SLOT")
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
    print(f"netlist: 8 USB-C and 16 PCIe wires run from ball to contact; the controller shares only 12 V, ground, its reset light, "
          f"its enable and two unfitted clock links with the card; {len(parts)} parts, {len(dnp)} unfitted")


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
    pairs = {f"UTX{i}": ("UTX{}_C_{{}}".format(i), "UTX{}_{{}}".format(i)) for i in range(2)} | {f"URX{i}": ("URX{}_C_{{}}".format(i), "URX{}_{{}}".format(i)) for i in range(2)}
    pairs |= {f"HOST_TX{i}": ("TB_TX{}_{{}}".format(i), "HOST_TX{}_{{}}".format(i)) for i in range(4)} | {f"CARD_TX{i}": ("CARD_TX{}_{{}}".format(i),) for i in range(4)}
    pairs |= {name: (name + "_{}",) for name in ("REFCLK", "CLK_LOCAL", "HOST_CLK")}
    under = {"F.Cu": "In1.Cu", "B.Cu": "In4.Cu"}
    # Within 0.5 mm of a wire's own via the plane has to be open, so those points do not count.
    print("pair        length mm   P/N difference   vias P/N   over ground %")
    for pair, nets in pairs.items():
        lengths, over, total = [], 0, 0
        for sign in "PN":
            tracks = [t for net in nets for t in board.tracks[net.format(sign)]]
            lengths.append(sum(math.dist(a, b) for _, a, b in tracks))
            for layer, a, b in tracks:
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
    usb2 = [sum(math.dist(a, b) for _, a, b in board.tracks[f"USB_{sign}"]) for sign in ("DP", "DM")]
    expect(abs(usb2[0] - usb2[1]) < 1.5 and max(usb2) < 40, f"USB 2.0 legs are {usb2}")


# ---------------------------------------------------------------- space left by the chassis, chassis-interface.md 0.8

HEIGHT = {"J1": 3.24, "J2": 14, "J12": 9.45, "J9": 9.8, "C14": 10.5, "C15": 10.5, **{r: 17 for r in ("J7", "J8", "J10", "J11", "J14")},
          "JP1": 8.6, **{f"J2{i}": 16 for i in range(1, 7)}}
OTHERS = 4.0
# Tallest body the makers allow, for the parts that share the space under the heatsink.
FLAT = {"R_0201": 0.3, "C_0201": 0.35, "R_0402": 0.4, "C_0402": 0.6, "R_0603": 0.55, "Texas_DPY0002A": 0.5, "WSON-6": 0.8, "Crystal_SMD_3225": 0.8, "TestPoint": 0.1}
ZONES = [("J2 plug", (118, 23, 146, 44), 0, {"J2"}), ("12 V wires", (75, 23, 118, 44), 6, set()),
         ("controller and heatsink", (0, 23, 45, 56), 20, set()), ("button and lights", (0, 56, 20, 80), 8, set()),
         ("button pocket", (0, 56, 1, 76), 6.5, set()), ("card bracket", (0, 0, 7, 24), 20, set()),
         ("temperature sensor", (0, 14, 16, 25), 18.5, set()), ("parts on the board in general", (0, 0, 168, 80), 25, set()),
         *((f"front lug at {y}", (0, y - 4.5, 8.9, y + 4.5), 0, set()) for y in (28.5, 53.5, 75.8))]
PLACES = {"J1": (4.33, 41, 270), "J2": (159.9, 39.8, 90), "J12": (43.5, 14.05, 0), "U20": (26, 37.78, 0), "C15": (15.2, 17.2, None),
          **{f"J2{i + 1}": ((147.2, 158.5)[i // 3], (68.4, 61.2, 54.0)[i % 3], None) for i in range(6)}}
HOLES = ((4.2, 4.2), (35.5, 4.2), (152, 46.4), (89.5, 76), (4.2, 75.8), (163.8, 75.8), (4.2, 28.5), (4.2, 53.5))
HEATSINK = (10.6, 23.1, 41.4, 53.9)


def touches(area, zone, slack=0.0):
    return area[0] < zone[2] - slack and area[2] > zone[0] + slack and area[1] < zone[3] - slack and area[3] > zone[1] + slack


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
    under = {ref: next((h for k, h in FLAT.items() if parts[ref]["footprint"].startswith(k)), 99) for ref, area in top.items()
             if ref in parts and ref != "U20" and touches(area, HEATSINK, 0.1)}
    for ref, height in under.items():
        expect(height <= 0.8, f"{ref} ({parts[ref]['footprint']}) is too tall for the space under the heatsink")
    tall_behind = {ref for ref in board.back if parts.get(ref, {}).get("footprint", "").startswith(("CP_", "L_Changjiang", "PinHeader"))}
    expect(not tall_behind, f"tall parts on the back: {sorted(tall_behind)}")
    print(f"space: outline, {len(PLACES)} fixed parts, {len(HOLES)} drilled screw holes and {len(ZONES)} height limits agree with "
          f"chassis-interface.md 0.8; {len(under)} parts under the heatsink are {max(under.values())} mm or lower; {len(board.back)} parts on the back")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        parts, pins, balls = kicad(Path(temp))
    check_netlist(parts, pins, balls)
    board = Board()
    check_pairs(board)
    check_space(board, parts)
    print(f"tracks {sum(map(len, board.tracks.values()))}, vias {sum(map(len, board.vias.values()))}, "
          f"footprints by kind {dict(Counter(re.match('[A-Z]+', r).group() for r in board.places))}")
