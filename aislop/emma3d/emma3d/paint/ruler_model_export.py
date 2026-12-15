"""Blender: the v4.4 rig's bare envelope in a named pose, evaluated, to an npz for emma3d.paint.body_ruler.

  env/blender emma3d/paint/ruler_model_export.py -- POSES_BLEND POSE OUT_NPZ

Writes world-frame vertices (metres, z up, nose -y), faces, each vertex's dominant bone, the eyeball centres, and the
pose's bone heads / tails.
"""
import sys

import bpy
import numpy as np

blend, pose, out = sys.argv[sys.argv.index('--') + 1:][:3]
NOSE_ID = 19293                                                         # landmark_ids_v4['nose_tip'] in emma_rig_poses_v44.json
bpy.ops.wm.open_mainfile(filepath=blend)
arm = bpy.data.objects['Emma_skin']
if arm.animation_data is None:
    arm.animation_data_create()
arm.animation_data.action = bpy.data.actions[pose]
bpy.context.scene.frame_set(0)
dg = bpy.context.evaluated_depsgraph_get()
ob = bpy.data.objects['emma_rest']
ev = ob.evaluated_get(dg)
me = ev.to_mesh()
M = np.array(ob.matrix_world)
V = np.array([M[:3, :3] @ np.array(v.co) + M[:3, 3] for v in me.vertices])
F = np.array([list(p.vertices) for p in me.polygons if len(p.vertices) == 3] or [[0, 0, 0]])
quads = [list(p.vertices) for p in me.polygons if len(p.vertices) == 4]
if quads:
    q = np.array(quads); F = np.concatenate([F, q[:, [0, 1, 2]], q[:, [0, 2, 3]]])
names = [g.name for g in ob.vertex_groups]
dom = np.full(len(ob.data.vertices), -1)
for v in ob.data.vertices:
    if v.groups:
        g = max(v.groups, key=lambda g: g.weight); dom[v.index] = g.group
eyes, ev_all, side = [], [], []
for i, n in enumerate(('eye_L', 'eye_R')):
    e = bpy.data.objects[n].evaluated_get(dg); m2 = e.to_mesh(); W = np.array(e.matrix_world)
    P = np.array([W[:3, :3] @ np.array(v.co) + W[:3, 3] for v in m2.vertices]); eyes.append(P.mean(0))
    ev_all.append(P); side += [i] * len(P)
bones = {b.name: (np.array(arm.matrix_world @ b.head), np.array(arm.matrix_world @ b.tail)) for b in arm.pose.bones}
np.savez(out, V=V, F=F, dom=dom, groups=np.array(names), eyes=np.array(eyes), eye_verts=np.concatenate(ev_all),
         eye_side=np.array(side), nose_id=NOSE_ID,
         bone_names=np.array(list(bones)), bone_head=np.array([b[0] for b in bones.values()]),
         bone_tail=np.array([b[1] for b in bones.values()]))
print('exported', len(V), 'verts', len(F), 'faces', 'eyes', np.array(eyes).round(4).tolist())
