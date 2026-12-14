"""Fit the food-camera lens and floor from the tile grid.

  python -m emma3d.calib.fit [--work data/calib/work] [--out data/calib/tapo_c120.json]

Inputs: per-epoch median backgrounds (data/calib/work/median_<epoch>.png, made by emma3d.calib.stability).
Model: Kannala-Brandt fisheye (fx = fy, principal point, k1..k4 subset), one shared lens, one floor pose per
camera epoch. World = tile grid (tile edge = 1), z up, origin at the corner the epoch-B view calls X1.
Observations: X-junction tile corners (seeded by hand, refined with cornerSubPix) and tile-edge points found
automatically along the predicted grid lines (signed dark/light step, sub-pixel).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from scipy.optimize import least_squares

from .camera import Lens, _rodrigues

ROOT = Path(__file__).resolve().parents[2]
W, H = 2560, 1440
# Hand seeds (pixels, +-15 px) of X-junction tile corners, keyed by grid coordinate (u, v).
# Tile (i, j) = [i, i+1] x [j, j+1] is DARK when i + j is even.
SEEDS = {
    "A": {(0, 1): (1584, 313), (1, 1): (2243, 428), (1, 0): (2076, 947)},
    "B": {(0, 0): (929, 636), (0, 1): (1420, 316), (1, 1): (2086, 456), (1, 0): (1895, 964)},
}
INIT_ONLY = {"A": {(0, 0): (1095, 690)}}  # under the water bowl in epoch A: used to initialise only
MASK_TS = (0, 0, 1000, 80)  # burnt-in timestamp x0, y0, x1, y1
# Straight scene lines (not on the floor grid), seeded by hand with a rough polyline; the edge is then traced
# automatically. Used as plumb lines (straight in 3D); the "vertical" ones also test the floor orientation.
STRAIGHT = {
    "A": {"baseboard_top": [(208, 800), (688, 536), (1184, 240)], "casing_left": [(1128, 0), (1169, 231)],
          "jamb_left": [(2356, 5), (2356, 240)], "jamb_right": [(2456, 5), (2456, 125)]},
    "B": {"baseboard_top": [(60, 750), (528, 512), (1015, 230)], "casing_left": [(984, 0), (1012, 212)],
          "jamb_left": [(2230, 5), (2230, 280)], "jamb_right": [(2334, 5), (2334, 190)]},
}
VERTICAL = ("casing_left", "jamb_left", "jamb_right")


def gray(img):
    return cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32), (0, 0), 1.2)


def refine_corners(g, pts, win=15):
    c = np.float32(pts).reshape(-1, 1, 2).copy()
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 100, 0.005)
    return cv2.cornerSubPix(g, c, (win, win), (-1, -1), crit).reshape(-1, 2).astype(float)


# ---------------------------------------------------------------- model / parameters
class Model:
    """Packs lens + per-epoch poses into a vector. free: subset of ['f','c','k1','k2','k3','k4']."""

    def __init__(self, epochs, free=("f", "k1", "k2")):
        self.epochs = list(epochs)
        self.free = list(free)
        self.lens = dict(f=1420.0, cx=(W - 1) / 2, cy=(H - 1) / 2, k=np.zeros(4))
        self.pose = {e: (np.zeros(3), np.array([0, 0, 3.0])) for e in self.epochs}

    def vec(self):
        v = []
        L = self.lens
        if "f" in self.free: v.append(L["f"])
        if "c" in self.free: v += [L["cx"], L["cy"]]
        for i in range(4):
            if f"k{i+1}" in self.free: v.append(L["k"][i])
        for e in self.epochs:
            v += list(self.pose[e][0]) + list(self.pose[e][1])
        return np.array(v, float)

    def set(self, v):
        v = list(v)
        L = self.lens
        if "f" in self.free: L["f"] = v.pop(0)
        if "c" in self.free: L["cx"], L["cy"] = v.pop(0), v.pop(0)
        k = L["k"].copy()
        for i in range(4):
            if f"k{i+1}" in self.free: k[i] = v.pop(0)
        L["k"] = k
        for e in self.epochs:
            self.pose[e] = (np.array(v[:3]), np.array(v[3:6]))
            v = v[6:]

    def lens_obj(self):
        L = self.lens
        return Lens(L["f"], L["f"], L["cx"], L["cy"], L["k"], W, H)

    def project(self, e, Xw):
        R = _rodrigues(self.pose[e][0])
        Xc = np.asarray(Xw, float) @ R.T + self.pose[e][1]
        return self.lens_obj().project(Xc), Xc[..., 2]

    def floor(self, e, uv):
        R = _rodrigues(self.pose[e][0]); t = self.pose[e][1]
        d = self.lens_obj().unproject(uv) @ R
        C = -R.T @ t
        s = -C[2] / d[..., 2]
        return C + s[..., None] * d


def init_pose(model, e, pts):
    """IPPE on rays from the current lens."""
    gw = np.array([[u, v, 0.0] for (u, v) in pts], float)
    r = model.lens_obj().unproject(np.array(list(pts.values()), float))
    n = (r[:, :2] / r[:, 2:]).astype(np.float64)
    ok, rvec, tvec = cv2.solvePnP(gw, n, np.eye(3), None, flags=cv2.SOLVEPNP_IPPE)
    model.pose[e] = (rvec.ravel(), tvec.ravel())


# ---------------------------------------------------------------- edges along predicted grid lines
def bilinear(img, x, y):
    return cv2.remap(img, x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR,
                     borderMode=cv2.BORDER_CONSTANT, borderValue=np.nan)


# Visible tile edges (axis, k): (s_min, s_max) along the line, from looking at both epochs. Not used: the
# doorway threshold (v = 2, a floor-material change that may not be a tile edge), anything under the
# baseboard, door or wall.
LINES = {("u", 0): (-2.0, 2.0), ("u", 1): (-2.0, 2.0), ("v", 0): (-0.6, 3.0), ("v", 1): (-0.6, 3.0)}


def find_edges(model, e, g, radius=12.0, step_px=10.0, lines=None):
    """Returns list of (axis, k, x, y): observed tile-edge points near the predicted lines axis=k."""
    lines = LINES if lines is None else lines
    span = (min(k for _, k in lines), max(k for _, k in lines))
    out = []
    for axis in ("u", "v"):
        for k in range(span[0], span[1] + 1):
            if (axis, k) not in lines:
                continue
            s = np.arange(*lines[(axis, k)], 0.002)
            P = np.stack([np.full_like(s, k), s, 0 * s], 1) if axis == "u" else np.stack([s, np.full_like(s, k), 0 * s], 1)
            uv, z = model.project(e, P)
            inside = (z > 0) & (uv[:, 0] > 20) & (uv[:, 0] < W - 20) & (uv[:, 1] > 20) & (uv[:, 1] < H - 20)
            if inside.sum() < 10:
                continue
            # resample to ~step_px spacing in the image
            idx = np.where(inside)[0]
            arc = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(uv[idx], axis=0), axis=1))])
            pick = idx[np.searchsorted(arc, np.arange(0, arc[-1], step_px))]
            for i in pick:
                sv = s[i]
                if abs(sv - round(sv)) < 0.03:  # skip right at corners
                    continue
                p = uv[i]
                q = model.project(e, P[i] + (np.array([0, 1e-3, 0]) if axis == "u" else np.array([1e-3, 0, 0])))[0]
                tdir = (q - p) / np.linalg.norm(q - p)
                n = np.array([-tdir[1], tdir[0]])
                # which side is dark? tile parity on the +n side
                off = np.array([1e-3, 0, 0]) if axis == "u" else np.array([0, 1e-3, 0])
                pp = model.project(e, P[i] + off)[0]
                plus_is_higher = (pp - p) @ n > 0  # +n side has the larger u (axis u) / v (axis v)
                a, b = (k, np.floor(sv)) if axis == "u" else (np.floor(sv), k)
                hi_tile_dark = (int(a) + int(b)) % 2 == 0  # tile [k,k+1] (or [.,.]) on the high side
                sign = -1.0 if (hi_tile_dark == plus_is_higher) else 1.0  # +n side dark -> intensity drops
                t = np.arange(-radius - 14, radius + 14.01, 0.5)
                xs, ys = p[0] + t * n[0], p[1] + t * n[1]
                if (xs.min() < 2 or ys.min() < 2 or xs.max() > W - 3 or ys.max() > H - 3):
                    continue
                if np.any((xs < MASK_TS[2]) & (ys < MASK_TS[3])):
                    continue
                prof = bilinear(g, xs[None], ys[None]).ravel()
                d = sign * np.gradient(prof, 0.5)
                core = np.abs(t) <= radius
                j = np.where(core)[0][np.argmax(d[core])]
                if d[j] < 3.0 or j < 1 or j >= len(t) - 1:
                    continue
                lo = prof[(t > t[j] - 14) & (t < t[j] - 4)]
                hi = prof[(t > t[j] + 4) & (t < t[j] + 14)]
                step = sign * (hi.mean() - lo.mean())
                if step < 25 or lo.std() > 12 or hi.std() > 12:
                    continue
                # second-strongest same-sign peak away from j must be weak (no ambiguous edges)
                far = core & (np.abs(t - t[j]) > 4)
                if far.any() and d[far].max() > 0.5 * d[j]:
                    continue
                y0, y1, y2 = d[j - 1], d[j], d[j + 1]
                den = y0 - 2 * y1 + y2
                sub = 0.5 * (y0 - y2) / den if abs(den) > 1e-9 else 0.0
                tt = t[j] + 0.5 * np.clip(sub, -1, 1)
                out.append((axis, k, p[0] + tt * n[0], p[1] + tt * n[1]))
    return out


def _edge_along(g, pts, normals, radius, sign=None):
    """Strongest step along each normal; returns sub-pixel points (nan where weak) and the step signs."""
    t = np.arange(-radius, radius + 0.01, 0.5)
    xs = pts[:, :1] + t[None] * normals[:, :1]
    ys = pts[:, 1:] + t[None] * normals[:, 1:]
    prof = bilinear(g, xs, ys)
    d = np.gradient(prof, 0.5, axis=1)
    if sign is None:
        j0 = np.nanargmax(np.abs(np.nan_to_num(d)), axis=1)
        sign = np.sign(np.nanmedian(d[np.arange(len(d)), j0]))
    d = np.nan_to_num(sign * d, nan=-1e9)
    j = np.clip(np.argmax(d, axis=1), 1, len(t) - 2)
    i = np.arange(len(d))
    y0, y1, y2 = d[i, j - 1], d[i, j], d[i, j + 1]
    den = y0 - 2 * y1 + y2
    sub = np.where(np.abs(den) > 1e-9, 0.5 * (y0 - y2) / np.where(np.abs(den) > 1e-9, den, 1), 0)
    tt = t[j] + 0.5 * np.clip(sub, -1, 1)
    out = pts + tt[:, None] * normals
    out[(y1 < 4.0) | (j <= 1) | (j >= len(t) - 2)] = np.nan
    return out, sign


def great_circle(rays):
    """Plane through the camera centre best containing the rays: unit normal."""
    return np.linalg.svd(rays, full_matrices=False)[2][-1]


def robust_circle(lens, pts, tol=2.0, trials=400):
    """RANSAC great circle through point pairs, then least squares on the inliers."""
    r = lens.unproject(pts)
    rng = np.random.default_rng(0)
    best = np.zeros(len(r), bool)
    for _ in range(trials):
        i, j = rng.choice(len(r), 2, replace=False)
        if np.linalg.norm(pts[i] - pts[j]) < 30:
            continue
        n = np.cross(r[i], r[j]); n /= np.linalg.norm(n)
        inl = np.abs(lens.fx * np.arcsin(np.clip(r @ n, -1, 1))) < tol
        if inl.sum() > best.sum():
            best = inl
    if best.sum() < 3:
        return np.array([0.0, 0.0, 1.0]), best
    for _ in range(2):
        n = great_circle(r[best])
        best = np.abs(lens.fx * np.arcsin(np.clip(r @ n, -1, 1))) < tol
    return n, best


def trace_straight(g, lens, seeds, step=6.0):
    """Edge points along a hand-seeded straight scene line, refined twice along the lens-predicted curve."""
    seeds = np.asarray(seeds, float)
    seg = np.concatenate([np.linspace(a, b, max(2, int(np.linalg.norm(b - a) / step)), endpoint=False)
                          for a, b in zip(seeds[:-1], seeds[1:])] + [seeds[-1:]])
    tg = np.gradient(seg, axis=0); tg /= np.linalg.norm(tg, axis=1, keepdims=True)
    nrm = np.stack([-tg[:, 1], tg[:, 0]], 1)
    gb = cv2.GaussianBlur(g, (0, 0), 3.0)  # coarse pass ignores wood grain
    pts, sign = _edge_along(gb, seg, nrm, 40.0)
    for radius in (8.0, 4.0, 3.0):
        ok = np.all(np.isfinite(pts), 1) & ~((pts[:, 0] < MASK_TS[2]) & (pts[:, 1] < MASK_TS[3] + 10))
        pts = pts[ok]
        if len(pts) < 8:
            return pts
        n, keep = robust_circle(lens, pts)
        pts = pts[keep]
        if len(pts) < 8:
            return pts
        # predicted curve: project the great circle, sample it over the observed extent
        r = lens.unproject(pts)
        a = r[0] - n * (r[0] @ n); a /= np.linalg.norm(a); b = np.cross(n, a)
        ang = np.arctan2(r @ b, r @ a)
        th = np.linspace(ang.min(), ang.max(), max(8, int(np.ptp(ang) * lens.fx / step)))
        curve = lens.project(np.outer(np.cos(th), a) + np.outer(np.sin(th), b))
        if (curve[-1] - curve[0]) @ (seeds[-1] - seeds[0]) < 0:  # keep the seed direction (step sign)
            curve = curve[::-1]
        tg = np.gradient(curve, axis=0); tg /= np.linalg.norm(tg, axis=1, keepdims=True)
        pts, _ = _edge_along(g, curve, np.stack([-tg[:, 1], tg[:, 0]], 1), radius, sign)
    ok = np.all(np.isfinite(pts), 1) & ~((pts[:, 0] < MASK_TS[2]) & (pts[:, 1] < MASK_TS[3] + 10))
    pts = pts[ok]
    if len(pts) >= 8:
        pts = pts[robust_circle(lens, pts)[1]]
    return pts


def straight_resid(lens, pts):
    """Per-point distance (approx. px) of the rays from their best great circle; also the circle normal."""
    r = lens.unproject(pts)
    n = great_circle(r)
    return lens.fx * np.arcsin(np.clip(r @ n, -1, 1)), n


# ---------------------------------------------------------------- residuals
def residuals(v, model, corners, edges, straight=None, sig_c=0.5, sig_e=1.0, sig_s=1.0):
    model.set(v)
    res = []
    if straight:
        lens = model.lens_obj()
        for e, lines in straight.items():
            for name, pts in lines.items():
                if len(pts) >= 8:
                    res.append(straight_resid(lens, pts)[0] / sig_s)
    for e, cs in corners.items():
        if not cs:
            continue
        gw = np.array([[u, vv, 0.0] for (u, vv) in cs], float)
        obs = np.array(list(cs.values()), float)
        res.append(((model.project(e, gw)[0] - obs) / sig_c).ravel())
    for e, es in edges.items():
        if not es:
            continue
        ax = np.array([a == "u" for a, *_ in es])
        kk = np.array([k for _, k, *_ in es], float)
        obs = np.array([(x, y) for *_, x, y in es], float)
        F = model.floor(e, obs)
        foot = F.copy()
        foot[ax, 0] = kk[ax]
        foot[~ax, 1] = kk[~ax]
        foot[:, 2] = 0
        tang = np.where(ax[:, None], [0, 1e-3, 0], [1e-3, 0, 0])
        q = model.project(e, foot)[0]
        q2 = model.project(e, foot + tang)[0]
        td = q2 - q
        td /= np.linalg.norm(td, axis=1, keepdims=True)
        n = np.stack([-td[:, 1], td[:, 0]], 1)
        r = np.sum((q - obs) * n, 1)
        res.append(np.nan_to_num(r, nan=50.0) / sig_e)
    return np.concatenate(res)


def edge_resid_px(model, e, es):
    if not es:
        return np.zeros(0)
    m = Model([e], [])
    m.lens = model.lens; m.pose = {e: model.pose[e]}
    return residuals(m.vec(), m, {}, {e: es})


def solve(model, corners, edges, straight=None, loss="soft_l1"):
    r = least_squares(residuals, model.vec(), args=(model, corners, edges, straight), loss=loss, f_scale=2.0,
                      x_scale="jac", max_nfev=400)
    model.set(r.x)
    # covariance (Gauss-Newton, unit-variance residuals after scaling by the RMS)
    J = r.jac
    dof = max(1, len(r.fun) - len(r.x))
    s2 = float(np.sum(r.fun ** 2) / dof)
    try:
        cov = np.linalg.inv(J.T @ J) * s2
    except np.linalg.LinAlgError:
        cov = np.full((len(r.x), len(r.x)), np.nan)
    return r, cov


def calibrate(meds, free=("f", "c", "k1", "k2"), hold=None, rounds=((30, 10), (10, 6), (6, 6)), verbose=True,
              lines=None, use_straight=True):
    """meds: {epoch: gray image}. hold: optional (epoch, (u,v)) corner to leave out together with the edge
    points within 150 px of it. use_straight: add the plumb lines in STRAIGHT as constraints.
    Returns model, corners, edges, straight, result, cov, held."""
    model = Model(meds.keys(), free=free)
    corners = {}
    for e, g in meds.items():
        sd = SEEDS[e]
        corners[e] = dict(zip(sd.keys(), map(tuple, refine_corners(g, list(sd.values())))))
        init = dict(corners[e]); init.update(INIT_ONLY.get(e, {}))
        init_pose(model, e, init)
    held = None
    if hold is not None:
        held = (hold[0], hold[1], corners[hold[0]].pop(hold[1]))
    # pose-only first, lens at the equidistant 103-degree guess
    m0 = Model(meds.keys(), free=())
    m0.pose = model.pose
    solve(m0, corners, {})
    model.pose = m0.pose
    edges = {}
    for radius, step in rounds:
        edges = {e: find_edges(model, e, g, radius=radius, step_px=step, lines=lines) for e, g in meds.items()}
        if held is not None:
            e0, _, p0 = held
            edges[e0] = [x for x in edges[e0] if np.hypot(x[2] - p0[0], x[3] - p0[1]) > 150]
        straight = None
        if use_straight:
            lens = model.lens_obj()
            straight = {e: {k: trace_straight(meds[e], lens, s) for k, s in STRAIGHT[e].items()} for e in meds}
        r, cov = solve(model, corners, edges, straight)
        # drop gross edge outliers before the next round
        for e in edges:
            rr = edge_resid_px(model, e, edges[e])
            edges[e] = [x for x, q in zip(edges[e], rr) if abs(q) < 4]
        if verbose:
            print(f"radius {radius}: f={model.lens['f']:.1f} k={np.round(model.lens['k'], 4)} "
                  f"c=({model.lens['cx']:.1f},{model.lens['cy']:.1f}) edges={[len(x) for x in edges.values()]}")
    r, cov = solve(model, corners, edges, straight)
    return model, corners, edges, straight, r, cov, held


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work", default=str(ROOT / "data/calib/work"))
    ap.add_argument("--free", default="f,c,k1,k2")
    args = ap.parse_args()
    meds = {e: gray(cv2.imread(f"{args.work}/median_{e}.png")) for e in SEEDS}
    model, corners, edges, straight, r, cov, _ = calibrate(meds, free=args.free.split(","))
    print(model.lens, {e: model.pose[e] for e in model.epochs})


if __name__ == "__main__":
    main()
