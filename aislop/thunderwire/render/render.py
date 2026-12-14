"""Blender scene for the thunderwire renders.

  blender -b -P render/render.py -- BOARD.glb OUTDIR [samples]

BOARD.glb comes from 'kicad-cli pcb export glb --user-origin 0x0mm' (board frame: x, -y, z in metres);
the shells and props are the STL files written by case/shell.py (same frame, millimetres).
"""
import math
import os
import sys
import bpy
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:]
GLB, OUT = argv[0], argv[1]
SAMPLES = int(argv[2]) if len(argv) > 2 else 96
HERE = os.path.dirname(os.path.abspath(__file__))
CASE = os.path.join(HERE, "..", "case", "out")
PROPS = os.path.join(HERE, "props")
os.makedirs(OUT, exist_ok=True)
MM = 0.001

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = SAMPLES
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = 1600, 1000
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


def mat(name, color, rough=0.5, metal=0.0, alpha=1.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if alpha < 1.0:
        b.inputs["Alpha"].default_value = alpha
        for key in ("Transmission Weight", "Transmission"):
            if key in b.inputs:
                b.inputs[key].default_value = 0.6
                break
    return m


M_SHELL = mat("shell", (0.07, 0.36, 0.40), 0.5)            # petrol top
M_SHELL2 = mat("shell_bottom", (0.10, 0.11, 0.13), 0.6)     # graphite bottom
M_ALU = mat("alu", (0.75, 0.76, 0.78), 0.35, 1.0)
M_STEEL = mat("steel", (0.8, 0.8, 0.82), 0.25, 1.0)
M_RUBBER = mat("rubber", (0.03, 0.03, 0.035), 0.7)
M_FLOOR = mat("floor", (0.62, 0.64, 0.68), 0.85)


def stl(path, material, name):
    before = set(bpy.data.objects)
    bpy.ops.wm.stl_import(filepath=path, global_scale=MM)
    obj = [o for o in bpy.data.objects if o not in before][0]
    obj.name = name
    obj.data.materials.clear()
    obj.data.materials.append(material)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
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
# arrive as one mesh per part with no material at all.  They get one here, by reference designator; the two
# parts that are visibly two-tone are split by height (substrate | bare die, ceramic base | metal lid).
M_PKG = mat("package", (0.03, 0.03, 0.035), 0.45)
M_DIE = mat("die", (0.20, 0.22, 0.26), 0.25, 0.6)
M_SUBSTRATE = mat("substrate", (0.05, 0.25, 0.12), 0.5)
M_CERAMIC = mat("ceramic", (0.62, 0.55, 0.40), 0.6)
M_CAN = mat("can", (0.74, 0.72, 0.68), 0.3, 1.0)
OWN_MODELS = {"U20": (M_PKG,), "U16": (M_PKG,), "U23": (M_PKG,), "J1": (M_STEEL,), "J2": (M_STEEL,),
              "U1": (M_SUBSTRATE, M_DIE, 0.5), "X1": (M_CERAMIC, M_CAN, 0.75)}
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

lo, hi = bbox(board_objs)
print("BOARD_BBOX_MM", [round(v * 1000, 2) for v in lo], [round(v * 1000, 2) for v in hi])

top = stl(os.path.join(CASE, "shell_top.stl"), M_SHELL, "shell_top")
bottom = stl(os.path.join(CASE, "shell_bottom.stl"), M_SHELL2, "shell_bottom")
heatsink = stl(os.path.join(PROPS, "heatsink.stl"), M_ALU, "heatsink")
props = {
    "usbc_plug_metal": M_STEEL, "usbc_plug_overmold": M_RUBBER, "usbc_lock_screw": M_STEEL, "usbc_cable": M_RUBBER,
    "fw_plug_metal": M_STEEL, "fw_plug_overmold": M_RUBBER, "fw_cable": M_RUBBER,
}
cables = [stl(os.path.join(PROPS, k + ".stl"), m, k) for k, m in props.items()]
slo, shi = bbox([top, bottom])
print("SHELL_BBOX_MM", [round(v * 1000, 2) for v in slo], [round(v * 1000, 2) for v in shi])
centre = (slo + shi) / 2

# ---- floor, lights, camera -------------------------------------------------------------------
bpy.ops.mesh.primitive_plane_add(size=40, location=(centre.x, centre.y, slo.z - 0.0002))
floor = bpy.context.object
floor.data.materials.append(M_FLOOR)


def light(loc, energy, size):
    d = bpy.data.lights.new("l", "AREA")
    d.energy, d.size = energy, size
    o = bpy.data.objects.new("l", d)
    o.location = loc
    scene.collection.objects.link(o)
    c = o.constraints.new("TRACK_TO")
    c.target = target
    c.track_axis, c.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"


target = bpy.data.objects.new("target", None)
target.location = centre
scene.collection.objects.link(target)
light((centre.x - 0.12, centre.y - 0.16, 0.22), 1.1, 0.2)
light((centre.x + 0.2, centre.y + 0.05, 0.16), 0.6, 0.25)
light((centre.x, centre.y + 0.2, 0.1), 0.35, 0.3)
cam_d = bpy.data.cameras.new("cam")
cam_d.lens = 70
cam = bpy.data.objects.new("cam", cam_d)
scene.collection.objects.link(cam)
scene.camera = cam
ct = cam.constraints.new("TRACK_TO")
ct.target = target
ct.track_axis, ct.up_axis = "TRACK_NEGATIVE_Z", "UP_Y"


def shot(name, az, el, dist, look=None, hide=(), offsets=None):
    if ONLY and name not in ONLY:
        return
    for o in list(bpy.data.objects):
        o.hide_render = False
    for o in hide:
        o.hide_render = True
        if o is board:
            for b in board_objs:
                b.hide_render = True
    moved = []
    for o, dz in (offsets or {}).items():
        o.location.z += dz
        moved.append((o, dz))
    t = look if look is not None else centre
    target.location = t
    a, e = math.radians(az), math.radians(el)
    cam.location = (t[0] + dist * math.cos(e) * math.cos(a), t[1] + dist * math.cos(e) * math.sin(a), t[2] + dist * math.sin(e))
    scene.render.filepath = os.path.join(OUT, name + ".png")
    bpy.ops.render.render(write_still=True)
    for o, dz in moved:
        o.location.z -= dz
    print("RENDERED", name)


cab = cables
shot("assembled_usbc_end", 215, 28, 0.21, hide=cab)
shot("assembled_fw_end", -35, 26, 0.21, hide=cab)
shot("assembled_top", 250, 62, 0.21, hide=cab)
shot("exploded", 228, 20, 0.27, hide=cab, offsets={top: 0.038, board: 0.014, heatsink: 0.014},
     look=Vector((centre.x, centre.y, centre.z + 0.018)))
shot("open_board_in_bottom", 235, 42, 0.20, hide=cab + [top])
wide = Vector((centre.x, centre.y, centre.z))
shot("cables_usbc_side", 222, 24, 0.40, look=wide)
shot("cables_fw_side", -38, 24, 0.40, look=wide)
shot("cables_top", 268, 58, 0.42, look=wide)
