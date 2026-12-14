"""Pose test: bind the groomed mesh to the rig's armature and render a few rig poses (run inside Blender).

  env/blender emma3d/fur/groom_pose.py -- --blend data/out/fur/groom/emma_fur.blend
        --rig data/out/rig/emma_rig_poses.blend|emma_rig_canonical.glb --actions walking_left,standing_front-left,head_turn
        --out data/out/fur/groom/renders
bind_rig copies the armature (and its actions) from a rig .blend (objects Emma_skin / Emma_mesh) or imports a rig .glb,
transfers the skin weights from the rig's mesh to emma_rest by nearest vertex position (the rig mesh is the glTF import
of the same rest mesh, UV seams split), and puts the Armature modifier first on the mesh (before fur_shrink). The hair
has Deform Curves on Surface at the end of its node tree, so it follows. 'head_turn' is not an action: neck and head
lifted and turned by hand on top of the rest pose.
"""
from __future__ import annotations

import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Euler, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from emma3d.fur import groom_render as gr  # noqa: E402

HEAD_TURN = (('neck', (-0.35, 0.0, 0.30)), ('head', (-0.30, 0.0, 0.35)))


def bind_rig(body, rig):
    before = set(bpy.data.objects)
    if rig.endswith('.glb') or rig.endswith('.gltf'):
        bpy.ops.import_scene.gltf(filepath=rig)
        new = [o for o in bpy.data.objects if o not in before]
        arm = next(o for o in new if o.type == 'ARMATURE')
        rigmesh = max((o for o in new if o.type == 'MESH' and len(o.vertex_groups)), key=lambda o: len(o.data.vertices))
        extra = [o for o in new if o not in (arm, rigmesh)]
    else:
        with bpy.data.libraries.load(rig, link=False) as (src, dst):
            mesh_name = 'Emma_mesh' if 'Emma_mesh' in src.objects else 'emma_rest'   # rig files / the assembled emma.blend
            dst.objects = ['Emma_skin', mesh_name]
            dst.actions = list(src.actions)
        arm = bpy.data.objects['Emma_skin']
        rigmesh = next(o for o in dst.objects if o is not None and o.type == 'MESH')
        if arm.name not in bpy.context.scene.collection.objects:
            bpy.context.scene.collection.objects.link(arm)
        extra = []
    from mathutils.kdtree import KDTree
    kd = KDTree(len(rigmesh.data.vertices))
    for v in rigmesh.data.vertices:
        kd.insert(rigmesh.matrix_world @ v.co, v.index)
    kd.balance()
    for g in rigmesh.vertex_groups:
        if g.name not in body.vertex_groups:
            body.vertex_groups.new(name=g.name)
    worst = 0.0
    for v in body.data.vertices:
        co, j, d = kd.find(body.matrix_world @ v.co)
        worst = max(worst, d)
        for ge in rigmesh.data.vertices[j].groups:
            body.vertex_groups[rigmesh.vertex_groups[ge.group].name].add([v.index], ge.weight, 'REPLACE')
    print('rig mesh vertex match max mm', 1000 * worst)
    m = body.modifiers.new('armature', 'ARMATURE'); m.object = arm
    body.modifiers.move(len(body.modifiers) - 1, 0)
    for o in [rigmesh] + extra:
        if o.type != 'ARMATURE':
            bpy.data.objects.remove(o)
    return arm


def head_turn(arm):
    for name, rot in HEAD_TURN:
        if name in arm.pose.bones:
            b = arm.pose.bones[name]; b.rotation_mode = 'XYZ'; b.rotation_euler = Euler(rot)


def main():
    a = gr.args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    body = bpy.data.objects['emma_rest']
    arm = bind_rig(body, a['rig'])
    gr.gpu()
    sc = bpy.context.scene
    sc.cycles.samples = int(a.get('spp', 48))
    bb = np.array([body.matrix_world @ Vector(c) for c in body.bound_box])
    t = ((bb.min(0) + bb.max(0)) / 2).tolist(); size = float((bb.max(0) - bb.min(0)).max())
    gr.studio(t, size)
    cam = gr.camera()
    out = Path(a['out']); out.mkdir(parents=True, exist_ok=True)
    for act in a.get('actions', 'walking_left').split(','):
        arm.animation_data_create()
        if act == 'head_turn':
            arm.animation_data.action = None
            for b in arm.pose.bones:
                b.rotation_mode = 'XYZ'; b.rotation_euler = Euler((0, 0, 0)); b.rotation_quaternion = (1, 0, 0, 0)
            head_turn(arm); sc.frame_set(0)
        else:
            arm.animation_data.action = bpy.data.actions[act]
            f0, f1 = bpy.data.actions[act].frame_range
            sc.frame_set(int((f0 + f1) / 2))
        for az in (60, 300):
            gr.orbit(cam, t, size * 2.6, az, 20)
            gr.render(out / f'pose_{act}_az{az}.png', int(a.get('res', 640)))
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'pose_test.blend'))


if __name__ == '__main__':
    main()
