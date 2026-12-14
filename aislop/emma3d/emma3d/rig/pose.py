"""Pose Emma's rig to food-camera sightings: placement helpers and the posed-mesh API for other tracks.

Frames (all OpenCV-style right-handed):
  rig     the rig's own frame (emma_rig.npz 'frame': the asset z-up frame, or canonical once re-bound)
  world   the tile floor (z up, lengths in tiles) of emma3d.calib
  cam     the physical food camera (emma3d.calib: X_cam = R X_world + t)
  crop    the virtual pinhole crop of emma3d.refine.frames (Vw = world -> crop camera)
Placement (from the rigid registration, emma3d.refine.register): X_world = M(p) (s (X_asset - off)),
p = (x, y, dz, yaw, pitch, roll), s = tiles per asset unit, off = the splat recentring offset.

  from emma3d.rig.pose import Posed
  P = Posed()        # rig on the rest mesh (emma_rig_canonical.npz: emma_rest.glb vertex order) + poses.jsonl
  P = Posed('data/out/rig/emma_rig.npz')   # same poses on the generated walk mesh (what the fit used)
  v = P.vertices('fc_..._0020', frame='crop')    # (V,3) numpy; frame in rig | world | cam | crop
  P.faces, P.ids, P.quality('fc_...')
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import torch

from .rig import Rig

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'data/out/rig'


def pose_mats(p):
    """(B,6) x, y, dz, yaw, pitch, roll -> (B,4,4), same as emma3d.refine.register.pose_mats."""
    x, y, dz, yaw, pitch, roll = p.unbind(1)
    c, s = torch.cos, torch.sin
    o, z = torch.ones_like(x), torch.zeros_like(x)
    Rz = torch.stack([c(yaw), -s(yaw), z, s(yaw), c(yaw), z, z, z, o], 1).reshape(-1, 3, 3)
    Rx = torch.stack([o, z, z, z, c(pitch), -s(pitch), z, s(pitch), c(pitch)], 1).reshape(-1, 3, 3)
    Ry = torch.stack([c(roll), z, s(roll), z, o, z, -s(roll), z, c(roll)], 1).reshape(-1, 3, 3)
    M = torch.zeros(p.shape[0], 4, 4, device=p.device)
    M[:, :3, :3] = Rz @ Rx @ Ry
    M[:, :3, 3] = torch.stack([x, y, dz], 1)
    M[:, 3, 3] = 1
    return M


def asset_offset(ply=ROOT / 'data/out/gen/BEST/walk/emma_walk_splat.ply', device='cuda'):
    """The recentring offset emma3d.refine.register.prepare_asset applies to the walk splat (asset units)."""
    from emma3d.refine.register import prepare_asset
    from emma3d.refine.splat import load_ply
    return prepare_asset(load_ply(ply, device)).offset


def to_world(v_asset, p, s, off):
    """v_asset (B,V,3) -> world (B,V,3) for registration poses p (B,6)."""
    M = pose_mats(p)
    return ((v_asset - off) * s) @ M[:, :3, :3].transpose(1, 2) + M[:, None, :3, 3]


class Posed:
    def __init__(self, rig_npz=None, poses=OUT / 'poses.jsonl', device='cuda'):
        # default: the rig bound to the MESH track's rest mesh (vertex order of data/out/asset/emma_rest.glb,
        # canonical frame, metres) when it exists, else the one on the generated walk mesh
        if rig_npz is None:
            rig_npz = OUT / 'emma_rig_canonical.npz' if (OUT / 'emma_rig_canonical.npz').exists() else OUT / 'emma_rig.npz'
        self.rig = Rig.load(rig_npz, device)
        self.dev = device
        lines = [json.loads(l) for l in Path(poses).read_text().splitlines() if l.strip()]
        self.meta = lines[0]
        self.rows = {r['id']: r for r in lines[1:]}
        self.ids = list(self.rows)
        self.s = float(self.meta['scale_tiles_per_unit'])
        self.off = torch.tensor(self.meta['asset_offset'], device=device)
        # poses were solved with the asset-frame rig; a rig re-bound to another frame (build --frame-json) carries
        # frame_from_asset, and the same R then poses it in that frame
        z = np.load(rig_npz)
        F = z['frame_from_asset'] if 'frame_from_asset' in z.files else np.eye(4)
        self.asset_from_rig = torch.tensor(np.linalg.inv(F), dtype=torch.float32, device=device)
        self.faces = self.rig.faces.cpu().numpy()

    def skin_asset(self, R):
        """Posed rig vertices (B,V,3) moved into the asset frame, ready for to_world (any rig frame)."""
        v = self.rig.skin(R)
        A = self.asset_from_rig
        return v @ A[:3, :3].T + A[:3, 3]

    def quality(self, fid):
        return self.rows[fid]['quality']

    def rotations(self, fid):
        return torch.tensor(self.rows[fid]['R'], dtype=torch.float32, device=self.dev)[None]

    def vertices(self, fid, frame='crop', verts=None, weights=None):
        """Posed vertices of the rig mesh (or of any mesh bound with the same weights) for sighting fid."""
        r = self.rows[fid]
        with torch.no_grad():
            v = self.rig.skin(self.rotations(fid), verts=verts, weights=weights)
            if frame == 'rig':
                return v[0].cpu().numpy()
            A = self.asset_from_rig
            va = v @ A[:3, :3].T + A[:3, 3]  # rig frame -> asset frame (identity for the asset-frame rig)
            w = to_world(va, torch.tensor([r['p']], device=self.dev), self.s, self.off)[0]
            if frame == 'world':
                return w.cpu().numpy()
            if frame == 'crop':
                Vw = torch.tensor(r['Vw'], dtype=torch.float32, device=self.dev)
            elif frame == 'cam':
                Vw = torch.tensor(r['V_cam'], dtype=torch.float32, device=self.dev)
            else:
                raise ValueError(frame)
            return (w @ Vw[:3, :3].T + Vw[:3, 3]).cpu().numpy()

    def crop_K(self, fid):
        return np.array(self.rows[fid]['K'])
