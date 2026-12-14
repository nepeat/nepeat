"""Display poses: the real named poses and walk snippets re-posed to stand on the floor in the canonical frame, plus
two authored presentation poses ('stand', 'alert'). All are joint rotations (+ a root offset), not vertex data, so
they survive a re-bind (e.g. a grafted head).

Grounding (per pose): pose the rest mesh with the sighting's joint rotations, take the lowest point of each paw
(wrist/paw, hock/paw vertices), pick the support plane (the 4-paw fit, or the 3-paw plane that leaves the 4th paw
above it) with the smallest tilt, rotate the whole cat so that plane is level, turn her to face -Y (pelvis -> chest
axis), put the support paws on Z = 0 and her footprint centre where the rest pose has it. The correction goes into
the root joint (rotation) and a root offset (translation, rig frame).

  env/run base python -m emma3d.rig.display
Writes data/out/rig/emma_rig_poses.glb (grounded named poses + stand + alert + walk_beb9d63f), emma_rig_walk.glb
(grounded walk_ec54abf5), display_poses.json, display.json (checks), display_sheet.jpg.
Camera-aligned versions: emma_rig_poses_camera.glb, emma_rig_walk_camera.glb (named_poses.py, walk_cycle.py).
"""
from __future__ import annotations

import itertools
import json
import math

import cv2
import numpy as np
import torch

from .build import edge_stretch, signed_volume
from .gltf import write_glb
from .pose import OUT
from .rig import Rig
from .smal import aa_to_mat
from .viz import orbit_cam, render

PAWS = {'front.L': ('wrist.L', 'front_paw.L'), 'front.R': ('wrist.R', 'front_paw.R'),
        'hind.L': ('hock.L', 'hind_paw.L'), 'hind.R': ('hock.R', 'hind_paw.R')}
D = math.radians
# authored presentation poses: local deltas on the SMAL template pose (identity = legs straight under the body,
# level spine, head forward, tail straight back); +y pitches a forward bone nose-down / lifts the tail, +z turns left
# presentation poses = deltas on stand_base() (square stance from the rest pose): head turned a little to her left and
# only slightly raised (raising this bowed generated head further stretches the throat under plain skinning: at
# neck -22 / head -18 deg the throat streaks; re-try after the head graft), tail in a relaxed low curve / up with a
# hooked tip
STAND = {'neck': [0, D(-6), D(8)], 'head': [0, D(-4), D(12)],
         'tail_01': [0, D(15), 0], 'tail_03': [0, D(6), D(5)], 'tail_04': [0, D(10), D(6)], 'tail_05': [0, D(12), D(6)],
         'tail_06': [0, D(10), D(4)], 'tail_07': [0, D(8), 0]}
ALERT = {**STAND, 'neck': [0, D(-8), D(6)], 'head': [0, D(-6), D(8)],
         'tail_01': [0, D(125), 0], 'tail_02': [0, D(15), 0], 'tail_03': [0, D(6), 0], 'tail_04': [0, D(0), D(4)],
         'tail_05': [0, D(-10), D(5)], 'tail_06': [0, D(-16), D(5)], 'tail_07': [0, D(-20), 0]}


# looked at grounded from the side and front on the bare mesh (display_sheet.jpg): these do not survive grounding
DROP = {'walking_rear-left': 'tail swung sideways through the hind legs, head misshapen from the front',
        'standing_front-right': 'head folded down into the chest (nose near the floor)',
        'walking_rear-right': 'head rolled about 30 deg from the front, neck twisted'}
LEG_JOINTS = ['shoulder', 'elbow', 'wrist', 'front_paw', 'hip', 'knee', 'hock', 'hind_paw']


def slerp_to_identity(R, a):
    from scipy.spatial.transform import Rotation
    rv = Rotation.from_matrix(R.detach().cpu().numpy().astype(np.float64)).as_rotvec() * (1 - a)
    return torch.tensor(Rotation.from_rotvec(rv).as_matrix(), dtype=torch.float32, device=R.device)


