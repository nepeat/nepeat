"""Read KiCad's IPC-2581 export to inspect connector drills, cavity and pair geometry."""
from collections import defaultdict
from dataclasses import dataclass
import math
from xml.etree import ElementTree

PAIRS = ["REFCLK", *(f"{driver}_TX{i}" for driver in ("HOST", "CARD") for i in range(4))]
SIGNALS = {f"{pair}_{side}" for pair in PAIRS for side in ("P", "N")}
LOWER_COPPER = {"In4.Cu", "In5.Cu", "In6.Cu", "B.Cu"}


@dataclass
class Segment:
    layer: str
    x: float
    y: float
    ux: float
    uy: float
    length: float

    @classmethod
    def from_line(cls, layer, line):
        x, y, end_x, end_y = (float(line.attrib[key]) for key in ("startX", "startY", "endX", "endY"))
        length = math.hypot(end_x - x, end_y - y)
        return cls(layer, x, y, (end_x - x) / length, (end_y - y) / length, length)

    def distance(self, x, y):
        along = max(0, min(self.length, (x - self.x) * self.ux + (y - self.y) * self.uy))
        return math.hypot(x - self.x - along * self.ux, y - self.y - along * self.uy)


def paired_fraction(segments, mates):
    """Sample each straight segment at <=0.25 mm. Weight each sample by its length."""
    paired = 0
    alignment = math.cos(math.radians(15))
    for segment in segments:
        parallel = [m for m in mates if m.layer == segment.layer
                    and abs(segment.ux * m.ux + segment.uy * m.uy) >= alignment]
        count = math.ceil(segment.length / 0.25)
        step = segment.length / count
        for i in range(count):
            x = segment.x + (i + 0.5) * step * segment.ux
            y = segment.y + (i + 0.5) * step * segment.uy
            if any(m.distance(x, y) <= 0.50 for m in parallel):
                paired += step
    return paired / sum(s.length for s in segments)


def inspect_layout(board, ipc):
    root = ElementTree.parse(ipc).getroot()
    for element in root.iter():
        element.tag = element.tag.split("}")[-1]
    layers = {e.attrib["layerRef"]: e for e in root.findall(".//LayerFeature")}
    spans = {e.attrib["name"]: e.find("Span").attrib for e in root.findall(".//Layer[@layerFunction='DRILL']")}
    drill = {}
    counts = defaultdict(int)
    for layer, span in spans.items():
        for feature in layers[layer].findall("Set"):
            for hole in feature.findall("Hole"):
                x, y = float(hole.attrib["x"]), -float(hole.attrib["y"])
                plating = hole.attrib["platingStatus"]
                drill[x, round(y, 5)] = (plating, float(hole.attrib["diameter"]))
                if plating == "VIA":
                    counts[feature.get("net")] += 1
                if board == "host" and y >= 79.5 and plating != "NONPLATED":
                    if plating != "VIA" or (span["fromLayer"], span["toLayer"]) != ("F.Cu", "In3.Cu"):
                        raise ValueError(f"rear metal barrel crosses cavity at {x}, {y}")
    cage_x, cage_y = (35, 1.89) if board == "host" else (32, 0)
    def check_drill(x, y, plating, diameter):
        if drill.get((round(x, 5), round(y, 5))) != (plating, diameter):
            raise ValueError(f"{board} expected {diameter} mm {plating} hole at {x}, {y}")
    for offset in (5.42, -5.95):
        check_drill(cage_x + offset, cage_y + 4.46, "NONPLATED", 1.0)
    if board == "dock":
        for i in range(4):
            check_drill(90 + 5.08*i, 9, "PLATED", 1.5)
        for x in (85.77, 109.47):
            check_drill(x, 3.55, "PLATED", 2.3)
    else:
        for x in (10.625, 49.625):
            check_drill(x, 90.4, "NONPLATED", 1.6)
        for name in LOWER_COPPER:
            for e in layers[name].findall(".//Set//*"):
                # Check zone vertices, copper pad centers and track endpoints. DRC
                # also checks the finite track/via widths against the locked keepout.
                for key in ("startY", "endY", "y"):
                    if key in e.attrib and -float(e.attrib[key]) > 79.501:
                        raise ValueError(f"{name} {e.tag} extends into host cavity setback")
    nets = defaultdict(list)
    copper_layers = {"F.Cu", "B.Cu", *(f"In{i}.Cu" for i in range(1, 7))}
    for name, layer in layers.items():
        if name not in copper_layers:
            continue
        for feature in layer.findall("Set"):
            net = feature.get("net")
            if net not in SIGNALS:
                continue
            for shape in feature.findall("Features/UserSpecial/*"):
                if shape.tag != "Line":
                    raise ValueError(f"extend geometry reader for {shape.tag} on {net}")
                nets[net].append(Segment.from_line(name, shape))
    print(f"{board}     longest mm   planar delta mm   parallel nearby % (worse side)   vias P/N")
    for pair in PAIRS:
        p, n = (nets[pair + side] for side in ("_P", "_N"))
        if not p or not n:
            raise ValueError(f"missing routed copper for {board} {pair}")
        lp, ln = (sum(s.length for s in route) for route in (p,n))
        if abs(lp - ln) > 0.01:
            raise ValueError(f"{board} {pair} exceeds the 0.01 mm planar matching target")
        near = min(paired_fraction(p, n), paired_fraction(n, p))
        print(f"{pair:10} {max(lp, ln):9.2f} {abs(lp-ln):17.3f} {100*near:30.1f}"
              f"   {counts[pair+'_P']}/{counts[pair+'_N']}")
