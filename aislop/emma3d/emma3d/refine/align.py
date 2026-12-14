"""Per-sighting non-rigid 2D alignment: warp the real crop so her silhouette lands on the model's.

After the rigid floor registration the model and the real cat still differ by a few centimetres (head angle, fluff,
tail, leg phase). A smooth displacement field on a coarse control grid (bilinear, grid x grid over the crop) is fitted so
that the warped real mask matches the rendered model alpha; the same field then warps the real image, so texture
lands where the model's surface is. Only silhouettes drive it (no colours), so it is the same for every model colouring
of one geometry: held-out frames get the identical warp for the generated and the refined model.

warp(x) samples the real image at x + D(x); D is in normalised [-1, 1] crop units.
"""
from __future__ import annotations

import torch
import torch.nn.functional as F


def _base(B, H, W, dev):
    ys = torch.linspace(-1 + 1 / H, 1 - 1 / H, H, device=dev)
    xs = torch.linspace(-1 + 1 / W, 1 - 1 / W, W, device=dev)
    gy, gx = torch.meshgrid(ys, xs, indexing='ij')
    return torch.stack([gx, gy], -1)[None].expand(B, -1, -1, -1)


def apply(img, D, mode='bilinear'):
    """img (B,C,H,W), D (B,2,g,g) -> warped (B,C,H,W)."""
    B, C, H, W = img.shape
    Du = F.interpolate(D, (H, W), mode='bicubic', align_corners=True).permute(0, 2, 3, 1)
    return F.grid_sample(img, _base(B, H, W, img.device) + Du, mode=mode, padding_mode='zeros', align_corners=False)


def silhouette_warp(mask, valid, alpha, grid=10, res=160, iters=250, smooth=3.0, mag=0.05):
    """mask, valid, alpha: (B,H,W) float in 0..1 (real mask, real valid, model alpha) at any common resolution.
    Returns D (B,2,grid,grid), and per frame: max / mean displacement as a fraction of the crop side, and the
    silhouette IoU before and after (on valid pixels)."""
    B = mask.shape[0]
    dn = lambda x: F.interpolate(x[:, None], (res, res), mode='area')
    m, v, a = dn(mask), dn(valid), dn(alpha)
    D = torch.zeros(B, 2, grid, grid, device=mask.device, requires_grad=True)
    opt = torch.optim.Adam([D], lr=0.01)
    for _ in range(iters):
        opt.zero_grad()
        mw, vw = apply(m, D), apply(v, D)
        w = vw * v
        data = (((mw - a) ** 2) * w).sum((1, 2, 3)) / w.sum((1, 2, 3)).clamp_min(1)
        reg = smooth * ((D.diff(dim=2) ** 2).mean((1, 2, 3)) + (D.diff(dim=3) ** 2).mean((1, 2, 3))) + mag * (D ** 2).mean((1, 2, 3))
        (data + reg).sum().backward()
        opt.step()
    D = D.detach()
    with torch.no_grad():
        mw = apply(m, D)
        iou = lambda x: ((x > 0.5) & (a > 0.5)).float().mul(v).sum((1, 2, 3)) / (((x > 0.5) | (a > 0.5)).float().mul(v).sum((1, 2, 3))).clamp_min(1)
        Du = F.interpolate(D, (res, res), mode='bicubic', align_corners=True)
        disp = Du.norm(dim=1) / 2  # fraction of the crop side
        inside = (a[:, 0] > 0.5) | (m[:, 0] > 0.5)
        dmax = torch.stack([d[i].max() if i.any() else d.max() for d, i in zip(disp, inside)])
        dmean = torch.stack([d[i].mean() if i.any() else d.mean() for d, i in zip(disp, inside)])
    return D, dict(warp_max=dmax.cpu().numpy(), warp_mean=dmean.cpu().numpy(), iou_before=iou(m).cpu().numpy(), iou_after=iou(mw).cpu().numpy())


def flow_refine(render, real, region, res=320, max_frac=0.04, sigma_frac=0.03):
    """Second, texture-driven stage: dense DIS optical flow from the model render to the (silhouette-warped) real crop,
    inside her region only, smoothed by normalised convolution (sigma = sigma_frac of the side) and clamped to max_frac
    of the side. render, real (H,W,3) float 0..1 torch; region (H,W) bool. Returns the real crop warped onto the render
    and the mean / max flow as fractions of the side."""
    import cv2
    import numpy as np
    H = render.shape[0]
    g = lambda im: cv2.cvtColor((F.interpolate(im.permute(2, 0, 1)[None], (res, res), mode='area')[0].permute(1, 2, 0)
                                 .clamp(0, 1).cpu().numpy() * 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    a, b = g(render), g(real)
    a, b = cv2.equalizeHist(a), cv2.equalizeHist(b)  # appearance differs (generated vs real): compare structure
    fl = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM).calc(a, b, None)
    m = cv2.resize(region.float().cpu().numpy(), (res, res), interpolation=cv2.INTER_AREA)
    s = sigma_frac * res
    num = np.stack([cv2.GaussianBlur(fl[..., c] * m, (0, 0), s) for c in range(2)], -1)
    den = cv2.GaussianBlur(m, (0, 0), s)[..., None]
    fl = num / np.maximum(den, 1e-3) * (den > 0.05)
    mag = np.linalg.norm(fl, axis=-1)
    lim = max_frac * res
    fl = fl * np.minimum(1, lim / np.maximum(mag, 1e-6))[..., None]
    D = torch.tensor(fl / res * 2, dtype=torch.float32, device=real.device).permute(2, 0, 1)[None]  # normalised units
    D = F.interpolate(D, (H, H), mode='bilinear', align_corners=True)
    B, C = 1, 3
    out = F.grid_sample(real.permute(2, 0, 1)[None], _base(1, H, H, real.device) + D.permute(0, 2, 3, 1),
                        mode='bilinear', padding_mode='zeros', align_corners=False)[0].permute(1, 2, 0)
    mm = np.linalg.norm(fl, axis=-1)[m > 0.5]
    return out, float(mm.mean() / res) if mm.size else 0.0, float(mm.max() / res) if mm.size else 0.0
