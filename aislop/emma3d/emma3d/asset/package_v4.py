"""v4 packaging (Blender), beside the v3.2 files: data/out/asset_v4/final/.

  glb    emma_rigged_v4.glb: the v4.9 rig and fur envelope (emma_rest) from the v4.9d poses file (v4.9c poses, re-lofted tail tip), PAINT's final tiles
         (body / head / neck, UDIM-style along u, exported as one plain material per tile as for v3.2), the eyes with
         PAINT's iris textures where the rig placed them (EYE_RECESS 0), every pose as an action (v4.9c stand, alert,
         look_right, v4.9 sniff, plus RIG's named poses and walk clips other than its stand / alert). No strands.
  blend  emma_v4.blend: FUR's emma_fur_v49.blend as it is (objects, materials, Cycles settings untouched) plus the rig
         bound the way FUR's groom_pose binds it (armature Emma_skin with every pose action, Armature modifier on emma_rest) and a camera / light rig in a collection 'v4_rig' (cameras 'cam_side', 'cam_34', 'cam_front';
         area lights 'v4_key', 'v4_fill', 'v4_rim'), the 3/4 camera active.

  env/blender emma3d/asset/package_v4.py -- glb   [--poses F] [--textures DIR] [--out DIR]
  env/blender emma3d/asset/package_v4.py -- blend [--fur F] [--poses F] [--out DIR]
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

from emma3d.asset import albedo, bl, frame

ROOT = frame.ROOT
AV = ROOT / 'data/out/asset_v4'
RIG_CLIPS = [ROOT / 'data/out/rig/emma_rig_poses.glb', ROOT / 'data/out/rig/emma_rig_walk.glb']
OURS = ('stand', 'alert', 'look_right', 'sniff')


def rig_clips(arm):
    """RIG's named poses and walk clips (bone names match the v4 armature), minus the ones v4 re-authored."""
    got = []
    for p in RIG_CLIPS:
        before_o, before_a = set(bpy.data.objects), set(bpy.data.actions)
        bpy.ops.import_scene.gltf(filepath=str(p))
        for o in [o for o in bpy.data.objects if o not in before_o]:
            bpy.data.objects.remove(o)
        for a in [a for a in bpy.data.actions if a not in before_a]:
            base = a.name.split('.')[0]
            if base in OURS or base in got:
                bpy.data.actions.remove(a)
                continue
            a.name = base; a.use_fake_user = True; got.append(base)
    return got


def stash(arm, acts):
    """Every action as a muted NLA strip so the exporter (ACTIONS mode) and Blender keep them bound to this armature."""
    ad = arm.animation_data_create()
    for t in list(ad.nla_tracks):
        ad.nla_tracks.remove(t)
    for a in acts:
        a.use_fake_user = True
        t = ad.nla_tracks.new(); t.name = a.name; t.mute = True
        st = t.strips.new(a.name, int(a.frame_range[0]), a)
        if hasattr(st, 'action_slot') and a.slots:
            st.action_slot = a.slots[0]
    ad.action = None


def glb(a):
    bpy.ops.wm.open_mainfile(filepath=a.poses)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    tex = Path(a.textures); spec = json.loads((tex / 'textures.json').read_text())
    f = spec['files']
    pick = lambda key: next(tex / n for n, v in f.items() if v['tile'].startswith(key))
    paths = dict(body=pick('body'), head=pick('head'), neck=pick('neck'))
    albedo.group(paths['body'], paths['head'], paths['neck'])
    albedo.assign(body)
    eyes = [o for o in bpy.data.objects if o.name.startswith('eye_')]
    for o in eyes:
        s = o.name[-1]
        old = bpy.data.materials.get(f'emma_eye_{s}')
        if old is not None:
            old.name = f'emma_eye_{s}_rig'
        o.data.name = o.name
        m = bpy.data.materials.new(f'emma_eye_{s}')
        nt = m.node_tree; p = nt.nodes['Principled BSDF']
        uv = nt.nodes.new('ShaderNodeUVMap'); uv.uv_map = o.data.uv_layers[0].name
        t = nt.nodes.new('ShaderNodeTexImage'); t.image = albedo.image(tex / f'iris_{s}.png'); t.extension = 'EXTEND'
        nt.links.new(uv.outputs[0], t.inputs['Vector']); nt.links.new(t.outputs['Color'], p.inputs['Base Color'])
        p.inputs['Roughness'].default_value = 0.5
        p.inputs['Specular IOR Level'].default_value = 0.0
        p.inputs['Coat Weight'].default_value = 0.25
        p.inputs['Coat Roughness'].default_value = 0.03
        p.inputs['Coat IOR'].default_value = 1.4
        o.data.materials.clear(); o.data.materials.append(m)
    clips = rig_clips(arm)
    acts = [bpy.data.actions[n] for n in OURS] + [bpy.data.actions[n] for n in clips]
    stash(arm, acts)
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in [body, arm, *eyes]:
        o.select_set(True)
    bpy.context.view_layer.objects.active = arm
    with albedo.gltf_materials(body):
        bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rigged_v4.glb'), use_selection=True, export_format='GLB',
                                  export_yup=True, export_apply=False, export_skins=True, export_animations=True,
                                  export_animation_mode='ACTIONS')
    rep = dict(poses=a.poses, textures={k: str(v) for k, v in paths.items()} | {f'iris_{s}': str(tex / f'iris_{s}.png') for s in 'LR'},
               eye_recess_m=0.0, actions=[x.name for x in acts], rig_clips=clips, eyes=[o.name for o in eyes])
    (out / 'emma_rigged_v4.json').write_text(json.dumps(rep, indent=1))
    print('GLB', json.dumps(rep))


