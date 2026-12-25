"""Render the melondock from the exported meshes.

    blender -b -P render/scene.py -- MESH_DIR OUT_DIR [--shots hero,ports] [--samples 192] [--width 1920]
"""
import argparse
import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

ap = argparse.ArgumentParser()
ap.add_argument("mesh", type=Path)
ap.add_argument("out", type=Path)
ap.add_argument("--shots", default="hero,ports,rear,open,cutaway,exploded,rack")
ap.add_argument("--samples", type=int, default=192)
ap.add_argument("--width", type=int, default=1920)
args = ap.parse_args(sys.argv[sys.argv.index("--") + 1:])
info = json.loads((args.mesh / "scene.json").read_text())
MM = 0.01                       # 100 mm is one Blender unit

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.samples = args.samples
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.render.resolution_x = args.width
scene.render.resolution_y = round(args.width * 0.625)
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"

#            base colour              metallic rough
LOOK = {
    "shell": ((0.47, 0.48, 0.475), 0, 0.55), "duct": ((0.035, 0.037, 0.04), 0, 0.5),
    "steel": ((0.40, 0.40, 0.41), 1, 0.30), "nickel": ((0.66, 0.60, 0.50), 1, 0.36), "copper": ((0.80, 0.40, 0.22), 1, 0.3),
    "aluminium": ((0.80, 0.81, 0.82), 1, 0.38), "pcb": ((0.012, 0.03, 0.022), 0, 0.35), "board": ((0.01, 0.10, 0.055), 0, 0.38),
    "chip": ((0.02, 0.02, 0.022), 0, 0.4), "inductor": ((0.17, 0.17, 0.18), 0.4, 0.5), "cap": ((0.45, 0.33, 0.22), 0, 0.5),
    "plastic": ((0.03, 0.03, 0.032), 0, 0.45), "label": ((0.85, 0.85, 0.83), 0, 0.6), "fan": ((0.56, 0.44, 0.33), 0, 0.42),
    "rotor": ((0.16, 0.065, 0.04), 0, 0.36), "led_off": ((0.45, 0.12, 0.10), 0, 0.3), "screw": ((0.05, 0.05, 0.052), 0.8, 0.35), "foam": ((0.055, 0.06, 0.07), 0, 0.95),
    "tape": ((0.02, 0.02, 0.022), 0, 0.3), "yellow": ((0.75, 0.50, 0.03), 0, 0.45), "black": ((0.02, 0.02, 0.02), 0, 0.45),
    "cable": ((0.03, 0.05, 0.09), 0, 0.5), "rack": ((0.035, 0.036, 0.04), 0.6, 0.45), "gear": ((0.07, 0.075, 0.085), 0.5, 0.42),
    "gear2": ((0.02, 0.02, 0.023), 0.2, 0.5),
}


def material(name):
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    b = n["Principled BSDF"]
    if name in ("led_on", "cool", "warm"):
        c = {"led_on": (0.15, 1, 0.35), "cool": (0.05, 0.35, 1), "warm": (1, 0.16, 0.03)}[name]
        b.inputs["Base Color"].default_value = (*c, 1)
        b.inputs["Emission Color"].default_value = (*c, 1)
        b.inputs["Emission Strength"].default_value = 6 if name == "led_on" else 1.1
        return m
    c, metal, rough = LOOK[name]
    b.inputs["Base Color"].default_value = (*c, 1)
    b.inputs["Metallic"].default_value = metal
    b.inputs["Roughness"].default_value = rough
    edge = n.new("ShaderNodeBevel")
    edge.samples = 4
    edge.inputs["Radius"].default_value = 0.35 * MM
    if name in ("shell", "duct"):
        # Faint 0.2 mm layer lines. Drawn along z for every part, although some print on their side.
        tex, wave, bump = n.new("ShaderNodeTexCoord"), n.new("ShaderNodeTexWave"), n.new("ShaderNodeBump")
        wave.bands_direction = "Z"
        wave.inputs["Scale"].default_value = 1 / (0.2 * MM) / 20 * math.pi
        bump.inputs["Strength"].default_value = 0.05
        bump.inputs["Distance"].default_value = 0.05 * MM
        l.new(tex.outputs["Object"], wave.inputs["Vector"])
        l.new(wave.outputs["Fac"], bump.inputs["Height"])
        l.new(edge.outputs["Normal"], bump.inputs["Normal"])
        l.new(bump.outputs["Normal"], b.inputs["Normal"])
    else:
        l.new(edge.outputs["Normal"], b.inputs["Normal"])
    return m


