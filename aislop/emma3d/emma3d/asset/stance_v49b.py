"""v4.9b standing stance (Blender), on top of the v4.9 display poses, mesh untouched: in IMG_3207 she stands with the
forefeet side by side under the shoulders, the hind feet under / a little behind the hip, the rump as high as the withers
and the tail carried out behind in a low S (root level with the back, mid-tail down near hock height, tip curling up).
v4.9's stand / alert / look_right had the hind paws ~40 mm ahead of the hip, the right forepaw mesh ~20 mm ahead of the
left (a stride), the rump sloping off and the tail hanging from low on the rump.

Per pose (head, neck and chest kept exactly as v4.9 solved them, spine_01's subtree restored after the pelvis moves):
  rump   the pelvis (and the tail root with it) turned rear-up about the hip-joint axis by --rump-deg; the hips are
         root bones and stay put (the hind legs are already near full reach, so the hips cannot rise)
  hind   2-link hip / knee IK, stifle forward, the hock bone --hock-deg off vertical, the paw head --hind-back-mm behind
         the hip joint, the paw laid flat
  fore   2-link shoulder / elbow IK, elbow back, re-aimed until each paw's mesh centre sits --fore-ahead-mm ahead of the
         shoulders and its lowest vertex on the floor (the two paw meshes differ, so the bones are not mirrored)
  tail   each tail bone turned to a world pitch (--tail-deg, below horizontal, root to tip), on the body midline

  env/blender emma3d/asset/stance_v49b.py -- --poses data/out/asset_v4/emma_rig_poses_v49.blend
      --out data/out/asset_v4/emma_rig_poses_v49b.glb
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

from emma3d.asset import bl
from emma3d.asset.poses_v4 import plant_paw, turn_to

POSES = ('stand', 'alert', 'look_right')


def set_action(arm, act):
    ad = arm.animation_data or arm.animation_data_create()
    ad.action = act
    if act is not None and hasattr(ad, 'action_slot') and act.slots:
        ad.action_slot = act.slots[0]
    bpy.context.scene.frame_set(0); bpy.context.view_layer.update()


def posed(body):
    dg = bpy.context.evaluated_depsgraph_get()
    ob = body.evaluated_get(dg); me = ob.to_mesh()
    P = np.array([v.co[:] for v in me.vertices]); ob.to_mesh_clear()
    M = np.array(body.matrix_world)
    return P @ M[:3, :3].T + M[:3, 3]


def W(arm, n, end='head'):
    pb = arm.pose.bones[n]
    return arm.matrix_world @ (pb.head if end == 'head' else pb.tail)


def two_link(arm, b1, b2, b3, T, bend):
    """Aim bones b1 (root at its head) and b2 so b3's head lands on T, the middle joint pushed toward 'bend'."""
    S_, E_ = W(arm, b1), W(arm, b2)
    l1, l2 = (E_ - S_).length, (W(arm, b3) - E_).length
    d = T - S_; L = min(d.length, 0.999 * (l1 + l2)); u = d.normalized(); T = S_ + u * L
    a = (l1 * l1 + L * L - l2 * l2) / (2 * L); h = math.sqrt(max(l1 * l1 - a * a, 0.0))
    b = Vector(bend); b = (b - u * b.dot(u)).normalized()
    turn_to(arm, b1, E_, (S_ + u * a + b * h) - S_)
    turn_to(arm, b2, W(arm, b3), T - W(arm, b2))
    return d.length / (l1 + l2)


def rigid(arm, names, Rw):
    """Move bones (armature space) by the world-space rigid transform Rw."""
    mw, mi = arm.matrix_world, arm.matrix_world.inverted()
    for n in names:
        pb = arm.pose.bones[n]
        pb.matrix = mi @ Rw @ mw @ pb.matrix
        bpy.context.view_layer.update()


