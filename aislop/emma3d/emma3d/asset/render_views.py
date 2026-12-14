"""Render a mesh (or a whole .blend) from given cameras with Cycles (Blender).

  env/blender emma3d/asset/render_views.py -- --cams cams.json --out DIR [--blend F | --glb F] [--mode albedo|lit]
      [--device CPU|CUDA|OPTIX] [--samples N] [--res PX]
cams.json: {"fov_deg": f, "cams": [{"name": n, "world_from_cam_cv": 4x4}]}  (OpenCV camera axes, canonical frame)
albedo: base colour as emission (comparable with splat renders); lit: the scene's materials under a soft sky + sun.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np

from emma3d.asset import bl

CV_TO_BL = np.diag([1.0, -1.0, -1.0, 1.0])   # OpenCV camera axes -> Blender camera axes


def setup(a):
    if a.blend:
        bpy.ops.wm.open_mainfile(filepath=a.blend)
    else:
        bl.reset()
        bpy.ops.import_scene.gltf(filepath=a.glb)
    sc = bpy.context.scene
    for c in sc.view_layers[0].layer_collection.children:
        if c.name == 'reference':
            c.exclude = True
    if a.mode == 'albedo':
        for m in bpy.data.materials:
            if not m.node_tree:
                continue
            nt = m.node_tree
            p = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
            o = next((n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'), None)
            if p is None or o is None:
                continue
            em = nt.nodes.new('ShaderNodeEmission')
            bc = p.inputs['Base Color']
            if bc.links:
                nt.links.new(bc.links[0].from_socket, em.inputs['Color'])
            else:
                em.inputs['Color'].default_value = bc.default_value
            nt.links.new(em.outputs[0], o.inputs['Surface'])
    w = bpy.data.worlds.new('w'); sc.world = w
    bg = w.node_tree.nodes['Background']
    if a.mode == 'albedo':
        bg.inputs['Strength'].default_value = 0.0
    else:
        bg.inputs['Color'].default_value = (0.8, 0.85, 1.0, 1); bg.inputs['Strength'].default_value = 0.6
        sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
        sun.data.energy = 3.0; sun.data.angle = math.radians(10); sun.rotation_euler = (math.radians(40), 0, math.radians(30))
        sc.collection.objects.link(sun)
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = a.samples
    sc.cycles.use_denoising = a.mode == 'lit'
    if a.device == 'CPU':
        sc.cycles.device = 'CPU'
    else:
        bl.gpu(a.device)
    sc.render.resolution_x = sc.render.resolution_y = a.res
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    return sc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cams', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--blend'); ap.add_argument('--glb')
    ap.add_argument('--mode', default='albedo', choices=['albedo', 'lit'])
    ap.add_argument('--device', default='CPU')
    ap.add_argument('--samples', type=int, default=16)
    ap.add_argument('--res', type=int, default=512)
    a = ap.parse_args(bl.args())
    js = json.loads(Path(a.cams).read_text())
    sc = setup(a)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam); sc.camera = cam
    cam.data.angle = math.radians(js['fov_deg']); cam.data.clip_start = 0.01; cam.data.clip_end = 100
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for c in js['cams']:
        cam.matrix_world = bl.mat(np.array(c['world_from_cam_cv']) @ CV_TO_BL)
        sc.render.filepath = str(out / f"{c['name']}_{a.mode}.png")
        bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    main()
