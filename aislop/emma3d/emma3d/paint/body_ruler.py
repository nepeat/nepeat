"""Her head as a ruler for her body: gallery photos where head and body are at a similar distance, measured in eye
distances (IOD) through a head camera solved on the multi-view-fitted head, then the same quantities on the rig.

  env/run base python -m emma3d.paint.body_ruler                 # picks -> body_ruler.json / .md + review/ruler/*.jpg

Scale: per photo, a scaled-orthographic camera (rotation, px/mm, shift) is solved from the hand-picked head landmarks
(eyes, nose, chin; ear tips at low weight, they move) against the same landmarks on the fitted head
(data/out/paint/head2/fit_full2/landmarks_fit.json, fit frame, interocular 41.3 mm). 1 IOD = the fitted head's eye
distance; millimetres are given at 41.7 mm per IOD (the v3.2 eye distance the head frame was scaled to). Where the
photo also has a full perspective camera from emma3d.paint.mv_fit, its px/mm at the head (f / depth) is shown beside the
orthographic one as a check.
Body points are hand picks in native photo pixels (data/out/paint/head2/ruler/picks.json); heights are measured square
to the picked support line; widths are the distance between two picked edge points. Each number carries the limits
written beside it in the picks (perspective, pose, fur hiding the point).
Model: the v4.4 rig in its 'stand' pose (emma3d/paint/ruler_model_export.py -> ruler/model_stand_v44.npz), bare
envelope, measured on its own side (from her right) and front projections in its own IOD (eye-ball centre distance).
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation

from .mv_measure import H2, ROOT

RU = H2 / 'ruler'
OUTR = H2 / 'review' / 'ruler'
IOD_MM = 41.7
LM_W = dict(eye_right=1.0, eye_left=1.0, nose_tip=1.0, chin=0.5, ear_tip_right=0.25, ear_tip_left=0.25)
QUANT = ['body_length', 'rump_to_foreleg', 'depth_mid', 'depth_chest', 'height_withers', 'height_back', 'foreleg_width_side',
         'foreleg_width_front', 'paw_width_front', 'paw_length_side', 'hock_width_side', 'foreleg_visible_length',
         'eye_to_withers', 'tail_length', 'plume_diameter']
LABEL = dict(body_length='body length, point of chest to rump', rump_to_foreleg='rump to the front of the foreleg (along the ground)', depth_mid='torso depth at mid-belly (with fringe)',
             depth_chest='torso depth at the chest (behind the elbow)', height_withers='height at withers',
             height_back='height at mid-back', foreleg_width_side='foreleg width at mid-forearm, side view',
             foreleg_width_front='foreleg width at mid-forearm, front view', paw_width_front='front paw width, front view',
             paw_length_side='front paw length, side view', hock_width_side='hind leg width at the hock, side view',
             foreleg_visible_length='visible foreleg below the chest fringe', eye_to_withers='eye midpoint to withers',
             tail_length='tail length (along the tail, to the fur tip)', plume_diameter='tail plume diameter (widest)')


def head_model():
    L = json.loads((H2 / 'fit_full2' / 'landmarks_fit.json').read_text())['landmarks']
    L = {k: np.array(v) * 1000.0 for k, v in L.items()}                 # mm, fit frame (z up, nose -y)
    return L, float(np.linalg.norm(L['eye_left'] - L['eye_right']))


def solve_head(picks, Lm, az0):
    ks = [k for k in LM_W if k in picks and k in Lm]
    X = np.array([Lm[k] for k in ks]); x = np.array([picks[k] for k in ks], float); w = np.array([LM_W[k] for k in ks])
    Xc = X - X.mean(0)

    def res(p):
        Rm = Rotation.from_rotvec(p[:3]).as_matrix(); s = math.exp(p[3])
        q = (Xc @ Rm.T)[:, :2] * s + p[4:6]
        return ((q - x) * np.sqrt(w)[:, None]).ravel()
    best = None
    for az in (az0 - 30, az0, az0 + 30):
        for el in (-20, 0, 20):
            for roll in (-20, 0, 20):
                # camera looking along +y_cam: image x = cam right, image y = down
                Rc = Rotation.from_euler('xyz', [-90 - el, 0, 0], degrees=True) * Rotation.from_euler('z', -az, degrees=True)
                Rc = Rotation.from_euler('z', roll, degrees=True) * Rc
                p0 = np.r_[Rc.as_rotvec(), math.log(np.ptp(x[:, 0]) / max(np.ptp(Xc[:, 0]), 1) + 1e-3), x.mean(0)]
                r = least_squares(res, p0)
                if best is None or r.cost < best.cost:
                    best = r
    p = best.x; Rm = Rotation.from_rotvec(p[:3]).as_matrix()
    fwd = Rm[2]                                                         # model direction pointing away from camera
    az = math.degrees(math.atan2(fwd[0], fwd[1])); el = math.degrees(math.asin(np.clip(-fwd[2], -1, 1)))
    rms = float(np.sqrt((best.fun ** 2).sum() / w.sum()))
    return dict(px_per_mm=math.exp(p[3]), rms_px=rms, az_el=[az, el], keys=ks, R=Rm, t=p[4:6], Xmean=X.mean(0))


def solve_scale(picks, Lm, az0):
    """Head solve with all landmarks and with each ear tip left out (ears move): median px/mm, relative spread."""
    full = solve_head(picks, Lm, az0)
    vals = [full['px_per_mm']]
    for e in ('ear_tip_right', 'ear_tip_left'):
        if e in picks and sum(k in picks for k in LM_W) > 4:
            vals.append(solve_head({k: v for k, v in picks.items() if k != e}, Lm, az0)['px_per_mm'])
    med = float(np.median(vals))
    full['px_per_mm_all'] = full['px_per_mm']; full['px_per_mm'] = med
    full['scale_unc'] = max(0.03, (max(vals) - min(vals)) / 2 / med); full['scale_vals'] = vals
    return full


def persp_ppmm(photo_id):
    """px/mm at the head from the full perspective camera of the multi-view fit, if the photo has one."""
    from .mv_measure import cam_from
    cams = json.loads((H2 / 'fit_full2' / 'cameras_fit.json').read_text())
    for vn, c in cams.items():
        if vn.split('__', 1)[1] == photo_id:
            W, H = c['image_wh']; Rm, t, f, _ = cam_from(c['params_rotvec_t_logf'], W, H)
            L, _ = head_model(); ctr = np.mean([L[k] for k in ('eye_left', 'eye_right', 'nose_tip')], 0) / 1000.0
            z = (Rm @ ctr + t)[2]
            return float(f / z / 1000.0)
    return None


def d2(a, b):
    return float(np.hypot(*(np.asarray(a, float) - np.asarray(b, float))))


def height(p, g0, g1):
    g0, g1, p = (np.asarray(v, float) for v in (g0, g1, p))
    u = (g1 - g0) / np.linalg.norm(g1 - g0); n = np.array([u[1], -u[0]])
    if n[1] > 0:
        n = -n                                                          # up in the image
    return float((p - g0) @ n)


def polyline_len(pts):
    pts = np.asarray(pts, float)
    return float(np.linalg.norm(np.diff(pts, axis=0), axis=1).sum())


def photo_measures(P):
    """px values for the quantities this photo shows."""
    m = {}
    g = P.get('ground')
    if 'chest_pt' in P and 'rump_pt' in P:
        m['body_length'] = d2(P['chest_pt'], P['rump_pt'])
    for k, (a, b) in dict(depth_mid=('mid_top', 'mid_bottom'), depth_chest=('chest_top', 'chest_bottom'),
                          foreleg_width_side=('foreleg_a', 'foreleg_b'), foreleg_width_front=('forelegF_a', 'forelegF_b'),
                          paw_width_front=('pawF_a', 'pawF_b'), paw_length_side=('paw_a', 'paw_b'),
                          hock_width_side=('hock_a', 'hock_b'), plume_diameter=('plume_a', 'plume_b')).items():
        if a in P and b in P:
            m[k] = d2(P[a], P[b])
    for k, pairs in P.get('extra', {}).items():                       # more samples of a width in the same photo: averaged
        vals = [d2(a, b) for a, b in pairs] + ([m[k]] if k in m else [])
        m[k] = float(np.mean(vals))
    if g:
        if 'withers' in P:
            m['height_withers'] = height(P['withers'], *g)
        if 'back_mid' in P:
            m['height_back'] = height(P['back_mid'], *g)
        if 'leg_top' in P:
            m['foreleg_visible_length'] = height(P['leg_top'], *g)
    if g and 'rump_pt' in P and 'foreleg_front' in P:
        g0, g1 = np.array(g[0], float), np.array(g[1], float); u = (g1 - g0) / np.linalg.norm(g1 - g0)
        m['rump_to_foreleg'] = abs(float((np.array(P['foreleg_front'], float) - np.array(P['rump_pt'], float)) @ u))
    if 'withers' in P and 'eye_right' in P['head'] and 'eye_left' in P['head']:
        em = (np.array(P['head']['eye_right']) + np.array(P['head']['eye_left'])) / 2
        m['eye_to_withers'] = d2(em, P['withers'])
    if 'tail' in P:
        m['tail_length'] = polyline_len(P['tail'])
    return m


# ---------------------------------------------------------------- model
TORSO = ('root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'chest', 'shoulder.L', 'shoulder.R', 'hip.L',
         'hip.R', 'neck')


def model_measures(npz):
    d = np.load(npz)
    V, dom, groups = d['V'] * 1000.0, d['dom'], list(d['groups'])
    gid = {n: i for i, n in enumerate(groups)}
    bh = {n: h * 1000.0 for n, h in zip(d['bone_names'], d['bone_head'])}
    ec = d['eyes'] * 1000.0
    nose = V[int(d['nose_id'])] if 'nose_id' in d.files else None
    apex = ec
    if 'eye_verts' in d.files and nose is not None:
        fwd = nose - ec.mean(0); fwd /= np.linalg.norm(fwd)
        EV = d['eye_verts'] * 1000.0; side = d['eye_side']
        apex = np.array([EV[side == i][np.argmax(EV[side == i] @ fwd)] for i in (0, 1)])
    iod = float(np.linalg.norm(apex[0] - apex[1]))                     # corneal apex distance: what a photo's eye picks measure
    iod_centres = float(np.linalg.norm(ec[0] - ec[1]))
    inset = lambda names: np.isin(dom, [gid[n] for n in names if n in gid])
    floor = V[:, 2].min()
    DISTAL = ('wrist.L', 'wrist.R', 'front_paw.L', 'front_paw.R', 'hock.L', 'hock.R', 'hind_paw.L', 'hind_paw.R')
    xmid = float(np.median(V[inset(('spine_02', 'spine_03', 'spine_04', 'chest')), 0]))
    # the body's midline strip (|x - mid| < 15 mm), no head, lower legs or tail: chest and belly skin near the elbow is
    # weighted to the elbow bones, so the strip is chosen by position, not by bone
    body = V[~inset(('head', 'jaw', 'ear.L', 'ear.R') + DISTAL + tuple(f'tail_{i:02d}' for i in range(1, 8)))]
    keep = ~inset(('head', 'jaw', 'ear.L', 'ear.R') + DISTAL + tuple(f'tail_{i:02d}' for i in range(1, 8)))
    # forearms and shanks out by height: below the elbow / stifle joint minus 30 mm the elbow and knee bones carry leg, above
    # it they also carry the chest floor and the flank
    keep &= ~(inset(('elbow.L', 'elbow.R')) & (V[:, 2] < bh['elbow.R'][2] - 30))
    keep &= ~(inset(('knee.L', 'knee.R')) & (V[:, 2] < bh['knee.R'][2] - 30))
    body = V[keep]
    strip = body[(np.abs(body[:, 0] - xmid) < 15) & (body[:, 2] > floor + 25)]

    def vslice(P, y, h=3.0):
        s = P[np.abs(P[:, 1] - y) < h]
        return s[np.argmax(s[:, 2])], s[np.argmin(s[:, 2])]

    def cross(axis_a, axis_b, z, names, r=28.0):
        t = (z - axis_a[2]) / (axis_b[2] - axis_a[2]); c = axis_a + t * (axis_b - axis_a)
        s = V[inset(names) & (np.abs(V[:, 2] - z) < 2.5)]
        return s[np.hypot(s[:, 0] - c[0], s[:, 1] - c[1]) < r]
    m, pts = {}, {}
    # withers first: the point-of-chest height is set from it
    yw = bh['shoulder.R'][1]
    wt, _ = vslice(strip, yw, 6.0); m['height_withers'] = float(wt[2] - floor); pts['height_withers'] = (wt, np.r_[wt[:2], floor])
    rear = V[inset(('root', 'pelvis', 'hip.L', 'hip.R', 'spine_01'))]
    rump_pt = rear[np.argmax(rear[:, 1])]
    # point of chest: the front of the midline strip at 0.45 x withers height (where it sits in her side photos); in this
    # pose the throat slopes straight into the chest, so this lands on the lower throat
    zc = floor + 0.45 * m['height_withers']
    band = strip[np.abs(strip[:, 2] - zc) < 4]
    chest_pt = band[np.argmin(band[:, 1])]
    m['body_length'] = float(np.hypot(*(chest_pt - rump_pt)[1:])); pts['body_length'] = (chest_pt, rump_pt)
    ymid = (chest_pt[1] + rump_pt[1]) / 2
    top, bot = vslice(strip, ymid); m['depth_mid'] = float(top[2] - bot[2]); pts['depth_mid'] = (top, bot)
    yel = bh['elbow.R'][1] + 45.0                                       # behind the elbow, clear of the forelegs
    top, bot = vslice(strip, yel); m['depth_chest'] = float(top[2] - bot[2]); pts['depth_chest'] = (top, bot)
    bt, _ = vslice(strip, ymid); m['height_back'] = float(bt[2] - floor); pts['height_back'] = (bt, np.r_[bt[:2], floor])
    zf = (bh['elbow.R'][2] + bh['wrist.R'][2]) / 2
    leg = cross(bh['elbow.R'], bh['wrist.R'], zf, ('elbow.R', 'wrist.R'))
    m['foreleg_width_side'] = float(np.ptp(leg[:, 1])); m['foreleg_width_front'] = float(np.ptp(leg[:, 0]))
    pts['foreleg_width_side'] = (leg[np.argmin(leg[:, 1])], leg[np.argmax(leg[:, 1])])
    pts['foreleg_width_front'] = (leg[np.argmin(leg[:, 0])], leg[np.argmax(leg[:, 0])])
    lf = leg[np.argmin(leg[:, 1])]
    m['rump_to_foreleg'] = float(rump_pt[1] - lf[1]); pts['rump_to_foreleg'] = (np.r_[rump_pt[0], rump_pt[1], lf[2]], lf)
    paw = V[inset(('front_paw.R',))]
    m['paw_width_front'] = float(np.ptp(paw[:, 0])); m['paw_length_side'] = float(np.ptp(paw[:, 1]))
    pts['paw_length_side'] = (paw[np.argmin(paw[:, 1])], paw[np.argmax(paw[:, 1])])
    pts['paw_width_front'] = (paw[np.argmin(paw[:, 0])], paw[np.argmax(paw[:, 0])])
    zh = bh['hock.R'][2] - 5.0                                          # just below the point of hock
    hk = cross(bh['hock.R'], bh['hind_paw.R'], zh, ('hock.R', 'knee.R', 'hind_paw.R'))
    m['hock_width_side'] = float(np.ptp(hk[:, 1])); pts['hock_width_side'] = (hk[np.argmin(hk[:, 1])], hk[np.argmax(hk[:, 1])])
    # where the foreleg leaves the chest: the lowest midline point between the point of chest and just behind the elbow
    cb = strip[(strip[:, 1] > chest_pt[1]) & (strip[:, 1] < yel)]
    lt = cb[np.argmin(cb[:, 2])]; m['foreleg_visible_length'] = float(lt[2] - floor)
    pts['foreleg_visible_length'] = (lt, np.r_[lt[:2], floor])
    em = apex.mean(0)
    m['eye_to_withers'] = float(np.hypot(*(em - wt)[1:])); pts['eye_to_withers'] = (em, wt)
    chain = [bh[f'tail_{i:02d}'] for i in range(1, 8)]
    tv = V[inset(tuple(f'tail_{i:02d}' for i in range(1, 8)))]
    far = np.linalg.norm(tv - chain[-1], axis=1) * ((tv - chain[-1]) @ (chain[-1] - chain[-2]) > 0)
    tip = tv[np.argmax(far)]
    ch = np.array(chain + [tip]); m['tail_length'] = float(np.linalg.norm(np.diff(ch[:, 1:], axis=0), axis=1).sum())
    pts['tail_length'] = tuple(ch)
    best, bp = 0.0, None
    for i in range(2, 8):
        s = V[inset((f'tail_{i:02d}',))]
        if len(s) < 20:
            continue
        a, b = bh[f'tail_{i:02d}'], (bh[f'tail_{i + 1:02d}'] if i < 7 else tip)
        u = (b - a)[1:] / (np.linalg.norm((b - a)[1:]) + 1e-9); n = np.array([-u[1], u[0]])
        r = (s[:, 1:] - a[1:]) @ n
        dia = float(np.percentile(r, 98) - np.percentile(r, 2))
        if dia > best:
            c = s.mean(0); best = dia
            bp = (np.r_[c[0], c[1:] + n * (np.percentile(r, 98) - (c[1:] - a[1:]) @ n)], np.r_[c[0], c[1:] + n * (np.percentile(r, 2) - (c[1:] - a[1:]) @ n)])
    m['plume_diameter'] = best; pts['plume_diameter'] = bp
    pts['_eye_mid'] = (em,); pts['_chest_pt'] = (chest_pt,)
    return dict(iod_mm=iod, iod_centres_mm=iod_centres, mm=m, iod={k: v / iod for k, v in m.items()}, pts=pts, V=V, F=d['F'], dom=dom,
                gid=gid, floor=floor)


def view_basis(az, el):
    a, e = math.radians(az), math.radians(el)
    d = np.array([-math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)])   # subject -> camera
    f = -d; r = np.cross(f, [0, 0, 1.0]); r /= np.linalg.norm(r); u = np.cross(r, f)
    return f, r, u


def model_image(M, az, el, px_per_mm, anchor_model, anchor_px, size=1100):
    """Orthographic render of the model at the photo's ruler scale: anchor_model (3D, mm) lands on anchor_px."""
    V, F = M['V'], M['F']
    f, r, u = view_basis(az, el)
    a = np.array([anchor_model @ r, -(anchor_model @ u)])
    q = (np.stack([V @ r, -(V @ u)], 1) - a) * px_per_mm + anchor_px
    P = lambda p: tuple(int(v) for v in (np.array([p @ r, -(p @ u)]) - a) * px_per_mm + anchor_px)
    img = np.full((size, size, 3), 45, np.uint8); mask = np.zeros((size, size), np.uint8)
    depth = V[F].mean(1) @ f
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]); n /= np.linalg.norm(n, axis=1, keepdims=True) + 1e-12
    shade = np.clip(-(n @ f), 0, 1) * 0.65 + 0.3
    qi = np.round(q).astype(np.int32)
    for k in np.argsort(-depth):
        c = int(215 * shade[k]); tri = qi[F[k]]
        cv2.fillConvexPoly(img, tri, (c, c, c)); cv2.fillConvexPoly(mask, tri, 255)
    return img, mask, P