def aim(ob, target):
    ob.rotation_euler = (target - ob.location).to_track_quat('-Z', 'Y').to_euler()


def blend(a):
    bpy.ops.wm.open_mainfile(filepath=a.fur)
    assert not [o for o in bpy.data.objects if o.type == 'ARMATURE'], 'the fur file already has an armature'
    before = set(bpy.data.objects)
    # FUR's own binding (as its renders do): armature + actions from the poses file, weights onto emma_rest by nearest
    # vertex, Armature modifier first; eyes and corneas onto the head bone; emma_skin_sunk and the fur_* curves follow
    # emma_rest through their node trees
    from emma3d.fur.groom_pose import bind_rig
    arm = bind_rig(bpy.data.objects['emma_rest'], a.poses)
    new = {act.name: act for act in bpy.data.actions}
    stash(arm, list(new.values()))
    arm.animation_data.action = None          # opens in the rest pose, as FUR's file does; actions in muted NLA tracks
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0)
    # camera / light rig, in its own collection (FUR's objects and settings untouched)
    sc = bpy.context.scene
    c = bpy.data.collections.get('v4_rig') or bpy.data.collections.new('v4_rig')
    if c.name not in sc.collection.children:
        sc.collection.children.link(c)
    tgt = Vector((0.0, 0.0, 0.17))
    cams = {}
    for name, az, el, dist, lens in (('cam_side', -90, 5, 1.6, 85), ('cam_34', -35, 20, 1.5, 85), ('cam_front', 0, 8, 1.4, 85)):
        cam = bpy.data.objects.get(name) or bpy.data.objects.new(name, bpy.data.cameras.new(name))
        if cam.name not in c.objects:
            c.objects.link(cam)
        r, e = math.radians(az), math.radians(el)
        cam.location = tgt + Vector((dist * math.sin(r) * math.cos(e), -dist * math.cos(r) * math.cos(e), dist * math.sin(e)))
        aim(cam, tgt); cam.data.lens = lens; cam.data.clip_start = 0.01
        cams[name] = cam
    for name, loc, energy, size in (('v4_key', (-0.9, -0.9, 1.1), 60, 0.8), ('v4_fill', (1.0, -0.6, 0.5), 18, 1.2),
                                    ('v4_rim', (0.0, 1.1, 0.8), 35, 0.6)):
        L = bpy.data.objects.get(name) or bpy.data.objects.new(name, bpy.data.lights.new(name, 'AREA'))
        L.data.energy, L.data.size = energy, size
        L.location = loc; aim(L, tgt)
        if L.name not in c.objects:
            c.objects.link(L)
    sc.camera = cams['cam_34']
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'emma_v4.blend'), relative_remap=True)
    rep = dict(fur=a.fur, poses=a.poses, armature=arm.name, actions=sorted(new), added=sorted(o.name for o in bpy.data.objects if o not in before),
               objects=sorted(o.name for o in bpy.data.objects), engine=sc.render.engine, camera=sc.camera.name)
    (out / 'emma_v4.json').write_text(json.dumps(rep, indent=1))
    print('BLEND', json.dumps(rep))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('step', choices=['glb', 'blend'])
    ap.add_argument('--poses', default=str(AV / 'emma_rig_poses_v49d.blend'))
    ap.add_argument('--textures', default=str(ROOT / 'data/out/paint/head2/final49'))
    ap.add_argument('--fur', default=str(ROOT / 'data/out/fur/groom2/emma_fur_v49.blend'))
    ap.add_argument('--out', default=str(AV / 'final'))
    a = ap.parse_args(bl.args())
    (glb if a.step == 'glb' else blend)(a)


if __name__ == '__main__':
    main()
