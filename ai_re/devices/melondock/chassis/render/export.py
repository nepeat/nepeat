"""Write the meshes the renders use. Run from the chassis folder:

    uv run render/export.py OUT [board.glb]

OUT gets one PLY per body and scene.json. With a GLB exported by kicad-cli, that board replaces the
placeholder made from board-interface.json.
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

sys.path.insert(0, str(Path(__file__).parent.parent))
from bought import bf2, enclosure, placeholder_board
from chassis import BUTTON, LEDS, box, build, rod
from check import body, stops
from params import *

CUT_Z = 66.0


def shell(solid):
    v, f = solid.tessellate(.04, .2)
    m = trimesh.Trimesh(np.array([[p.X, p.Y, p.Z] for p in v]), np.array(f))
    m.merge_vertices()
    return m


def below(solid, z):
    """The part of a solid under a horizontal plane, closed at the cut."""
    knife = m3.Manifold.cube([900, 900, 900], True).translate((0, 0, z - 450))
    out = []
    for s in solid.solids():
        try:
            r = body(s) ^ knife
        except AssertionError:
            r = body(s.fix()) ^ knife
        if r.volume() > .01:
            g = r.to_mesh()
            out.append(trimesh.Trimesh(np.array(g.vert_properties)[:, :3], np.array(g.tri_verts), process=False))
    return trimesh.util.concatenate(out) if out else None


def fan(y):
    """Frame from CAD, rotor drawn as plain swept blades. Generic, not a maker's model."""
    f = FAN / 2
    frame = box(FAN_X - f, FAN_X + f, y - FAN_T, y, FAN_Z - f, FAN_Z + f)
    frame -= rod("y", (FAN_X, y - FAN_T - 1, FAN_Z), 115, FAN_T + 2)
    h = FAN_HOLES / 2
    frame -= [rod("y", (FAN_X + a * h, y - FAN_T - 1, FAN_Z + b * h), 4.4, FAN_T + 2) for a in (-1, 1) for b in (-1, 1)]
    frame += rod("y", (FAN_X, y - 4, FAN_Z), 42, 4)
    struts = box(FAN_X - 59, FAN_X + 59, y - 3.5, y - .5, FAN_Z - 1.6, FAN_Z + 1.6)
    frame += struts + box(FAN_X - 1.6, FAN_X + 1.6, y - 3.5, y - .5, FAN_Z - 59, FAN_Z + 59)
    hub = rod("y", (FAN_X, y - FAN_T + 1.5, FAN_Z), 41, FAN_T - 7)
    blades = []
    r, u = np.meshgrid(np.linspace(19, 56, 24), np.linspace(0, 1, 16), indexing="ij")
    for k in range(9):
        sweep = np.radians(40 * k) + np.radians(34) * (u - .5) + np.radians(16) * ((r - 19) / 37) ** 1.6
        depth = y - FAN_T + 3 + (FAN_T - 10) * (.5 + (u - .5) * np.interp(r, [19, 56], [1, .62]))
        mid = np.stack([FAN_X + r * np.cos(sweep), depth, FAN_Z + r * np.sin(sweep)], -1).reshape(-1, 3)
        n, m = r.shape
        q = np.array([[i * m + j, (i + 1) * m + j, (i + 1) * m + j + 1, i * m + j + 1] for i in range(n - 1) for j in range(m - 1)])
        tri = np.vstack([q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
        t = np.array([0, .7, 0])
        blades.append(trimesh.Trimesh(np.vstack([mid - t, mid + t]), np.vstack([tri, tri[:, ::-1] + len(mid)]), process=False))
    return frame, hub, trimesh.util.concatenate(blades)


def main():
    out = Path(sys.argv[1])
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    scene = []

    def put(name, solid, material, group, cut=True):
        whole = solid if isinstance(solid, trimesh.Trimesh) else shell(solid)
        whole.export(out / f"{name}.ply")
        part = None
        if cut and not isinstance(solid, trimesh.Trimesh):
            part = below(solid, CUT_Z)
        elif cut:
            keep = solid.slice_plane([0, 0, CUT_Z], [0, 0, -1])
            part = keep if len(keep.faces) else None
        if part is not None:
            part.export(out / f"{name}.cut.ply")
        scene.append(dict(name=name, material=material, group=group, cut=part is not None))

    inside = ("partition", "fan_spacer", "tail_duct", "duct_lid_1slot", "bay", "port_plate", "bracket_clamp")
    for n, s in build().items():
        if n in ("module_stop", "duct_lid_2slot"):
            continue
        put(n, s, "duct" if n in inside else "shell", n)
    for i, s in enumerate(stops()):
        put(f"stop{i}", s, "duct", "bay")
    look = dict(pcb="pcb", bracket="steel", cages="steel", rj45="steel", heatsink="nickel", dimples="nickel", heatpipes="copper",
                inductors="inductor", chips="chip", caps="cap", battery="steel", label="label")
    for n, s in bf2(detail=True).items():
        put(f"card_{n}", s, look.get(n, "plastic"), "card")
    y = FAN_Y
    for i in range(FANS):
        frame, hub, rotor = fan(y - .02)
        put(f"fan{i + 1}_frame", frame, "fan", f"fan{i + 1}")
        put(f"fan{i + 1}_hub", hub, "rotor", f"fan{i + 1}")
        put(f"fan{i + 1}_rotor", rotor, "rotor", f"fan{i + 1}")
        y -= FAN_T + FAN_GAP
    put("enclosure", enclosure(detail=True), "aluminium", "enclosure")
    x = -PANEL
    put("button", rod("x", (x - 2, *BUTTON), 14, 2) + rod("x", (x - 3.2, *BUTTON), 9.5, 2) + rod("x", (x, *BUTTON), 12, 16), "steel", "port_panel")
    for i, l in enumerate(LEDS):
        put(f"led{i}", rod("x", (x - 1.2, *l), 3, 7), ("led_on", "led_on", "led_off")[i], "port_panel")
    if len(sys.argv) > 2:
        board = trimesh.load(sys.argv[2])
        scene.append(dict(name="board", material=None, group="board", glb=str(Path(sys.argv[2]).resolve())))
        print("board from", sys.argv[2], board.extents)
    else:
        for n, s in placeholder_board().items():
            put(f"board_{n}", s, "board" if n == "board" else "plastic", "board")
    (out / "scene.json").write_text(json.dumps(dict(bodies=scene, cut_z=CUT_Z, board_offset=[BOARD["x0"], BOARD["y1"], 0],
                                                    placeholder=len(sys.argv) < 3), indent=1))
    print(len(scene), "bodies")


if __name__ == "__main__":
    main()
