"""Measure a head mesh against the multi-view gallery set (data/out/paint/head2/views.json).

  env/run base python -m emma3d.paint.mv_measure --name v3.2 [--mesh GLB --frame canonical|...] [--landmarks JSON]

Per view the camera is free (rotation, translation, focal; principal point at the image centre) and is solved to
minimise, in millimetres on the head: landmark reprojection error + distance from each short-fur outline point of the
photo to the model's silhouette + a penalty on model pixels outside the photo matte (the long-fur ruff may be larger
than the skull, never smaller). Derivative-free (Powell) from a grid of starts around the view's rough azimuth /
elevation. What is left after the best camera is the shape's misfit in that view.
Writes <out>/cameras.json, residuals.json, residuals.md and overlays/<view>.jpg (photo | photo + model silhouette and
landmarks | shaded model, 800 px panels).
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
from scipy.optimize import minimize
from scipy.spatial.transform import Rotation

ROOT = Path(__file__).resolve().parents[2]
H2 = ROOT / 'data/out/paint/head2'
A = ROOT / 'data/out/asset'
DEV = 'cuda'
T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float32)
LM_NAMES = ('eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_tip_right', 'ear_tip_left')
REND = 384                  # max side of the rendered head box
BOUND = 25.0                # deg: a solved camera may sit at most this far from the view's labelled direction


def load_v32():
    """The v3.2 head: the emma_head primitive of emma_rest.glb in the canonical frame + head_placement landmarks."""
    import trimesh
    sc = trimesh.load(str(A / 'emma_rest.glb'), process=False)
    g = [g for g in sc.geometry.values() if getattr(g.visual.material, 'name', '') == 'emma_head'][0]
    v = np.asarray(g.vertices, np.float32) @ T_UP.T
    hp = json.loads((A / 'head_placement.json').read_text())
    lm = {k: np.array(x['xyz'], np.float32) for k, x in hp['landmarks_canonical_m'].items() if k in LM_NAMES}
    return v, np.asarray(g.faces, np.int32), lm


class Ctx:
    def __init__(self):
        import nvdiffrast.torch as dr
        self.dr = dr
        self.ctx = dr.RasterizeCudaContext()


def cam_from(p, W, H):
    R = Rotation.from_rotvec(p[:3]).as_matrix()
    return R, np.asarray(p[3:6]), math.exp(p[6]), (W / 2.0, H / 2.0)


def project(X, p, W, H):
    R, t, f, (cx, cy) = cam_from(p, W, H)
    Y = X @ R.T + t
    return np.stack([f * Y[:, 0] / Y[:, 2] + cx, f * Y[:, 1] / Y[:, 2] + cy], 1), Y[:, 2]


def render_mask(cx_, v_t, f_t, p, W, H, box, s, shade=False):
    """Mask (and optionally a Lambert shading) of the mesh over the head box, at scale s px per image px."""
    R, t, f, (cx, cy) = cam_from(p, W, H)
    Rt = torch.tensor(R, dtype=torch.float32, device=DEV); tt = torch.tensor(t, dtype=torch.float32, device=DEV)
    Y = v_t @ Rt.T + tt
    z = Y[:, 2:3].clamp_min(1e-4)
    u = (f * Y[:, 0:1] / z + cx - box[0]) * s
    vv = (f * Y[:, 1:2] / z + cy - box[1]) * s
    w_, h_ = int(round((box[2] - box[0]) * s)), int(round((box[3] - box[1]) * s))
    clip = torch.cat([(u / w_ * 2 - 1) * z, (vv / h_ * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
    rast, _ = cx_.dr.rasterize(cx_.ctx, clip, f_t, (h_, w_))
    m = (rast[0, ..., 3] > 0)
    if not shade:
        return m.cpu().numpy()
    fn = torch.linalg.cross(Y[f_t[:, 1].long()] - Y[f_t[:, 0].long()], Y[f_t[:, 2].long()] - Y[f_t[:, 0].long()])
    fn = torch.nn.functional.normalize(fn, dim=1)
    tri = rast[0, ..., 3].long() - 1
    n = fn[tri.clamp_min(0)]
    lam = (-n[..., 2]).abs() * 0.75 + 0.25 * (-n[..., 1]).clamp_min(0)
    img = torch.where(m, lam, torch.zeros_like(lam))
    return m.cpu().numpy(), img.cpu().numpy()


def init_params(view, lm, v, az, el, roll):
    W, H = view['image_wh']
    box = view['head_box']
    c = np.mean([lm[k] for k in lm], 0)
    a, e = math.radians(az), math.radians(el)
    d_ = np.array([-math.sin(a) * math.cos(e), -math.cos(a) * math.cos(e), math.sin(e)])
    f = 1.0 * max(W, H)
    dist = f * 0.09 / (0.75 * max(box[2] - box[0], box[3] - box[1]))
    C = c + dist * d_
    zc = (c - C) / np.linalg.norm(c - C)
    up = np.array([0, 0, 1.0])
    xc = np.cross(zc, up); xc /= np.linalg.norm(xc) + 1e-9
    yc = np.cross(zc, xc)
    Rm = np.stack([xc, yc, zc])
    Rr = Rotation.from_euler('z', roll, degrees=True).as_matrix() @ Rm
    # shift so the head centre lands at the box centre
    t = -Rr @ C
    bc = np.array([(box[0] + box[2]) / 2 - W / 2, (box[1] + box[3]) / 2 - H / 2])
    t[:2] += bc / f * dist
    return np.concatenate([Rotation.from_matrix(Rr).as_rotvec(), t, [math.log(f)]])


class ViewFit:
    def __init__(self, cx_, view, v, f, lm, matte_full):
        self.cx_, self.view = cx_, view
        self.W, self.H = view['image_wh']
        b = view['head_box']; m = 0.3 * max(b[2] - b[0], b[3] - b[1])
        self.box = [max(0, b[0] - m), max(0, b[1] - m), min(self.W, b[2] + m), min(self.H, b[3] + m)]
        self.s = REND / max(self.box[2] - self.box[0], self.box[3] - self.box[1])
        self.v_t = torch.tensor(v, device=DEV); self.f_t = torch.tensor(f, device=DEV)
        self.v, self.lm = v, lm
        self.names = [k for k in view['landmarks'] if k in lm]
        self.pick = np.array([view['landmarks'][k] for k in self.names], np.float64).reshape(-1, 2)
        self.L3 = np.array([lm[k] for k in self.names], np.float64).reshape(-1, 3)
        self.short = np.array(sum(view['short_fur_outline'], []), np.float64).reshape(-1, 2)
        w_, h_ = int(round((self.box[2] - self.box[0]) * self.s)), int(round((self.box[3] - self.box[1]) * self.s))
        mt = matte_full[int(self.box[1]):int(self.box[3]), int(self.box[0]):int(self.box[2])]
        mt = cv2.resize(mt, (w_, h_), interpolation=cv2.INTER_NEAREST) > 127
        self.outside = ~cv2.dilate(mt.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
        self.centre = np.mean([lm[k] for k in lm], 0)
        az, el = (math.radians(x) for x in view['init_az_el_deg'])
        self.prior_dir = np.array([-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)])

    def terms(self, p):
        R, t, f, _ = cam_from(p, self.W, self.H)
        zc = (R @ self.centre + t)[2]
        if zc <= 0.02:
            return None
        mm = zc / f * 1000.0                       # mm per image px at the head
        out = {}
        if len(self.names):
            uv, z = project(self.L3, p, self.W, self.H)
            out['lm_mm'] = np.linalg.norm(uv - self.pick, axis=1) * mm
            out['lm_names'] = self.names
        M = render_mask(self.cx_, self.v_t, self.f_t, p, self.W, self.H, self.box, self.s)
        if M.sum() < 20:
            return None
        Mu = M.astype(np.uint8)
        edge = Mu - cv2.erode(Mu, np.ones((3, 3), np.uint8))
        dt = cv2.distanceTransform((1 - edge).astype(np.uint8), cv2.DIST_L2, 3)
        if len(self.short):
            q = ((self.short - [self.box[0], self.box[1]]) * self.s).round().astype(int)
            q[:, 0] = q[:, 0].clip(0, dt.shape[1] - 1); q[:, 1] = q[:, 1].clip(0, dt.shape[0] - 1)
            out['outline_mm'] = dt[q[:, 1], q[:, 0]] / self.s * mm
        out['outside_frac'] = float((M & self.outside).sum() / max(M.sum(), 1))
        out['mm_per_px'] = mm
        return out

    def loss(self, p):
        T = self.terms(p)
        if T is None:
            return 1e6
        L = 0.0
        if 'lm_mm' in T:
            L += float(np.mean(np.minimum(T['lm_mm'], 40) ** 2))
        if 'outline_mm' in T:
            L += float(np.mean(np.minimum(T['outline_mm'], 25) ** 2))
        L += (T['outside_frac'] * 60) ** 2
        if self.prior_dir is not None:
            # the camera stays within BOUND deg of the view direction judged from the photo (a wall, not a nudge: two ear
            # tips and a matte cannot tell a rear view from its front mirror, the label can)
            R_, t_, _, _ = cam_from(p, self.W, self.H)
            C = -R_.T @ t_; d = (C - self.centre) / (np.linalg.norm(C - self.centre) + 1e-9)
            ang = math.degrees(math.acos(float(np.clip(d @ self.prior_dir, -1, 1))))
            L += 400.0 * (max(0.0, ang - BOUND) / 3.0) ** 2
        f = math.exp(p[6]); fr = f / max(self.W, self.H)
        L += 10 * (math.log(fr / 1.0) / 0.5) ** 2 if not 0.5 < fr < 3.0 else 0.0
        return L

    def solve(self, az, el):
        starts = []
        for da in (-18, 0, 18):
            for de in (-12, 0, 12):
                for roll in (-25, 0, 25):
                    p0 = init_params(self.view, self.lm, self.v, az + da, el + de, roll)
                    starts.append((self.loss(p0), p0))
        starts.sort(key=lambda x: x[0])
        best = None
        for l0, p0 in starts[:4]:
            r = minimize(self.loss, p0, method='Powell', options=dict(maxfev=2500, xtol=1e-4, ftol=1e-5))
            r = minimize(self.loss, r.x, method='Powell', options=dict(maxfev=1500, xtol=1e-5, ftol=1e-6))
            if best is None or r.fun < best.fun:
                best = r
        return best.x, best.fun


def view_angles(p, centre):
    R, t, f, _ = cam_from(p, 1, 1)
    C = -R.T @ t
    d = (C - centre) / np.linalg.norm(C - centre)
    az = math.degrees(math.atan2(-d[0], -d[1])); el = math.degrees(math.asin(d[2]))
    return az, el


def overlay(cx_, vf, p, img, path, title):
    b = [int(x) for x in vf.box]
    crop = img[b[1]:b[3], b[0]:b[2]].copy()
    z = 800 / max(crop.shape[:2])
    P = lambda q: (int(round((q[0] - b[0]) * z)), int(round((q[1] - b[1]) * z)))
    c1 = cv2.resize(crop, None, fx=z, fy=z, interpolation=cv2.INTER_CUBIC)
    c2 = c1.copy()
    for seg in vf.view['long_fur_outline']:
        for q in seg: cv2.circle(c1, P(q), 2, (0, 200, 255), -1)
    for q in vf.short: cv2.circle(c1, P(q), 2, (255, 255, 0), -1)
    for k, q in zip(vf.names, vf.pick): cv2.circle(c1, P(q), 7, (0, 255, 0), 2)
    M, sh = render_mask(cx_, vf.v_t, vf.f_t, p, vf.W, vf.H, [b[0], b[1], b[2], b[3]], z, shade=True)
    M = M[:c1.shape[0], :c1.shape[1]]; sh = sh[:c1.shape[0], :c1.shape[1]]
    cs, _ = cv2.findContours(M.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(c2, cs, -1, (255, 0, 255), 2)
    for q in vf.short: cv2.circle(c2, P(q), 1, (255, 255, 0), -1)
    if len(vf.names):
        uv, _ = project(vf.L3, p, vf.W, vf.H)
        for q, r_ in zip(vf.pick, uv):
            cv2.line(c2, P(q), P(r_), (0, 0, 255), 2); cv2.circle(c2, P(q), 6, (0, 255, 0), 2); cv2.circle(c2, P(r_), 6, (0, 0, 255), -1)
    c3 = np.full_like(c1, 25)
    g = (sh * 230).astype(np.uint8)
    c3[M] = np.stack([g, g, g], -1)[M]
    c3 = (0.55 * c3 + 0.45 * c1 * M[..., None]).astype(np.uint8) if False else c3
    for c_, txt in ((c1, 'photo: picks (green), short fur (cyan), long fur (orange)'), (c2, 'model silhouette (magenta), model landmarks (red)'), (c3, 'model, same camera')):
        cv2.putText(c_, txt, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (0, 0, 0), 4); cv2.putText(c_, txt, (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 1)
    s_ = np.concatenate([c1, c2, c3], 1)
    s_ = np.concatenate([np.full((40, s_.shape[1], 3), 20, np.uint8), s_], 0)
    cv2.putText(s_, title, (8, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
    cv2.imwrite(str(path), s_, [cv2.IMWRITE_JPEG_QUALITY, 90])


def measure(name, v, f, lm, out_dir, weights=None, overlays=True, only=None):
    views = json.loads((H2 / 'views.json').read_text())['views']
    out_dir.mkdir(parents=True, exist_ok=True); (out_dir / 'overlays').mkdir(exist_ok=True)
    cx_ = Ctx()
    from .mv_views import full_mask
    idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
    cams, res = {}, {}
    for vn, view in views.items():
        if only and vn not in only:
            continue
        img = cv2.imread(view['source_image'])
        matte = full_mask(idx[view['index']], img.shape)
        vf = ViewFit(cx_, view, v, f, lm, matte)
        p, L = vf.solve(*view['init_az_el_deg'])
        T = vf.terms(p)
        az, el = view_angles(p, vf.centre)
        cams[vn] = dict(params_rotvec_t_logf=p.tolist(), image_wh=view['image_wh'], loss=L, az_el_deg=[az, el],
                        focal_over_long_side=math.exp(p[6]) / max(view['image_wh']))
        r = dict(view=view['view'], loss=L, az_el_deg=[round(az, 1), round(el, 1)],
                 lm_mm={k: round(float(x), 2) for k, x in zip(T.get('lm_names', []), T.get('lm_mm', []))},
                 lm_rms_mm=float(np.sqrt(np.mean(T['lm_mm'] ** 2))) if 'lm_mm' in T else None,
                 outline_mean_mm=float(np.mean(T['outline_mm'])) if 'outline_mm' in T else None,
                 outline_p90_mm=float(np.quantile(T['outline_mm'], 0.9)) if 'outline_mm' in T else None,
                 outside_matte_pct=100 * T['outside_frac'], mm_per_px=T['mm_per_px'])
        res[vn] = r
        print(vn, json.dumps({k: r[k] for k in ('az_el_deg', 'lm_rms_mm', 'outline_mean_mm', 'outline_p90_mm', 'outside_matte_pct')}), flush=True)
        if overlays:
            overlay(cx_, vf, p, img, out_dir / 'overlays' / f'{vn}.jpg',
                    f"{name} | {vn} | lm rms {r['lm_rms_mm'] or 0:.1f} mm | short-fur outline mean {r['outline_mean_mm'] or 0:.1f} / p90 {r['outline_p90_mm'] or 0:.1f} mm | outside matte {r['outside_matte_pct']:.0f}%")
    (out_dir / 'cameras.json').write_text(json.dumps(cams, indent=1))
    (out_dir / 'residuals.json').write_text(json.dumps(res, indent=1))
    return res


def table(name, res):
    def fmt(x, nd=1):
        return '-' if x is None else f'{x:.{nd}f}'
    rows = ['| view | cam az / el | landmarks rms mm (worst) | short-fur outline mean / p90 mm | model outside matte % |',
            '|---|---|---|---|---|']
    for vn, r in res.items():
        worst = max(r['lm_mm'].items(), key=lambda kv: kv[1]) if r['lm_mm'] else None
        lm = fmt(r['lm_rms_mm']) + (f' ({worst[0]} {worst[1]:.1f})' if worst else '')
        ol = '-' if r['outline_mean_mm'] is None else f"{r['outline_mean_mm']:.1f} / {r['outline_p90_mm']:.1f}"
        rows.append(f"| {vn.split('__')[0]} | {r['az_el_deg'][0]:.0f} / {r['az_el_deg'][1]:.0f} | {lm} | {ol} | {r['outside_matte_pct']:.0f} |")
    return f'### {name}\n\n' + '\n'.join(rows) + '\n'


def load_any(mesh, landmarks, yup=True):
    """A head mesh (glb/obj/ply) in the canonical frame (metres, z up, nose -y, her left +x; glTF files are y-up and are
    turned with T_UP) and its landmarks (JSON {name: [x,y,z]} or {name: {xyz: [...]}} in the same frame)."""
    import trimesh
    m = trimesh.load(str(mesh), force='mesh', process=False)
    v = np.asarray(m.vertices, np.float32)
    if yup:
        v = v @ T_UP.T
    L = json.loads(Path(landmarks).read_text())
    L = L.get('landmarks_canonical_m', L.get('landmarks', L))
    lm = {k: np.array(x['xyz'] if isinstance(x, dict) else x, np.float32) for k, x in L.items() if k in LM_NAMES}
    return v, np.asarray(m.faces, np.int32), lm


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--name', default='v3.2')
    ap.add_argument('--mesh', default=None)
    ap.add_argument('--landmarks', default=None)
    ap.add_argument('--zup', action='store_true', help='mesh file is already z-up (not glTF y-up)')
    ap.add_argument('--out', default=None)
    ap.add_argument('--only', nargs='*')
    ap.add_argument('--no-overlays', action='store_true')
    a = ap.parse_args()
    v, f, lm = load_v32() if a.mesh is None else load_any(a.mesh, a.landmarks, yup=not a.zup)
    out = Path(a.out) if a.out else H2 / f'measure_{a.name}'
    res = measure(a.name, v, f, lm, out, only=a.only, overlays=not a.no_overlays)
    (out / 'residuals.md').write_text(table(a.name, res))
    print(table(a.name, res))


if __name__ == '__main__':
    main()
