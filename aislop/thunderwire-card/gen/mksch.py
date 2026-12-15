"""Generate the KiCad schematic (root + one file per functional sheet) from circuit.py.

Style: every IC pin gets a short stub and a net label (runs of pins on the same net share one
rail wire); two-pin parts sit in titled banks with a label or power symbol on each end.  The result
is checked by exporting the netlist with kicad-cli and diffing it against the model (check_sch.py).
"""
from __future__ import annotations
import copy
import os
import sys
import uuid
from sexpr import Q, dump, parse, find, find_all, num
from model import NC, natural
import ksym
import parts
from parts import LIB

PROJECT = "thunderwire"
NS = uuid.UUID("6f1d2c3a-5b7e-4c1d-9a2f-7e5b3c1d9a2f")
G = 1.27


def uid(*key):
    return str(uuid.uuid5(NS, "/".join(str(k) for k in key)))


def snap(v):
    return round(round(v / G) * G, 4)


def lib_symbol(lib_id):
    """Symbol s-expr renamed for embedding in lib_symbols."""
    s = copy.deepcopy(ksym.get(lib_id))
    s[1] = Q(lib_id)
    return s


def xform(px, py, rot):
    dx, dy = px, -py
    if rot == 90:
        dx, dy = dy, -dx
    elif rot == 180:
        dx, dy = -dx, -dy
    elif rot == 270:
        dx, dy = -dy, dx
    return dx, dy


def outward(angle, rot):
    """Unit vector pointing away from the symbol body at a pin, in sheet coordinates."""
    import math
    a = math.radians(angle)
    ox, oy = -round(math.cos(a)), round(math.sin(a))     # sheet coords (y down), before rotation
    if rot == 90:
        ox, oy = oy, -ox
    elif rot == 180:
        ox, oy = -ox, -oy
    elif rot == 270:
        ox, oy = -oy, ox
    return ox, oy


ANGLE_OF = {(1, 0): 0, (-1, 0): 180, (0, -1): 90, (0, 1): 270}
RAILS = set(parts.RAILS)


