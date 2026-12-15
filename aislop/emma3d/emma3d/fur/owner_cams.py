"""Owner renders of the furred v4.9 model: look-at cameras framed on the posed model (posed_dump npz), split in tiles
(the 10 GB cap: one 1600 px furred render can run out), rendered with groom_pose --cams ... --ground catcher (soft
shadow on a shadow-catcher floor, transparent film), then stitched and laid on a plain mid-grey ground.

  env/run base python -m emma3d.fur.owner_cams cams --posed posed_v49c.npz --out owner_cams.json
  env/run base python -m emma3d.fur.owner_cams compose --cams owner_cams.json --dir RENDERS --out data/out/asset_v4/renders
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
# name, action, direction to the camera (canonical: -Y = her front, -X = her right), elevation deg, distance m, W, H,
# subject ('all' or 'head' = head and chest), fill
VIEWS = [('hero_34_front_right', 'look_right', (-0.55, -0.83), 10, 1.6, 1600, 1600, 'all', 0.86),
         ('side_level_right', 'stand', (-1.0, 0.0), 0, 3.0, 1600, 1000, 'all', 0.9),
         ('front_portrait', 'stand', (0.0, -1.0), 4, 1.4, 1600, 1600, 'head', 0.55),
         ('rear_34_right', 'stand', (-0.55, 0.83), 15, 1.6, 1600, 1600, 'all', 0.86),
         ('side_level_left', 'stand', (1.0, 0.0), 0, 3.0, 1600, 1000, 'all', 0.9),
         ('hero_34_front_left', 'stand', (0.55, -0.83), 10, 1.6, 1600, 1600, 'all', 0.86)]


def look_at(C, T):
    z = (T - C) / np.linalg.norm(T - C)
    x = np.cross(z, [0, 0, 1.0]); x /= np.linalg.norm(x)
    y = np.cross(z, x)
    R = np.stack([x, y, z]); M = np.eye(4); M[:3, :3] = R; M[:3, 3] = -R @ C
    return M


def cams(a):
    z = np.load(a.posed)
    head = np.load(ROOT / 'data/out/asset_v4/head_measure/model_v45.npz')['head'] > 0.5
    out = []
    for name, act, d, el, dist, W, H, subj, fill in VIEWS:
        P = z[act]
        S = P if subj == 'all' else P[head]
        T = (S.min(0) + S.max(0)) / 2
        e = np.radians(el); dv = np.array([d[0] * np.cos(e), d[1] * np.cos(e), np.sin(e)]); dv /= np.linalg.norm(dv)
        M = look_at(T + dv * dist, T)
        X = S @ M[:3, :3].T + M[:3, 3]; q = X[:, :2] / X[:, 2:]
        lo, hi = q.min(0), q.max(0)
        f = fill * min(W / (hi[0] - lo[0]), H / (hi[1] - lo[1]))
        cx, cy = W / 2 - f * (lo[0] + hi[0]) / 2, H / 2 - f * (lo[1] + hi[1]) / 2
        tw, th = W // 2, H // 2
        for i in range(2):
            for j in range(2):
                x0, y0 = i * tw, j * th
                out.append(dict(id=f'{name}__t{i}{j}', view=name, action=act, camera_from_canon=M.tolist(),
                                K=[[f, 0, cx - x0], [0, f, cy - y0], [0, 0, 1]], W=tw, H=th, tile=[x0, y0], full_wh=[W, H]))
    Path(a.out).write_text(json.dumps(out, indent=1))
    print(len(out), 'tiles')


def compose(a):
    import cv2
    cs = json.loads(Path(a.cams).read_text())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for v in dict.fromkeys(c['view'] for c in cs):
        W, H = next(c['full_wh'] for c in cs if c['view'] == v)
        cv = np.zeros((H, W, 4), np.float32)
        for c in cs:
            if c['view'] != v:
                continue
            t = cv2.imread(str(Path(a.dir) / f"{a.prefix}_{c['id']}.png"), cv2.IMREAD_UNCHANGED).astype(np.float32) / 255
            x0, y0 = c['tile']; cv[y0:y0 + t.shape[0], x0:x0 + t.shape[1]] = t
        al = cv[..., 3:]
        img = cv[..., :3] * al + (a.grey / 255) * (1 - al)
        cv2.imwrite(str(out / f'emma_v49_{v}{a.suffix}.png'), np.clip(img * 255 + 0.5, 0, 255).astype(np.uint8))
        print(v, W, H)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['cams', 'compose'])
    ap.add_argument('--posed'); ap.add_argument('--cams'); ap.add_argument('--dir'); ap.add_argument('--out', required=True)
    ap.add_argument('--suffix', default='')
    ap.add_argument('--prefix', default='o'); ap.add_argument('--grey', type=float, default=118)
    a = ap.parse_args()
    cams(a) if a.cmd == 'cams' else compose(a)


if __name__ == '__main__':
    main()
