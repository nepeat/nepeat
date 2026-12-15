"""v4.8 eyes: the balls rebuilt from her eye landmarks and the lids laid onto them, as rest-mesh vertex moves (order, UVs
and skin weights unchanged; the head is rigid, so rest = every pose) plus a new place, size and texture axis for the
eye objects.

  env/run base python -m emma3d.asset.eyes_v48 --lid LID.npz --placement head_placement_v45.json --out D.npz
        --eyes-out EYES.json        (then rest_io.py apply --disp D.npz --eyes EYES.json)

Balls (v4.7 took centres and "gaze" from eyes.json: centres 30.7 mm apart and an axis 30 deg out and 18 up, i.e. the
socket normal, so the eyes read wall-eyed): each corneal apex sits ON its eye landmark (placement
landmarks_canonical_m eye_left / eye_right, 41 mm apart); the optical axis is the head's forward axis (placement
extra @ -y) turned --out-deg outward, none up; centre = apex - radius x axis, --radius-mm 11 (a cat's globe is
21-22 mm). EYES.json carries, per eye object, the new centre, axis and radius, the old gaze and radius (the mesh is
turned old gaze -> axis about its centre and scaled), and the UV scale that puts the iris texture's iris (0.84 of the
UV half-width) at --iris-mm on the ball.
Opening: an almond --open-w x --open-h mm measured square to the axis (chord, so the margin sits
r - sqrt(r^2 - rho^2) behind the apex), tilted --tilt deg with the outer corner higher, the inner corner drawn
--notch-mm further toward the nose as a pointed notch.
Lids: the mesh round each ball splits into out-facing lid skin and the socket wall facing the ball; the margin is the
out-facing ring touching the wall. Each lid vertex keeps its azimuth and is re-laid by its surface distance from the
margin (0 -> the almond, --proud-mm off the ball; --band-mm -> its own angle and height, blended back over the next
half band); socket-wall vertices go --tuck-mm under the ball, behind the margin (the roll). Then --relax rounds of
Taubin smoothing over the band (margin held, nothing allowed inside the ball) take out the faceting; the report
counts faces flipped against the v4.6 orientation and any face skin the larger ball still pokes through.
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




def almond_notch(a, b, tilt, inner_sign, notch, n=720, power=0.8):
    """almond half-width a, half-height b (m), pointed corners; the inner corner (x = inner_sign * a) drawn notch further
    out over its last 25 % as a sharper point; then tilted so the outer corner is higher."""
    x = np.linspace(-a, a, n)
    yu = b * (1 - (x / a) ** 2) ** power
    P = np.concatenate([np.stack([x, yu], 1), np.stack([x[::-1], -yu[::-1]], 1)])
    t = np.clip((P[:, 0] * inner_sign / a - 0.75) / 0.25, 0, 1)
    P[:, 0] += inner_sign * notch * t ** 2
    P[:, 1] *= 1 - 0.5 * t ** 2
    ang = -np.radians(tilt) * inner_sign                  # outer corner (x = -inner_sign) up
    Rm = np.array([[np.cos(ang), -np.sin(ang)], [np.sin(ang), np.cos(ang)]])
    return P @ Rm.T


def rotation_between(a, b):
    a = a / np.linalg.norm(a); b = b / np.linalg.norm(b)
    v = np.cross(a, b); c = float(a @ b); s = np.linalg.norm(v)
    if s < 1e-9:
        return np.eye(3)
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * ((1 - c) / s ** 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--lid', required=True); ap.add_argument('--placement', required=True)
    ap.add_argument('--graft', default=None, help='graft.json: the old gaze per eye (the eye meshes\' texture axis)')
    ap.add_argument('--out', required=True); ap.add_argument('--eyes-out', required=True)
    ap.add_argument('--radius-mm', type=float, default=11.0); ap.add_argument('--out-deg', type=float, default=5.0)
    ap.add_argument('--up-deg', type=float, default=0.0, help='axis raised this far above the head forward (v4.9: 8)')
    ap.add_argument('--iris-mm', type=float, default=8.55)
    ap.add_argument('--open-w', type=float, default=18.0); ap.add_argument('--open-h', type=float, default=13.5)
    ap.add_argument('--tilt', type=float, default=8.0); ap.add_argument('--notch-mm', type=float, default=2.0)
    ap.add_argument('--max-chord', type=float, default=0.96, help='the margin stays inside this share of the radius')
    ap.add_argument('--proud-mm', type=float, default=0.7)
    ap.add_argument('--tuck-mm', type=float, default=0.5)
    ap.add_argument('--behind-deg', type=float, default=6.0)
    ap.add_argument('--band-mm', type=float, default=7.0)
    ap.add_argument('--region-mm', type=float, default=14.0)
    ap.add_argument('--relax', type=int, default=0)
    ap.add_argument('--edge-deg', type=float, default=0.0)
    ap.add_argument('--wide-deg', type=float, default=0.0, help='v4.9: band edge this much further out below / toward the nose')
    ap.add_argument('--wide-reach-mm', type=float, default=0.0)
    ap.add_argument('--wide-mm', type=float, default=0.0, help='v4.9: smooth the lower / nasal step over this many mm')
    ap.add_argument('--relax-wide', type=int, default=0)
    ap.add_argument('--under-mm', type=float, default=0.0, help='skin this close to the ball behind the margin (tucked under the lid) is held')
    ap.add_argument('--wide-dir', default='axis', choices=['axis', 'radial'])
    ap.add_argument('--core-mm', type=float, default=3.0, help='... beyond this distance from the old margin')
    ap.add_argument('--lid-power', type=float, default=1.0)
    ap.add_argument('--collar-mm', type=float, default=3.0, help='Taubin relax also runs this far outside the band, fading out')
    ap.add_argument('--clear-mm', type=float, default=2.0, help='skin seen along the axis less than this outside the new margin joins the band')
    ap.add_argument('--reach-mm', type=float, default=16.0, help='... if within this surface distance of the old margin')
    a = ap.parse_args()
    d = np.load(a.lid); V, F = d['V'], d['F'].astype(np.int64)
    P = json.load(open(a.placement)); X = np.array(P['extra'])[:3, :3]
    Gold = json.load(open(a.graft))['eyes'] if a.graft else P['eyes']
    nV = len(V); N = vnormals(V, F)
    E = edges_of(F)
    el = np.linalg.norm(V[E[:, 0]] - V[E[:, 1]], axis=1)
    G = sp.coo_matrix((np.r_[el, el], (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), shape=(nV, nV)).tocsr()
    A1 = (G > 0).astype(float)
    r = a.radius_mm * 1e-3; proud = a.proud_mm * 1e-3
    up_h = X @ np.array([0, 0, 1.0])
    L = {k: np.array(P['landmarks_canonical_m'][k]) for k in ('eye_left', 'eye_right')}
    xmid = 0.5 * (L['eye_left'][0] + L['eye_right'][0])
    rep = dict(radius_mm=a.radius_mm, landmark_dist_mm=round(float(np.linalg.norm(L['eye_left'] - L['eye_right']) * 1000), 2))
    T = V.copy(); free = np.zeros(nV, bool); near_eye = {}; balls = {}
    Qe = {}
    for k, nm, s in (('eye_left', 'eye_L', 1.0), ('eye_right', 'eye_R', -1.0)):
        # her left eye is +x: outward = +x for the left, -x for the right
        o5 = np.radians(a.out_deg) * s; u5 = np.radians(a.up_deg)
        g = X @ np.array([np.sin(o5) * np.cos(u5), -np.cos(o5) * np.cos(u5), np.sin(u5)]); g /= np.linalg.norm(g)
        apex = L[k]; C = apex - r * g
        e1 = np.cross(up_h, g); e1 /= np.linalg.norm(e1); e2 = np.cross(g, e1)
        inner = float(np.sign((xmid - C[0]) * e1[0]) or 1.0)
        P2 = almond_notch(a.open_w / 2e3, a.open_h / 2e3, a.tilt, inner, a.notch_mm * 1e-3)
        # the socket as built: lid skin / socket wall / margin, classified against the v4.6 ball it was cut for
        g_old = np.array(Gold[k]['gaze']); g_old /= np.linalg.norm(g_old)
        Vo = d['eyeL' if s > 0 else 'eyeR']; C_old = Vo.mean(0); r_old = float(np.linalg.norm(Vo - C_old, axis=1).mean())
        rvo = V - C_old; disto = np.linalg.norm(rvo, axis=1); uo = rvo / np.maximum(disto[:, None], 1e-12)
        tho = np.degrees(np.arccos(np.clip(uo @ g_old, -1, 1))); hgto = disto - r_old
        reg = (disto < r_old + a.region_mm * 1e-3) & (tho < 105)
        fo = ((N * uo).sum(1) > 0).astype(float)
        for _ in range(2):
            fo = np.where(reg, (A1 @ fo + fo) / (np.asarray(A1.sum(1)).ravel() + 1) > 0.5, fo).astype(float)
        out = reg & (fo > 0.5); wall = reg & ~out
        nb_wall = (A1 @ wall.astype(float)) > 0
        rim = out & nb_wall & (hgto > -0.0003) & (tho < 80)
        # angles about the new ball
        rv = V - C; dist = np.linalg.norm(rv, axis=1); u = rv / np.maximum(dist[:, None], 1e-12)
        th = np.degrees(np.arccos(np.clip(u @ g, -1, 1))); phi = np.arctan2(u @ e2, u @ e1)
        thm = np.degrees(np.arcsin(np.minimum(rho_of_phi(P2, phi), a.max_chord * r) / r))   # chord -> angle
        hgt = dist - r
        gd_o = dijkstra(G, indices=np.flatnonzero(rim), min_only=True)
        band = a.band_mm * 1e-3
        # the lid band: out-facing skin within --band-mm of the old margin, plus any skin that, seen along the axis,
        # now lies over the opening or less than --clear-mm outside it (the v4.6 lower lid sits up to 9 mm proud over the new cornea)
        rho = dist * np.sin(np.radians(np.minimum(th, 90.0)))          # distance from the axis, seen along it
        rho_m = r * np.sin(np.radians(thm))
        over = (rv @ g > 0) & (rho < rho_m + a.clear_mm * 1e-3) & (gd_o < a.reach_mm * 1e-3)
        if a.edge_deg > 0:   # band edge a smooth curve round the almond (thm + edge_deg), at least --band-mm wide... capped
            # v4.9: below the eye and toward the nose the band reaches --wide-deg / --wide-reach-mm further, so the
            # step left by the v4.6 lower lid spreads into a shallow valley instead of a wall
            dn_ = -np.sin(phi) + 0.6 * np.cos(phi) * inner
            wv = ss(-0.2, 0.4, dn_) if a.wide_deg > 0 else np.zeros(nV)
            skin = out & ~rim & (gd_o < (a.reach_mm + a.wide_reach_mm * wv) * 1e-3) & ((th < thm + a.edge_deg + a.wide_deg * wv) | (gd_o < band) | over)
        else:
            skin = out & ~rim & ((gd_o < band) | over)
        sock = wall & (gd_o < 0.012)
        # chart about the new ball: azimuthal equidistant (angle from the axis x radius, in m), so the almond is a
        # closed curve round the origin; the margin is fixed on it, the band edge where it is, and the band in between
        # is a harmonic (Tutte) fill, which keeps its triangles in order; heights the same way
        # the margin and socket keep their order round the old ball: their new azimuth is the old one plus a smooth
        # (2-harmonic) fit of the offset, so verts near the new axis (the v4.6 lower lid) do not scramble
        e1o = np.cross(up_h, g_old); e1o /= np.linalg.norm(e1o); e2o = np.cross(g_old, e1o)
        pho = np.arctan2(uo @ e2o, uo @ e1o)
        dd = np.angle(np.exp(1j * (phi[rim] - pho[rim])))
        dd = np.angle(np.exp(1j * (dd - np.angle(np.exp(1j * dd).mean())))) + np.angle(np.exp(1j * dd).mean())
        Bm = lambda p: np.stack([np.ones_like(p), np.cos(p), np.sin(p), np.cos(2 * p), np.sin(2 * p)], 1)
        cf = np.linalg.lstsq(Bm(pho[rim]), dd, rcond=None)[0]
        rim_phi = pho + Bm(pho) @ cf
        thm = np.degrees(np.arcsin(np.minimum(rho_of_phi(P2, rim_phi), a.max_chord * r) / r))
        phi0 = phi.copy()
        phi = np.where(rim | wall, rim_phi, phi)
        th_w = np.clip(thm + a.behind_deg + gd_o * 1e3 * 2.5, 0, 120)
        q_rim = np.stack([np.cos(rim_phi), np.sin(rim_phi)], 1) * np.radians(thm)[:, None] * r
        Qe[k] = q_rim

        def place(m, tt, hh, C=C, g=g, e1=e1, e2=e2, phi=phi):
            dirp = np.cos(phi[m])[:, None] * e1 + np.sin(phi[m])[:, None] * e2
            tr = np.radians(tt)[:, None]
            return C + (np.cos(tr) * g + np.sin(tr) * dirp) * (r + hh)[:, None]
        T[rim] = place(rim, thm[rim], np.full(rim.sum(), proud))
        T[sock] = place(sock, th_w[sock], np.full(sock.sum(), -a.tuck_mm * 1e-3))
        free |= skin | sock | rim
        near_eye[k] = dict(C=C, g=g, e1=e1, e2=e2, rim=rim, skin=skin, wall=sock, wall_all=wall, gd=gd_o, phi0=phi0,
                           inner=inner, thm=thm)
        cov = out & ~rim & (rv @ g > 0) & (rho < rho_m)
        rep_k = dict(band_verts=int(skin.sum()), skin_over_opening=int(cov.sum()),
                     skin_over_opening_max_height_mm=round(float(hgt[cov].max() * 1000), 1) if cov.any() else 0)

        # face skin (out-facing, not in the re-laid band) that the new ball still pokes through
        poke = out & ~skin & ~rim & (hgt < 0)
        Rm = rotation_between(g_old, g)
        balls[nm] = dict(centre=C.tolist(), axis=g.tolist(), apex=apex.tolist(), radius=r, old_gaze=g_old.tolist(),
                         old_radius=r_old, rot=Rm.tolist(), uv_scale=0.84 * r / (a.iris_mm * 1e-3))
        rep[k] = dict(centre_mm=(C * 1000).round(2).tolist(), axis=g.round(4).tolist(), inner_sign=inner,
                      margin_deg=[round(float(thm[rim].min()), 1), round(float(thm[rim].max()), 1)],
                      margin_depth_behind_apex_mm=[round(float(r * (1 - np.cos(np.radians(thm[rim].min()))) * 1000), 2),
                                                   round(float(r * (1 - np.cos(np.radians(thm[rim].max()))) * 1000), 2)],
                      rim=int(rim.sum()), socket=int(sock.sum()), **rep_k,
                      poke_through=dict(n=int(poke.sum()), max_mm=round(float(-hgt[poke].min() * 1000), 2) if poke.any() else 0,
                                        where_deg_from_axis=[round(float(th[poke].min()), 0), round(float(th[poke].max()), 0)] if poke.any() else None))
    n0 = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    fm = free[F].any(1)
    def flips(T):
        n1 = np.cross(T[F[:, 1]] - T[F[:, 0]], T[F[:, 2]] - T[F[:, 0]])
        return int(((n0 * n1).sum(1) < 0)[fm].sum())
    from scipy.sparse.linalg import spsolve
    Lu = sp.diags(np.asarray(A1.sum(1)).ravel()) - A1             # uniform graph Laplacian
    for k, ne in near_eye.items():
        # each eye's chart differs, so solve per eye; the other eye's band counts as fixed here
        C, g, e1, e2 = ne['C'], ne['g'], ne['e1'], ne['e2']
        rv = V - C; dist = np.linalg.norm(rv, axis=1); u = rv / dist[:, None]
        th = np.arccos(np.clip(u @ g, -1, 1)); phi = np.arctan2(u @ e2, u @ e1)
        q = np.stack([np.cos(phi), np.sin(phi)], 1) * th[:, None] * r
        h = dist - r
        q[ne['rim']] = Qe[k][ne['rim']]; h[ne['rim']] = proud
        fr = np.flatnonzero(ne['skin']); bd = np.flatnonzero(~ne['skin'])
        Lff = Lu[fr][:, fr].tocsc(); Lfb = Lu[fr][:, bd]
        for j in range(2):
            q[fr, j] = spsolve(Lff, -Lfb @ q[bd, j])
        # heights: the lid lies on the ball near the margin and rises toward the band edge (convex, not a funnel):
        # s = harmonic 0 at the margin .. 1 at the band edge; H = the band edge's heights carried in harmonically
        # (margin free); h = proud + (H - proud) * s^--lid-power
        h_b = np.maximum(h, proud)
        s_b = np.ones(nV); s_b[ne['rim']] = 0
        s = np.zeros(nV); s[fr] = spsolve(Lff, -Lfb @ s_b[bd])
        fr2 = np.flatnonzero(ne['skin'] | ne['rim']); bd2 = np.flatnonzero(~(ne['skin'] | ne['rim']))
        Hh = h_b.copy(); Hh[fr2] = spsolve(Lu[fr2][:, fr2].tocsc(), -Lu[fr2][:, bd2] @ h_b[bd2])
        h[fr] = proud + np.maximum(Hh[fr] - proud, 0) * np.clip(s[fr], 0, 1) ** a.lid_power
        tt = np.linalg.norm(q[fr], axis=1) / r; pp = np.arctan2(q[fr, 1], q[fr, 0])
        dirp = np.cos(pp)[:, None] * e1 + np.sin(pp)[:, None] * e2
        T[fr] = C + (np.cos(tt)[:, None] * g + np.sin(tt)[:, None] * dirp) * (r + h[fr])[:, None]
    rep['flipped_harmonic'] = flips(T)
    # optional Taubin rounds over the band (margin and socket held), kept off the ball
    deg = np.asarray(A1.sum(1)).ravel(); Wm = sp.diags(1 / np.maximum(deg, 1)) @ A1
    for ne in near_eye.values():
        gb = dijkstra(G, indices=np.flatnonzero(ne['skin']), min_only=True)
        col = (gb > 0) & (gb < a.collar_mm * 1e-3) & ~ne['rim'] & ~ne['wall']
        ne['sm'] = ne['skin'] | col
        ne['w'] = np.where(ne['skin'], 1.0, 1 - gb / (a.collar_mm * 1e-3))
    for it in range(a.relax):
        for lam in (0.5, -0.53):
            S = Wm @ T
            for ne in near_eye.values():
                m = ne['sm']; T[m] += (lam * ne['w'][m])[:, None] * (S[m] - T[m])
        for ne in near_eye.values():
            m = ne['skin']; rv = T[m] - ne['C']; dist = np.linalg.norm(rv, axis=1); lo = dist < r + proud
            idx = np.flatnonzero(m)[lo]; T[idx] = ne['C'] + rv[lo] / dist[lo, None] * (r + proud)
    if a.wide_mm > 0:
        # v4.9: the lower lid, the cheek under it and the side of the nose bridge stood 7-9 mm proud of the new cornea, so
        # the lid band alone made a wall. There, past --core-mm from the old margin and out to --wide-mm, each vertex keeps
        # its direction from the ball centre and only its height over the ball is re-solved: a biharmonic (smooth, no
        # pinned rim) height field between the lid (inner) and the face as it is (outer). The sector is weighted toward
        # below and the nose; above and to the side the lid band stays as it is (the brow ridge is kept).
        gds = np.stack([ne['gd'] for ne in near_eye.values()], 1); own = np.argmin(gds, 1)
        hold = np.zeros(nV, bool)
        for ne in near_eye.values():
            hold |= ne['rim'] | ne['wall'] | (ne['wall_all'] & (ne['gd'] < 0.012)) | (ne['skin'] & (ne['gd'] < a.core_mm * 1e-3))
        L2 = (Lu @ Lu).tocsr(); F2 = np.zeros(nV, bool); rep['wide'] = {}
        for ki, (k, ne) in enumerate(near_eye.items()):
            C, g, e1, e2 = ne['C'], ne['g'], ne['e1'], ne['e2']
            rv = T - C; dist = np.linalg.norm(rv, axis=1); u = rv / dist[:, None]
            ph = np.arctan2(u @ e2, u @ e1)
            w = ss(-0.2, 0.4, -np.sin(ph) + 0.6 * np.cos(ph) * ne['inner'])
            Lw = (a.band_mm + (a.wide_mm - a.band_mm) * w) * 1e-3
            m = (own == ki) & (ne['gd'] >= a.core_mm * 1e-3) & (ne['gd'] < a.core_mm * 1e-3 + Lw) & (w > 0.05) & ~hold & (u @ g > -0.3) & ~((dist - r < a.under_mm * 1e-3) & (np.degrees(np.arccos(np.clip(u @ g, -1, 1))) > ne['thm'] + 5))
            fr = np.flatnonzero(m); bd = np.flatnonzero(~m)
            if a.wide_dir == 'radial':        # height over the ball along the ray from its centre
                h = dist - r
                hn = h.copy(); hn[fr] = spsolve(L2[fr][:, fr].tocsc(), -L2[fr][:, bd] @ h[bd])
                hn[fr] = np.maximum(hn[fr], proud)
                T[fr] = C + u[fr] * (r + hn[fr])[:, None]
            else:                             # height along the optical axis over the plane square to it
                h = rv @ g
                hn = h.copy(); hn[fr] = spsolve(L2[fr][:, fr].tocsc(), -L2[fr][:, bd] @ h[bd])
                T[fr] = T[fr] + np.outer(hn[fr] - h[fr], g)
                rv2 = T[fr] - C; d2 = np.linalg.norm(rv2, axis=1); lo = d2 < r + proud
                T[fr[lo]] = C + rv2[lo] / d2[lo, None] * (r + proud)
            F2 |= m
            rep['wide'][k] = dict(verts=int(m.sum()), height_change_mm=[round(float((hn[fr] - h[fr]).min() * 1000), 1), round(float((hn[fr] - h[fr]).max() * 1000), 1)])
        # Taubin rounds over the widened region and a --collar-mm fringe (fading out), the lid core held, nothing into the ball
        if a.relax_wide > 0:
            gb = dijkstra(G, indices=np.flatnonzero(F2), min_only=True)
            colw = np.where(F2, 1.0, np.clip(1 - gb / (a.collar_mm * 1e-3), 0, 1)) * ~hold
            sm = np.flatnonzero(colw > 0); wsm = colw[sm][:, None]
            for it in range(a.relax_wide):
                for lam in (0.5, -0.53):
                    Sm = Wm @ T; T[sm] += lam * wsm * (Sm[sm] - T[sm])
                for ne in near_eye.values():
                    rv2 = T[sm] - ne['C']; d2 = np.linalg.norm(rv2, axis=1); lo = d2 < r + proud
                    T[sm[lo]] = ne['C'] + rv2[lo] / d2[lo, None] * (r + proud)
            F2 |= colw > 0
        free |= F2; fm = free[F].any(1)
        f2 = F2[F].any(1)
        n1 = np.cross(T[F[:, 1]] - T[F[:, 0]], T[F[:, 2]] - T[F[:, 0]])
        cosang = (n0[f2] * n1[f2]).sum(1) / (np.linalg.norm(n0[f2], axis=1) * np.linalg.norm(n1[f2], axis=1) + 1e-30)
        ang = np.degrees(np.arccos(np.clip(cosang, -1, 1)))
        rep['wide']['tilt_vs_v46_deg_p50_p90_p99_max'] = np.round(np.percentile(ang, [50, 90, 99, 100]), 1).tolist()
        rep['wide']['faces_over_30deg'] = int((ang > 30).sum()); rep['wide']['faces'] = int(f2.sum())
        np.save(a.out.replace('.npz', '_wide_mask.npy'), F2)
    rep['flipped'] = flips(T); rep['faces_moved'] = int(fm.sum())
    D = T - V
    cls = np.zeros(nV, np.int8)                 # 1 band, 2 margin, 3 socket (for checks)
    for ne in near_eye.values():
        cls[ne['skin']] = 1; cls[ne['rim']] = 2; cls[ne['wall']] = 3
    np.savez(a.out, D=D, cls=cls)
    apx = [np.array(balls[n]['apex']) for n in ('eye_L', 'eye_R')]
    rep['apex_dist_mm'] = round(float(np.linalg.norm(apx[0] - apx[1]) * 1000), 2)
    rep['centre_dist_mm'] = round(float(np.linalg.norm(np.array(balls['eye_L']['centre']) - np.array(balls['eye_R']['centre'])) * 1000), 2)
    json.dump(dict(balls=balls, eyes={k: dict(centre=balls[n]['centre'], radius_mm=a.radius_mm, gaze=balls[n]['axis'],
                                               apex=balls[n]['apex'])
                                      for k, n in (('eye_left', 'eye_L'), ('eye_right', 'eye_R'))}),
              open(a.eyes_out, 'w'), indent=1)
    rep['max_move_mm'] = round(float(np.linalg.norm(D, axis=1).max() * 1000), 2)
    print('EYES48', json.dumps(rep))


if __name__ == '__main__':
    main()
