"""Blender scenes for the thunderwire card renders.

  blender -b -P render/render.py -- BOARD.glb OUTDIR [samples]

BOARD.glb comes from 'kicad-cli pcb export glb --user-origin 0x0mm' (board frame: x, -y, z in metres, the
board's back at z = 0); it is lifted to the card's pcb_z.  The shells and props are the STL files written by
case/shell.py (same frame, millimetres, z = 0 at the card's outer bottom face).  The laptop and the cat are
generic shapes built here from Blender primitives (no outside assets).
"""
import json
import math
import os
import sys
import bpy
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index("--") + 1:]
GLB, OUT = argv[0], argv[1]
SAMPLES = int(argv[2]) if len(argv) > 2 else 96
HERE = os.path.dirname(os.path.abspath(__file__))
CASE = os.path.join(HERE, "..", "case", "out")
PROPS = os.path.join(HERE, "props")
MECH = json.load(open(os.path.join(HERE, "..", "case", "mech.json")))
os.makedirs(OUT, exist_ok=True)
MM = 0.001
PCB_Z = MECH["card"]["pcb_z"]
CX1 = MECH["card_x"][1]
YC = MECH["plug_origin"][1]
FW_ZC = PCB_Z + MECH["card"]["pcb_t"] + 3.8
LX1 = MECH["board_end"] + 0.83 + 0.07
SCALE = float(os.environ.get("TW_SCALE", "1.0"))          # resolution scale while iterating

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = int(1600 * SCALE), int(1000 * SCALE)
scene.render.film_transparent = False
try:
    scene.view_settings.view_transform = "AgX"
except TypeError:
    scene.view_settings.view_transform = "Filmic"
ONLY = [s for s in os.environ.get("TW_SHOTS", "").split(",") if s]

world = bpy.data.worlds.new("w")
scene.world = world
world.use_nodes = True
world.node_tree.nodes["Background"].inputs[0].default_value = (0.80, 0.83, 0.88, 1)
world.node_tree.nodes["Background"].inputs[1].default_value = 0.35


def mat(name, color, rough=0.5, metal=0.0, alpha=1.0, sss=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
    return m


M_SHELL = mat("shell", (0.07, 0.36, 0.40), 0.5)            # petrol lid
M_SHELL2 = mat("shell_bottom", (0.065, 0.07, 0.08), 0.6)    # graphite tray
M_ALU = mat("alu", (0.75, 0.76, 0.78), 0.35, 1.0)
M_COPPER = mat("copper", (0.80, 0.45, 0.30), 0.3, 1.0)
M_ALUMINA = mat("alumina", (0.90, 0.89, 0.86), 0.55)         # the plate: a ceramic insulator, off-white
M_PAD = mat("gap_filler", (0.55, 0.62, 0.70), 0.8)          # the gap filler, drawn as the block it fills the window with
M_STEEL = mat("steel", (0.8, 0.8, 0.82), 0.25, 1.0)
M_RUBBER = mat("rubber", (0.03, 0.03, 0.035), 0.7)
M_FLOOR = mat("floor", (0.62, 0.64, 0.68), 0.85)
M_DESK = mat("desk", (0.55, 0.42, 0.30), 0.6)
M_LAPTOP = mat("laptop", (0.70, 0.71, 0.73), 0.38, 0.85)
M_KEYS = mat("keys", (0.06, 0.06, 0.07), 0.6)
M_SCREEN = mat("screen", (0.02, 0.03, 0.05), 0.15)
M_BEZEL = mat("bezel", (0.04, 0.04, 0.045), 0.5)
M_FEET = mat("feet", (0.05, 0.05, 0.05), 0.9)


def select_only(obj):
    for o in bpy.context.selected_objects:
        o.select_set(False)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)


def stl(path, material, name):
    before = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=path, global_scale=MM)
    obj = [o for o in bpy.data.objects if o not in before][0]
    obj.name = name
    obj.data.materials.clear()
    obj.data.materials.append(material)
    select_only(obj)
    bpy.ops.object.shade_auto_smooth(angle=math.radians(35))
    obj.select_set(False)
    return obj


