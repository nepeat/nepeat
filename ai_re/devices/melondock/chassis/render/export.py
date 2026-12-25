"""Write the meshes the renders use. Run from the chassis folder:

    uv run render/export.py OUT [board.glb]

OUT gets one PLY per body and scene.json. With a GLB exported by kicad-cli (copper, mask and lettering
included), that board replaces the plain blocks made from board-interface.json.
"""
# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = ["build123d==0.15.0", "trimesh==5.*", "manifold3d==3.*", "numpy==2.*", "networkx", "rtree", "shapely"]
# ///
import json
import shutil
import sys
from pathlib import Path

import manifold3d as m3
import numpy as np
import trimesh
from build123d import Compound, Pos

sys.path.insert(0, str(Path(__file__).parent.parent))
from bought import (CABLE_D, LEAD_D, bf2, board_blocks, coil_tie, enclosure, eps_lead, eps_socket, eps_wires, fan_leads, foam, oculink_path,
                    panel_leads, panel_parts, plug_bodies, screws, sensor, tube)
from chassis import USB, box, build, rod
from check import body
from params import *

CUT_Z = 24.0


def shell(solid):
    v, f = solid.tessellate(.04, .2)
    m = trimesh.Trimesh(np.array([[p.X, p.Y, p.Z] for p in v]), np.array(f))
    m.merge_vertices()
    return m


def below(solid, z):
    """The part of a solid under a horizontal plane, closed at the cut."""
    knife = m3.Manifold.cube([900, 900, 900], True).translate((0, 0, z - 450))
    out = []
    for s in [solid] if isinstance(solid, trimesh.Trimesh) else solid.solids():
        try:
            r = body(s) ^ knife
        except (AssertionError, m3.ManifoldError):
            if isinstance(s, trimesh.Trimesh):
                keep = s.slice_plane([0, 0, z], [0, 0, -1])
                out += [keep] if len(keep.faces) else []
                continue
            r = body(s.fix()) ^ knife
        if r.volume() > .01:
            g = r.to_mesh()
            out.append(trimesh.Trimesh(np.array(g.vert_properties)[:, :3], np.array(g.tri_verts), process=False))
    return trimesh.util.concatenate(out) if out else None