def main():
    picks = json.loads((RU / 'picks.json').read_text())
    Lm, iod_fit = head_model()
    M = model_measures(RU / 'model_stand_v44.npz')
    OUTR.mkdir(parents=True, exist_ok=True)
    rows, per = {q: [] for q in QUANT}, {}
    for pid, P in picks['photos'].items():
        hs = solve_scale(P['head'], Lm, P.get('az_label', 0))
        ppmm_p = persp_ppmm(pid)
        px_iod = hs['px_per_mm'] * iod_fit
        meas = photo_measures(P)
        res = {}
        for k, v in meas.items():
            res[k] = dict(px=round(v, 1), iod=round(v / px_iod, 3), mm=round(v / px_iod * IOD_MM, 1),
                          limits=P.get('limits', {}).get(k, ''), unc=round(float(np.hypot(P.get('unc', {}).get(k, 0.1), hs['scale_unc'])), 3))
            rows[k].append((pid, v / px_iod, res[k]['unc']))
        per[pid] = dict(label=P.get('label', ''), scale=dict(px_per_mm_ortho=round(hs['px_per_mm'], 4), px_per_iod=round(px_iod, 2),
                        head_rms_px=round(hs['rms_px'], 2), scale_unc=round(hs['scale_unc'], 3), px_per_mm_solves=[round(v, 4) for v in hs['scale_vals']], head_az_el=[round(a, 1) for a in hs['az_el']], landmarks=hs['keys'],
                        px_per_mm_perspective_fit=None if ppmm_p is None else round(ppmm_p, 4)),
                        scale_note=P.get('scale_note', ''), measures=res)
        sheet(pid, P, hs, px_iod, res, M)
        print(pid, json.dumps(per[pid]['scale']), {k: v['iod'] for k, v in res.items()}, flush=True)
    summ = {}
    for q in QUANT:
        if not rows[q]:
            continue
        v = np.array([r[1] for r in rows[q]]); u = np.array([r[2] for r in rows[q]])
        w = 1 / np.maximum(u, 0.03) ** 2
        mean = float((v * w).sum() / w.sum())
        sd = float(np.sqrt(((v - mean) ** 2 * w).sum() / w.sum())) if len(v) > 1 else float(u[0] * v[0])
        unc = max(sd, float(np.sqrt(1 / w.sum())) * mean)
        mi = M['iod'][q]
        summ[q] = dict(her_iod=round(mean, 3), her_mm=round(mean * IOD_MM, 1), spread_iod=round(sd, 3), uncertainty_iod=round(unc, 3),
                       n=len(v), photos=[r[0] for r in rows[q]], model_iod=round(mi, 3), model_mm=round(M['mm'][q], 1),
                       model_over_her=round(mi / mean, 3), model_over_her_range=[round(mi / (mean + unc), 3), round(mi / max(mean - unc, 1e-3), 3)])
    out = dict(iod_mm_used=IOD_MM, iod_fit_frame_mm=round(iod_fit, 2), model=dict(npz=str(RU / 'model_stand_v44.npz'), pose='stand',
               iod_mm=round(M['iod_mm'], 2), mm={k: round(v, 1) for k, v in M['mm'].items()}),
               photos=per, summary=summ, findings=picks.get('findings', []), notes=picks.get('notes', []))
    (H2 / 'body_ruler.json').write_text(json.dumps(out, indent=1))
    write_md(out)