# ---- board ---------------------------------------------------------------------------------
before = set(bpy.data.objects)
bpy.ops.import_scene.gltf(filepath=GLB)
board_objs = [o for o in bpy.data.objects if o not in before]
board = bpy.data.objects.new("board", None)
scene.collection.objects.link(board)
for o in board_objs:
    if o.parent is None:
        o.parent = board
# kicad-cli puts the bottom of the core at z = 0 and the back's copper and mask below it (mask surface at
# -0.05 mm): lift so that the back surface sits on pcb_z
board.location.z = (PCB_Z + 0.05) * MM
bpy.context.view_layer.update()


def bbox(objs):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in objs:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
    return lo, hi


# The models drawn by case/shell.py reach the GLB through STEP, which FreeCAD writes without colour, so they
# arrive as one mesh per part with no material at all.  They get one here, by reference designator; the one
# part that is visibly two-tone is split by height (substrate | bare die).
M_PKG = mat("package", (0.03, 0.03, 0.035), 0.45)
M_DIE = mat("die", (0.20, 0.22, 0.26), 0.25, 0.6)
M_SUBSTRATE = mat("substrate", (0.05, 0.25, 0.12), 0.5)
OWN_MODELS = {"U20": (M_PKG,), "U16": (M_PKG,), "U23": (M_PKG,), "J1": (M_STEEL,), "J2": (M_STEEL,),
              "U1": (M_SUBSTRATE, M_DIE, 0.5)}
OWN_MODELS.update({f"D{i}": (M_PKG,) for i in range(1, 9)})


def paint(o, low, high=None, split=0.5):
    """Give a bare mesh a material; with 'high', faces above 'split' of its height get that one."""
    me = o.data
    me.materials.clear()
    me.materials.append(low)
    if high is None:
        return
    me.materials.append(high)
    zs = [(o.matrix_world @ v.co).z for v in me.vertices]
    z0, z1 = min(zs), max(zs)
    for p in me.polygons:
        p.material_index = 1 if (o.matrix_world @ p.center).z - z0 > split * (z1 - z0) else 0


painted = set()
for o in board_objs:
    ref = o.parent.name.split(".")[0] if o.parent else ""
    if o.type == "MESH" and ref in OWN_MODELS and not o.material_slots:
        paint(o, *OWN_MODELS[ref])
        painted.add(ref)
print("PAINTED", len(painted), "of", len(OWN_MODELS), "missing:", sorted(set(OWN_MODELS) - painted))
for ref in ("J1", "J2"):
    objs = [o for o in board_objs if o.parent and o.parent.name.split(".")[0] == ref]
    a, b = bbox(objs)
    print(ref + "_BBOX_MM", [round(v * 1000, 2) for v in a], [round(v * 1000, 2) for v in b])
lo, hi = bbox(board_objs)
print("BOARD_BBOX_MM", [round(v * 1000, 2) for v in lo], [round(v * 1000, 2) for v in hi])

# ---- shells and props ---------------------------------------------------------------------------
top = stl(os.path.join(CASE, "shell_top.stl"), M_SHELL, "shell_top")
bottom = stl(os.path.join(CASE, "shell_bottom.stl"), M_SHELL2, "shell_bottom")
plate = stl(os.path.join(PROPS, "thermal_plate.stl"), M_ALUMINA, "thermal_plate")
pad = stl(os.path.join(PROPS, "gap_pad.stl"), M_PAD, "gap_pad")
fw = [stl(os.path.join(PROPS, k + ".stl"), m, k) for k, m in
      (("fw_plug_metal", M_STEEL), ("fw_plug_overmold", M_RUBBER))]
fw_cable = stl(os.path.join(PROPS, "fw_cable.stl"), M_RUBBER, "fw_cable")
slo, shi = bbox([top, bottom])
print("SHELL_BBOX_MM", [round(v * 1000, 2) for v in slo], [round(v * 1000, 2) for v in shi])
centre = (slo + shi) / 2

# ---- floor, lights, camera -------------------------------------------------------------------
bpy.ops.mesh.primitive_plane_add(size=0.6, location=(centre.x, centre.y, slo.z - 0.0002))
floor = bpy.context.object
floor.data.materials.append(M_FLOOR)
target = bpy.data.objects.new("target", None)
target.location = centre
scene.collection.objects.link(target)
small_lights = []


