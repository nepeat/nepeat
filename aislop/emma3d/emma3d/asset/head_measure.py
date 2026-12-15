"""Head size and neck length of the model against Emma in registered food-camera sightings.

The body of every sighting in data/out/rig/poses.jsonl is registered (camera calibrated on the tile floor, rig pose
fitted to her silhouette), so the model can be posed and projected into the same virtual crop the registration used.
Her head landmarks are then read by hand off gridded zooms of those crops; the model's come from its mesh. Ratios of
pixel lengths in one image (hers / the model's, same camera, same depth to a few %) give her head size in model units
without trusting any absolute scale.

  env/blender emma3d/asset/head_measure.py -- export --blend B --out M.npz [--vmap old_to_new.npz]
      the mesh, rig weights (RIG's bone order) and head landmarks of a posed-asset blend, canonical metres
  env/run base python -m emma3d.asset.head_measure prep --model M.npz --ids a,b,... --out DIR
      DIR/<id>.png (1024 crop), DIR/<id>_zoom.jpg (gridded zoom, crop pixel labels), DIR/<id>.json (model landmarks px)
  env/run base python -m emma3d.asset.head_measure measure --model M.npz --dir DIR --ann ANN.json --out OUT.json
      ratios per frame and their spread, zoomed overlay sheets
Landmarks (her right / left): eye_* pupil centres, nose_tip, chin (front of lower jaw), ear_tip_* (pinna apex, not the
tufts), withers (top of the back line over the shoulder blades, furred outline).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

FONT = '/nix/store/r2pk46cmy614kqq7449498rqa8h0bsqf-noto-fonts-2026.12.01/share/fonts/noto/NotoSans.ttf'

ROOT = Path(__file__).resolve().parents[2]
RIG = ROOT / 'data/out/rig/emma_rig_canonical.npz'
LM = ('eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_tip_right', 'ear_tip_left', 'ear_base_right', 'ear_base_left')


# ---------------------------------------------------------------- Blender side
def export(a):
    import bpy
    from emma3d.asset import bl
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    body = bpy.data.objects['emma_rest']
    names = [str(n) for n in np.load(RIG)['names']]
    V = bl.verts(body)
    me = body.data
    me.calc_loop_triangles()
    F = np.array([t.vertices[:] for t in me.loop_triangles])
    gi = {g.index: g.name for g in body.vertex_groups}
    W = np.zeros((len(V), len(names)))
    for v in me.vertices:
        for g in v.groups:
            n = gi[g.group]
            if n in names:
                W[v.index, names.index(n)] = g.weight
    W /= np.maximum(W.sum(1, keepdims=True), 1e-9)
    hp = json.loads(Path(a.placement).read_text()) if a.placement != 'none' else dict(landmark_vertex_ids={})
    ids = dict(hp['landmark_vertex_ids'])
    if a.vmap:
        o2n = np.load(a.vmap)['old_to_new']
        ids = {k: int(o2n[v]) for k, v in ids.items()}
    for k in [k for k, v in ids.items() if v < 0 and k in hp.get('landmarks_canonical_m', {})]:   # removed by a stitch
        ids[k] = int(np.argmin(np.linalg.norm(V - np.array(hp['landmarks_canonical_m'][k]), axis=1)))
    P = {k: V[v] for k, v in ids.items()}
    Wl = {k: W[v] for k, v in ids.items()}
    hd = np.zeros(len(names)); hd[names.index('head')] = 1
    eyes = sorted([o for o in bpy.data.objects if o.name.startswith('eye_')], key=lambda o: o.matrix_world.translation.x)
    for k, o in zip(('eye_right', 'eye_left'), eyes):          # her right eye is at lower x
        P[k] = np.array(o.matrix_world.translation); Wl[k] = hd
        e = hp.get('eyes', {}).get(k)
        if e:                                                  # the pupil (ball centre + radius along its gaze)
            P[k] = np.array(e['centre']) + e['radius_mm'] * 1e-3 * np.array(e['gaze'])
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get('vertex_index', lv)
    tile = np.zeros(len(V), int); np.maximum.at(tile, lv, np.floor(uv.reshape(-1, 2)[:, 0]).astype(int))
    headfam = [names.index(n) for n in ('head', 'jaw', 'ear.L', 'ear.R')]
    head = W[:, headfam].sum(1) > 0.5
    np.savez(a.out, V=V, F=F, W=W, names=np.array(names), head=head, tile=tile,
             lm_names=np.array(list(P)), lm_P=np.array([P[k] for k in P]), lm_W=np.array([Wl[k] for k in P]),
             src=a.blend)
    print('EXPORT', len(V), len(F), list(P))


# ---------------------------------------------------------------- numpy / torch side
def rows():
    L = [json.loads(l) for l in (ROOT / 'data/out/rig/poses.jsonl').read_text().splitlines() if l.strip()]
    return {r['id']: r for r in L[1:]}


def posed(model, r, verts=None):
    """Model vertices (and landmarks) posed by RIG's pose for row r, in the row's crop camera frame."""
    import torch
    from emma3d.rig.pose import Posed
    global _P
    if '_P' not in globals():
        _P = Posed(device='cpu')
    z = np.load(model)
    V = np.concatenate([z['V'], z['lm_P']]).astype(np.float32)
    W = np.concatenate([z['W'], z['lm_W']]).astype(np.float32)
    X = _P.vertices(r['id'], frame='crop', verts=torch.tensor(V), weights=torch.tensor(W))
    n = len(z['V'])
    return X[:n], dict(zip([str(s) for s in z['lm_names']], X[n:])), z


def project(K, X):
    u = X @ K.T
    return u[:, :2] / u[:, 2:]


def raster(K, X, F, size):
    import cv2
    m = np.zeros((size, size), np.uint8)
    uv = project(K, X)
    good = (X[F, 2] > 0).all(1)
    for t in F[good]:
        cv2.fillConvexPoly(m, np.round(uv[t] * 4).astype(np.int32), 255, shift=2)
    return m


def crop_for(r, size):
    from emma3d.refine.frames import make_crop
    idx = {}
    for l in (ROOT / 'data/sets/foodcam/index.jsonl').read_text().splitlines():
        if f'"{r["id"]}"' in l:
            idx = json.loads(l)
    idx['ts_ms'] = r['ts_ms']
    return make_crop(idx, size)


def prep(a):
    import cv2
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    R = rows()
    for fid in a.ids.split(','):
        r = R[fid]
        c = crop_for(r, a.size)
        K = c['K']
        X, L, z = posed(a.model, r)
        Fh = z['F'][z['head'][z['F']].all(1)]
        sil = raster(K, X, z['F'], a.size)
        hs = raster(K, X, Fh, a.size)
        lm = {k: project(K, v[None])[0].tolist() for k, v in L.items()}
        ys, xs = np.nonzero(hs)
        box = [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())] if len(xs) else [0, 0, a.size, a.size]
        cv2.imwrite(str(out / f'{fid}.png'), cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR))
        cv2.imwrite(str(out / f'{fid}_sil.png'), sil); cv2.imwrite(str(out / f'{fid}_head.png'), hs)
        cv2.imwrite(str(out / f'{fid}_mask.png'), c['mask'])
        # gridded zoom: head box grown 70 %, at least 300 px, labels in crop pixels
        cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
        half = max(150, 0.85 * max(box[2] - box[0], box[3] - box[1]))
        zb = [int(max(0, cx - half)), int(max(0, cy - half)), int(min(a.size, cx + half)), int(min(a.size, cy + half))]
        Z = cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR)[zb[1]:zb[3], zb[0]:zb[2]]
        s = 900 / max(Z.shape[:2])
        Z = cv2.resize(Z, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
        step = 10
        for gx in range((zb[0] // step + 1) * step, zb[2], step):
            x = int((gx - zb[0]) * s)
            cv2.line(Z, (x, 0), (x, Z.shape[0]), (255, 255, 0) if gx % 50 else (0, 255, 255), 1)
            if gx % 50 == 0:
                cv2.putText(Z, str(gx), (x + 2, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1)
        for gy in range((zb[1] // step + 1) * step, zb[3], step):
            y = int((gy - zb[1]) * s)
            cv2.line(Z, (0, y), (Z.shape[1], y), (255, 255, 0) if gy % 50 else (0, 255, 255), 1)
            if gy % 50 == 0:
                cv2.putText(Z, str(gy), (2, y - 2), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 255, 255), 1)
        cv2.putText(Z, f"{fid[-24:]} {r['view']} {r['posture']}", (60, Z.shape[0] - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)
        cv2.imwrite(str(out / f'{fid}_zoom.jpg'), Z, [cv2.IMWRITE_JPEG_QUALITY, 92])
        (out / f'{fid}.json').write_text(json.dumps(dict(id=fid, view=r['view'], posture=r['posture'], K=K.tolist(),
                                                        head_box=box, zoom_box=zb, model_lm_px=lm,
                                                        head_quality=r['quality']['part_precision']['head']), indent=1))
        print('PREP', fid, r['view'], box)


def grid_zoom(img, zb, title, out, width=1000, step=10):
    import cv2
    Z = img[zb[1]:zb[3], zb[0]:zb[2]]
    s = width / max(Z.shape[:2])
    Z = cv2.resize(Z, None, fx=s, fy=s, interpolation=cv2.INTER_CUBIC)
    for gx in range((zb[0] // step + 1) * step, zb[2], step):
        x = int((gx - zb[0]) * s)
        cv2.line(Z, (x, 0), (x, Z.shape[0]), (0, 255, 255) if gx % 50 == 0 else (200, 200, 0), 1)
        if gx % 50 == 0:
            cv2.putText(Z, str(gx), (x + 2, 14), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1)
    for gy in range((zb[1] // step + 1) * step, zb[3], step):
        y = int((gy - zb[1]) * s)
        cv2.line(Z, (0, y), (Z.shape[1], y), (0, 255, 255) if gy % 50 == 0 else (200, 200, 0), 1)
        if gy % 50 == 0:
            cv2.putText(Z, str(gy), (2, y - 2), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1)
    cv2.putText(Z, title, (60, Z.shape[0] - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 0, 255), 2)
    cv2.imwrite(str(out), Z, [cv2.IMWRITE_JPEG_QUALITY, 92])


def zoom(a):
    """Gridded zooms centred on HER head (centres read off the crops by hand), for landmark reading."""
    import cv2
    d = Path(a.dir)
    C = json.loads(Path(a.centres).read_text())
    for fid, c in C.items():
        cx, cy = c[:2]
        img = cv2.imread(str(d / f'{fid}.png'))
        h = c[2] if len(c) > 2 else a.half
        zb = [int(max(0, cx - h)), int(max(0, cy - h)), int(min(img.shape[1], cx + h)), int(min(img.shape[0], cy + h))]
        j = json.loads((d / f'{fid}.json').read_text())
        grid_zoom(img, zb, f"{fid[-22:]} {j['view']}", d / f'{fid}_hz.jpg', step=a.step)


M_PER_TILE = 0.457          # emma3d.asset.frame.M_PER_TILE_GUESS: canon metres = world tile units * M_PER_TILE


def model_points(z):
    """Head and body measuring points of a model, canonical metres (rest pose)."""
    V, tile = z['V'], z['tile']
    L = dict(zip([str(s) for s in z['lm_names']], z['lm_P']))
    names = [str(n) for n in z['names']]
    hd = (tile == 1)
    H = V[hd]
    xm = (L['eye_left'][0] + L['eye_right'][0]) / 2
    eb = (L['ear_base_left'] + L['ear_base_right']) / 2
    mid = np.abs(H[:, 0] - xm) < 0.008
    top = H[mid & (np.abs(H[:, 1] - eb[1]) < 0.012)]
    P = dict(L)
    P['crown'] = top[np.argmax(top[:, 2])]
    back = H[mid & (H[:, 2] > eb[2] - 0.03) & (H[:, 2] < eb[2] + 0.01)]
    P['occiput'] = back[np.argmax(back[:, 1])]
    ez = (L['eye_left'][2] + L['eye_right'][2]) / 2
    band = H[(H[:, 2] > L['chin'][2]) & (H[:, 2] < ez) & (H[:, 1] < (L['eye_left'][1] + 0.03))]
    P['cheek_right'] = band[np.argmin(band[:, 0])]; P['cheek_left'] = band[np.argmax(band[:, 0])]
    jaw = H[(H[:, 2] < L['chin'][2] + 0.015) & mid]
    P['jaw_angle'] = jaw[np.argmax(jaw[:, 1])] if len(jaw) else L['chin']
    tailw = z['W'][:, [i for i, n in enumerate(names) if n.startswith('tail')]].sum(1)
    body = (tile != 1) & (tailw < 0.3)
    wi = np.flatnonzero((np.abs(V[:, 0]) < 0.025) & (V[:, 1] > -0.07) & (V[:, 1] < -0.02) & (tile == 0))
    P['withers'] = V[wi[np.argmax(V[wi, 2])]]
    tor = V[body & (np.abs(V[:, 0]) < 0.03) & (V[:, 2] > 0.06) & (V[:, 2] < 0.2)]
    P['chest_front'] = tor[np.argmin(tor[:, 1])]; P['rump_back'] = tor[np.argmax(tor[:, 1])]
    J = np.load(RIG)
    jn = [str(n) for n in J['names']]
    P['shoulder_point'] = (J['joints_rig'][jn.index('shoulder.L')] + J['joints_rig'][jn.index('shoulder.R')]) / 2
    return P, wi[np.argmax(V[wi, 2])]


def lengths(P):
    d = lambda a, b: float(np.linalg.norm(np.asarray(P[a]) - np.asarray(P[b])))
    mid = lambda a, b: (np.asarray(P[a]) + np.asarray(P[b])) / 2
    out = {}
    if 'eye_left' in P and 'eye_right' in P: out['eye_distance'] = d('eye_left', 'eye_right')
    if 'ear_tip_left' in P and 'ear_tip_right' in P: out['ear_tip_span'] = d('ear_tip_left', 'ear_tip_right')
    if 'cheek_left' in P and 'cheek_right' in P: out['cheek_width'] = d('cheek_left', 'cheek_right')
    if 'crown' in P and 'chin' in P: out['crown_to_chin'] = d('crown', 'chin')
    if 'nose_tip' in P and 'occiput' in P: out['nose_to_occiput'] = d('nose_tip', 'occiput')
    if 'occiput' in P and 'withers' in P: out['occiput_to_withers'] = d('occiput', 'withers')
    if 'crown' in P and 'withers' in P: out['crown_to_withers'] = d('crown', 'withers')
    if 'ear_base_left' in P and 'ear_base_right' in P and 'withers' in P:
        out['ear_base_to_withers'] = float(np.linalg.norm(mid('ear_base_left', 'ear_base_right') - P['withers']))
    if 'jaw_angle' in P and 'shoulder_point' in P: out['jaw_angle_to_shoulder_point'] = d('jaw_angle', 'shoulder_point')
    return out


FIT_KEYS = ('eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_tip_right', 'ear_tip_left')


def rodrigues(r):
    t = np.linalg.norm(r)
    if t < 1e-12:
        return np.eye(3)
    k = r / t; K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(t) * K + (1 - np.cos(t)) * K @ K


def measure(a):
    """Fit the model head (rigid + scale) to her landmarks in each crop, its depth pinned by the registered body, then
    read her lengths by back-projecting her landmarks onto the fitted head's depths."""
    import cv2
    from scipy.optimize import least_squares
    d = Path(a.dir)
    ann = json.loads(Path(a.ann).read_text())['points']
    z = np.load(a.model)
    MP, wid = model_points(z)
    model_len = lengths(MP)
    body_len = float(np.linalg.norm(MP['chest_front'][1:] - MP['rump_back'][1:]))
    sh_h = float(MP['withers'][2])
    Rw = rows()
    res = {}
    order = sorted(ann, key=lambda f: 0)
    def one(fid, A, D=None, side_only=False):
        r = Rw[fid]
        if not all(k in A for k in ('eye_right', 'eye_left')):
            return None          # one-eyed profile fits are degenerate (scale trades against yaw); not used
        j = json.loads((d / f'{fid}.json').read_text())
        K = np.array(j['K']); Ki = np.linalg.inv(K)
        X, L, _ = posed(a.model, r)
        ray = lambda p: (Ki @ np.array([p[0], p[1], 1.0])) / np.linalg.norm(Ki @ np.array([p[0], p[1], 1.0]))
        # sagittal plane of the registered body (posed midline vertices of the torso), crop camera frame
        V = z['V']; tile = z['tile']
        midv = (np.abs(V[:, 0]) < 0.006) & (tile == 0) & (V[:, 2] > 0.12) & (V[:, 1] > -0.1) & (V[:, 1] < 0.15)
        Q = X[midv]; c0 = Q.mean(0)
        from emma3d.asset.frame import pose_mat
        Vw = np.array(r['Vw'])
        n = Vw[:3, :3] @ (pose_mat(r['p'])[:3, :3] @ np.array([1.0, 0, 0])); n /= np.linalg.norm(n)   # her left, camera frame
        Wp = X[wid]
        eyes = [k for k in ('eye_right', 'eye_left') if k in A]
        anchor_px = np.mean([A[k] for k in eyes], 0)
        tpl = {k: np.asarray(MP[k]) / M_PER_TILE for k in MP}
        anchor_t = np.mean([tpl[k] for k in eyes], 0)
        u = ray(anchor_px)
        lam_sag = ((c0 - 0) @ n) / (u @ n) if abs(u @ n) > 0.2 else None
        rig_eye = np.mean([L[k] for k in eyes], 0)
        if a.depth == 'rig':
            lam = rig_eye[2] / u[2]; how = 'RIG head depth'
        elif abs(u @ n) > 0.35:
            lam = lam_sag; how = 'sagittal plane'
        else:
            if side_only and a.depth != 'rig':
                return None
            Dt = D / M_PER_TILE
            b = u @ Wp; disc = b * b - (Wp @ Wp - Dt * Dt)
            lam = b - np.sqrt(max(disc, 0)) if r['view'].startswith('front') else b + np.sqrt(max(disc, 0))
            how = f'eye-withers distance {D:.3f} m (median of the side views)'
        XA = lam * u
        dbg = dict(un=float(u @ n), sag_depth=float(lam_sag * u[2]) if lam_sag else None, anchor_depth=float(XA[2]), rig_eye_depth=float(np.mean([L[k][2] for k in eyes])),
                   withers_depth=float(Wp[2]), anchor_withers_m=float(np.linalg.norm(XA - Wp) * M_PER_TILE),
                   rig_eye_withers_m=float(np.linalg.norm(np.mean([L[k] for k in eyes], 0) - Wp) * M_PER_TILE))
        print('DBG', fid[-20:], {k: (round(v, 3) if v is not None else None) for k, v in dbg.items()})
        keys = [k for k in FIT_KEYS if k in A]
        obs = np.array([A[k] for k in keys], float)
        ex_, ey_ = np.cross(u, [0, 1.0, 0]), None
        ex_ /= np.linalg.norm(ex_); ey_ = np.cross(ex_, u)          # image-plane directions at the anchor's depth
        def pts(x):
            R = rodrigues(x[:3]); s = x[3]
            c = XA + x[4] * ex_ + x[5] * ey_
            return {k: c + s * R @ (tpl[k] - anchor_t) for k in tpl}
        def resid(x):
            P = pts(x)
            return (project(K, np.array([P[k] for k in keys])) - obs).ravel()
        # init: the head orientation RIG gave this sighting (eye axis, eye->nose), then yaw / pitch variations
        Lp = {k: np.asarray(v) for k, v in L.items()}
        best = None
        ex = Lp['eye_left'] - Lp['eye_right']; fw = Lp['nose_tip'] - (Lp['eye_left'] + Lp['eye_right']) / 2
        e1 = ex / np.linalg.norm(ex); e3 = np.cross(e1, fw); e3 /= np.linalg.norm(e3); e2 = np.cross(e3, e1)
        tx = tpl['eye_left'] - tpl['eye_right']; tf = tpl['nose_tip'] - (tpl['eye_left'] + tpl['eye_right']) / 2
        t1 = tx / np.linalg.norm(tx); t3 = np.cross(t1, tf); t3 /= np.linalg.norm(t3); t2 = np.cross(t3, t1)
        R0 = np.stack([e1, e2, e3], 1) @ np.stack([t1, t2, t3], 1).T
        from scipy.spatial.transform import Rotation as Rot
        for yaw in (-60, -30, 0, 30, 60):
            for pit in (-30, 0, 30):
                Ri = Rot.from_rotvec(np.radians(yaw) * np.array([0, 1, 0])) * Rot.from_rotvec(np.radians(pit) * np.array([1, 0, 0])) * Rot.from_matrix(R0)
                x0 = np.r_[Ri.as_rotvec(), 1.0, 0, 0]
                sol = least_squares(resid, x0, bounds=([-np.inf] * 3 + [0.4, -0.2, -0.2], [np.inf] * 3 + [2.5, 0.2, 0.2]))
                if best is None or sol.cost < best.cost:
                    best = sol
        P = pts(best.x)
        rms = float(np.sqrt(np.mean(best.fun ** 2)))
        # her points: each annotated ray cut at the fitted head's depth of that point; withers on the body
        real = {}
        for k, p in A.items():
            if k == 'withers':
                uk = ray(p); real[k] = uk * ((c0 @ n) / (uk @ n)) if abs(uk @ n) > 0.2 else uk * (Wp[2] / uk[2])
            elif k in P:
                uk = ray(p); real[k] = uk * (P[k][2] / uk[2])
        realm = {k: v * M_PER_TILE for k, v in real.items()}
        ln = lengths(realm)
        eye_mid = np.mean([real[k] for k in eyes], 0) if all(k in real for k in eyes) else None
        dbg['her_eye_withers_m'] = float(np.linalg.norm(eye_mid - Wp) * M_PER_TILE) if eye_mid is not None else None
        Rf = rodrigues(best.x[:3]); cf = XA + best.x[4] * ex_ + best.x[5] * ey_
        # depth-free shape ratios in the image: her spans over her eye distance, and the fitted model's in the same view
        ratios = {}
        if 'eye_right' in A and 'eye_left' in A:
            pe = np.linalg.norm(np.subtract(A['eye_left'], A['eye_right']))
            Pp = {k: project(K, P[k][None])[0] for k in P}
            me = np.linalg.norm(Pp['eye_left'] - Pp['eye_right'])
            for nm, (k1, k2) in dict(ear_tip_span=('ear_tip_left', 'ear_tip_right'), cheek_width=('cheek_left', 'cheek_right'),
                                     crown_to_chin=('crown', 'chin'), eye_to_nose=('eye_right', 'nose_tip'), nose_to_chin=('nose_tip', 'chin')).items():
                if nm == 'eye_to_nose' and k1 in A and k2 in A:
                    em = (np.asarray(A['eye_left']) + A['eye_right']) / 2; mm = (Pp['eye_left'] + Pp['eye_right']) / 2
                    ratios[nm] = dict(her=float(np.linalg.norm(em - A['nose_tip']) / pe), model=float(np.linalg.norm(mm - Pp['nose_tip']) / me))
                elif k1 in A and k2 in A:
                    ratios[nm] = dict(her=float(np.linalg.norm(np.subtract(A[k1], A[k2])) / pe), model=float(np.linalg.norm(Pp[k1] - Pp[k2]) / me))
        res[fid] = dict(view=r['view'], depth_from=how, debug=dbg, ratios_over_eye_distance=ratios, fit_R=Rf.tolist(), fit_c=cf.tolist(), anchor_tile=anchor_t.tolist(), scale_vs_model=float(best.x[3]), rms_px=rms,
                        lengths_m=ln, n_points=len(keys),
                        fitted_px={k: project(K, P[k][None])[0].tolist() for k in tpl if k in FIT_KEYS or k in A},
                        rig_head_px={k: project(K, Lp[k][None])[0].tolist() for k in FIT_KEYS if k in Lp})
        print('MEAS', fid[-24:], r['view'], how[:14], round(best.x[3], 3), round(rms, 1), {k: round(v, 4) for k, v in ln.items()})
        return res[fid]
    for fid, A in ann.items():
        one(fid, A, side_only=True)
    D = float(np.median([v['debug']['her_eye_withers_m'] for v in res.values() if v['debug'].get('her_eye_withers_m')])) if res else a.eye_withers
    for fid, A in ann.items():
        if fid not in res:
            one(fid, A, D=D)
    # summary: her lengths (median, spread) as fractions of the body
    keys = sorted({k for v in res.values() for k in v['lengths_m']})
    summ = {}
    for k in keys:
        v = np.array([r['lengths_m'][k] for r in res.values() if k in r['lengths_m']])
        summ[k] = dict(n=int(len(v)), median_m=float(np.median(v)), p25_m=float(np.percentile(v, 25)),
                       p75_m=float(np.percentile(v, 75)), min_m=float(v.min()), max_m=float(v.max()),
                       frac_body_length=float(np.median(v) / body_len), frac_shoulder_height=float(np.median(v) / sh_h),
                       model_m=model_len.get(k), model_over_her=(model_len.get(k) / float(np.median(v)) if model_len.get(k) else None))
    sc = np.array([r['scale_vs_model'] for r in res.values()])
    rsum = {}
    for nm in sorted({k for r in res.values() for k in r['ratios_over_eye_distance']}):
        h = np.array([r['ratios_over_eye_distance'][nm]['her'] for r in res.values() if nm in r['ratios_over_eye_distance']])
        m_ = np.array([r['ratios_over_eye_distance'][nm]['model'] for r in res.values() if nm in r['ratios_over_eye_distance']])
        rsum[nm] = dict(n=int(len(h)), her_median=float(np.median(h)), her_p25=float(np.percentile(h, 25)), her_p75=float(np.percentile(h, 75)),
                        model_median=float(np.median(m_)), her_over_model=float(np.median(h / m_)))
    print('RATIOS', json.dumps({k: (v['n'], round(v['her_median'], 2), round(v['her_p25'], 2), round(v['her_p75'], 2), round(v['model_median'], 2), round(v['her_over_model'], 2)) for k, v in rsum.items()}))
    out = dict(model=str(z['src']), body_length_chest_to_rump_m=body_len, shoulder_height_m=sh_h,
               model_lengths_m=model_len, model_points=({k: np.asarray(v).tolist() for k, v in MP.items()}),
               head_scale_vs_model=dict(median=float(np.median(sc)), p25=float(np.percentile(sc, 25)), p75=float(np.percentile(sc, 75)), n=int(len(sc))),
               her=summ, shape_ratios_over_eye_distance=rsum, frames=res)
    Path(a.out).write_text(json.dumps(out, indent=1))
    print('SUMMARY', json.dumps(out['head_scale_vs_model']), json.dumps({k: (round(v['median_m'], 4), round(v['frac_body_length'], 3), v['model_over_her'] and round(v['model_over_her'], 2)) for k, v in summ.items()}))