def stand_base(rig, legs=0.75, spine=0.6):
    """A square stance: the rest pose with every leg joint turned part of the way (legs) toward SMAL's template
    (legs straight under the body) and the spine part of the way (spine) toward level. Going all the way to the
    template pinches her chest under plain skinning (SMAL's stance is narrower than her fluffy body)."""
    R = rig.R_bind.clone()
    for side in ('L', 'R'):
        for j in LEG_JOINTS:
            i = rig.names.index(f'{j}.{side}')
            R[i] = slerp_to_identity(R[i], legs)
    for n in ('pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'chest'):
        i = rig.names.index(n)
        R[i] = slerp_to_identity(R[i], spine)
    return R


STAND_MIX = (0.75, 0.6)


def authored(rig, deltas, base=None):
    if base is not None:  # deltas on top of a base pose (bone-local)
        d = torch.zeros(len(rig.names), 3, device=rig.device)
        for k, v in deltas.items():
            d[rig.names.index(k)] = torch.tensor(v, dtype=torch.float32, device=rig.device)
        return base @ aa_to_mat(d)
    R = torch.eye(3, device=rig.device).repeat(len(rig.names), 1, 1)
    R[0] = rig.R_bind[0]
    d = torch.zeros(len(rig.names), 3, device=rig.device)
    for k, v in deltas.items():
        d[rig.names.index(k)] = torch.tensor(v, dtype=torch.float32, device=rig.device)
    return R @ aa_to_mat(d)


def rot_to(a, b):
    a, b = a / np.linalg.norm(a), b / np.linalg.norm(b)
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-9:
        return np.eye(3)
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K / (1 + c)


class Grounder:
    def __init__(self, rig):
        self.rig = rig
        own = rig.weights.argmax(1).cpu().numpy()
        self.paw_sets = {k: np.isin(own, [rig.names.index(n) for n in v]) for k, v in PAWS.items()}
        heady = [rig.names.index(n) for n in ('neck', 'head', 'jaw', 'ear.L', 'ear.R')]
        tail = [rig.names.index(f'tail_0{i}') for i in range(1, 8)]
        legs = [rig.names.index(n) for v in PAWS.values() for n in v] + \
               [rig.names.index(n) for n in ('elbow.L', 'elbow.R', 'knee.L', 'knee.R')]
        self.part = {'head': np.isin(own, heady), 'tail': np.isin(own, tail), 'legs': np.isin(own, legs)}
        with torch.no_grad():
            v0 = rig.skin(rig.R_bind[None])[0].cpu().numpy()
        self.rest_xy = v0[:, :2].mean(0)
        self.root = rig.parents.index(-1)

    def contacts(self, v):
        out = {}
        for k, m in self.paw_sets.items():
            p = v[m]
            low = p[np.argsort(p[:, 2])[:max(3, len(p) // 30)]]
            out[k] = low.mean(0)
        return out

    def ground(self, R, yaw=None, clear_tail=True):
        """R (35,3,3) torch -> (R', offset (3,), info). With clear_tail, a tail that dips through the floor once she is
        grounded is lifted at its base (tail_01, 3 deg steps, at most 45 deg); the lift is reported."""
        R2, off, info, vt = self._ground(R, yaw)
        lift = 0
        t1 = self.rig.names.index('tail_01')
        while clear_tail and info['min_z_cm']['tail'] < 0.3 and lift < 45:
            lift += 3
            Rl = R.clone()
            Rl[t1] = R[t1] @ aa_to_mat(torch.tensor([0, D(lift), 0], device=R.device))
            R2, off, info, vt = self._ground(Rl, yaw)
        info['tail_lift_deg'] = lift
        return R2, off, info, vt

    def _ground(self, R, yaw=None):
        rig = self.rig
        with torch.no_grad():
            v = rig.skin(R[None])[0].cpu().numpy()
            G = rig.fk(R[None])[0].cpu().numpy()
        P = self.contacts(v)
        keys = list(P)
        X = np.stack([P[k] for k in keys])
        cands = []
        A = np.c_[X[:, :2], np.ones(4)]
        coef = np.linalg.lstsq(A, X[:, 2], rcond=None)[0]
        cands.append((keys, np.array([-coef[0], -coef[1], 1.0])))
        for sub in itertools.combinations(range(4), 3):
            a, b, c = X[list(sub)]
            n = np.cross(b - a, c - a)
            n = n if n[2] > 0 else -n
            cands.append(([keys[i] for i in sub], n))
        best = None
        for sup, n in cands:
            Rl = rot_to(n, np.array([0, 0, 1.0]))
            h = X @ Rl.T
            hs = np.array([h[keys.index(k), 2] for k in sup])
            ok = (h[:, 2] >= hs.min() - 0.006).all() and np.ptp(hs) < 0.012
            tilt = math.degrees(math.acos(min(1, n[2] / np.linalg.norm(n))))
            if ok and (best is None or (len(sup), -tilt) > (len(best[0]), -best[2])):
                best = (sup, Rl, tilt)
        if best is None:  # no consistent plane: level the 4-paw fit
            best = (keys, rot_to(cands[0][1], np.array([0, 0, 1.0])), math.degrees(math.acos(1 / np.linalg.norm(cands[0][1]))))
        sup, Rl, tilt = best
        jp = G[:, :3, 3] @ Rl.T
        ax = jp[rig.names.index('chest')] - jp[rig.names.index('pelvis')]
        phi = math.atan2(ax[1], ax[0]) if yaw is None else yaw
        dphi = -math.pi / 2 - phi
        Rz = np.array([[math.cos(dphi), -math.sin(dphi), 0], [math.sin(dphi), math.cos(dphi), 0], [0, 0, 1]])
        T = Rz @ Rl
        vt = v @ T.T
        Xt = X @ T.T
        floor = float(np.mean([Xt[keys.index(k), 2] for k in sup]))
        d = np.array([*(self.rest_xy - vt[:, :2].mean(0)), -floor])
        vt = vt + d
        Mg = rig.Mg.cpu().numpy()
        Q = Mg[:3, :3] / np.cbrt(np.linalg.det(Mg[:3, :3]))
        R2 = R.clone()
        R2[0] = torch.tensor(Q.T @ T @ Q, dtype=torch.float32, device=R.device) @ R[0]
        p0 = G[self.root, :3, 3]
        off = T @ p0 + d - p0
        info = dict(support=sup, tilt_deg=tilt, yaw_turn_deg=math.degrees((dphi + math.pi) % (2 * math.pi) - math.pi),
                    min_z_cm={k: float(vt[m, 2].min() * 100) for k, m in self.part.items()},
                    lowest_part=min(self.part, key=lambda k: vt[self.part[k], 2].min()),
                    head_joint_z_cm=float((G[rig.names.index('head'), :3, 3] @ T.T + d)[2] * 100),
                    chest_joint_z_cm=float((G[rig.names.index('chest'), :3, 3] @ T.T + d)[2] * 100),
                    phi=phi)
        return R2, off, info, vt

    def check(self, R2, off, vt):
        Mg = self.rig.Mg.clone()
        Mg[:3, 3] += torch.tensor(off, dtype=torch.float32, device=Mg.device)
        with torch.no_grad():
            v = self.rig.skin(R2[None], Mg=Mg)[0].cpu().numpy()
        return float(np.abs(v - vt).max())


def views(rig, v, res=300, label=''):
    vt = torch.tensor(v, dtype=torch.float32, device=rig.device)
    c = np.array([0.0, 0.0, 0.12])
    tiles = []
    for nm, yaw, pitch in [('side', math.pi / 2, 0.0), ('front', math.pi, 0.0), ('3/4', 3 * math.pi / 4, 0.35)]:
        V, K = orbit_cam(yaw, pitch, 1.05, c, res=res)
        rgb, _ = render(vt, rig.faces, V, K, res, res)
        img = (rgb.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8).copy()
        a, b = np.array([-0.5, 0, 0]) if nm != 'side' else np.array([0, -0.5, 0]), None
        pts = []
        for p in ([[-0.4, 0, 0], [0.4, 0, 0]] if nm != 'side' else [[0, -0.4, 0], [0, 0.4, 0]]):
            pc = V[:3, :3].cpu().numpy() @ np.array(p) + V[:3, 3].cpu().numpy()
            uv = K.cpu().numpy() @ pc
            pts.append((int(uv[0] / uv[2]), int(uv[1] / uv[2])))
        if nm != '3/4':
            cv2.line(img, pts[0], pts[1], (200, 60, 60), 1, cv2.LINE_AA)
        cv2.putText(img, f'{label} {nm}' if nm == 'side' else nm, (5, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 1, cv2.LINE_AA)
        tiles.append(img)
    return np.concatenate(tiles, 1)


def main():
    rig = Rig.load(OUT / 'emma_rig_canonical.npz')
    gr = Grounder(rig)
    named = json.loads((OUT / 'named_poses.json').read_text())
    rows = {r['id']: r for r in (json.loads(l) for l in (OUT / 'poses.jsonl').read_text().splitlines()[1:] if l.strip())}
    vol0 = signed_volume(rig.verts, rig.faces)
    out, report, sheet, anims = {}, {}, [], {}

    def do(name, R, kind):
        R2, off, info, vt = gr.ground(R)
        info['reproduce_err_m'] = gr.check(R2, off, vt)
        vv = torch.tensor(vt, dtype=torch.float32, device=rig.device)
        info['volume_ratio'] = signed_volume(vv, rig.faces) / vol0
        info['edge_stretch_p99'], info['edge_stretch_max'], _ = edge_stretch(rig.verts, vv, rig.faces)
        report[name] = info
        out[name] = dict(kind=kind, R=R2.cpu().numpy().round(6).tolist(), root_offset=off.tolist(),
                         dropped=DROP.get(name))
        tag = ' DROPPED' if name in DROP else ''
        sheet.append(views(rig, vt, label=f"{name} tilt {info['tilt_deg']:.0f} tail+{info['tail_lift_deg']}{tag}"))
        if name not in DROP:
            anims[name] = [(0.0, R2.cpu().numpy(), off)]

    for name, d in named.items():
        if 'source' not in d:
            continue
        R = torch.tensor(rows[d['source']]['R'], dtype=torch.float32, device=rig.device)
        R[0] = rig.R_bind[0]
        do(name, R, f"sighting {d['source']}")
    base = stand_base(rig, *STAND_MIX)
    do('stand', authored(rig, STAND, base), 'authored')
    do('alert', authored(rig, ALERT, base), 'authored')
    # walk snippets: per-frame level + floor, one common heading for the snippet
    walks = {'walk_beb9d63f': [(t, torch.tensor(rows[i]['R'], dtype=torch.float32, device=rig.device))
                               for t, i in zip(named['walk_beb9d63f']['times_s'], named['walk_beb9d63f']['sources'])]}
    wl = [json.loads(l) for l in (OUT / 'walk_ec54abf5.jsonl').read_text().splitlines() if l.strip()]
    walks['walk_ec54abf5'] = [((r['ts_ms'] - wl[0]['ts_ms']) / 1000, torch.tensor(r['R'], dtype=torch.float32, device=rig.device)) for r in wl]
    walk_anims = {}
    for wn, keys in walks.items():
        for _, R in keys:
            R[0] = rig.R_bind[0]
        phis = [gr.ground(R)[2]['phi'] for _, R in keys]
        yaw = math.atan2(np.mean(np.sin(phis)), np.mean(np.cos(phis)))
        ks, infos = [], []
        for t, R in keys:
            R2, off, info, vt = gr.ground(R, yaw=yaw)
            ks.append((float(t), R2.cpu().numpy(), off))
            infos.append(info)
        report[wn] = dict(frames=len(ks), tilt_deg_max=max(i['tilt_deg'] for i in infos),
                          min_z_cm_min={k: min(i['min_z_cm'][k] for i in infos) for k in infos[0]['min_z_cm']})
        out[wn] = dict(kind='walk snippet', keys=[dict(t=k[0], R=k[1].round(6).tolist(), root_offset=k[2].tolist()) for k in ks])
        (anims if wn == 'walk_beb9d63f' else walk_anims)[wn] = ks
    (OUT / 'display_poses.json').write_text(json.dumps(out))
    (OUT / 'display.json').write_text(json.dumps(report, indent=1, default=str))
    cv2.imwrite(str(OUT / 'display_sheet.jpg'), cv2.cvtColor(np.concatenate(sheet, 0), cv2.COLOR_RGB2BGR))
    write_glb(OUT / 'emma_rig_poses.glb', rig, animations=anims)
    write_glb(OUT / 'emma_rig_walk.glb', rig, animations=walk_anims)
    for k, v in report.items():
        print(k, json.dumps({a: (round(b, 2) if isinstance(b, float) else b) for a, b in v.items() if a != 'phi'}, default=str))


if __name__ == '__main__':
    main()
