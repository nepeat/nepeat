"""Small nvdiffrast mesh renderer for rig checks (shaded, per-vertex colours), OpenCV cameras."""
from __future__ import annotations

import numpy as np
import torch

_ctx = None


def ctx():
    global _ctx
    if _ctx is None:
        import nvdiffrast.torch as dr
        _ctx = dr.RasterizeCudaContext()
    return _ctx


def vertex_normals(v, f):
    fn = torch.linalg.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    n = torch.zeros_like(v).index_add_(0, f[:, 0], fn).index_add_(0, f[:, 1], fn).index_add_(0, f[:, 2], fn)
    return torch.nn.functional.normalize(n, dim=1)


def render(v, f, V, K, W, H, colors=None, bg=(1, 1, 1), near=0.01, far=100.0):
    """v (N,3) world, f (F,3) long, V (4,4) world->cam OpenCV, K (3,3) pixels. Returns rgb (H,W,3), alpha (H,W)."""
    import nvdiffrast.torch as dr
    dev = v.device
    vc = (V[:3, :3] @ v.T).T + V[:3, 3]
    z = vc[:, 2:3]
    u = K[0, 0] * vc[:, :1] / z + K[0, 2]
    w = K[1, 1] * vc[:, 1:2] / z + K[1, 2]
    zn = (far + near) / (far - near) - 2 * far * near / ((far - near) * z)
    clip = torch.cat([(2 * u / W - 1) * z, (2 * w / H - 1) * z, zn * z, z], 1)[None].contiguous()
    fi = f.int().contiguous()
    rast, _ = dr.rasterize(ctx(), clip, fi, (H, W))
    n = vertex_normals(v, f)
    ncam = (V[:3, :3] @ n.T).T
    if colors is None:
        colors = torch.full_like(v, 0.8)
    attr = torch.cat([colors, ncam], 1)[None].contiguous()
    a, _ = dr.interpolate(attr, rast, fi)
    a = a[0]
    col, nn = a[..., :3], torch.nn.functional.normalize(a[..., 3:], dim=-1)
    light = torch.nn.functional.normalize(torch.tensor([0.3, -0.5, -1.0], device=dev), dim=0)
    shade = 0.35 + 0.65 * (nn * light).sum(-1).abs()
    mask = (rast[0, ..., 3] > 0).float()
    rgb = col * shade[..., None] * mask[..., None] + torch.tensor(bg, device=dev) * (1 - mask[..., None])
    return rgb, mask


def orbit_cam(yaw, pitch, r, target, fov_deg=35, res=512, device='cuda'):
    """Camera on a sphere around target (z up); yaw 0 = camera on +y looking toward -y."""
    from emma3d.refine.splat import look_at
    t = torch.as_tensor(target, dtype=torch.float32)
    eye = t + torch.tensor([np.sin(yaw) * np.cos(pitch), np.cos(yaw) * np.cos(pitch), np.sin(pitch)]) * r
    V = look_at(eye, t, torch.tensor([0., 0., 1.]))
    fpx = 0.5 / np.tan(np.deg2rad(fov_deg) / 2) * res
    K = torch.tensor([[fpx, 0, res / 2], [0, fpx, res / 2], [0, 0, 1.]])
    return V.float().to(device), K.float().to(device)


PALETTE = np.array([[0.90, 0.30, 0.30], [0.30, 0.70, 0.30], [0.30, 0.45, 0.90], [0.95, 0.75, 0.20], [0.70, 0.35, 0.85],
                    [0.25, 0.80, 0.80], [0.95, 0.55, 0.25], [0.55, 0.55, 0.55], [0.85, 0.45, 0.65], [0.50, 0.75, 0.25]])


def weight_colors(W):
    """(N,J) weights -> (N,3) colours (a fixed colour per joint, blended by weight)."""
    J = W.shape[1]
    pal = torch.tensor(PALETTE[np.arange(J) % len(PALETTE)], dtype=torch.float32, device=W.device)
    return W @ pal
