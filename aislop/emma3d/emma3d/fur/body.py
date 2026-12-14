"""The asset in its own body frame, cut into regions, with outward normals and visible-surface Gaussians.

Body frame (tiles): x = nose direction, y = her left, z = up, floor at z = 0, footprint centre at x = y = 0.
It comes from the refinement track's registration of this asset (emma3d.refine.register.prepare_asset recentring,
the shared scale s in tiles per asset unit and the heading offset phi0), so any .ply of the same geometry
(e.g. a recoloured one) gets the same frame.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from emma3d.refine import register as rg
from emma3d.refine.splat import Splat, load_ply, look_at

ROOT = Path(__file__).resolve().parents[2]
REG = {'walk': ROOT / 'data/out/refine/best_walk/registrations.json',
       'loaf': ROOT / 'data/out/refine/best_loaf/registrations.json'}
REGIONS = ['back', 'head', 'face', 'chest', 'belly', 'britches', 'tail', 'leg', 'paw']  # 'face' = face + ears (no fur)
RID = {r: i for i, r in enumerate(REGIONS)}


@dataclass
class Body:
    asset: rg.Asset        # recentred splat (asset units) + offset back to the file frame
    s: float               # tiles per asset unit
    Rb: torch.Tensor       # (3,3) asset (z-up, recentred) -> body axes
    P: torch.Tensor        # (N,3) Gaussian centres in the body frame, tiles
    region: torch.Tensor   # (N,) long, index into REGIONS
    normal: torch.Tensor   # (N,3) outward unit normals, body frame

    @property
    def length(self):
        """Nose-to-rump length in tiles (opaque Gaussians, tail and legs excluded)."""
        keep = (torch.sigmoid(self.asset.splat.opacity) > 0.5) & (self.region != RID['tail']) & (self.region < RID['leg'])
        x = self.P[keep, 0]
        return float(torch.quantile(x, 0.995) - torch.quantile(x, 0.005))


def heading(posture):
    d = json.loads(REG[posture].read_text())
    return d['scale_tiles_per_unit'], math.radians(d['phi0_deg'])


def body_rot(phi, device='cuda'):
    c, s = math.cos(phi), math.sin(phi)
    return torch.tensor([[c, s, 0], [-s, c, 0], [0, 0, 1.]], device=device)


# ---- regions: hand-set boxes in the body frame (tiles), read off orthographic views of each BEST asset.
def _regions_walk(P, n):
    x, y, z = P.unbind(1)
    r = torch.full_like(x, RID['back'], dtype=torch.long)
    hc = torch.tensor([0.30, 0.0, 0.34], device=P.device)  # head centre (head bowed, nose ~x 0.42)
    dh = ((P - hc) / torch.tensor([0.13, 0.12, 0.17], device=P.device)).norm(dim=1)
    belly = (z < 0.30) & (x > -0.30) & (x < 0.12)
    r[belly] = RID['belly']
    r[(x > 0.08) & (z < 0.36) & (z > 0.12) & ((n[:, 0] > 0.2) | (n[:, 2] < -0.3))] = RID['chest']
    r[(x < -0.17) & (z < 0.36) & (z > 0.08)] = RID['britches']
    r[(z < 0.17) & ~((x < -0.17) & (z > 0.08))] = RID['leg']
    r[z < 0.055] = RID['paw']
    r[dh < 1] = RID['head']
    face = (dh < 1.1) & (n[:, 0] > 0.45) & (x > 0.33)
    r[face | ((dh < 1.4) & (z > 0.45) & (x > 0.2))] = RID['face']   # face and ears stay bare
    tail = ((x < -0.33) & (z < 0.36) & ((y - 0.02).abs() < 0.075)) | (x < -0.41)
    r[tail] = RID['tail']
    return r


def _regions_loaf(P, n):
    x, y, z = P.unbind(1)
    r = torch.full_like(x, RID['back'], dtype=torch.long)
    hc = torch.tensor([0.29, 0.02, 0.19], device=P.device)
    dh = ((P - hc) / torch.tensor([0.11, 0.14, 0.14], device=P.device)).norm(dim=1)
    r[z < 0.12] = RID['belly']            # the fringe that spills onto the floor
    r[(x > 0.12) & (z < 0.2)] = RID['chest']
    r[(x < -0.22) & (z < 0.22)] = RID['britches']
    r[(x > 0.16) & (z < 0.045)] = RID['paw']  # tucked front paws
    r[dh < 1] = RID['head']
    face = (dh < 1.1) & (n[:, 0] > 0.45) & (x > 0.31)
    r[face | ((dh < 1.4) & (z > 0.27))] = RID['face']   # face and ears stay bare
    r[(x < -0.36) & (z < 0.09)] = RID['tail']
    return r


REGION_RULES = {'walk': _regions_walk, 'loaf': _regions_loaf}


# ---- normals from a smoothed opacity field
def outward_normals(means, opacity, vox=0.008, sigma=2.0):
    """-grad of the blurred opacity density, sampled at each centre (asset units)."""
    lo = means.min(0).values - 8 * vox
    hi = means.max(0).values + 8 * vox
    dims = ((hi - lo) / vox).ceil().long() + 1
    idx = ((means - lo) / vox).round().long()
    g = torch.zeros(int(dims[0]), int(dims[1]), int(dims[2]), device=means.device)
    g.index_put_((idx[:, 0], idx[:, 1], idx[:, 2]), torch.sigmoid(opacity), accumulate=True)
    k = int(3 * sigma) * 2 + 1
    t = torch.arange(k, device=means.device) - k // 2
    w = torch.exp(-t.float() ** 2 / (2 * sigma ** 2)); w = w / w.sum()
    x = g[None, None]
    x = F.conv3d(x, w.view(1, 1, k, 1, 1), padding=(k // 2, 0, 0))
    x = F.conv3d(x, w.view(1, 1, 1, k, 1), padding=(0, k // 2, 0))
    x = F.conv3d(x, w.view(1, 1, 1, 1, k), padding=(0, 0, k // 2))
    gr = torch.stack(torch.gradient(x[0, 0]), 0)[None]  # (1,3,X,Y,Z)
    # grid_sample wants (x,y,z) -> (W,H,D) = (dim2, dim1, dim0)
    q = (means - lo) / vox / (dims - 1).float() * 2 - 1
    q = q[:, [2, 1, 0]].view(1, -1, 1, 1, 3)
    s = F.grid_sample(gr, q, align_corners=True)[0, :, :, 0, 0].T  # (N,3)
    return F.normalize(-s, dim=1)


def visible(splat: Splat, n_az=16, elevs=(-40, -10, 15, 40, 70), res=512, tol=0.012):
    """How many of n_az x len(elevs) orbit views see each Gaussian centre (depth test against the expected depth)."""
    from gsplat import rasterization
    c = splat.means.mean(0)
    r = float((splat.means - c).norm(dim=1).max()) * 3
    cnt = torch.zeros(splat.n, device=splat.means.device)
    for el in elevs:
        for k in range(n_az):
            az = 2 * math.pi * k / n_az
            e = torch.tensor([math.cos(az) * math.cos(math.radians(el)), math.sin(az) * math.cos(math.radians(el)),
                              math.sin(math.radians(el))])
            V = look_at(c.cpu() + r * e, c.cpu(), torch.tensor([0., 0, 1]) if abs(el) < 85 else torch.tensor([1., 0, 0])).cuda()
            f = res / 2 / math.tan(math.radians(12))
            K = torch.tensor([[f, 0, res / 2], [0, f, res / 2], [0, 0, 1.]]).cuda()
            out, al, _ = rasterization(splat.means, splat.quats, torch.exp(splat.log_scales), torch.sigmoid(splat.opacity),
                                       splat.rgb, V[None], K[None], res, res, render_mode='ED', eps2d=0.1,
                                       rasterize_mode='antialiased', near_plane=0.01)
            dep = out[0, ..., 0]
            pc = splat.means @ V[:3, :3].T + V[:3, 3]
            uv = pc @ K.T
            u = (uv[:, 0] / uv[:, 2]).long().clamp(0, res - 1)
            v = (uv[:, 1] / uv[:, 2]).long().clamp(0, res - 1)
            ok = (al[0, v, u, 0] > 0.5) & (pc[:, 2] <= dep[v, u] + tol * r / 3)
            cnt += ok.float()
    return cnt


def load_body(ply, posture, device='cuda') -> Body:
    raw = load_ply(ply, device)
    asset = rg.prepare_asset(raw)
    s, phi = heading(posture)
    Rb = body_rot(phi, device)
    P = asset.splat.means @ Rb.T * s
    n = outward_normals(asset.splat.means, asset.splat.opacity) @ Rb.T
    region = REGION_RULES[posture](P, n)
    return Body(asset, s, Rb, P, region, n)
