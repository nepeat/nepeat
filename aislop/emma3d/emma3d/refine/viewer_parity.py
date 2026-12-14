"""Viewer (PlayCanvas, viewer/viewer.js) vs gsplat parity for a .ply: render with gsplat from exactly the viewer's
camera (centre = bounding box of the splat centres, up=-y roll, orbit az/el at 2.6 x radius, 40 deg vertical fov,
900x700) and compare with a viewer screenshot on her pixels.

  env/run base python -m emma3d.refine.viewer_parity <ply> <screenshot.png> [--az 90 --el 30 --frame-ply first.ply]
"""
import argparse
import math

import cv2
import numpy as np
import torch

from .final import load_file_frame
from .splat import look_at


def viewer_camera(frame_means, az, el, W=900, H=700, fov=40.0, up='-y'):
    lo, hi = frame_means.min(0).values, frame_means.max(0).values
    c, half = (lo + hi) / 2, (hi - lo) / 2
    radius = float(half.norm())
    d = radius * 2.6
    a, e = math.radians(az), math.radians(el)
    eye = torch.tensor([d * math.cos(e) * math.sin(a), d * math.sin(e), d * math.cos(e) * math.cos(a)])
    V = look_at(eye, torch.zeros(3), torch.tensor([0., 1., 0.])).cuda()
    Rh = torch.eye(4, device='cuda')
    if up == '-y':
        Rh[0, 0] = Rh[1, 1] = -1                                # euler (0, 0, 180)
    Tc = torch.eye(4, device='cuda'); Tc[:3, 3] = -c
    f = (H / 2) / math.tan(math.radians(fov) / 2)
    K = torch.tensor([[f, 0, W / 2], [0, f, H / 2], [0, 0, 1.]], device='cuda')
    return V @ Rh @ Tc, K


def render_like_viewer(g, V, K, W=900, H=700, bg=(0.106, 0.106, 0.122)):
    from gsplat import rasterization
    o, a, _ = rasterization(g['means'], g['quats'], g['scales'], g['op'], g['sh'], V[None], K[None], W, H,
                            sh_degree=g['deg'], eps2d=0.3, rasterize_mode='classic')
    o = o[0] + (1 - a[0]) * torch.tensor(bg, device='cuda')
    return o.clamp(0, 1).cpu().numpy(), a[0, ..., 0].cpu().numpy()


def parity(ply, shot, az, el, frame_ply=None):
    g = load_file_frame(ply)
    fm = load_file_frame(frame_ply)['means'] if frame_ply else g['means']
    V, K = viewer_camera(fm, az, el)
    with torch.no_grad():
        rgb, a = render_like_viewer(g, V, K)
    real = cv2.cvtColor(cv2.imread(shot), cv2.COLOR_BGR2RGB).astype(np.float32) / 255
    m = cv2.erode((a > 0.95).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    m[:120] = False; m[-40:] = False                          # UI buttons, note line and status text
    diff = np.abs(rgb - real)[m]
    lum = lambda x: cv2.Laplacian(cv2.cvtColor((x * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY), cv2.CV_32F)
    hf = float((lum(real)[m] ** 2).mean() / max((lum(rgb)[m] ** 2).mean(), 1e-6))
    return dict(mad=diff.mean(0).round(4).tolist(), p95=float(np.percentile(diff.mean(1), 95)), px=int(m.sum()),
                hf_ratio_viewer_over_gsplat=round(hf, 3)), rgb


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('ply'); ap.add_argument('shot'); ap.add_argument('--az', type=float, default=90); ap.add_argument('--el', type=float, default=30)
    ap.add_argument('--frame-ply'); ap.add_argument('--save')
    a = ap.parse_args()
    r, rgb = parity(a.ply, a.shot, a.az, a.el, a.frame_ply)
    print(r)
    if a.save:
        real = cv2.imread(a.shot)
        cv2.imwrite(a.save, np.concatenate([real, cv2.cvtColor((rgb * 255).astype(np.uint8), cv2.COLOR_RGB2BGR)], 1))
