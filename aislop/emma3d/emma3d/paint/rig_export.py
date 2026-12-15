"""Export the rig for posing outside Blender: rest skin (armature space), loop triangles, per-corner UVs, normalised
deform weights, bone rest matrices and hierarchy, the eye meshes (parented to the head bone), and each action's pose
(matrix_basis per bone) so the numpy / torch skinning in emma3d.paint.rig_lbs can be checked against Blender's own.

  env/blender emma3d/paint/rig_export.py -- RIG_OR_POSES_BLEND OUT_NPZ
"""
import sys

import bpy
import numpy as np

argv = sys.argv[sys.argv.index('--') + 1:]
bpy.ops.wm.open_mainfile(filepath=argv[0])
arm = [o for o in bpy.data.objects if o.type == 'ARMATURE'][0]
skin = bpy.data.objects['emma_rest']
bones = list(arm.data.bones)
names = [b.name for b in bones]
out = {}
out['bone_names'] = np.array(names)
out['bone_parent'] = np.array([names.index(b.parent.name) if b.parent else -1 for b in bones])
out['bone_rest'] = np.array([np.array(b.matrix_local) for b in bones])
out['arm_world'] = np.array(arm.matrix_world)
# rest skin: armature in rest position, evaluated mesh (modifiers before the armature are none)
arm.data.pose_position = 'REST'
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()


def mesh_arrays(obj, key):
    ev = obj.evaluated_get(dg); me = ev.to_mesh()
    me.calc_loop_triangles()
    M = np.array(obj.matrix_world)
    V = np.array([M[:3, :3] @ np.array(v.co) + M[:3, 3] for v in me.vertices], np.float64)
    F = np.array([t.vertices[:] for t in me.loop_triangles], np.int32)
    uvl = me.uv_layers.active.data
    UV = np.array([[uvl[l].uv[:] for l in t.loops] for t in me.loop_triangles], np.float32)
    out[key + '_V'] = V; out[key + '_F'] = F; out[key + '_UV'] = UV
    ev.to_mesh_clear()


mesh_arrays(skin, 'skin')
for e in ('eye_L', 'eye_R'):
    mesh_arrays(bpy.data.objects[e], e)
# weights from the base mesh
me = skin.data
gi = {g.index: g.name for g in skin.vertex_groups}
W = np.zeros((len(me.vertices), len(names)), np.float32)
for v in me.vertices:
    for g in v.groups:
        n = gi.get(g.group)
        if n in names and arm.data.bones[n].use_deform:
            W[v.index, names.index(n)] = g.weight
s = W.sum(1, keepdims=True); W = np.where(s > 0, W / np.maximum(s, 1e-12), 0)
print('unweighted vertices', int((s[:, 0] == 0).sum()))
out['skin_W'] = W
arm.data.pose_position = 'POSE'
acts = []
for act in bpy.data.actions:
    arm.animation_data_create(); arm.animation_data.action = act
    bpy.context.scene.frame_set(int(act.frame_range[0])); bpy.context.view_layer.update()
    out['pose_' + act.name] = np.array([np.array(arm.pose.bones[n].matrix_basis) for n in names])
    dg2 = bpy.context.evaluated_depsgraph_get(); ev = skin.evaluated_get(dg2); m2 = ev.to_mesh()
    M = np.array(skin.matrix_world)
    out['posedV_' + act.name] = np.array([M[:3, :3] @ np.array(v.co) + M[:3, 3] for v in m2.vertices], np.float64)
    ev.to_mesh_clear(); acts.append(act.name)
out['actions'] = np.array(acts)
np.savez_compressed(argv[1], **out)
print('wrote', argv[1], 'bones', len(names), 'actions', acts)
