"""Pose the v4.6 rig onto a gallery photo: the head stays where the head camera puts it (the posed head is aligned to the
multi-view-fitted head by a rigid transform each step), the body's bones turn until the rendered silhouette lies on
her outline (the photo set's mask).

  env/run base python -m emma3d.paint.body_fit --photos ID[,ID...] [--out DIR]

Cameras: the multi-view head cameras (fit_full2/cameras_fit.json) where the photo has one, else a perspective camera
solved from the hand-picked head landmarks (ruler/picks.json; focal 0.75 x the long side, refined here with the
landmarks and the outline). Init: the 'stand' action, then a grid of head turns / pitches (and a folded-haunch sitting
preset), the best start refined by Adam on a multi-scale silhouette loss with a pull back to the start pose.
Writes DIR/<id>.json (bone rotations, head transform, camera, IoU) and DIR/<id>_fit.jpg (her outline yellow, model cyan).
"""
from __future__ import annotations

import argparse
import json
import os
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from scipy.spatial.transform import Rotation

from .mv_measure import DEV, H2, ROOT, Ctx, cam_from
from .mv_views import full_mask
from .rig_lbs import Rig, rotvec_to_mat

B46 = H2 / 'body46'
PH = ROOT / 'data/sets/photos'
LMK = ('eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_tip_right', 'ear_tip_left')
LMW = dict(eye_right=1.0, eye_left=1.0, nose_tip=1.0, chin=0.5, ear_tip_right=0.25, ear_tip_left=0.25)
FREE = ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'chest', 'neck', 'head',
        'shoulder.L', 'elbow.L', 'wrist.L', 'shoulder.R', 'elbow.R', 'wrist.R',
        'hip.L', 'knee.L', 'hock.L', 'hip.R', 'knee.R', 'hock.R', 'tail_01', 'tail_02', 'tail_03', 'tail_04', 'tail_05']
PRIOR = dict(pelvis=4, spine_01=4, spine_02=4, spine_03=4, spine_04=4, chest=4, neck=1, head=0.5)   # others 0.5


def records():
    return {json.loads(l)['id']: json.loads(l) for l in (PH / 'index.jsonl').read_text().splitlines()}


def photo(rec):
    W, H = rec['image_wh']
    img = cv2.imread(rec['source_image'])
    if img.shape[:2] != (H, W):
        img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
    return img, full_mask(rec, img.shape)


class Cam:
    def __init__(self, Rm, t, f, cx, cy, W, H):
        self.R, self.t, self.f, self.cx, self.cy, self.W, self.H = np.asarray(Rm, float), np.asarray(t, float), float(f), float(cx), float(cy), int(W), int(H)

    def dict(self):
        return dict(R=self.R.tolist(), t=self.t.tolist(), f=self.f, cx=self.cx, cy=self.cy, W=self.W, H=self.H)

    @staticmethod
    def from_dict(d):
        return Cam(d['R'], d['t'], d['f'], d['cx'], d['cy'], d['W'], d['H'])

    def project(self, X):
        Y = X @ self.R.T + self.t
        return np.stack([self.f * Y[:, 0] / Y[:, 2] + self.cx, self.f * Y[:, 1] / Y[:, 2] + self.cy], 1), Y[:, 2]


def head_camera(pid, rec):
    cams = json.loads((H2 / 'fit_full2' / 'cameras_fit.json').read_text())
    W, H = rec['image_wh']
    for vn, c in cams.items():
        if vn.split('__', 1)[1] == pid:
            w0, h0 = c['image_wh']
            Rm, t, f, (cx, cy) = cam_from(c['params_rotvec_t_logf'], w0, h0)
            s = W / w0
            return Cam(Rm, t, f * s, cx * s, cy * s, W, H), 'multi-view head fit'
    picks = json.loads((H2 / 'ruler' / 'picks.json').read_text())['photos']
    if pid not in picks:
        raise SystemExit(f'{pid}: no head camera and no head picks')
    L = json.loads((H2 / 'fit_full2' / 'landmarks_fit.json').read_text())['landmarks']
    hp = picks[pid]['head']
    ks = [k for k in LMK if k in hp]
    X = np.array([L[k] for k in ks], np.float64); x = np.array([hp[k] for k in ks], np.float64)
    sw = picks[pid].get('image_wh')
    if sw:
        x = x * (W / sw[0])
    f = 0.75 * max(W, H)
    K = np.array([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1]])
    ok, rv, tv = cv2.solvePnP(X, x, K, None, flags=cv2.SOLVEPNP_SQPNP)
    rv, tv = cv2.solvePnPRefineLM(X, x, K, None, rv, tv)
    return Cam(cv2.Rodrigues(rv)[0], tv[:, 0], f, W / 2, H / 2, W, H), 'head picks PnP (f = 0.75 long side)'


