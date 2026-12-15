"""Display poses for the v4 rig (Blender): RIG's stand / alert re-authored for her real head carriage, a head-down
'sniff' (how the food camera mostly sees her), and RIG's other named poses and walk clips checked for stargazing.

Head carriage is measured on the posed mesh (every pose, same definitions as on the photos):
  H        head height = mid ear bases (the crown between the ears) to the chin
  eye_rel  (eye-centre height - withers height) / H       withers = highest point of the back over the shoulders
  drop     (eye-centre height - nose-tip height) / H       0 = nose level with the eyes (stargazing), ~0.3 = looking ahead
  nose_deg angle of the eye-centre -> nose-tip line below horizontal, seen from the side
  gaze_deg the head's forward axis (the eyes' gaze) below horizontal: 0 = looking level, < 0 = looking up
H is the rest head height (ear tips and the jaw move in some poses).
The neck and head pitch (world-axis rotations at their joints, added to the base pose) are solved so eye_rel and drop
hit the targets measured on real photos (TARGETS).

  env/blender emma3d/asset/poses_v4.py -- --rig data/out/asset_v4/emma_rig_v4.blend --planes WORK/neck_planes.json
      --vmap WORK/vertex_map.npz --out data/out/asset_v4/emma_rig_poses_v4.glb
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

from emma3d.asset import bl, frame

# measured on real photos (head height units), see data/out/asset/review_v4/carriage.json
# v4.7 'stand' / 'alert' = her gallery stand (3207 / 0652 / 2957): four-square, head straight ahead, gaze level.
# eye_withers_m: eye midpoint to withers, side view, head straight (150-160 mm; the ruler photos' 127 mm is shortened by
# her head turned to the camera; 158 mm: the v4.7 eyes sit 4 mm further forward, and at 155 the solver lifts the chest
# less and the nape saddle deepens past 15 mm); eye_rel: eyes at the withers top (alert 10-15 mm higher, gaze up to 5
# deg up). v4.7 is built with --chest-split 0.35 0.35 0.3 (the chest lift spread down the back).
# Solved with chest, neck and head pitch; forelegs set vertical under the shoulders. 'look_right' = stand with the head
# turned ~75 deg to her right (most at the skull), gaze level, eye height kept: the 3207 / 0652 pose (checked, not fitted).
# The food camera's carriage (eye-withers 0.176 m) stays in RIG's walk and in sniff.
CHEST_SPLIT = {'spine_03': 0.0, 'spine_04': 0.0, 'chest': 1.0}
TURN = dict(name='look_right', deg=75.0, head_share=0.65)
TARGETS = {'stand': dict(base='stand', yaw=0.0, eye_withers_m=0.158, eye_rel=0.0, gaze_deg=0.0, square=True),
           'alert': dict(base='stand', yaw=0.0, eye_withers_m=0.158, eye_rel=0.17, gaze_deg=-4.0, square=True),
           'sniff': dict(base='stand', yaw=0.0, nose_floor_m=0.05, split=0.8)}
LM = ('nose_tip', 'chin', 'ear_base_right', 'ear_base_left')


def snapshot(arm, act, f=None):
    ad = arm.animation_data_create()
    ad.action = act
    if act is not None and hasattr(ad, 'action_slot') and act.slots:
        ad.action_slot = act.slots[0]
    bpy.context.scene.frame_set(int(act.frame_range[0]) if f is None else f)
    bpy.context.view_layer.update()
    s = {pb.name: (pb.location.copy(), pb.rotation_quaternion.copy()) for pb in arm.pose.bones}
    ad.action = None
    return s


def turn_to(arm, name, child_pt, d):
    """Rotate bone 'name' about its head (world) so its head -> child_pt (world) points along d."""
    pb = arm.pose.bones[name]
    h = arm.matrix_world @ pb.head
    q = (Vector(child_pt) - h).normalized().rotation_difference(Vector(d).normalized())
    pb.matrix = arm.matrix_world.inverted() @ Matrix.Translation(h) @ q.to_matrix().to_4x4() @ Matrix.Translation(-h) @ arm.matrix_world @ pb.matrix
    bpy.context.view_layer.update()


def wpt(arm, name, p_rest):
    """A rest-space point carried by bone 'name' in the current pose (world)."""
    pb = arm.pose.bones[name]
    return arm.matrix_world @ pb.matrix @ pb.bone.matrix_local.inverted() @ arm.matrix_world.inverted() @ Vector(p_rest)


SQUARE = dict(spread=0.85, pastern=(0, -0.35, -1.0), toe=(0, -1.0, -0.2))


def square_forelegs(arm, toes, wrist_z):
    """Forelegs four-square: the wrist straight under the shoulder (2-link, elbow bending back), the pastern a little
    forward of vertical, the paw pointing ahead; both sides mirrored about the body's midline."""
    H = lambda n: arm.matrix_world @ arm.pose.bones[n].head
    ys = [H(f'shoulder.{s}').y for s in 'LR']
    for s in 'LR':
        S_, E_, Wr = H(f'shoulder.{s}'), H(f'elbow.{s}'), H(f'wrist.{s}')
        l1, l2 = (E_ - S_).length, (Wr - E_).length
        T = Vector((S_.x * SQUARE['spread'], float(np.mean(ys)) - 0.004, wrist_z))
        d = (T - S_); L = min(d.length, 0.999 * (l1 + l2)); u = d.normalized(); T = S_ + u * L
        a = (l1 * l1 + L * L - l2 * l2) / (2 * L); hgt = math.sqrt(max(l1 * l1 - a * a, 0.0))
        back = Vector((0, 1, 0)); back = (back - u * back.dot(u)).normalized()
        E2 = S_ + u * a + back * hgt
        turn_to(arm, f'shoulder.{s}', E_, E2 - S_)
        turn_to(arm, f'elbow.{s}', H(f'wrist.{s}'), T - H(f'elbow.{s}'))
        turn_to(arm, f'wrist.{s}', H(f'front_paw.{s}'), SQUARE['pastern'])
        plant_paw(arm, f'front_paw.{s}', toes[s])


