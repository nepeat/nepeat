"""Linear-blend skinning of the exported rig (emma3d.paint.rig_export), in torch so poses can be fitted by gradient.

Blender's convention: pose_matrix[b] = pose_matrix[parent] @ inv(rest[parent]) @ rest[b] @ basis[b]; a vertex moves by
sum_b w_b pose_matrix[b] @ inv(rest[b]). Basis = a rotation (axis-angle, the bone's own rest frame) and, for the root, a
translation.
"""
from __future__ import annotations

import numpy as np
import torch


def rotvec_to_mat(r):
    th = r.norm(dim=-1, keepdim=True).clamp(min=1e-9)
    k = r / th
    K = torch.zeros(r.shape[:-1] + (3, 3), dtype=r.dtype, device=r.device)
    K[..., 0, 1], K[..., 0, 2], K[..., 1, 0] = -k[..., 2], k[..., 1], k[..., 2]
    K[..., 1, 2], K[..., 2, 0], K[..., 2, 1] = -k[..., 0], -k[..., 1], k[..., 0]
    s, c = torch.sin(th)[..., None], torch.cos(th)[..., None]
    I = torch.eye(3, dtype=r.dtype, device=r.device).expand_as(K)
    return I + s * K + (1 - c) * (K @ K)


def mat_to_rotvec(M):
    from scipy.spatial.transform import Rotation
    return Rotation.from_matrix(M).as_rotvec()


class Rig:
    def __init__(self, npz, device='cuda'):
        d = np.load(npz)
        self.d = d
        self.names = [str(n) for n in d['bone_names']]
        self.parent = d['bone_parent'].tolist()
        self.dev = device
        t = lambda a: torch.tensor(a, dtype=torch.float32, device=device)
        self.rest = t(d['bone_rest']); self.rest_inv = torch.linalg.inv(self.rest)
        self.V = t(d['skin_V']); self.W = t(d['skin_W'])
        self.F = torch.tensor(d['skin_F'], dtype=torch.int32, device=device)
        self.order = []                                     # parents before children
        seen = set()
        while len(self.order) < len(self.names):
            for i, p in enumerate(self.parent):
                if i not in seen and (p == -1 or p in seen):
                    self.order.append(i); seen.add(i)
        self.local = [None] * len(self.names)
        for i, p in enumerate(self.parent):
            self.local[i] = self.rest[i] if p == -1 else self.rest_inv[p] @ self.rest[i]
        self.idx = {n: i for i, n in enumerate(self.names)}
        self.eyes = {k: (t(d[k + '_V']), torch.tensor(d[k + '_F'], dtype=torch.int32, device=device)) for k in ('eye_L', 'eye_R')}

    def basis_from_npz(self, action):
        B = self.d['pose_' + action]
        rv = np.stack([mat_to_rotvec(b[:3, :3]) for b in B]); tr = B[:, :3, 3]
        return torch.tensor(rv, dtype=torch.float32, device=self.dev), torch.tensor(tr, dtype=torch.float32, device=self.dev)

    def pose_mats(self, rotvec, trans=None):
        Rb = rotvec_to_mat(rotvec)
        basis = torch.eye(4, device=self.dev).repeat(len(self.names), 1, 1).clone()
        basis[:, :3, :3] = Rb
        if trans is not None:
            basis[:, :3, 3] = trans
        P = [None] * len(self.names)
        for i in self.order:
            p = self.parent[i]
            P[i] = (self.local[i] if p == -1 else P[p] @ self.local[i]) @ basis[i]
        return torch.stack(P)

    def skin(self, rotvec, trans=None):
        P = self.pose_mats(rotvec, trans)
        S = P @ self.rest_inv                                # bone skinning matrices
        Vh = torch.cat([self.V, torch.ones_like(self.V[:, :1])], 1)
        M = torch.einsum('vb,bij->vij', self.W, S)
        Vp = torch.einsum('vij,vj->vi', M, Vh)[:, :3]
        hb = self.idx['head']; Sh = S[hb]
        eyes = {k: (v @ Sh[:3, :3].T + Sh[:3, 3]) for k, (v, f) in self.eyes.items()}
        return Vp, eyes, P


if __name__ == '__main__':
    import sys
    rig = Rig(sys.argv[1])
    for a in [str(x) for x in rig.d['actions']]:
        rv, tr = rig.basis_from_npz(a)
        Vp, _, _ = rig.skin(rv, tr)
        err = (Vp.cpu().numpy() - rig.d['posedV_' + a]).__abs__().max(1)
        print(a, 'max vertex error vs Blender (mm)', float(err.max() * 1000), 'p99', float(np.quantile(err, 0.99) * 1000))