class Sheet:
    def __init__(self, name, title, paper, circuit, multi_sheet_nets, root_uuid):
        self.name, self.title, self.paper = name, title, paper
        self.c = circuit
        self.multi = multi_sheet_nets
        self.root_uuid = root_uuid
        self.uuid = uid("sheetfile", name)
        self.sym_uuid = uid("sheetsym", name)     # uuid of the sheet symbol in the root
        self.items = []
        self.libs = {}
        self.done = set()
        self.pwr_n = 0
        self.placed = set()

    # -- primitives -----------------------------------------------------------
    def wire(self, x1, y1, x2, y2):
        x1, y1, x2, y2 = snap(x1), snap(y1), snap(x2), snap(y2)
        if (x1, y1) == (x2, y2):
            return
        self.items.append(["wire", ["pts", ["xy", x1, y1], ["xy", x2, y2]], ["stroke", ["width", 0], ["type", "default"]],
                           ["uuid", Q(uid(self.name, "w", x1, y1, x2, y2, len(self.items)))]])

    def junction(self, x, y):
        self.items.append(["junction", ["at", snap(x), snap(y)], ["diameter", 0], ["color", 0, 0, 0, 0],
                           ["uuid", Q(uid(self.name, "j", x, y, len(self.items)))]])

    def nc(self, x, y):
        self.items.append(["no_connect", ["at", snap(x), snap(y)], ["uuid", Q(uid(self.name, "nc", x, y))]])

    def text(self, s, x, y, size=1.8, bold=False):
        font = ["font", ["size", size, size]] + ([["bold", "yes"]] if bold else [])
        self.items.append(["text", Q(s), ["exclude_from_sim", "no"], ["at", snap(x), snap(y), 0],
                           ["effects", font, ["justify", "left", "bottom"]],
                           ["uuid", Q(uid(self.name, "t", x, y, s[:20]))]])

    def label(self, net, x, y, d):
        x, y = snap(x), snap(y)
        ang = ANGLE_OF[d]
        just = {0: ["left"], 180: ["right"], 90: ["left"], 270: ["right"]}[ang]
        if True:    # global labels everywhere: net names on the board are the plain names
            self.items.append(["global_label", Q(net), ["shape", "passive"], ["at", x, y, ang],
                               ["effects", ["font", ["size", 1.1, 1.1]], ["justify"] + just],
                               ["uuid", Q(uid(self.name, "gl", net, x, y))],
                               ["property", Q("Intersheetrefs"), Q("${INTERSHEET_REFS}"), ["at", 0, 0, 0], ["hide", "yes"],
                                ["effects", ["font", ["size", 1.27, 1.27]]]]])
        else:
            self.items.append(["label", Q(net), ["at", x, y, ang],
                               ["effects", ["font", ["size", 1.1, 1.1]], ["justify"] + just + ["bottom"]],
                               ["uuid", Q(uid(self.name, "l", net, x, y))]])

    def power(self, net, x, y, flip=False):
        """Power symbol with its pin at (x, y).  GND points down; rails point up."""
        x, y = snap(x), snap(y)
        lib_id = "power:GND" if net == "GND" else ("power:PWR_FLAG" if net == "PWR_FLAG" else f"{LIB}:{net}")
        self.libs.setdefault(lib_id, lib_symbol(lib_id))
        self.pwr_n += 1
        tag = {"usbc": 1, "tb": 2, "fw": 3, "port": 4, "power": 5}.get(self.name, 9)
        ref = f"#PWR{tag}{self.pwr_n:03d}" if net != "PWR_FLAG" else f"#FLG{tag}{self.pwr_n:03d}"
        u = uid(self.name, "pwr", net, x, y, self.pwr_n)
        vy = y + 3.6 if net == "GND" else y - 3.4
        self.items.append(["symbol", ["lib_id", Q(lib_id)], ["at", x, y, 0], ["unit", 1], ["exclude_from_sim", "no"],
                           ["in_bom", "yes"], ["on_board", "yes"], ["dnp", "no"], ["uuid", Q(u)],
                           ["property", Q("Reference"), Q(ref), ["at", x, y + 2.54, 0], ["hide", "yes"],
                            ["effects", ["font", ["size", 1.27, 1.27]]]],
                           ["property", Q("Value"), Q(net), ["at", x, vy, 0], ["effects", ["font", ["size", 1.0, 1.0]]]],
                           ["property", Q("Footprint"), Q(""), ["at", x, y, 0], ["hide", "yes"], ["effects", ["font", ["size", 1.27, 1.27]]]],
                           ["property", Q("Datasheet"), Q(""), ["at", x, y, 0], ["hide", "yes"], ["effects", ["font", ["size", 1.27, 1.27]]]],
                           ["pin", Q("1"), ["uuid", Q(uid(u, "pin"))]],
                           ["instances", ["project", Q(PROJECT), ["path", Q(f"/{self.root_uuid}/{self.sym_uuid}"),
                                                                ["reference", Q(ref)], ["unit", 1]]]]])

    # -- parts ----------------------------------------------------------------
    def _symbol(self, part, unit, x, y, rot, ref_at, val_at, small=False):
        self.libs.setdefault(part.lib_id, lib_symbol(part.lib_id))
        sym = self.libs[part.lib_id]
        u = uid("sym", part.ref, unit)
        fs = 1.0 if small else 1.27
        val = part.value + (" DNP" if part.dnp else "")
        s = ["symbol", ["lib_id", Q(part.lib_id)], ["at", x, y, rot], ["unit", unit], ["exclude_from_sim", "no"],
             ["in_bom", "no" if part.ref.startswith("TP") else "yes"], ["on_board", "yes"],
             ["dnp", "yes" if part.dnp else "no"], ["uuid", Q(u)],
             ["property", Q("Reference"), Q(part.ref), ["at", ref_at[0], ref_at[1], 0],
              ["effects", ["font", ["size", fs, fs]], ["justify", "left"]]],
             ["property", Q("Value"), Q(val), ["at", val_at[0], val_at[1], 0],
              ["effects", ["font", ["size", fs, fs]], ["justify", "left"]]],
             ["property", Q("Footprint"), Q(part.footprint), ["at", x, y, 0], ["hide", "yes"],
              ["effects", ["font", ["size", 1.27, 1.27]]]],
             ["property", Q("Datasheet"), Q(""), ["at", x, y, 0], ["hide", "yes"], ["effects", ["font", ["size", 1.27, 1.27]]]],
             ["property", Q("Description"), Q(part.desc), ["at", x, y, 0], ["hide", "yes"],
              ["effects", ["font", ["size", 1.27, 1.27]]]]]
        for k, v in (("MPN", part.mpn), ("Manufacturer", part.mfr), ("LCSC", part.lcsc), ("Note", part.note)):
            if v:
                s.append(["property", Q(k), Q(v), ["at", x, y, 0], ["hide", "yes"], ["effects", ["font", ["size", 1.27, 1.27]]]])
        allpins = ksym.pins(sym)
        for p in allpins:
            s.append(["pin", Q(p[1]), ["uuid", Q(uid(u, "pin", p[1]))]])
        s.append(["instances", ["project", Q(PROJECT), ["path", Q(f"/{self.root_uuid}/{self.sym_uuid}"),
                                                      ["reference", Q(part.ref)], ["unit", unit]]]])
        self.items.append(s)
        self.placed.add((part.ref, unit))
        return [p for p in allpins if p[0] in (unit, 0)]

    def attach(self, net, x, y, d, stub=2.54, use_power=False):
        """Connect pin end (x, y) with outward direction d to its net."""
        x, y = snap(x), snap(y)
        key = (x, y)
        if key in self.done:
            return
        self.done.add(key)
        if net == NC:
            self.nc(x, y)
            return
        ex, ey = x + d[0] * stub, y + d[1] * stub
        if use_power and ((net == "GND" and d == (0, 1)) or (net in RAILS and d == (0, -1))):
            self.wire(x, y, ex, ey)
            self.power(net, ex, ey)
            return
        self.wire(x, y, ex, ey)
        self.label(net, ex, ey, d)

    def ic(self, ref, x, y, unit=1, rot=0, stub=2.54):
        """Place one unit of an IC and label every pin; runs of same-net pins on a side share a rail."""
        part = self.c.parts[ref]
        x, y = snap(x), snap(y)
        sym = self.libs.setdefault(part.lib_id, lib_symbol(part.lib_id))
        ys = [p[4] for p in ksym.pins(sym) if p[0] in (unit, 0)] or [0]
        xs = [p[3] for p in ksym.pins(sym) if p[0] in (unit, 0)] or [0]
        top = y - max(ys) - 6.35
        left = x + min(xs) + 2.54
        pins = self._symbol(part, unit, x, y, rot, (left, top), (left, top + 1.9))
        sides = {}
        for p in pins:
            dx, dy = xform(p[3], p[4], rot)
            d = outward(p[5], rot)
            sides.setdefault(d, []).append((x + dx, y + dy, part.pins[p[1]]))
        for d, plist in sides.items():
            if d[0] != 0:
                plist.sort(key=lambda t: t[1])
            else:
                plist.sort(key=lambda t: t[0])
            i = 0
            while i < len(plist):
                j = i
                net = plist[i][2]
                pitch_ok = True
                while (j + 1 < len(plist) and plist[j + 1][2] == net and net != NC and d[0] != 0
                       and abs(plist[j + 1][1] - plist[j][1] - 2.54) < 0.01):
                    j += 1
                if j > i:
                    run = plist[i:j + 1]
                    ex = snap(run[0][0] + d[0] * stub)
                    for k, (px, py, _) in enumerate(run):
                        if (snap(px), snap(py)) in self.done:
                            continue
                        self.done.add((snap(px), snap(py)))
                        self.wire(px, py, ex, py)
                        if k > 0:
                            self.wire(ex, run[k - 1][1], ex, py)
                            if k < len(run) - 1:
                                self.junction(ex, py)
                    self.wire(ex, run[0][1], ex + d[0] * 2.54, run[0][1])
                    self.junction(ex, run[0][1])
                    self.label(net, ex + d[0] * 2.54, run[0][1], d)
                else:
                    px, py, _ = plist[i]
                    self.attach(net, px, py, d, stub)
                i = j + 1

    def two(self, ref, x, y):
        """Vertical two-pin part (banks)."""
        part = self.c.parts[ref]
        x, y = snap(x), snap(y)
        sym = self.libs.setdefault(part.lib_id, lib_symbol(part.lib_id))
        raw = ksym.pins(sym)
        vertical = all(abs(p[3]) < 0.01 for p in raw)
        rot = 0 if vertical else 90
        pins = self._symbol(part, 1, x, y, rot, (x + 1.9, y - 1.0), (x + 1.9, y + 1.1), small=True)
        for p in pins:
            dx, dy = xform(p[3], p[4], rot)
            d = (0, -1) if dy < 0 else (0, 1)
            self.attach(part.pins[p[1]], x + dx, y + dy, d, stub=2.54, use_power=True)

    def bank(self, title, refs, x, y, cols=10, dx=12.7, dy=40.64):
        self.text(title, x - 2.54, y - 20.3, size=1.6, bold=True)
        for i, ref in enumerate(refs):
            self.two(ref, x + (i % cols) * dx, y + (i // cols) * dy)
        rows = (len(refs) + cols - 1) // cols
        return y + rows * dy

    def group(self, name):
        return sorted([r for r, p in self.c.parts.items() if p.group == name and p.sheet == self.name], key=natural)

    def twopin(self, name):
        return [r for r in self.group(name) if len(self.c.parts[r].pins) == 2 and not r.startswith(("TP",))]

    def tps(self, title, refs, x, y, dx=12.7):
        """Row of test points with labels."""
        self.text(title, x - 2.54, y - 12.7, size=1.6, bold=True)
        for i, ref in enumerate(refs):
            part = self.c.parts[ref]
            px = snap(x + i * dx)
            self._symbol(part, 1, px, snap(y), 0, (px + 1.5, snap(y) - 3.2), (px + 1.5, snap(y) - 1.6), small=True)
            self.attach(part.pins["1"], px, snap(y), (0, 1), stub=2.54, use_power=True)

    # -- output ---------------------------------------------------------------
    def sexpr(self, page):
        root = ["kicad_sch", ["version", "20260306"], ["generator", Q("thunderwire-gen")], ["generator_version", Q("10.0")],
                ["uuid", Q(self.uuid)], ["paper", Q(self.paper)],
                ["title_block", ["title", Q(f"thunderwire card: {self.title}")], ["rev", Q("A")],
                 ["company", Q("look at my cat at emma.pet")],
                 ["comment", 1, Q("Thunderbolt 3/4 (USB-C) to FireWire 800 adapter, Framework Expansion Card")],
                 ["comment", 2, Q("generated by gen/mksch.py from gen/circuit.py - edit the generator, not this file")]],
                ["lib_symbols"] + [self.libs[k] for k in sorted(self.libs)]]
        root += self.items
        root.append(["sheet_instances", ["path", Q("/"), ["page", Q(str(page))]]])
        root.append(["embedded_fonts", "no"])
        return root