def overlay(a):
    """Zoomed head overlays: her crop with the model head drawn at the fitted pose, fitted scale (green) and at the
    model's own scale (magenta), her hand landmarks in red."""
    import cv2
    from PIL import Image, ImageDraw, ImageFont
    z = np.load(a.model); M = json.loads(Path(a.meas).read_text()); d = Path(a.dir)
    ann = json.loads(Path(a.ann).read_text())['points']
    V, F, tile = z['V'], z['F'], z['tile']
    hv = (tile == 1) & z['head']
    Fh = F[hv[F].all(1)]
    Vt = V / M_PER_TILE
    font = ImageFont.truetype(FONT, 26)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    tiles = []
    for fid, r in M['frames'].items():
        j = json.loads((d / f'{fid}.json').read_text()); K = np.array(j['K'])
        im = cv2.imread(str(d / f'{fid}.png'))
        R = np.array(r['fit_R']); c = np.array(r['fit_c']); at = np.array(r['anchor_tile']); s = r['scale_vs_model']
        pts = np.array(list(ann[fid].values()), float)
        cx, cy = pts.mean(0); half = max(90, np.ptp(pts, 0).max() * 0.85)
        x0, y0 = int(cx - half), int(cy - half); side = int(2 * half)
        def draw(img, sc, col):
            X = c + sc * (Vt - at) @ R.T
            P = project(K, X)
            m = np.zeros(img.shape[:2], np.uint8)
            for t in Fh:
                cv2.fillConvexPoly(m, P[t].round().astype(np.int32), 255)
            cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            return cs
        big = cv2.copyMakeBorder(im, 400, 400, 400, 400, cv2.BORDER_CONSTANT)
        Z = big[y0 + 400:y0 + 400 + side, x0 + 400:x0 + 400 + side].copy()
        f = a.size / side
        Z = cv2.resize(Z, (a.size, a.size), interpolation=cv2.INTER_CUBIC)
        base = Z.copy()
        hm_ = cv2.imread(str(d / f'{fid}_head.png'), 0)
        if hm_ is not None:
            cs, _ = cv2.findContours((hm_ > 127).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            cs = [((cc.astype(float) - [x0, y0]) * f).astype(np.int32) for cc in cs]
            cv2.drawContours(Z, cs, -1, (255, 255, 0), 2, cv2.LINE_AA)
        for sc, col in ((1.0, (255, 0, 255)), (s, (0, 255, 0))):
            cs = draw(im, sc, col)
            cs = [((cc.astype(float) - [x0, y0]) * f).astype(np.int32) for cc in cs]
            cv2.drawContours(Z, cs, -1, col, 2, cv2.LINE_AA)
        for k, (x, y) in ann[fid].items():
            q = (int((x - x0) * f), int((y - y0) * f))
            cv2.circle(Z, q, 5, (0, 0, 255), -1)
        pan = np.hstack([base, Z])
        img = Image.fromarray(pan[:, :, ::-1]); dr = ImageDraw.Draw(img)
        dr.text((10, 8), f"{fid[-26:]}  {r['view']}", fill=(255, 40, 40), font=font)
        dr.text((a.size + 10, 8), f"v3.2 head refit to her points: green {s:.2f}x, magenta 1.0x", fill=(255, 255, 0), font=font)
        dr.text((a.size + 10, 40), f"cyan: v3.2 head where the RIG pose puts it; red: her points", fill=(255, 255, 0), font=font)
        dr.text((a.size + 10, 72), f"fit rms {r['rms_px']:.0f} crop px; depth: {r['depth_from']}", fill=(255, 255, 0), font=font)
        img.save(out / f'{fid}.jpg', quality=92)
        tiles.append(out / f'{fid}.jpg')
    print('OVERLAY', len(tiles), out)


RIG = Path(__file__).resolve().parents[2] / 'data/out/rig/emma_rig_canonical.npz'


def body_probes(names):
    """Measuring probes in the canonical rest frame: (name, point, direction along the part, bone carrying both,
    kind). kind 'across' = width across the part (the line is the part's normal in the image), 'along' = run along the
    given direction (torso depth / width)."""
    J = np.load(RIG); jn = [str(n) for n in J['names']]; P = {n: J['joints_rig'][i] for i, n in enumerate(jn)}
    pr = []
    for s in ('L', 'R'):
        e, w = P['elbow.' + s], P['wrist.' + s]
        pr.append((f'forearm.{s}', (e + w) / 2, w - e, 'elbow.' + s, 'across'))
        k, h = P['knee.' + s], P['hock.' + s]
        pr.append((f'hock.{s}', h + 0.25 * (k - h), k - h, 'knee.' + s, 'across'))
    for hgt in (0.085, 0.05):
        pr.append((f'legs_at_{int(hgt * 100)}cm', np.array([0.0, -0.30, hgt]), np.array([0, 1.0, 0]), 'spine_03', 'runs'))
    pr.append(('torso_depth', np.array([0.0, 0.03, 0.15]), np.array([0, 0, 1.0]), 'spine_03', 'along'))
    pr.append(('chest_width', np.array([0.0, -0.07, 0.17]), np.array([1.0, 0, 0]), 'chest', 'along'))
    pr.append(('hip_width', np.array([0.0, 0.11, 0.17]), np.array([1.0, 0, 0]), 'pelvis', 'along'))
    return pr


def run_along(mask, p, d, search=25, reach=400):
    """Length (px) of the mask run along unit 2-D direction d through the mask pixel nearest p on that line (|t| <=
    search); also the two end points."""
    H, W = mask.shape
    ts = np.arange(-reach, reach + 1, 0.5)
    q = p[None] + ts[:, None] * d[None]
    ok = (q[:, 0] >= 0) & (q[:, 0] < W) & (q[:, 1] >= 0) & (q[:, 1] < H)
    m = np.zeros(len(ts), bool)
    qi = q[ok].astype(int); m[ok] = mask[qi[:, 1], qi[:, 0]] > 0
    cand = np.flatnonzero(m & (np.abs(ts) <= search))
    if not len(cand):
        return None
    i0 = cand[np.argmin(np.abs(ts[cand]))]
    a = i0
    while a > 0 and m[a - 1]:
        a -= 1
    b = i0
    while b < len(m) - 1 and m[b + 1]:
        b += 1
    if a == 0 or b == len(m) - 1 or (not ok[a]) or (not ok[b]):
        return None                          # runs off the crop: not measurable
    return float(ts[b] - ts[a]), q[a], q[b]


def body(a):
    """Body envelope probes, her vs the model, in every trustworthy RIG frame: her SAM mask and the model's posed
    silhouette measured along the same projected lines (so depth cancels: ratio = her / model)."""
    import cv2
    import torch
    from emma3d.rig.pose import Posed
    P_ = Posed(device='cpu')
    z = np.load(a.model)
    names = [str(n) for n in z['names']]
    probes = body_probes(names)
    rows_ = rows()
    ids = json.loads(Path(a.ids).read_text())
    ids = ids if isinstance(ids, list) else list(ids)
    pts, wts = [], []
    for nm, p, d, bone, kind in probes:
        dn = d / np.linalg.norm(d)
        for q in (p, p + 0.01 * dn, np.array([p[0], p[1], 0.0])):
            pts.append(q); w = np.zeros(len(names)); w[names.index(bone)] = 1; wts.append(w)
    pts = np.array(pts, np.float32); wts = np.array(wts, np.float32)
    V = np.concatenate([z['V'], pts]).astype(np.float32); W = np.concatenate([z['W'], wts]).astype(np.float32)
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    res = {}
    for fid in ids:
        r = rows_[fid]
        c = crop_for(r, a.size)
        K = np.array(c['K'])
        X = P_.vertices(fid, frame='crop', verts=torch.tensor(V), weights=torch.tensor(W))
        n = len(z['V'])
        sil = raster(K, X[:n], z['F'], a.size)
        her = c['mask']
        Q = project(K, X[n:])
        fr = {}
        vis = cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR)
        runs = {}
        for i, (nm, p, d, bone, kind) in enumerate(probes):
            p0, p1, pf = Q[3 * i], Q[3 * i + 1], Q[3 * i + 2]
            dd = p1 - p0; L = np.linalg.norm(dd)
            if L < 1e-6:
                continue
            dd /= L
            line = np.array([-dd[1], dd[0]]) if kind == 'across' else dd
            if kind == 'runs':
                if r['view'] not in ('left', 'right'):
                    continue
                # a floor-parallel line at height p[2] (metres) along her body axis, in the world (tile) frame
                Vw = np.array(r['Vw']); Wc = np.linalg.inv(Vw)
                Xw = (Wc[:3, :3] @ X[:n].T).T + Wc[:3, 3]
                cxy = Xw[:, :2].mean(0)
                ev, evec = np.linalg.eigh(np.cov((Xw[:, :2] - cxy).T)); ax = evec[:, -1]
                hh = p[2] / M_PER_TILE
                A_ = np.r_[cxy - 0.6 / M_PER_TILE * ax, hh]; B_ = np.r_[cxy + 0.6 / M_PER_TILE * ax, hh]
                qa, qb = project(K, np.array([Vw[:3, :3] @ A_ + Vw[:3, 3], Vw[:3, :3] @ B_ + Vw[:3, 3]]))
                p0 = qa; line = (qb - qa) / np.linalg.norm(qb - qa)
                def all_runs(mask):
                    ts = np.arange(0, 900, 0.5)
                    q = p0[None] + ts[:, None] * line[None]
                    ok = (q[:, 0] >= 0) & (q[:, 0] < mask.shape[1]) & (q[:, 1] >= 0) & (q[:, 1] < mask.shape[0])
                    m = np.zeros(len(ts), bool); qi = q[ok].astype(int); m[ok] = mask[qi[:, 1], qi[:, 0]] > 0
                    d_ = np.diff(np.r_[0, m.astype(int), 0]); st = np.flatnonzero(d_ == 1); en = np.flatnonzero(d_ == -1)
                    return [(float(ts[b - 1] - ts[a_]), q[a_], q[b - 1]) for a_, b in zip(st, en) if b - a_ > 2]
                runs_m, runs_h = all_runs(sil), all_runs(her)
                fr[nm] = dict(_m=runs_m, _h=runs_h)
                continue
            if kind == 'along' and nm.endswith('width') and abs(line[0]) < 0.6:
                continue                             # widths only where the camera sees across her (front / rear)
            if nm == 'torso_depth' and abs(line[1]) < 0.8:
                continue
            if kind == 'across' and nm.startswith(('forearm', 'hock')) and r['view'] not in ('left', 'right'):
                continue                             # leg widths from side views (front-back thickness)
            m_ = run_along(sil, p0, line); h_ = run_along(her, p0, line)
            if m_ is None or h_ is None:
                continue
            e = dict(model_px=m_[0], her_px=h_[0], ratio=h_[0] / m_[0],
                     offset_px=float(np.linalg.norm((m_[1] + m_[2]) / 2 - (h_[1] + h_[2]) / 2)))
            runs[nm] = (m_, h_)
            if nm == 'torso_depth':
                # visible leg below the belly: floor point under the probe to the bottom end of each run
                bot = lambda run: run[2] if run[2][1] > run[1][1] else run[1]
                e['leg_below_belly_model_px'] = float(np.linalg.norm(bot(m_) - pf))
                e['leg_below_belly_her_px'] = float(np.linalg.norm(bot(h_) - pf))
                e['leg_ratio'] = e['leg_below_belly_her_px'] / max(e['leg_below_belly_model_px'], 1e-6)
            fr[nm] = e
        td = fr.get('torso_depth')
        for nm in [k for k in fr if k.startswith('legs_at')]:
            rm_, rh_ = fr[nm].pop('_m'), fr[nm].pop('_h')
            if td is None:
                del fr[nm]; continue
            lm = [x for x in rm_ if x[0] < 0.45 * td['model_px']]; lh = [x for x in rh_ if x[0] < 0.45 * td['her_px']]
            if not lm or not lh:
                del fr[nm]; continue
            fr[nm] = dict(model_px=float(np.median([x[0] for x in lm])), her_px=float(np.median([x[0] for x in lh])),
                          n_model=len(lm), n_her=len(lh))
            fr[nm]['ratio'] = fr[nm]['her_px'] / fr[nm]['model_px']
            for x in lm:
                cv2.line(vis, tuple(x[1].astype(int)), tuple(x[2].astype(int)), (0, 255, 255), 3)
            for x in lh:
                cv2.line(vis, tuple((x[1] + [0, 4]).astype(int)), tuple((x[2] + [0, 4]).astype(int)), (0, 0, 255), 3)
        for nm in list(fr):
            if not nm.startswith(('forearm', 'hock')):
                continue
            e = fr[nm]
            # a leg probe is kept only if both runs stay on a leg (shorter than half the torso depth) and her run sits
            # on the model's (her leg where the pose put the model's)
            if td is None or e['model_px'] > 0.5 * td['model_px'] or e['her_px'] > 0.5 * td['her_px'] or e['offset_px'] > 0.5 * e['model_px']:
                del fr[nm]; runs.pop(nm, None)
        for nm, (m_, h_) in runs.items():
            for run, col in ((m_, (0, 255, 255)), (h_, (0, 0, 255))):
                cv2.line(vis, tuple(run[1].astype(int)), tuple(run[2].astype(int)), col, 2)
        cs, _ = cv2.findContours((sil > 0).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(vis, cs, -1, (0, 255, 255), 1)
        cs, _ = cv2.findContours((her > 0).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(vis, cs, -1, (0, 0, 255), 1)
        cv2.putText(vis, f"{fid[-24:]} {r['view']}  yellow: v4 model, red: her mask", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
        cv2.imwrite(str(out / f'{fid}.jpg'), vis)
        sb, hb = sil > 0, her > 0
        res[fid] = dict(view=r['view'], probes=fr, iou=float((sb & hb).sum() / max((sb | hb).sum(), 1)))
    summ = {}
    for nm in [p[0] for p in probes] + ['leg_below_belly']:
        key = 'leg_ratio' if nm == 'leg_below_belly' else 'ratio'
        src = 'torso_depth' if nm == 'leg_below_belly' else nm
        v = np.array([f['probes'][src][key] for f in res.values() if src in f['probes'] and key in f['probes'][src]])
        if len(v):
            summ[nm] = dict(n=int(len(v)), median=float(np.median(v)), p25=float(np.percentile(v, 25)), p75=float(np.percentile(v, 75)))
    iv = np.array([f['iou'] for f in res.values()])
    summ['silhouette_iou'] = dict(n=int(len(iv)), median=float(np.median(iv)), p25=float(np.percentile(iv, 25)), p75=float(np.percentile(iv, 75)))
    (out / 'body_probes.json').write_text(json.dumps(dict(model=a.model, summary=summ, frames=res), indent=1))
    print('BODY', json.dumps({k: (v['n'], round(v['median'], 3), round(v['p25'], 3), round(v['p75'], 3)) for k, v in summ.items()}))


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    ap = argparse.ArgumentParser()
    sp = ap.add_subparsers(dest='cmd', required=True)
    e = sp.add_parser('export'); e.add_argument('--blend', required=True); e.add_argument('--out', required=True)
    e.add_argument('--vmap', default=None)
    e.add_argument('--placement', default=str(ROOT / 'data/out/asset/head_placement.json'), help="head_placement-style JSON, or 'none'")
    p = sp.add_parser('prep'); p.add_argument('--model', required=True); p.add_argument('--ids', required=True)
    p.add_argument('--out', required=True); p.add_argument('--size', type=int, default=1024)
    m = sp.add_parser('measure'); m.add_argument('--model', required=True); m.add_argument('--dir', required=True)
    m.add_argument('--ann', required=True); m.add_argument('--out', required=True)
    b = sp.add_parser('body'); b.add_argument('--model', required=True); b.add_argument('--ids', required=True)
    b.add_argument('--out', required=True); b.add_argument('--size', type=int, default=768)
    o = sp.add_parser('overlay'); o.add_argument('--model', required=True); o.add_argument('--dir', required=True)
    o.add_argument('--meas', required=True); o.add_argument('--ann', required=True); o.add_argument('--out', required=True)
    o.add_argument('--size', type=int, default=900)
    m.add_argument('--depth', choices=('rig', 'sagittal'), default='rig')
    m.add_argument('--eye-withers', type=float, default=0.10, help='eye-mid to withers distance (m) for frames seen head-on')
    z = sp.add_parser('zoom'); z.add_argument('--dir', required=True); z.add_argument('--centres', required=True)
    z.add_argument('--half', type=int, default=170); z.add_argument('--step', type=int, default=10)
    a = ap.parse_args(argv)
    {'export': export, 'prep': prep, 'zoom': zoom, 'measure': lambda a: measure(a), 'overlay': lambda a: overlay(a), 'body': lambda a: body(a)}[a.cmd](a)


if __name__ == '__main__':
    main()
