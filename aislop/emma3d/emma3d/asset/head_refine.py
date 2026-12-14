"""Measure the published head against her portraits and refine it in place (Blender; vertices only, no topology change).

  env/blender emma3d/asset/head_refine.py -- [--placement data/out/asset/head_placement.json] [--apply] [--iters 2]
1. landmarks ON the published head: the HEAD/PAINT landmarks (head raw frame, landmarks_fit.json) placed by the graft
   transform and snapped to the surface; eye centres = front of the eyeballs. Reprojected into the frontal portraits'
   refined cameras (cameras_refined.json, head raw frame) -> error per landmark / eye distance, and frontal 2D proportions
   (each / eye distance) hers (picks) vs the model, same camera.
2. --apply: a smooth landmark-driven warp in the frontal image plane (camera-averaged, depth component removed; Gaussian
   RBF, fading out toward the neck), eyeballs rebuilt (size, depth, iris), almond rims smoothed, the whisker-pad flap
   relaxed, a dark lid line painted into the head tile; then re-measured. Writes head_fit.json (before / after).
Vertex order and UVs are unchanged (only positions move), so rig weights and the groom re-bind as they are.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from emma3d.asset import bl, frame

ROOT = frame.ROOT
PH = ROOT / 'data/out/paint/head'
NAMES = ['eye_right', 'eye_left', 'nose_tip', 'chin', 'ear_base_right', 'ear_base_left', 'ear_tip_right', 'ear_tip_left']
FRONTAL = ['p24', 'p44', 'p27', 'p12', 'p9']
WARP_CAMS = ['p24', 'p44', 'p27', 'p12']        # bundle-adjusted, residual < 0.12 eye distances


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


class Head:
    def __init__(self, P):
        self.M = np.array(P['matrix_canonical_from_head_raw'])
        self.Mi = np.linalg.inv(self.M)
        p = math.radians(P.get('pitch_deg', 0.0))
        self.g = np.array([0.0, -math.cos(p), -math.sin(p)])
        self.p0, self.n = np.array(P['cut_point']), np.array(P['cut_normal_toward_body'])
        self.ob = bpy.data.objects['emma_rest']
        me = self.ob.data
        part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
        self.hv = np.zeros(len(me.vertices), bool)
        for q in me.polygons:
            if part[q.index] == 1:
                self.hv[list(q.vertices)] = True
        L = json.loads((PH / 'landmarks_fit.json').read_text())['landmarks_raw']
        self.raw0 = {k: np.array(L[k]['xyz']) for k in NAMES if k in L}
        if 'landmark_vertex_ids' in P:       # the vertices the landmarks were snapped to on the unrefined head (v3)
            self.vid = {k: int(v) for k, v in P['landmark_vertex_ids'].items()}
        me = self.ob.data
        uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
        self.tile_head = np.zeros(len(me.vertices), bool)          # vertices of the head tile (in front of the neck cut)
        for q in me.polygons:
            if 1 <= uv[q.loop_start:q.loop_start + q.loop_total, 0].mean() < 2:
                self.tile_head[list(q.vertices)] = True

    def canon(self, raw):
        return self.M[:3, :3] @ raw + self.M[:3, 3]

    def raw(self, c):
        return self.Mi[:3, :3] @ c + self.Mi[:3, 3]

    def landmarks(self):
        """Canonical landmark positions on the current mesh (snapped), eyes = front of the eyeballs."""
        V = bl.verts(self.ob)
        if not hasattr(self, 'vid'):      # snap once to the nearest head vertex, then follow that vertex
            idx = np.flatnonzero(self.hv)
            self.vid = {k: int(idx[np.argmin(np.linalg.norm(V[idx] - self.canon(r), axis=1))])
                        for k, r in self.raw0.items() if not k.startswith('eye')}
        out = {}
        for k, r in self.raw0.items():
            if k.startswith('eye'):
                e = bpy.data.objects['eye_L' if k == 'eye_left' else 'eye_R']
                fwd = np.array(e.matrix_world.to_3x3() @ Vector((0, -1, 0))); fwd /= np.linalg.norm(fwd)
                out[k] = np.array(e.location) + fwd * e.dimensions[0] / 2       # front of the ball, along its gaze
            else:
                out[k] = V[self.vid[k]].copy()
        return out


def project(cam, X):
    V, K = np.array(cam['V']), np.array(cam['K'])
    Y = X @ V[:3, :3].T + V[:3, 3]
    p = Y @ K.T
    return p[:, :2] / p[:, 2:], Y[:, 2]


def props(pt):
    """Frontal proportions from 2D points (dict), each / eye distance."""
    er, el = pt['eye_right'], pt['eye_left']
    iod = np.linalg.norm(el - er)
    u = (el - er) / iod; nrm = np.array([-u[1], u[0]])
    mid = (el + er) / 2
    out = {}
    line = lambda p: abs((p - mid) @ nrm) / iod
    if 'nose_tip' in pt: out['nose_to_eye_line'] = line(pt['nose_tip'])
    if 'chin' in pt: out['chin_to_eye_line'] = line(pt['chin'])
    if 'ear_base_right' in pt and 'ear_base_left' in pt:
        out['ear_base_spacing'] = np.linalg.norm(pt['ear_base_left'] - pt['ear_base_right']) / iod
    if 'ear_tip_right' in pt and 'ear_tip_left' in pt:
        out['ear_tip_spacing'] = np.linalg.norm(pt['ear_tip_left'] - pt['ear_tip_right']) / iod
    for s in ('left', 'right'):
        if f'ear_tip_{s}' in pt and f'ear_base_{s}' in pt:
            out[f'ear_height_{s}'] = np.linalg.norm(pt[f'ear_tip_{s}'] - pt[f'ear_base_{s}']) / iod
    return {k: float(v) for k, v in out.items()}


def measure(H, cams):
    lm = H.landmarks()
    rep = {}
    for c in FRONTAL:
        cam = cams[c]
        ks = [k for k in NAMES if k in cam['picks'] and k in lm]
        X = np.array([H.raw(lm[k]) for k in ks])
        px, _ = project(cam, X)
        pk = {k: np.array(cam['picks'][k], float) for k in ks}
        iod = np.linalg.norm(pk['eye_left'] - pk['eye_right'])
        err = {k: float(np.linalg.norm(px[i] - pk[k]) / iod) for i, k in enumerate(ks)}
        mp = {k: px[i] for i, k in enumerate(ks)}
        ph, pm = props(pk), props(mp)
        rep[c] = dict(err_over_iod=err, rms=float(np.sqrt(np.mean(list(np.square(list(err.values())))))),
                      props_hers=ph, props_model=pm,
                      props_ratio={k: pm[k] / ph[k] for k in ph if k in pm and ph[k] > 1e-6})
    # summary over the warp cameras
    agg = {}
    for c in WARP_CAMS:
        for k, v in rep[c]['err_over_iod'].items():
            agg.setdefault(k, []).append(v)
    pr = {}
    for c in WARP_CAMS:
        for k, v in rep[c]['props_ratio'].items():
            pr.setdefault(k, []).append(v)
    rep['summary'] = dict(err_median={k: float(np.median(v)) for k, v in agg.items()},
                          props_ratio_median={k: float(np.median(v)) for k, v in pr.items()})
    return rep, lm


def displacements(H, cams, lm):
    """Per landmark: the canonical move that brings its projection onto her picks, averaged over the warp cameras,
    with the depth part (along the mean frontal viewing direction) removed."""
    views, d = [], {}
    for c in WARP_CAMS:
        cam = cams[c]
        V, K = np.array(cam['V']), np.array(cam['K'])
        views.append(H.M[:3, :3] @ V[2, :3])                 # camera forward, raw -> canonical direction
        for k in NAMES:
            if k not in cam['picks'] or k not in lm:
                continue
            X = H.raw(lm[k])[None]
            px, z = project(cam, X)
            e = np.array(cam['picks'][k], float) - px[0]
            d_cam = np.array([e[0] * z[0] / K[0, 0], e[1] * z[0] / K[1, 1], 0.0])
            d_raw = V[:3, :3].T @ d_cam
            d.setdefault(k, []).append(H.M[:3, :3] @ d_raw)
    view = np.mean([v / np.linalg.norm(v) for v in views], 0); view /= np.linalg.norm(view)
    out = {}
    for k, v in d.items():
        m = np.mean(v, 0)
        out[k] = m - view * (m @ view)
    return out, view


def rbf_warp(H, lm, disp, sigma=0.012):
    me = H.ob.data
    V = bl.verts(H.ob)
    ks = list(disp)
    C = np.array([lm[k] for k in ks]); D = np.array([disp[k] for k in ks])
    phi = lambda A, B: np.exp(-np.sum((A[:, None] - B[None]) ** 2, -1) / (2 * sigma ** 2))
    W = np.linalg.solve(phi(C, C) + 1e-6 * np.eye(len(ks)), D)
    fall = (1 - smoothstep(-0.02, 0.0, (V - H.p0) @ H.n)) * H.hv
    sel = fall > 0
    V[sel] += (phi(V[sel], C) @ W) * fall[sel, None]
    me.vertices.foreach_set('co', V.ravel()); me.update()
    for nm in ('eye_L', 'cornea_L', 'eye_R', 'cornea_R'):
        o = bpy.data.objects[nm]
        x = np.array(o.location)[None]
        o.location = Vector((x + phi(x, C) @ W)[0].tolist())
    return dict(sigma=sigma, moves_mm={k: float(np.linalg.norm(v) * 1e3) for k, v in disp.items()})


def relax_flaps(H, lm, thresh=0.0022, iters=40):
    """Relax thin protrusions on the cheeks (the generator's whisker pads): vertices far off a heavily smoothed copy of
    the head, below the eyes and away from nose, chin and eyes, move to the smoothed position."""
    me = H.ob.data
    V = bl.verts(H.ob)
    E = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get('vertices', E); E = E.reshape(-1, 2)
    import scipy.sparse as sp
    n = len(V)
    A = sp.coo_matrix((np.ones(len(E) * 2), (np.r_[E[:, 0], E[:, 1]], np.r_[E[:, 1], E[:, 0]])), (n, n)).tocsr()
    Wm = sp.diags(1 / np.maximum(np.asarray(A.sum(1)).ravel(), 1)) @ A
    S = V.copy()
    for _ in range(iters):
        S = 0.5 * S + 0.5 * (Wm @ S)
    eye_z = (lm['eye_left'][2] + lm['eye_right'][2]) / 2
    keep = np.zeros(n, bool)
    for k in ('nose_tip', 'chin', 'eye_left', 'eye_right'):
        keep |= np.linalg.norm(V - lm[k], axis=1) < 0.012
    off = np.linalg.norm(V - S, axis=1)
    m = H.hv & (V[:, 2] < eye_z) & ~keep & (off > thresh)
    from scipy import ndimage
    V[m] = S[m]
    me.vertices.foreach_set('co', V.ravel()); me.update()
    return int(m.sum())


def eyes(H, lm, cfg, specs):
    """Rebuild eyeball size / depth and the iris material; pull the almond rim onto the ellipse; return lid weights."""
    from emma3d.asset.graft_head import iris_material
    me = H.ob.data
    V = bl.verts(H.ob)
    g = H.g
    ex = np.array([1.0, 0, 0]); ex -= g * (ex @ g); ex /= np.linalg.norm(ex)
    ez = np.cross(g, ex); ez /= np.linalg.norm(ez)
    iod = np.linalg.norm(np.array(bpy.data.objects['eye_L'].location) - np.array(bpy.data.objects['eye_R'].location))
    mid_x = (bpy.data.objects['eye_L'].location.x + bpy.data.objects['eye_R'].location.x) / 2
    lid = np.zeros(len(V))
    out = {}
    for side in ('L', 'R'):
        eb, co = bpy.data.objects[f'eye_{side}'], bpy.data.objects[f'cornea_{side}']
        r_old = eb.dimensions[0] / 2
        s = np.array(eb.location) + g * r_old            # current ball front ~ the opening's surface level
        r = cfg['ball_r'] * iod
        C = s - g * (r - cfg['proud'])
        A = 0.5 * cfg['open_w'] * iod; B = cfg['open_h'] * A
        th = math.radians(cfg['tilt_deg']) * (1 if eb.location.x > mid_x else -1)
        d = V - s
        a, b = d @ ex, d @ ez
        a2, b2 = a * math.cos(th) + b * math.sin(th), -a * math.sin(th) + b * math.cos(th)
        rho = np.sqrt((a2 / A) ** 2 + (b2 / B) ** 2)
        near = H.hv & (np.abs(d @ g) < 1.5 * r) & (rho < 2.0)
        rim = near & (rho >= 0.95) & (rho < 1.25)           # lid margin snapped onto the almond: a smooth edge
        k_ = rho[rim]
        V[rim] -= ((1 - 1.0 / k_)[:, None]) * (np.outer(d[rim] @ ex, ex) + np.outer(d[rim] @ ez, ez)) * 0.85
        lid = np.maximum(lid, np.where(near, 1 - smoothstep(1.0, 1.12, rho), 0))      # socket + a thin lid line
        for o, rad in ((eb, r), (co, 1.03 * r)):
            o.location = Vector(C.tolist())
            o.rotation_euler = (math.radians(-5), 0, 0)      # she looks ahead (5 deg down), not down with the nose
            sc_ = rad / (o.dimensions[0] / 2) if o.dimensions[0] else 1
            o.scale = (o.scale[0] * sc_, o.scale[1] * sc_, o.scale[2] * sc_)
        eb.data.materials.clear(); eb.data.materials.append(iris_material(f'emma_eye_{side}', cfg))
        out[f'eye_{side}'] = dict(radius_mm=r * 1e3, opening_half_mm=[A * 1e3, B * 1e3], proud_mm=cfg['proud'] * 1e3)
    me.vertices.foreach_set('co', V.ravel()); me.update()
    return out, lid


def paint_lids(H, lid, paths, strength=0.8, rgb=(0.06, 0.04, 0.03)):
    """Darken the head tile where the lid weight is high (socket and lid line), on each given head image."""
    me = H.ob.data
    uv = np.empty(len(me.loops) * 2); me.uv_layers['UVMap'].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), np.int64); me.loops.foreach_get('vertex_index', lv)
    res = {}
    import shutil
    for p in paths:
        p = Path(p)
        keep = p.with_name(p.stem + '_v3' + p.suffix)        # always paint onto the v3 image (re-runnable)
        if not keep.exists():
            shutil.copy2(p, keep)
        img = bpy.data.images.load(str(keep), check_existing=False)
        W_, H_ = img.size
        px = np.empty(W_ * H_ * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(H_, W_, 4)
        acc = np.zeros((H_, W_), np.float32)
        for q in me.polygons:
            ls = range(q.loop_start, q.loop_start + q.loop_total)
            w = lid[lv[list(ls)]]
            if w.max() < 0.05:
                continue
            t = uv[list(ls)]
            if not (1 <= t[:, 0].mean() < 2):
                continue
            t = (t - [1, 0]) * [W_, H_]
            x0, y0 = np.maximum(np.floor(t.min(0)).astype(int), 0); x1, y1 = np.minimum(np.ceil(t.max(0)).astype(int) + 1, [W_, H_])
            for i in range(1, len(t) - 1):
                tri = np.array([t[0], t[i], t[i + 1]]); ww = np.array([w[0], w[i], w[i + 1]])
                Y, X = np.mgrid[y0:y1, x0:x1] + 0.5
                (ax, ay), (bx, by), (cx, cy) = tri
                dd = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
                if abs(dd) < 1e-9:
                    continue
                l1 = ((by - cy) * (X - cx) + (cx - bx) * (Y - cy)) / dd
                l2 = ((cy - ay) * (X - cx) + (ax - cx) * (Y - cy)) / dd
                l3 = 1 - l1 - l2
                ins = (l1 >= -0.01) & (l2 >= -0.01) & (l3 >= -0.01)
                val = l1 * ww[0] + l2 * ww[1] + l3 * ww[2]
                sub = acc[y0:y1, x0:x1]
                sub[ins] = np.maximum(sub[ins], val[ins])
        from scipy import ndimage
        acc = ndimage.gaussian_filter(acc, 1.2)
        a = (strength * acc)[..., None]
        px[..., :3] = px[..., :3] * (1 - a) + a * np.array(rgb)
        img.pixels.foreach_set(px.ravel()); img.filepath_raw = str(p); img.file_format = 'PNG'; img.save()
        res[Path(p).name] = int((acc > 0.1).sum())
    return res


def crown_measure(H, cams, lm):
    """Bare head outline from each frontal portrait's camera (vertices of the head/neck part and the eyeballs, projected):
    crown = top above the eye line at the eyes' midpoint column, ear_top = highest point, both / eye distance."""
    V = bl.verts(H.ob)[H.tile_head]
    raw = V @ H.Mi[:3, :3].T + H.Mi[:3, 3]
    out = {}
    for c in FRONTAL:
        cam = cams[c]
        px, _ = project(cam, raw)
        e = project(cam, np.array([H.raw(lm['eye_left']), H.raw(lm['eye_right'])]))[0]
        iod = np.linalg.norm(e[0] - e[1]); mx, my = e.mean(0)
        col = np.abs(px[:, 0] - mx) < 0.03 * iod
        out[c] = dict(crown=float((my - px[col, 1].min()) / iod), ear_top=float((my - px[:, 1].min()) / iod))
        out[c]['ear_clear'] = out[c]['ear_top'] - out[c]['crown']
    med = {k: float(np.median([out[c][k] for c in FRONTAL])) for k in ('crown', 'ear_top', 'ear_clear')}
    return dict(per_portrait=out, median=med)


def crown_field(H, lm, h0_iod=0.35, cams=None, ref='p24'):
    """Per-vertex compression weight for the skull top and back: height above the eye line along the head's up axis
    above h0, away from the ears (and the face below h0), fading out toward the body behind the neck cut."""
    V = bl.verts(H.ob)
    p = math.atan2(-H.g[2], -H.g[1])                       # pitch (nose-down positive)
    up = np.array([0.0, -math.sin(p), math.cos(p)])
    E = (lm['eye_left'] + lm['eye_right']) / 2
    iod = np.linalg.norm(lm['eye_left'] - lm['eye_right'])
    if cams is not None:
        # height above the eye line AS SEEN from the frontal portrait camera (portraits look down on her, so the back of
        # the skull rises into the outline even where it is not high on the head), in metres-equivalent
        cam = cams[ref]
        px, _ = project(cam, V @ H.Mi[:3, :3].T + H.Mi[:3, 3])
        e = project(cam, np.array([H.raw(lm['eye_left']), H.raw(lm['eye_right'])]))[0]
        h = (e.mean(0)[1] - px[:, 1]) / np.linalg.norm(e[0] - e[1]) * iod
    else:
        h = (V - E) @ up
    w = smoothstep(h0_iod * iod, (h0_iod + 0.35) * iod, h)
    w *= smoothstep(-0.1 * iod, 0.25 * iod, (V - E) @ (-H.g))   # behind the brow only: the face stays
    for s in ('left', 'right'):                            # keep the ears: distance to the base -> tip segment
        a_, b_ = lm[f'ear_base_{s}'], lm[f'ear_tip_{s}']
        ab = b_ - a_; t = np.clip(((V - a_) @ ab) / (ab @ ab), 0, 1)
        dist = np.linalg.norm(V - (a_ + t[:, None] * ab), axis=1)
        w *= smoothstep(0.22 * iod, 0.42 * iod, dist)
    w *= (1 - smoothstep(0.0, 0.03, (V - H.p0) @ H.n)) * H.hv
    return V, up, h, w, h0_iod * iod


def lower_crown(H, cams, lm, target=0.75, smooth_iters=15):
    """Compress the skull dome toward h0 (vertices move along the head's up axis only; face, eyes, muzzle, ears stay),
    bisecting the compression so the bare crown median over the frontal cameras hits target; then relax the moved
    region a little so the profile slopes instead of denting."""
    me = H.ob.data
    V0, up, h, w, h0 = crown_field(H, lm, cams=cams)
    def apply(k):
        V = V0 - (k * w * np.maximum(h - h0, 0))[:, None] * up
        me.vertices.foreach_set('co', V.ravel()); me.update()
        return crown_measure(H, cams, lm)['median']['crown']
    lo, hi = 0.0, 0.9
    for _ in range(14):
        mid = (lo + hi) / 2
        if apply(mid) > target:
            lo = mid
        else:
            hi = mid
    k = (lo + hi) / 2
    apply(k)
    import scipy.sparse as sp
    E_ = np.empty(len(me.edges) * 2, np.int64); me.edges.foreach_get('vertices', E_); E_ = E_.reshape(-1, 2)
    n = len(me.vertices)
    A = sp.coo_matrix((np.ones(len(E_) * 2), (np.r_[E_[:, 0], E_[:, 1]], np.r_[E_[:, 1], E_[:, 0]])), (n, n)).tocsr()
    Wm = sp.diags(1 / np.maximum(np.asarray(A.sum(1)).ravel(), 1)) @ A
    V = bl.verts(H.ob)
    sel = w > 0.02
    for _ in range(smooth_iters):
        for f in (0.5, -0.53):
            V[sel] += f * (w[sel, None]) * ((Wm @ V)[sel] - V[sel])
    me.vertices.foreach_set('co', V.ravel()); me.update()
    return dict(k=k, moved=int((w > 0.02).sum()), max_move_mm=float((k * w * np.maximum(h - h0, 0)).max() * 1e3))


def eye_uvs():
    """Front planar UVs on the eyeballs (u = local x, v = local z, the unit square = the ball's silhouette seen along
    its gaze -Y): what PAINT paints her real eyes onto."""
    for nm in ('eye_L', 'eye_R'):
        o = bpy.data.objects.get(nm)
        if o is None:
            continue
        me = o.data
        V = np.array([v.co[:] for v in me.vertices])
        r = np.abs(V).max()
        lv = np.empty(len(me.loops), np.int64); me.loops.foreach_get('vertex_index', lv)
        uv = np.stack([0.5 + V[lv, 0] / (2 * r), 0.5 + V[lv, 2] / (2 * r)], 1)
        if 'UVMap' not in me.uv_layers:
            me.uv_layers.new(name='UVMap')
        me.uv_layers['UVMap'].data.foreach_set('uv', uv.ravel())


def placement_update(P, H, lm):
    """head_placement.json with the current (refined) landmark, eye and neck positions in canonical metres."""
    Q = dict(P)
    L = dict(P['landmarks_canonical_m'])
    for k, v in lm.items():
        L[k] = dict(L.get(k, {}), xyz=[round(float(x), 6) for x in v])
    Q['landmarks_canonical_m'] = L
    eyes = {}
    for k, nm in (('eye_left', 'eye_L'), ('eye_right', 'eye_R')):
        o = bpy.data.objects[nm]
        eyes[k] = dict(P.get('eyes', {}).get(k, {}), xyz=[round(float(x), 6) for x in lm[k]],
                       ball_centre=[round(float(x), 6) for x in o.location], radius=round(o.dimensions[0] / 2, 6))
    Q['eyes'] = eyes
    Q['landmark_vertex_ids'] = H.vid
    Q['note'] = 'refined in place by emma3d/asset/head_refine.py; landmarks / eyes = positions on the published head'
    return Q


def table(before, after):
    rows = ['| landmark | before (median / eye dist) | after |', '|---|---|---|']
    for k in NAMES:
        b = before['summary']['err_median'].get(k); a_ = after['summary']['err_median'].get(k) if after else None
        if b is not None:
            rows.append(f'| {k} | {b:.3f} | {a_:.3f} |' if a_ is not None else f'| {k} | {b:.3f} | |')
    rows += ['', '| proportion (model / hers, median) | before | after |', '|---|---|---|']
    for k, v in before['summary']['props_ratio_median'].items():
        a_ = after['summary']['props_ratio_median'].get(k) if after else None
        rows.append(f'| {k} | {v:.3f} | {a_:.3f} |' if a_ is not None else f'| {k} | {v:.3f} | |')
    return '\n'.join(rows)


EYE = dict(ball_r=0.32, proud=0.0018, open_w=0.41, open_h=0.78, tilt_deg=8.0,
           iris_r=0.30, pupil_r=0.55, pupil_w_over_h=0.85,
           iris_inner='#4e3212', iris_outer='#7c5828', iris_rim='#2e1f0e', sclera='#1a120c')   # p24/p27 indoor amber


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--placement', default=str(frame.ASSET / 'head_placement.json'))
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--iters', type=int, default=3)
    ap.add_argument('--crown', type=float, default=None, help='lower the bare crown to this many eye distances')
    ap.add_argument('--src', default=str(frame.ASSET / 'emma_rest.blend'), help='rest mesh .blend to start from')
    ap.add_argument('--out', default=str(frame.ASSET))
    a = ap.parse_args(bl.args())
    Path(a.out).mkdir(parents=True, exist_ok=True)
    P = json.loads(Path(a.placement).read_text())
    cams = json.loads((PH / 'cameras_refined.json').read_text())['cameras']
    if 'landmark_vertex_ids' not in P and (frame.ASSET / 'emma_rest_v3.blend').exists():
        # snap the landmarks once, on the unrefined v3 head (same topology), so every later measure follows them
        bpy.ops.wm.open_mainfile(filepath=str(frame.ASSET / 'emma_rest_v3.blend'))
        H0 = Head(P); H0.landmarks()
        P['landmark_vertex_ids'] = H0.vid
    bpy.ops.wm.open_mainfile(filepath=str(a.src))
    H = Head(P)
    before, lm = measure(H, cams)
    rep = dict(before=before)
    if a.crown is not None:
        rep['crown_before'] = crown_measure(H, cams, lm)
        rep['crown_op'] = lower_crown(H, cams, lm, a.crown)
        rep['crown_after'] = crown_measure(H, cams, lm)
        rep['warps'] = []
        for _ in range(a.iters):                 # re-fit the frontal landmarks (eye point = front of the ball along its gaze)
            m_, lmw = measure(H, cams)
            disp, view = displacements(H, cams, lmw)
            rep['warps'].append(rbf_warp(H, lmw, disp))
        rep['crown_final'] = crown_measure(H, cams, measure(H, cams)[1])
        rep['after'], lm2 = measure(H, cams)
        eye_uvs()
        (Path(a.out) / 'head_placement.json').write_text(json.dumps(placement_update(P, H, lm2), indent=1))
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(a.out) / 'emma_rest_refined.blend'))
    if a.apply:
        rep['eyes'], lid = eyes(H, lm, EYE, None)
        rep['flap_verts_relaxed'] = relax_flaps(H, lm)
        rep['warps'] = []
        for _ in range(a.iters):
            m, lm = measure(H, cams)
            disp, view = displacements(H, cams, lm)
            rep['warps'].append(rbf_warp(H, lm, disp))
        rep['after'], _ = measure(H, cams)
        imgs = [frame.ASSET / 'albedo_head_paint_4k.png', frame.ASSET / 'albedo_head_generated_4k.png']
        rep['lid_paint'] = paint_lids(H, lid, [p for p in imgs if p.exists()])
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(a.out) / 'emma_rest_refined.blend'))
    md = table(before, rep.get('after'))
    (Path(a.out) / 'head_fit.json').write_text(json.dumps(rep, indent=1, default=float))
    (Path(a.out) / 'head_fit.md').write_text(md + '\n')
    print(md)


if __name__ == '__main__':
    main()
