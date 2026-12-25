"""Check outside size, printed sizes, wall thickness, collisions, card removal, assembly order and openings.

Run: uv run check.py [melondock-board.step]          (writes check.txt)

Our board is made of plain blocks from board-interface.json. With the STEP file exported by kicad-cli, every
part of the real layout and the screw holes are checked as well.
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
from build123d import Axis, import_step

from bought import (LEAD, LEAD_D, bf2, board_allowance, board_blocks, cable_ties, cbox, envelope, eps_lead, eps_socket, eps_wires, fan_blocks,
                    fan_leads, foam, foam_strips, inserts, length, lower_edge, oculink_plug, panel_leads, panel_parts, plug_bodies, screws, sensor, tube)
from chassis import GRILLE, PARTS, PORTS_Y, SIDE_SLOT, box, build, on_bed, plan
from params import *

BED, BRIM = 250.0, 5.0
fails, lines = [], []
# Rogers BISCO BF-1000: pressure in kPa when squeezed by that share of its thickness, read from the maker's curves,
# https://www.stockwell.com/data-sheets/cfd-curves-silicone-foams.pdf
SQUEEZE, KPA = [0, .10, .25, .40, .55], [0, 8.8, 17.9, 24.8, 42.5]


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


def in_slot(r):
    """Whether a body lies inside the socket's mouth, where its contacts press on the card's edge."""
    s = IFACE["socket"]
    x0, y0, z0, x1, y1, z1 = r.bounding_box()
    mid = BOARD_TOP + s["card_centre_plane_z_mm"]
    return bx(s["body_x_mm"][0]) < x0 and x1 < bx(s["body_x_mm"][1]) and -s["insertion_depth_mm"] < y0 and y1 < 0 and mid - 1 < z0 and z1 < mid + 1


def boxes_meet(a, b):
    p, q = a.bounding_box(), b.bounding_box()
    return all(p[i] < q[i + 3] and q[i] < p[i + 3] for i in range(3))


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
    """Length and smallest bend radius of a path, sampled again every millimetre."""
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    path = np.stack([np.interp(np.arange(0, s[-1], 1.0), s, path[:, i]) for i in range(3)], 1)
    a = np.gradient(path, axis=0)
    b = np.gradient(a, axis=0)
    k = np.linalg.norm(np.cross(a, b), axis=1) / np.linalg.norm(a, axis=1) ** 3
    return s[-1], 1 / np.sort(k[4:-4])[-3]


def main():
    parts = build()
    b = {k: whole(v) for k, v in parts.items()}
    say(f"board-interface.json {IFACE['version']}, {IFACE['date']}")

    say("\n== outside size, limits from spec.md A12 and A13")
    case = m3.Manifold.batch_boolean([v for k, v in b.items() if k != "cable_support"] + [whole(fan_blocks())], m3.OpType.Add)
    x0, y0, z0, x1, y1, z1 = case.bounding_box()
    report(x1 - x0 <= 250 and y1 - y0 <= 430, f"case {y1 - y0:.1f} wide, {x1 - x0:.1f} deep; the card's bracket tab reaches {X0 - TAB_X:.1f} further forward, the OCuLink cable's support {SHELF:.0f}")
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

    board = board_blocks()
    if len(sys.argv) > 1:
        real = [body(k).translate((BOARD["x0"], 0.0, BOARD_TOP - 1.55)) for k in import_step(sys.argv[1]).solids()]
        ends = np.array([r.bounding_box() for r in real])
        x0, y0, _, x1, y1, _ = max(real, key=lambda r: r.volume()).bounding_box()          # the bare board
        z0, z1 = ends[:, 2].min(), ends[:, 5].max()
        report(abs(x0 - BOARD["x0"]) < .1 and abs(x1 - BOARD["x1"]) < .1 and abs(y0 - BOARD["y0"]) < .1 and abs(y1) < .1,
               f"board from {Path(sys.argv[1]).name}: {len(real)} bodies, outline as in board-interface.json, {BOARD_TOP - BOARD_T - z0:.2f} below and {z1 - BOARD_TOP:.1f} above")
        pins = [m3.Manifold.cylinder(BOARD_T + 2, 1.5, 1.5, 32).translate((x, y, BOARD_TOP - BOARD_T - 1)) for x, y in HOLES]
        shut = [f"{x - bx(0):.1f}, {-y:.1f}" for (x, y), q in zip(HOLES, pins) if sum(overlap(r, q) for r in real if boxes_meet(r, q)) > .01]
        report(not shut, f"{len(HOLES)} screw holes are drilled in the real board and take a 3.0 pin" + (f"; closed at {shut}" if shut else ""))
    else:
        real = []
    fans = {k: whole(v) for k, v in fan_blocks().items()}
    row1, row2 = [{k: v for k, v in fans.items() if (int(k[-1]) > 3) == r} for r in (False, True)]
    fixed = b | fans | {k: whole(v) for k, v in (board | plug_bodies() | panel_parts()).items()}
    fixed |= {"12 V socket": whole(eps_socket()), "sensor": whole(sensor()), "OCuLink cable's ties": whole(cable_ties())}
    wires = eps_wires()
    fixed |= {f"12 V wire {i + 1}": body(tube(w, 2.1, 8)) for i, w in enumerate(wires)}
    fan_paths = fan_leads()
    leads = {f"fan lead {i}": body(tube(w, LEAD_D, 12)) for i, w in fan_paths.items()}
    leads |= {f"panel wire {i + 1}": body(tube(w, 1.2, 8)) for i, w in enumerate(panel_leads())}
    metal = {g: [body(k) for k in c.solids()] for g, c in screws().items()}
    fixed |= {f"{g} screw or nut {i + 1}": k for g, c in metal.items() for i, k in enumerate(c)}

    say("\n== screws, nuts and inserts")
    sunk, stripped, thin = [], [], []
    joined = {g: m3.Manifold.batch_boolean(c, m3.OpType.Add) for g, c in metal.items()}
    all_inserts = inserts()
    for part, k, g in all_inserts:
        x0, y0, z0, x1, y1, z1 = (v := body(k)).bounding_box()
        at = f"{part} {(x0 + x1) / 2:.0f}, {(y0 + y1) / 2:.0f}, {(z0 + z1) / 2:.0f}"
        others = sum(overlap(v, t) for n, t in fixed.items() if " screw " not in n)
        grip = overlap(v, joined[g]) / (np.pi / 4 * 2.9 ** 2)
        size, axis = np.array([x1 - x0, y1 - y0, z1 - z0]), int(np.argmax(np.abs(np.array([x1 - x0, y1 - y0, z1 - z0]) - (INSERT - .1))))
        ring = m3.Manifold.cylinder(size[axis] - 1, 3.2, 3.2, 40, True) - m3.Manifold.cylinder(9, 2.05, 2.05, 40, True)
        ring = ring.rotate(((0, 90, 0), (90, 0, 0), (0, 0, 0))[axis]).translate(((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
        held = overlap(ring, b[part]) / ring.volume()
        sunk += [at] if others > .5 else []
        stripped += [f"{at}: {grip:.1f}"] if grip < 2.9 else []
        thin += [f"{at}: {held:.0%}"] if held < .8 else []
    report(not sunk, f"{len(all_inserts)} inserts sit in their holes" + (f"; not free: {sunk}" if sunk else ""))
    report(not stripped, "every screw holds at least 2.9 of its insert" + (f"; {stripped}" if stripped else ""))
    report(not thin, "1.2 of plastic round at least 80% of every insert" + (f"; {thin}" if thin else ""))

    say("\n== collisions with everything in place")
    tight = [k for k in fixed if k.endswith(" plug") and k[:3] in ("J21", "J22", "J23", "J24", "J25", "J26", "J7 ", "J8 ", "J9 ")] + ["button", "led 1", "led 2", "led 3"]
    hits = [(p, q, v) for p, q in itertools.combinations(fixed, 2) if (v := overlap(fixed[p], fixed[q])) > .5]
    report(not hits, "without the card: " + (", ".join(f"{p} / {q} {v:.0f} mm3" for p, q, v in hits) or f"{len(fixed)} bodies clear, screws and nuts included"))
    hits = [(p, q, v) for p, s in leads.items() for q, t in fixed.items() if (v := overlap(s, t)) > .1]
    report(not hits, "fan leads and panel wires against everything else: " + (", ".join(f"{p} / {q} {v:.1f} mm3" for p, q, v in hits) or f"{len(leads)} clear"))
    hits = [(p, q, v) for p, q in itertools.combinations(leads, 2) if (v := overlap(leads[p], leads[q])) > .1]
    report(not hits, "fan leads and panel wires against each other: " + (", ".join(f"{p} / {q} {v:.1f} mm3" for p, q, v in hits) or "clear"))
    if real:
        rest = {k: v for k, v in (fixed | leads).items() if k not in board and k not in tight and k != "J2 plug"}
        hits = [(k, v) for k, s in rest.items() if (v := sum(overlap(r, s) for r in real if boxes_meet(r, s))) > .5]
        report(not hits, "every part of the real board: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or f"clear of {len(rest)} other bodies"))
    cards = {"BF2 25G as scaled from NVIDIA's drawing and the photo": bf2(), "any one-slot card within the CEM limits": envelope()}
    cards = {k: whole(v) for k, v in cards.items()}
    for name, c in cards.items():
        hits = [(k, v) for k, s in fixed.items() if (v := overlap(c, s)) > .5]
        touching = [r for r in real if boxes_meet(r, c) and overlap(r, c) > .05]
        springs = [r for r in touching if r.volume() < 2 and in_slot(r)]
        hits += [("the real board", v) for v in [sum(overlap(r, c) for r in touching if r not in springs)] if v > .5]
        report(not hits, f"{name}: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or "clear")
               + (f"; pressed by {len(springs)} of the socket's contacts" if springs else ""))
    allowed = whole(board_allowance())
    near = {k: v for k, v in fixed.items() if k in b or k in ("button", "led 1", "led 2", "led 3", "sensor")}
    hits = [(k, v) for k, s in (near | cards).items() if (v := overlap(allowed, s)) > .5]
    report(not hits, "the space chassis-interface.md gives the board: " + (", ".join(f"{k} {v:.0f} mm3" for k, v in hits) or "nothing else is in it"))

    def moves(name, moving, others, steps, good):
        stuck = {k for d in steps for k, s in others.items() if overlap(moving.translate(tuple(float(v) for v in d)), s) > .5}
        report(not stuck, f"{name}: {good}" + (f"; blocked by {sorted(stuck)}" if stuck else ""))

    up = lambda a, z, s=2.0: [(0, 0, v) for v in np.arange(a, z, s)]
    without = lambda *names: {k: v for k, v in fixed.items() if k not in names and k.split(" screw ")[0] not in names}    # a part's name takes its screws along
    say("\n== the card, with only its lid off")
    for name, c in cards.items():
        still = without("lid", "lid_to_rear")
        steps = [(0, v, 0) for v in np.arange(0, SLIDE + .1, 1)] + [(0, SLIDE, v) for v in np.arange(1, 45, 1.5)]
        moves(name, c, still, steps, f"slides {SLIDE:.0f} from the socket, then lifts out past the cables and fans")
        moves(name, b["lid"], still | leads | {"card": c}, up(.5, 45, 1.5), "the lid lowers over the seated card")
    if real:
        s = IFACE["socket"]["body_x_mm"]
        parts_near = [r for r, e in zip(real, ends) if e[3] < bx(s[0]) and e[1] > -30 and e[5] > BOARD_TOP + .1] + metal["board"]
        near_card = m3.Manifold.batch_boolean(parts_near, m3.OpType.Add)
        *tabs, ear = (body(k) for k in lower_edge())
        room = [min(k.translate((0.0, float(v), 0.0)).min_gap(near_card, 20.0) for k in q for v in np.arange(0, SLIDE + .1, 1)) for q in (tabs, [ear])]
        report(room[0] >= 2 and room[1] >= .5, f"BF2: its two lower tabs stay {room[0]:.1f} from every part and screw head on our board, seated and while it slides; the bracket's ear {room[1]:.1f}, at H1's screw")
    say("\n== service")
    cassette = m3.Manifold.batch_boolean([b["fan_plate"], *row1.values(), *metal["fans_inner"]], m3.OpType.Add)
    c = cards["BF2 25G as scaled from NVIDIA's drawing and the photo"]
    moves("inner fans", cassette, without("lid", "lid_to_rear", "fan_plate", "fans_inner", *row1) | {"card": c}, up(.5, 48), "lift out with the lid off")
    back = m3.Manifold.batch_boolean([b["rear_panel"], *row2.values(), *metal["fans_outer"]], m3.OpType.Add)
    moves("rear panel with the outer fans", back, without("rear_panel", "lid_to_rear", "fans_outer", *row2) | {"card": c}, [(v, 0, 0) for v in np.arange(.5, 60, 1.5)],
          "comes off backwards, the lid and the 12 V socket stay")
    lead = body(eps_lead())
    hits = [k for k, v in fixed.items() if overlap(lead, v) > .5]
    report(not hits, "12 V lead: plug and latch clear the rear panel, unplugs with the case closed" + (f"; hits {hits}" if hits else ""))

    say("\n== assembly order")
    trays = {"tray": b["tray"]}
    bare = m3.Manifold.batch_boolean(real, m3.OpType.Add) if real else whole(board)
    moves("our board", bare, trays, up(.5, 45), "lowers into its tray")
    nose = m3.Manifold.batch_boolean([b["front_panel"], *(fixed[k] for k in ("button", "led 1", "led 2", "led 3", "sensor"))], m3.OpType.Add)
    moves("front panel with button and lights", nose, trays | {"board": bare, "board screws": joined["board"]},
          [(-v, 0, 0) for v in np.arange(.5, 40, 1.5)], "goes on from the front after the board")
    keys = m3.Manifold.batch_boolean([m3.Manifold.cylinder(60, 3.2, 3.2, 32).translate((x, y, BOARD_TOP + LUG_T + .1)) for x, y in FRONT_HOLES], m3.OpType.Add)
    hits = [k for k, v in (trays | {"front panel": nose}).items() if overlap(keys, v) > .5]
    report(not hits, "front panel: a 6.4 thick screwdriver reaches the screws of its lugs from above" + (f"; hits {hits}" if hits else ""))
    front = trays | {"front panel": b["front_panel"]}
    moves("12 V socket", fixed["12 V socket"], front, up(.5, 30), "lowers into its cradle")
    moves("rear panel", back, front | {"12 V socket": fixed["12 V socket"], "board": bare, "clamp": b["socket_clamp"], "clamp screws": joined["socket_clamp"]}, [(v, 0, 0) for v in np.arange(.5, 60, 1.5)],
          "goes on after the 12 V socket")
    say("\n== cables")
    ties = "OCuLink cable's ties"
    for kind, text in (("largest", f"the largest housing SFF-8611 allows, {PLUG[0]} x {PLUG[1]} x {PLUG[2]:.0f} with its flex relief and a round 7 mm cable"),
                       ("flat", "a common 16.9 x 7 x 20 one with a flat 13 x 5 cable")):
        plug = {k: whole(v) for k, v in oculink_plug(kind).items()}
        around = {k: v for k, v in fixed.items() if k != ties} | {ties: whole(cable_ties(kind))}
        hits = [f"{k} / {n}" for k, c in plug.items() for n, v in around.items() if overlap(c, v) > .1]
        report(not hits, f"OCuLink: {text} clears the front, the support and J1" + (f"; hits {hits}" if hits else ""))
        moves("OCuLink", plug["OCuLink plug"], without(ties), [(-v, 0, 0) for v in np.arange(0, 45, 1.5)], "with the ties cut, the plug pulls straight out of the closed case")
        x, y, z, f = PORT[0] - SEAT, PORT[1], PORT[2] - PLUG_LOW + PLUG[1] + .1, FINGER[2] - .1
        tip = body(plan([(f, z), (f, z + 5), (f - 7.5, z + 14), (f - 25, z + 31.5), (f - 25, z + 13), (f - 12, z)], -8.5, 8.5).rotate(Axis.X, 90).translate((0, y, 0)))
        hits = [k for k, v in (around | leads).items() if overlap(tip, v) > .1]
        report(not hits, f"OCuLink: a fingertip 17 wide and 13 thick, held at 45 degrees, gets to {x - f:.1f} from the front of the housing" + (f"; hits {hits}" if hits else ""))
    say(f"OCuLink: receptacle's face {PORT[0] - X0:.1f} behind the outside of the front panel, middle of the plug {PORT[2] - BOARD_TOP:.1f} above our board")
    n = {i: length(w) for i, w in fan_paths.items()}
    report(max(n.values()) <= LEAD - 15, f"fan leads: {min(n.values()):.0f} to {max(n.values()):.0f} mm as drawn, of their own {LEAD:.0f}")
    r = min(curve(w)[1] for w in fan_paths.values())
    report(r >= 4, f"fan leads: tightest bend {r:.1f}")
    f = [length(w) for w in panel_leads()]
    report(max(f) <= 150, f"button, light and sensor wires: up to {max(f):.0f} mm as drawn, 150 planned")
    n = [curve(w)[0] for w in wires]
    report(True, f"12 V extension: {min(n):.0f} to {max(n):.0f} mm of wire between the connectors as drawn")

    say(f"\n== foam: strips of {FOAM_T} mm BF-1000 as squeezed in the closed case")
    solid = {k: v for k, v in fixed.items() if " screw " not in k} | {"card": c}
    everything = m3.Manifold.batch_boolean(list(solid.values()), m3.OpType.Add)
    push = {}
    for name, (b_, axis, between) in foam_strips().items():
        lo, hi = np.array(b_[::2]), np.array(b_[1::2])
        hits = [k for k, v in solid.items() if overlap(body(box(*b_)), v) > .5]
        gap, touch = hi[axis] - lo[axis], []
        for at in (lo[axis] - .25, hi[axis] + .15):              # what lies 0.2 behind each face
            p, q = lo.copy(), hi.copy()
            p[axis], q[axis] = at, at + .1
            touch.append(1 - free(p, q, [everything]) / np.prod(np.delete(hi - lo, axis)))
        squeeze = 1 - gap / FOAM_T
        newton = np.interp(squeeze, SQUEEZE, KPA) * min(touch) * np.prod(np.delete(hi - lo, axis)) / 1000
        push[between] = push.get(between, 0) + newton
        report(not hits and .2 <= squeeze <= .55 and min(touch) >= .5,
               f"{name}: gap {gap:.2f}, squeezed by {squeeze:.0%}, {newton:.1f} N, backed over {touch[0]:.0%} and {touch[1]:.0%} of its faces" + (f"; runs into {hits}" if hits else ""))
    down, up_, lift = push["card and lid"], push["tray and card"], push["card and lid"] + push["tray and lid"]
    report(lift <= 20 and down > up_, f"together they lift the lid with {lift:.0f} N, and press the card down with {down:.0f} N against {up_:.0f} N from below")
    say("the heatsink's height is known to about 1 mm: its strip is then squeezed by " + " to ".join(f"{1 - (GATE_Z - SINK_TOP + d) / FOAM_T:.0%}" for d in (1, -1)))

    say("\n== openings, mm2")
    f = whole(foam())
    wall = [b["tray"], b["lid"], b["front_panel"], c, f, *(whole(v) for v in board.values())]
    x = sum(GATE_X) / 2
    total = free((x - .05, SIDE_Y[0], FLOOR), (x + .05, 105.5, LID), wall)
    fin_gap = free((x - .05, SINK_Y[0], CARD_HIGH), (x + .05, SINK_Y[1], SINK_TOP), wall)
    jets = sum((j[1] - j[0]) * (j[3] - j[2]) for j in JETS)
    say(f"at the gate, x {x:.0f}, foam in place: {jets:.0f} of slots over the port cages, {fin_gap:.0f} between and under the heatsink's blocks, "
        f"{total - fin_gap - jets:.0f} of other gaps")
    say(f"holes to our board, less the board's edge: {sum((b_ - a) * (d - c_ - BOARD_T) for a, b_, c_, d in BLEED):.0f}")
    say(f"plenum in front of the fins: {free((150, SIDE_Y[1], FLOOR), (150.1, 105.5, LID), wall):.0f}; beside the card's tail {free((172.4, SIDE_Y[1], FLOOR), (172.5, 105.5, LID), wall):.0f}")
    xs = X0 / 2
    bar = free((xs - .05, PORTS_Y[0], BRACKET_Z[1] - .5), (xs + .05, PORTS_Y[1], LID), [b["lid"], b["front_panel"]])
    grille = free((1.0, GRILLE[0], PORT_HOLE[2] + .5), (1.1, SIDE_SLOT[1] + .5, LID), [b["front_panel"]])
    plug = [whole(v) for v in oculink_plug("largest").values()]
    round_plug = free((-.35, PORT[1] - PORT_HOLE[0] / 2, PORT_HOLE[1]), (-.25, PORT[1] + PORT_HOLE[0] / 2, PORT_HOLE[2]), [b["front_panel"], *plug])
    blanked = [c, whole(cbox(-2, 3, 20, 33, 0, 10)), whole(cbox(-2, 3, 36.9, 49, 0, 10)), whole(cbox(-2, 3, 57, 73.5, 0, 13.4))]
    vents = free((.4, 5, CARD_HIGH), (.5, 97, BRACKET_Z[1]), blanked)
    say(f"front: over the bracket {bar:.0f}, grille {grille:.0f}, round the OCuLink plug {round_plug:.0f}, bracket's own vents {vents:.0f}, sum {bar + grille + round_plug + vents:.0f}")
    rear = free((X1 - 1.05, DUCT_Y[1], .5), (X1 - .95, Y1 - 1, 40.9), [b["rear_panel"]])
    say(f"rear intake, three guards: {rear:.0f}")
    say(f"\n{len(fails)} failures")
    (HERE / "check.txt").write_text("\n".join(lines) + "\n")
    sys.exit(bool(fails))


if __name__ == "__main__":
    main()