def stance(arm, body, a, rest):
    P0 = posed(body); floor = float(P0[:, 2].min())
    keep = arm.pose.bones['spine_01'].matrix.copy()
    # the whole hindquarters (pelvis, hips, tail root) turned rear-up about the lumbar joint (spine_01's head): the hips
    # rise as far as the hind legs reach; then the pelvis alone rear-up about the hip joints to square the rump
    p0 = W(arm, 'spine_01')
    Rg = Matrix.Translation(p0) @ Matrix.Rotation(math.radians(a.rump_deg), 4, 'X') @ Matrix.Translation(-p0)
    rigid(arm, ['pelvis', 'hip.L', 'hip.R', 'tail_01'], Rg)
    arm.pose.bones['spine_01'].matrix = keep; bpy.context.view_layer.update()
    c = (W(arm, 'hip.L') + W(arm, 'hip.R')) / 2
    Rw = Matrix.Translation(c) @ Matrix.Rotation(math.radians(a.pelvis_deg), 4, 'X') @ Matrix.Translation(-c)
    rigid(arm, ['pelvis', 'tail_01'], Rw)
    arm.pose.bones['spine_01'].matrix = keep; bpy.context.view_layer.update()
    # tail: world pitch per bone, on the midline plane through the tail root
    # (the tail bones are not connected and their own tails point anywhere: aim each at its child's head; tail_07, the
    # last 13 mm, keeps its turn relative to tail_06)
    for i, deg in ([] if a.keep_tail else enumerate(a.tail_deg)):
        n, ch = f'tail_{i + 1:02d}', f'tail_{i + 2:02d}'
        r = math.radians(deg)
        turn_to(arm, n, W(arm, ch), Vector((0, math.cos(r), -math.sin(r))))
    # hind legs
    reach = {}
    hp = {}
    for s in 'LR':
        Hh = W(arm, f'hip.{s}'); Ph = W(arm, f'hind_paw.{s}')
        hp[s] = Vector((Ph.x, Hh.y + a.hind_back_mm / 1000, Ph.z))
    for it in range(0 if a.keep_hind else 4):
        for s in 'LR':
            P = hp[s]
            l3 = (W(arm, f'hind_paw.{s}') - W(arm, f'hock.{s}')).length
            r3 = math.radians(a.hock_deg)
            K = P + Vector((0, math.sin(r3), math.cos(r3))) * l3
            reach[s] = round(two_link(arm, f'hip.{s}', f'knee.{s}', f'hock.{s}', K, (0, -1, 0.2)), 3)
            turn_to(arm, f'hock.{s}', W(arm, f'hind_paw.{s}'), P - W(arm, f'hock.{s}'))
            plant_paw(arm, f'hind_paw.{s}', rest[f'hind_paw.{s}'])
        Pm = posed(body)
        for s in 'LR':
            pc = Pm[a.paw_ids[f'hind_paw.{s}']]
            hp[s].z += floor - pc[:, 2].min()
            hp[s].y += (W(arm, f'hip.{s}').y + a.hind_back_mm / 1000) - pc[:, 1].mean()
    # forelegs: iterate on the paw meshes
    ys = float(np.mean([W(arm, f'shoulder.{q}').y for q in 'LR']))
    tgt = {s: W(arm, f'wrist.{s}').copy() for s in 'LR'}
    for s in 'LR':
        tgt[s].y = ys - 0.004; tgt[s].x = W(arm, f'shoulder.{s}').x * 0.85
    drop = {}
    for it in range(8):
        if it == 4:     # still short of the floor with the leg straight: let the shoulder slide down (capped)
            for s in 'LR':
                e = float(posed(body)[a.paw_ids[f'front_paw.{s}']][:, 2].min() - floor)
                drop[s] = round(min(max(e, 0.0), a.fore_drop_max_mm / 1000) * 1000, 1)
                rigid(arm, [f'shoulder.{s}'], Matrix.Translation((0, 0, -drop[s] / 1000)))
        for s in 'LR':
            two_link(arm, f'shoulder.{s}', f'elbow.{s}', f'wrist.{s}', tgt[s], (0, 1, 0))
            turn_to(arm, f'wrist.{s}', W(arm, f'front_paw.{s}'), (0, -0.35, -1.0))
            plant_paw(arm, f'front_paw.{s}', rest[f'front_paw.{s}'])
        P1 = posed(body)
        for s in 'LR':
            pc = P1[a.paw_ids[f'front_paw.{s}']]
            dy = (ys - a.fore_ahead_mm / 1000) - pc[:, 1].mean(); dz = floor - pc[:, 2].min()
            tgt[s].y += dy; tgt[s].z += dz
    P1 = posed(body)
    return floor, reach | {'shoulder_drop_mm': drop}, P1


