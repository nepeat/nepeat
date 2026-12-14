"""Final assembly (Blender): rest mesh + FUR's groom + RIG's armature, weights and actions + PAINT's texture -> emma.blend,
emma_rigged.glb, and the review renders. Re-runnable: it always picks up the current files under data/out.

  emma3d/asset/assemble.sh                      # build + GPU renders (under the lock) + videos, one command
  env/blender emma3d/asset/assemble.py -- build  [--fur F] [--rig F] [--poses F] [--walk F] [--albedo PNG] [--out DIR]
  env/blender emma3d/asset/assemble.py -- render [--out DIR] [--device OPTIX|CUDA|CPU] [--spp N] [--res PX] [--only a,b]
Inputs (canonical frame, see data/out/asset/asset_frame.json):
  fur     data/out/fur/groom/emma_fur.blend: emma_rest (with fur_shrink, rest-position attribute, UVMap) + hair curves fur_*
          (falls back to data/out/asset/emma_rest.blend without fur)
  rig     data/out/rig/emma_rig_canonical.glb: armature Emma_skin + weights on the rest mesh (any vertex order: copied by
          nearest vertex, checked ~0 mm)
  poses   data/out/rig/emma_rig_poses.blend, walk data/out/rig/emma_rig_walk.blend: their actions (slot OBEmma_skin)
  albedo  data/out/paint/albedo_4k.png (replaces every image named albedo* in the body and strand materials)
render: turntable (8 stills, 20 deg elevation) + 48 frames for the video, every named pose from two sides, the walk
snippet frames, a head close-up -> OUT/renders/.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.kdtree import KDTree

from emma3d.asset import bl, frame

ROOT = frame.ROOT
OUT = frame.ASSET
ARM = 'Emma_skin'          # = the action slots' target name (OBEmma_skin), so RIG's actions bind without remapping


def coll(name, parent=None):
    c = bpy.data.collections.get(name) or bpy.data.collections.new(name)
    p = parent or bpy.context.scene.collection
    if c.name not in p.children:
        p.children.link(c)
    return c


def move(ob, c):
    for u in list(ob.users_collection):
        u.objects.unlink(ob)
    c.objects.link(ob)


def load_body(fur):
    """emma_rest + fur_* from the groom file (else the bare rest mesh)."""
    src = fur if fur and Path(fur).exists() else str(OUT / 'emma_rest.blend')
    with bpy.data.libraries.load(src, link=False) as (s, d):
        d.objects = [n for n in s.objects if n == 'emma_rest' or n.startswith('fur_')]
    body = next(o for o in d.objects if o.name == 'emma_rest')
    furs = [o for o in d.objects if o.type == 'CURVES']
    with bpy.data.libraries.load(str(OUT / 'emma_rest.blend'), link=False) as (s, d3):
        d3.meshes = ['emma_rest']
    import numpy as np
    same = len(d3.meshes[0].vertices) == len(body.data.vertices)
    if same:
        a_ = np.empty(len(body.data.vertices) * 3); body.data.vertices.foreach_get('co', a_)
        b_ = np.empty(len(body.data.vertices) * 3); d3.meshes[0].vertices.foreach_get('co', b_)
        same = np.abs(a_ - b_).max() < 1e-4
    if not same:                                                   # groom built on an older rest mesh: go bare
        print('assemble: the groom is on another rest mesh version; assembling WITHOUT fur')
        for o in [body] + furs:
            bpy.data.objects.remove(o)
        body = bpy.data.objects.new('emma_rest', d3.meshes[0]); furs = []
        src = str(OUT / 'emma_rest.blend') + ' (no fur: groom out of date)'
    else:
        bpy.data.meshes.remove(d3.meshes[0])
    move(body, coll('emma'))
    eyes(coll('emma'))
    for o in furs:
        move(o, coll('fur'))
        o.data.surface = body
    return body, furs, src


EYE_RECESS = 0.0012   # m along the gaze: the ball's front sits ~0.6 mm proud instead of 1.8 mm (PAINT's texture moves with it)


def eyes(c):
    """One surface per eye: the eyeball sphere, PAINT's real-eye texture (albedo_eye_L/R.png on the ball's front UVs) as
    base colour, a smooth clear coat on the same surface for the highlight. No cornea shell, no transmission. Recessed
    along its own gaze only, so the painted iris stays centred in the lid opening."""
    with bpy.data.libraries.load(str(OUT / 'emma_rest.blend'), link=False) as (s, d2):
        d2.objects = [n for n in s.objects if n.startswith('eye_')]
    for o in d2.objects:
        c.objects.link(o)
        side = o.name[-1]
        fwd = o.matrix_world.to_3x3() @ Vector((0, -1, 0)); fwd.normalize()
        o.location = o.location - fwd * EYE_RECESS
        tex = OUT / f'albedo_eye_{side}.png'
        if tex.exists():
            m = bpy.data.materials.new(f'emma_eye_{side}')
            nt = m.node_tree; p = nt.nodes['Principled BSDF']
            uv = nt.nodes.new('ShaderNodeUVMap'); uv.uv_map = 'UVMap'
            t = nt.nodes.new('ShaderNodeTexImage'); t.image = bpy.data.images.load(str(tex), check_existing=True)
            t.image.colorspace_settings.name = 'sRGB'; t.extension = 'EXTEND'
            nt.links.new(uv.outputs[0], t.inputs['Vector']); nt.links.new(t.outputs['Color'], p.inputs['Base Color'])
            o.data.materials.clear(); o.data.materials.append(m)
        else:                                  # fallback: the procedural iris material from the rest mesh
            m = o.data.materials[0]
            p = m.node_tree.nodes['Principled BSDF']
        p.inputs['Roughness'].default_value = 0.5
        p.inputs['Specular IOR Level'].default_value = 0.0    # no hazy base sheen: the clear coat alone gives the highlight
        p.inputs['Transmission Weight'].default_value = 0.0
        p.inputs['Coat Weight'].default_value = 0.25           # full coat mirrors the bright studio over the iris
        p.inputs['Coat Roughness'].default_value = 0.03
        p.inputs['Coat IOR'].default_value = 1.4
    return [o.name for o in d2.objects]


def bind_rig(body, path):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=str(path))
    new = [o for o in bpy.data.objects if o not in before]
    arm = next(o for o in new if o.type == 'ARMATURE')
    rigmesh = max((o for o in new if o.type == 'MESH' and o.vertex_groups), key=lambda o: len(o.data.vertices))
    bpy.context.view_layer.update()
    kd = KDTree(len(rigmesh.data.vertices))
    for v in rigmesh.data.vertices:
        kd.insert(rigmesh.matrix_world @ v.co, v.index)
    kd.balance()
    for g in rigmesh.vertex_groups:     # keep FUR's groups (fur_shrink drives the skin shrink, fur_* the groom regions)
        if g.name in body.vertex_groups:
            body.vertex_groups.remove(body.vertex_groups[g.name])
        body.vertex_groups.new(name=g.name)
    worst = 0.0
    for v in body.data.vertices:
        _, j, d = kd.find(body.matrix_world @ v.co)
        worst = max(worst, d)
        for ge in rigmesh.data.vertices[j].groups:
            body.vertex_groups[rigmesh.vertex_groups[ge.group].name].add([v.index], ge.weight, 'REPLACE')
    assert worst < 1e-3, f'rig mesh is not the rest mesh (worst vertex {worst * 1e3:.2f} mm)'
    for m in [m for m in body.modifiers if m.type == 'ARMATURE']:
        body.modifiers.remove(m)
    m = body.modifiers.new('armature', 'ARMATURE'); m.object = arm
    body.modifiers.move(len(body.modifiers) - 1, 0)        # before fur_shrink (FUR's requirement)
    for o in new:
        if o is not arm:
            bpy.data.objects.remove(o)
    arm.name = arm.data.name = ARM
    move(arm, coll('emma'))
    mw = body.matrix_world.copy(); body.parent = arm; body.matrix_world = mw
    for o in [o for o in bpy.data.objects if o.name.startswith('eye_')]:   # eyes: rigid on the head bone
        mw = o.matrix_world.copy()
        o.parent = arm; o.parent_type = 'BONE'; o.parent_bone = 'head'
        o.matrix_world = mw
    return arm, dict(rig=str(path), bones=len(arm.data.bones), vertex_match_max_mm=worst * 1e3)


def load_actions(arm, paths):
    acts = []
    for p in paths:
        if not (p and Path(p).exists()):
            continue
        if str(p).endswith('.glb'):           # RIG's display poses: import, keep the actions, drop the objects
            before_o, before_a = set(bpy.data.objects), set(bpy.data.actions)
            bpy.ops.import_scene.gltf(filepath=str(p))
            for o in [o for o in bpy.data.objects if o not in before_o]:
                bpy.data.objects.remove(o)
            acts += [a for a in bpy.data.actions if a not in before_a]
            continue
        with bpy.data.libraries.load(str(p), link=False) as (s, d):
            d.actions = [n for n in s.actions if n not in bpy.data.actions]
        acts += [a for a in d.actions if a is not None]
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
    return {a.name: [float(x) for x in a.frame_range] for a in acts}


def set_albedo(path):
    """Body albedo into EmmaAlbedo (rest mesh v3+), else into every image named albedo* (older files)."""
    from emma3d.asset import albedo
    if albedo.NAME in bpy.data.node_groups:
        albedo.set_images(path, albedo.HEAD, albedo.NECK)
        return dict(albedo=str(path), head=str(albedo.HEAD), neck=str(albedo.NECK), via=albedo.NAME)
    img = bpy.data.images.load(str(path), check_existing=True)
    n = 0
    for m in bpy.data.materials:
        for nd in (m.node_tree.nodes if m.node_tree else []):
            if nd.type == 'TEX_IMAGE' and nd.image and nd.image.name.lower().startswith('albedo'):
                nd.image = img; n += 1
    return dict(albedo=str(path), nodes=n)


def studio():
    sc = bpy.context.scene
    c = coll('studio')
    w = bpy.data.worlds.get('studio') or bpy.data.worlds.new('studio'); sc.world = w
    w.node_tree.nodes['Background'].inputs['Color'].default_value = (0.62, 0.64, 0.68, 1)
    w.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.35
    for name, loc, energy, size in (('key', (0.9, -0.9, 1.0), 60, 0.8), ('fill', (-1.0, -0.5, 0.5), 18, 1.2),
                                    ('rim', (0.0, 1.1, 0.8), 35, 0.6)):
        L = bpy.data.objects.get(name) or bpy.data.objects.new(name, bpy.data.lights.new(name, 'AREA'))
        L.data.energy, L.data.size = energy, size
        L.location = loc
        L.rotation_euler = (Vector((0, 0, 0.12)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        if L.name not in c.objects:
            c.objects.link(L)
    if 'floor' not in bpy.data.objects:
        me = bpy.data.meshes.new('floor')
        me.from_pydata([(-30, -30, 0), (30, -30, 0), (30, 30, 0), (-30, 30, 0)], [], [(0, 1, 2, 3)])
        fl = bpy.data.objects.new('floor', me); c.objects.link(fl)
        fm = bpy.data.materials.new('floor'); fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.5, 0.5, 0.52, 1)
        fm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = 0.9
        me.materials.append(fm)
    cam = bpy.data.objects.get('cam') or bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    if cam.name not in c.objects:
        c.objects.link(cam)
    sc.camera = cam
    cam.data.lens = 70
    orbit(cam, Vector((0.012, -0.004, 0.13)), 1.15, 45, 20)
    sc.render.fps = 24
    # FUR builder's measurement against p24 (face L*/chroma): Standard, no look, -1.2 EV (AgX at 0 blew the creams out)
    sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'; sc.view_settings.exposure = -1.2
    return cam


def orbit(cam, target, dist, az, el):
    """az 0 = in front of her (she faces -Y), 90 = her left side (+X)."""
    a, e = math.radians(az), math.radians(el)
    cam.location = target + Vector((dist * math.sin(a) * math.cos(e), -dist * math.cos(a) * math.cos(e), dist * math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat('-Z', 'Y').to_euler()


def build(a):
    bl.reset()
    rep = {}
    body, furs, rep['body_from'] = load_body(a.fur)
    rep['fur'] = {o.name: len(o.data.curves) for o in furs}
    arm = None
    if Path(a.rig).exists():
        arm, rep['rig'] = bind_rig(body, a.rig)
        rep['actions'] = load_actions(arm, [a.poses, a.walk])
        arm['walk_snippet'] = next((n for n in rep['actions'] if n.startswith('walk_ec54')), '')
    rep['albedo'] = set_albedo(a.albedo) if Path(a.albedo).exists() else 'kept'
    body.add_rest_position_attribute = True
    studio()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'emma.blend'))
    bpy.ops.file.make_paths_relative()
    bpy.ops.wm.save_mainfile()
    if arm is not None:   # viewers: skinned mesh + texture + every action, no strands
        lc = bpy.context.view_layer.layer_collection.children.get('fur')
        if lc:
            lc.exclude = True    # else the exporter re-evaluates 350k strands on every sampled frame
        bpy.ops.object.select_all(action='DESELECT')
        body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
        from contextlib import nullcontext
        from emma3d.asset import albedo
        ctx = albedo.gltf_materials(body) if albedo.NAME in bpy.data.node_groups else nullcontext()
        with ctx:
            body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
            bpy.ops.export_scene.gltf(filepath=str(out / 'emma_rigged.glb'), use_selection=True, export_format='GLB',
                                      export_yup=True, export_apply=False, export_skins=True, export_animations=True,
                                      export_animation_mode='ACTIONS')
        if lc:
            lc.exclude = False
        bpy.ops.wm.save_mainfile()
    (out / 'assemble.json').write_text(json.dumps(rep, indent=1))
    print(json.dumps(rep, indent=1))


# ---------------------------------------------------------------------------------------------------------------- render

def posed_centre(body):
    """Centre of the posed skin; also puts the floor under her lowest point (RIG's poses do not keep paws at z = 0)."""
    dg = bpy.context.evaluated_depsgraph_get()
    ev = body.evaluated_get(dg)
    me = ev.to_mesh()
    P = np.array([(ev.matrix_world @ v.co)[:] for v in me.vertices])
    ev.to_mesh_clear()
    bpy.data.objects['floor'].location.z = float(P[:, 2].min())
    return Vector(((P.min(0) + P.max(0)) / 2).tolist()), float((P.max(0) - P.min(0)).max())


def shoot(path):
    bpy.context.scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)


