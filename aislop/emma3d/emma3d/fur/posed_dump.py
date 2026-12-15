"""Posed vertex positions of a groom's body for the matched (food-camera) sightings, and its per-vertex coat regions:
what build_measure needs to locate the parts in each image, for any rest mesh (v4.5: --posed / --regions).

  env/blender emma3d/fur/posed_dump.py -- --blend FUR.blend --rig RIG.glb --actions_from POSES.blend --cams cams.json
        --out posed.npz --regions_out regions.npz
"""
import sys
from pathlib import Path

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from emma3d.fur import groom_pose as gp      # noqa: E402
from emma3d.fur import groom_render as gr    # noqa: E402
import json                                  # noqa: E402


def main():
    a = gr.args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    body = bpy.data.objects['emma_rest']
    arm = gp.bind_rig(body, a['rig'])
    gp.load_actions(arm, a['actions_from'])
    for o in bpy.data.objects:
        if o.type == 'CURVES':
            o.hide_viewport = True
    me = body.data
    rest = np.array([body.matrix_world @ v.co for v in me.vertices])
    out = {'rest': rest}
    sc = bpy.context.scene
    for c in json.loads(Path(a['cams']).read_text()):
        act = bpy.data.actions[c['id']]
        arm.animation_data_create(); arm.animation_data.action = act
        if hasattr(arm.animation_data, 'action_slot') and act.slots:
            arm.animation_data.action_slot = act.slots[0]
        sc.frame_set(int(act.frame_range[0]))
        dg = bpy.context.evaluated_depsgraph_get()
        ev = body.evaluated_get(dg)
        out[c['id']] = np.array([ev.matrix_world @ v.co for v in ev.data.vertices])
        print('posed', c['id'])
    np.savez(a['out'], **out)
    names = [g.name[4:] for g in body.vertex_groups if g.name.startswith('fur_') and g.name != 'fur_shrink']
    vreg = np.full(len(me.vertices), -1, np.int32)
    gi = {body.vertex_groups[f'fur_{n}'].index: k for k, n in enumerate(names)}
    for v in me.vertices:
        for g in v.groups:
            if g.group in gi and g.weight > 0.5:
                vreg[v.index] = gi[g.group]
    np.savez(a['regions_out'], vreg=vreg, names=np.array(names))
    print('regions', {n: int((vreg == k).sum()) for k, n in enumerate(names)}, 'unassigned', int((vreg < 0).sum()))


main()
