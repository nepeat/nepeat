"""Side-by-side sheets for the matched cameras and the gallery matches (base venv; photos stay on this machine).

  env/run base python -m emma3d.fur.matched_sheet matched [--ids a,b] [--out data/out/fur/groom2/review]
      per food-camera sighting: her frame | the furred render from the same calibrated camera and rig pose (over grey)
      | the render with her mask outline (green) and its own outline at alpha 0.5 (magenta); panels 1000 px high
  env/run base python -m emma3d.fur.matched_sheet gallery
      per gallery photo (views_gallery.json): her photo cropped to her mask box | the render at the estimated camera
      azimuth / elevation, cropped to its alpha box (display pose, not her pose: framing and viewpoint only)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
G2 = ROOT / 'data/out/fur/groom2'
H = 1000
GREY = 118


def over(rgba, bg=GREY):
    al = rgba[..., 3:].astype(np.float32) / 255
    return (rgba[..., :3] * al + bg * (1 - al)).astype(np.uint8)


def label(im, text):
    im = im.copy()
    cv2.rectangle(im, (0, 0), (im.shape[1], 36), (0, 0, 0), -1)
    cv2.putText(im, text, (8, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
    return im


def fit(im, h=H, minw=800):
    s = h / im.shape[0]
    im = cv2.resize(im, (max(1, round(im.shape[1] * s)), h), interpolation=cv2.INTER_LANCZOS4 if s > 1 else cv2.INTER_AREA)
    if im.shape[1] < minw:
        pad = np.full((h, minw, 3), 40, np.uint8); x = (minw - im.shape[1]) // 2; pad[:, x:x + im.shape[1]] = im; im = pad
    return im


def matched(a):
    d = G2 / 'matched'
    C = json.loads((d / 'cams.json').read_text())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for c in C:
        if a.ids and c['id'] not in a.ids.split(','):
            continue
        real = cv2.imread(str(d / f"real_{c['id']}.png"))
        ren = cv2.imread(str(d / f"{a.render}_{c['id']}.png"), cv2.IMREAD_UNCHANGED)
        mask = cv2.imread(str(d / f"mask_{c['id']}.png"), cv2.IMREAD_GRAYSCALE) > 127
        r = over(ren)
        ov = r.copy()
        cs, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(ov, cs, -1, (0, 255, 0), 2)
        cs, _ = cv2.findContours((ren[..., 3] > 127).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(ov, cs, -1, (255, 0, 255), 2)
        iou = (mask & (ren[..., 3] > 127)).sum() / max((mask | (ren[..., 3] > 127)).sum(), 1)
        row = np.hstack([label(fit(real), f"her frame: {c['id']} (food camera)"),
                         label(fit(r), 'furred v4 render, same camera + rig pose'),
                         label(fit(ov), f'green = her mask, magenta = render a>0.5, IoU {iou:.2f}')])
        cv2.imwrite(str(out / f"matched{a.tag}_{c['id']}.jpg"), row, [cv2.IMWRITE_JPEG_QUALITY, 92])
        print(c['id'], round(float(iou), 3))


def crop_box(m, margin=0.08):
    ys, xs = np.nonzero(m)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()
    mx, my = int((x1 - x0) * margin), int((y1 - y0) * margin)
    return max(0, x0 - mx), max(0, y0 - my), x1 + mx, y1 + my


def gallery(a):
    rows = {json.loads(l)['id']: json.loads(l) for l in (ROOT / 'data/sets/photos/index.jsonl').read_text().splitlines() if l.strip()}
    views = json.loads((G2 / 'views_gallery.json').read_text())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    for v in views:
        pid = next(k for k in rows if v['name'] in k)
        r = rows[pid]
        img = cv2.imread(r['source_image'])
        x0, y0, x1, y1 = r['crop_xyxy']
        mc = cv2.imread(str(ROOT / 'data/sets/photos' / r['mask']), cv2.IMREAD_GRAYSCALE) > 127
        mc = cv2.resize(mc.astype(np.uint8), (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST) > 0
        m = np.zeros(img.shape[:2], bool)
        h, w = m.shape
        m[max(y0, 0):min(y1, h), max(x0, 0):min(x1, w)] = mc[max(-y0, 0):min(y1, h) - y0, max(-x0, 0):min(x1, w) - x0]
        bx = crop_box(m)
        real = img[bx[1]:bx[3], bx[0]:bx[2]]
        ren = cv2.imread(str(G2 / f"{a.gallery_dir}/g_{v['name']}.png"), cv2.IMREAD_UNCHANGED)
        rb = crop_box(ren[..., 3] > 30)
        rr = over(ren)[rb[1]:rb[3], rb[0]:rb[2]]
        txt = f"az {v['az']:+.0f}, el {v['el']:.0f} deg, pose '{v['action']}'"
        row = np.hstack([label(fit(real), f"her photo {v['name']}, camera el est. {v.get('el_est', v['el'])} deg"),
                         label(fit(rr), 'furred v4, ' + txt)])
        cv2.imwrite(str(out / f"gallery{a.tag}_{v['name']}.jpg"), row, [cv2.IMWRITE_JPEG_QUALITY, 92])
        print(v['name'], real.shape, rr.shape)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('what', choices=['matched', 'gallery'])
    ap.add_argument('--ids', default='')
    ap.add_argument('--out', default=str(G2 / 'review'))
    ap.add_argument('--render', default='fur/fur', help='matched render prefix under matched/ (fur_v4b/fur)')
    ap.add_argument('--gallery_dir', default='gallery')
    ap.add_argument('--tag', default='', help='sheet name suffix, e.g. _v4b')
    a = ap.parse_args()
    {'matched': matched, 'gallery': gallery}[a.what](a)


if __name__ == '__main__':
    main()
