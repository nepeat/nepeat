"""Silhouette deficit: how far her real outline lies beyond the rigid render, per body region and view direction.

For every accepted registration (emma3d.refine registrations.json) the asset is rendered at its registered pose with
per-Gaussian region labels and depth. At each pixel of the render's silhouette boundary the signed distance to her real
mask outline is read off (positive: the real cat extends beyond the render) and turned into tiles with the render depth.
Per frame and region the median is kept; the table pools frames (median and quartiles), so pose noise in either
direction does not dominate. Pixels near the sensor edge (invalid crop area) are ignored.

Also per frame: a "zone" IoU per region (every pixel of render or real mask belongs to the region of the nearest render
pixel) and the tail-zone area ratio real / render (tail width, since its length is fixed by the pose).

  env/run base python -m emma3d.fur.measure --posture walk [--fur data/out/fur/walk/fur.ply]
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import cv2
import numpy as np
import torch
from scipy import ndimage

from emma3d.refine import register as rg
from emma3d.refine.frames import index_rows, load_crop
from .body import REG, REGIONS, RID, ROOT

VIEWS = ['front', 'front-left', 'left', 'rear-left', 'rear', 'rear-right', 'right', 'front-right']
RES = 384


def split(posture, holdout=0.3):
    """Accepted frames, split by clip (hash of the clip id): (measure, verify)."""
    reg = json.loads(REG[posture].read_text())
    acc = [f for f in reg['frames'] if not f['reject']]
    h = lambda c: int(hashlib.sha1(c.encode()).hexdigest()[:8], 16) / 2 ** 32
    return [f for f in acc if h(f['clip_id']) >= holdout], [f for f in acc if h(f['clip_id']) < holdout]


def crops_for(frames):
    rows = {r['id']: r for r in index_rows()}
    return [load_crop(rows[f['id']]) for f in frames]


def render_labels(splat, region, s, crop, pose, res=RES):
    """-> alpha (H,W), region map (H,W) int, depth (H,W) (tiles, alpha-normalised), f (px)."""
    sp = rg.scaled(splat, s)
    V = torch.tensor(crop['Vw'], dtype=torch.float32, device='cuda')[None] @ rg.pose_mats(
        torch.tensor([pose], dtype=torch.float32, device='cuda'))
    K = rg.k_at(torch.tensor(crop['K'], dtype=torch.float32, device='cuda')[None], res, 640)
    zc = (sp.means @ V[0, :3, :3].T + V[0, :3, 3])[:, 2:3]
    col = torch.zeros(sp.n, 16, device='cuda')
    col[torch.arange(sp.n, device='cuda'), region] = 1
    col[:, 15:16] = zc
    with torch.no_grad():
        out, al = rg.render_views(sp, V, K, res, colors=col)
    a = al[0]
    lab = out[0, ..., :len(REGIONS)].argmax(-1)
    dep = out[0, ..., 15] / a.clamp_min(1e-4)
    return a.cpu().numpy(), lab.cpu().numpy(), dep.cpu().numpy(), float(K[0, 0, 0])


def frame_stats(crop, a, lab, dep, f, res=RES, zone=None):
    """zone: (H,W) region partition to score in (default: nearest pixel of this render; pass the base's to compare
    two renders on the same pixels)."""
    M = cv2.resize(crop['mask'].astype(np.float32) / 255, (res, res), interpolation=cv2.INTER_AREA) > 0.5
    V = cv2.resize(crop['valid'].astype(np.float32), (res, res), interpolation=cv2.INTER_AREA) > 0.99
    S = a > 0.5
    Vd = cv2.erode(V.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    Vd[:4], Vd[-4:], Vd[:, :4], Vd[:, -4:] = False, False, False, False
    sdf = cv2.distanceTransform(M.astype(np.uint8), cv2.DIST_L2, 5) - cv2.distanceTransform((~M).astype(np.uint8), cv2.DIST_L2, 5)
    bnd = S & ~(cv2.erode(S.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & Vd
    off = sdf[bnd] * dep[bnd] / f          # tiles
    rb = lab[bnd]
    # nearest render region for every pixel
    if zone is None:
        zone = zone_map(a, lab)
    out = {}
    for r, name in enumerate(REGIONS):
        sel = rb == r
        z = (zone == r) & V
        d = {}
        if sel.sum() >= 12:
            d['offset'] = float(np.median(off[sel]))
            d['n_px'] = int(sel.sum())
        u = ((M | S) & z).sum()
        if u >= 30:
            d['zone_iou'] = float((M & S & z).sum() / u)
            d['area_real'], d['area_render'] = int((M & z).sum()), int((S & z).sum())
        if d:
            out[name] = d
    iou = float((M & S & V).sum() / max(((M | S) & V).sum(), 1))
    return dict(iou=iou, regions=out)


def zone_map(a, lab):
    _, (iy, ix) = ndimage.distance_transform_edt(~(a > 0.5), return_indices=True)
    return lab[iy, ix]


def run(splat, region, s, frames, crops, zones=None):
    """Per-frame stats; zones: list of fixed partitions (see zone_maps) or None."""
    res = []
    for i, (fr, c) in enumerate(zip(frames, crops)):
        a, lab, dep, f = render_labels(splat, region, s, c, fr['pose'])
        st = frame_stats(c, a, lab, dep, f, zone=None if zones is None else zones[i])
        st.update(id=fr['id'], view=fr['view'], clip=fr['clip_id'])
        res.append(st)
    return res


def zone_maps(splat, region, s, frames, crops):
    out = []
    for fr, c in zip(frames, crops):
        a, lab, _, _ = render_labels(splat, region, s, c, fr['pose'])
        out.append(zone_map(a, lab))
    return out


def table(stats, length):
    """Pooled per-region (and per region x view) statistics of the per-frame median offsets."""
    T = {}
    for name in REGIONS:
        v = np.array([s['regions'][name]['offset'] for s in stats if 'offset' in s['regions'].get(name, {})])
        zi = np.array([s['regions'][name]['zone_iou'] for s in stats if 'zone_iou' in s['regions'].get(name, {})])
        if len(v) < 3:
            continue
        q = np.percentile(v, [25, 50, 75])
        row = dict(n_frames=int(len(v)), p25=float(q[0]), median=float(q[1]), p75=float(q[2]),
                   median_frac_body=float(q[1] / length), zone_iou=float(np.median(zi)) if len(zi) else None, by_view={})
        for vw in VIEWS:
            vv = [s['regions'][name]['offset'] for s in stats if s['view'] == vw and 'offset' in s['regions'].get(name, {})]
            if len(vv) >= 3:
                row['by_view'][vw] = dict(n=len(vv), median=float(np.median(vv)))
        T[name] = row
    return T


def tail_ratio(stats):
    r = [s['regions']['tail']['area_real'] / max(s['regions']['tail']['area_render'], 1) for s in stats
         if 'area_real' in s['regions'].get('tail', {}) and s['regions']['tail']['area_render'] > 50]
    return (float(np.median(r)), len(r)) if r else (None, 0)


def table_md(T, length, title):
    lines = [f'### {title}', '', f'body length (nose to rump, model) = {length:.3f} tiles. Offsets in tiles; + = real outline beyond the render.', '',
             '| region | frames | p25 | median | p75 | median / body length | zone IoU | ' + ' | '.join(VIEWS) + ' |',
             '|---|---|---|---|---|---|---|' + '---|' * len(VIEWS)]
    for name, r in T.items():
        bv = ' | '.join(f"{r['by_view'][v]['median']:+.3f} ({r['by_view'][v]['n']})" if v in r['by_view'] else '' for v in VIEWS)
        zi = f"{r['zone_iou']:.3f}" if r['zone_iou'] is not None else ''
        lines.append(f"| {name} | {r['n_frames']} | {r['p25']:+.3f} | **{r['median']:+.3f}** | {r['p75']:+.3f} | {r['median_frac_body']:+.1%} | {zi} | {bv} |")
    return '\n'.join(lines)


def main():
    from .body import load_body
    ap = argparse.ArgumentParser()
    ap.add_argument('--posture', required=True, choices=['walk', 'loaf'])
    ap.add_argument('--base', help='base .ply (default: data/out/gen/BEST/<posture>)')
    ap.add_argument('--out', help='default data/out/fur/<posture>')
    a = ap.parse_args()
    base = Path(a.base) if a.base else next((ROOT / 'data/out/gen/BEST' / a.posture).glob('*.ply'))
    out = Path(a.out) if a.out else ROOT / 'data/out/fur' / a.posture
    out.mkdir(parents=True, exist_ok=True)
    b = load_body(base, a.posture)
    meas, ver = split(a.posture)
    st = run(b.asset.splat, b.region, b.s, meas, crops_for(meas))
    T = table(st, b.length)
    (out / 'deficit.json').write_text(json.dumps(dict(base=str(base), body_length_tiles=b.length, frames=[f['id'] for f in meas],
                                                     table=T, tail_area_ratio=tail_ratio(st), per_frame=st), indent=1))
    md = table_md(T, b.length, f'{a.posture}: deficit of the base on {len(meas)} measurement frames')
    (out / 'deficit.md').write_text(md + '\n')
    print(md)
    print('tail area ratio real/render', tail_ratio(st), 'median IoU', np.median([s['iou'] for s in st]))


if __name__ == '__main__':
    main()