def write_md(out):
    L = ['# Body ruler: her head as the scale for her body', '',
         f"1 IOD = the fitted head's eye distance; mm at {out['iod_mm_used']} mm per IOD (the head frame's eye distance; the "
         "head as placed on the body is 39.75 mm, multiply by 0.953 for that). Model: v4.4 rig, 'stand', bare envelope, "
         f"measured in its own IOD ({out['model']['iod_mm']} mm between the corneal apexes, the same points a photo's eye picks mark). "
         "The envelope is meant to be her furred outline (groom_v4 shrinks it and fills it with strands), so model / her compares like "
         "with like; guard hairs that stand past the envelope are not counted. Uncertainty per photo = pick uncertainty and head-scale "
         "spread in quadrature; the summary is the inverse-variance mean, its uncertainty the larger of the photo spread and the "
         "propagated error. Sheets: review/ruler/<photo>.jpg (photo with picks and the model silhouette at the same ruler scale | the "
         "model at that scale with the same quantities drawn).", '',
         '| quantity | her (IOD) | her (mm) | uncertainty (IOD) | photos | model (IOD) | model / her (range) |', '|---|---|---|---|---|---|---|']
    for q, s in out['summary'].items():
        L.append(f"| {LABEL[q]} | {s['her_iod']:.2f} | {s['her_mm']:.0f} | +-{s['uncertainty_iod']:.2f} | {s['n']} | {s['model_iod']:.2f} | "
                 f"**{s['model_over_her']:.2f}** ({s['model_over_her_range'][0]:.2f}-{s['model_over_her_range'][1]:.2f}) |")
    if out.get('findings'):
        L += ['', '## What the numbers say', ''] + [f'- {n}' for n in out['findings']]
    L += ['', '## Per photo', '']
    for pid, p in out['photos'].items():
        sc = p['scale']
        L += [f"### {pid} ({p['label']})", '',
              f"Head camera: {sc['px_per_iod']} px per IOD (orthographic {sc['px_per_mm_ortho']} px/mm"
              + (f"; perspective multi-view fit {sc['px_per_mm_perspective_fit']} px/mm" if sc['px_per_mm_perspective_fit'] else '')
              + f"), head az/el {sc['head_az_el']}, landmark rms {sc['head_rms_px']} px on {', '.join(sc['landmarks'])}. {p['scale_note']}", '',
              '| quantity | px | IOD | mm | uncertainty | limited by |', '|---|---|---|---|---|---|']
        for k, v in p['measures'].items():
            L.append(f"| {LABEL[k]} | {v['px']} | {v['iod']:.2f} | {v['mm']:.0f} | +-{100 * v['unc']:.0f} % | {v['limits']} |")
        L.append('')
    L += ['## Notes', ''] + [f'- {n}' for n in out['notes']]
    (H2 / 'body_ruler.md').write_text('\n'.join(L) + '\n')