def light(loc, energy, size, kind="AREA", group=None):
    d = bpy.data.lights.new("l", kind)
    d.energy = energy
    if kind == "AREA":
        d.size = size
    o = bpy.data.objects.new("l", d)
    o.location = loc
    scene.collection.objects.link(o)
    c = o.constraints.new("TRACK_TO")
    c.target = target
    c.track_axis, c.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"
    if group is not None:
        group.append(o)
    return o


light((centre.x - 0.12, centre.y - 0.16, 0.22), 1.1, 0.2, group=small_lights)
light((centre.x + 0.2, centre.y + 0.05, 0.16), 0.6, 0.25, group=small_lights)
light((centre.x, centre.y + 0.2, 0.1), 0.35, 0.3, group=small_lights)
under_light = light((centre.x - 0.05, centre.y - 0.12, -0.15), 0.7, 0.25)
under_light2 = light((centre.x + 0.12, centre.y + 0.10, -0.10), 0.25, 0.25)
cam_d = bpy.data.cameras.new("cam")
cam_d.lens = 70
cam_d.clip_start = 0.002
cam = bpy.data.objects.new("cam", cam_d)
scene.collection.objects.link(cam)
scene.camera = cam
ct = cam.constraints.new("TRACK_TO")
ct.target = target
ct.track_axis, ct.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"


# ---- primitives in millimetres -----------------------------------------------------------------
def _finish(o, material, name, smooth=True, parent=None):
    o.name = name
    o.data.materials.append(material)
    if smooth:
        select_only(o)
        bpy.ops.object.shade_smooth()
        o.select_set(False)
    if parent is not None:
        o.parent = parent
    return o


def sphere(name, loc, scale, material, parent=None, rot=(0, 0, 0), seg=48):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=seg // 2, radius=1.0,
                                         location=Vector(loc) * MM, rotation=rot, scale=Vector(scale) * MM)
    return _finish(bpy.context.object, material, name, parent=parent)


def cube(name, loc, size, material, parent=None, rot=(0, 0, 0), bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=Vector(loc) * MM, rotation=rot, scale=Vector(size) * MM)
    o = _finish(bpy.context.object, material, name, smooth=False, parent=parent)
    if bevel > 0:
        m = o.modifiers.new("bevel", "BEVEL")
        m.width = bevel * MM
        m.segments = 4
        m.affect = "EDGES"
        select_only(o)
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        bpy.ops.object.shade_auto_smooth(angle=math.radians(40))
        o.select_set(False)
    return o


def cone(name, loc, r1, r2, depth, material, parent=None, rot=(0, 0, 0), verts=32):
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r1 * MM, radius2=r2 * MM, depth=depth * MM,
                                    location=Vector(loc) * MM, rotation=rot)
    return _finish(bpy.context.object, material, name, parent=parent)


def cylinder(name, loc, r, depth, material, parent=None, rot=(0, 0, 0), verts=32):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r * MM, depth=depth * MM, location=Vector(loc) * MM, rotation=rot)
    return _finish(bpy.context.object, material, name, parent=parent)


def tube(name, pts, radius, material, handles=None, parent=None):
    """A round tube along a Bezier curve through pts (mm); handles: optional (left, right) per point."""
    cd = bpy.data.curves.new(name, "CURVE")
    cd.dimensions = "3D"
    cd.bevel_depth = radius * MM
    cd.bevel_resolution = 6
    cd.resolution_u = 24
    cd.use_fill_caps = True
    sp = cd.splines.new("BEZIER")
    sp.bezier_points.add(len(pts) - 1)
    for i, p in enumerate(pts):
        bp = sp.bezier_points[i]
        bp.co = Vector(p) * MM
        if handles and handles[i]:
            bp.handle_left_type = bp.handle_right_type = "FREE"
            bp.handle_left = Vector(handles[i][0]) * MM
            bp.handle_right = Vector(handles[i][1]) * MM
        else:
            bp.handle_left_type = bp.handle_right_type = "AUTO"
    o = bpy.data.objects.new(name, cd)
    scene.collection.objects.link(o)
    cd.materials.append(material)
    if parent is not None:
        o.parent = parent
    return o


