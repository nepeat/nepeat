"""Check printed sizes, wall thickness, collisions, card removal, assembly order and vent area.

Run: uv run check.py          (writes check.txt)
"""
# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["build123d==0.15.0", "trimesh==5.*", "manifold3d==3.*", "numpy==2.*", "rtree"]
# ///
import itertools
import sys

import manifold3d as m3
import numpy as np
import trimesh
from build123d import Pos, Rot

from bought import bf2, enclosure, envelope, fan_blocks, placeholder_board, plugs, power_plug
from chassis import PARTS, STOP_X, box, build, on_bed
from params import *

BED, BRIM = 250.0, 5.0
fails, lines = [], []


def say(text=""):
    print(text, flush=True)
    lines.append(text)


def report(ok, text):
    say(("ok    " if ok else "FAIL  ") + text)
    if not ok:
        fails.append(text)


def mesh(solid, tol=0.05):
    v, f = solid.tessellate(tol, 0.3)
    m = trimesh.Trimesh(np.array([[p.X, p.Y, p.Z] for p in v]), np.array(f))
    m.merge_vertices()
    return m


def body(solid):
    m = mesh(solid)
    r = m3.Manifold(m3.Mesh(np.asarray(m.vertices, np.float32), np.asarray(m.faces, np.uint32)))
    assert r.status() == m3.Error.NoError and r.volume() > 0, r.status()
    return r


def overlap(a, b):
    return (a ^ b).volume()


def joined(bodies):
    return m3.Manifold.batch_boolean([body(s) for k in bodies.values() for s in k.solids()], m3.OpType.Add)


def stops():
    s, yc = PARTS["module_stop"][0](), MODULE["yc"]
    d, t = STOP_X[1] - STOP_X[0], 2 * STOP_X[0]
    near = [s, Pos(d, 0, 0) * s]
    return near + [Pos(t + i * d, 2 * yc, 0) * Rot(0, 0, 180) * s for i in (0, 1)]


def gap(lo, hi, bodies):
    """Free area of a thin slab, mm2, between the given bodies."""
    size = np.subtract(hi, lo)
    slab = m3.Manifold.cube(size.tolist()).translate(tuple(float(v) for v in lo))
    return (slab - m3.Manifold.batch_boolean(bodies, m3.OpType.Add)).volume() / size.min()


def thickness(m, n=8000):
    """Distance through the material, inward from random surface points."""
    pts, idx = trimesh.sample.sample_surface(m, n, seed=1)
    d = -m.face_normals[idx]
    hit, ray, _ = m.ray.intersects_location(pts + d * 1e-3, d, multiple_hits=False)
    return np.linalg.norm(hit - pts[ray], axis=1)


def open_area(solid, axis, at, region):
    """Free area of a wall inside a rectangle, mm2, from a section through its middle."""
    lo, hi = list(region[0]), list(region[1])
    lo.insert(axis, at - .05)
    hi.insert(axis, at + .05)
    b = box(*[v for p in zip(lo, hi) for v in p])
    wall = b & solid
    full = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])
    return (full - sum(s.volume for s in wall.solids())) / .1