PAIRS = dict(body_length=('chest_pt', 'rump_pt'), rump_to_foreleg=('rump_pt', 'foreleg_front'), depth_mid=('mid_top', 'mid_bottom'), depth_chest=('chest_top', 'chest_bottom'),
             foreleg_width_side=('foreleg_a', 'foreleg_b'), foreleg_width_front=('forelegF_a', 'forelegF_b'),
             paw_width_front=('pawF_a', 'pawF_b'), paw_length_side=('paw_a', 'paw_b'), hock_width_side=('hock_a', 'hock_b'),
             plume_diameter=('plume_a', 'plume_b'))
COL = dict(body_length=(0, 255, 255), depth_mid=(255, 128, 0), depth_chest=(255, 0, 255), foreleg_width_side=(0, 255, 0),
           foreleg_width_front=(0, 255, 0), paw_width_front=(0, 200, 255), paw_length_side=(0, 200, 255), hock_width_side=(255, 255, 0),
           plume_diameter=(128, 128, 255), height_withers=(0, 128, 255), height_back=(0, 180, 120), foreleg_visible_length=(200, 100, 255),
           eye_to_withers=(255, 255, 255), tail_length=(80, 80, 255), rump_to_foreleg=(160, 160, 255))


def sheet(pid, P, hs, px_iod, res, M):
    idx = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()}
    img = cv2.imread(idx[pid]['source_image'])
    pts = [np.array(v, float) for k, v in P.items() if k not in ('head', 'tail', 'ground') and isinstance(v, list) and len(v) == 2
           and not isinstance(v[0], list)]
    pts += [np.array(v, float) for v in P['head'].values()] + [np.array(v, float) for v in P.get('tail', [])]
    if P.get('ground') and 'withers' in P:
        g0, g1 = np.array(P['ground'][0], float), np.array(P['ground'][1], float)
        pts.append(np.array([P['withers'][0], g0[1] + (g1[1] - g0[1]) * (P['withers'][0] - g0[0]) / (g1[0] - g0[0]) + 15]))
    pts += [np.array(p, float) for pairs in P.get('extra', {}).values() for pr in pairs for p in pr]
    mb = idx[pid].get('mask_box_xyxy')
    if mb:
        pts += [np.array(mb[:2], float), np.array(mb[2:], float)]
    pts = np.array(pts); lo, hi = pts.min(0), pts.max(0); c = (lo + hi) / 2; half = max(hi - lo) * 0.58
    box = [c[0] - half, c[1] - half]; S = 1100 / (2 * half)
    Mx = np.float32([[S, 0, -box[0] * S], [0, S, -box[1] * S]])
    ph = cv2.warpAffine(img, Mx, (1100, 1100), flags=cv2.INTER_CUBIC, borderValue=(30, 30, 30))
    T = lambda p: (int((p[0] - box[0]) * S), int((p[1] - box[1]) * S))
    an = ph.copy()
    for k, (a, b) in PAIRS.items():
        if a in P and b in P:
            cv2.line(an, T(P[a]), T(P[b]), COL[k], 2); cv2.circle(an, T(P[a]), 4, COL[k], -1); cv2.circle(an, T(P[b]), 4, COL[k], -1)
    g = P.get('ground')
    if g:
        g0, g1 = np.array(g[0], float), np.array(g[1], float); u = (g1 - g0) / np.linalg.norm(g1 - g0)
        cv2.line(an, T(g0 - 400 * u), T(g1 + 400 * u), (0, 0, 255), 1)
        n = np.array([u[1], -u[0]]); n = -n if n[1] > 0 else n
        for k, key in (('height_withers', 'withers'), ('height_back', 'back_mid'), ('foreleg_visible_length', 'leg_top')):
            if key in P:
                p = np.array(P[key], float); hgt = (p - g0) @ n
                cv2.line(an, T(p), T(p - hgt * n), COL[k], 2); cv2.circle(an, T(p), 5, COL[k], -1)
    for k, pairs in P.get('extra', {}).items():
        for a, b in pairs:
            cv2.line(an, T(a), T(b), COL[k], 2); cv2.circle(an, T(a), 4, COL[k], -1); cv2.circle(an, T(b), 4, COL[k], -1)
    if 'tail' in P:
        tp = np.array(P['tail'], float)
        for a, b in zip(tp[:-1], tp[1:]):
            cv2.line(an, T(a), T(b), COL['tail_length'], 2)
    if 'withers' in P and 'eye_right' in P['head']:
        em = (np.array(P['head']['eye_right']) + np.array(P['head']['eye_left'])) / 2
        cv2.line(an, T(em), T(P['withers']), COL['eye_to_withers'], 1)
    # head: picked landmarks (green) and the fitted head's landmarks through the solved camera (red)
    L, _ = head_model()
    for k, v in P['head'].items():
        cv2.circle(an, T(v), 5, (0, 255, 0), 2)
        if k in L:
            q = ((L[k] - hs['Xmean']) @ hs['R'].T)[:2] * hs['px_per_mm'] + hs['t']
            cv2.drawMarker(an, T(q), (0, 0, 255), cv2.MARKER_CROSS, 12, 2)
    # an IOD bar
    x0, y0 = 30, 1060; cv2.line(an, (x0, y0), (int(x0 + px_iod * S), y0), (255, 255, 255), 4)
    cv2.putText(an, '1 IOD', (x0, y0 - 10), 0, 0.7, (255, 255, 255), 2)
    yy = 30
    for k, v in res.items():
        cv2.rectangle(an, (6, yy - 18), (520, yy + 6), (20, 20, 20), -1)
        cv2.putText(an, f"{k}: {v['iod']:.2f} IOD = {v['mm']:.0f} mm", (12, yy), 0, 0.6, COL.get(k, (255, 255, 255)), 1); yy += 24
    # model panel: same ruler scale (photo px per IOD -> model px per its own IOD), same anchor, orthographic view
    az, el = P.get('model_view', [90, 0])
    ppm = px_iod * S / M['iod_mm']
    if 'chest_pt' in P and g:
        g0, g1 = np.array(g[0], float), np.array(g[1], float); cp = np.array(P['chest_pt'], float)
        gy = g0[1] + (g1[1] - g0[1]) * (cp[0] - g0[0]) / (g1[0] - g0[0])
        cm = M['pts']['_chest_pt'][0]
        am = np.r_[cm[0], cm[1], M['floor']]; apx = np.array(T((cp[0], gy)), float)
        anchor_note = 'anchored: point of chest and floor'
    elif 'chest_pt' in P and az % 180 == 90 and P.get('anchor') != 'eyes':
        am = M['pts']['_chest_pt'][0]; apx = np.array(T(P['chest_pt']), float); anchor_note = 'anchored: point of chest'
    else:
        em = (np.array(P['head']['eye_right'], float) + np.array(P['head']['eye_left'], float)) / 2
        am = M['pts']['_eye_mid'][0]; apx = np.array(T(em), float); anchor_note = 'anchored: eye midpoint'
    mi, mask, PM = model_image(M, az, el, ppm, am, apx, 1100)
    cs, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(an, cs, -1, (255, 255, 0), 1)
    for k, pr in M['pts'].items():
        if k.startswith('_') or k not in res:
            continue
        pr = list(pr)
        for a_, b_ in zip(pr[:-1], pr[1:]):
            cv2.line(mi, PM(a_), PM(b_), COL.get(k, (255, 255, 255)), 2)
    yy = 30
    for k in res:
        t_ = f"model {k}: {M['iod'][k]:.2f} IOD  (model/her {M['iod'][k] / res[k]['iod']:.2f})"
        cv2.rectangle(mi, (6, yy - 18), (620, yy + 6), (20, 20, 20), -1); cv2.putText(mi, t_, (12, yy), 0, 0.6, COL.get(k, (255, 255, 255)), 1); yy += 24
    cv2.line(mi, (30, 1060), (int(30 + M['iod_mm'] * ppm), 1060), (255, 255, 255), 4)
    cv2.putText(mi, '1 IOD (model)', (30, 1050), 0, 0.7, (255, 255, 255), 2)
    cv2.putText(mi, f"v4.4 'stand', bare envelope, ortho az {az} el {el}, same px per IOD as the photo, {anchor_note}", (12, 1088), 0, 0.5, (220, 220, 220), 1)
    cv2.putText(an, 'cyan: model silhouette at the same ruler scale', (12, 1088), 0, 0.5, (255, 255, 0), 1)
    top = np.full((40, 2200, 3), 0, np.uint8)
    cv2.putText(top, f"{pid}  {P.get('label', '')}   |   photo with picks (green = head picks, red + = fitted head through the solved camera)   |   model", (8, 27), 0, 0.65, (255, 255, 255), 1)
    cv2.imwrite(str(OUTR / f'{pid}.jpg'), np.concatenate([top, np.concatenate([an, mi], 1)], 0), [cv2.IMWRITE_JPEG_QUALITY, 92])


if __name__ == '__main__':
    main()
