"""Netlist model: the single source of truth for schematic, PCB and BOM."""
from __future__ import annotations
import json
import os
import re
from dataclasses import dataclass, field
import catalog

HERE = os.path.dirname(os.path.abspath(__file__))
NC = "__NC__"          # explicit no-connect marker


@dataclass
class Part:
    ref: str
    lib_id: str                 # symbol, "Lib:Name"
    value: str
    footprint: str              # "Lib:Name"
    pins: dict                  # pad number -> net name (or NC)
    sheet: str = ""
    group: str = ""             # schematic bank / PCB placement cluster
    mpn: str = ""
    mfr: str = ""
    desc: str = ""
    dnp: bool = False
    note: str = ""
    lcsc: str = ""


class Circuit:
    def __init__(self):
        self.parts: dict[str, Part] = {}
        self._count: dict[str, int] = {}
        self.sheet = ""
        self.group = ""

    # -- reference allocation -------------------------------------------------
    def _ref(self, prefix: str) -> str:
        n = self._count.get(prefix, 0) + 1
        self._count[prefix] = n
        return f"{prefix}{n}"

    def add(self, part: Part) -> Part:
        assert part.ref not in self.parts, f"duplicate ref {part.ref}"
        if not part.sheet:
            part.sheet = self.sheet
        if not part.group:
            part.group = self.group
        self.parts[part.ref] = part
        return part

    # -- two-pin helpers ------------------------------------------------------
    def two(self, prefix, lib_id, value, fp, a, b, **kw) -> Part:
        return self.add(Part(self._ref(prefix), lib_id, value, fp, {"1": a, "2": b}, **kw))

    def house(self, kind, value, size, kw):
        """Resistors, capacitors and beads are house parts (catalog.py): the caller picks a value and a
        size and may say what the part is for (note=); what gets bought is decided in the catalog."""
        given = {"desc", "mpn", "mfr"} & set(kw)
        assert not given, f"{kind} {value}: {sorted(given)} come from catalog.py; describe the use in note="
        part = catalog.lookup(kind, value, size, kw.get("dnp", False))
        kw.update(desc=part["desc"], mpn=part.get("mpn", ""), mfr=part.get("mfr", ""), lcsc=part.get("lcsc", ""))
        return kw

    def R(self, value, a, b="GND", size="0402", **kw):
        fp = {"0201": "Resistor_SMD:R_0201_0603Metric", "0402": "Resistor_SMD:R_0402_1005Metric"}[size]
        return self.two("R", "Device:R", value, fp, a, b, **self.house("R", value, size, kw))

    def C(self, value, a, b="GND", size="0402", **kw):
        fp = {"0201": "Capacitor_SMD:C_0201_0603Metric", "0402": "Capacitor_SMD:C_0402_1005Metric",
              "0603": "Capacitor_SMD:C_0603_1608Metric", "0805": "Capacitor_SMD:C_0805_2012Metric"}[size]
        return self.two("C", "Device:C", value, fp, a, b, **self.house("C", value, size, kw))

    def FB(self, value, a, b, size="0402", **kw):
        fp = {"0402": "Inductor_SMD:L_0402_1005Metric"}[size]
        return self.two("FB", "Device:FerriteBead", value, fp, a, b, **self.house("FB", value, size, kw))

    def L(self, value, a, b, fp, **kw):
        kw.setdefault("desc", f"Inductor {value}")
        return self.two("L", "Device:L", value, fp, a, b, **kw)

    def TP(self, net, name, **kw):
        kw.setdefault("desc", "Test pad 1.0 mm")
        kw.setdefault("dnp", False)
        p = Part(self._ref("TP"), "Connector:TestPoint", name, "TestPoint:TestPoint_Pad_D1.0mm", {"1": net}, **kw)
        return self.add(p)

    # -- multi-pin part, pins given by NAME (expanded through the symbol) -----
    def U(self, ref, lib_id, value, fp, by_name: dict, pinmap: dict, **kw) -> Part:
        """pinmap: pad number -> pin name (from the symbol). by_name: pin name -> net.
        A pin name may also be addressed as 'name@number' for duplicates."""
        pins = {}
        used = set()
        for num, name in pinmap.items():
            key = f"{name}@{num}"
            if key in by_name:
                pins[num] = by_name[key]; used.add(key)
            elif num in by_name and num not in pinmap.values():
                pins[num] = by_name[num]; used.add(num)
            elif name in by_name:
                pins[num] = by_name[name]; used.add(name)
            else:
                raise KeyError(f"{ref}: pin {num} ({name}) has no net")
        extra = set(by_name) - used
        assert not extra, f"{ref}: unknown pin names {sorted(extra)}"
        return self.add(Part(ref, lib_id, value, fp, pins, **kw))

    # -- queries --------------------------------------------------------------
    def nets(self) -> dict:
        nets: dict[str, list] = {}
        for p in self.parts.values():
            for num, net in p.pins.items():
                if net == NC:
                    continue
                nets.setdefault(net, []).append((p.ref, num))
        return nets

    def check(self):
        errs = []
        for net, nodes in self.nets().items():
            if len(nodes) < 2:
                errs.append(f"single-node net {net}: {nodes}")
        return errs


def natural(ref: str):
    m = re.match(r"([A-Za-z]+)(\d+)", ref)
    return (m.group(1), int(m.group(2))) if m else (ref, 0)


def load_balls(name):
    with open(os.path.join(HERE, "data", name)) as f:
        return json.load(f)["balls"]