def boolean_cut(obj, cutters):
    for c in cutters:
        m = obj.modifiers.new("cut", "BOOLEAN")
        m.operation = "DIFFERENCE"
        m.solver = "EXACT"
        m.object = c
        c.hide_render = True
        c.hide_viewport = True
    select_only(obj)
    for m in list(obj.modifiers):
        bpy.ops.object.modifier_apply(modifier=m.name)
    obj.select_set(False)
    for c in cutters:
        bpy.data.objects.remove(c, do_unlink=True)


# ---- the laptop: generic 13-inch shapes (base 297 x 229 x 10, lid open), card bays on the underside edges ----
LAP_W, LAP_D, LAP_T = 297.0, 229.0, 10.0
LAP_X1 = CX1                                   # right side face, flush with the card's outer end face
LAP_X0 = LAP_X1 - LAP_W
CARD_Y = -YC                                   # card centre in the render frame (y mirrored)
LAP_Y0 = CARD_Y - 62.0                         # front edge
LAP_Y1 = LAP_Y0 + LAP_D                        # hinge edge
laptop = []


def build_laptop():
    cx, cy = (LAP_X0 + LAP_X1) / 2, (LAP_Y0 + LAP_Y1) / 2
    base = cube("laptop_base", (cx, cy, LAP_T / 2), (LAP_W, LAP_D, LAP_T), M_LAPTOP)
    bev = base.modifiers.new("bevel", "BEVEL")
    bev.width, bev.segments = 2.2 * MM, 5
    select_only(base)
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bpy.ops.object.modifier_apply(modifier=bev.name)
    base.select_set(False)
    # four card bays, two per side, open at the side and on the underside; ours is the front one on the right
    cutters = []
    for xs in (LAP_X1, LAP_X0):
        for dy in (0.0, 34.0):
            yc = CARD_Y + dy
            x = xs - 32.0 / 2 if xs == LAP_X1 else xs + 32.0 / 2
            cutters.append(cube("bay", (x + (0.6 if xs == LAP_X1 else -0.6), yc, 3.4), (33.2, 30.4, 7.2), M_LAPTOP))
    # keyboard deck: a shallow well with keys, a touchpad inset in front of it
    kw, kd = 268.0, 108.0
    ky = LAP_Y1 - 22.0 - kd / 2
    cutters.append(cube("deck", (cx, ky, LAP_T + 0.2), (kw, kd, 1.2), M_LAPTOP))
    cutters.append(cube("pad", (cx, LAP_Y0 + 14 + 38, LAP_T + 0.25), (115, 76, 0.8), M_LAPTOP))
    boolean_cut(base, cutters)
    laptop.append(base)
    rows = [(14, 1.0), (14, 1.0), (14, 1.0), (13, 1.0), (12, 1.0), (10, 1.0)]
    kp = kw / 14.6
    for r in range(6):
        n = 14 if r < 5 else 10
        h = 10.5 if r else 7.0
        y = ky + kd / 2 - 9 - r * 17.6 if r else ky + kd / 2 - 6
        for i in range(n):
            w = kp - 2.4
            x = cx - (n - 1) * kp / 2 + i * kp
            if r == 5 and i == 4:
                w = kp * 4 - 2.4
                x += kp * 1.5
            elif r == 5 and 4 < i < 8:
                continue
            k = cube("key", (x, y, LAP_T - 0.2), (w, h if r else 7.0, 1.4), M_KEYS)
            laptop.append(k)
    # feet
    for fx in (LAP_X0 + 18, LAP_X1 - 18):
        for fy in (LAP_Y0 + 14, LAP_Y1 - 14):
            laptop.append(cylinder("foot", (fx, fy, -0.75), 5.0, 1.5, M_FEET))
    # display lid, open 112 degrees about the hinge line
    lid_t, lid_d = 4.6, 214.0
    hinge = bpy.data.objects.new("hinge", None)
    scene.collection.objects.link(hinge)
    hinge.location = Vector((cx, LAP_Y1 - 3.0, LAP_T + 1.0)) * MM
    shell = cube("lid", (0, -lid_d / 2, lid_t / 2), (LAP_W, lid_d, lid_t), M_LAPTOP, parent=hinge)
    b2 = shell.modifiers.new("bevel", "BEVEL")
    b2.width, b2.segments = 1.8 * MM, 4
    laptop.append(shell)
    laptop.append(cube("bezel", (0, -lid_d / 2, -0.05), (LAP_W - 6, lid_d - 6, 0.2), M_BEZEL, parent=hinge))
    laptop.append(cube("screen", (0, -lid_d / 2 - 4, -0.12), (LAP_W - 18, lid_d - 26, 0.1), M_SCREEN, parent=hinge))
    hinge.rotation_euler = (math.radians(-112), 0, 0)
    laptop.append(hinge)