def set_action(arm, act, f=None):
    ad = arm.animation_data
    ad.action = act
    if act is not None and hasattr(ad, 'action_slot') and act.slots:
        ad.action_slot = act.slots[0]
    sc = bpy.context.scene
    sc.frame_set(int(act.frame_range[0]) if (act is not None and f is None) else (f or 1))


def portrait_camera(cam, pid, scale=2):
    """The portrait's refined camera (cameras_refined.json, head raw frame) composed with the head graft transform
    (head_placement.json) -> a Blender camera in the canonical frame; returns the render size."""
    P = json.loads((OUT / 'head_placement.json').read_text())
    Mi = np.linalg.inv(np.array(P['matrix_canonical_from_head_raw']))
    c = json.loads((ROOT / 'data/out/paint/head/cameras_refined.json').read_text())['cameras'][pid]
    V = np.array(c['V']) @ Mi; K = np.array(c['K']); W, H = c['crop_wh']
    cam.data.sensor_fit = 'HORIZONTAL'; cam.data.sensor_width = 36; cam.data.lens = K[0, 0] / W * 36
    cam.data.shift_x = (W / 2 - K[0, 2]) / W; cam.data.shift_y = (K[1, 2] - H / 2) / W
    cam.matrix_world = Matrix(np.linalg.inv(V).tolist()) @ Matrix(np.diag([1, -1, -1, 1]).tolist())
    return W * scale, H * scale


