"""Orbit renders of head meshes (shaded, or textured) for side-by-side judging.

  env/run base python -m emma3d.paint.mv_render OUT.jpg GLB [GLB ...] [--tex PNG ...] [--size 420] [--labels ...]
Each mesh is a row: azimuths 0 (front), 45, 90 (her right), 135, 180 (back), 270 (her left), and a view from above.
"""
from __future__ import annotations

import argparse
import math

import cv2
import numpy as np
import torch

from .mv_measure import DEV, T_UP, Ctx


def look(C, c):
    zc = (c - C) / np.linalg.norm(c - C); up = np.array([0, 0, 1.0])
    if abs(zc @ up) > 0.98:
        up = np.array([0, 1.0, 0])
    xc = np.cross(zc, up); xc /= np.linalg.norm(xc); yc = np.cross(zc, xc)
    R = np.stack([xc, yc, zc]); return R, -R @ C


def render(cx_, v, f, uv, tex, R, t, fpx, size):
    Rt = torch.tensor(R, dtype=torch.float32, device=DEV); tt = torch.tensor(t, dtype=torch.float32, device=DEV)
    Y = v @ Rt.T + tt; z = Y[:, 2:3]
    u = fpx * Y[:, :2] / z
    clip = torch.cat([u[:, :1] / (size / 2) * z, u[:, 1:2] / (size / 2) * z, (z - 0.01) / 10 * z, z], 1)[None].contiguous()
    rast, db = cx_.dr.rasterize(cx_.ctx, clip, f, (size, size))
    m = rast[0, ..., 3] > 0
    fn = torch.linalg.cross(Y[f[:, 1].long()] - Y[f[:, 0].long()], Y[f[:, 2].long()] - Y[f[:, 0].long()])
    fn = torch.nn.functional.normalize(fn, dim=1)
    tri = rast[0, ..., 3].long() - 1
    n = fn[tri.clamp_min(0)]
    lam = (0.35 + 0.65 * (n[..., 2]).abs())[..., None]
    if tex is not None:
        tc, td = cx_.dr.interpolate(uv[None], rast, f, rast_db=db, diff_attrs='all')
        col = cx_.dr.texture(tex[None], tc, td, filter_mode='linear-mipmap-linear')[0]
        col = col * (0.75 + 0.25 * lam)
    else:
        col = lam.expand(-1, -1, 3) * torch.tensor([0.85, 0.82, 0.78], device=DEV)
    out = torch.where(m[..., None], col, torch.full_like(col, 0.12))
    return (out.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)


def load(path):
    import trimesh
    m = trimesh.load(path, force='mesh', process=False)
    v = np.asarray(m.vertices, np.float32) @ T_UP.T
    uv = np.asarray(m.visual.uv, np.float32) if getattr(m.visual, 'uv', None) is not None else None
    return v, np.asarray(m.faces, np.int32), uv


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('out'); ap.add_argument('meshes', nargs='+')
    ap.add_argument('--tex', nargs='*', default=[]); ap.add_argument('--labels', nargs='*', default=[])
    ap.add_argument('--size', type=int, default=420)
    ap.add_argument('--centre', type=float, nargs=3, default=None)
    a = ap.parse_args()
    cx_ = Ctx(); rows = []
    for i, p in enumerate(a.meshes):
        v, f, uv = load(p)
        c = np.array(a.centre) if a.centre else (v.min(0) + v.max(0)) / 2
        span = float(np.linalg.norm(v.max(0) - v.min(0)))
        vt = torch.tensor(v, device=DEV); ft = torch.tensor(f, device=DEV)
        tex = None; uvt = None
        if i < len(a.tex) and a.tex[i] != '-' and uv is not None:
            img = cv2.cvtColor(cv2.imread(a.tex[i]), cv2.COLOR_BGR2RGB)
            tex = torch.tensor(img, dtype=torch.float32, device=DEV) / 255
            uu = uv.copy(); uu[:, 0] = uu[:, 0] - np.floor(uu[:, 0].mean()); uu[:, 1] = 1 - uu[:, 1]
            uvt = torch.tensor(uu, device=DEV)
        row = []
        for az, el in ((0, 5), (45, 5), (90, 5), (135, 5), (180, 5), (270, 5), (0, 80)):
            A_, E = math.radians(az), math.radians(el)
            d = np.array([-math.sin(A_) * math.cos(E), -math.cos(A_) * math.cos(E), math.sin(E)])
            R, t = look(c + d * span * 2.2, c)
            row.append(render(cx_, vt, ft, uvt, tex, R, t, a.size * 1.9, a.size))
        r_ = np.concatenate(row, 1)
        lab = a.labels[i] if i < len(a.labels) else p.split('/')[-2]
        cv2.putText(r_, lab, (8, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 255, 255), 2)
        rows.append(cv2.cvtColor(r_, cv2.COLOR_RGB2BGR))
    cv2.imwrite(a.out, np.concatenate(rows, 0), [cv2.IMWRITE_JPEG_QUALITY, 90])


if __name__ == '__main__':
    main()