# ---- the cat at the far end of the cable --------------------------------------------------------
M_FUR = mat("fur", (0.34, 0.33, 0.32), 0.85)
M_FUR_D = mat("fur_dark", (0.20, 0.19, 0.18), 0.85)
M_WHITE = mat("fur_white", (0.86, 0.84, 0.80), 0.85)
M_PINK = mat("pink", (0.85, 0.52, 0.52), 0.6)
M_EYE = mat("eye", (0.55, 0.62, 0.12), 0.08)
M_PUPIL = mat("pupil", (0.01, 0.01, 0.01), 0.05)
M_SHINE = mat("shine", (1.0, 1.0, 1.0), 0.05)
M_COLLAR = mat("collar", (0.10, 0.26, 0.55), 0.5)
M_BOX = mat("box", (0.12, 0.13, 0.15), 0.45, 0.3)
CAT_POS = Vector((200.0, 135.0, 0.0))          # mm, on the desk to the right of and behind the laptop
CAT_YAW = -18.0                                # degrees; the cat's local -y (its face) turns towards the camera
CAT_SCALE = 0.85
cat_parts = []
CAT_PORT = {}


def build_cat(floor_z):
    root = bpy.data.objects.new("cat", None)
    scene.collection.objects.link(root)
    root.location = (CAT_POS + Vector((0, 0, floor_z))) * MM
    root.rotation_euler = (0, 0, math.radians(CAT_YAW))
    root.scale = (CAT_SCALE,) * 3
    P = root
    parts = [
        sphere("body", (0, 8, 62), (46, 44, 64), M_FUR, P),
        sphere("haunch_l", (-30, 18, 32), (26, 34, 30), M_FUR, P),
        sphere("haunch_r", (30, 18, 32), (26, 34, 30), M_FUR, P),
        sphere("chest", (0, -26, 72), (26, 16, 38), M_WHITE, P),
        sphere("head", (0, -14, 140), (38, 34, 33), M_FUR, P),
        sphere("cheek_l", (-17, -38, 128), (15, 11, 11), M_WHITE, P),
        sphere("cheek_r", (17, -38, 128), (15, 11, 11), M_WHITE, P),
        sphere("chin", (0, -40, 120), (9, 7, 6), M_WHITE, P),
        sphere("nose", (0, -48, 136), (4.2, 3, 3), M_PINK, P),
        sphere("brow", (0, -30, 156), (20, 10, 8), M_FUR_D, P),
    ]
    # front legs and paws
    for s in (-1, 1):
        parts.append(cylinder("leg", (s * 15, -26, 28), 8.5, 52, M_FUR, P))
        parts.append(sphere("paw", (s * 15, -32, 5), (11, 15, 6), M_WHITE, P))
        for t in (-1, 0, 1):
            parts.append(sphere("toe", (s * 15 + t * 4.5, -45, 4), (3.2, 3, 2.6), M_WHITE, P))
    # ears: outer cones and pink insides, tipped outward
    for s in (-1, 1):
        e = cone("ear", (s * 21, -10, 170), 15, 1.5, 30, M_FUR, P, rot=(math.radians(-8), math.radians(s * 22), 0), verts=24)
        i = cone("ear_in", (s * 20.3, -14.5, 168), 10, 0.8, 22, M_PINK, P, rot=(math.radians(-8), math.radians(s * 22), 0), verts=24)
        parts += [e, i]
    # eyes: almond, half closed in a calm slow blink, slit pupils, a highlight
    for s in (-1, 1):
        parts.append(sphere("eye", (s * 14, -39.5, 146), (7.2, 4.2, 6.6), M_EYE, P, rot=(0, math.radians(s * -10), 0)))
        parts.append(sphere("lid", (s * 14, -40.0, 152.2), (8.2, 4.6, 2.4), M_FUR, P, rot=(0, math.radians(s * -10), 0)))
        parts.append(sphere("pupil", (s * 14, -43.2, 145.6), (1.9, 1, 4.6), M_PUPIL, P))
        parts.append(sphere("shine", (s * 14 + 2.4, -43.8, 148.0), (1.2, 0.8, 1.2), M_SHINE, P, seg=16))
    # whiskers
    for s in (-1, 1):
        for k, (dz, ang) in enumerate(((3, 6), (0, 0), (-3, -6))):
            w = cylinder("whisker", (s * 32, -42, 128 + dz), 0.35, 34, M_WHITE, P,
                         rot=(0, math.radians(90), math.radians(s * (8 + ang))), verts=8)
            parts.append(w)
    # tabby stripes on the head and back
    for k in range(3):
        parts.append(sphere("stripe", (0, -12 + k * 9, 172 - k * 4), (5 - k, 9, 2.5), M_FUR_D, P))
    for k in range(4):
        parts.append(sphere("stripe", (0, 26 + k * 6, 108 - k * 20), (28 - k * 3, 10, 3.2), M_FUR_D, P, rot=(math.radians(20 + k * 10), 0, 0)))
    # tail, curled round the front paws
    tail = tube("tail", [(30, 44, 6), (52, 10, 5), (38, -38, 5), (6, -52, 5)], 7.5, M_FUR, parent=P)
    parts.append(tail)
    parts.append(sphere("tail_tip", (6, -52, 5), (8, 8, 7.5), M_FUR_D, P))
    # collar with a little FireWire box on the front
    bpy.ops.mesh.primitive_torus_add(major_radius=33 * MM, minor_radius=3.0 * MM, location=Vector((0, -3, 102)) * MM,
                                     rotation=(math.radians(-12), 0, 0))
    collar = _finish(bpy.context.object, M_COLLAR, "collar", parent=P)
    parts.append(collar)
    bx = cube("fw_box", (0, -44, 90), (24, 15, 17), M_BOX, P, bevel=1.5)
    port = cube("fw_port", (0, -51.6, 90), (8.2, 0.6, 4.9), M_PUPIL, P)
    tag = cylinder("tag", (0, -38, 100.5), 1.2, 6, M_STEEL, P, rot=(0, math.radians(90), 0), verts=12)
    parts += [bx, port, tag]
    bpy.context.view_layer.update()
    # plug in the box: same FireWire 800 plug as at the laptop end, pointing into the port
    mw = root.matrix_world
    mouth = mw @ (Vector((0, -51.9, 90)) * MM)
    out_dir = (mw.to_3x3() @ Vector((0, -1, 0))).normalized()
    CAT_PORT["mouth"], CAT_PORT["dir"] = mouth, out_dir
    plug = bpy.data.objects.new("cat_plug", None)
    scene.collection.objects.link(plug)
    plug.location = mouth
    plug.rotation_euler = out_dir.to_track_quat("X", "Z").to_euler()
    parts.append(cube("cat_plug_metal", (-3.0, 0, 0), (7.0, 7.4, 4.3), M_STEEL, plug))
    parts.append(cube("cat_plug_over", (15.0, 0, 0), (30.0, 16.4, 10.4), M_RUBBER, plug, bevel=2.0))
    parts.append(cone("cat_plug_strain", (36.0, 0, 0), 4.6, 3.4, 12, M_RUBBER, plug, rot=(0, math.radians(90), 0)))
    parts.append(plug)
    parts.append(root)
    cat_parts.extend(parts)
    return parts