def plant_paw(arm, name, Prest):
    """Turn the paw bone so its mesh lies flat: the paw's long axis (head -> centre) level and pointing ahead, its
    thinnest axis vertical."""
    pb = arm.pose.bones[name]
    M = np.array(arm.matrix_world @ pb.matrix @ pb.bone.matrix_local.inverted() @ arm.matrix_world.inverted())
    P = Prest @ M[:3, :3].T + M[:3, 3]
    c = P.mean(0); h = np.array(arm.matrix_world @ pb.head)
    U = np.linalg.svd(P - c, full_matrices=False)[2]
    a1 = U[0] if U[0] @ (c - h) > 0 else -U[0]
    a3 = U[2] if U[2][2] > 0 else -U[2]
    a2 = np.cross(a3, a1)
    t1 = np.array([0, -1.0, 0]); t3 = np.array([0, 0, 1.0]); t2 = np.cross(t3, t1)
    Rm = np.stack([t1, t2, t3], 1) @ np.stack([a1, a2, a3], 1).T
    hv = Vector(h.tolist())
    pb.matrix = arm.matrix_world.inverted() @ Matrix.Translation(hv) @ Matrix(Rm.tolist()).to_4x4() @ Matrix.Translation(-hv) @ arm.matrix_world @ pb.matrix
    bpy.context.view_layer.update()


