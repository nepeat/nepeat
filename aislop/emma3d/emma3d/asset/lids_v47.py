"""v4.7 eyelids: the lid margin laid onto the eyeball along an almond opening, the socket wall behind it tucked under
the ball (the inward roll), the lid around it re-laid to rise smoothly to the face, and both balls brought forward to
meet a socket that was built ~4 mm in front of them. Rest-mesh vertex moves (order, UVs and weights unchanged; the
head is rigid, so rest = every pose) plus a world move of each eye object along its own gaze.

  env/run base python -m emma3d.asset.lids_v47 --lid LID.npz --graft graft.json --eyes eyes.json --out D.npz
        --eyes-out EYES.json         (then rest_io.py apply --disp D.npz --eyes EYES.json)

LID.npz: rest V, F and both eyeballs' vertices (canonical m, from a rig blend). Why the balls move: in v4.6 the face
round each eye stands 5-11 mm off the ball at 45-60 degrees from the gaze, so a lid cannot lie on the ball without a
deep funnel; 4 mm forward along the gaze puts the existing socket rim within 0-4 mm of the ball (the apex then sits
~1 mm in front of the surrounding lid in profile).
The opening (--frame front, default): eyes.json's almond (width = width_over_iod x the corneal-apex distance x
--open-scale, height = height_over_width x width, pointed corners, the inner corner tilted down) as seen from the front
(-y), centred --centre-frac of the way from the ball's centre to the iris centre, kept inside --clamp of the ball's
silhouette, lifted onto the ball and expressed as an angle from the gaze axis per azimuth (capped at --max-deg).
--frame gaze lays it in the plane square to the gaze instead (reads round from the front: the gazes diverge ~30 deg).
The mesh round each ball splits into the out-facing lid skin and the socket wall that faces the ball; the margin is
the out-facing ring touching the wall. Each lid vertex keeps its azimuth and is re-laid by its surface distance from
the margin (0 -> the almond, --proud-mm off the ball; --band-mm -> its own angle and height, blended back over the
next half band); socket-wall vertices go --tuck-mm under the ball, --behind-deg and more behind the margin.
"""
from __future__ import annotations

import argparse
import json

import numpy as np
import scipy.sparse as sp
from scipy.sparse.csgraph import dijkstra

from emma3d.asset.v46_fit import ss, vnormals


def almond(a, b, tilt, inner_sign, n=720, power=0.8):
    x = np.linspace(-a, a, n)
    yu = b * (1 - (x / a) ** 2) ** power
    P = np.concatenate([np.stack([x, yu], 1), np.stack([x[::-1], -yu[::-1]], 1)])
    t = np.radians(tilt) * inner_sign                     # inner corner (x = inner_sign * a) goes down
    Rm = np.array([[np.cos(t), np.sin(t)], [-np.sin(t), np.cos(t)]])
    return P @ Rm.T


def rho_of_phi(P, phi):
    ang = np.arctan2(P[:, 1], P[:, 0]); rad = np.linalg.norm(P, axis=1)
    o = np.argsort(ang); ang, rad = ang[o], rad[o]
    ang = np.r_[ang - 2 * np.pi, ang, ang + 2 * np.pi]; rad = np.r_[rad, rad, rad]
    return np.interp(phi, ang, rad)


