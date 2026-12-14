"""Floor-constrained render-and-compare registration of food-camera sightings to a generated splat.

Model -> world:  X_w = Rz(yaw) Rx(pitch) Ry(roll) (s * P) + (x, y, dz)
  P      asset points, z-up, recentred so the opaque body's footprint centre is (0, 0) and its lowest point z = 0
  s      her size in tiles per asset unit: ONE number shared by every frame
  x, y   where she stands on the tile floor; yaw from the view label, searched around it
  pitch, roll, dz   small, with priors (crouching tilts the shoulders; the asset's "floor" is a percentile)
World -> crop camera is fixed by the calibration (frames.py), so each candidate is one gsplat camera.

Score: soft silhouette IoU against her SAM mask on valid crop pixels, ignoring a thin band at the mask edge (fur halo).
Coarse-to-fine: a yaw grid of short refinements at 128 px, the best few refined at 256 px, final IoU at 320 px.
Optional second stage adds a robust photometric term (asset colour through a per-frame affine colour map).
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from .splat import Splat

VIEW_DEG = {'front': 0, 'front-left': 45, 'left': 90, 'rear-left': 135, 'rear': 180,
            'rear-right': -135, 'right': -90, 'front-right': -45}
PRIOR_TILT = math.radians(8)
PRIOR_DZ = 0.02  # tiles


def wrap(a):
    return (a + math.pi) % (2 * math.pi) - math.pi


@dataclass
class Asset:
    splat: Splat         # recentred (floor at z=0, footprint centre at x=y=0), unit scale
    h_c: float           # opacity-weighted centroid height (asset units)
    offset: torch.Tensor  # what was subtracted from the raw means


def prepare_asset(raw: Splat, floor_pct=0.5) -> Asset:
    op = torch.sigmoid(raw.opacity)
    m = raw.means[op > 0.5]
    z0 = torch.quantile(m[:, 2], floor_pct / 100)
    cxy = m[:, :2].median(0).values
    off = torch.stack([cxy[0], cxy[1], z0])
    s = Splat(raw.means - off, raw.quats, raw.log_scales, raw.opacity, raw.sh0, raw.shN)
    w = op[:, None]
    h_c = float(((s.means[:, 2:] * w).sum() / w.sum()))
    return Asset(s, h_c, off)


def scaled(splat: Splat, s):
    s = torch.as_tensor(s, dtype=torch.float32, device=splat.means.device)
    return Splat(splat.means * s, splat.quats, splat.log_scales + torch.log(s), splat.opacity, splat.sh0, splat.shN)


def pose_mats(p):
    """p (B,6) = x, y, dz, yaw, pitch, roll -> (B,4,4) world_from_model (rigid)."""
    x, y, dz, yaw, pitch, roll = p.unbind(1)
    c, s = torch.cos, torch.sin
    o, z = torch.ones_like(x), torch.zeros_like(x)
    Rz = torch.stack([c(yaw), -s(yaw), z, s(yaw), c(yaw), z, z, z, o], 1).reshape(-1, 3, 3)
    Rx = torch.stack([o, z, z, z, c(pitch), -s(pitch), z, s(pitch), c(pitch)], 1).reshape(-1, 3, 3)
    Ry = torch.stack([c(roll), z, s(roll), z, o, z, -s(roll), z, c(roll)], 1).reshape(-1, 3, 3)
    M = torch.zeros(p.shape[0], 4, 4, device=p.device)
    M[:, :3, :3] = Rz @ Rx @ Ry
    M[:, :3, 3] = torch.stack([x, y, dz], 1)
    M[:, 3, 3] = 1
    return M


def render_views(splat: Splat, viewmats, Ks, res, colors=None, sh=False):
    """Batched gsplat render; viewmats (B,4,4) model->crop, Ks (B,3,3) at 'res'. Returns rgb (B,H,W,C), alpha (B,H,W)."""
    from gsplat import rasterization
    if colors is None:
        colors = splat.rgb
    out, alpha, _ = rasterization(splat.means, splat.quats, torch.exp(splat.log_scales), torch.sigmoid(splat.opacity),
                                  colors, viewmats, Ks, res, res, eps2d=0.1, rasterize_mode='antialiased',
                                  near_plane=0.01, packed=True)
    return out, alpha[..., 0]


def chunk_for(n_gauss, base, ref=270_000):
    """Cameras per rasteriser call, scaled so big splats (ReconViaGen: ~900k) stay within a few GB."""
    return max(2, int(base * ref / max(n_gauss, 1)))


def k_at(K, res, full):
    K = K.clone()
    K[..., :2, :] *= res / full
    return K


@dataclass
class Target:
    """One sighting at a working resolution."""
    mask: torch.Tensor   # (H,W) float 0..1
    weight: torch.Tensor  # (H,W) 1 on valid pixels away from the mask edge
    img: torch.Tensor    # (H,W,3) 0..1


def make_target(crop, res, band_px=1.5, device='cuda'):
    full = crop['mask'].shape[0]
    m = cv2.resize(crop['mask'].astype(np.float32) / 255, (res, res), interpolation=cv2.INTER_AREA)
    v = cv2.resize(crop['valid'].astype(np.float32), (res, res), interpolation=cv2.INTER_AREA) > 0.99
    hard = (m > 0.5).astype(np.uint8)
    edge = cv2.morphologyEx(hard, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)) > 0
    if band_px > 1:
        k = int(2 * round(band_px) + 1)
        edge = cv2.dilate(edge.astype(np.uint8), np.ones((k, k), np.uint8)) > 0
    w = (v & ~edge).astype(np.float32)
    img = cv2.resize(crop['img'], (res, res), interpolation=cv2.INTER_AREA).astype(np.float32) / 255
    t = lambda a: torch.tensor(a, device=device)
    return Target(t(m), t(w), t(img))


def soft_iou(alpha, mask, w):
    inter = (alpha * mask * w).sum((-1, -2))
    union = ((alpha + mask - alpha * mask) * w).sum((-1, -2))
    return inter / union.clamp_min(1e-6)


def hard_iou(alpha, mask, w):
    a, m = (alpha > 0.5).float(), (mask > 0.5).float()
    return ((a * m * w).sum((-1, -2)) / (((a + m - a * m).clamp(max=1)) * w).sum((-1, -2)).clamp_min(1)).float()


def affine_fit(src, dst, wts, lam=1e-2):
    """Per-view 3x4 colour map dst ~ [src,1] A (weighted least squares, ridge toward identity). src,dst (B,P,3), wts (B,P)."""
    X = torch.cat([src, torch.ones_like(src[..., :1])], -1)
    W = wts[..., None]
    I = torch.zeros(4, 3, device=src.device)
    I[:3] = torch.eye(3, device=src.device)
    n = wts.sum(-1).clamp_min(1)[:, None, None]
    A = (X * W).transpose(1, 2) @ X / n + lam * torch.eye(4, device=src.device)
    b = (X * W).transpose(1, 2) @ dst / n + lam * I
    return torch.linalg.solve(A, b)


def photo_loss(rgb, alpha, tg_img, tg_mask, w):
    """Robust colour residual inside both silhouettes after a closed-form affine colour map (detached)."""
    B = rgb.shape[0]
    both = (alpha.detach() > 0.5).float() * (tg_mask > 0.5).float() * w
    src, dst, ww = rgb.reshape(B, -1, 3), tg_img.reshape(B, -1, 3), both.reshape(B, -1)
    A = affine_fit(src.detach(), dst, ww)
    pred = torch.cat([src, torch.ones_like(src[..., :1])], -1) @ A
    r = torch.sqrt(((pred - dst) ** 2).sum(-1) + 1e-4)
    return (r * ww).sum(-1) / ww.sum(-1).clamp_min(1)


class Registrar:
    def __init__(self, asset: Asset, s: float, device='cuda'):
        self.asset, self.dev = asset, device
        self.set_scale(s)

    def set_scale(self, s):
        self.s = float(s)
        self.sp = scaled(self.asset.splat, self.s)

    def init_pose(self, crop, K_full, Vw, yaw):
        """x, y from the mask centroid ray meeting the plane at her centroid height."""
        ys, xs = np.nonzero(crop['mask'] > 127)
        p = np.array([xs.mean() + 0.5, ys.mean() + 0.5, 1.0])
        d_crop = np.linalg.solve(K_full, p)
        R, t = Vw[:3, :3], Vw[:3, 3]
        C = -R.T @ t
        d = R.T @ d_crop
        zc = self.s * self.asset.h_c
        lam = (zc - C[2]) / d[2] if d[2] < -1e-6 else 1.0 / max(np.linalg.norm(d[:2]), 1e-6)
        P = C + lam * d
        return [P[0], P[1], 0.0, yaw, 0.0, 0.0]

    def label_yaw(self, x, y, Vw, view_deg, phi0):
        R, t = Vw[:3, :3], Vw[:3, 3]
        C = -R.T @ t
        beta = math.atan2(C[1] - y, C[0] - x)
        return wrap(beta - math.radians(view_deg) - phi0)

    def optimise(self, poses, Vws, Ks, targets, res, iters, step=(0.006, 0.025), photo=0.0, scale_grad=False,
                 chunk=48):
        """poses (B,6) init; Vws, Ks (B,4,4),(B,3,3) at full crop res; targets: list of Target at res.
        Adam on a rescaled parameter (p = p0 + step * q, lr 1, cosine decay), so 'step' is the first move per
        iteration: tiles for x, y (dz a third of it), radians for yaw (tilts half of it).
        Returns refined poses (B,6); with scale_grad also moves the shared scale (self.s)."""
        B = poses.shape[0]
        p0 = torch.as_tensor(np.asarray(poses), dtype=torch.float32, device=self.dev)
        scl = torch.tensor([step[0], step[0], step[0] / 3, step[1], step[1] / 2, step[1] / 2], device=self.dev)
        q = torch.zeros_like(p0, requires_grad=True)
        logs = torch.zeros((), device=self.dev, requires_grad=True)
        Vw = torch.as_tensor(np.asarray(Vws), dtype=torch.float32, device=self.dev)
        K = k_at(torch.as_tensor(np.asarray(Ks), dtype=torch.float32, device=self.dev), res, 640)
        mk = torch.stack([t.mask for t in targets]); w = torch.stack([t.weight for t in targets])
        im = torch.stack([t.img for t in targets])
        opt = torch.optim.Adam([q, logs] if scale_grad else [q], lr=1.0)
        chunk = chunk_for(self.asset.splat.n, chunk)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, iters, eta_min=0.05)
        for it in range(iters):
            opt.zero_grad()
            for a in range(0, B, chunk):
                sp = scaled(self.asset.splat, self.s * torch.exp(0.01 * logs)) if scale_grad else self.sp
                sl = slice(a, a + chunk)
                p = p0[sl] + scl * q[sl]
                rgb, al = render_views(sp, Vw[sl] @ pose_mats(p), K[sl], res)
                l = 1 - soft_iou(al, mk[sl], w[sl])
                if photo > 0:
                    l = l + photo * photo_loss(rgb, al, im[sl], mk[sl], w[sl])
                l = l + 1e-3 * ((p[:, 4] ** 2 + p[:, 5] ** 2) / (2 * PRIOR_TILT ** 2) + p[:, 2] ** 2 / (2 * PRIOR_DZ ** 2))
                l.sum().backward(retain_graph=False)
            opt.step(); sched.step()
        if scale_grad:
            self.set_scale(self.s * float(torch.exp(0.01 * logs.detach())))
        return (p0 + scl * q).detach().cpu().numpy()

    def evaluate(self, poses, Vws, Ks, targets, res, chunk=48, photo=True):
        p = torch.as_tensor(poses, dtype=torch.float32, device=self.dev)
        Vw = torch.as_tensor(Vws, dtype=torch.float32, device=self.dev)
        K = k_at(torch.as_tensor(Ks, dtype=torch.float32, device=self.dev), res, 640)
        out = {'soft': [], 'hard': [], 'photo': []}
        chunk = chunk_for(self.sp.n, chunk)
        with torch.no_grad():
            for a in range(0, p.shape[0], chunk):
                sl = slice(a, a + chunk)
                rgb, al = render_views(self.sp, Vw[sl] @ pose_mats(p[sl]), K[sl], res)
                mk = torch.stack([t.mask for t in targets[sl]]); w = torch.stack([t.weight for t in targets[sl]])
                out['soft'].append(soft_iou(al, mk, w)); out['hard'].append(hard_iou(al, mk, w))
                if photo:
                    im = torch.stack([t.img for t in targets[sl]])
                    out['photo'].append(photo_loss(rgb, al, im, mk, w))
        return {k: torch.cat(v).cpu().numpy() for k, v in out.items() if v}


# ----------------------------------------------------------------------------------------------------------------
# driver: global scale + heading offset on a calibration subset, then every frame of the posture

def _cam_centre(Vw):
    return -Vw[:3, :3].T @ Vw[:3, 3]


def label_yaw(Vw, x, y, view, phi0):
    C = _cam_centre(Vw)
    return wrap(math.atan2(C[1] - y, C[0] - x) - math.radians(VIEW_DEG[view]) - phi0)


def grid_search(R: Registrar, crops, targets, yaws_per_frame, res, iters, photo=0.0):
    """yaws_per_frame: list of lists of yaw inits. Returns per-frame list of (pose, soft IoU, photo) candidates."""
    P, V, K, T, owner = [], [], [], [], []
    for i, (c, t, ys) in enumerate(zip(crops, targets, yaws_per_frame)):
        for y in ys:
            P.append(R.init_pose(c, c['K'], c['Vw'], y)); V.append(c['Vw']); K.append(c['K']); T.append(t); owner.append(i)
    P = R.optimise(np.array(P), np.array(V), np.array(K), T, res, iters, photo=photo)
    ev = R.evaluate(P, np.array(V), np.array(K), T, res)
    out = [[] for _ in crops]
    for j, i in enumerate(owner):
        out[i].append((P[j], float(ev['soft'][j]), float(ev['photo'][j])))
    return out


def calibrate(asset, rows, crops, log=print, scales=(0.45, 0.55, 0.65, 0.75, 0.85, 1.0, 1.15), nyaw=12, photo_w=0.5):
    """Pick the shared scale s and the asset's heading offset phi0 (where its nose points, asset frame) on a subset.
    Score of (s, phi0) = mean over frames of the best candidate whose yaw lies within 45 deg of what the frame's
    human view label implies, candidate score = soft IoU - photo_w * photometric residual."""
    T128 = [make_target(c, 128) for c in crops]
    table = {}
    for s in scales:
        R = Registrar(asset, s)
        cand = grid_search(R, crops, T128, [[k * 2 * math.pi / nyaw for k in range(nyaw)]] * len(crops), 128, 40)
        best = None
        for phi in np.radians(np.arange(0, 360, 10)):
            tot = 0
            for r, c, cs in zip(rows, crops, cand):
                ok = [iou - photo_w * ph for p, iou, ph in cs
                      if abs(wrap(p[3] - label_yaw(c['Vw'], p[0], p[1], r['view'], phi))) < math.radians(45)]
                tot += max(ok) if ok else 0
            tot /= len(rows)
            if best is None or tot > best[0]:
                best = (tot, float(phi))
        table[s] = dict(score=best[0], phi0=best[1], cand=cand)
        log(f'calib s={s:.2f}  best phi0={math.degrees(best[1]):.0f}  score={best[0]:.3f}')
    s0 = max(table, key=lambda k: table[k]['score'])
    phi0 = table[s0]['phi0']
    # refine s by gradient over the in-window best candidates (silhouette + photometric, 256 px)
    R = Registrar(asset, s0)
    P = []
    for r, c, cs in zip(rows, crops, table[s0]['cand']):
        ok = [(iou - photo_w * ph, p) for p, iou, ph in cs
              if abs(wrap(p[3] - label_yaw(c['Vw'], p[0], p[1], r['view'], phi0))) < math.radians(45)]
        P.append(max(ok, key=lambda z: z[0])[1] if ok else R.init_pose(c, c['K'], c['Vw'], label_yaw(c['Vw'], 0, 0, r['view'], phi0)))
    T256 = [make_target(c, 256) for c in crops]
    V, K = np.array([c['Vw'] for c in crops]), np.array([c['K'] for c in crops])
    P = R.optimise(np.array(P), V, K, T256, 256, 120, photo=photo_w, scale_grad=True)
    ev = R.evaluate(P, V, K, T256, 256)
    log(f'calib refined s={R.s:.4f} (grid {s0}), phi0={math.degrees(phi0):.0f}, subset soft IoU median {np.median(ev["soft"]):.3f}')
    return R.s, phi0, {str(k): dict(score=v['score'], phi0_deg=math.degrees(v['phi0'])) for k, v in table.items()}


def register_frames(asset, s, phi0, rows, crops, log=print, photo_w=0.5, offsets_deg=(-60, -30, 0, 30, 60)):
    """Every frame: yaw inits around its label, 128 px silhouette fit, best two refined at 256 px with the
    photometric term, scored at 320 px. Returns one dict per frame."""
    R = Registrar(asset, s)
    inits = []
    for r, c in zip(rows, crops):
        p = R.init_pose(c, c['K'], c['Vw'], 0.0)
        y0 = label_yaw(c['Vw'], p[0], p[1], r['view'], phi0)
        inits.append([y0 + math.radians(o) for o in offsets_deg])
    out = []
    B = 24
    for a in range(0, len(rows), B):
        rr, cc = rows[a:a + B], crops[a:a + B]
        T128 = [make_target(c, 128) for c in cc]
        cand = grid_search(R, cc, T128, inits[a:a + B], 128, 40)
        P, V, K, owner = [], [], [], []
        for i, cs in enumerate(cand):
            for p, iou, ph in sorted(cs, key=lambda z: -(z[1] - photo_w * z[2]))[:2]:
                P.append(p); V.append(cc[i]['Vw']); K.append(cc[i]['K']); owner.append(i)
        T256 = [make_target(cc[i], 256) for i in owner]
        P = R.optimise(np.array(P), np.array(V), np.array(K), T256, 256, 60, step=(0.003, 0.012), photo=photo_w)
        T320 = [make_target(cc[i], 320) for i in owner]
        ev = R.evaluate(P, np.array(V), np.array(K), T320, 320)
        for i, (r, c) in enumerate(zip(rr, cc)):
            js = [j for j, o in enumerate(owner) if o == i]
            j = max(js, key=lambda j: ev['soft'][j] - photo_w * ev['photo'][j])
            p = P[j]
            lab = label_yaw(c['Vw'], p[0], p[1], r['view'], phi0)
            mvalid = float(((c['mask'] > 127) & c['valid']).sum() / max((c['mask'] > 127).sum(), 1))
            out.append(dict(id=r['id'], pose=[float(x) for x in p], soft_iou=float(ev['soft'][j]),
                            hard_iou=float(ev['hard'][j]), photo=float(ev['photo'][j]),
                            yaw_vs_label_deg=math.degrees(wrap(p[3] - lab)),
                            tilt_deg=[math.degrees(p[4]), math.degrees(p[5])], dz=float(p[2])))
        log(f'registered {min(a + B, len(rows))}/{len(rows)}')
    return out


def refine_poses(asset: Asset, s, sh0, crops, poses, photo=2.0, iters=60, res=256):
    """Photometric re-registration against a model whose colours are sh0 (e.g. the current fused state): small steps
    from the given poses, silhouette + strong robust colour term. Returns poses (B,6) and 320 px scores."""
    from dataclasses import replace
    R = Registrar(Asset(replace(asset.splat, sh0=sh0), asset.h_c, asset.offset), s)
    T = [make_target(c, res) for c in crops]
    V, K = np.array([c['Vw'] for c in crops]), np.array([c['K'] for c in crops])
    P = R.optimise(np.array(poses), V, K, T, res, iters, step=(0.002, 0.008), photo=photo)
    ev = R.evaluate(P, V, K, [make_target(c, 320) for c in crops], 320)
    return P, ev