def apply(arm, snap, neck=0.0, head=0.0, yaw=0.0, chest=0.0, square=None, head_share=0.5):
    for pb in arm.pose.bones:
        pb.rotation_mode = 'QUATERNION'
        pb.location, pb.rotation_quaternion = snap[pb.name][0].copy(), snap[pb.name][1].copy()
    bpy.context.view_layer.update()
    if square is not None:
        wrist_z = float(np.mean([(arm.matrix_world @ arm.pose.bones[f'wrist.{s}'].head).z for s in 'LR']))
    # the chest lift is spread over spine_03 / spine_04 / chest (CHEST_SPLIT): one 12 deg turn about the chest joint, 6 cm
    # under the topline, shoves the withers skin back into a step; three small turns bend the back as one curve
    for name, ang, yw in tuple((b, chest * s, 0.0) for b, s in CHEST_SPLIT.items()) + (('neck', neck, yaw * (1 - head_share)), ('head', head, yaw * head_share)):
        if ang == 0.0 and yw == 0.0:
            continue
        pb = arm.pose.bones[name]
        h = pb.matrix.translation.copy()
        Rw = Matrix.Rotation(math.radians(yw), 4, 'Z') @ Matrix.Rotation(math.radians(ang), 4, 'X')
        pb.matrix = Matrix.Translation(h) @ Rw @ Matrix.Translation(-h) @ pb.matrix
        bpy.context.view_layer.update()
    if square is not None:
        square_forelegs(arm, square, wrist_z)


class Meter:
    def __init__(self, body, eyes, ids, withers_ids, arm, g0, H0):
        self.body, self.eyes, self.ids, self.w = body, eyes, ids, withers_ids
        self.arm, self.g0, self.H0 = arm, Vector(g0), H0

    def __call__(self):
        dg = bpy.context.evaluated_depsgraph_get()
        ev = self.body.evaluated_get(dg); me = ev.to_mesh()
        P = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', P); P = P.reshape(-1, 3)
        ev.to_mesh_clear()
        mw = np.array(self.body.matrix_world); P = P @ mw[:3, :3].T + mw[:3, 3]
        L = {k: P[i] for k, i in self.ids.items()}
        eye = np.mean([np.array(o.matrix_world.translation) for o in self.eyes], 0)
        crown = (L['ear_base_left'] + L['ear_base_right']) / 2
        H = self.H0
        wi = self.w[np.argmax(P[self.w, 2])]; wz = P[wi, 2]
        v = L['nose_tip'] - eye
        pb = self.arm.pose.bones['head']
        Rh = (self.arm.matrix_world @ pb.matrix @ pb.bone.matrix_local.inverted() @ self.arm.matrix_world.inverted()).to_3x3()
        g = Rh @ self.g0
        return dict(eye_rel=float((eye[2] - wz) / H), drop=float((eye[2] - L['nose_tip'][2]) / H),
                    crown_rel=float((crown[2] - wz) / H),
                    nose_deg=float(math.degrees(math.atan2(-v[2], math.hypot(v[0], v[1])))),
                    gaze_deg=float(math.degrees(math.atan2(-g.z, math.hypot(g.x, g.y)))),
                    nose_floor_m=float(L['nose_tip'][2] - P[:, 2].min()),
                    eye_withers_m=float(np.hypot(eye[1] - P[wi, 1], eye[2] - wz)),
                    floor_z=float(P[:, 2].min()),
                    nose_dx=float(L['nose_tip'][0] - eye[0]))