def measure(arm, body, P, floor, paw_ids):
    mid = np.abs(P[:, 0] - np.median(P[:, 0])) < 0.015
    def top(y0, y1):
        m = mid & (P[:, 1] > y0) & (P[:, 1] < y1)
        return round(float((P[m, 2].max() - floor) * 1000), 1)
    hy = float((W(arm, 'hip.L').y + W(arm, 'hip.R').y) / 2); sy = float((W(arm, 'shoulder.L').y + W(arm, 'shoulder.R').y) / 2)
    out = dict(withers_top_mm=top(sy, sy + 0.04), rump_top_mm=top(hy - 0.03, hy + 0.01), tail_root_top_mm=top(hy + 0.01, hy + 0.04),
               hip_y_mm=round(hy * 1000, 1), shoulder_y_mm=round(sy * 1000, 1))
    for k, ids in paw_ids.items():
        pc = P[ids]
        out[k] = dict(y_mm=round(float(pc[:, 1].mean() * 1000), 1), x_mm=round(float(pc[:, 0].mean() * 1000), 1),
                      lift_mm=round(float((pc[:, 2].min() - floor) * 1000), 1))
    out['tail_joint_z_mm'] = [round(float((W(arm, f'tail_{i:02d}').z - floor) * 1000)) for i in range(1, 8)]
    out['tail_joint_y_mm'] = [round(float((W(arm, f'tail_{i:02d}').y - hy) * 1000)) for i in range(1, 8)]
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--poses', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--rump-deg', type=float, default=9.0)
    ap.add_argument('--pelvis-deg', type=float, default=16.0)
    ap.add_argument('--fore-drop-max-mm', type=float, default=18.0)
    ap.add_argument('--hind-back-mm', type=float, default=-15.0)
    ap.add_argument('--hind-drop-mm', type=float, default=0.0)
    ap.add_argument('--hock-deg', type=float, default=25.0)
    ap.add_argument('--fore-ahead-mm', type=float, default=10.0)
    ap.add_argument('--tail-deg', nargs=6, type=float, default=[25, 45, 65, 60, 35, -20])
    ap.add_argument('--keep-hind', action='store_true', help='leave the hind legs as in the input poses')
    ap.add_argument('--keep-tail', action='store_true', help='leave the tail as in the input poses')
    ap.add_argument('--no-save', action='store_true')
    a = ap.parse_args(bl.args())
    bpy.ops.wm.open_mainfile(filepath=a.poses)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    V = bl.verts(body)
    vg = {g.index: g.name for g in body.vertex_groups}
    names = ('front_paw.L', 'front_paw.R', 'hind_paw.L', 'hind_paw.R')
    ids = {n: [] for n in names}
    for v in body.data.vertices:
        for ge in v.groups:
            nm = vg.get(ge.group, '')
            if nm in ids and ge.weight > 0.5:
                ids[nm].append(v.index)
    a.paw_ids = {n: np.array(i) for n, i in ids.items()}
    rest = {n: V[a.paw_ids[n]] for n in names}
    rep = {'args': {k: v for k, v in vars(a).items() if k != 'paw_ids'}, 'before': {}, 'after': {}}
    for n in POSES:
        old = bpy.data.actions[n]
        set_action(arm, old)
        P0 = posed(body); f0 = float(P0[:, 2].min())
        rep['before'][n] = measure(arm, body, P0, f0, a.paw_ids)
        arm.animation_data.action = None
        floor, reach, P1 = stance(arm, body, a, rest)
        rep['after'][n] = measure(arm, body, P1, floor, a.paw_ids) | {'hind_reach': reach}
        old.name = n + '_v49'
        act = bpy.data.actions.new(n)
        arm.animation_data.action = act
        if hasattr(arm.animation_data, 'action_slot') and act.slots:
            arm.animation_data.action_slot = act.slots[0]
        for pb in arm.pose.bones:
            pb.keyframe_insert('location', frame=0); pb.keyframe_insert('rotation_quaternion', frame=0)
        arm.animation_data.action = None
        act.use_fake_user = True
        print('STANCE', n, json.dumps(rep['after'][n]))
    for n in POSES:
        bpy.data.actions.remove(bpy.data.actions[n + '_v49'])
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0)
    out = Path(a.out)
    prev = Path(a.poses).with_suffix('.json')
    if prev.exists():
        rep['v49'] = json.loads(prev.read_text())
    print('REPORT', json.dumps({k: rep[k] for k in ('before', 'after')}))
    if a.no_save:
        bpy.ops.wm.save_as_mainfile(filepath=str(out.with_suffix('.blend')))
        return
    bpy.ops.wm.save_as_mainfile(filepath=str(out.with_suffix('.blend')))
    eyes = [o for o in bpy.data.objects if o.name.startswith('eye_')]
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    for o in eyes:
        o.select_set(False)
    bpy.ops.export_scene.gltf(filepath=str(out), use_selection=True, export_format='GLB', export_yup=True,
                              export_apply=False, export_skins=True, export_animations=True,
                              export_animation_mode='ACTIONS', export_materials='NONE')
    out.with_suffix('.json').write_text(json.dumps(rep, indent=1))


if __name__ == '__main__':
    main()
