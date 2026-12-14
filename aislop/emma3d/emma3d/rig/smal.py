"""The SMAL quadruped model (Zuffi et al. 2017; the 00781 file AniMer+ ships, non-commercial licence) in plain torch.

Model frame: x forward (nose), y = animal's left, z up. 35 joints, kinematic tree below; pose = 35 local rotations
(joint 0 = global orientation), as in AniMer+ ('global_orient' + 34 'pose' rotmats). Standard SMPL-style LBS:
  v_shaped = v_template + shapedirs @ betas;  J = J_regressor @ v_shaped
  G_j = G_parent(j) [R_j | J_j - J_parent(j)];  v = sum_j w_j G_j [v_shaped + posedirs(R) - J_j]
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / 'data/out/rig/model/smal_00781.npz'  # converted from data/src/AniMerPlus/data/smal by the RIG track

# readable cat bone names (Blender .L/.R = the animal's own left/right; SMAL +y is the animal's left)
NAMES = ['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'chest',
         'shoulder.L', 'elbow.L', 'wrist.L', 'front_paw.L',
         'shoulder.R', 'elbow.R', 'wrist.R', 'front_paw.R',
         'neck', 'head',
         'hip.L', 'knee.L', 'hock.L', 'hind_paw.L',
         'hip.R', 'knee.R', 'hock.R', 'hind_paw.R',
         'tail_01', 'tail_02', 'tail_03', 'tail_04', 'tail_05', 'tail_06', 'tail_07',
         'jaw', 'ear.L', 'ear.R']
# the names AniMer+ / SMAL code uses for the same joints (amr/models/smal_warapper.py name2id35)
SMAL_NAMES = ['root', 'pelvis0', 'spine', 'spine0', 'spine1', 'spine2', 'spine3',
              'LLeg1', 'LLeg2', 'LLeg3', 'LFoot', 'RLeg1', 'RLeg2', 'RLeg3', 'RFoot', 'Neck', 'Head',
              'LLegBack1', 'LLegBack2', 'LLegBack3', 'LFootBack', 'RLegBack1', 'RLegBack2', 'RLegBack3', 'RFootBack',
              'Tail1', 'Tail2', 'Tail3', 'Tail4', 'Tail5', 'Tail6', 'Tail7', 'Mouth', 'LEar', 'REar']
MIRROR = [NAMES.index(n.replace('.L', '.X').replace('.R', '.L').replace('.X', '.R')) for n in NAMES]


def aa_to_mat(aa):
    """(...,3) axis-angle -> (...,3,3) (Rodrigues, differentiable, safe at 0)."""
    th = aa.norm(dim=-1, keepdim=True).clamp_min(1e-8)
    k = aa / th
    K = torch.zeros(*aa.shape[:-1], 3, 3, device=aa.device, dtype=aa.dtype)
    K[..., 0, 1], K[..., 0, 2], K[..., 1, 0] = -k[..., 2], k[..., 1], k[..., 2]
    K[..., 1, 2], K[..., 2, 0], K[..., 2, 1] = -k[..., 0], -k[..., 1], k[..., 0]
    s, c = torch.sin(th)[..., None], torch.cos(th)[..., None]
    I = torch.eye(3, device=aa.device, dtype=aa.dtype).expand_as(K)
    return I + s * K + (1 - c) * K @ K


def mat_to_aa(R):
    from scipy.spatial.transform import Rotation
    r = np.asarray(R.detach().cpu() if torch.is_tensor(R) else R, np.float64)
    return Rotation.from_matrix(r.reshape(-1, 3, 3)).as_rotvec().reshape(*r.shape[:-2], 3)


def sixd_to_mat(x):
    a, b = x[..., :3], x[..., 3:]
    a = torch.nn.functional.normalize(a, dim=-1)
    b = torch.nn.functional.normalize(b - (a * b).sum(-1, keepdim=True) * a, dim=-1)
    return torch.stack([a, b, torch.linalg.cross(a, b)], -1)


class SMAL:
    def __init__(self, device='cuda', path=MODEL):
        z = np.load(path)
        t = lambda k: torch.tensor(z[k], dtype=torch.float32, device=device)
        self.dev = device
        self.v_template, self.shapedirs, self.posedirs = t('v_template'), t('shapedirs'), t('posedirs')
        self.J_regressor, self.weights = t('J_regressor'), t('weights')
        self.faces = torch.tensor(z['f'], dtype=torch.long, device=device)
        self.parents = [int(p) if i else -1 for i, p in enumerate(z['kintree'][0])]
        self.cluster_means = t('cluster_means')  # 5 families; 0 = felids
        self.prior_mean, self.prior_prec = t('prior_mean'), t('prior_prec')  # 35*3 axis-angle, walking-toy prior
        self.nj = len(self.parents)

    def shaped(self, betas):
        v = self.v_template + torch.einsum('vck,k->vc', self.shapedirs, betas)
        return v, self.J_regressor @ v

    def forward_kin(self, R, J):
        """R (B,35,3,3) local rotations, J (35,3) rest joints -> G (B,35,4,4) world transforms of each joint
        (rotation = accumulated, translation = posed joint position)."""
        B = R.shape[0]
        G = [None] * self.nj
        for j, p in enumerate(self.parents):
            T = torch.zeros(B, 4, 4, device=R.device)
            T[:, :3, :3] = R[:, j]
            T[:, :3, 3] = J[j] - (J[p] if p >= 0 else 0)
            T[:, 3, 3] = 1
            G[j] = T if p < 0 else G[p] @ T
        return torch.stack(G, 1)

    def forward(self, betas, R, pose_blend=True):
        """betas (41,), R (B,35,3,3) -> verts (B,V,3), joints (B,35,3), G (B,35,4,4) in the model frame."""
        v, J = self.shaped(betas)
        B = R.shape[0]
        vb = v[None].expand(B, -1, -1)
        if pose_blend:
            I = torch.eye(3, device=R.device)
            pf = (R[:, 1:] - I).reshape(B, -1)
            vb = vb + torch.einsum('vcp,bp->bvc', self.posedirs, pf)
        G = self.forward_kin(R, J)
        A = G.clone()
        A[..., :3, 3] = G[..., :3, 3] - (G[..., :3, :3] @ J[None, :, :, None])[..., 0]  # remove rest joint position
        T = torch.einsum('vj,bjkl->bvkl', self.weights, A)
        verts = (T[..., :3, :3] @ vb[..., None])[..., 0] + T[..., :3, 3]
        return verts, G[..., :3, 3], G