def solve(arm, snap, meter, tgt, yaw):
    keys = [k for k in tgt if k not in ('base', 'yaw', 'split')]
    if 'split' in tgt:                       # one unknown: a nod shared by neck and head
        s, k = tgt['split'], keys[0]
        def g(t):
            apply(arm, snap, s * t, (1 - s) * t, yaw)
            m = meter()
            return m[k] - tgt[k], m
        t0, t1 = 0.0, 30.0
        r0, _ = g(t0); r1, m = g(t1)
        for _ in range(20):
            if abs(r1) < 1e-3 or r1 == r0:
                break
            t0, t1, r0 = t1, t1 - r1 * (t1 - t0) / (r1 - r0), r1
            t1 = float(np.clip(t1, -60, 140))
            r1, m = g(t1)
        return np.array([s * t1, (1 - s) * t1]), m
    if tgt.get('square'):
        # chest, neck and head pitch for eye-withers distance (1 cm = 0.5), eye height (0.1 H = 0.1) and nose line
        # (1 deg = 0.2); damped Gauss-Newton, 3 deg finite differences, +-45 deg box
        sq = meter.toes
        scale3 = {'eye_withers_m': 50.0, 'eye_rel': 1.0, 'nose_deg': 0.2, 'gaze_deg': 0.2}
        keys3 = [k for k in ('eye_withers_m', 'eye_rel', 'nose_deg', 'gaze_deg') if k in tgt]
        def f3(x):
            apply(arm, snap, x[1], x[2], yaw, chest=x[0], square=sq)
            m = meter()
            return np.r_[np.array([(m[k] - tgt[k]) * scale3[k] for k in keys3]), reg * (x - prior)], m
        # soft preference for lifting the whole front at the chest over bending the neck back (that folds the nape
        # into the withers)
        reg = np.array(tgt.get('reg', (0.0, 0.0, 0.0))); prior = np.array(tgt.get('prior', (0.0, 0.0, 0.0)))
        x = prior.copy(); lam = 1e-3
        for _ in range(14):
            r, m = f3(x)
            if np.abs(r[:3]).max() < 0.02:
                break
            J = np.zeros((len(r), 3))
            for k in range(3):
                dx = np.zeros(3); dx[k] = 3.0
                J[:, k] = (f3(x + dx)[0] - r) / 3.0
            step = np.linalg.solve(J.T @ J + lam * np.eye(3), -(J.T @ r))
            x = np.clip(x + np.clip(step, -15, 15), -45, 45)
        r, m = f3(x)
        return x, m
    # gaze is held first (1 deg = 0.2), eye height second (0.1 H = 0.1); neck and head nod nearly alike at the eye, so the
    # 2x2 system is near singular: damped Gauss-Newton with a 40 deg box keeps it from trading huge opposite rotations
    scale = {'nose_floor_m': 20.0, 'gaze_deg': 1 / 5.0}
    lam = 1e-4
    x = np.zeros(2)
    def f(x):
        apply(arm, snap, x[0], x[1], yaw)
        m = meter()
        return np.array([(m[k] - tgt[k]) * scale.get(k, 1.0) for k in keys]), m
    for _ in range(12):
        r, m = f(x)
        if np.abs(r).max() < 0.01:
            break
        J = np.zeros((2, 2))
        for k in range(2):
            dx = np.zeros(2); dx[k] = 2.0
            J[:, k] = (f(x + dx)[0] - r) / 2.0
        step = np.linalg.solve(J.T @ J + lam * np.eye(2), -(J.T @ r) - lam * x)
        x = np.clip(x + np.clip(step, -15, 15), -40, 40)
    r, m = f(x)
    return x, m


