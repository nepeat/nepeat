"""Refit the hair colour pre-compensation from a pair of renders from the same camera: the bare skin (albedo under the
light) and the groom. Per channel, fit groom = k * bare^q on heavily blurred linear pixels inside both alphas, then
update the material's c = gain * albedo^power so that the groom reproduces the bare colour:
power' = power / q, gain' = gain * k^(-power / q).

  env/run base python emma3d/fur/precomp_fit.py --pairs bare1.png groom1.png [bare2.png groom2.png ...] --power p p p --gain g g g
"""
import argparse
import json

import numpy as np
from PIL import Image
from scipy.ndimage import binary_erosion, gaussian_filter


def lin(x):
    return np.where(x <= 0.04045, x / 12.92, ((x + 0.055) / 1.055) ** 2.4)


def load(p):
    a = np.asarray(Image.open(p).convert('RGBA'), np.float32) / 255
    return lin(a[..., :3]), a[..., 3]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pairs', nargs='+', required=True)
    ap.add_argument('--power', nargs=3, type=float, required=True)
    ap.add_argument('--gain', nargs=3, type=float, required=True)
    ap.add_argument('--blur', type=float, default=12)
    a = ap.parse_args()
    X, Y = [], []
    for bp, gp in zip(a.pairs[::2], a.pairs[1::2]):
        b, ab = load(bp); g, ag = load(gp)
        m = binary_erosion((ab > 0.99) & (ag > 0.99), iterations=int(2 * a.blur))
        bb = np.stack([gaussian_filter(b[..., c], a.blur) for c in range(3)], -1)
        gg = np.stack([gaussian_filter(g[..., c], a.blur) for c in range(3)], -1)
        X.append(bb[m]); Y.append(gg[m])
    X, Y = np.concatenate(X), np.concatenate(Y)
    ok = (X > 0.01).all(1) & (Y > 0.005).all(1)
    X, Y = X[ok][::7], Y[ok][::7]
    out = {'n': int(len(X))}
    pw, gn = [], []
    for c in range(3):
        A = np.stack([np.ones(len(X)), np.log(X[:, c])], 1)
        (lk, q), *_ = np.linalg.lstsq(A, np.log(Y[:, c]), rcond=None)
        k = float(np.exp(lk))
        pw.append(a.power[c] / q); gn.append(a.gain[c] * k ** (-a.power[c] / q))
        out[f'ch{c}'] = {'k': round(k, 4), 'q': round(float(q), 4), 'mean_bare': round(float(X[:, c].mean()), 4), 'mean_groom': round(float(Y[:, c].mean()), 4)}
    out['power'] = [round(v, 3) for v in pw]; out['gain'] = [round(v, 3) for v in gn]
    print(json.dumps(out, indent=1))


if __name__ == '__main__':
    main()