def fw_cable_to_cat(floor_z):
    """Cable from the strain relief of the plug in the card to the plug in the cat's box, lying on the desk."""
    x0 = LX1 + 0.6 + 42.0
    p0 = (x0, -YC, FW_ZC)
    end = CAT_PORT["mouth"] / MM + CAT_PORT["dir"] * 42.0
    d = CAT_PORT["dir"]
    r = 3.0
    fz = floor_z + r
    pts = [p0, (x0 + 40, -YC + 4, fz + 0.5), (end.x - d.x * 10 - 30, end.y - 60, fz), (end.x + d.x * 40, end.y + d.y * 40, fz + 2), tuple(end)]
    hd = [((p0[0] - 12, p0[1], p0[2]), (p0[0] + 18, p0[1], p0[2] - 1)), None, None, None,
          (tuple(end + d * 25), tuple(end - d * 25))]
    return tube("fw_cable_curve", pts, r, M_RUBBER, handles=hd)


def shot(name, az, el, dist, look=None, hide=(), offsets=None, lens=70, show=()):
    if ONLY and name not in ONLY:
        return
    for o in list(bpy.data.objects):
        o.hide_render = o.name.startswith("_hidden")
    for o in hide:
        o.hide_render = True
        if o is board:
            for b in board_objs:
                b.hide_render = True
    moved = []
    for o, d in (offsets or {}).items():
        o.location += Vector(d)
        moved.append((o, d))
    t = look if look is not None else centre
    target.location = t
    a, e = math.radians(az), math.radians(el)
    cam.location = (t[0] + dist * math.cos(e) * math.cos(a), t[1] + dist * math.cos(e) * math.sin(a), t[2] + dist * math.sin(e))
    cam_d.lens = lens
    scene.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)
    for o, d in moved:
        o.location -= Vector(d)
    print("RENDERED", name, flush=True)


