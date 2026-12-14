"""Her head outline against the furred model's, measured in eye distances (base venv).

  env/run base python -m emma3d.fur.head_outline cams   [--placement data/out/fur/groom/head_placement_v3.json]
  env/blender emma3d/fur/groom_render.py -- --blend data/out/fur/groom/emma_fur.blend --what silhouettes
        --cams data/out/fur/groom/outline/cams.json --out data/out/fur/groom/outline/<tag>
  env/run base python -m emma3d.fur.head_outline measure --tag <tag>

Cameras: the portraits' refined cameras (data/out/paint/head/cameras_refined.json, head raw frame) moved to the
canonical frame with the graft's matrix_canonical_from_head_raw, rendered at 2x the crop. Both silhouettes (her soft
matte, the model's alpha) are measured the same way, in units of the eye distance and relative to the eye line:
  width_eye / width_cheek / width_jaw   silhouette span on the rows at 0, 0.5 and 1.0 eye distances below the eye line
  crown       top of the silhouette above the eye line at the eyes' midpoint column
  ear_top     highest silhouette point (ear tips) above the eye line
  ear_clear   ear_top - crown (how far the ears stand above the crown fur)
  ruff_start  first row below the eye line where the span exceeds 1.15 x the span at 0.5 below (-1 = never)
Her eye centres = the hand picks; the model's = its eye landmarks projected with the same camera.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from .body import ROOT

OUT = ROOT / 'data/out/fur/groom/outline'
PORTRAITS = ROOT / 'data/out/head/BEST/portraits'
CAMS = ROOT / 'data/out/paint/head/cameras_refined.json'
FRONT = ['p24', 'p44', 'p27', 'p12', 'p9']
SCALE = 2


def cams(placement):
    P = json.loads(Path(placement).read_text())
    M = np.array(P['matrix_canonical_from_head_raw'])
    Minv = np.linalg.inv(M)
    C = json.loads(CAMS.read_text())['cameras']
    rows = []
    for pid, c in C.items():
        V = np.array(c['V']) @ Minv                       # canonical -> camera
        K = np.array(c['K'], float); K[:2] *= SCALE
        W, H = (np.array(c['crop_wh']) * SCALE).tolist()
        eyes = {k: np.array(P['landmarks_canonical_m'][k]['xyz']) for k in ('eye_left', 'eye_right')}
        for k, v in P.get('eyes', {}).items():
            eyes[k] = np.array(v['xyz'])
        proj = {}
        for k, p in eyes.items():
            q = V[:3, :3] @ p + V[:3, 3]; proj[k] = (K @ (q / q[2]))[:2].tolist()
        rows.append(dict(id=pid, camera_from_canon=V.tolist(), K=K.tolist(), W=int(W), H=int(H), eyes_px=proj,
                         picks={k: (np.array(v) * SCALE).tolist() for k, v in c['picks'].items()}))
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'cams.json').write_text(json.dumps(rows, indent=1))
    print(len(rows), 'portrait cameras:', [r['id'] for r in rows])


def measures(alpha, el, er):
    a = alpha > 0.5
    e = np.linalg.norm(np.subtract(el, er))
    ey = (el[1] + er[1]) / 2; ex = (el[0] + er[0]) / 2
    H, W = a.shape
    def span(dy):
        y = int(round(ey + dy * e))
        if not 0 <= y < H:
            return np.nan
        xs = np.nonzero(a[y])[0]
        if len(xs) == 0:
            return np.nan
        # the run of foreground containing the face centre column (or nearest)
        runs = np.split(xs, np.nonzero(np.diff(xs) > 1)[0] + 1)
        r = min(runs, key=lambda r: 0 if r[0] <= ex <= r[-1] else min(abs(r[0] - ex), abs(r[-1] - ex)))
        return (r[-1] - r[0] + 1) / e
    col = a[:, int(round(ex))]
    top = np.nonzero(col)[0]
    crown = (ey - top[0]) / e if len(top) else np.nan
    ys = np.nonzero(a.any(1))[0]
    ear_top = (ey - ys[0]) / e if len(ys) else np.nan
    ref = span(0.5)
    rs = -1.0
    for dy in np.arange(0.5, 2.5, 0.05):
        s = span(dy)
        if np.isfinite(s) and s > 1.15 * ref:
            rs = float(dy); break
    return dict(width_eye=span(0.0), width_cheek=span(0.5), width_jaw=span(1.0), crown=crown, ear_top=ear_top,
                ear_clear=ear_top - crown, ruff_start=rs)


def measure(tag):
    rows = json.loads((OUT / 'cams.json').read_text())
    res = {}
    for r in rows:
        if r['id'] not in FRONT:
            continue
        m = cv2.imread(str(PORTRAITS / f"{r['id']}_alpha.png"), cv2.IMREAD_UNCHANGED)
        m = m[..., -1] if m.ndim == 3 else m
        m = cv2.resize(m, (r['W'], r['H']), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255
        her = measures(m, r['picks']['eye_left'], r['picks']['eye_right'])
        im = cv2.imread(str(OUT / tag / f"sil_{r['id']}.png"), cv2.IMREAD_UNCHANGED)
        mod = measures(im[..., 3].astype(np.float32) / 255, r['eyes_px']['eye_left'], r['eyes_px']['eye_right'])
        res[r['id']] = dict(her=her, model=mod)
    keys = ['width_eye', 'width_cheek', 'width_jaw', 'crown', 'ear_top', 'ear_clear', 'ruff_start']
    med = {who: {k: float(np.nanmedian([res[p][who][k] for p in res])) for k in keys} for who in ('her', 'model')}
    (OUT / f'outline_{tag}.json').write_text(json.dumps(dict(per_portrait=res, median=med), indent=1))
    print(f'outline ({tag}), medians over {sorted(res)} (eye distances):')
    for k in keys:
        print(f'  {k:12s} her {med["her"][k]:+.2f}   model {med["model"][k]:+.2f}')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['cams', 'measure'])
    ap.add_argument('--placement', default=str(ROOT / 'data/out/fur/groom/head_placement_v3.json'))
    ap.add_argument('--tag', default='fur')
    a = ap.parse_args()
    cams(a.placement) if a.cmd == 'cams' else measure(a.tag)


if __name__ == '__main__':
    main()