def edges_of(F):
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]); E.sort(1)
    return np.unique(E, axis=0)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--lid', required=True); ap.add_argument('--graft', required=True); ap.add_argument('--eyes', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--proud-mm', type=float, default=0.7)
    ap.add_argument('--tuck-mm', type=float, default=0.5)
    ap.add_argument('--behind-deg', type=float, default=6.0)
    ap.add_argument('--band-mm', type=float, default=9.0)
    ap.add_argument('--open-scale', type=float, default=0.92)
    ap.add_argument('--tilt', type=float, default=None)
    ap.add_argument('--region-mm', type=float, default=14.0)
    ap.add_argument('--relax', type=int, default=0)
    ap.add_argument('--frame', default='front', choices=['gaze', 'front'])
    ap.add_argument('--centre-frac', type=float, default=0.5)
    ap.add_argument('--clamp', type=float, default=0.97)
    ap.add_argument('--max-deg', type=float, default=78.0)
    ap.add_argument('--forward-mm', type=float, default=4.0, help='move both balls this far forward along their gaze')
    ap.add_argument('--eyes-out', default=None, help='JSON of the ball moves (object -> world delta, m) for rest_io')
    a = ap.parse_args()
    d = np.load(a.lid); V, F = d['V'], d['F'].astype(np.int64)
    Gr = json.load(open(a.graft))['eyes']; Ej = json.load(open(a.eyes))
    nV = len(V); N = vnormals(V, F)
    E = edges_of(F)
    el = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1)
    G = sp.coo_matrix((np.r_[el, el], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(nV, nV)).tocsr()
    A1 = (G > 0).astype(float)
    C2 = {k: d[n].mean(0) for k, n in (('eye_left', 'eyeL'), ('eye_right', 'eyeR'))}
    gz = {k: np.array(Gr[k]['gaze']) / np.linalg.norm(Gr[k]['gaze']) for k in C2}
    r = float(np.mean([np.linalg.norm(d[n] - d[n].mean(0), axis=1).mean() for n in ('eyeL', 'eyeR')]))
    apex = {k: C2[k] + gz[k] * r for k in C2}
    iod = float(np.linalg.norm(apex['eye_left'] - apex['eye_right']))
    xmid = 0.5 * (C2['eye_left'][0] + C2['eye_right'][0])
    rep = dict(ball_r_mm=round(r * 1000, 2), apex_iod_mm=round(iod * 1000, 2), forward_mm=a.forward_mm)
    shift = {}
    for k, nm in (('eye_left', 'eye_L'), ('eye_right', 'eye_R')):   # the balls forward along their own gaze
        shift[nm] = (gz[k] * a.forward_mm * 1e-3).tolist()
        C2[k] = C2[k] + gz[k] * a.forward_mm * 1e-3
    fixed = np.zeros(nV, bool); T = V.copy(); free = np.zeros(nV, bool); near_eye = {}
    for k in C2:
        C, g = C2[k], gz[k]
        lo = Ej[k]['lid_opening']
        w = lo['width_over_iod'] * iod * a.open_scale; h = lo['height_over_width'] * w
        e1 = np.cross([0, 0, 1.0], g); e1 /= np.linalg.norm(e1); e2 = np.cross(g, e1)
        inner = float(np.sign((xmid - C[0]) * e1[0]) or 1.0)
        P2 = almond(w / 2, h / 2, lo['tilt_deg'] if a.tilt is None else a.tilt, inner)
        if a.frame == 'front':
            # the almond as seen from the front (-y, the head's forward), centred between the ball's and the iris's
            # projections, kept inside the ball's silhouette, then lifted onto the ball's front and re-expressed as
            # (angle from the gaze axis, azimuth) samples
            ic = C + g * r * np.cos(np.arcsin(Ej['graft_eye_cfg']['iris_r'] * 2))
            c2 = np.array([C[0], C[2]]) + a.centre_frac * np.array([ic[0] - C[0], ic[2] - C[2]])
            Q = c2 + P2 * np.array([-inner, 1.0]) * np.array([-inner, 1.0])
            dq = Q - np.array([C[0], C[2]]); rq = np.linalg.norm(dq, axis=1)
            dq *= np.minimum(1, a.clamp * r / rq)[:, None]
            yq = -np.sqrt(np.maximum(r * r - (dq ** 2).sum(1), 0))
            Uq = np.stack([dq[:, 0], yq, dq[:, 1]], 1) / r
            thq = np.arccos(np.clip(Uq @ g, -1, 1)); phq = np.arctan2(Uq @ e2, Uq @ e1)
            thq = np.minimum(thq, np.radians(a.max_deg))
            P2 = np.stack([np.cos(phq), np.sin(phq)], 1) * (thq * r)[:, None]   # arc-length polar, as below
        rv = V - C; dist = np.linalg.norm(rv, axis=1); u = rv / np.maximum(dist[:, None], 1e-12)
        th = np.degrees(np.arccos(np.clip(u @ g, -1, 1))); phi = np.arctan2(u @ e2, u @ e1)
        thm = np.degrees(rho_of_phi(P2, phi) / r)            # arc length -> angle from the gaze axis
        hgt = dist - r
        reg = (dist < r + a.region_mm * 1e-3) & (th < 105)
        fo = ((N * u).sum(1) > 0).astype(float)
        for _ in range(2):                                    # clean the facing split by neighbour vote
            fo = np.where(reg, (A1 @ fo + fo) / (np.asarray(A1.sum(1)).ravel() + 1) > 0.5, fo).astype(float)
        out = reg & (fo > 0.5); wall = reg & ~out
        # margin: out-facing verts touching the wall, outside the ball
        nb_wall = (A1 @ wall.astype(float)) > 0
        rim = out & nb_wall & (hgt > -0.0003) & (th < 80)
        gd_o = dijkstra(G, indices=np.flatnonzero(rim), min_only=True)
        band = a.band_mm * 1e-3
        skin = out & (gd_o <= band * 1.6)
        # band-edge angle per phi (the skin at one band from the margin), smoothed over 24 sectors
        edge = skin & (np.abs(gd_o - band) < 0.0012)
        sec = np.linspace(-np.pi, np.pi, 37); cs = 0.5 * (sec[:-1] + sec[1:]); the = []
        for i in range(36):
            s = edge & (phi >= sec[i]) & (phi < sec[i + 1])
            the.append(np.median(th[s]) if s.sum() else np.nan)
        the = np.array(the); ok = ~np.isnan(the)
        the_s = np.interp(cs, np.r_[cs[ok] - 2 * np.pi, cs[ok], cs[ok] + 2 * np.pi], np.r_[the[ok], the[ok], the[ok]])
        the_s = np.convolve(np.r_[the_s[-2:], the_s, the_s[:2]], np.ones(5) / 5, 'valid')
        th_e = np.interp(phi, np.r_[cs - 2 * np.pi, cs, cs + 2 * np.pi], np.r_[the_s, the_s, the_s])
        f = np.clip(gd_o / band, 0, 1.6)
        th_lin = thm + (th_e - thm) * np.minimum(f, 1.0)
        wo = ss(0.55, 1.5, f)                                   # hand back to the original angle beyond the band
        th_new = th_lin * (1 - wo) + th * wo
        h_new = a.proud_mm * 1e-3 + (np.maximum(hgt, a.proud_mm * 1e-3) - a.proud_mm * 1e-3) * ss(0.0, 1.0, f) ** 0.7
        h_new = h_new * (1 - wo) + hgt * wo
        # socket wall: under the ball, behind the margin, ordered by its distance from the margin
        gd_w = dijkstra(G, indices=np.flatnonzero(rim), min_only=True)
        sock = wall & (gd_w < 0.012)
        th_w = np.clip(thm + a.behind_deg + gd_w * 1e3 * 2.5, 0, 115)
        def place(m, tt, hh):
            dirp = np.cos(phi[m])[:, None] * e1 + np.sin(phi[m])[:, None] * e2
            tr = np.radians(tt)[:, None]
            return C + (np.cos(tr) * g + np.sin(tr) * dirp) * (r + hh)[:, None]
        T[skin] = place(skin, th_new[skin], h_new[skin])
        T[sock] = place(sock, th_w[sock], np.full(sock.sum(), -a.tuck_mm * 1e-3))
        moved = skin | sock
        free |= moved
        near_eye[k] = dict(C=C, g=g, rim=rim, skin=skin, sm=skin & (f > 0.08) & (f < 1.4), h_t=h_new)
        rep[k] = dict(open_w_mm=round(w * 1000, 1), open_h_mm=round(h * 1000, 1), inner_sign=inner,
                      margin_deg=[round(float(thm[rim].min()), 1), round(float(thm[rim].max()), 1)],
                      old_rim_deg=[round(float(th[rim].min()), 1), round(float(th[rim].max()), 1)],
                      old_gap_mm=[round(float(hgt[rim].min() * 1000), 2), round(float(hgt[rim].max() * 1000), 2)],
                      edge_deg=[round(float(the_s.min()), 1), round(float(the_s.max()), 1)],
                      rim=int(rim.sum()), socket=int(sock.sum()), skin=int(skin.sum()))
    # relax the remapped lid (the radial remap leaves star-shaped facets), holding each vertex at its target height
    deg = np.asarray(A1.sum(1)).ravel()
    for _ in range(a.relax):
        S = (A1 @ T) / np.maximum(deg, 1)[:, None]
        for k, ne in near_eye.items():
            m = ne['sm']
            T[m] += 0.5 * (S[m] - T[m])
            rv = T[m] - ne['C']; dist = np.linalg.norm(rv, axis=1)
            T[m] = ne['C'] + rv / dist[:, None] * (r + ne['h_t'][m])[:, None]
    # face flips against the original orientation, inside the moved region
    fm = free[F].any(1)
    n0 = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    n1 = np.cross(T[F[:, 1]] - T[F[:, 0]], T[F[:, 2]] - T[F[:, 0]])
    rep['flipped'] = int(((n0 * n1).sum(1) < 0)[fm].sum()); rep['faces_moved'] = int(fm.sum())
    D = T - V
    np.savez(a.out, D=D)
    if a.eyes_out:
        json.dump(dict(shift=shift, centres={k: (C2[k]).tolist() for k in C2}, radius=r), open(a.eyes_out, 'w'), indent=1)
    rep['max_move_mm'] = round(float(np.linalg.norm(D, axis=1).max() * 1000), 2)
    print('LIDS', json.dumps(rep))


if __name__ == '__main__':
    main()