def load(path, mat):
    before = set(bpy.data.objects)
    bpy.ops.wm.ply_import(filepath=str(path), global_scale=MM)
    o = (set(bpy.data.objects) - before).pop()
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = True
    for e in bm.edges:
        e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0) < math.radians(28)
    bm.to_mesh(o.data)
    bm.free()
    o.data.materials.clear()
    o.data.materials.append(material(mat))
    return o


whole, cut = {}, {}
for s in info["bodies"]:
    if s.get("glb"):
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=s["glb"])
        new = [o for o in set(bpy.data.objects) - before]
        x, y, z = info["board_offset"]
        move = Matrix.Translation((x * MM, y * MM, z * MM)) @ Matrix.Scale(1000 * MM, 4)
        for o in new:
            if o.parent is None:
                o.matrix_world = move @ o.matrix_world
        whole["board"] = cut["board"] = [o for o in new if o.type == "MESH"]
        continue
    whole.setdefault(s["group"], []).append(load(args.mesh / f"{s['name']}.ply", s["material"]))
    if s["cut"]:
        cut.setdefault(s["group"], []).append(load(args.mesh / f"{s['name']}.cut.ply", s["material"]))
everything = {o for d in (whole, cut) for g in d.values() for o in g}


def light(name, at, size, power, colour=(1, 1, 1), aim=(1.2, -.25, .2)):
    d = bpy.data.lights.new(name, "AREA")
    d.shape, d.size, d.energy, d.color = "DISK", size, power, colour
    o = bpy.data.objects.new(name, d)
    scene.collection.objects.link(o)
    o.location = at
    o.rotation_euler = (Vector(aim) - Vector(at)).to_track_quat("-Z", "Y").to_euler()


light("key", (-3.5, 3.6, 5.0), 3.0, 330, (1, .97, .93))
light("fill", (-5.0, -4.0, 2.5), 4.0, 170, (.88, .94, 1))
light("rim", (5.5, -3.0, 4.5), 2.5, 260)
light("top", (1.2, -.3, 6.0), 3.5, 150)
world = bpy.data.worlds.new("w")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (.80, .84, .88, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = .55

FLOOR = 0.0
bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, FLOOR))
ground = bpy.context.object            # only its shadow is kept; finish.py adds the backdrop
ground.is_shadow_catcher = True
scene.render.film_transparent = True

camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
scene.collection.objects.link(camera)
scene.camera = camera
extra = []


def look(azimuth, elevation, lens=70, room=1.10, aspect=0.625, focus=()):
    """Aim from a direction, degrees, and back off until everything shown fits the frame."""
    scene.render.resolution_y = round(args.width * aspect)
    a, e = math.radians(azimuth), math.radians(elevation)
    away = Vector((math.cos(a) * math.cos(e), math.sin(a) * math.cos(e), math.sin(e)))
    camera.rotation_euler = away.to_track_quat("Z", "Y").to_euler()
    camera.data.lens, camera.data.clip_end = lens, 200
    bpy.context.view_layer.update()
    pts = [o.matrix_world @ Vector(c) for o in (focus or everything) if not o.hide_render for c in o.bound_box]
    mid = sum(pts, Vector()) / len(pts)
    flat = [c for p in pts for c in (mid + (p - mid) * room)]
    at, _ = camera.camera_fit_coords(bpy.context.evaluated_depsgraph_get(), flat)
    camera.location = at


def show(objects):
    for o in everything:
        o.hide_render = o not in objects


