"""3DGS splats as plain tensors, rendered with gsplat.

File layout: standard 3DGS .ply (x y z, nx ny nz, f_dc_0..2 [, f_rest_*], opacity logit, log scale_0..2, rot_0..3 wxyz)
written y-up by TRELLIS' Gaussian.save_ply. In memory everything is z-up (TRELLIS' native frame, and the floor's), so
loading undoes TRELLIS' y-up transform T = [[1,0,0],[0,0,-1],[0,1,0]] and saving reapplies it.

Rendering matches TRELLIS' renderer (mip-splatting rasteriser, 2D filter kernel_size 0.1 with opacity compensation):
gsplat rasterize_mode='antialiased', eps2d=0.1. SH degree 0 colour = 0.5 + C0 * f_dc, clamped at 0, as in 3DGS.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

C0 = 0.28209479177387814
T_UP = torch.tensor([[1, 0, 0], [0, 0, -1], [0, 1, 0]], dtype=torch.float32)  # z-up -> y-up (file)


def quat_mul(a, b):  # wxyz, broadcast
    aw, ax, ay, az = a.unbind(-1)
    bw, bx, by, bz = b.unbind(-1)
    return torch.stack([aw * bw - ax * bx - ay * by - az * bz, aw * bx + ax * bw + ay * bz - az * by,
                        aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw], -1)


def mat_to_quat(m):
    """(...,3,3) rotation -> (...,4) wxyz (via scipy; not differentiable)."""
    from scipy.spatial.transform import Rotation
    q = Rotation.from_matrix(m.detach().cpu().double().numpy()).as_quat()[..., [3, 0, 1, 2]]
    return torch.tensor(q, dtype=torch.float32, device=m.device)


@dataclass
class Splat:
    means: torch.Tensor      # (N,3) z-up
    quats: torch.Tensor      # (N,4) wxyz, normalised
    log_scales: torch.Tensor  # (N,3)
    opacity: torch.Tensor    # (N,) logits
    sh0: torch.Tensor        # (N,3) f_dc
    shN: torch.Tensor | None = None  # (N,K,3) higher SH bands (gsplat layout) or None

    @property
    def n(self):
        return self.means.shape[0]

    @property
    def rgb(self):
        return (0.5 + C0 * self.sh0).clamp_min(0)

    def to(self, dev):
        return replace(self, **{k: (v.to(dev) if torch.is_tensor(v) else v) for k, v in self.__dict__.items()})

    def detach(self):
        return replace(self, **{k: (v.detach().clone() if torch.is_tensor(v) else v) for k, v in self.__dict__.items()})


def rgb_to_sh0(rgb):
    return (rgb - 0.5) / C0


def load_ply(path, device='cuda') -> Splat:
    from plyfile import PlyData
    v = PlyData.read(str(path))['vertex'].data
    names = v.dtype.names
    col = lambda *n: torch.tensor(np.stack([np.asarray(v[k], np.float32) for k in n], 1))
    T = T_UP
    xyz = col('x', 'y', 'z') @ T  # file holds xyz @ T.T
    q = F.normalize(col('rot_0', 'rot_1', 'rot_2', 'rot_3'), dim=1)
    qT = mat_to_quat(T.T)  # file holds T @ R  ->  R = T.T @ R_file
    q = F.normalize(quat_mul(qT[None], q), dim=1)
    rest = sorted([n for n in names if n.startswith('f_rest_')], key=lambda s: int(s.split('_')[-1]))
    shN = None
    if rest:
        fr = col(*rest).reshape(len(v), 3, -1).transpose(1, 2)  # (N,K,3)
        shN = fr.contiguous()
    s = Splat(xyz.contiguous(), q.contiguous(), col('scale_0', 'scale_1', 'scale_2'),
              col('opacity')[:, 0].clamp(-20, 20), col('f_dc_0', 'f_dc_1', 'f_dc_2'), shN)
    return s.to(device)


def save_ply(splat: Splat, path):
    from plyfile import PlyData, PlyElement
    s = splat.detach().to('cpu')
    T = T_UP
    xyz = (s.means @ T.T).numpy()
    q = F.normalize(quat_mul(mat_to_quat(T)[None], s.quats), dim=1).numpy()
    attrs = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2']
    cols = [xyz, np.zeros_like(xyz), s.sh0.numpy()]
    if s.shN is not None:
        fr = s.shN.transpose(1, 2).reshape(s.n, -1).numpy()
        attrs += [f'f_rest_{i}' for i in range(fr.shape[1])]
        cols.append(fr)
    attrs += ['opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
    cols += [s.opacity.numpy()[:, None], s.log_scales.numpy(), q]
    data = np.concatenate(cols, 1).astype(np.float32)
    el = np.empty(s.n, dtype=[(a, 'f4') for a in attrs])
    for i, a in enumerate(attrs):
        el[a] = data[:, i]
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    PlyData([PlyElement.describe(el, 'vertex')]).write(str(path))


def render(splat: Splat, viewmat, K, W, H, colors=None, bg=None, sh_degree=None, eps2d=0.1, mode='antialiased'):
    """One view. viewmat (4,4) world->camera (OpenCV), K (3,3) in gsplat pixel convention (pixel i spans [i, i+1]:
    an OpenCV-convention K needs +0.5 on cx, cy). colors: (N,C) override (rendered as-is) or None (splat SH).
    Returns rgb (H,W,C), alpha (H,W), meta."""
    from gsplat import rasterization
    if colors is None:
        if splat.shN is not None and (sh_degree or 0) > 0:
            colors = torch.cat([splat.sh0[:, None], splat.shN], 1)
            shd = sh_degree
        else:
            colors, shd = splat.rgb, None
    else:
        shd = None
    C = colors.shape[-1] if shd is None else 3
    bgt = None
    if bg is not None:
        bgt = torch.as_tensor(bg, dtype=torch.float32, device=splat.means.device).reshape(1, -1)[:, :C]
    out, alpha, meta = rasterization(
        splat.means, splat.quats, torch.exp(splat.log_scales), torch.sigmoid(splat.opacity), colors,
        viewmat[None].float(), K[None].float(), W, H, sh_degree=shd, eps2d=eps2d, rasterize_mode=mode,
        backgrounds=bgt, near_plane=0.01, packed=False)
    return out[0], alpha[0, ..., 0], meta


def look_at(eye, target, up):
    """OpenCV world->camera 4x4 (x right, y down, z forward)."""
    eye, target, up = (torch.as_tensor(x, dtype=torch.float32) for x in (eye, target, up))
    z = F.normalize(target - eye, dim=0)
    x = F.normalize(torch.linalg.cross(z, up), dim=0)
    y = torch.linalg.cross(z, x)
    Rm = torch.stack([x, y, z])
    M = torch.eye(4)
    M[:3, :3] = Rm
    M[:3, 3] = -Rm @ eye
    return M


def trellis_cam(yaw, pitch=0.2, r=2.0, fov_deg=40.0, res=512, device='cuda'):
    """TRELLIS' yaw_pitch_r_fov_to_extrinsics_intrinsics (z-up, yaw 0 = camera on +y looking at the origin),
    with K in pixels for gsplat."""
    eye = torch.tensor([np.sin(yaw) * np.cos(pitch), np.cos(yaw) * np.cos(pitch), np.sin(pitch)]) * r
    V = look_at(eye, torch.zeros(3), torch.tensor([0., 0., 1.]))
    f = 0.5 / np.tan(np.deg2rad(fov_deg) / 2) * res
    K = torch.tensor([[f, 0, res / 2], [0, f, res / 2], [0, 0, 1.]])
    return V.to(device), K.to(device)
