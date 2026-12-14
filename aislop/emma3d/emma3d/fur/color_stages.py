"""Where does her coat's contrast go? Colour of the same mesh points through four stages (base venv).

  (a) real keyframe pixels after PAINT's neutral white balance (gain = mean white / this frame's white, as
      emma3d.paint.project.Keyframe.white: bright, low-chroma pixels inside her mask)
  (b) the painted albedo (data/out/paint/albedo_4k.png) at the points' UVs
  (c) the bare rest mesh with that albedo rendered in Cycles under the studio light (groom_render keyframes, no fur)
  (d) the groomed render, same camera, same light
Points: rest-mesh vertices visible (ray cast) from the three keyframes PAINT took its big regions from (left flank,
right flank, front: chest and face), well inside her mask; classed by their painted-albedo colour into dark, orange,
white and mid. Per class and stage: median sRGB, luminance Y (linear) and HSV saturation.

  env/run base python -m emma3d.fur.color_stages keys          # cameras + real crops -> data/out/fur/groom/color/keys
  env/blender emma3d/fur/groom_render.py -- --blend ... --what keyframes --cams .../keys/cams.json --out .../color/<tag> [--no-fur 1]
  env/run base python -m emma3d.fur.color_stages table --fur <tag> [--bare bare]
  env/run base python -m emma3d.fur.color_stages fit --fur <tag>   # per-channel power law  fur = a * albedo^g  (and bare = b * albedo)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import open3d as o3d
import trimesh
from scipy import ndimage

from emma3d.asset import frame as fr
from emma3d.refine.frames import index_rows, load_crop
from .body import ROOT

OUT = ROOT / 'data/out/fur/groom/color'
KEYS = {'left': 'fc_932c2cd9-4fc4-427b-9591-fc6e86ff8e73_0018', 'right': 'fc_932c2cd9-4fc4-427b-9591-fc6e86ff8e73_4_0007',
        'front': 'fc_1dd8028d-6b24-4258-9209-6a6c8b2102cb_1_f00346'}
GEN_INPUTS = ['fc_1dd8028d-6b24-4258-9209-6a6c8b2102cb_1_f00346', 'fc_1dd8028d-6b24-4258-9209-6a6c8b2102cb_1_f00395',
              'fc_8b5c0027-f360-4dbe-a153-44843ac185fe_f00479', 'fc_932c2cd9-4fc4-427b-9591-fc6e86ff8e73_0018',
              'fc_932c2cd9-4fc4-427b-9591-fc6e86ff8e73_4_0007', 'fc_a88402b9-bb74-4bf8-a6c6-916defb2a7c9_0025',
              'fc_a88402b9-bb74-4bf8-a6c6-916defb2a7c9_0041', 'fc_f630a3a8-a7fd-400a-b840-964bc6e460df_2_0054']


def lin(s):
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)


def white(img, mask):
    m = (mask > 127) & (ndimage.distance_transform_edt(mask > 127) > 6)
    px = img[m].astype(np.float32) / 255
    lum = px.mean(1); chroma = (px.max(1) - px.min(1)) / np.maximum(px.max(1), 1e-3)
    sel = (lum > np.quantile(lum, 0.8)) & (chroma < np.quantile(chroma, 0.5))
    return px[sel].mean(0)


def keys():
    rows = {r['id']: r for r in index_rows()}
    _, regs = fr.registrations()
    whites = {i: white(*(lambda c: (c['img'], c['mask']))(load_crop(rows[i]))) for i in GEN_INPUTS if i in rows}
    target = np.mean(list(whites.values()), 0)
    (OUT / 'keys').mkdir(parents=True, exist_ok=True)
    cams = []
    for view, i in KEYS.items():
        c = load_crop(rows[i])
        gain = target / whites[i]
        wb = np.clip(c['img'].astype(np.float32) / 255 * gain, 0, 1)
        cv2.imwrite(str(OUT / 'keys' / f'real_{view}.png'), cv2.cvtColor((wb * 255).round().astype(np.uint8), cv2.COLOR_RGB2BGR))
        cv2.imwrite(str(OUT / 'keys' / f'mask_{view}.png'), c['mask'])
        M = c['Vw'] @ fr.world_from_canon(regs[i]['pose'])
        cams.append(dict(id=view, frame=i, camera_from_canon=M.tolist(), K=np.asarray(c['K']).tolist(), W=640, H=640,
                         wb_gain=gain.tolist()))
    (OUT / 'keys' / 'cams.json').write_text(json.dumps(cams, indent=1))
    print('white target', target.round(3), {v: np.round(np.asarray(c['wb_gain']), 3).tolist() for v, c in zip(KEYS, cams)})


def samples(albedo_path=ROOT / 'data/out/paint/albedo_4k.png'):
    """Per keyframe: visible, well-inside vertices -> pixel, albedo sRGB."""
    m = trimesh.load(ROOT / 'data/out/asset/emma_rest.obj', process=False, force='mesh')
    V = np.asarray(m.vertices); uv = np.asarray(m.visual.uv)
    alb = cv2.cvtColor(cv2.imread(str(albedo_path)), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    h, w = alb.shape[:2]
    A = alb[np.clip(((1 - uv[:, 1]) * h).astype(int), 0, h - 1), np.clip((uv[:, 0] * w).astype(int), 0, w - 1)]
    sc = o3d.t.geometry.RaycastingScene()
    sc.add_triangles(o3d.core.Tensor(V.astype(np.float32)), o3d.core.Tensor(np.asarray(m.faces).astype(np.uint32)))
    out = {}
    for c in json.loads((OUT / 'keys' / 'cams.json').read_text()):
        M = np.array(c['camera_from_canon']); K = np.array(c['K'])
        s = np.cbrt(np.linalg.det(M[:3, :3])); Rm, t = M[:3, :3] / s, M[:3, 3] / s
        C = -Rm.T @ t
        d = V - C; L = np.linalg.norm(d, axis=1)
        hit = sc.cast_rays(o3d.core.Tensor(np.concatenate([np.repeat(C[None], len(V), 0), d / L[:, None]], 1).astype(np.float32)))['t_hit'].numpy()
        vis = np.abs(hit - L) < 1e-3
        pc = V @ M[:3, :3].T + M[:3, 3]
        px = pc[:, :2] / pc[:, 2:] * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]]
        mask = cv2.imread(str(OUT / 'keys' / f"mask_{c['id']}.png"), 0) > 127
        inside = ndimage.distance_transform_edt(mask)
        ix = np.clip(px.astype(int), 0, 639)
        ok = vis & (inside[ix[:, 1], ix[:, 0]] > 10)
        out[c['id']] = dict(idx=np.nonzero(ok)[0], px=ix[ok], A=A[ok])
    return out


def classes(A):
    hsv = cv2.cvtColor((A[None] * 255).astype(np.uint8), cv2.COLOR_RGB2HSV)[0].astype(float)
    lum = A @ [0.2126, 0.7152, 0.0722]
    sat = hsv[:, 1] / 255; hue = hsv[:, 0] * 2
    return {'dark': lum <= np.quantile(lum, 0.1),
            'orange': (hue >= 10) & (hue <= 45) & (sat >= np.quantile(sat, 0.85)) & (lum > np.quantile(lum, 0.3)),
            'white': (lum >= np.quantile(lum, 0.9)) & (sat <= np.quantile(sat, 0.5)),
            'mid': (lum >= np.quantile(lum, 0.4)) & (lum <= np.quantile(lum, 0.6))}


def read(path, px, win=2):
    im = cv2.imread(str(path), cv2.IMREAD_UNCHANGED)
    rgb = cv2.cvtColor(im[..., :3], cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    rgb = cv2.blur(rgb, (2 * win + 1, 2 * win + 1))
    a = im[..., 3].astype(np.float32) / 255 if im.shape[2] == 4 else np.ones(rgb.shape[:2])
    return rgb[px[:, 1], px[:, 0]], a[px[:, 1], px[:, 0]]


def stats(S):
    lum = lin(S) @ [0.2126, 0.7152, 0.0722]
    mx, mn = S.max(1), S.min(1)
    sat = (mx - mn) / np.maximum(mx, 1e-4)
    return dict(srgb=np.median(S, 0).round(3).tolist(), Y=float(np.median(lum)), S=float(np.median(sat)))


def stage_data(fur, bare):
    smp = samples()
    D = {}
    for view, s in smp.items():
        real, _ = read(OUT / 'keys' / f'real_{view}.png', s['px'])
        b, ab = read(OUT / bare / f'key_{view}.png', s['px'], 1)
        f, af = read(OUT / fur / f'key_{view}.png', s['px'], 1)
        ok = (ab > 0.99) & (af > 0.99)
        D[view] = dict(A=s['A'][ok], a=real[ok], c=b[ok], d=f[ok])
    return D


def table(fur, bare):
    D = stage_data(fur, bare)
    allc = {k: np.concatenate([D[v][k] for v in D]) for k in ('A', 'a', 'c', 'd')}
    cl = classes(allc['A'])
    rows = []
    for name, sel in cl.items():
        r = dict(cls=name, n=int(sel.sum()))
        for st, key in (('a real (WB)', 'a'), ('b albedo', 'A'), ('c bare render', 'c'), ('d groom render', 'd')):
            r[st] = stats(allc[key][sel])
        rows.append(r)
    # contrast: dark vs white luminance ratio per stage
    con = {st: rows[2][st]['Y'] / max(rows[0][st]['Y'], 1e-4) for st in ('a real (WB)', 'b albedo', 'c bare render', 'd groom render')}
    res = dict(fur=fur, bare=bare, n_points=int(len(allc['A'])), rows=rows, white_over_dark_Y=con)
    (OUT / f'stages_{fur}.json').write_text(json.dumps(res, indent=1))
    lines = [f'| class (n) | stage | sRGB median | Y (linear) | saturation |', '|---|---|---|---|---|']
    for r in rows:
        for st in ('a real (WB)', 'b albedo', 'c bare render', 'd groom render'):
            lines.append(f"| {r['cls']} ({r['n']}) | {st} | {r[st]['srgb']} | {r[st]['Y']:.3f} | {r[st]['S']:.2f} |")
    lines.append('')
    lines.append('white / dark luminance ratio: ' + ', '.join(f'{k} {v:.1f}' for k, v in con.items()))
    md = '\n'.join(lines)
    (OUT / f'stages_{fur}.md').write_text(md + '\n')
    print(md)


def fit(fur, bare):
    """Per channel, in linear light: groom = a * albedo^g, bare = b * albedo. The pre-compensated strand colour
    c = (b / a)^(1/g) * albedo^(1/g) makes the groom render match the bare render."""
    D = stage_data(fur, bare)
    A = lin(np.concatenate([D[v]['A'] for v in D])); c = lin(np.concatenate([D[v]['c'] for v in D])); d = lin(np.concatenate([D[v]['d'] for v in D]))
    ok = (A > 0.01).all(1) & (c > 0.005).all(1) & (d > 0.005).all(1)
    out = {}
    for ch, nm in enumerate('rgb'):
        x = np.log(A[ok, ch])
        g, la = np.polyfit(x, np.log(d[ok, ch]), 1)
        lb = np.median(np.log(c[ok, ch]) - x)
        out[nm] = dict(g=float(g), a=float(np.exp(la)), b=float(np.exp(lb)))
    gm = float(np.mean([out[k]['g'] for k in 'rgb']))
    gain = [float((out[k]['b'] / out[k]['a']) ** (1 / out[k]['g'])) for k in 'rgb']
    res = dict(per_channel=out, power=1 / gm, gain=gain, n=int(ok.sum()))
    print(json.dumps(res, indent=1))
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['keys', 'table', 'fit'])
    ap.add_argument('--fur', default='fur'); ap.add_argument('--bare', default='bare')
    a = ap.parse_args()
    {'keys': keys, 'table': lambda: table(a.fur, a.bare), 'fit': lambda: fit(a.fur, a.bare)}[a.cmd]()


if __name__ == '__main__':
    main()
