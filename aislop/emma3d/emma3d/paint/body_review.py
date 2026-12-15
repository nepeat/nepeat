"""Review sheets for the body paint: each photo beside the rig in the pose fitted to it (emma3d.paint.body_fit), seen
through the same camera, framed on the whole cat. Three panels, each at least 900 px on the long side:
photo | model with the flat albedo (no shading) | 50 % overlay. Hold-out photos (not used in the paint) are marked.

  env/run base python -m emma3d.paint.body_review --photos ID,... [--hold ID,...] --body PNG --neck PNG [--head PNG]
        [--out DIR] [--shade] [--warp]
--warp: also apply the residual outline warp to the model panel (what the paint used), to separate pose from paint.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn.functional as F

from .body_fit import B46, Cam, Fitter, photo, placed, records
from .mv_measure import DEV, H2, Ctx
from .rig_lbs import Rig

EYES = H2 / 'eyes'


def load_tex(p, n=None):
    im = cv2.imread(str(p))[..., ::-1].astype(np.float32) / 255
    if n and im.shape[0] != n:
        im = cv2.resize(im, (n, n), interpolation=cv2.INTER_AREA)
    return torch.tensor(im, device=DEV)


def render(cx, X, Fi, cuv, tex, cam, box, s, shade):
    W, H = cam.W, cam.H
    Rt = torch.tensor(cam.R, dtype=torch.float32, device=DEV); tt = torch.tensor(cam.t, dtype=torch.float32, device=DEV)
    Y = X @ Rt.T + tt
    z = Y[:, 2:3]
    u = (cam.f * Y[:, 0:1] / z + cam.cx - box[0]) * s; v = (cam.f * Y[:, 1:2] / z + cam.cy - box[1]) * s
    ww, hh = int(round((box[2] - box[0]) * s)), int(round((box[3] - box[1]) * s))
    clip = torch.cat([(u / ww * 2 - 1) * z, (v / hh * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
    ft = torch.tensor(Fi, dtype=torch.int32, device=DEV)
    rast, _ = cx.dr.rasterize(cx.ctx, clip, ft, (hh, ww))
    fs = torch.arange(len(Fi) * 3, device=DEV, dtype=torch.int32).reshape(-1, 3)
    tc, _ = cx.dr.interpolate(torch.tensor(cuv, device=DEV)[None].contiguous(), rast, fs)
    col = cx.dr.texture(tex[None].contiguous(), tc, filter_mode='linear')[0]
    if shade:
        fl = ft.long()
        fn = F.normalize(torch.cross(Y[fl[:, 1]] - Y[fl[:, 0]], Y[fl[:, 2]] - Y[fl[:, 0]], dim=1), dim=1)
        vn = torch.zeros_like(Y).index_add_(0, fl[:, 0], fn).index_add_(0, fl[:, 1], fn).index_add_(0, fl[:, 2], fn)
        n, _ = cx.dr.interpolate(F.normalize(vn, dim=1)[None].contiguous(), rast, ft)
        L = F.normalize(torch.tensor([-0.3, -0.5, -1.0], device=DEV), dim=0)
        col = col * (0.72 + 0.28 * (n[0] * L).sum(-1).abs().clamp(0, 1))[..., None]
    m = (rast[0, ..., 3] > 0).float()
    img = cx.dr.antialias(torch.cat([col, m[..., None]], -1)[None].contiguous(), rast, clip, ft)[0]
    dep = torch.where(rast[0, ..., 3] > 0, rast[0, ..., 2], torch.full_like(rast[0, ..., 2], 9.0))
    return img[..., :3].clamp(0, 1).cpu().numpy(), img[..., 3].clamp(0, 1).cpu().numpy(), dep.cpu().numpy()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--photos', default='')
    ap.add_argument('--hold', default='')
    ap.add_argument('--body', required=True)
    ap.add_argument('--neck', required=True)
    ap.add_argument('--head', default=str(H2 / 'neck46' / 'albedo_head_v46_4k.png'))
    ap.add_argument('--poses', default=str(B46 / 'poses'))
    ap.add_argument('--rig', default=str(B46 / 'rig_v46.npz'))
    ap.add_argument('--out', default=str(H2 / 'review' / 'body46'))
    ap.add_argument('--panel', type=int, default=1000)
    ap.add_argument('--shade', action='store_true')
    ap.add_argument('--tag', default='')
    ap.add_argument('--zoom', default='', help="'head': frame on the projected head (muzzle and whisker pads at full size)")
    ap.add_argument('--suffix', default='')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    rig = Rig(a.rig); cx = Ctx(); recs = records(); d = rig.d
    n = 4096
    atlas = torch.cat([load_tex(a.body, n), load_tex(a.head, n), load_tex(a.neck, n)], 1).contiguous()
    UV = d['skin_UV'].reshape(-1, 2).astype(np.float32).copy(); UV[:, 1] = 1 - UV[:, 1]; UV[:, 0] /= 3
    eyes = {}
    for k, nm in (('eye_L', 'iris_L.png'), ('eye_R', 'iris_R.png')):
        cu = d[k + '_UV'].reshape(-1, 2).astype(np.float32).copy(); cu[:, 1] = 1 - cu[:, 1]
        eyes[k] = (d[k + '_F'], cu, load_tex(EYES / nm))
    hold = [h for h in a.hold.split(',') if h]
    for pid in [p for p in a.photos.split(',') if p] + hold:
        pose = json.loads((Path(a.poses) / f'{pid}.json').read_text())
        img, mask = photo(recs[pid])
        cam = Cam.from_dict(pose['camera'])
        fit = placed(rig, cam, mask, pose)
        with torch.no_grad():
            X, E, _ = fit.place(torch.tensor(pose['rotvec'], dtype=torch.float32, device=DEV))
            Yp = X @ fit.camR.T + fit.camt
            pu = (cam.f * Yp[:, 0] / Yp[:, 2] + cam.cx).cpu().numpy(); pv = (cam.f * Yp[:, 1] / Yp[:, 2] + cam.cy).cpu().numpy()
        ys, xs = np.nonzero(mask > 127)
        x0 = min(xs.min(), np.clip(pu, 0, cam.W).min()); x1 = max(xs.max(), np.clip(pu, 0, cam.W).max())
        y0 = min(ys.min(), np.clip(pv, 0, cam.H).min()); y1 = max(ys.max(), np.clip(pv, 0, cam.H).max())
        if a.zoom == 'head':
            hv = fit.hv.cpu().numpy()
            x0, x1, y0, y1 = pu[hv].min(), pu[hv].max(), pv[hv].min(), pv[hv].max()
        pad = 0.06 * max(x1 - x0, y1 - y0)
        box = [max(0, x0 - pad), max(0, y0 - pad), min(cam.W, x1 + pad), min(cam.H, y1 + pad)]
        s = a.panel / max(box[2] - box[0], box[3] - box[1])
        skin = render(cx, X, d['skin_F'], UV, atlas, cam, box, s, a.shade)
        layers = [skin]
        for k in ('eye_L', 'eye_R'):
            Fi, cu, tex = eyes[k]
            layers.append(render(cx, E[k], Fi, cu, tex, cam, box, s, a.shade))
        col, al, dep = layers[0]
        for c2, a2, d2 in layers[1:]:
            front = (d2 < dep)[..., None] * a2[..., None]
            col = col * (1 - front) + c2 * front; al = np.maximum(al, a2); dep = np.minimum(dep, d2)
        hh, ww = col.shape[:2]
        crop = img[int(box[1]):int(box[3]), int(box[0]):int(box[2])]
        crop = cv2.resize(crop, (ww, hh), interpolation=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC)
        bg = np.full_like(col, 0.25)
        model = (col * al[..., None] + bg * (1 - al[..., None]))
        model = (model[..., ::-1] * 255).astype(np.uint8)
        over = (0.5 * crop + 0.5 * np.where(al[..., None] > 0.5, model, crop)).astype(np.uint8)
        tag = 'HELD OUT' if pid in hold else 'paint source'
        for im_, t_ in ((crop, f'{pid}  ({tag})'), (model, f'v4.6 rig, fitted pose, flat albedo {a.tag}'), (over, '50 % overlay')):
            cv2.putText(im_, t_, (12, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 4)
            cv2.putText(im_, t_, (12, 30), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
        sheet = np.concatenate([crop, np.full((hh, 6, 3), 255, np.uint8), model, np.full((hh, 6, 3), 255, np.uint8), over], 1)
        name = ('HOLD_' if pid in hold else '') + pid.replace('ph_', '')
        cv2.imwrite(str(out / f'{name}{a.suffix}.jpg'), sheet, [cv2.IMWRITE_JPEG_QUALITY, 90])
        print('wrote', out / f'{name}{a.suffix}.jpg', sheet.shape, flush=True)


if __name__ == '__main__':
    main()
