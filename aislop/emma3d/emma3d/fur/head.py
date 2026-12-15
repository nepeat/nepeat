"""Head groom from the grafted head's landmarks (pure numpy; used by groom.py inside Blender).

Everything is computed in a head frame built from the landmarks, not from the UV map, so a re-graft with another
pitch, size or UV layout keeps working:
  origin  midpoint of the eye centres;  X = toward her left eye;  F = forward (nape -> nose, made orthogonal to X);
  U = F x X (up);  unit e = eye distance.  A vertex's (x, y, z) = (X, F, U) . (p - origin) / e.
Head vertices = mesh part 'head' (index 1) in front of the neck cut plane; the neck sleeve behind it stays with the
body's rules (chest ruff), and the cheek ruff / throat grow toward it so the two merge.

Zones (each with length / lift / density / flow from groom.json head.zones):
  eye (bare, eye spheres), nose (bare leather), muzzle (bridge + muzzle), pad (whisker pads), chin, brow,
  cheek (under the eyes), crown (forehead + crown, flows back between the ears), head (the rest), ruff (cheek ruff,
  swept back and down, growing toward the neck), throat, ear_back, ear_rim, ear_tuft (inside the ear).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

RUFF = (-0.35, -0.6, 0.9)   # cheek ruff sweep in the head frame: forward, up, sideways (out)
EYE_BARE = 1.15   # bare radius around an eye centre, in units of the visible opening's radius
ZONES = ['eye', 'nose', 'muzzle', 'pad', 'chin', 'brow', 'cheek', 'crown', 'head', 'ruff', 'throat', 'ear_back', 'ear_rim', 'ear_tuft']
Z = {k: i for i, k in enumerate(ZONES)}


def load_landmarks(path):
    d = json.loads(Path(path).read_text())
    pl = d.get('placement', d)
    lm = {k: np.array(v['xyz']) for k, v in pl['landmarks_canonical_m'].items()}
    for k, v in pl.get('eyes', {}).items():      # PAINT's eye centres (the eye spheres) beat the head builder's picks
        lm[k] = np.array(v['xyz'])
    eye_r = float(np.mean([pl['landmarks_canonical_m'][k].get('radius', 0.008) for k in ('eye_left', 'eye_right')]))
    return lm, eye_r, np.array(pl['cut_point']), np.array(pl['cut_normal_toward_body'])


def frame(lm):
    E = (lm['eye_left'] + lm['eye_right']) / 2
    X = lm['eye_left'] - lm['eye_right']; e = np.linalg.norm(X); X /= e
    t = lm['nose_tip'] - lm['nape']; F = t - (t @ X) * X; F /= np.linalg.norm(F)
    U = np.cross(F, X)
    return E, X, F, U, e


def local(P, fr):
    E, X, F, U, e = fr
    d = P - E
    return np.stack([d @ X, d @ F, d @ U], 1) / e


def seg_dist(P, a, b):
    ab = b - a
    t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
    return np.linalg.norm(P - (a + t[:, None] * ab), axis=1), t


def zones(V, N, is_head, lm, eye_r, fr, eye_bare=(EYE_BARE, 0.0)):
    """Per vertex zone index (-1 = not head). eye_bare = (multiple of the opening radius, extra margin in metres)."""
    E, X, F, U, e = fr
    q = local(V, fr); x, y, z = q.T
    nF, nU, nX = N @ F, N @ U, N @ X
    L = lambda k: local(lm[k][None], fr)[0]
    nose, chin, eb = L('nose_tip'), L('chin'), (L('ear_base_left') + L('ear_base_right')) / 2
    zone = np.full(len(V), -1)
    h = is_head
    zone[h] = Z['head']
    zone[h & (z > 0.15)] = Z['crown']
    zone[h & (z > -0.05) & (z <= 0.6) & (nF > 0.35)] = Z['brow']
    zone[h & (z <= 0.0) & (np.abs(x) < 0.9) & (nF > 0.2)] = Z['cheek']
    zone[h & (np.abs(x) > 0.55) & (z < 0.25) & (nF < 0.45)] = Z['ruff']
    zone[h & (z < chin[2] + 0.1) & (y < chin[1] - 0.05)] = Z['throat']
    zone[h & (z < nose[2] - 0.05) & (np.abs(x) < 0.4) & (y > chin[1] - 0.35) & (nF > -0.2)] = Z['chin']
    dn = np.linalg.norm(q - nose, axis=1)
    zone[h & (dn < 0.75) & (z < 0.1) & (nF > 0.1)] = Z['muzzle']
    zone[h & (z < nose[2] + 0.12) & (z > chin[2]) & (np.abs(x) > 0.12) & (np.abs(x) < 0.62) & (y > nose[1] - 0.45) & (nF > 0)] = Z['pad']
    # ears: near the base -> tip segment and above the base
    for s in ('left', 'right'):
        d, t = seg_dist(V, lm[f'ear_base_{s}'], lm[f'ear_tip_{s}'])
        ear = h & (d < 0.42 * e) & (z > eb[2] - 0.12)
        zone[ear & (nF <= -0.05)] = Z['ear_back']
        zone[ear & (nF > -0.05) & (np.abs(nF) < 0.35)] = Z['ear_rim']
        zone[ear & (nF >= 0.35)] = Z['ear_tuft']
    zone[h & (dn < 0.2) & (nF > 0.25)] = Z['nose']
    for k in ('eye_left', 'eye_right'):
        zone[h & (np.linalg.norm(V - lm[k], axis=1) < eye_bare[0] * eye_r + eye_bare[1])] = Z['eye']
    return zone


def flow(V, N, zone, lm, fr):
    """Unit tangent flow per vertex (zeros off the head)."""
    E, X, F, U, e = fr
    nose = lm['nose_tip']
    away = V - nose
    g = away / np.maximum(np.linalg.norm(away, axis=1, keepdims=True), 1e-9)      # face: radiates from the nose
    side = np.sign((V - E) @ X)[:, None] * X[None]
    sel = lambda *ks: np.isin(zone, [Z[k] for k in ks])[:, None]
    g = np.where(sel('crown', 'head'), -F[None] - 0.25 * U[None] + 0 * g, g)          # back, between the ears
    g = np.where(sel('pad'), side + 0.3 * F[None] - 0.25 * U[None], g)
    g = np.where(sel('ruff'), RUFF[0] * F[None] + RUFF[1] * U[None] + RUFF[2] * side, g)   # out, down and back
    g = np.where(sel('chin', 'throat'), -U[None] - 0.4 * F[None] + 0 * g, g)
    for s in ('left', 'right'):
        tip_dir = lm[f'ear_tip_{s}'] - V
        tip_dir /= np.maximum(np.linalg.norm(tip_dir, axis=1, keepdims=True), 1e-9)
        here = (np.sign((V - E) @ X) == (1 if s == 'left' else -1))[:, None]
        g = np.where(sel('ear_back', 'ear_rim', 'ear_tuft') & here, tip_dir, g)
    g = g - (g * N).sum(1, keepdims=True) * N
    g /= np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
    return g * (zone >= 0)[:, None]


def length_scale(V, zone, lm, eye_r, fr, ZZ):
    """Per-vertex multiplier on the zone lengths: zones with 'z_ramp' [z0, z1, m0, m1] scale linearly with the height
    z (eye distances, + up) from m0 at z0 to m1 at z1; everything shortens near the eyes (eye_ring [r0, r1, m]: from
    m at r0 to 1 at r1, radii in units of the eye opening) so they read large."""
    q = local(V, fr); z = q[:, 2]
    s = np.ones(len(V))
    for k, v in ZZ.items():
        if 'z_ramp' in v and k in Z:
            z0, z1, m0, m1 = v['z_ramp']
            t = np.clip((z - z0) / (z1 - z0), 0, 1)
            s = np.where(zone == Z[k], m0 + (m1 - m0) * t, s)
    ring = ZZ.get('_eye_ring')
    if ring:
        r0, r1, m = ring
        d = np.min([np.linalg.norm(V - lm[k], axis=1) for k in ('eye_left', 'eye_right')], 0) / eye_r
        s *= np.clip(m + (1 - m) * (d - r0) / (r1 - r0), m, 1)
    return s


def whiskers(V, N, is_head, lm, fr, W, rng, zone=None):
    """Whisker polylines (n, k, 3) and root vertex indices.
    Pads: rows x cols per side on the whisker pad (roots snapped to pad / muzzle vertices), fanned W['spread'] degrees
    vertically (top row up, bottom row down) and over W['azimuth'] degrees horizontally (front column forward), lengths
    from W['length_top'] (top row) to W['length_bottom'], a slight downward curve; they point out and forward, so none
    runs back through the cheek ruff. Brows: brow_count per eye along the brow, fanned up and out. Chin: a few short."""
    E, X, F, U, e = fr
    hv = np.nonzero(is_head)[0]
    if zone is not None:
        padv = hv[np.isin(zone[hv], [Z['pad'], Z['muzzle']])]
        hv_pad = padv if len(padv) > 20 else hv
    else:
        hv_pad = hv
    snap = lambda p, pool=hv: pool[np.argmin(np.linalg.norm(V[pool] - p, axis=1))]
    curves, roots = [], []
    k = W.get('points', 12)

    def strand(root, d, length, droop):
        pts = [V[root]]
        d = d / np.linalg.norm(d)
        for i in range(1, k):
            d = d - droop * U / k
            d /= np.linalg.norm(d)
            pts.append(pts[-1] + d * length / (k - 1))
        return np.array(pts)

    def aim(sx, elev, azim):
        """Unit direction: lateral sx turned azim degrees toward the nose, then elev degrees up."""
        a, b = np.radians(azim), np.radians(elev)
        h = np.cos(a) * sx + np.sin(a) * F
        return np.cos(b) * h + np.sin(b) * U

    nose = lm['nose_tip']
    rows, cols = W.get('rows', 4), W.get('cols', 3)
    sp, az = W.get('spread', 60.0), W.get('azimuth', [40.0, 22.0, 5.0])
    elev0 = W.get('elev_top', 20.0)
    for sgn in (1, -1):
        sx = sgn * X
        pad = nose + (0.33 * sx - 0.22 * U - 0.12 * F) * e
        for r in range(rows):
            for c in range(cols):
                p = pad + ((c - (cols - 1) / 2) * 0.11 * (sx * 0.4 - F) + ((rows - 1) / 2 - r) * 0.1 * U) * e
                i = snap(p, hv_pad)
                el = elev0 - sp * r / max(rows - 1, 1) + rng.uniform(-4, 4)
                d = aim(sx, el, az[c % len(az)] + rng.uniform(-4, 4))
                L = W.get('length_top', 0.075) + (W.get('length_bottom', 0.05) - W.get('length_top', 0.075)) * r / max(rows - 1, 1)
                L = float(np.clip(L * rng.uniform(0.93, 1.05) * (0.92 if c == 0 else 1.0), W.get('length_bottom', 0.05), W.get('length_top', 0.075)))
                curves.append(strand(i, d, L, W.get('droop', 0.2))); roots.append(i)
        eye = lm['eye_left' if sgn > 0 else 'eye_right']
        nb = W.get('brow_count', 4)
        for j in range(nb):
            t = j / max(nb - 1, 1)
            i = snap(eye + ((0.5 + 0.05 * t) * U + (-0.05 + 0.4 * t) * sx + (0.12 - 0.1 * t) * F) * e)
            d = aim(sx, 75 - 25 * t, 60 - 30 * t)
            curves.append(strand(i, d, W['brow_length'] * rng.uniform(0.85, 1.1), 0.15)); roots.append(i)
    for j in range(W.get('chin_count', 3)):
        i = snap(lm['chin'] + ((j - 1) * 0.08 * X + 0.02 * F) * e)
        d = -U + 0.6 * F + (j - 1) * 0.3 * X
        curves.append(strand(i, d, W['chin_length'] * rng.uniform(0.85, 1.1), 0.1)); roots.append(i)
    return np.array(curves), np.array(roots)
