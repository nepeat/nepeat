"""Build measurements on the matched pairs (emma3d.fur.matched): the same quantities on her mask and on the furred
render's alpha, in the same calibrated camera, so the ratio is free of camera and pose differences.

  env/run base python -m emma3d.fur.build_measure [--dir data/out/fur/groom2/matched] [--render fur/fur]
Per sighting (the posed rest mesh, posed_cam.npz, locates the parts in the image):
  side views (left / right): torso depth at mid-body (top of back to bottom of the belly fringe), the near foreleg and
    hind leg: furred width at mid-height of the visible leg, visible leg length (paw bottom to the fringe above it)
  rear / front views: torso width at mid-body height
Pixels -> mm with the depth of the measured part (camera_from_canon carries tiles; tiles_per_m converts).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]


def project(M, K, X):
    M = np.asarray(M); K = np.asarray(K)
    pc = X @ M[:3, :3].T + M[:3, 3]
    return pc[:, :2] / pc[:, 2:] * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]], pc[:, 2]


def run_at(mask, row, col):
    """Horizontal run of mask through (row, col): (x0, x1) or None."""
    r = mask[int(round(row))]
    c = int(round(col))
    if not (0 <= c < len(r)) or not r[c]:
        # nearest set pixel within 15 px
        idx = np.nonzero(r)[0]
        if not len(idx) or np.min(np.abs(idx - c)) > 15:
            return None
        c = idx[np.argmin(np.abs(idx - c))]
    x0 = c
    while x0 > 0 and r[x0 - 1]:
        x0 -= 1
    x1 = c
    while x1 < len(r) - 1 and r[x1 + 1]:
        x1 += 1
    return x0, x1


def col_run(mask, col, row_from):
    """Vertical run of mask in column col containing row_from: (y0, y1)."""
    c = mask[:, int(round(col))]
    y = int(round(row_from))
    if not c[y]:
        idx = np.nonzero(c)[0]
        if not len(idx):
            return None
        y = idx[np.argmin(np.abs(idx - y))]
    y0 = y
    while y0 > 0 and c[y0 - 1]:
        y0 -= 1
    y1 = y
    while y1 < len(c) - 1 and c[y1 + 1]:
        y1 += 1
    return y0, y1


def band(mask, col, half=3):
    return mask[:, max(0, int(col) - half):int(col) + half + 1].any(1)


def perp_run(mask, p, d, maxlen=400):
    """Run of mask through point p along unit direction d (both ways): (length px, a, b) with a, b the end points."""
    H, W = mask.shape
    def inside(q):
        x, y = int(round(q[0])), int(round(q[1]))
        return 0 <= x < W and 0 <= y < H and mask[y, x]
    if not inside(p):
        return None
    t0 = 0
    while t0 < maxlen and inside(p - (t0 + 1) * d):
        t0 += 1
    t1 = 0
    while t1 < maxlen and inside(p + (t1 + 1) * d):
        t1 += 1
    return t0 + t1 + 1, p - t0 * d, p + t1 * d


def leg_measure(mask, M, K, s, Vp, sets):
    """sets: (lower joint, upper joint) canon positions of one leg segment (fore: wrist -> elbow, hind: hind paw ->
    hock). Width across the segment axis at its middle, and the visible length: the mask's end beyond the lower joint
    (toes) up the axis to where the run across it first exceeds 2x the mid width (the belly / britches fringe)."""
    (lo, up), zz = project(M, K, np.array(sets))
    mi = (lo + up) / 2
    z = zz.mean()
    ax = up - lo
    if np.linalg.norm(ax) < 3:
        return None
    ax /= np.linalg.norm(ax)
    pp = np.array([-ax[1], ax[0]])
    w = perp_run(mask, mi, pp)
    if w is None:
        return None
    wmid = w[0]
    centre = (w[1] + w[2]) / 2
    end = perp_run(mask, centre, -ax)            # along the axis: end[2] is the paw end
    paw = end[2] if end else centre
    # up the leg until the cross run widens past 2x
    top = centre
    for t in range(1, 400):
        q = centre + t * ax
        r = perp_run(mask, q, pp, maxlen=int(4 * wmid))
        if r is None or r[0] > 2.0 * wmid:
            break
        top = q
    mm = lambda px: px * z / s / K[0][0] * 1000
    return dict(width_mm=mm(wmid), visible_length_mm=mm(np.linalg.norm(top - paw)), px=dict(mid=centre.tolist(), paw=paw.tolist(), top=top.tolist(), w=int(wmid)))


def joints_canon(P, fid, Vp, rest_to_rig):
    """The sighting's joint positions in the frame of the Blender-posed rest mesh (similarity fitted on the skinned
    vertices, exact up to float noise)."""
    import torch
    from .matched import umeyama
    with torch.no_grad():
        R = P.rotations(fid)
        v = P.rig.skin(R)[0].cpu().numpy()
        j = P.rig.joints(R)[0].cpu().numpy()
    s_, R_, t_ = umeyama(v[rest_to_rig], Vp)
    return s_ * j @ R_.T + t_


def measure(mask, M, K, s, Vp, sel, view):
    """mask bool (H, W); Vp posed canon vertices; sel: dict of vertex index sets."""
    out = {}
    mm = lambda px, z: px * z / s / K[0][0] * 1000      # z in tiles -> metres; px at that depth -> mm
    uv_mid, z_mid = project(M, K, Vp[sel['mid']])
    cm, rm = np.median(uv_mid, 0); zm = np.median(z_mid)
    for leg, sets in sel['legs'].items():
        r = leg_measure(mask, M, K, s, Vp, sets)
        if r:
            out[f'{leg}_width_mm'] = r['width_mm']; out[f'{leg}_visible_length_mm'] = r['visible_length_mm']
            out.setdefault('_px', {})[leg] = r['px']
    if view in ('left', 'right'):
        rt = col_run(mask, cm, rm)
        if rt:
            out['torso_depth_mm'] = mm(rt[1] - rt[0], zm)
    elif view in ('rear', 'front'):
        rr = run_at(mask, rm, cm)
        if rr:
            out['torso_width_mm'] = mm(rr[1] - rr[0] + 1, zm)
    return out


def outline_offsets(real, ren, M, K, s, Vp, vreg, names, step=3):
    """Signed outline offsets per body region (mm): + = the furred render sticks out beyond her outline, - = it falls
    short (taken on both outlines: render outline vs her mask, her outline vs the render). Region of an outline point =
    region of the nearest projected posed vertex (occlusion ignored: a partition of the outline only)."""
    from scipy.ndimage import distance_transform_edt as edt
    from scipy.spatial import cKDTree
    uv, z = project(M, K, Vp)
    tree = cKDTree(uv)
    sd = lambda m: edt(~m) - edt(m)               # + outside m
    sdH, sdF = sd(real), sd(ren)
    res = {}
    for mask, sdo, sign in ((ren, sdH, 1), (real, sdF, -1)):
        cs, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        if not cs:
            continue
        pts = max(cs, key=len)[::step, 0, :]
        _, j = tree.query(pts + 0.5)
        off = sign * sdo[pts[:, 1], pts[:, 0]]
        mm = off * z[j] / s / K[0][0] * 1000
        for r, v in zip(vreg[j], mm):
            res.setdefault(names[r], []).append(float(v))
    return res


def tail_width(mask, M, K, s, Vp, tail_idx):
    """Plume width across the tail (mm): the projected tail vertices give the axis (PCA) and depth; mask runs
    perpendicular to it at 30..80 % of its length (median, and the max as the widest point)."""
    uv, z = project(M, K, Vp[tail_idx])
    if len(uv) < 20:
        return None
    c = uv.mean(0)
    _, _, vt = np.linalg.svd(uv - c)
    ax = vt[0]; pp = np.array([-ax[1], ax[0]])
    t = (uv - c) @ ax
    ws = []
    for q in np.linspace(np.percentile(t, 30), np.percentile(t, 80), 11):
        sel = np.abs(t - q) < (t.max() - t.min()) / 20
        if sel.sum() < 3:
            continue
        p = c + q * ax + pp * np.median((uv[sel] - c) @ pp)
        r = perp_run(mask, p, pp, maxlen=600)
        if r is not None:
            ws.append(r[0] * np.median(z[sel]) / s / K[0][0] * 1000)
    return dict(median_mm=round(float(np.median(ws)), 1), max_mm=round(float(np.max(ws)), 1), n=len(ws)) if ws else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default=str(ROOT / 'data/out/fur/groom2/matched'))
    ap.add_argument('--render', default='fur/fur')
    ap.add_argument('--alpha', type=float, default=0.5, help='render alpha threshold (0.9 ~ the opaque body of the coat, where a SAM mask tends to stop)')
    ap.add_argument('--tag', default='')
    ap.add_argument('--regions', default=str(ROOT / 'data/out/fur/groom2/color/rest_regions.npz'))
    ap.add_argument('--posed', default='', help='posed vertices of the groom body (emma3d/fur/posed_dump.py); default DIR/posed_cam.npz')
    a = ap.parse_args()
    d = Path(a.dir)
    C = json.loads((d / 'cams.json').read_text())
    D = np.load(a.posed or (d / 'posed_cam.npz'))
    R = np.load(a.regions)
    vreg, names = R['vreg'], list(R['names'])
    rest = D['rest']

    sel_base = {'mid': np.nonzero(np.isin(vreg, [names.index('back'), names.index('belly')]) & (np.abs(rest[:, 1] - 0.0) < 0.015))[0]}
    from scipy.spatial import cKDTree
    from emma3d.rig.pose import Posed
    P = Posed()
    _, rest_to_rig = cKDTree(P.rig.verts.cpu().numpy()).query(rest)
    rows, offs = [], {}
    for c in C:
        view = c['view']
        Vp = D[c['id']]
        sel = dict(sel_base)
        Jc = joints_canon(P, c['fid'], Vp, rest_to_rig)
        jn = P.rig.names if hasattr(P.rig, 'names') else P.meta['names']
        J = lambda n: Jc[list(jn).index(n)]
        sel['legs'] = {'fore_L': (J('wrist.L'), J('elbow.L')), 'fore_R': (J('wrist.R'), J('elbow.R')),
                       'hind_L': (J('hind_paw.L'), J('hock.L')), 'hind_R': (J('hind_paw.R'), J('hock.R'))}
        real = cv2.imread(str(d / f"mask_{c['id']}.png"), cv2.IMREAD_GRAYSCALE) > 127
        ren = cv2.imread(str(d / f"{a.render}_{c['id']}.png"), cv2.IMREAD_UNCHANGED)[..., 3] > int(255 * a.alpha)
        oo = outline_offsets(real, ren, c['camera_from_canon'], c['K'], c['tiles_per_m'], Vp, vreg, names)
        for k, v in oo.items():
            offs.setdefault(k, []).extend(v)
        mr = measure(real, c['camera_from_canon'], c['K'], c['tiles_per_m'], Vp, sel, view)
        mf = measure(ren, c['camera_from_canon'], c['K'], c['tiles_per_m'], Vp, sel, view)
        pr, pf = mr.pop('_px', {}), mf.pop('_px', {})
        row = dict(id=c['id'], view=view, photo={k: round(float(v), 1) for k, v in mr.items()}, render={k: round(float(v), 1) for k, v in mf.items()},
                   ratio={k: round(float(mr[k] / mf[k]), 3) for k in mr if k in mf and mf[k] > 0}, px_photo=pr, px_render=pf)
        ti = np.nonzero(vreg == names.index('tail'))[0]
        row['tail_plume'] = dict(photo=tail_width(real, c['camera_from_canon'], c['K'], c['tiles_per_m'], Vp, ti),
                                 render=tail_width(ren, c['camera_from_canon'], c['K'], c['tiles_per_m'], Vp, ti))
        rows.append(row)
        print(row)
    agg = {}
    for r in rows:
        for k, v in r['ratio'].items():
            agg.setdefault(k, []).append(v)
    # legs pooled (fore = fore_L / fore_R, hind likewise); a leg counts only where it stands free of the body in both
    # images (cross run 10..70 mm in both), the others are runs across the body silhouette
    agg = {}
    for r in rows:
        for k, v in r['ratio'].items():
            if '_width' in k or '_visible' in k:
                leg = k.split('_')[0] + '_' + k.split('_')[1]
                wp, wr = r['photo'].get(f'{leg}_width_mm', 0), r['render'].get(f'{leg}_width_mm', 0)
                if not (10 < wp < 70 and 10 < wr < 70):
                    continue
            agg.setdefault(k, []).append(v)
    pooled = {}
    for k, v in agg.items():
        kk = k.replace('_L_', '_').replace('_R_', '_')
        pooled.setdefault(kk, []).extend(v)
    summ = {k: dict(median_ratio=round(float(np.median(v)), 3), n=len(v), values=v) for k, v in pooled.items()}
    ol = {k: dict(median_mm=round(float(np.median(v)), 1), p25=round(float(np.percentile(v, 25)), 1), p75=round(float(np.percentile(v, 75)), 1), n=len(v))
          for k, v in offs.items() if len(v) > 20}
    (d / f'build_measure{a.tag}.json').write_text(json.dumps(dict(rows=rows, summary=summ, outline_offsets_mm=ol), indent=1))
    print('outline offsets (mm, + = render beyond her):', json.dumps(ol))
    print(json.dumps(summ, indent=1))


if __name__ == '__main__':
    main()
