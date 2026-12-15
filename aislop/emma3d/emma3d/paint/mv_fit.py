"""Fit a head mesh to every view of the multi-view set at once (landmarks + short-fur outlines + matte containment).

  env/run base python -m emma3d.paint.mv_fit --cams data/out/paint/head2/measure_v3.2/cameras.json --out DIR
        [--mesh GLB --landmarks JSON] [--hold VIEW ...] [--iters 800]

Deformation: a free-form deformation, a cubic B-spline lattice of --ffd^3 nodes over the head's box, mirror-symmetric
about her midline (so the fit is bilaterally symmetric by construction) and smooth at the lattice scale (no crumpling); offsets fade to zero at the
neck cut (head_placement.json cut plane) so the head still grafts. Cameras start from mv_measure's per-view solve and
are refined jointly. Losses, all in mm on the head: landmark reprojection; for each photo short-fur outline point,
distance to the nearest projected silhouette vertex of the model (silhouette = edges between front- and back-facing
faces that lie on the rendered mask boundary, refreshed every 10 steps); silhouette vertices outside the photo matte
(the skull never pokes out of the fur). Priors: node offsets small (--mag), neighbouring nodes agree (--smooth).
Writes DIR/head_fit.glb (same topology and UVs, glTF y-up), DIR/landmarks_fit.json (canonical), DIR/cameras_fit.json.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from scipy.spatial import cKDTree

from .mv_measure import A, DEV, H2, LM_NAMES, ROOT, T_UP, Ctx, load_any
from .mv_views import full_mask


def rodrigues(r):
    th = torch.sqrt((r * r).sum() + 1e-12)                    # smooth at r = 0 (the ears start there)
    k = r / th
    K = torch.zeros(3, 3, device=r.device)
    K[0, 1], K[0, 2], K[1, 0], K[1, 2], K[2, 0], K[2, 1] = -k[2], k[1], k[2], -k[0], -k[1], k[0]
    return torch.eye(3, device=r.device) + torch.sin(th) * K + (1 - torch.cos(th)) * (K @ K)


def load_head(mesh, landmarks):
    import trimesh
    if mesh is None:
        sc = trimesh.load(str(A / 'emma_rest.glb'), process=False)
        g = [g for g in sc.geometry.values() if getattr(g.visual.material, 'name', '') == 'emma_head'][0]
        hp = json.loads((A / 'head_placement.json').read_text())
        lm = {k: np.array(x['xyz'], np.float32) for k, x in hp['landmarks_canonical_m'].items() if k in LM_NAMES}
        return np.asarray(g.vertices, np.float32) @ T_UP.T, np.asarray(g.faces, np.int32), lm, g
    v, f, lm = load_any(mesh, landmarks)
    return v, f, lm, trimesh.load(str(mesh), force='mesh', process=False)


def edge_faces(f):
    e = np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    fi = np.tile(np.arange(len(f)), 3)
    e.sort(1)
    key = e[:, 0].astype(np.int64) * 10_000_000 + e[:, 1]
    o = np.argsort(key); key, e, fi = key[o], e[o], fi[o]
    same = np.nonzero(key[1:] == key[:-1])[0]
    return e[same], np.stack([fi[same], fi[same + 1]], 1)


def fps(P, n, seed=0):
    rng = np.random.default_rng(seed)
    idx = [int(rng.integers(len(P)))]
    d = np.linalg.norm(P - P[idx[0]], axis=1)
    for _ in range(n - 1):
        i = int(np.argmax(d)); idx.append(i); d = np.minimum(d, np.linalg.norm(P - P[i], axis=1))
    return np.array(idx)


class View:
    def __init__(self, name, v, cam, vid, rend=384):
        self.name = name
        self.W, self.H = v['image_wh']
        b = v['head_box']; m = 0.3 * max(b[2] - b[0], b[3] - b[1])
        self.box = [max(0, b[0] - m), max(0, b[1] - m), min(self.W, b[2] + m), min(self.H, b[3] + m)]
        self.s = rend / max(self.box[2] - self.box[0], self.box[3] - self.box[1])
        self.wh = (int(round((self.box[2] - self.box[0]) * self.s)), int(round((self.box[3] - self.box[1]) * self.s)))
        p = cam['params_rotvec_t_logf']
        self.r = torch.tensor(p[:3], dtype=torch.float32, device=DEV, requires_grad=True)
        self.t = torch.tensor(p[3:6], dtype=torch.float32, device=DEV, requires_grad=True)
        self.lf = torch.tensor(p[6], dtype=torch.float32, device=DEV, requires_grad=True)
        self.r0, self.t0, self.lf0 = self.r.detach().clone(), self.t.detach().clone(), self.lf.detach().clone()
        az, el = (math.radians(x) for x in v['init_az_el_deg'])
        self.prior = torch.tensor([-math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)],
                                  dtype=torch.float32, device=DEV)
        self.names = [k for k in v['landmarks'] if k in vid]
        self.lid = torch.tensor([vid[k] for k in self.names], dtype=torch.long, device=DEV)
        self.pick = torch.tensor([v['landmarks'][k] for k in self.names], dtype=torch.float32, device=DEV).reshape(-1, 2)
        sh = np.array(sum(v['short_fur_outline'], []), np.float32).reshape(-1, 2)
        self.short = torch.tensor(sh, device=DEV)
        idx = [json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines()]
        img = cv2.imread(v['source_image'])
        mt = full_mask(idx[v['index']], img.shape)
        mt = mt[int(self.box[1]):int(self.box[3]), int(self.box[0]):int(self.box[2])]
        mt = cv2.resize(mt, self.wh, interpolation=cv2.INTER_NEAREST) > 127
        dt = cv2.distanceTransform((~mt).astype(np.uint8), cv2.DIST_L2, 3)       # px (render scale) to the matte
        self.dt_out = torch.tensor(dt, device=DEV)[None, None]
        self.cidx = torch.zeros(0, dtype=torch.long, device=DEV)

    def project(self, V):
        R = rodrigues(self.r)
        Y = V @ R.T + self.t
        f = torch.exp(self.lf)
        uv = f * Y[:, :2] / Y[:, 2:3].clamp_min(1e-3) + torch.tensor([self.W / 2, self.H / 2], device=DEV)
        return uv, Y, f


CAMCHECK = H2 / 'camcheck.json'      # {"drop": [view names]}: views whose render shows the wrong side of the head


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', default=None)
    ap.add_argument('--landmarks', default=None)
    ap.add_argument('--cams', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--hold', nargs='*', default=[])
    ap.add_argument('--drop', nargs='*', default=[], help='views whose camera failed the check (plus camcheck.json)')
    ap.add_argument('--iters', type=int, default=800)
    ap.add_argument('--ffd', type=int, default=7, help='lattice nodes per axis')
    ap.add_argument('--lr', type=float, default=0.25, help='mm per step')
    ap.add_argument('--mag', type=float, default=0.01)
    ap.add_argument('--smooth', type=float, default=0.3)
    ap.add_argument('--w-outline', type=float, default=1.0)
    ap.add_argument('--w-lm', type=float, default=1.0)
    ap.add_argument('--no-ears', action='store_true')
    ap.add_argument('--ear-sym', type=float, default=2.0)
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    v, f, lm, src_mesh = load_head(a.mesh, a.landmarks)
    Lraw = json.loads(Path(a.landmarks).read_text()) if a.landmarks else {}
    if 'nape' in Lraw and 'throat' in Lraw:            # a candidate: neck cut through nape and throat, normal toward the body
        nape, thr = np.array(Lraw['nape']), np.array(Lraw['throat'])
        cut_p = (nape + thr) / 2
        face = np.mean([lm['eye_left'], lm['eye_right'], lm['nose_tip']], 0)
        cut_n = (cut_p - face); cut_n /= np.linalg.norm(cut_n)
    else:
        hp = json.loads((A / 'head_placement.json').read_text())
        cut_p, cut_n = np.array(hp['cut_point']), np.array(hp['cut_normal_toward_body'])
    dcut = (v - cut_p) @ cut_n
    free = np.clip((-dcut - 0.006) / 0.015, 0, 1).astype(np.float32)          # 0 at / past the cut, 1 from 21 mm in front
    tree = cKDTree(v)
    vid = {k: int(tree.query(x)[1]) for k, x in lm.items()}
    x0 = float((lm['eye_left'][0] + lm['eye_right'][0]) / 2)
    # free-form deformation: a cubic B-spline lattice (n^3 nodes) over the head's box, mirror-symmetric about x0
    n = a.ffd
    lo, hi = v.min(0) - 0.01, v.max(0) + 0.01
    half_w = max(x0 - lo[0], hi[0] - x0); lo[0], hi[0] = x0 - half_w, x0 + half_w
    def bspl(t):                                                    # cubic B-spline basis of n nodes on [0,1]
        u = t * (n - 3)                                             # n-3 spans
        i = np.clip(np.floor(u).astype(int), 0, n - 4); s = u - i
        b = np.stack([(1 - s) ** 3 / 6, (3 * s ** 3 - 6 * s ** 2 + 4) / 6, (-3 * s ** 3 + 3 * s ** 2 + 3 * s + 1) / 6, s ** 3 / 6], 1)
        Bm = np.zeros((len(t), n), np.float32)
        for k in range(4):
            Bm[np.arange(len(t)), i + k] = b[:, k]
        return Bm
    tn = (v - lo) / (hi - lo)
    Bx, By, Bz = bspl(tn[:, 0]), bspl(tn[:, 1]), bspl(tn[:, 2])
    Kfull = (Bx[:, :, None, None] * By[:, None, :, None] * Bz[:, None, None, :]).reshape(len(v), -1)
    Kt = torch.tensor(Kfull * free[:, None], dtype=torch.float32, device=DEV)
    nh = n * n * n
    Dh = torch.zeros(n, n, n, 3, device=DEV, requires_grad=True)               # mm
    mir = torch.tensor([-1.0, 1.0, 1.0], device=DEV)
    def lattice():
        D = 0.5 * (Dh + torch.flip(Dh, [0]) * mir)                             # exact mirror symmetry
        return D
    V0 = torch.tensor(v, device=DEV); Ft = torch.tensor(f, device=DEV)
    # ears: each a soft region (tip, base from the landmarks) with its own size, base width, set and tilt, so the
    # short-fur outline, the best evidence there is, can move them; the two ears are tied loosely to mirror images
    ears = []
    xmid = 0.5 * (Lraw['eye_left'][0] + Lraw['eye_right'][0]) if 'eye_left' in Lraw and 'eye_right' in Lraw else 0.0
    for side in ('left', 'right'):
        kt, kb = f'ear_tip_{side}', f'ear_base_{side}'
        if a.no_ears or kt not in Lraw or kb not in Lraw:
            continue
        tip, base = np.array(Lraw[kt]), np.array(Lraw[kb])
        ko = 'ear_base_' + ('right' if side == 'left' else 'left')
        if ko in Lraw:                       # the two picked bases can sit at different heights: use their mirror mean,
            bo = np.array(Lraw[ko]); bo[0] = 2 * xmid - bo[0]       # so one ear's soft region does not reach down the cheek
            base = 0.5 * (base + bo)
        Le = float(np.linalg.norm(tip - base)); ax_ = (tip - base) / Le
        h = (v - base) @ ax_ / Le; dist = np.linalg.norm(v - tip, axis=1)
        sm = lambda e0, e1, x: np.clip((x - e0) / (e1 - e0), 0, 1) ** 2 * (3 - 2 * np.clip((x - e0) / (e1 - e0), 0, 1))
        w = sm(-0.15, 0.35, h) * sm(1.45 * Le, 1.05 * Le, dist) * free
        ring = (w > 0.05) & (h > -0.05) & (h < 0.2)
        piv = v[ring].mean(0) if ring.sum() > 10 else base
        axp = tip - piv; axp /= np.linalg.norm(axp)
        ears.append(dict(side=side, w=torch.tensor(w, dtype=torch.float32, device=DEV)[:, None],
                         piv=torch.tensor(piv, dtype=torch.float32, device=DEV), ax=torch.tensor(axp, dtype=torch.float32, device=DEV),
                         p=torch.zeros(8, device=DEV, requires_grad=True)))           # log len, log width, rotvec(3), shift mm(3)
        print('ear', side, 'length mm', round(Le * 1000, 1), 'soft verts', int((w > 0.5).sum()), flush=True)

    def ear_deform(V):
        for e in ears:
            p_ = e['p']; ax = e['ax']; I3 = torch.eye(3, device=DEV); P_ = torch.outer(ax, ax)
            S = I3 + (torch.exp(p_[0]) - 1) * P_ + (torch.exp(p_[1]) - 1) * (I3 - P_)
            Rr = rodrigues(p_[2:5])
            T = e['piv'] + p_[5:8] / 1000.0 + (V - e['piv']) @ (Rr @ S).T
            V = V + e['w'] * (T - V)
        return V

    def ear_reg():
        if not ears:
            return torch.zeros((), device=DEV)
        r = sum(3.0 * e['p'][:2].pow(2).sum() + 2.0 * e['p'][2:5].pow(2).sum() + 0.01 * e['p'][5:].pow(2).sum() for e in ears)
        if len(ears) == 2:                                  # mirror tie: x-reflection flips rotvec y, z and shift x
            m_ = torch.tensor([1, 1, 1, -1, -1, -1, 1, 1], dtype=torch.float32, device=DEV)
            r = r + a.ear_sym * (ears[0]['p'] - ears[1]['p'] * m_).pow(2).sum()
        return r
    E, EF = edge_faces(f); Et = torch.tensor(E, dtype=torch.long, device=DEV); EFt = torch.tensor(EF, dtype=torch.long, device=DEV)
    freet = torch.tensor(free, device=DEV)
    views_j = json.loads((H2 / 'views.json').read_text())['views']
    cams = json.loads(Path(a.cams).read_text())
    drop = set(a.drop) | set(json.loads(CAMCHECK.read_text()).get('drop', []) if CAMCHECK.exists() else [])
    views = [View(n, views_j[n], cams[n], vid) for n in views_j if n in cams and n not in a.hold and n not in drop]
    print('views in the fit:', len(views), 'dropped by the camera check:', sorted(drop), flush=True)
    cx_ = Ctx()
    centre = V0[[vid[k] for k in vid]].mean(0)
    opt = torch.optim.Adam([{'params': [Dh], 'lr': a.lr},
                            {'params': [e['p'] for e in ears] or [torch.zeros(1, device=DEV, requires_grad=True)], 'lr': 0.004},
                            {'params': [x for vw in views for x in (vw.r, vw.t)], 'lr': 2e-4},
                            {'params': [vw.lf for vw in views], 'lr': 1e-3}])

    def deformed():
        return ear_deform(V0) + Kt @ (lattice().reshape(-1, 3) / 1000.0)

    def refresh(V):
        with torch.no_grad():
            for vw in views:
                uv, Y, fpx = vw.project(V)
                fn = torch.linalg.cross(Y[Ft[:, 1]] - Y[Ft[:, 0]], Y[Ft[:, 2]] - Y[Ft[:, 0]])
                cen = Y[Ft].mean(1)
                front = (fn * -cen).sum(1) > 0
                sil = front[EFt[:, 0]] != front[EFt[:, 1]]
                cand = torch.unique(Et[sil].flatten())
                cand = cand[freet[cand] > 0.3]
                # on the rendered mask boundary
                q = (uv - torch.tensor(vw.box[:2], device=DEV)) * vw.s
                z = Y[:, 2:3]
                clip = torch.cat([(q[:, :1] / vw.wh[0] * 2 - 1) * z, (q[:, 1:2] / vw.wh[1] * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
                rast, _ = cx_.dr.rasterize(cx_.ctx, clip, Ft, (vw.wh[1], vw.wh[0]))
                M = (rast[0, ..., 3] > 0).cpu().numpy().astype(np.uint8)
                edge = M - cv2.erode(M, np.ones((3, 3), np.uint8))
                dtb = torch.tensor(cv2.distanceTransform(1 - edge, cv2.DIST_L2, 3), device=DEV)
                qi = q[cand].round().long()
                ok = (qi[:, 0] >= 0) & (qi[:, 0] < vw.wh[0]) & (qi[:, 1] >= 0) & (qi[:, 1] < vw.wh[1])
                cand, qi = cand[ok], qi[ok]
                vw.cidx = cand[dtb[qi[:, 1], qi[:, 0]] <= 1.5]

    log = []
    for it in range(a.iters + 1):
        V = deformed()
        if it % 5 == 0:
            refresh(V.detach())
        tot = torch.zeros((), device=DEV); parts = dict(lm=0.0, outline=0.0, inside=0.0)
        for vw in views:
            uv, Y, fpx = vw.project(V)
            zc = ((centre @ rodrigues(vw.r).T) + vw.t)[2]
            mm = (zc / fpx * 1000).detach()
            if len(vw.names):
                l = (((uv[vw.lid] - vw.pick) * mm) ** 2).sum(1).clamp_max(40 ** 2).mean()
                tot = tot + a.w_lm * l; parts['lm'] += float(l)
            if len(vw.short) and len(vw.cidx):
                Cp = uv[vw.cidx]
                d = torch.cdist(vw.short, Cp).min(1).values * mm
                l = d.clamp_max(20).pow(2).mean()
                tot = tot + a.w_outline * l; parts['outline'] += float(l)
            if len(vw.cidx):
                q = (uv[vw.cidx] - torch.tensor(vw.box[:2], device=DEV)) * vw.s
                g = torch.stack([q[:, 0] / vw.wh[0] * 2 - 1, q[:, 1] / vw.wh[1] * 2 - 1], 1)[None, None]
                d = F.grid_sample(vw.dt_out, g, align_corners=False)[0, 0, 0] / vw.s * mm
                l = d.pow(2).mean()
                tot = tot + l; parts['inside'] += float(l)
            tot = tot + 50 * ((vw.r - vw.r0).pow(2).sum() + (vw.lf - vw.lf0).pow(2))
            Cc = -(rodrigues(vw.r).T @ vw.t); dcam = F.normalize(Cc - centre.detach(), dim=0)
            ang = torch.rad2deg(torch.arccos((dcam * vw.prior).sum().clamp(-1, 1)))
            tot = tot + 400.0 * (torch.relu(ang - 25.0) / 3.0) ** 2
        D = lattice()
        lap = (D[1:] - D[:-1]).pow(2).sum(-1).mean() + (D[:, 1:] - D[:, :-1]).pow(2).sum(-1).mean() + (D[:, :, 1:] - D[:, :, :-1]).pow(2).sum(-1).mean()
        reg = a.mag * D.pow(2).sum(-1).mean() + a.smooth * lap
        tot = tot + (reg + ear_reg()) * len(views)
        opt.zero_grad(); tot.backward(); opt.step()
        if it % 50 == 0:
            nv = len(views)
            rec = dict(it=it, total=float(tot) / nv, lm_rms_mm=math.sqrt(parts['lm'] / nv), outline_rms_mm=math.sqrt(parts['outline'] / nv),
                       inside_rms_mm=math.sqrt(parts['inside'] / nv), max_node_mm=float(lattice().norm(dim=-1).max()),
                       **{f"ear_{e['side']}": [round(float(x), 3) for x in e['p']] for e in ears})
            log.append(rec); print(json.dumps({k: round(x, 2) if isinstance(x, float) else x for k, x in rec.items()}), flush=True)
    ear_params = {e['side']: dict(zip(['log_len', 'log_width', 'rx', 'ry', 'rz', 'dx_mm', 'dy_mm', 'dz_mm'],
                                      [round(float(x), 4) for x in e['p']])) for e in ears}
    V = deformed().detach().cpu().numpy()
    dV = (V - v) * 1000
    import trimesh
    m = src_mesh.copy() if hasattr(src_mesh, 'copy') else src_mesh
    m.vertices = V @ T_UP                          # canonical -> glTF y-up
    m.export(str(out / 'head_fit.glb'))
    lmf = {k: V[i].tolist() for k, i in vid.items()}
    (out / 'landmarks_fit.json').write_text(json.dumps(dict(frame='canonical metres (z up, nose -y, her left +x); head_fit.glb is glTF y-up',
                                                         landmark_vertex_ids=vid, landmarks=lmf), indent=1))
    camo = {}
    for vw in views:
        camo[vw.name] = dict(params_rotvec_t_logf=torch.cat([vw.r, vw.t, vw.lf[None]]).tolist(), image_wh=[vw.W, vw.H])
    (out / 'cameras_fit.json').write_text(json.dumps(camo, indent=1))
    (out / 'fit_log.json').write_text(json.dumps(dict(args=vars(a), log=log, held_out=a.hold, ears=ear_params,
                                                    offset_mm=dict(mean=float(np.linalg.norm(dV, axis=1).mean()), max=float(np.linalg.norm(dV, axis=1).max()))), indent=1))


if __name__ == '__main__':
    main()
