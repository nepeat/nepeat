# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0"]
# ///
"""Check the test bar against the connector model and against itself. Exits with an error if anything collides.

    uv run check_fit.py
"""

import sys
from itertools import combinations
from pathlib import Path

import cadquery as cq

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cad"))
import connector
import test_bar as tb

TOUCH = 0.01        # mm3; less than this is two faces touching
bad = []


def overlap(a, b):
    return sum(s.Volume() for s in a.intersect(b).Solids())


def connector_parts(scale):
    """Connector and panel, moved so that the tips of its side walls lie on the stop face."""
    tip = connector.load(scale)["W9"]
    return {n.split("__")[0]: s.translate(cq.Vector(0, 0, -tip)) for n, (s, _) in connector.build(scale).items()}


def holder():
    return {n: s.val() for n, (s, _) in tb.parts().items() if n != "cap"}


def verdict(label, hits):
    print(f"| {label} | {'none' if not hits else '; '.join(f'{k} {v:.2f} mm3' for k, v in hits.items())} |")
    bad.extend(hits)


def against_connector():
    mine = holder()
    print("| Position | Collisions |\n|---|---|")
    cases = [(f"seated, x {x:+.2f}, y {y:+.2f}", 1.0, x, y, 0) for x in (0, -0.55, 0.55) for y in (0, -0.55, 0.55)]
    cases += [(f"seated, x {x:+.2f}, connector {100 * (k - 1):+.0f} %", k, x, 0, 0) for k in (0.99, 1.01) for x in (0, -0.55, 0.55)]
    cases += [(f"{d} mm before the stop, x {x:+.2f}", 1.0, x, 0, d) for d in (3, 8, 13, 18, 25) for x in (-0.55, 0.55)]
    for label, k, x, y, back in cases:
        hits = {}
        for n, c in connector_parts(k).items():
            if n == "contacts":             # the fingers are meant to be pushed aside
                continue
            c = c.translate(cq.Vector(x, y, -back))
            for m, s in mine.items():
                v = overlap(s, c)
                if v > TOUCH:
                    hits[f"{m} / {n}"] = v
        verdict(label, hits)


def clearances():
    mine, other = holder(), connector_parts(1.0)
    print("\nSmallest distances, seated and centred:\n")
    print("| Between | mm |\n|---|---|")
    socket = mine["base"].fuse(mine["lid"])
    nose = other["housing"].intersect(tb.box(-20, 20, -20, 20, 2, 20).val())
    spacer = socket.intersect(tb.box(-6, 6, -20, 20, 5, 30).val())
    row = lambda label, a, b: print(f"| {label} | {min(p.distance(q) for p in a.Solids() for q in b.Solids()):.2f} |")
    row("nose plates to the spacer behind them", nose, spacer)
    row("block to washers", socket, other["washers"])
    row("block to screw heads", socket, other["screw_heads"])
    row("block to panel", socket, other["panel"])
    copper = mine["bar_a"].fuse(mine["bar_b"])
    row("copper to panel", copper, other["panel"])
    row("copper to washers", copper, other["washers"])
    row("bar A to bar B", mine["bar_a"], mine["bar_b"])
    row("bolt and lug A to bar B, with a wall between", mine["joint_a"], mine["bar_b"])
    row("bolt and lug A to bolt and lug B, with a wall between", mine["joint_a"], mine["joint_b"])
    # Push the connector 0.5 too far: what it runs into first is the stop.
    pushed = other["housing"].translate(cq.Vector(0, 0, 0.5))
    print(f"| stop area on the side wall tips, mm2 | {overlap(socket, pushed) / 0.5:.0f} |")
    print(f"| copper into the slot floor when pushed 0.5 too far, mm3 | {overlap(copper, pushed):.2f} |")
    depth = -copper.BoundingBox().zmin
    print(f"| bar past the stop face (14.85 to 20.10 allowed) | {depth:.2f} |")
    if not 14.85 < depth < 20.10:
        bad.append("depth")


def against_itself():
    every = {n: s.val() for n, (s, _) in tb.parts().items()}
    hits = {}
    for (n, a), (m, b) in combinations(every.items(), 2):
        if {n, m} <= {"joint_a", "bar_a", "cable_a"} or {n, m} <= {"joint_b", "bar_b", "cable_b"}:
            continue
        v = overlap(a, b)
        if v > TOUCH and not ("cap" in (n, m) and v < 20):    # the cap's grip ribs are 0.05 tight
            hits[f"{n} / {m}"] = v
    print("\n| Parts of the holder against each other | |\n|---|---|")
    verdict("all pairs, cap on", hits)


if __name__ == "__main__":
    against_connector()
    clearances()
    against_itself()
    sys.exit(f"COLLISIONS: {bad}" if bad else 0)