def world_rot_basis(rig, bone, axis, deg):
    """A basis rotation turning 'bone' (and its children) about a rest-frame axis through its head."""
    A = rig.rest[rig.idx[bone]][:3, :3].cpu().numpy()
    Rw = Rotation.from_rotvec(np.asarray(axis, float) / np.linalg.norm(axis) * math.radians(deg)).as_matrix()
    return A.T @ Rw @ A


def compose(rv, bone, rig, M):
    i = rig.idx[bone]
    cur = Rotation.from_rotvec(rv[i]).as_matrix()
    rv[i] = Rotation.from_matrix(cur @ M).as_rotvec()


class Fitter:
    def __init__(self, rig, cam, mask, res=448):
        self.rig, self.cam = rig, cam
        self.cx = Ctx()
        s = res / max(cam.W, cam.H); self.s = s
        self.w, self.h = int(round(cam.W * s)), int(round(cam.H * s))
        m = cv2.resize((mask > 127).astype(np.float32), (self.w, self.h), interpolation=cv2.INTER_AREA)
        self.m = torch.tensor(m, device=DEV)
        sim = np.load(H2 / 'neck46' / 'sim_rest.npy')
        self.ss = float(sim[0]); Rs = sim[1:10].reshape(3, 3); ts = sim[10:]
        d = rig.d
        tl = np.floor(d['skin_UV'][:, :, 0].mean(1)).astype(int)
        hv = np.unique(d['skin_F'][tl == 1])
        hv = hv[d['skin_W'][hv, rig.idx['head']] > 0.98]
        self.hv = torch.tensor(hv, device=DEV)
        Wd = d['skin_W']; hw = sum(Wd[:, rig.idx[b]] for b in ('head', 'jaw', 'ear.L', 'ear.R'))
        fh = hw[d['skin_F']].mean(1) > 0.5
        self.hfaces = rig.F[torch.tensor(fh, device=DEV)].contiguous(); self.bfaces = rig.F[torch.tensor(~fh, device=DEV)].contiguous()
        self.target = torch.tensor(self.ss * d['skin_V'][hv] @ Rs.T + ts, dtype=torch.float32, device=DEV)
        self.camR = torch.tensor(cam.R, dtype=torch.float32, device=DEV); self.camt = torch.tensor(cam.t, dtype=torch.float32, device=DEV)
        # long-lens option: camera k times further back along its axis with k times the focal length; the head (at
        # depth zh) keeps its scale, the body behind / in front of it loses the short-lens perspective
        self.zh = float((self.target @ self.camR.T + self.camt)[:, 2].mean())
        self.logk = torch.zeros((), device=DEV)
        self.rigid = None; self.rc = None
        self.prior_scale = 1.0
        self.lw = None                                                   # per-pixel loss weight (body mode: 0 on her head)
        self.fsel = None                                                 # faces rendered for the loss (body mode: no head)

    def cam_eff(self, logk=None):
        k = torch.exp(self.logk if logk is None else logk)
        t = self.camt + torch.stack([torch.zeros_like(k), torch.zeros_like(k), (k - 1) * self.zh])
        return k, t

    def place(self, rv):
        Vp, eyes, P = self.rig.skin(rv)
        Ph = Vp[self.hv]
        pm, tm = Ph.mean(0), self.target.mean(0)
        Hm = (Ph - pm).T @ (self.target - tm)
        U, S_, Vt = torch.linalg.svd(Hm)
        dfix = torch.ones(3, device=DEV); dfix[2] = torch.sign(torch.det(Vt.T @ U.T))
        Rr = Vt.T @ torch.diag(dfix) @ U.T
        X = self.ss * (Vp - pm) @ Rr.T + tm
        E = {k: self.ss * (v - pm) @ Rr.T + tm for k, v in eyes.items()}
        if self.rigid is not None:                                       # body mode: body placed on its own
            gR = rotvec_to_mat(self.rigid[:3]); c = X.mean(0).detach() if self.rc is None else self.rc
            X = (X - c) @ gR.T + c + self.rigid[3:]
            E = {k: (v - c) @ gR.T + c + self.rigid[3:] for k, v in E.items()}
        return X, E, (Rr, pm, tm)

    def silhouette(self, X, w=None, h=None, s=None, faces=None):
        w = w or self.w; h = h or self.h; s = s or self.s
        k, te = self.cam_eff()
        Y = X @ self.camR.T + te; z = Y[:, 2:3]
        u = (k * self.cam.f * Y[:, 0:1] / z + self.cam.cx) * s; v = (k * self.cam.f * Y[:, 1:2] / z + self.cam.cy) * s
        clip = torch.cat([(u / w * 2 - 1) * z, (v / h * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
        Fr = self.rig.F if faces is None else faces
        rast, _ = self.cx.dr.rasterize(self.cx.ctx, clip, Fr, (h, w))
        a = (rast[..., 3:] > 0).float()
        a = self.cx.dr.antialias(a.contiguous(), rast, clip, Fr)[0, ..., 0]
        return a

    def loss(self, rv, rv0):
        X, _, _ = self.place(rv)
        a = self.silhouette(X, faces=self.fsel)
        L = 0.0
        A, M = a[None, None], self.m[None, None]
        Wl = torch.ones_like(M) if self.lw is None else self.lw[None, None]
        for lv in range(5):
            if lv:
                A, M, Wl = F.avg_pool2d(A, 2), F.avg_pool2d(M, 2), F.avg_pool2d(Wl, 2)
            L = L + (Wl * (A - M) ** 2).mean() * (1.0 if lv else 0.5)
        pr = 0.0
        for b in FREE:
            i = self.rig.idx[b]
            pr = pr + PRIOR.get(b, 0.5) * ((rv[i] - rv0[i]) ** 2).sum()
        return L + 0.002 * self.prior_scale * pr, a

    def iou(self, a):
        inter = (a * self.m).sum(); uni = ((a + self.m) > 0.5).float().sum()
        return float(inter / uni)


def placed(rig, cam, mask, pose):
    """Fitter with the pose json's placement (head-pinned, plus the body's rigid offset when fitted in body mode)."""
    fit = Fitter(rig, cam, mask)
    br = pose.get('body_rigid')
    if br:
        fit.rigid = torch.tensor(br['rigid'], dtype=torch.float32, device=DEV); fit.rc = torch.tensor(br['c'], dtype=torch.float32, device=DEV)
    return fit


def presets(rig, kind):
    rv_st, _ = rig.basis_from_npz('stand')
    base = rv_st.cpu().numpy().copy()
    out = []
    bodies = [('stand', base)]
    if kind in ('sit', 'any'):
        sit = base.copy()
        compose(sit, 'pelvis', rig, world_rot_basis(rig, 'pelvis', [1, 0, 0], -45))
        for sd in ('L', 'R'):
            compose(sit, 'hip.' + sd, rig, world_rot_basis(rig, 'hip.' + sd, [1, 0, 0], -70))
            compose(sit, 'knee.' + sd, rig, world_rot_basis(rig, 'knee.' + sd, [1, 0, 0], 110))
            compose(sit, 'hock.' + sd, rig, world_rot_basis(rig, 'hock.' + sd, [1, 0, 0], -60))
            compose(sit, 'shoulder.' + sd, rig, world_rot_basis(rig, 'shoulder.' + sd, [1, 0, 0], 40))
        bodies.append(('sit', sit))
    for nm, b in bodies:
        for yaw in (-90, -60, -30, 0, 30, 60, 90):
            for pitch in (-30, 0, 30):
                r = b.copy()
                compose(r, 'neck', rig, world_rot_basis(rig, 'neck', [0, 0, 1], yaw * 0.4))
                compose(r, 'head', rig, world_rot_basis(rig, 'head', [0, 0, 1], yaw * 0.6))
                compose(r, 'head', rig, world_rot_basis(rig, 'head', [1, 0, 0], pitch))
                out.append((f'{nm} yaw {yaw} pitch {pitch}', r))
    return out


def fit_one(rig, pid, rec, out, kind='any', iters=400, longlens=False, body_mode=False):
    img, mask = photo(rec)
    cam, how = head_camera(pid, rec)
    fit = Fitter(rig, cam, mask)
    if longlens:
        fit.logk = torch.tensor(math.log(4.0), device=DEV)
    mask_free = torch.zeros(len(rig.names), 1, device=DEV)
    for b in FREE:
        mask_free[rig.idx[b]] = 1

    def run(r0, n, lr):
        r0 = torch.tensor(r0, dtype=torch.float32, device=DEV)
        r = r0.clone().requires_grad_(True); o = torch.optim.Adam([r], lr=lr)
        for _ in range(n):
            L_, _a = fit.loss(r, r0); o.zero_grad(); L_.backward(); r.grad *= mask_free; o.step()
        with torch.no_grad():
            return float(fit.loss(r, r0)[0])

    # short runs from the four best starts: silhouette-only fits have several minima (a frontal body can hide
    # behind the head in more than one way), keep the start that ends lowest
    with torch.no_grad():
        scored = sorted(((float(fit.loss(torch.tensor(r, dtype=torch.float32, device=DEV), torch.tensor(r, dtype=torch.float32, device=DEV))[0]), nm, r)
                         for nm, r in presets(rig, kind)), key=lambda x: x[0])[:4]
    ends = [(run(r, 80, 0.02), nm, r) for _, nm, r in scored]
    best = min(ends, key=lambda x: x[0])
    rv0 = torch.tensor(best[2], dtype=torch.float32, device=DEV)
    rv = rv0.clone().requires_grad_(True)
    params = [rv]
    if longlens:
        fit.logk = torch.tensor(math.log(4.0), device=DEV, requires_grad=True); params.append(fit.logk)
    opt = torch.optim.Adam(params, lr=0.02)
    for it in range(iters):
        L, a = fit.loss(rv, rv0)
        opt.zero_grad(); L.backward(); rv.grad *= mask_free; opt.step()
        if longlens:
            with torch.no_grad():
                fit.logk.clamp_(0.0, math.log(25.0))
        if it == iters // 2:
            for g in opt.param_groups:
                g['lr'] = 0.008
    if body_mode:
        # her head region (from the head-pinned placement, which the head camera gets right) is left out of the loss,
        # the model's head and ears are not rendered for it, and the body gets its own rigid placement
        with torch.no_grad():
            X0, _, _ = fit.place(rv)
            hm = fit.silhouette(X0, faces=fit.hfaces)
            hm = F.max_pool2d(hm[None, None], 2 * int(0.03 * max(fit.w, fit.h)) + 1, stride=1, padding=int(0.03 * max(fit.w, fit.h)))[0, 0]
            fit.lw = 1 - hm
            fit.rc = X0.mean(0)
        fit.fsel = fit.bfaces
        fit.prior_scale = float(os.environ.get('BODY_PRIOR', '1.0'))
        fit.rigid = torch.zeros(6, device=DEV, requires_grad=True)
        rvb0 = rv.detach().clone()
        rv = rvb0.clone().requires_grad_(True)
        opt = torch.optim.Adam([{'params': [rv], 'lr': 0.01}, {'params': [fit.rigid], 'lr': 0.004}])
        for it in range(iters):
            L, a = fit.loss(rv, rvb0)
            L = L + 0.005 * (fit.rigid[:3] ** 2).sum()
            opt.zero_grad(); L.backward(); rv.grad *= mask_free; opt.step()
    with torch.no_grad():
        L, a = fit.loss(rv, rv0)
        X, E, (Rr, pm, tm) = fit.place(rv)
    iou = fit.iou(a)
    with torch.no_grad():
        k, te = fit.cam_eff()
    k = float(k)
    if longlens:
        cam = Cam(cam.R, te.cpu().numpy(), cam.f * k, cam.cx, cam.cy, cam.W, cam.H)
        how += f'; long lens k = {k:.2f} (camera moved back, head scale kept)'
    if body_mode:
        how += '; body placed on its own (rigid offset from the head-pinned placement, head left out of the fit)'
    res = dict(photo=pid, camera=cam.dict(), camera_from=how,
               body_rigid=None if fit.rigid is None else dict(rigid=fit.rigid.detach().cpu().numpy().tolist(), c=fit.rc.cpu().numpy().tolist()), init=best[1], loss=float(L), iou=iou,
               rotvec=rv.detach().cpu().numpy().tolist(), head_align=dict(R=Rr.cpu().numpy().tolist(), pm=pm.cpu().numpy().tolist(),
                                                                       tm=tm.cpu().numpy().tolist(), s=fit.ss))
    (out / f'{pid}.json').write_text(json.dumps(res))
    # overlay at photo resolution
    a_full = fit.silhouette(X, cam.W, cam.H, 1.0).detach().cpu().numpy()
    ov = img.copy()
    for mm, col in (((mask > 127).astype(np.uint8), (0, 255, 255)), ((a_full > 0.5).astype(np.uint8), (255, 255, 0))):
        cs, _ = cv2.findContours(mm, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(ov, cs, -1, col, 2)
    tint = ov.copy(); tint[a_full > 0.5] = (tint[a_full > 0.5] * 0.6 + np.array([255, 200, 0]) * 0.4).astype(np.uint8)
    cv2.putText(tint, f'{pid}  IoU {iou:.3f}  init {best[1]}', (10, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
    cv2.imwrite(str(out / f'{pid}_fit.jpg'), tint, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--photos', required=True)
    ap.add_argument('--out', default=str(B46 / 'poses'))
    ap.add_argument('--rig', default=str(B46 / 'rig_v46.npz'))
    ap.add_argument('--kind', default='any')
    ap.add_argument('--iters', type=int, default=400)
    ap.add_argument('--body', action='store_true', help='after the head-pinned fit, place the body on its own (side views where her neck differs)')
    ap.add_argument('--longlens', action='store_true', help='fit a long-lens camera factor jointly (photos whose camera is a guessed-focal PnP)')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rig = Rig(a.rig)
    recs = records()
    for pid in a.photos.split(','):
        r = fit_one(rig, pid, recs[pid], out, a.kind, a.iters, a.longlens, a.body)
        print(pid, 'IoU', round(r['iou'], 3), 'init', r['init'], r['camera_from'], flush=True)


if __name__ == '__main__':
    main()
