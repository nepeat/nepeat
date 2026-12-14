"""Bake the generated colour (TRELLIS texture on the source mesh) onto the rest mesh's UVs (Cycles selected-to-active)."""
from __future__ import annotations

import time

import bpy
import numpy as np

from emma3d.asset import bl

RES = 4096


def albedo_material(ob, img):
    m = bpy.data.materials.new('emma_fur_albedo')
    nt = m.node_tree
    bsdf = nt.nodes['Principled BSDF']
    bsdf.inputs['Roughness'].default_value = 0.8
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = img
    tex.location = (-400, 200)
    nt.nodes.active = tex           # bake target; linked to Base Color only after the bake (a loop bakes black)
    ob.data.materials.clear()
    ob.data.materials.append(m)
    return m, lambda: nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])


def bake(src, rest, out, res=RES, device='CPU', cage=0.006, samples=4):
    img = bpy.data.images.new('albedo_generated_4k', res, res, alpha=False)
    img.colorspace_settings.name = 'sRGB'
    _, link = albedo_material(rest, img)
    for m in src.data.materials:   # TRELLIS' glb says metallic = 1, which zeroes the diffuse-colour pass
        p = m.node_tree.nodes.get('Principled BSDF')
        for l in list(p.inputs['Metallic'].links):
            m.node_tree.links.remove(l)
        p.inputs['Metallic'].default_value = 0.0
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    if device == 'CPU':
        sc.cycles.device = 'CPU'
    else:
        bl.gpu(device)
    sc.cycles.samples = samples
    b = sc.render.bake
    b.use_selected_to_active = True
    b.cage_extrusion = cage
    b.max_ray_distance = 3 * cage
    b.margin = 16
    b.margin_type = 'EXTEND'
    b.use_pass_direct = b.use_pass_indirect = False
    b.use_pass_color = True
    bpy.ops.object.select_all(action='DESELECT')
    src.hide_render = False
    src.select_set(True)
    rest.select_set(True)
    bpy.context.view_layer.objects.active = rest
    t0 = time.time()
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'COLOR'}, use_clear=True, margin=16)
    print(f'bake {res}px {time.time() - t0:.1f} s')
    link()
    img.filepath_raw = str(out / 'albedo_generated_4k.png')
    img.file_format = 'PNG'
    img.save()
    img.filepath = str(out / 'albedo_generated_4k.png')
    img.source = 'FILE'
    px = np.empty(res * res * 4, np.float32); img.pixels.foreach_get(px)
    return dict(bake_seconds=round(time.time() - t0, 1), mean_rgb=px.reshape(-1, 4)[:, :3].mean(0).round(3).tolist())
