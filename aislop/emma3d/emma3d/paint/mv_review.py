"""Review sheets: each real view's photo beside the textured head rendered from that view's solved camera.

  env/run base python -m emma3d.paint.mv_review --mesh UV.glb --tex PNG --cams CAMS.json --out DIR [--only v1 v2] [--tag s]

Per view one sheet DIR/<view>.jpg, three panels of 900 px: the photo crop (head box + 35 %), the textured model from
the same camera and crop (albedo, soft key light so the form reads), and the model laid over the photo at 50 %.
Also DIR/index.jpg, a small contact sheet of all of them.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from .mv_measure import DEV, H2, Ctx, cam_from
from .mv_paint import load

PANEL = 900


def render(cx_, v, f, uv, tex, cam, box, s):
    W, H = cam['image_wh']
    Rm, t, fpx, (cx, cy) = cam_from(cam['params_rotvec_t_logf'], W, H)
    vt = torch.tensor(v, device=DEV); ft = torch.tensor(f, device=DEV)
    Y = vt @ torch.tensor(Rm, dtype=torch.float32, device=DEV).T + torch.tensor(t, dtype=torch.float32, device=DEV)
    z = Y[:, 2:3]
    u = (fpx * Y[:, 0:1] / z + cx - box[0]) * s; w = (fpx * Y[:, 1:2] / z + cy - box[1]) * s
    ww, hh = int(round((box[2] - box[0]) * s)), int(round((box[3] - box[1]) * s))
    clip = torch.cat([(u / ww * 2 - 1) * z, (w / hh * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
    rast, _ = cx_.dr.rasterize(cx_.ctx, clip, ft, (hh, ww))
    uvt = torch.tensor(uv, device=DEV)[None].contiguous()
    tc, _ = cx_.dr.interpolate(uvt, rast, ft)
    col = cx_.dr.texture(tex[None], tc, filter_mode='linear')[0]
    fn = F.normalize(torch.cross(Y[f[:, 1]] - Y[f[:, 0]], Y[f[:, 2]] - Y[f[:, 0]], dim=1), dim=1)
    vn = torch.zeros_like(Y).index_add_(0, ft[:, 0].long(), fn).index_add_(0, ft[:, 1].long(), fn).index_add_(0, ft[:, 2].long(), fn)
    vn = F.normalize(vn, dim=1)
    n, _ = cx_.dr.interpolate(vn[None].contiguous(), rast, ft)
    L = F.normalize(torch.tensor([-0.3, -0.5, -1.0], device=DEV), dim=0)
    sh = 0.72 + 0.28 * (n[0] * L).sum(-1).abs().clamp(0, 1)
    m = (rast[0, ..., 3] > 0).float()
    img = col * sh[..., None]
    img = cx_.dr.antialias(torch.cat([img, m[..., None]], -1)[None].contiguous(), rast, clip, ft)[0]
    dep = torch.where(rast[0, ..., 3] > 0, rast[0, ..., 2], torch.full_like(rast[0, ..., 2], 9.0))
    return img[..., :3].clamp(0, 1).cpu().numpy(), img[..., 3].clamp(0, 1).cpu().numpy(), dep.cpu().numpy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', required=True, nargs='+')
    ap.add_argument('--tex', required=True, nargs='+', help='one texture per mesh')
    ap.add_argument('--cams', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--only', nargs='*', default=None)
    ap.add_argument('--tag', default='')
    ap.add_argument('--flat', action='store_true', help='camera check: flat grey model, third panel = its outline on the photo')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    parts = [load(m_)[:3] for m_ in a.mesh]
    v = np.concatenate([p[0] for p in parts])
    cx_ = Ctx()
    texs = [torch.full((4, 4, 3), 0.78, device=DEV) if a.flat else
            torch.tensor(cv2.cvtColor(cv2.imread(t_), cv2.COLOR_BGR2RGB).astype(np.float32) / 255, device=DEV).contiguous() for t_ in a.tex]
    views = json.loads((H2 / 'views.json').read_text())['views']
    cams = json.loads(Path(a.cams).read_text())
    thumbs = []
    for vn, cam in cams.items():
        if vn not in views or (a.only and not any(vn.startswith(o) for o in a.only)):
            continue
        view = views[vn]
        W, H = cam['image_wh']
        img = cv2.imread(view['source_image'])
        if img.shape[:2] != (H, W):
            img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
        Rm, t, fpx, (ccx, ccy) = cam_from(cam['params_rotvec_t_logf'], W, H)
        Y = v @ Rm.T + t; q = np.stack([fpx * Y[:, 0] / Y[:, 2] + ccx, fpx * Y[:, 1] / Y[:, 2] + ccy], 1)
        b = [*q.min(0), *q.max(0)]                                   # frame on the model's own extent
        cxb, cyb = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2; half = 0.68 * max(b[2] - b[0], b[3] - b[1])
        box = [cxb - half, cyb - half, cxb + half, cyb + half]
        s = PANEL / (2 * half)
        M = np.float32([[s, 0, -box[0] * s], [0, s, -box[1] * s]])
        photo = cv2.warpAffine(img, M, (PANEL, PANEL), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC,
                               borderMode=cv2.BORDER_CONSTANT, borderValue=(40, 40, 40))
        col, al, dep = None, None, None
        for (pv, pf, puv), tx in zip(parts, texs):
            c_, a_, d_ = render(cx_, pv, pf, puv, tx, cam, box, s)
            if col is None:
                col, al, dep = c_, a_, d_
            else:
                front = d_ < dep
                col = np.where(front[..., None], c_, col); al = np.where(front, np.maximum(a_, al * 0), al)
                al = np.maximum(al, a_ * front); dep = np.minimum(dep, d_)
        col = cv2.cvtColor((col * 255).astype(np.uint8), cv2.COLOR_RGB2BGR)
        bg = np.full_like(photo, 60)
        model = (col * al[..., None] + bg * (1 - al[..., None])).astype(np.uint8)
        over = (photo * (1 - 0.5 * al[..., None]) + col * 0.5 * al[..., None]).astype(np.uint8)
        if a.flat:
            mk = (al > 0.5).astype(np.uint8)
            over = photo.copy(); over[(mk - cv2.erode(mk, np.ones((5, 5), np.uint8))) > 0] = (255, 0, 255)
            for nm, xy in view['landmarks'].items():
                q_ = (int((xy[0] - box[0]) * s), int((xy[1] - box[1]) * s))
                cv2.circle(over, q_, 7, (0, 255, 0), 2)
                cv2.putText(over, nm, (q_[0] + 9, q_[1] - 6), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (0, 255, 0), 1)
        sheet = np.concatenate([photo, model, over], 1)
        if 'az_el_deg' not in cam:                                  # fitted cameras: direction from the head centre
            d_ = -(Rm.T @ t) - 0.5 * (v.min(0) + v.max(0)); d_ /= np.linalg.norm(d_)
            cam['az_el_deg'] = [math.degrees(math.atan2(-d_[0], -d_[1])), math.degrees(math.asin(np.clip(d_[2], -1, 1)))]
        lab = (f"{vn.split('__')[0]}{a.tag}   CAMERA CHECK: photo | flat model, same camera (az {cam['az_el_deg'][0]:.0f} el {cam['az_el_deg'][1]:.0f}; label {view['init_az_el_deg']}) | model outline on photo"
               if a.flat else f"{vn.split('__')[0]}{a.tag}   photo | textured model, same camera | 50 % overlay")
        cv2.rectangle(sheet, (0, 0), (sheet.shape[1], 34), (0, 0, 0), -1)
        cv2.putText(sheet, lab, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (255, 255, 255), 2)
        cv2.imwrite(str(out / f"{vn.split('__')[0]}.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 92])
        thumbs.append(cv2.resize(sheet, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA))
        print('sheet', vn, flush=True)
    if thumbs:
        rows = [np.concatenate(thumbs[i:i + 2] + [np.zeros_like(thumbs[0])] * (2 - len(thumbs[i:i + 2])), 1) for i in range(0, len(thumbs), 2)]
        cv2.imwrite(str(out / 'index.jpg'), np.concatenate(rows, 0), [cv2.IMWRITE_JPEG_QUALITY, 88])


if __name__ == '__main__':
    main()
