"""EmmaAlbedo: one node group that maps a UVMap coordinate to Emma's base colour for the whole cat (Blender).

Layout (rest mesh v3), one UVMap, three UDIM-style tiles, three 4096 px images:
  u in [0, 1)  tile 1001  body (every face but the new head/neck)  -> BODY  albedo_paint_4k.png
  u in [1, 2)  tile 1002  head (in front of the neck cut plane)    -> HEAD  albedo_head_paint_4k.png   at (u - 1, v)
  u in [2, 3)  tile 1003  neck / chest sleeve                      -> NECK  albedo_neck_paint_4k.png   at (u - 2, v)
The group picks the image by floor(u), so a skin material and a hair material (root UV) give the same colour.
glTF has no node groups: gltf_materials() temporarily swaps in three plain materials (one image each, REPEAT wrap, so
a tile's u in [k, k + 1) samples its own image) for export.
"""
from __future__ import annotations

from contextlib import contextmanager
from pathlib import Path

import bpy

from emma3d.asset import frame

NAME = 'EmmaAlbedo'
BODY = frame.ASSET / 'albedo_paint_4k.png'
HEAD = frame.ASSET / 'albedo_head_paint_4k.png'
NECK = frame.ASSET / 'albedo_neck_paint_4k.png'
TILES = ('body', 'head', 'neck')


def image(path):
    img = bpy.data.images.load(str(path), check_existing=True)
    img.colorspace_settings.name = 'sRGB'
    return img


def group(body=BODY, head=HEAD, neck=NECK):
    """(Re)build the node group: input Vector (UV), outputs Color, Alpha=1."""
    ng = bpy.data.node_groups.get(NAME) or bpy.data.node_groups.new(NAME, 'ShaderNodeTree')
    ng.nodes.clear()
    if not ng.interface.items_tree:
        ng.interface.new_socket('UV', in_out='INPUT', socket_type='NodeSocketVector')
        ng.interface.new_socket('Color', in_out='OUTPUT', socket_type='NodeSocketColor')
    gi, go = ng.nodes.new('NodeGroupInput'), ng.nodes.new('NodeGroupOutput')
    sep = ng.nodes.new('ShaderNodeSeparateXYZ'); ng.links.new(gi.outputs[0], sep.inputs[0])
    cols = []
    for k, (name, path) in enumerate(zip(TILES, (body, head, neck))):
        t = ng.nodes.new('ShaderNodeTexImage'); t.name = name; t.image = image(path)
        sub = ng.nodes.new('ShaderNodeVectorMath'); sub.operation = 'SUBTRACT'; sub.inputs[1].default_value = (k, 0, 0)
        ng.links.new(gi.outputs[0], sub.inputs[0]); ng.links.new(sub.outputs[0], t.inputs['Vector'])
        cols.append(t)
    out = cols[0].outputs['Color']
    for k in (1, 2):                                   # u >= k -> tile k
        cmp = ng.nodes.new('ShaderNodeMath'); cmp.operation = 'GREATER_THAN'; cmp.inputs[1].default_value = k - 1e-5
        ng.links.new(sep.outputs['X'], cmp.inputs[0])
        mix = ng.nodes.new('ShaderNodeMix'); mix.data_type = 'RGBA'
        ng.links.new(cmp.outputs[0], mix.inputs['Factor'])
        ng.links.new(out, mix.inputs['A']); ng.links.new(cols[k].outputs['Color'], mix.inputs['B'])
        out = mix.outputs['Result']
    ng.links.new(out, go.inputs[0])
    return ng


def set_images(body=None, head=None, neck=None):
    ng = bpy.data.node_groups[NAME]
    for k, p in (('body', body), ('head', head), ('neck', neck)):
        if p:
            ng.nodes[k].image = image(p)


def skin_material(name='emma_skin', roughness=0.8):
    """Principled skin whose base colour is EmmaAlbedo(UVMap)."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial'); p = nt.nodes.new('ShaderNodeBsdfPrincipled')
    p.inputs['Roughness'].default_value = roughness
    uv = nt.nodes.new('ShaderNodeUVMap'); uv.uv_map = 'UVMap'
    g = nt.nodes.new('ShaderNodeGroup'); g.node_tree = bpy.data.node_groups[NAME]
    nt.links.new(uv.outputs[0], g.inputs[0]); nt.links.new(g.outputs[0], p.inputs['Base Color'])
    nt.links.new(p.outputs[0], out.inputs['Surface'])
    return m


def assign(ob):
    """One skin material on every face of ob (the group does the body/head switch)."""
    m = skin_material()
    ob.data.materials.clear(); ob.data.materials.append(m)
    for p in ob.data.polygons:
        p.material_index = 0
    return m


@contextmanager
def gltf_materials(ob):
    """Temporarily: one plain material per tile (body, head, neck image), assigned by floor(u) of each face."""
    import numpy as np
    me = ob.data
    keep = list(me.materials); idx = [p.material_index for p in me.polygons]
    ng = bpy.data.node_groups[NAME]
    mats = []
    for nm, key in (('emma_body', 'body'), ('emma_head', 'head'), ('emma_neck', 'neck')):
        m = bpy.data.materials.new(nm)
        nt = m.node_tree; p = nt.nodes['Principled BSDF']; p.inputs['Roughness'].default_value = 0.8
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = ng.nodes[key].image; t.extension = 'REPEAT'
        nt.links.new(t.outputs['Color'], p.inputs['Base Color'])
        mats.append(m)
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    me.materials.clear()
    for m in mats:
        me.materials.append(m)
    for p in me.polygons:
        p.material_index = min(int(np.floor(uv[p.loop_start:p.loop_start + p.loop_total, 0].mean())), 2)
    try:
        yield
    finally:
        me.materials.clear()
        for m in keep:
            me.materials.append(m)
        for p, i in zip(me.polygons, idx):
            p.material_index = i
        for m in mats:
            bpy.data.materials.remove(m)
