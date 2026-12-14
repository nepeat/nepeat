"""Blender smoke test: versions, Cycles devices, EEVEE headless, a Cycles render of a sphere with a hair-curves groom.

  env/blender env/blender_smoke.py -- [--device CPU|CUDA|OPTIX] [--out DIR] [--hairs N] [--samples S] [--res PX]
GPU devices: run under  flock data/gpu.lock .
"""
import argparse
import sys
import time
from pathlib import Path

import bpy
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('--device', default='CPU')
ap.add_argument('--out', default='/tmp/emma3d_blender_smoke')
ap.add_argument('--hairs', type=int, default=20000)
ap.add_argument('--samples', type=int, default=64)
ap.add_argument('--res', type=int, default=512)
ap.add_argument('--eevee', action='store_true')
a = ap.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
out = Path(a.out)
out.mkdir(parents=True, exist_ok=True)

import scipy
print('blender', bpy.app.version_string, 'python', sys.version.split()[0], 'numpy', np.__version__, 'scipy', scipy.__version__)
prefs = bpy.context.preferences.addons['cycles'].preferences
for t in ('CUDA', 'OPTIX'):
    prefs.compute_device_type = t
    prefs.get_devices()
    print('cycles', t, [d.name for d in prefs.devices if d.type == t])

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.1, segments=64, ring_count=32)
sph = bpy.context.object
bpy.ops.object.shade_smooth()
m = bpy.data.materials.new('skin'); m.use_nodes = True
m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.8, 0.6, 0.4, 1)
sph.data.materials.append(m)

# groom: N strands of 6 points along the normal with a little droop, roots on the sphere
rng = np.random.default_rng(0)
d = rng.normal(size=(a.hairs, 3)); d /= np.linalg.norm(d, axis=1, keepdims=True)
k = 6
t = np.linspace(0, 1, k)[None, :, None]
L = 0.03
pts = d[:, None] * (0.1 + L * t) + np.array([0, 0, -1.0]) * (L * 0.5 * t ** 2)
hc = bpy.data.hair_curves.new('fur')
hc.add_curves([k] * a.hairs)
hc.position_data.foreach_set('vector', pts.reshape(-1).astype(np.float32))
rad = hc.attributes.new('radius', 'FLOAT', 'POINT')
rad.data.foreach_set('value', np.tile(np.linspace(0.0004, 0.0001, k), a.hairs).astype(np.float32))
fur = bpy.data.objects.new('fur', hc)
sc.collection.objects.link(fur)
hm = bpy.data.materials.new('hair'); hm.use_nodes = True
nt = hm.node_tree
for n in list(nt.nodes):
    if n.type != 'OUTPUT_MATERIAL':
        nt.nodes.remove(n)
hb = nt.nodes.new('ShaderNodeBsdfHairPrincipled')
hb.parametrization = 'COLOR'
hb.inputs['Color'].default_value = (0.75, 0.5, 0.3, 1)
nt.links.new(hb.outputs[0], nt.nodes['Material Output'].inputs['Surface'])
hc.materials.append(hm)

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
sc.collection.objects.link(cam); sc.camera = cam
cam.location = (0, -0.5, 0.15); cam.rotation_euler = (np.radians(73), 0, 0)
cam.data.lens = 60
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy = 3; sun.rotation_euler = (0.7, 0.2, 0.5)
sc.collection.objects.link(sun)
w = bpy.data.worlds.new('w'); sc.world = w; w.use_nodes = True
w.node_tree.nodes['Background'].inputs['Color'].default_value = (0.3, 0.3, 0.35, 1)
sc.render.resolution_x = sc.render.resolution_y = a.res

def render(engine, path):
    sc.render.engine = engine
    sc.render.filepath = str(path)
    t0 = time.time()
    bpy.ops.render.render(write_still=True)
    return time.time() - t0

if a.eevee:
    try:
        eng = 'BLENDER_EEVEE_NEXT' if 'BLENDER_EEVEE_NEXT' in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items] else 'BLENDER_EEVEE'
        sec = render(eng, out / 'eevee.png')
        print(f'EEVEE ({eng}) OK {sec:.1f} s ->', out / 'eevee.png')
    except Exception as e:  # noqa: BLE001
        print('EEVEE FAILED', repr(e))

sc.cycles.samples = a.samples
sc.cycles.use_denoising = False
if a.device != 'CPU':
    prefs = bpy.context.preferences.addons['cycles'].preferences  # read_factory_settings freed the old one
    prefs.compute_device_type = a.device
    prefs.get_devices()
    for dv in prefs.devices:
        dv.use = dv.type == a.device
    sc.cycles.device = 'GPU'
else:
    sc.cycles.device = 'CPU'
sec = render('CYCLES', out / f'cycles_{a.device.lower()}.png')
print(f'CYCLES {a.device} {a.hairs} strands, {a.samples} spp, {a.res}px: {sec:.1f} s ->', out / f'cycles_{a.device.lower()}.png')
