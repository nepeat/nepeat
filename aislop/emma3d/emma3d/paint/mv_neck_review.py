"""Review sheets for the v4.5 rig: each gallery view's photo beside the textured rig (body, head and neck tiles, eyeballs)
in a pose, rendered from that view's head camera, framed on head and shoulders.

  env/run base python -m emma3d.paint.mv_neck_review --neck PNG --out DIR [--npz ...] [--state pose|rest] [--only ...]
        [--body PNG] [--flat]

The rig is brought into the head-camera frame by the similarity that maps its head onto the fitted head (neck45/sim_*.npy),
so the head is where the camera saw it; the neck and shoulders are in the rig's pose, not hers, and differ by as much as
her neck bends. Three 900 px panels: photo | model, same camera | 50 % overlay; DIR/<direction>__<view>.jpg.
--flat: albedo without shading, to judge seams (colour and sharpness) and nothing else.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
import torch

from .mv_measure import DEV, H2, ROOT, Ctx, cam_from

N45 = H2 / 'neck45'
DIRS = {'front__': 'front', 'front_below': 'front_below', 'top__': 'top', 'profile_left__': 'profile_left',
        'profile_left_down': 'profile_left_down', 'front34_right': 'q34_front_right', '34_left__': 'q34_left',
        '34_right__': 'q34_right', '34_right_up': 'q34_right_up', 'rear34_left': 'rear34_left', 'rear34_right': 'rear34_right',
        'rear__': 'rear', 'rear_close': 'rear_close', 'front34_left_above': 'q34_front_above'}


def parts(npz, sim, state, texs):
    """The skin as one welded mesh (shading normals continuous across the tile seams) with per-corner UVs into one atlas
    [body | head | neck] side by side, so a seam can only show if the paint differs; the eyes as their own meshes."""
    d = np.load(npz); s_, Rs, ts = sim[0], sim[1:10].reshape(3, 3), sim[10:]
    out = []
    for key in ('skin', 'eyeL', 'eyeR'):
        V = d[f'{key}_V_{state}'].astype(np.float64); X = (s_ * V @ Rs.T + ts).astype(np.float32)
        Fk, UVk = d[f'{key}_F'].astype(np.int32), d[f'{key}_UV'].astype(np.float32)
        cu = UVk.reshape(-1, 2).copy(); cu[:, 1] = 1 - cu[:, 1]
        if key == 'skin':
            cu[:, 0] = cu[:, 0] / 3                                      # tiles 0..2 -> thirds of the atlas
            n_ = max(t_.shape[0] for t_ in (texs[0], texs[1], texs[2]))
            rs = lambda t_: t_ if t_.shape[0] == n_ else torch.nn.functional.interpolate(t_.permute(2, 0, 1)[None], size=(n_, n_), mode='nearest')[0].permute(1, 2, 0)
            tex = torch.cat([rs(texs[0]), rs(texs[1]), rs(texs[2])], 1).contiguous()
        else:
            tex = texs[key]
        out.append((X, Fk, cu, tex))
    return out


def render_w(cx_, X, Fw, cuv, tex, cam, box, s):
    import torch.nn.functional as F
    W, H = cam['image_wh']
    Rm, t, fpx, (cx, cy) = cam_from(cam['params_rotvec_t_logf'], W, H)
    vt = torch.tensor(X, device=DEV); ft = torch.tensor(Fw, device=DEV)
    Y = vt @ torch.tensor(Rm, dtype=torch.float32, device=DEV).T + torch.tensor(t, dtype=torch.float32, device=DEV)
    z = Y[:, 2:3]
    u = (fpx * Y[:, 0:1] / z + cx - box[0]) * s; w = (fpx * Y[:, 1:2] / z + cy - box[1]) * s
    ww, hh = int(round((box[2] - box[0]) * s)), int(round((box[3] - box[1]) * s))
    clip = torch.cat([(u / ww * 2 - 1) * z, (w / hh * 2 - 1) * z, (z - 0.01) / 100 * z, z], 1)[None].contiguous()
    rast, _ = cx_.dr.rasterize(cx_.ctx, clip, ft, (hh, ww))
    fs = torch.arange(len(Fw) * 3, device=DEV, dtype=torch.int32).reshape(-1, 3)
    tc, _ = cx_.dr.interpolate(torch.tensor(cuv, device=DEV)[None].contiguous(), rast, fs)
    col = cx_.dr.texture(tex[None], tc, filter_mode='linear')[0]
    fl = ft.long()
    fn = F.normalize(torch.cross(Y[fl[:, 1]] - Y[fl[:, 0]], Y[fl[:, 2]] - Y[fl[:, 0]], dim=1), dim=1)
    vn = torch.zeros_like(Y).index_add_(0, fl[:, 0], fn).index_add_(0, fl[:, 1], fn).index_add_(0, fl[:, 2], fn)
    n, _ = cx_.dr.interpolate(F.normalize(vn, dim=1)[None].contiguous(), rast, ft)
    L = F.normalize(torch.tensor([-0.3, -0.5, -1.0], device=DEV), dim=0)
    sh = 0.72 + 0.28 * (n[0] * L).sum(-1).abs().clamp(0, 1)
    m = (rast[0, ..., 3] > 0).float()
    img = col * (1.0 if FLAT else sh[..., None])
    img = cx_.dr.antialias(torch.cat([img, m[..., None]], -1)[None].contiguous(), rast, clip, ft)[0]
    dep = torch.where(rast[0, ..., 3] > 0, rast[0, ..., 2], torch.full_like(rast[0, ..., 2], 9.0))
    return img[..., :3].clamp(0, 1).cpu().numpy(), img[..., 3].clamp(0, 1).cpu().numpy(), dep.cpu().numpy()


FLAT = False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--npz', default=str(N45 / 'rig_v45_stand.npz'))
    ap.add_argument('--state', default='pose')
    ap.add_argument('--neck', required=True)
    ap.add_argument('--head', default=str(H2 / 'head_v4b' / 'albedo_head_v4b_4k.png'))
    ap.add_argument('--body', default=str(ROOT / 'data/out/asset/albedo_paint_4k_daylight.png'))
    ap.add_argument('--cams', default=str(H2 / 'fit_full2' / 'cameras_fit.json'))
    ap.add_argument('--out', required=True)
    ap.add_argument('--only', nargs='*', default=None)
    ap.add_argument('--flat', action='store_true')
    ap.add_argument('--suffix', default='')
    ap.add_argument('--focus', default=None)
    ap.add_argument('--sim-dir', default=str(N45))
    ap.add_argument('--label', default='v4.6 rig')
    ap.add_argument('--zoom', type=float, default=1.0, help='>1 frames tighter')
    ap.add_argument('--iris-dir', default=str(H2 / 'eyes'), help='directory with iris_L.png / iris_R.png')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    sim = np.load(Path(a.sim_dir) / f"sim_{'pose' if a.state == 'pose' else 'rest'}.npy")
    ld = lambda p: torch.tensor(cv2.cvtColor(cv2.imread(p), cv2.COLOR_BGR2RGB).astype(np.float32) / 255, device=DEV).contiguous()
    texs = {0: ld(a.body), 1: ld(a.head), 2: ld(a.neck), 'eyeL': ld(str(Path(a.iris_dir) / 'iris_L.png')), 'eyeR': ld(str(Path(a.iris_dir) / 'iris_R.png'))}
    P = parts(a.npz, sim, a.state, texs)
    global FLAT
    FLAT = a.flat
    d0 = np.load(a.npz); tl = np.floor(d0['skin_UV'][:, :, 0].mean(1)).astype(int)
    hv = P[0][0][np.unique(d0['skin_F'][tl >= 1])]                   # head + neck: the framing
    if a.focus:                                                      # or a ball (fit frame, metres): x,y,z,r
        fx, fy, fz, fr = map(float, a.focus.split(','))
        hv = hv[np.linalg.norm(hv - np.array([fx, fy, fz]), axis=1) < fr]
    cx_ = Ctx()
    views = json.loads((H2 / 'views.json').read_text())['views']
    cams = json.loads(Path(a.cams).read_text())
    for vn, cam in cams.items():
        if vn not in views or (a.only and not any(vn.startswith(o) for o in a.only)):
            continue
        view = views[vn]; W, H = cam['image_wh']
        img = cv2.imread(view['source_image'])
        if img.shape[:2] != (H, W):
            img = cv2.resize(img, (W, H), interpolation=cv2.INTER_AREA)
        Rm, t, fpx, (ccx, ccy) = cam_from(cam['params_rotvec_t_logf'], W, H)
        Y = hv @ Rm.T + t; q = np.stack([fpx * Y[:, 0] / Y[:, 2] + ccx, fpx * Y[:, 1] / Y[:, 2] + ccy], 1)
        b = [*np.quantile(q, 0.01, axis=0), *np.quantile(q, 0.99, axis=0)]
        cxb, cyb = (b[0] + b[2]) / 2, (b[1] + b[3]) / 2; half = 0.6 * max(b[2] - b[0], b[3] - b[1]) / a.zoom
        box = [cxb - half, cyb - half, cxb + half, cyb + half]
        s = 900 / (2 * half)
        M = np.float32([[s, 0, -box[0] * s], [0, s, -box[1] * s]])
        photo = cv2.warpAffine(img, M, (900, 900), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC,
                               borderMode=cv2.BORDER_CONSTANT, borderValue=(40, 40, 40))
        col = al = dep = None
        for (pv, pf, puv, tx) in P:
            c_, a_, d_ = render_w(cx_, pv, pf, puv, tx, cam, box, s)
            if col is None:
                col, al, dep = c_, a_, d_
            else:
                front = d_ < dep
                col = np.where(front[..., None], c_, col); al = np.maximum(al, a_ * front); dep = np.minimum(dep, d_)
        col = cv2.cvtColor((col * 255).astype(np.uint8), cv2.COLOR_RGB2BGR)
        bg = np.full_like(photo, 60)
        model = (col * al[..., None] + bg * (1 - al[..., None])).astype(np.uint8)
        over = (photo * (1 - 0.5 * al[..., None]) + col * 0.5 * al[..., None]).astype(np.uint8)
        sheet = np.concatenate([photo, model, over], 1)
        dn = next((v_ for k_, v_ in DIRS.items() if vn.startswith(k_)), vn.split('__')[0])
        lab = f"{dn} ({vn.split('__')[1][:28]})   photo | {a.label} '{a.state if a.state == 'rest' else 'stand'}', same camera{' (flat albedo)' if a.flat else ''} | 50 % overlay"
        cv2.rectangle(sheet, (0, 0), (sheet.shape[1], 34), (0, 0, 0), -1)
        cv2.putText(sheet, lab, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (255, 255, 255), 2)
        cv2.imwrite(str(out / f"{dn}{a.suffix}.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 93])
        print('sheet', dn, flush=True)



if __name__ == '__main__':
    main()