def render(a):
    """Final review set: turntables (stand, alert: 8 stills + a smooth video each), every static named pose from two
    sides, head close-ups from the portraits' composed cameras (p24, p49), and a hero still (alert, 3/4 front, warm key)."""
    bpy.ops.wm.open_mainfile(filepath=str(Path(a.out) / 'emma.blend'))
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    if a.device == 'CPU':
        sc.cycles.device = 'CPU'
    else:
        bl.gpu(a.device)
    sc.cycles.use_denoising = True
    body, arm, cam = bpy.data.objects['emma_rest'], bpy.data.objects.get(ARM), bpy.data.objects['cam']
    rd = Path(a.out) / 'renders'; rd.mkdir(parents=True, exist_ok=True)
    only = set(a.only.split(',')) if a.only else {'turntable', 'video', 'poses', 'head', 'hero'}
    import time
    log, t0 = {}, time.time()
    def res(w, h=None):
        sc.render.resolution_x, sc.render.resolution_y = w, h or w
    def pose(name):
        if arm is not None:
            set_action(arm, bpy.data.actions.get(name) if name else None)
            if not name:                   # no action leaves the last pose on the bones: back to the rest pose
                for pb in arm.pose.bones:
                    pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0)
                    pb.rotation_euler = (0, 0, 0); pb.scale = (1, 1, 1)
                bpy.context.view_layer.update()
        return posed_centre(body)[0]
    for name in ('stand', 'alert'):
        if 'turntable' in only:
            pc = pose(name); res(a.res); sc.cycles.samples = a.spp
            for az in range(0, 360, 45):
                orbit(cam, pc, 1.15, az, 20); shoot(rd / f'turntable_{name}_az{az:03d}.png')
        if 'video' in only:
            pc = pose(name); res(a.res); sc.cycles.samples = a.video_spp
            for i in range(a.frames):
                orbit(cam, pc, 1.15, 360 * i / a.frames, 20); shoot(rd / f'turntable_{name}_frames' / f'f_{i:03d}.png')
        log[f'{name}_s'] = round(time.time() - t0, 1)
    if 'poses' in only and arm is not None:
        res(a.res); sc.cycles.samples = a.spp
        for act in sorted(bpy.data.actions, key=lambda x: x.name):
            if act.frame_range[1] - act.frame_range[0] > 1 or act.name in ('stand', 'alert'):
                continue      # animated clips are not poses; stand / alert have their turntables
            pc = pose(act.name)
            for az in (60, 240):
                orbit(cam, pc, 1.15, az, 20); shoot(rd / f'pose_{act.name}_az{az:03d}.png')
        log['poses_s'] = round(time.time() - t0, 1)
    if 'head' in only:
        pose(None)                                 # rest pose: the portraits' cameras are composed with the rest head
        sc.cycles.samples = max(a.spp, 96)
        lens = cam.data.lens
        for pid in ('p24', 'p49'):
            w, h = portrait_camera(cam, pid); res(w, h); shoot(rd / f'head_{pid}_camera.png')
        cam.data.shift_x = cam.data.shift_y = 0; cam.data.lens = lens
        log['head_s'] = round(time.time() - t0, 1)
    if 'hero' in only:
        pc = pose('alert')
        key = bpy.data.objects['key']; fill = bpy.data.objects['fill']
        key.data.color = (1.0, 0.78, 0.55); key.data.energy *= 1.4
        fill.data.color = (0.75, 0.82, 1.0); fill.data.energy *= 0.6
        bpy.context.view_layer.update()
        eyes = [o.matrix_world.translation for o in bpy.data.objects if o.name.startswith('eye_')]
        tgt = pc + 0.35 * ((sum(eyes, Vector()) / len(eyes)) - pc) if eyes else pc
        res(1600, 1200); sc.cycles.samples = a.hero_spp; cam.data.lens = 70
        orbit(cam, tgt, 1.2, 325, 12); shoot(rd / 'hero_alert.png')
        log['hero_s'] = round(time.time() - t0, 1)
    (rd / 'render_log.json').write_text(json.dumps(dict(log, spp=a.spp, video_spp=a.video_spp, frames=a.frames,
                                                         res=a.res, device=a.device), indent=1))
    print(json.dumps(log))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('step', choices=['build', 'render'])
    ap.add_argument('--fur', default=str(ROOT / 'data/out/fur/groom/emma_fur.blend'))
    ap.add_argument('--rig', default=str(ROOT / 'data/out/rig/emma_rig_canonical.glb'))
    ap.add_argument('--poses', default=str(ROOT / 'data/out/rig/emma_rig_poses.glb'))
    ap.add_argument('--walk', default=str(ROOT / 'data/out/rig/emma_rig_walk.glb'))
    ap.add_argument('--albedo', default=str(OUT / 'albedo_paint_4k.png'))
    ap.add_argument('--out', default=str(OUT))
    ap.add_argument('--device', default='OPTIX')
    ap.add_argument('--spp', type=int, default=64)
    ap.add_argument('--res', type=int, default=1024)
    ap.add_argument('--only', default=None)
    ap.add_argument('--frames', type=int, default=72)
    ap.add_argument('--video-spp', type=int, default=24)
    ap.add_argument('--hero-spp', type=int, default=256)
    a = ap.parse_args(bl.args())
    build(a) if a.step == 'build' else render(a)


if __name__ == '__main__':
    main()
