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
ap.add_argument("--shots", default="hero,ports,cutaway,exploded,open,board")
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
    "shell": ((0.80, 0.80, 0.77), 0, 0.55), "duct": ((0.035, 0.037, 0.04), 0, 0.5),
    "steel": ((0.62, 0.62, 0.63), 1, 0.32), "nickel": ((0.66, 0.60, 0.50), 1, 0.36), "copper": ((0.80, 0.40, 0.22), 1, 0.3),
    "aluminium": ((0.80, 0.81, 0.82), 1, 0.38), "pcb": ((0.012, 0.03, 0.022), 0, 0.35), "board": ((0.01, 0.10, 0.055), 0, 0.38),
    "chip": ((0.02, 0.02, 0.022), 0, 0.4), "inductor": ((0.17, 0.17, 0.18), 0.4, 0.5), "cap": ((0.45, 0.33, 0.22), 0, 0.5),
    "plastic": ((0.03, 0.03, 0.032), 0, 0.45), "label": ((0.85, 0.85, 0.83), 0, 0.6), "fan": ((0.02, 0.02, 0.022), 0, 0.42),
    "rotor": ((0.10, 0.10, 0.11), 0, 0.36), "led_off": ((0.45, 0.12, 0.10), 0, 0.3),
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


def light(name, at, size, power, colour=(1, 1, 1), aim=(1.1, -.4, .5)):
    d = bpy.data.lights.new(name, "AREA")
    d.shape, d.size, d.energy, d.color = "DISK", size, power, colour
    o = bpy.data.objects.new(name, d)
    scene.collection.objects.link(o)
    o.location = at
    o.rotation_euler = (Vector(aim) - Vector(at)).to_track_quat("-Z", "Y").to_euler()


light("key", (-3.5, -4.5, 5.5), 3.0, 420, (1, .97, .93))
light("fill", (-5.5, 3.0, 2.5), 4.0, 150, (.88, .94, 1))
light("rim", (5.5, 4.0, 4.5), 2.5, 330)
light("top", (1.1, -.4, 6.5), 3.5, 170)
world = bpy.data.worlds.new("w")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (.80, .84, .88, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = .55

FLOOR = -(9.6 + 4 + 36 + 3) * MM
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
for shot in args.shots.split(","):
    ground.location.z = FLOOR
    if shot == "hero":
        show(all_whole())
        look(-126, 20, 75)
    elif shot == "ports":
        show(all_whole())
        look(-168, 12, 85, aspect=0.8)
    elif shot == "open":
        show(all_whole(("hood",)))
        look(118, 30, 75)
    elif shot == "board":
        show(set(whole["board"]))
        ground.location.z = -5 * MM
        look(-112, 42, 80)
    elif shot == "cutaway":
        show({o for g in cut.values() for o in g})
        look(-103, 56, 75, room=1.16)
        z = info["cut_z"] - 14
        for x in (112, 148, 184):
            arrow([(x, -196, z), (x, -160, z), (x, -128, z)], "cool")
        arrow([(140, -49, z), (152, -36, z), (155, -22, z), (150, -10, z), (138, -8, z)], "cool")
        arrow([(186, -49, z), (185, -30, z), (177, -13, z), (161, -7.5, z), (143, -7, z)], "cool")
        arrow([(27, -53, 38), (27, -40, 38), (27, -22, 38)], "cool", 1.2)
        arrow([(52, -8, z), (40, -14, z), (22, -26, z + 6), (6, -30, z + 14), (-34, -30, z + 20)], "warm")
        arrow([(50, -9, z), (44, -20, z + 8), (46, -28, z + 30), (46, -30, z + 56)], "warm")
    elif shot == "exploded":
        moves = {"hood": (0, 40, 345), "bracket_clamp": (-75, 0, 95), "card": (0, 40, 165), "duct_lid_1slot": (0, 40, 230),
                 "tail_duct": (60, 20, 45), "partition": (0, -95, 45), "fan1": (0, -140, 45), "fan_spacer": (0, -175, 45), "fan2": (0, -215, 45),
                 "port_panel": (-110, 0, 0), "slot_blank": (-70, 0, 0), "tail_panel": (150, 0, 0), "base": (0, 0, -40),
                 "enclosure": (0, 0, -75), "bay": (0, 0, -135), "port_plate": (-45, 0, -135)}
        for k, v in moves.items():
            shift([k], v)
        ground.location.z = FLOOR - 135 * MM
        show(all_whole())
        look(-128, 24, 90, aspect=0.95)
        render(shot)
        for k, v in moves.items():
            shift([k], [-a for a in v])
        continue
    render(shot)
