"""Import emma_rig.glb in Blender and check that Blender's skinning reproduces ours.

  env/blender emma3d/rig/blender_check.py -- [--glb data/out/rig/emma_rig.glb] [--npz data/out/rig/emma_rig.npz]
Poses every bone to a test pose (head turn + tail raise + leg swing) by armature-space matrices derived from our own
skinning transforms, evaluates the deformed mesh, and compares it with emma3d.rig LBS. Prints max / mean error.
"""
import argparse
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

ap = argparse.ArgumentParser()
root = Path(__file__).resolve().parents[2]
ap.add_argument('--glb', default=str(root / 'data/out/rig/emma_rig.glb'))
ap.add_argument('--npz', default=str(root / 'data/out/rig/emma_rig.npz'))
ap.add_argument('--save-blend', default=None)
a = ap.parse_args(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=a.glb)
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
mesh = next(o for o in bpy.data.objects if o.type == 'MESH' and len(o.vertex_groups))
print('blender', bpy.app.version_string, '| armature', arm.name, 'bones', len(arm.data.bones), '| mesh', mesh.name,
      'verts', len(mesh.data.vertices), 'vertex groups', len(mesh.vertex_groups))

z = np.load(a.npz)
names = [str(n) for n in z['names']]
missing = [n for n in names if n not in arm.data.bones]
print('missing bones', missing)

# our LBS for the test pose (numpy re-implementation, rig frame z-up == Blender world)
from scipy.spatial.transform import Rotation as Rot
parents, J, Rb, Mg, BW = [int(p) for p in z['parents']], z['J'], z['R_bind'], z['Mg'], z['bind_world']
d = np.zeros((len(names), 3))
for n, v in {'neck': [0, 0, 0.4], 'head': [0, 0, 0.4], 'tail_01': [0, 0.9, 0], 'shoulder.L': [0, -0.6, 0], 'hip.R': [0, -0.5, 0]}.items():
    d[names.index(n)] = v
R = Rb @ Rot.from_rotvec(d).as_matrix()
G = []
for j, p in enumerate(parents):
    T = np.eye(4); T[:3, :3] = R[j]; T[:3, 3] = J[j] - (J[p] if p >= 0 else 0)
    G.append(T if p < 0 else G[p] @ T)
A = np.stack([Mg @ g @ np.linalg.inv(b) for g, b in zip(G, BW)])  # skinning transforms, rig frame
W = z['weights']
v0 = z['verts']
top = np.argsort(-W, 1)[:, :4]
w4 = np.take_along_axis(W, top, 1); w4 /= w4.sum(1, keepdims=True)
T = np.einsum('vk,vkab->vab', w4, A[top])
ours = np.einsum('vab,vb->va', T[:, :3, :3], v0) + T[:, :3, 3]

# Blender: posed bone matrix (armature space) = M_arm^-1 A_j M_arm @ rest matrix
Marm = np.array(arm.matrix_world)
for j, n in enumerate(names):
    pb = arm.pose.bones[n]
    rest = np.array(arm.data.bones[n].matrix_local)
    pb.matrix = Matrix((np.linalg.inv(Marm) @ A[j] @ Marm @ rest).tolist())
    bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()
me = mesh.evaluated_get(dg).to_mesh()
bl = np.array([mesh.matrix_world @ v.co for v in me.vertices])
rest_bl = np.array([mesh.matrix_world @ v.co for v in mesh.data.vertices])
print('rest positions: max |blender - ours| =', float(np.abs(rest_bl - v0).max()))
if len(bl) == len(ours):
    err = np.linalg.norm(bl - ours, axis=1)
    moved = np.linalg.norm(ours - v0, axis=1)
    print(f'posed: max err {err.max():.5f}  mean err {err.mean():.6f}  (max displacement {moved.max():.3f})')
else:
    print('vertex count differs (blender merged?)', len(bl), len(ours))
if a.save_blend:
    bpy.ops.wm.save_as_mainfile(filepath=a.save_blend)