def arrow(points, mat, r=1.6):
    """Smooth tube through the points, mm, with a cone at the end."""
    c = bpy.data.curves.new("air", "CURVE")
    c.dimensions, c.bevel_depth, c.bevel_resolution, c.use_fill_caps = "3D", r * MM, 6, True
    s = c.splines.new("BEZIER")
    s.bezier_points.add(len(points) - 1)
    for p, b in zip(points, s.bezier_points):
        b.co = [v * MM for v in p]
        b.handle_left_type = b.handle_right_type = "AUTO"
    o = bpy.data.objects.new("air", c)
    scene.collection.objects.link(o)
    a, b = Vector(points[-2]), Vector(points[-1])
    bpy.ops.mesh.primitive_cone_add(radius1=r * 2.6 * MM, radius2=0, depth=r * 7 * MM, location=(b + (b - a).normalized() * r * 3) * MM)
    tip = bpy.context.object
    tip.rotation_euler = (b - a).to_track_quat("Z", "Y").to_euler()
    for x in (o, tip):
        x.data.materials.append(material(mat))
        extra.append(x)


def render(name):
    scene.render.filepath = str((args.out / f"{name}.png").resolve())
    bpy.ops.render.render(write_still=True)
    while extra:
        bpy.data.objects.remove(extra.pop(), do_unlink=True)


def shift(groups, by):
    for g in groups:
        for o in whole.get(g, []):
            if o.parent is None or o.parent.name not in {p.name for p in whole[g]}:
                o.matrix_world = Matrix.Translation([v * MM for v in by]) @ o.matrix_world


def all_whole(skip=()):
    return {o for k, g in whole.items() if k not in skip for o in g}


args.out.mkdir(parents=True, exist_ok=True)
AWAY = ("rack", "outside")
for shot in args.shots.split(","):
    ground.hide_render, ground.location.z = False, FLOOR
    if shot == "hero":
        show(all_whole(AWAY))
        look(148, 27, 75)
    elif shot == "ports":
        show(all_whole(AWAY))
        look(188, 14, 85, aspect=0.42)
    elif shot == "rear":
        show(all_whole(("rack",)))
        look(-28, 27, 75, focus=[o for k, g in whole.items() if k not in AWAY for o in g])
    elif shot == "open":
        show(all_whole((*AWAY, "lid_card", "lid_tb", "tape")))
        look(155, 48, 75)
    elif shot == "board":
        show(set(whole["board"]))
        ground.location.z = 3 * MM
        look(150, 42, 80)
    elif shot == "cutaway":
        show({o for k, g in cut.items() if k not in AWAY for o in g})
        look(180, 62, 80, aspect=0.86, room=1.14)
        z = info["cut_z"] + 1.5
        for y in (4.5, 44.7, 84.9):
            arrow([(284, y, z), (262, y, z), (250, y, z)], "cool", 1.5)
        for y in (24, 58, 92):
            arrow([(176, y, z), (160, y, z), (146, y, z)], "cool", 1.5)
        arrow([(162, 10, z), (158, -2, z), (140, -24, z), (112, -50, z)], "cool", 1.1)
        for y in (30, 62, 88):
            arrow([(38, y, z + 4), (20, y, z + 6), (-14, y, z + 8)], "warm", 1.5)
        arrow([(40, 14, z), (26, -8, z), (12, -32, z), (-14, -40, z)], "warm", 1.5)
    elif shot == "exploded":
        moves = {"lid_card": (0, 20, 215), "tape": (0, 0, 225), "lid_tb": (0, -75, 150), "card": (0, 25, 118), "foam": (0, 0, 150), "front_panel": (-90, 0, 0), "usb_rest": (-125, 0, 0),
                 "rear_panel": (150, 0, 0), "fans_outer": (95, 0, 0), "fan_plate": (20, 25, 75), "fans_inner": (48, 25, 75), "enclosure": (0, -75, 62),
                 "board": (0, 0, 40), "wiring": (0, 0, 75), "socket_clamp": (0, 0, 110), "tray_tb": (0, -75, 0)}
        for k, v in moves.items():
            shift([k], v)
        show(all_whole((*AWAY, "foam", "tape")))
        look(140, 34, 90, aspect=0.8, room=1.06)
        render(shot)
        for k, v in moves.items():
            shift([k], [-a for a in v])
        continue
    elif shot == "rack":
        show(all_whole())
        ground.hide_render = True
        look(162, 11, 60, aspect=0.5, focus=[o for k, g in whole.items() if k not in AWAY for o in g], room=1.5)
    render(shot)