def main():
    parts = build()
    say(f"board-interface.json {IFACE['version']}, {IFACE['status'][:60]}")
    say("\n== printing, limit 250 mm including brim")
    total = 0
    for n, s in parts.items():
        b = on_bed(n, s).bounding_box().size
        m = mesh(s)
        t = thickness(m)
        thin = float((t < .84).mean())      # two 0.42 mm lines
        copies = PARTS[n][2]
        total += copies * s.volume / 1000
        report(max(b.X, b.Y) + 2 * BRIM <= BED and b.Z <= BED,
               f"{n}: {b.X:.1f} x {b.Y:.1f} x {b.Z:.1f} mm, {s.volume / 1000:.0f} cm3, {copies} needed")
        report(m.is_watertight and len(s.solids()) == 1 and thin < .01,
               f"{n}: one closed solid, walls {np.percentile(t, 1):.2f} mm at the 1st percentile")
    say(f"plastic for the default build: {total:.0f} cm3, {total * 1.18:.0f} g of PC FR at full density")

    b = {k: body(v) for k, v in parts.items()}
    lids = {1: "duct_lid_1slot", 2: "duct_lid_2slot"}
    fixed = {k: v for k, v in b.items() if k not in (*lids.values(), "module_stop")}
    fixed |= {f"stop {i + 1}": body(s) for i, s in enumerate(stops())}
    bought = placeholder_board() | plugs() | fan_blocks() | {"enclosure": enclosure()}
    fixed |= {k: body(v) for k, v in bought.items()}

    def clear(name, moving, others, steps, good):
        stuck = {k for dz in steps for k, s in others.items() if overlap(moving.translate((0, 0, float(dz))), s) > .5}
        report(not stuck, f"{name}: {good}" + (f"; blocked by {sorted(stuck)}" if stuck else ""))

    say("\n== collisions with everything in place")
    hits = [(p, q, v) for p, q in itertools.combinations(fixed, 2) if (v := overlap(fixed[p], fixed[q])) > .5]
    report(not hits, "fixed parts: " + (", ".join(f"{p} / {q} {v:.0f} mm3" for p, q, v in hits) or f"{len(fixed)} bodies clear"))
    cards = {"BF2 25G as scaled from the photo": (1, bf2()), "any one-slot card": (1, envelope(1)),
             "any two-slot card with an 8-pin plug": (2, envelope(2) | {"plug": power_plug()})}
    for name, (n, solids) in cards.items():
        c, lid = joined(solids), b[lids[n]]
        env = {k: v for k, v in fixed.items() if not (n == 2 and k == "slot_blank")} | {"lid": lid}
        hits = [(k, v) for k, s in env.items() if (v := overlap(c, s)) > .5]
        hits += [(f"lid / {k}", v) for k, s in fixed.items() if (v := overlap(lid, s)) > .5]
        report(not hits, f"{name}: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or "clear"))
        still = {k: v for k, v in env.items() if k not in ("hood", "bracket_clamp", "lid")}
        bare = joined({k: v for k, v in solids.items() if k != "plug"})
        clear(name, bare, still, range(2, 150, 3), "lifts straight out with hood, clamp and lid off")
        clear(name, lid, still | {"card": c}, range(1, 130, 3), "duct lid lowers over the seated card")
    c = joined(envelope(2) | {"plug": power_plug()})
    below = ("hood", "bay", "port_plate", "enclosure", "slot_blank", "stop 1", "stop 2", "stop 3", "stop 4")
    clear("hood", b["hood"], {k: v for k, v in fixed.items() if k not in below} | {"card": c, "lid": b[lids[2]]},
          range(2, 170, 3), "lowers over the finished inside")
    up = {k: v for k, v in fixed.items() if k in ("base", "port_panel", "tail_panel", "board", "slot")}
    clear("partition with tail duct", b["partition"] + b["tail_duct"], up, range(2, 160, 3), "lowers in after the board and panels")
    say("\n== duct, BF2 25G, mm2, before foam")
    c = joined(bf2())
    wall = [b["partition"], b["tail_duct"], b[lids[1]], c, fixed["slot"], fixed["board"]]
    say(f"over and under the heatsink at the gate: {gap((120.9, PART_Y1, 11.3), (121.1, -.8, CARD_TOP), wall):.0f}")
    say(f"around the card's tail edge: {gap((136, -.1, 12), (DUCT_X1, .1, LID_Z0), wall):.0f}")
    say(f"through the partition: {(OPENING[1] - OPENING[0]) * (OPENING[3] - OPENING[2]):.0f}; at the heatsink's tail face: "
        f"{gap((134.6, PART_Y1, 14.3), (134.8, -.8, LID_Z0), wall):.0f}")
    say("\n== open area, mm2")
    top = open_area(parts["hood"], 2, IN_Z1 + WALL / 2, ((20, -42), (LEN - 20, 26)))
    side = open_area(parts["hood"], 1, IN_Y1 + WALL / 2, ((20, 10), (196, 132)))
    tail = open_area(parts["tail_panel"], 0, LEN + PANEL / 2, ((-40, 5), (26, 131)))
    blank = open_area(parts["slot_blank"], 0, .8, ((-35.5, 0), (-18, 105)))
    jet = np.pi / 4 * JET_D ** 2
    intake = open_area(parts["hood"], 1, IN_Y0 - WALL / 2, ((FAN_X - 60, FAN_Z - 60), (FAN_X + 60, FAN_Z + 60)))
    floor = open_area(parts["base"], 2, BOTTOM + 2, ((24, -84), (164, 4)))
    say(f"exhaust: top {top:.0f}, solder side {side:.0f}, tail {tail:.0f}, beside the ports {blank:.0f}; total {top + side + tail + blank:.0f}")
    say(f"fan intake {intake:.0f} of 11310; floor {floor:.0f}; port jet {jet:.0f}; board bleed {(BLEED[1] - BLEED[0]) * BLEED[2]:.0f}")
    say(f"\n{len(fails)} failures")
    (HERE / "check.txt").write_text("\n".join(lines) + "\n")
    sys.exit(bool(fails))


if __name__ == "__main__":
    main()