props = [plate, pad]
cable = fw + [fw_cable]
Z = Vector((0, 0, 1))
card_views = [under_light, under_light2]
shot("assembled_plug_end", 205, 24, 0.20, hide=cable + card_views, look=centre + Vector((-0.006, 0, -0.002)))
shot("assembled_fw_end", -32, 24, 0.20, hide=cable + card_views)
shot("assembled_underside", 245, -30, 0.19, hide=cable + [floor], look=centre + Vector((-0.004, 0, 0)))
shot("exploded", 222, 14, 0.27, hide=cable + card_views + [floor],
     offsets={top: (0, 0, 0.030), board: (0, 0, 0.014), plate: (0, 0, -0.026), pad: (0, 0, -0.013)},
     look=centre + Vector((0, 0, 0.0)))
shot("open_board_in_bottom", 228, 46, 0.20, hide=cable + card_views + [top])
shot("cable_fw", -40, 20, 0.15, hide=card_views, look=Vector((LX1 * MM, -YC * MM, FW_ZC * MM)) + Vector((0.006, 0, 0)))

# ---- laptop scenes -------------------------------------------------------------------------
if not ONLY or any(s.startswith("in_laptop") for s in ONLY):
    floor_z = -1.5
    build_laptop()
    for o in small_lights + [under_light, under_light2, floor]:
        o.name = "_hidden_" + o.name
    bpy.ops.mesh.primitive_plane_add(size=2.0, location=(0, 0, floor_z * MM))
    desk = bpy.context.object
    desk.name = "desk"
    desk.data.materials.append(M_DESK)
    sun = bpy.data.lights.new("sun", "SUN")
    sun.energy, sun.angle = 1.6, math.radians(8)
    so = bpy.data.objects.new("sun", sun)
    so.rotation_euler = (math.radians(48), math.radians(12), math.radians(-35))
    scene.collection.objects.link(so)
    fill = bpy.data.lights.new("fill", "AREA")
    fill.energy, fill.size = 15, 0.6
    fo = bpy.data.objects.new("fill", fill)
    fo.location = (0.35, -0.55, 0.45)
    fo.rotation_euler = (math.radians(55), 0, math.radians(35))
    scene.collection.objects.link(fo)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.3
    build_cat(floor_z)
    curve = fw_cable_to_cat(floor_z)
    look = Vector([float(v) for v in os.environ.get("TW_LOOK", "0.075,0.045,0.03").split(",")])
    az, el, dist, lens = [float(v) for v in os.environ.get("TW_CAM", "-62,18,0.42,32").split(",")]
    shot("in_laptop_no_cable", az, el, dist, look=look, lens=lens, hide=cable + [curve] + cat_parts)
    shot("in_laptop_cable", az, el, dist, look=look, lens=lens, hide=[fw_cable])
