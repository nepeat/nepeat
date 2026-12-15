"""Pose test: bind the groomed mesh to the rig's armature and render a few rig poses (run inside Blender).

  env/blender emma3d/fur/groom_pose.py -- --blend data/out/fur/groom/emma_fur.blend
        --rig data/out/rig/emma_rig_poses.blend|emma_rig_canonical.glb --actions walking_left,standing_front-left,head_turn
        --out data/out/fur/groom/renders
  env/blender emma3d/fur/groom_pose.py -- --blend <fur.blend> --rig data/out/rig/emma_rig_poses_camera.blend --cams cams.json --out DIR
        (matched cameras: each sighting's camera-aligned action rendered from its calibrated food camera; cams.json from
        emma3d.fur.matched)
bind_rig copies the armature (and its actions) from a rig .blend (objects Emma_skin / Emma_mesh) or imports a rig .glb,
transfers the skin weights from the rig's mesh to emma_rest by nearest vertex position (the rig mesh is the glTF import
of the same rest mesh, UV seams split), and puts the Armature modifier first on the mesh (before fur_shrink). The hair
has Deform Curves on Surface at the end of its node tree, so it follows. 'head_turn' is not an action: neck and head
lifted and turned by hand on top of the rest pose.
"""
from __future__ import annotations

import json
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
    if 'head' in arm.data.bones:
        pp = arm.data.pose_position
        arm.data.pose_position = 'REST'; bpy.context.view_layer.update()
        for o in [o for o in bpy.data.objects if o.name.startswith(('eye_', 'cornea_'))]:   # eyes and corneas: rigid on the head bone
            mw = o.matrix_world.copy()
            o.parent = arm; o.parent_type = 'BONE'; o.parent_bone = 'head'
            o.matrix_world = mw
        arm.data.pose_position = pp; bpy.context.view_layer.update()
    return arm


def load_actions(arm, path):
    """Append the actions of another rig file (same bone names), e.g. the camera-aligned poses onto the asset's rig."""
    with bpy.data.libraries.load(path, link=False) as (src, dst):
        dst.actions = [n for n in src.actions if n not in bpy.data.actions]
    return [a.name for a in dst.actions if a is not None]


def head_turn(arm):
    for name, rot in HEAD_TURN:
        if name in arm.pose.bones:
            b = arm.pose.bones[name]; b.rotation_mode = 'XYZ'; b.rotation_euler = Euler(rot)


def matched(a, body, arm, cam, sc):
    """--cams: per entry {id = action name, camera_from_canon, K, W, H, canon_from_floor?} pose the rig to that sighting's
    camera-aligned action and render from its calibrated food camera (transparent film: composited later)."""
    sc.render.film_transparent = True
    out = Path(a['out'])
    for c in json.loads(Path(a['cams']).read_text()):
        if a.get('only') and c['id'] not in a['only'].split(','):
            continue
        arm.animation_data_create()
        if c.get('action', c['id']) is None:      # head views (head_cams): the rest pose the head cameras were carried into
            arm.animation_data.action = None
            for pb in arm.pose.bones:
                pb.location = (0, 0, 0); pb.rotation_mode = 'QUATERNION'; pb.rotation_quaternion = (1, 0, 0, 0); pb.scale = (1, 1, 1)
            sc.frame_set(0)
        else:
            act = bpy.data.actions[c.get('action', c['id'])]
            arm.animation_data.action = act
            if hasattr(arm.animation_data, 'action_slot') and act.slots:
                arm.animation_data.action_slot = act.slots[0]
            sc.frame_set(int(act.frame_range[0]))
        for o in [o for o in bpy.data.objects if o.type == 'LIGHT' or o.name == 'backdrop']:
            bpy.data.objects.remove(o)
        bb = np.array([body.matrix_world @ Vector(v) for v in body.bound_box])
        t = ((bb.min(0) + bb.max(0)) / 2).tolist(); size = float((bb.max(0) - bb.min(0)).max())
        gr.soft_indoor(t, size, float(a.get('light_strength', 1.0)), neutral=a.get('light', 'neutral') == 'neutral',
                       floor=c.get('canon_from_floor'))
        if a.get('ground') == 'catcher' and bpy.data.objects.get('backdrop') is not None:   # owner renders: soft shadow
            fl = bpy.data.objects['backdrop']; fl.visible_camera = True; fl.is_shadow_catcher = True    # composited on grey
        if 'exposure' in a:
            sc.view_settings.exposure = float(a['exposure'])
        M = np.asarray(c['camera_from_canon'], float)
        if c.get('follow_bone') and c['follow_bone'] in arm.pose.bones:
            # a camera fitted to the rest head carried with the head bone into the pose: the head keeps the framing
            # of the photo, the body falls where the pose puts it
            bpy.context.view_layer.update()
            pb = arm.pose.bones[c['follow_bone']]
            D = np.array(arm.matrix_world @ pb.matrix @ pb.bone.matrix_local.inverted() @ arm.matrix_world.inverted())
            M = M @ np.linalg.inv(D)
        gr.opencv_camera(cam, M.tolist(), c['K'], c['W'], c['H'])
        gr.render(out / f"{a.get('prefix', 'm')}_{c['id']}.png")


