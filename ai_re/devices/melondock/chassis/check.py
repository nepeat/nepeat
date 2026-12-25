"""Check outside size, printed sizes, wall thickness, collisions, card removal, assembly order and openings.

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

from bought import (CABLE_D, bf2, board_allowance, cbox, enclosure, envelope, eps_lead, eps_socket, eps_wires, fan_blocks, foam,
                    oculink_path, panel_parts, placeholder_board, plug_bodies, power_plug, tube)
from chassis import GRILLE, LOW_VENT, PARTS, PORTS_Y, TOP_VENT, build, on_bed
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
    if isinstance(solid, trimesh.Trimesh):
        return solid
    v, f = solid.tessellate(tol, 0.3)
    m = trimesh.Trimesh(np.array([[p.X, p.Y, p.Z] for p in v]), np.array(f))
    m.merge_vertices()
    return m


def body(solid):
    m = mesh(solid)
    r = m3.Manifold(m3.Mesh(np.asarray(m.vertices, np.float32), np.asarray(m.faces, np.uint32)))
    assert r.status() == m3.Error.NoError and r.volume() > 0, r.status()
    return r


def whole(s):
    """One manifold from a solid, a compound, a mesh or a dict of them."""
    parts = s.values() if isinstance(s, dict) else [s]
    out = [body(k) for p in parts for k in ([p] if isinstance(p, trimesh.Trimesh) else p.solids())]
    return m3.Manifold.batch_boolean(out, m3.OpType.Add)


def overlap(a, b):
    return (a ^ b).volume()


def thickness(m, n=8000):
    """Distance through the material, inward from random surface points."""
    pts, idx = trimesh.sample.sample_surface(m, n, seed=1)
    d = -m.face_normals[idx]
    hit, ray, _ = m.ray.intersects_location(pts + d * 1e-3, d, multiple_hits=False)
    return np.linalg.norm(hit - pts[ray], axis=1)


def free(lo, hi, bodies):
    """Free area of a thin slab, mm2, between the given bodies."""
    size = np.subtract(hi, lo)
    slab = m3.Manifold.cube(size.tolist()).translate(tuple(float(v) for v in lo))
    return (slab - m3.Manifold.batch_boolean(bodies, m3.OpType.Add)).volume() / size.min()


def curve(path):
    """Length and smallest bend radius of a sampled path."""
    a = np.gradient(path, axis=0)
    b = np.gradient(a, axis=0)
    k = np.linalg.norm(np.cross(a, b), axis=1) / np.linalg.norm(a, axis=1) ** 3
    return np.linalg.norm(np.diff(path, axis=0), axis=1).sum(), 1 / np.sort(k[8:-8])[-3]


def main():
    parts = build()
    b = {k: whole(v) for k, v in parts.items()}
    say(f"board-interface.json {IFACE['version']}, {IFACE['date']}")

    say("\n== outside size, limits from spec.md A12 and A13")
    case = m3.Manifold.batch_boolean([v for k, v in b.items() if k != "usb_rest"] + [whole(fan_blocks())], m3.OpType.Add)
    x0, y0, z0, x1, y1, z1 = case.bounding_box()
    report(x1 - x0 <= 250 and y1 - y0 <= 430, f"case {y1 - y0:.1f} wide, {x1 - x0:.1f} deep; the card's bracket tab reaches {X0 - TAB_X:.1f} further forward")
    strip = m3.Manifold.cube([X1 - 178, Y1 - DUCT_Y[0] + 5, 99]).translate((178.0, DUCT_Y[0], -9.0))
    outside, inside = (case - strip).bounding_box(), (case ^ strip).bounding_box()
    report(outside[5] <= 39.5 + 1e-3, f"{outside[5]:.1f} high outside the fan strip, screw heads flush, 1.0 of feet included")
    report(inside[5] <= 41 + 1e-3 and inside[2] > 0.3, f"{inside[5]:.1f} high at the fans, {inside[2]:.1f} clear of the shelf")

    say("\n== printing, limit 250 mm including brim")
    total = 0
    for n, s in parts.items():
        q = on_bed(n, s).bounding_box().size
        m = mesh(s)
        t = thickness(m)
        thin = float((t < .84).mean())      # two 0.42 mm lines
        total += PARTS[n][3] * s.volume / 1000
        report(max(q.X, q.Y) + 2 * BRIM <= BED + .01 and q.Z <= BED, f"{n}: {q.X:.1f} x {q.Y:.1f} x {q.Z:.1f} mm on the bed, {s.volume / 1000:.0f} cm3")
        report(m.is_watertight and len(s.solids()) == 1 and thin < .01,
               f"{n}: one closed solid, walls {np.percentile(t, 1):.2f} mm at the 1st percentile")
    say(f"plastic: {total:.0f} cm3, {total * 1.18:.0f} g of PC FR at full density")

    board = placeholder_board()
    fans = {k: whole(v) for k, v in fan_blocks().items()}
    row1, row2 = [{k: v for k, v in fans.items() if (int(k[-1]) > 3) == r} for r in (False, True)]
    fixed = b | fans | {k: whole(v) for k, v in (board | plug_bodies() | panel_parts()).items()}
    fixed |= {"enclosure": whole(enclosure()), "12 V socket": whole(eps_socket())}
    path, wires = oculink_path(), eps_wires()
    fixed |= {"OCuLink cable": body(tube(path, CABLE_D))} | {f"12 V wire {i + 1}": body(tube(w, 2.1, 8)) for i, w in enumerate(wires)}

    say("\n== collisions with everything in place")
    joined = {frozenset(p) for p in (("J1 plug", "OCuLink cable"), ("enclosure plug", "OCuLink cable"))}
    hits = [(p, q, v) for p, q in itertools.combinations(fixed, 2) if frozenset((p, q)) not in joined and (v := overlap(fixed[p], fixed[q])) > .5]
    report(not hits, "without the card: " + (", ".join(f"{p} / {q} {v:.0f} mm3" for p, q, v in hits) or f"{len(fixed)} bodies clear"))
    cards = {"BF2 25G as scaled from the photo": bf2(), "any one-slot card within the CEM limits": envelope()}
    cards = {k: whole(v) for k, v in cards.items()}
    for name, c in cards.items():
        hits = [(k, v) for k, s in fixed.items() if (v := overlap(c, s)) > .5]
        report(not hits, f"{name}: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or "clear"))
    allowed = whole(board_allowance())
    near = {k: v for k, v in fixed.items() if k in b or k in ("button", "led 1", "led 2", "led 3", "enclosure", "OCuLink cable")}
    hits = [(k, v) for k, s in (near | cards).items() if (v := overlap(allowed, s)) > .5]
    report(not hits, "the space chassis-interface.md gives the board: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or "nothing else is in it"))

    def moves(name, moving, others, steps, good):
        stuck = {k for d in steps for k, s in others.items() if overlap(moving.translate(tuple(float(v) for v in d)), s) > .5}
        report(not stuck, f"{name}: {good}" + (f"; blocked by {sorted(stuck)}" if stuck else ""))

    up = lambda a, z, s=2.0: [(0, 0, v) for v in np.arange(a, z, s)]
    without = lambda *names: {k: v for k, v in fixed.items() if k not in names}
    say("\n== the card, with only its lid off")
    for name, c in cards.items():
        still = without("lid_card")
        steps = [(0, v, 0) for v in np.arange(0, SLIDE + .1, 1)] + [(0, SLIDE, v) for v in np.arange(1, 45, 1.5)]
        moves(name, c, still, steps, f"slides {SLIDE:.0f} from the socket, then lifts out past the cables and fans")
        moves(name, b["lid_card"], still | {"card": c}, up(.5, 45, 1.5), "the lid lowers over the seated card")
    plug = whole({"p": power_plug()})
    hits = [k for k, v in without("fan_plate", *row1).items() if overlap(plug, v) > .5]
    report(not hits, "a card's own 8-pin plug fits when the inner fan row is left out" + (f"; hits {hits}" if hits else ""))

    say("\n== service")
    cassette = m3.Manifold.batch_boolean([b["fan_plate"], *row1.values()], m3.OpType.Add)
    c = cards["BF2 25G as scaled from the photo"]
    moves("inner fans", cassette, without("lid_card", "fan_plate", *row1) | {"card": c}, up(.5, 48), "lift out with the card's lid off")
    back = m3.Manifold.batch_boolean([b["rear_panel"], *row2.values()], m3.OpType.Add)
    moves("rear panel with the outer fans", back, without("rear_panel", *row2) | {"card": c}, [(v, 0, 0) for v in np.arange(.5, 60, 1.5)],
          "comes off backwards, both lids and the 12 V socket stay")
    lead = body(eps_lead())
    hits = [k for k, v in fixed.items() if overlap(lead, v) > .5]
    report(not hits, "12 V lead: plug and latch clear the rear panel, unplugs with the case closed" + (f"; hits {hits}" if hits else ""))

    say("\n== assembly order")
    trays = {k: b[k] for k in ("tray_card", "tray_tb")}
    bare = whole(board)
    moves("our board", bare, trays, up(.5, 45), "lowers into its tray")
    moves("Thunderbolt enclosure", fixed["enclosure"], trays, up(.5, 45), "lowers into its tray")
    nose = m3.Manifold.batch_boolean([b["front_panel"], *(fixed[k] for k in ("button", "led 1", "led 2", "led 3"))], m3.OpType.Add)
    moves("front panel with button and lights", nose, trays | {"board": bare, "enclosure": fixed["enclosure"]},
          [(-v, 0, 0) for v in np.arange(.5, 40, 1.5)], "goes on from the front after both")
    front = trays | {"front panel": b["front_panel"]}
    moves("12 V socket", fixed["12 V socket"], front, up(.5, 30), "lowers into its cradle")
    moves("rear panel", back, front | {"12 V socket": fixed["12 V socket"], "board": bare, "clamp": b["socket_clamp"]}, [(v, 0, 0) for v in np.arange(.5, 60, 1.5)],
          "goes on after the 12 V socket")
    tb = without("lid_tb", "lid_card", "usb_rest")
    hinge = np.array([0.0, 0.0, LID])
    stuck = set()
    for a in np.arange(.5, 6.1, .5):
        turned = b["lid_tb"].translate(tuple(-hinge)).rotate((0, -float(a), 0)).translate(tuple(hinge))
        stuck |= {k for k, s in tb.items() if overlap(turned, s) > .5}
    report(not stuck, "Thunderbolt lid: front tongue goes into the front panel, then the back swings down" + (f"; blocked by {sorted(stuck)}" if stuck else ""))

    say("\n== cables")
    n, r = curve(path)
    report(r >= 29.5, f"round OCuLink cable, {CABLE_D} thick: {n + 66:.0f} mm with both plugs, tightest bend {r:.0f}, limit 30")
    n = [curve(w)[0] for w in wires]
    report(True, f"12 V extension: {min(n):.0f} to {max(n):.0f} mm of wire between the connectors as drawn")

    say("\n== openings, mm2")
    f = whole(foam())
    wall = [b["tray_card"], b["lid_card"], b["front_panel"], c, f, *(whole(v) for v in board.values())]
    x = sum(GATE_X) / 2
    total = free((x - .05, SIDE_Y[0], FLOOR), (x + .05, 105.5, LID), wall)
    fin_gap = free((x - .05, SINK_Y[0], CARD_HIGH), (x + .05, SINK_Y[1], SINK_TOP), wall)
    jets = sum((j[1] - j[0]) * (j[3] - j[2]) for j in JETS)
    say(f"at the gate, x {x:.0f}, foam in place: {jets:.0f} of slots over the port cages, {fin_gap:.0f} between and under the heatsink's blocks, "
        f"{total - fin_gap - jets:.0f} of other gaps")
    say(f"holes to our board, less the board's edge: {sum((b_ - a) * (d - c_ - BOARD_T) for a, b_, c_, d in BLEED):.0f}")
    say(f"plenum in front of the fins: {free((150, SIDE_Y[1], FLOOR), (150.1, 105.5, LID), wall):.0f}; beside the card's tail {free((172.4, SIDE_Y[1], FLOOR), (172.5, 105.5, LID), wall):.0f}")
    xs = X0 / 2
    bar = free((xs - .05, PORTS_Y[0], BRACKET_Z[1] - .5), (xs + .05, PORTS_Y[1], LID), [b["lid_card"], b["front_panel"]])
    grille = free((xs - .05, GRILLE[0], GRILLE[2]), (xs + .05, GRILLE[1], GRILLE[3]), [b["front_panel"]])
    low, high = (free((xs - .05, v[0], v[2]), (xs + .05, v[1], v[3]), [b["front_panel"]]) for v in (LOW_VENT, TOP_VENT))
    blanked = [c, whole(cbox(-2, 3, 20, 33, 0, 10)), whole(cbox(-2, 3, 36.9, 49, 0, 10)), whole(cbox(-2, 3, 57, 73.5, 0, 13.4))]
    vents = free((.4, 5, CARD_HIGH), (.5, 97, BRACKET_Z[1]), blanked)
    say(f"front: over the bracket {bar:.0f}, grille {grille:.0f}, bracket's own vents {vents:.0f}, sum {bar + grille + vents:.0f}; below the enclosure {low:.0f}, above it {high:.0f}")
    rear = free((X1 - 1.05, DUCT_Y[1], .5), (X1 - .95, Y1 - 1, 40.9), [b["rear_panel"]])
    say(f"rear intake, three guards: {rear:.0f}")
    say(f"\n{len(fails)} failures")
    (HERE / "check.txt").write_text("\n".join(lines) + "\n")
    sys.exit(bool(fails))


if __name__ == "__main__":
    main()
