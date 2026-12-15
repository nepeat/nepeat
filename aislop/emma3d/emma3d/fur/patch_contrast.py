"""Patch contrast in one picture: her photo vs the furred render from the matched camera, same body area.

  env/run base python -m emma3d.fur.patch_contrast --photo ph_IMG_0652_JPG --render data/out/fur/groom2/gallery/g_IMG_0652.png
        --labels data/out/fur/groom2/gallery/lab_IMG_0652.png --box 0.12,0.12,0.68,0.72
Classes: photo by palette.rule_classes (relative to its own white point), render by the label pass (membership > 0.85).
Area: --box = fractions (x0, y0, x1, y1) of each picture's subject bounding box (her mask / the render alpha), the flank
and haunch in a side view, so the patches compared share the light. Reported: un-normalised median L* per class as shot /
as rendered, and each class's luminance relative to the white patches in the same picture (exposure-free), photo vs render.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from skimage.color import rgb2lab

from .palette import CLASSES, rule_classes

ROOT = Path(__file__).resolve().parents[2]


def y_of_L(L):
    L = np.asarray(L, float)
    return np.where(L > 8, ((L + 16) / 116) ** 3, L / 903.3)


def box_of(m, fr):
    ys, xs = np.nonzero(m)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    w, h = x1 - x0, y1 - y0
    return int(x0 + fr[0] * w), int(y0 + fr[1] * h), int(x0 + fr[2] * w), int(y0 + fr[3] * h)


def stats(lab, r, sel):
    out = {}
    for k, c in enumerate(CLASSES):
        s = sel & (r[:, k] > 0.85)
        out[c] = dict(n=int(s.sum()), L=round(float(np.median(lab[s, 0])), 1) if s.sum() > 50 else None,
                      ab=np.median(lab[s, 1:], 0).round(1).tolist() if s.sum() > 50 else None)
    Yw = y_of_L(out['white']['L'])
    for c in CLASSES:
        if out[c]['L'] is not None:
            out[c]['Y_rel_white'] = round(float(y_of_L(out[c]['L']) / Yw), 3)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--photo', required=True)
    ap.add_argument('--render', required=True)
    ap.add_argument('--labels', required=True)
    ap.add_argument('--box', default='0.12,0.12,0.68,0.72')
    ap.add_argument('--out', default=None)
    a = ap.parse_args()
    fr = [float(x) for x in a.box.split(',')]
    rows = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines() if l.strip()}
    from .elevation import full_mask
    r_ = rows[a.photo]
    img = cv2.imread(r_['source_image'])[..., ::-1]
    m = full_mask(r_, *img.shape[:2])
    m = cv2.erode(m.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    bx = box_of(m, fr)
    sel = np.zeros_like(m); sel[bx[1]:bx[3], bx[0]:bx[2]] = True; sel &= m
    lab = rgb2lab(img / 255.0).reshape(-1, 3)
    rc, wp = rule_classes(lab)
    ph = stats(lab, rc, sel.ravel())
    R = cv2.imread(a.render, cv2.IMREAD_UNCHANGED)
    Lb = cv2.imread(a.labels, cv2.IMREAD_UNCHANGED)
    al = R[..., 3] > 250
    bxr = box_of(R[..., 3] > 127, fr)
    selr = np.zeros_like(al); selr[bxr[1]:bxr[3], bxr[0]:bxr[2]] = True; selr &= al & (Lb[..., 3] > 250)
    labr = rgb2lab(R[..., 2::-1] / 255.0).reshape(-1, 3)
    mem = Lb[..., 2::-1].reshape(-1, 3).astype(np.float32) / 255
    mem = mem / np.maximum(mem.sum(1, keepdims=True), 1e-6)
    rn = stats(labr, mem, selr.ravel())
    res = dict(photo=ph, render=rn, box=fr, photo_box_px=bx, render_box_px=bxr)
    for c in ('grey', 'cream'):
        if ph[c].get('Y_rel_white') and rn[c].get('Y_rel_white'):
            res[f'{c}_render_over_photo_rel'] = round(rn[c]['Y_rel_white'] / ph[c]['Y_rel_white'], 2)
    print(json.dumps(res, indent=1))
    if a.out:
        Path(a.out).write_text(json.dumps(res, indent=1))
        vis = np.hstack([cv2.resize(cv2.rectangle(img[..., ::-1].copy(), bx[:2], bx[2:], (0, 255, 0), 3), (900, int(900 * img.shape[0] / img.shape[1]))),
                         cv2.resize(cv2.rectangle(R[..., :3].copy(), bxr[:2], bxr[2:], (0, 255, 0), 3), (900, int(900 * img.shape[0] / img.shape[1])))])
        cv2.imwrite(str(Path(a.out).with_suffix('.jpg')), vis)


if __name__ == '__main__':
    main()