def gallery(a, body, arm, cam, sc):
    """Gallery-photo matches: views.json entries {name, action, az, el, lens, w, h}; the posed body's bounding box is the
    orbit target, the camera elevation/azimuth are the ones estimated for the photo; neutral soft light, transparent."""
    sc.render.film_transparent = True
    out = Path(a['out'])
    labels = 'labels' in a     # class-map pass instead of the beauty render (a separate run: label_pass rebuilds materials)
    if labels:
        sc.world = sc.world or bpy.data.worlds.new('w')
        gr.label_pass(str(gr.ROOT / a['labels']) if not a['labels'].startswith('/') else a['labels'])
    views = json.loads(Path(a['gallery']).read_text())
    if a.get('only'):
        views = [v for v in views if v['name'] in a['only'].split(',')]
    for v in views:
        arm.animation_data_create()
        act = bpy.data.actions[v['action']]
        arm.animation_data.action = act
        if hasattr(arm.animation_data, 'action_slot') and act.slots:
            arm.animation_data.action_slot = act.slots[0]
        sc.frame_set(int(act.frame_range[0]))
        if v.get('px_per_mm'):     # orthographic at a known scale: the rest box is a good enough aim (no depsgraph
            V = np.array([body.matrix_world @ Vector(c) for c in body.bound_box])    # evaluation: > 10 GB with the grooms)
        else:
            dg = bpy.context.evaluated_depsgraph_get()
            ev = body.evaluated_get(dg)
            V = np.array([ev.matrix_world @ p.co for p in ev.data.vertices])
        t = ((V.min(0) + V.max(0)) / 2).tolist(); size = float((V.max(0) - V.min(0)).max())
        if not labels:
            for o in [o for o in bpy.data.objects if o.type == 'LIGHT' or o.name == 'backdrop']:
                bpy.data.objects.remove(o)
            gr.soft_indoor(t, size, float(a.get('light_strength', 1.0)), neutral=True)
            if bpy.data.objects.get('backdrop') is not None:
                bpy.data.objects['backdrop'].visible_camera = False
            sc.view_settings.exposure = float(a.get('exposure', 0.0))
        gr.orbit(cam, t, size * float(v.get('dist', 2.4)), v['az'], v['el'], v.get('lens', 50))
        sc.render.resolution_x, sc.render.resolution_y = int(v.get('w', 1000)), int(v.get('h', 1000))
        if v.get('px_per_mm'):    # level side-on photo with a known scale (body ruler): orthographic at that scale
            cam.data.type = 'ORTHO'
            cam.data.ortho_scale = max(sc.render.resolution_x, sc.render.resolution_y) / float(v['px_per_mm']) / 1000.0
        else:
            cam.data.type = 'PERSP'
        gr.render(out / f"{'lab' if labels else a.get('prefix', 'g')}_{v['name']}.png")


def main():
    a = gr.args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    body = bpy.data.objects['emma_rest']
    arm = bind_rig(body, a['rig'])
    if 'actions_from' in a:   # weights from the rest-mesh rig (--rig emma_rig_canonical.glb), poses from another file
        load_actions(arm, a['actions_from'])
    gr.gpu()
    if 'tone' in a:
        gr.NEUTRAL_TONE.update(json.loads(a['tone']))
    sc = bpy.context.scene
    sc.cycles.samples = int(a.get('spp', 48))
    if 'denoise' in a:      # strands are a fraction of a pixel wide: the denoiser paints them into brush strokes; 0 = raw samples
        sc.cycles.use_denoising = a['denoise'] == '1'
    if 'filter' in a:
        sc.render.filter_size = float(a['filter'])
    print('render settings: denoising', sc.cycles.use_denoising, 'spp', sc.cycles.samples, 'filter', sc.render.filter_size, flush=True)
    for k in ('bounces',):
        if k in a:
            sc.cycles.max_bounces = int(a[k]); sc.cycles.transparent_max_bounces = 16
    if a.get('no-fur') == '1':
        for o in bpy.data.objects:
            if o.type == 'CURVES':
                o.hide_render = True
    if a.get('no-shrink') == '1':
        for m in body.modifiers:
            if m.name.startswith('fur_shrink'):
                m.show_render = False
        gr.bare_envelope(body) if hasattr(gr, 'bare_envelope') else None
    if 'albedo' in a:
        gr.set_body_albedo(str(gr.ROOT / a['albedo']) if not a['albedo'].startswith('/') else a['albedo'])
    for k in ('albedo_head', 'albedo_neck'):    # swap the head / neck tiles (EmmaAlbedo) without a rebuild
        if k in a and 'EmmaAlbedo' in bpy.data.node_groups:
            from emma3d.asset import albedo as alb
            alb.set_images(**{k.split('_')[1]: str(gr.ROOT / a[k]) if not a[k].startswith('/') else a[k]})
    bb = np.array([body.matrix_world @ Vector(c) for c in body.bound_box])
    t = ((bb.min(0) + bb.max(0)) / 2).tolist(); size = float((bb.max(0) - bb.min(0)).max())
    cam = gr.camera()
    out = Path(a['out']); out.mkdir(parents=True, exist_ok=True)
    for n in a.get('hide', '').split(',') if a.get('hide') else []:     # diagnostics: hide hair layers by name
        if bpy.data.objects.get(n) is not None:
            bpy.data.objects[n].hide_render = True
    if 'cams' in a:
        sc.render.use_persistent_data = True
        matched(a, body, arm, cam, sc)
        return
    if 'gallery' in a:
        gallery(a, body, arm, cam, sc)
        return
    gr.studio(t, size)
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
