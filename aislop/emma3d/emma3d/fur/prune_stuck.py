"""Delete strands that do not follow the pose: curves whose surface attachment fails (Deform Curves on Surface leaves
them at their rest place, floating beside a turned head). Each display pose is evaluated; a strand whose root stays put
(< 2 mm) while the nearest skin vertex moves > 20 mm is removed from its curves object; the file is then saved clean.

  env/blender emma3d/fur/prune_stuck.py -- --blend FUR.blend --rig POSES.blend [--actions stand,look_right,alert,sniff] [--out OUT.blend]
"""
import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from emma3d.fur import groom_pose as gp      # noqa: E402
from emma3d.fur import groom_render as gr    # noqa: E402


def roots(names):
    dg = bpy.context.evaluated_depsgraph_get(); out = {}
    for n in names:
        cv = bpy.data.objects[n].evaluated_get(dg).data
        P = np.empty(len(cv.points) * 3, np.float32); cv.points.foreach_get('position', P)
        st = np.array([c.first_point_index for c in cv.curves])
        out[n] = P.reshape(-1, 3)[st]
    return out


def main():
    from scipy.spatial import cKDTree
    a = gr.args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    body = bpy.data.objects['emma_rest']
    names = [o.name for o in bpy.data.objects if o.type == 'CURVES']
    arm = gp.bind_rig(body, a['rig'])
    sc = bpy.context.scene
    arm.data.pose_position = 'REST'; bpy.context.view_layer.update()
    r0 = roots(names)
    V0 = np.array([v.co for v in body.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices])
    kd = cKDTree(V0)
    near = {n: kd.query(r0[n])[1] for n in names}
    bad = {n: np.zeros(len(r0[n]), bool) for n in names}
    for act_name in a.get('actions', 'stand,look_right,alert,sniff').split(','):
        act = bpy.data.actions.get(act_name)
        if act is None:
            continue
        arm.animation_data_create(); arm.animation_data.action = act
        if hasattr(arm.animation_data, 'action_slot') and act.slots:
            arm.animation_data.action_slot = act.slots[0]
        arm.data.pose_position = 'POSE'; sc.frame_set(int(act.frame_range[0])); bpy.context.view_layer.update()
        r1 = roots(names)
        V1 = np.array([v.co for v in body.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.vertices])
        for n in names:
            sm = np.linalg.norm(V1[near[n]] - V0[near[n]], axis=1); st = np.linalg.norm(r1[n] - r0[n], axis=1)
            bad[n] |= (sm > 0.02) & (st < 0.002)
    print('stuck strands', {n: int(b.sum()) for n, b in bad.items()})
    bpy.ops.wm.open_mainfile(filepath=a['blend'])      # clean file (no rig binding)
    for n, b in bad.items():
        if b.any():
            bpy.data.objects[n].data.remove_curves(indices=np.nonzero(b)[0].tolist())
    bpy.ops.wm.save_as_mainfile(filepath=a.get('out', a['blend']))
    print('saved', a.get('out', a['blend']))


if __name__ == '__main__':
    main()