def bake(arm, name, snap, neck, head, yaw, chest=0.0, square=None, head_share=0.5):
    apply(arm, snap, neck, head, yaw, chest=chest, square=square, head_share=head_share)
    act = bpy.data.actions.new(name)
    ad = arm.animation_data_create(); ad.action = act
    for pb in arm.pose.bones:
        pb.keyframe_insert('location', frame=0); pb.keyframe_insert('rotation_quaternion', frame=0)
    ad.action = None
    act.use_fake_user = True
    return act


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rig', required=True)
    ap.add_argument('--poses', default=str(frame.ROOT / 'data/out/rig/emma_rig_poses.glb'))
    ap.add_argument('--walk', default=str(frame.ROOT / 'data/out/rig/emma_rig_walk.glb'))
    ap.add_argument('--vmap', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--placement', default=str(frame.ASSET / 'head_placement.json'), help='landmark_vertex_ids (+ extra: rest head rotation)')
    ap.add_argument('--sniff-split', type=float, default=None, help='share of the sniff nod at the neck base (rest at the skull)')
    ap.add_argument('--paw-ref', default=None, help='NPZ with V: rest vertices (same order) whose paws set the paw plant frame')
    ap.add_argument('--turn-share', type=float, default=None, help="look_right: share of the turn at the skull")
    ap.add_argument('--chest-split', nargs=3, type=float, default=None, help='share of the chest lift at spine_03, spine_04, chest')
    a = ap.parse_args(bl.args())
    if a.turn_share is not None:
        TURN['head_share'] = a.turn_share
    if a.chest_split:
        CHEST_SPLIT.update(zip(('spine_03', 'spine_04', 'chest'), a.chest_split))
    if a.sniff_split is not None:
        TARGETS['sniff']['split'] = a.sniff_split
    bpy.ops.wm.open_mainfile(filepath=a.rig)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    acts = {}
    for p in (a.poses, a.walk):
        before_o, before_a = set(bpy.data.objects), set(bpy.data.actions)
        bpy.ops.import_scene.gltf(filepath=p)
        for o in [o for o in bpy.data.objects if o not in before_o]:
            bpy.data.objects.remove(o)
        for ac in bpy.data.actions:
            if ac not in before_a:
                acts[ac.name] = ac
    P = json.loads(Path(a.placement).read_text())
    o2n = np.load(a.vmap)['old_to_new']
    ids = {k: int(o2n[P['landmark_vertex_ids'][k]]) for k in LM}
    V = bl.verts(body)
    for k in [k for k, i in ids.items() if i < 0 and k in P.get('landmarks_canonical_m', {})]:
        ids[k] = int(np.argmin(np.linalg.norm(V - np.array(P['landmarks_canonical_m'][k]), axis=1)))   # removed by the stitch: nearest kept vertex
    assert min(ids.values()) >= 0, ids
    g0 = np.array(P['extra'])[:3, :3] @ np.array([0, -1.0, 0])
    H0 = float(V[ids['ear_base_left'], 2] + V[ids['ear_base_right'], 2]) / 2 - float(V[ids['chin'], 2])
    wsel = np.flatnonzero((np.abs(V[:, 0]) < 0.025) & (V[:, 1] > -0.07) & (V[:, 1] < -0.02))
    eyes = [o for o in bpy.data.objects if o.name.startswith('eye_')]
    meter = Meter(body, eyes, ids, wsel, arm, g0, H0)
    vg = {g.index: g.name for g in body.vertex_groups}
    Wp = {s: np.zeros(len(V)) for s in 'LR'}
    for v in body.data.vertices:
        for ge in v.groups:
            nm = vg.get(ge.group, '')
            if nm in ('front_paw.L', 'front_paw.R'):
                Wp[nm[-1]][v.index] = ge.weight
    # paw vertices (rest), carried by front_paw.X; --paw-ref keeps the plant frame of an earlier paw shape (v4.7: the
    # re-lofted round paw has no clear long axis)
    Vref = np.load(a.paw_ref)['V'] if a.paw_ref else V
    meter.toes = {s: Vref[Wp[s] > 0.5] for s in 'LR'}
    rep = {'H_rest_m': H0, 'gaze_rest': g0.tolist(), 'landmark_ids_v4': ids, 'withers_verts': int(len(wsel)), 'before': {}, 'after': {}}
    for n, ac in sorted(acts.items()):
        frames = [int(ac.frame_range[0])] if ac.frame_range[1] - ac.frame_range[0] < 1 else \
            list(range(int(ac.frame_range[0]), int(ac.frame_range[1]) + 1, 4))
        ms = []
        for f in frames:
            apply(arm, snapshot(arm, ac, f)); ms.append(meter())
        rep['before'][n] = {k: round(float(np.median([m[k] for m in ms])), 3) for k in ms[0]} | \
            {'gaze_min': round(float(min(m['gaze_deg'] for m in ms)), 1)}
    for n, t in TARGETS.items():
        snap = snapshot(arm, acts[t['base']])
        x, m = solve(arm, snap, meter, t, t['yaw'])
        if len(x) == 3:
            rep['after'][n] = dict(chest_deg=round(float(x[0]), 2), neck_deg=round(float(x[1]), 2), head_deg=round(float(x[2]), 2),
                                   **{k: round(v, 3) for k, v in m.items()})
        else:
            rep['after'][n] = dict(neck_deg=round(float(x[0]), 2), head_deg=round(float(x[1]), 2),
                                   **{k: round(v, 3) for k, v in m.items()})
        for k in [k for k in acts if k == n]:
            acts[k].name = n + '_rig'
        if len(x) == 3:
            bake(arm, n, snap, x[1], x[2], t['yaw'], chest=x[0], square=meter.toes)
        else:
            bake(arm, n, snap, x[0], x[1], t['yaw'])
    # look_right: the alert's chest (in 3207 she stands level while she turns; v4.8 lifted the chest 27 deg to raise the
    # eyes and that tilted her whole back), a ~75 deg turn to her right (her right = -x), neck / head pitch re-solved for
    # a level gaze, aiming at the alert's eye height (turned this far, neck and head cannot lift the eyes much without
    # tilting the gaze, so it lands lower: about 6 mm over the withers)
    st = rep['after']['alert']; snap = snapshot(arm, acts[TARGETS['alert']['base']])
    hs = TURN['head_share']
    def ft(x, yaw):
        apply(arm, snap, x[0], x[1], yaw, chest=st['chest_deg'], square=meter.toes, head_share=hs)
        m = meter()
        return np.array([(m['gaze_deg'] - 0.0) * 0.2, (m['eye_rel'] - st['eye_rel'])]), m
    yaw = -TURN['deg']
    if ft([st['neck_deg'], st['head_deg']], yaw)[1]['nose_dx'] > 0:
        yaw = -yaw
    x = np.array([st['neck_deg'], st['head_deg']])
    for _ in range(20):
        r, m = ft(x, yaw)
        if np.abs(r).max() < 0.01:
            break
        J = np.zeros((2, 2))
        for k in range(2):
            dx = np.zeros(2); dx[k] = 2.0
            J[:, k] = (ft(x + dx, yaw)[0] - r) / 2.0
        x = np.clip(x + np.clip(np.linalg.solve(J.T @ J + 1e-4 * np.eye(2), -(J.T @ r)), -15, 15), -60, 60)
    r, m = ft(x, yaw)
    rep['after'][TURN['name']] = dict(yaw_deg=yaw, chest_deg=st['chest_deg'], neck_deg=round(float(x[0]), 2), head_deg=round(float(x[1]), 2),
                                      **{k: round(v, 3) for k, v in m.items()})
    bake(arm, TURN['name'], snap, x[0], x[1], yaw, chest=st['chest_deg'], square=meter.toes, head_share=hs)
    # walk clips and named poses: report the lowest gaze over their frames (< 0 = looking up)
    rep['walk_gaze_min_deg'] = {n: rep['before'][n]['gaze_min'] for n in acts if not n.endswith('_rig') and n not in TARGETS}
    ad = arm.animation_data_create(); ad.action = None
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0)
    out = Path(a.out)
    bpy.ops.wm.save_as_mainfile(filepath=str(out.with_suffix('.blend')))
    bpy.ops.object.select_all(action='DESELECT')
    body.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
    for o in eyes:
        o.select_set(False)
    bpy.ops.export_scene.gltf(filepath=str(out), use_selection=True, export_format='GLB', export_yup=True,
                              export_apply=False, export_skins=True, export_animations=True,
                              export_animation_mode='ACTIONS', export_materials='NONE')
    out.with_suffix('.json').write_text(json.dumps(rep, indent=1))
    print('POSES', json.dumps(rep))


if __name__ == '__main__':
    main()
