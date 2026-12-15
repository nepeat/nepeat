"""Blender: the v4.5 rig's skin and eyeballs, at rest and in a named pose, to an npz for emma3d.paint.mv_neck.

  env/blender emma3d/paint/neck_export.py -- RIG_BLEND POSE OUT_NPZ

Per object: rest and posed world-frame vertices (metres, z up, nose -y), triangles, per-corner UVs (UVMap) and the
images of the skin's EmmaAlbedo tiles / the eyes' textures.
"""
import sys

import bpy
import numpy as np

blend, pose, out = sys.argv[sys.argv.index('--') + 1:][:3]
bpy.ops.wm.open_mainfile(filepath=blend)
arm = bpy.data.objects['Emma_skin']
D = {}


def grab(name, key):
    ob = bpy.data.objects[name]
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg); me = ev.to_mesh()
    me.calc_loop_triangles()
    M = np.array(ob.matrix_world)
    V = np.array([v.co for v in me.vertices], np.float64) @ M[:3, :3].T + M[:3, 3]
    D[f'{key}_V_{state}'] = V.astype(np.float32)
    if state == 'rest':
        tri = np.array([t.vertices[:] for t in me.loop_triangles], np.int32)
        lt = np.array([t.loops[:] for t in me.loop_triangles], np.int32)
        uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers['UVMap'].data.foreach_get('uv', uv)
        D[f'{key}_F'] = tri; D[f'{key}_UV'] = uv.reshape(-1, 2)[lt]          # (T, 3, 2)
    ev.to_mesh_clear()


for state in ('rest', 'pose'):
    if arm.animation_data is None:
        arm.animation_data_create()
    arm.animation_data.action = None if state == 'rest' else bpy.data.actions[pose]
    if state == 'rest':
        for pb in arm.pose.bones:
            pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0); pb.rotation_euler = (0, 0, 0); pb.scale = (1, 1, 1)
    bpy.context.scene.frame_set(0); bpy.context.view_layer.update()
    for name, key in (('emma_rest', 'skin'), ('eye_L', 'eyeL'), ('eye_R', 'eyeR')):
        grab(name, key)
    D[f'head_M_{state}'] = np.array(arm.matrix_world @ arm.pose.bones['head'].matrix, np.float32)
imgs = {}
for ng in bpy.data.node_groups:
    for n in ng.nodes:
        if n.type == 'TEX_IMAGE' and n.image:
            imgs[n.name] = bpy.path.abspath(n.image.filepath)
for m in bpy.data.materials:
    if m.use_nodes:
        for n in m.node_tree.nodes:
            if n.type == 'TEX_IMAGE' and n.image:
                imgs[m.name] = bpy.path.abspath(n.image.filepath)
D['images'] = np.array([f'{k}={v}' for k, v in imgs.items()])
np.savez(out, **D)
print('exported', {k: v.shape for k, v in D.items()})