def fan(x, y):
    """Frame from CAD, rotor drawn as plain swept blades. Generic, not the maker's model. Air leaves at x."""
    z, h, t = FAN_Z, FAN_HOLES / 2, FAN_T
    frame = box(x, x + t, y - 20, y + 20, z - 20, z + 20) - rod("x", (x - 1, y, z), FAN_BORE, t + 2)
    frame -= [rod("x", (x - 1, y + a * h, z + b * h), 4.3, t + 2) for a in (-1, 1) for b in (-1, 1)]
    frame += rod("x", (x + .2, y, z), 18, 3)
    frame += box(x + .4, x + 2.4, y - 19.5, y + 19.5, z - .8, z + .8) + box(x + .4, x + 2.4, y - .8, y + .8, z - 19.5, z + 19.5)
    hub = rod("x", (x + 4, y, z), 17.5, t - 5.5)
    blades = []
    r, u = np.meshgrid(np.linspace(8, 18.4, 18), np.linspace(0, 1, 12), indexing="ij")
    for k in range(9):
        sweep = np.radians(40 * k) + np.radians(36) * (u - .5) + np.radians(14) * ((r - 8) / 10.4) ** 1.6
        depth = x + 5 + (t - 8) * (.5 + (u - .5) * np.interp(r, [8, 18.4], [1, .62]))
        mid = np.stack([depth, y + r * np.cos(sweep), z + r * np.sin(sweep)], -1).reshape(-1, 3)
        n, m = r.shape
        q = np.array([[i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1] for i in range(n - 1) for j in range(m - 1)])
        tri = np.vstack([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
        s = np.array([.35, 0, 0])
        blades.append(trimesh.Trimesh(np.vstack([mid - s, mid + s]), np.vstack([tri, tri[:, ::-1] + len(mid)]), process=False))
    return frame, hub, trimesh.util.concatenate(blades)


def bend(*p, n=160):
    """Bezier curve through the first and last point."""
    t = np.linspace(0, 1, n)[:, None]
    a, b, c, d = (np.array(q, float) for q in p)
    return (1 - t) ** 3 * a + 3 * t * (1 - t) ** 2 * b + 3 * t * t * (1 - t) * c + t ** 3 * d


def usb_plug():
    y, z = USB
    return box(X0 - 21, X0 + 1.5, y - 6, y + 6, z - 3.3, z + 3.3), bend([X0 - 21, y, z], [X0 - 90, y, z], [X0 - 100, y - 25, 3], [X0 - 420, y - 60, 3])


GOLD = (178, 156, 0)                         # KiCad's colour for bare copper, too yellow for gold plating


def real_board(path):
    """The exported board in chassis coordinates, one mesh per material: 50,000 bodies are too many for Blender."""
    scene, groups = trimesh.load(path), {}
    for n in scene.graph.nodes_geometry:
        move, g = scene.graph[n]
        m = scene.geometry[g]
        look = m.visual.material
        m = trimesh.Trimesh(trimesh.transform_points(m.vertices, move), m.faces, process=False)
        m.merge_vertices()
        x, y, z = m.vertices.T * 1000                              # glTF: metres, y up
        m.vertices = np.stack([x + BOARD["x0"], -z, y + BOARD_TOP - 1.55], -1)
        groups.setdefault((tuple(int(v) for v in look.baseColorFactor), look.metallicFactor, look.roughnessFactor), []).append(m)
    for i, ((colour, metal, rough), parts) in enumerate(groups.items()):
        rgb = [.75, .53, .24] if colour[:3] == GOLD else [v / 255 for v in colour[:3]]
        alpha = colour[3] / 255 if colour[3] < 225 else 1
        yield f"board_{i}", trimesh.util.concatenate(parts), [*rgb, metal or 0, .45 if rough is None else rough, alpha]


def rack():
    """A 1U shelf with plain 1U units directly above and below. Drawn from A12's numbers, no maker's model."""
    front, y0, y1 = X0 - 6, -158 - 88.5, 108 + 88.5                     # 443 between the shelf's sides
    mid, sheet = (y0 + y1) / 2, 1.2
    ear = lambda z0, z1: [box(front - 2, front, mid + s * 241.3 - (17 if s > 0 else 0), mid + s * 241.3 + (17 if s < 0 else 0), z0, z1) for s in (-1, 1)]
    holes = [box(x, x + 26, y, y + 4, -9, 9) for x in range(25, 230, 38) for y in range(int(y0) + 14, int(y1) - 12, 13)]
    shelf = box(front, front + 270.5, y0 - 1.5, y1 + 1.5, -sheet, 0) - holes
    shelf += [box(front, front + 270.5, y0 - 1.5, y0, -sheet, 34), box(front, front + 270.5, y1, y1 + 1.5, -sheet, 34)]
    shelf = [shelf, *ear(-1.6, 42.4)]
    out = {"shelf": (Compound([s for p in shelf for s in p.solids()]), "rack")}
    for n, z in (("above", 42.9), ("under", -46.0)):
        b = box(front + .5, front + 420, y0 + 2, y1 - 2, z, z + 43.6)
        f = box(front - 3, front + .5, y0 - 18, y1 + 18, z, z + 43.6)
        if n == "above":
            f -= [box(front - 4, front - 1, y0 + 6 + i * 62, y0 + 6 + i * 62 + 55, z + 5, z + 38) for i in range(7)]
            out["bays"] = (Compound([box(front - 2.2, front - 1, y0 + 8 + i * 62, y0 + 8 + i * 62 + 51, z + 7, z + 36) for i in range(7)]), "gear2")
        else:
            f -= [box(front - 4, front, y0 + 60 + i * 15.5, y0 + 60 + i * 15.5 + 12.5, z + a, z + a + 11) for i in range(20) for a in (8, 24)]
        out[n] = (Compound([b, f]), "gear")
    posts = [box(front, front + 3, mid + s * 241.3 - (18 if s > 0 else 2), mid + s * 241.3 + (2 if s > 0 else 18), -400, 400) for s in (-1, 1)]
    out["posts"] = (Compound(posts), "rack")
    return out


def main():
    out = Path(sys.argv[1])
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    scene = []

    def put(name, solid, material, group, cut=True):
        whole = solid if isinstance(solid, trimesh.Trimesh) else shell(solid)
        whole.export(out / f"{name}.ply")
        part = below(solid, CUT_Z) if cut else None
        if part is not None:
            part.export(out / f"{name}.cut.ply")
        scene.append(dict(name=name, material=material, group=group, cut=part is not None))

    for n, s in build().items():
        put(n, s, "duct" if n in ("fan_plate", "socket_clamp", "usb_rest") else "shell", n)
    look = dict(pcb="pcb", bracket="steel", cages="steel", rj45="steel", heatsink="nickel", dimples="nickel", heatpipes="copper",
                inductors="inductor", chips="chip", caps="cap", battery="steel", label="label")
    for n, s in bf2(detail=True).items():
        put(f"card_{n}", s, look.get(n, "plastic"), "card")
    for row, x in (("inner", ROW1[0] + FAN_PAD), ("outer", ROW2[0] + FAN_PAD)):
        for i, y in enumerate(FAN_Y):
            for part, s in zip(("frame", "hub", "rotor"), fan(x, y)):
                put(f"{row}{i}_{part}", s, "fan" if part == "frame" else "rotor", f"fans_{row}")
    for n, s in screws().items():
        put(f"screws_{n}", s, "screw", "lid_card" if n == "lid_to_rear" else n)
    tape = []
    for a, b in (ROW1, (ROW2[0], ROW2[1] + .1)):
        tape.append(box(a - .1, b, STRIP_Y[0] - .1, STRIP_Y[1] + .1, TOP, STRIP_Z[1] - .38))
        tape.append(box(a - 5, b + (5 if b < ROW2[1] else 0), STRIP_Y[0] - 3, Y1, TOP, TOP + .12))
    put("tape", Compound(tape), "tape", "tape", cut=False)
    put("enclosure", enclosure(detail=True), "aluminium", "enclosure")
    for n, s in panel_parts().items():
        put(n.replace(" ", ""), s, "steel" if n == "button" else "led_off" if n.endswith("3") else "led_on", "front_panel")
    put("sensor", sensor(), "plastic", "front_panel")
    put("foam", foam(), "foam", "foam")
    put("eps_socket", eps_socket(), "plastic", "wiring")
    for i, w in enumerate(eps_wires()):
        put(f"eps_wire{i}", tube(w, 2.1, 12), "yellow" if i % 2 else "black", "wiring")
    put("oculink", tube(oculink_path(), CABLE_D, 20), "cable", "wiring")
    for n, s in plug_bodies().items():
        put(n.replace(" ", "_"), s, "plastic", "wiring" if n in ("J1 plug", "J2 plug", "enclosure plug") else "leads")
    paths, pairs = fan_leads()
    for i, w in paths.items():
        put(f"fan_lead{i}", tube(w, LEAD_D, 14), "black", "leads")
    for i, s in pairs.items():
        put(f"fan_pair{i}", s, "plastic", "leads")
    put("coil_tie", coil_tie(), "plastic", "leads")
    for i, w in enumerate(panel_leads()):
        put(f"panel_wire{i}", tube(w, 1.2, 10), "black" if i in (0, 1, 5, 7) else "yellow", "leads")
    put("lead", eps_lead(), "plastic", "outside", cut=False)
    for i in range(8):
        dy, up = -6.3 + 4.2 * (i % 4), i // 4
        path = bend([X1 + 12, EPS_Y + dy, EPS_Z - 2.1 + 4.2 * up], [X1 + 90, EPS_Y + dy, EPS_Z + 4.2 * up], [X1 + 100, EPS_Y + dy * .6, 1.5 + 2.4 * up], [X1 + 420, EPS_Y - 40 + dy * .55, 1.5 + 2.4 * up])
        put(f"lead_wire{i}", tube(path, 2.1, 10), "yellow" if up else "black", "outside", cut=False)
    plug, cable = usb_plug()
    put("usb_plug", plug, "plastic", "outside", cut=False)
    put("usb_cable", tube(cable, 4.6, 16), "cable", "outside", cut=False)
    for n, (s, m) in rack().items():
        put(f"rack_{n}", s, m, "rack", cut=False)
    if len(sys.argv) > 2:
        for n, m, look in real_board(sys.argv[2]):
            m.export(out / f"{n}.ply")
            scene.append(dict(name=n, material=n, group="board", cut=False, below_cut=True, look=look))
    else:
        for n, s in board_blocks().items():
            put(f"board_{n}", s, "board" if n == "board" else "plastic", "board")
    (out / "scene.json").write_text(json.dumps(dict(bodies=scene, cut_z=CUT_Z, blocks=len(sys.argv) < 3), indent=1))
    print(len(scene), "bodies")


if __name__ == "__main__":
    main()
