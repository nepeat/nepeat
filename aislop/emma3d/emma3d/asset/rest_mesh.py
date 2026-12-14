"""Rest mesh for rigging / painting / grooming, built in Blender from the generated walk mesh.

  env/blender emma3d/asset/rest_mesh.py -- [--faces 24000] [--out data/out/asset]

1. import emma_walk_mesh.glb (Blender's glTF import lands in the 'raw' z-up asset frame), weld UV-seam duplicates
2. move to the canonical frame (emma3d.asset.frame: Z up, paws on Z=0, nose -Y, metres; scale from the tile GUESS)
3. QuadriFlow remesh to an even all-quad surface (the source is a closed manifold with four separate legs; QuadriFlow
   works on the surface, so legs that do not touch stay apart); report deviation to the source
4. seams (uv.py), unwrap, pack for a 4096 px texture; bake the generated colour onto the new UVs (bake.py)
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils.bvhtree import BVHTree

from emma3d.asset import bl, frame


def import_source():
    bpy.ops.import_scene.gltf(filepath=str(frame.WALK / 'emma_walk_mesh.glb'))
    obs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    assert len(obs) == 1, obs
    src = obs[0]
    bl.activate(src)
    bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in list(bpy.context.scene.objects):
        if o is not src:
            bpy.data.objects.remove(o)
    src.name = src.data.name = 'emma_src'
    bm = bmesh.new(); bm.from_mesh(src.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bm.to_mesh(src.data); bm.free()
    v = bl.verts(src)
    assert abs(v[:, 2].min() - frame.Z_MIN_RAW) < 1e-6, ('glb import is not the raw frame', v.min(0), v.max(0))
    src.data.transform(bl.mat(frame.CANON_FROM_RAW))
    src.data.update()
    return src


def remesh(src, faces):
    bpy.ops.object.select_all(action='DESELECT')
    rest = src.copy(); rest.data = src.data.copy()
    rest.name = rest.data.name = 'emma_rest'
    bpy.context.scene.collection.objects.link(rest)
    rest.data.materials.clear()
    bl.activate(rest)
    t0 = time.time()
    r = bpy.ops.object.quadriflow_remesh(target_faces=faces, use_mesh_symmetry=False, use_preserve_sharp=False,
                                         use_preserve_boundary=False, preserve_attributes=False, smooth_normals=False,
                                         mode='FACES', seed=0)
    print('quadriflow', r, f'{time.time() - t0:.1f} s')
    for uv in list(rest.data.uv_layers):
        rest.data.uv_layers.remove(uv)
    return rest


def taubin(ob, iters, lam=0.5, mu=-0.53):
    """Volume-preserving Taubin smoothing (uniform weights): removes the generator's centimetre-scale fur-clump ridges
    without shrinking ears, paws or the tail the way plain Laplacian smoothing would."""
    if iters <= 0:
        return
    me = ob.data
    E = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get('vertices', E); E = E.reshape(-1, 2)
    import scipy.sparse as sp
    n = len(me.vertices)
    A = sp.coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), (n, n)).tocsr()
    W = sp.diags(1 / np.asarray(A.sum(1)).ravel()) @ A
    V = bl.verts(ob)
    for _ in range(iters):
        V = V + lam * (W @ V - V)
        V = V + mu * (W @ V - V)
    me.vertices.foreach_set('co', V.ravel()); me.update()


def deviation(a, b):
    """Distances from a's vertices to b's surface (metres)."""
    tb = BVHTree.FromPolygons([tuple(x) for x in bl.verts(b)], [tuple(p.vertices) for p in b.data.polygons])
    return np.array([(tb.find_nearest(tuple(p))[3]) for p in bl.verts(a)])


def export(src, rest, out):
    """emma_rest.blend (rest mesh + hidden source in 'reference'), .glb (standard glTF, Y-up on disk: Blender import gives
    canonical), _asset.glb (same mesh in the generator's asset frame, for tools that work there), .obj (Z-up canonical on
    disk, no axis change) + .mtl."""
    ref = bpy.data.collections.new('reference'); bpy.context.scene.collection.children.link(ref)
    bpy.context.scene.collection.objects.unlink(src); ref.objects.link(src)
    src.hide_render = True; src.hide_set(True)
    bpy.context.view_layer.layer_collection.children['reference'].exclude = True
    bl.activate(rest)
    bpy.ops.object.shade_smooth()
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'emma_rest.blend'))
    bl.activate(rest)
    bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rest.glb'), use_selection=True, export_format='GLB',
                              export_yup=True, export_apply=True, export_attributes=True)
    bpy.ops.wm.obj_export(filepath=str(out / 'emma_rest.obj'), export_selected_objects=True, forward_axis='Y',
                          up_axis='Z', export_materials=True, path_mode='RELATIVE', export_uv=True, export_normals=True)
    tmp = rest.copy(); tmp.data = rest.data.copy(); tmp.name = 'emma_rest_asset'
    bpy.context.scene.collection.objects.link(tmp)
    tmp.data.transform(bl.mat(frame.RAW_FROM_CANON))
    bl.activate(tmp)
    bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rest_asset.glb'), use_selection=True, export_format='GLB',
                              export_yup=True, export_apply=True, export_attributes=True)
    bpy.data.objects.remove(tmp)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--faces', type=int, default=24000)
    ap.add_argument('--smooth', type=int, default=8, help='Taubin iterations after the remesh')
    ap.add_argument('--relax', type=int, default=500, help='UV minimize-stretch iterations after the ABF unwrap')
    ap.add_argument('--device', default='CPU', help='bake device: CPU, CUDA or OPTIX (GPU: run under the gpu lock)')
    ap.add_argument('--out', default=str(frame.ASSET))
    ap.add_argument('--stage', default='all', choices=['remesh', 'all'])
    a = ap.parse_args(bl.args())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    bl.reset()
    src = import_source()
    rest = remesh(src, a.faces)
    taubin(rest, a.smooth)
    d1, d2 = deviation(rest, src), deviation(src, rest)
    mm = lambda d: dict(median=round(float(np.median(d) * 1e3), 3), p99=round(float(np.percentile(d, 99) * 1e3), 3), max=round(float(d.max() * 1e3), 3))
    rep = dict(source=bl.manifold_report(src), rest=bl.manifold_report(rest), rest_to_src_mm=mm(d1), src_to_rest_mm=mm(d2),
               bounds_m=[bl.verts(rest).min(0).round(5).tolist(), bl.verts(rest).max(0).round(5).tolist()],
               params=dict(quadriflow_target_faces=a.faces, taubin_iters=a.smooth, uv_relax=a.relax))
    print(json.dumps(rep))
    if a.stage == 'remesh':
        bpy.ops.wm.save_as_mainfile(filepath=str(out / 'work_remesh.blend'))
        return
    from emma3d.asset import bake, uv
    rep['uv'] = uv.unwrap(rest, relax=a.relax)
    rep['bake'] = bake.bake(src, rest, out, device=a.device)
    export(src, rest, out)
    (out / 'rest_mesh_report.json').write_text(json.dumps(rep, indent=1))
    print(json.dumps(rep['uv']), json.dumps(rep['bake']))


if __name__ == '__main__':
    main()
