"""Small Blender helpers shared by the asset scripts (run inside env/blender)."""
from __future__ import annotations

import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix


def args(argv=None):
    argv = sys.argv if argv is None else argv
    return argv[argv.index('--') + 1:] if '--' in argv else []


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mat(M):
    return Matrix([list(map(float, r)) for r in np.asarray(M)])


def verts(ob):
    a = np.empty(len(ob.data.vertices) * 3, np.float64)
    ob.data.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


def tris(ob):
    me = ob.data
    me.calc_loop_triangles()
    t = np.empty(len(me.loop_triangles) * 3, np.int64)
    me.loop_triangles.foreach_get('vertices', t)
    return t.reshape(-1, 3)


def activate(ob):
    for o in bpy.context.view_layer.objects:
        if o is not None:
            o.select_set(False)
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)


def gpu(kind='OPTIX'):
    """Cycles on the GPU (call after any read_factory_settings). kind: OPTIX or CUDA."""
    p = bpy.context.preferences.addons['cycles'].preferences
    p.compute_device_type = kind
    p.get_devices()
    for d in p.devices:
        d.use = d.type == kind
    bpy.context.scene.cycles.device = 'GPU'


def manifold_report(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    nonman = sum(1 for e in bm.edges if not e.is_manifold)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    wire = sum(1 for v in bm.verts if v.is_wire)
    # components
    seen, comps = set(), 0
    for v in bm.verts:
        if v.index in seen:
            continue
        comps += 1
        stack = [v]
        seen.add(v.index)
        while stack:
            u = stack.pop()
            for e in u.link_edges:
                w = e.other_vert(u)
                if w.index not in seen:
                    seen.add(w.index); stack.append(w)
    out = dict(verts=len(bm.verts), faces=len(bm.faces), tris=sum(len(f.verts) - 2 for f in bm.faces),
               quads=sum(1 for f in bm.faces if len(f.verts) == 4), nonmanifold_edges=nonman, boundary_edges=boundary,
               wire_verts=wire, components=comps, euler=len(bm.verts) - len(bm.edges) + len(bm.faces))
    bm.free()
    return out
