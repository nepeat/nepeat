"""Emma's rig: the SMAL cat skeleton fitted to her asset, skin weights on a target mesh, and linear blend skinning.

Pose convention = SMAL / AniMer+: R (35,3,3) local joint rotations; R[0] orients the model (x nose, y left, z up)
in the rig frame. A joint's world matrix is  Mg @ G_j(R)  with G_j = G_parent [R_j | J_j - J_parent]  (J = rest joints
of the fitted SMAL shape, model units) and Mg = the model->rig-frame similarity (scale s, translation t; no rotation).
The bind (rest) pose of the mesh is the fitted pose R_bind: skinning matrix A_j = Mg' G_j(R) (Mg G_j(R_bind))^-1.
A pose in Blender terms (bone-local rotation relative to rest) is R_j = R_bind_j @ delta_j.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from .smal import NAMES, SMAL_NAMES, SMAL, aa_to_mat


@dataclass
class Rig:
    names: list
    parents: list
    J: torch.Tensor          # (35,3) rest joints, model units
    R_bind: torch.Tensor     # (35,3,3)
    Mg: torch.Tensor         # (4,4) model -> rig frame similarity
    bind_world: torch.Tensor  # (35,4,4) joint world matrices at bind, rig frame
    verts: torch.Tensor      # (V,3) rest mesh in the rig frame
    faces: torch.Tensor      # (F,3)
    weights: torch.Tensor    # (V,35)
    frame: str = 'asset_zup'

    @property
    def device(self):
        return self.J.device

    def fk(self, R, Mg=None):
        """R (B,35,3,3) -> joint world matrices (B,35,4,4) in the rig frame."""
        Mg = self.Mg if Mg is None else Mg
        B = R.shape[0]
        G = [None] * len(self.parents)
        for j, p in enumerate(self.parents):
            T = torch.zeros(B, 4, 4, device=R.device)
            T[:, :3, :3] = R[:, j]
            T[:, :3, 3] = self.J[j] - (self.J[p] if p >= 0 else 0)
            T[:, 3, 3] = 1
            G[j] = T if p < 0 else G[p] @ T
        return Mg @ torch.stack(G, 1)

    def skin(self, R, Mg=None, verts=None, weights=None):
        """Posed vertices (B,V,3) for local rotations R (B,35,3,3); Mg overrides the model->frame similarity
        (e.g. to move or rescale the whole cat). verts/weights default to the rig's own mesh."""
        verts = self.verts if verts is None else verts
        weights = self.weights if weights is None else weights
        A = self.fk(R, Mg) @ torch.linalg.inv(self.bind_world)[None]
        T = torch.einsum('vj,bjkl->bvkl', weights, A)
        return (T[..., :3, :3] @ verts[None, ..., None])[..., 0] + T[..., :3, 3]

    def joints(self, R, Mg=None):
        return self.fk(R, Mg)[..., :3, 3]

    def with_deltas(self, deltas: dict):
        """{bone name: axis-angle (3,) in the bone's local frame} -> R (1,35,3,3) = R_bind @ delta."""
        d = torch.zeros(len(self.names), 3, device=self.device)
        for k, v in deltas.items():
            d[self.names.index(k)] = torch.as_tensor(v, dtype=torch.float32, device=self.device)
        return (self.R_bind @ aa_to_mat(d))[None]

    # ---- io
    def save(self, path, **extra):
        c = lambda x: x.detach().cpu().numpy()
        np.savez_compressed(path, names=np.array(self.names), smal_names=np.array(SMAL_NAMES),
                            parents=np.array(self.parents), J=c(self.J), R_bind=c(self.R_bind), Mg=c(self.Mg),
                            bind_world=c(self.bind_world), verts=c(self.verts), faces=c(self.faces),
                            weights=c(self.weights).astype(np.float32), frame=self.frame,
                            joints_rig=c(self.bind_world[:, :3, 3]),
                            frames_note=np.array('J: SMAL rest joints in the SMAL MODEL frame (x = nose, y = her left, z up; '
                                                 'model units), used with R and Mg by Rig.fk. joints_rig, bind_world, verts: '
                                                 'the rig frame named by "frame" (canonical = metres, Z up, facing -Y). '
                                                 'World joint matrix = Mg @ G(R); at rest G(R_bind).'), **extra)

    @staticmethod
    def load(path=None, device='cuda'):
        path = Path(path) if path else Path(__file__).resolve().parents[2] / 'data/out/rig/emma_rig.npz'
        z = np.load(path, allow_pickle=False)
        t = lambda k, dt=torch.float32: torch.tensor(z[k], dtype=dt, device=device)
        return Rig(list(map(str, z['names'])), [int(p) for p in z['parents']], t('J'), t('R_bind'), t('Mg'),
                   t('bind_world'), t('verts'), t('faces', torch.long), t('weights'), str(z['frame']))


def transfer_weights(src_v, src_n, src_w, dst_v, dst_n, dst_f, k=8, sigma=0.02, smooth_iters=10, chunk=4096):
    """Skin weights from a posed source surface (SMAL) to a target mesh: k nearest source vertices weighted by
    distance and normal agreement, then a few rounds of neighbour averaging on the target mesh, top-4 pruning."""
    out = []
    for i in range(0, dst_v.shape[0], chunk):
        d = torch.cdist(dst_v[i:i + chunk], src_v)
        dk, ik = d.topk(k, largest=False)
        nd = (dst_n[i:i + chunk, None] * src_n[ik]).sum(-1)
        w = torch.exp(-(dk / sigma) ** 2) * nd.clamp(0.05, 1.0) + 1e-12
        w = w / w.sum(1, keepdim=True)
        out.append((w[..., None] * src_w[ik]).sum(1))
    W = torch.cat(out)
    # neighbour averaging over the target mesh edges
    e = torch.cat([dst_f[:, [0, 1]], dst_f[:, [1, 2]], dst_f[:, [2, 0]]])
    e = torch.cat([e, e.flip(1)])
    deg = torch.zeros(dst_v.shape[0], device=W.device).index_add_(0, e[:, 0], torch.ones(len(e), device=W.device))
    for _ in range(smooth_iters):
        acc = torch.zeros_like(W).index_add_(0, e[:, 0], W[e[:, 1]])
        W = 0.5 * W + 0.5 * acc / deg.clamp_min(1)[:, None]
    top = W.topk(4, dim=1)  # 4 influences, as glTF / game engines take them
    W = torch.zeros_like(W).scatter_(1, top.indices, top.values)
    return W / W.sum(1, keepdim=True)


HEAD_PARTS = ('head', 'jaw', 'ear.L', 'ear.R')


def rigid_head(W, v, f, bind_world, names, band=(0.25, 0.6), smooth_iters=6):
    """Make the head rigid, as riggers do. The head region comes from SMAL's own part labels, as transferred to this
    mesh: hp = the weight share of head + jaw + ears. Where hp >= band[1] (skull, face, ears) the vertex goes 100 %
    to the head bone; across hp in band (the neck ring) it blends smoothly into whatever drove it before (neck,
    chest); a few rounds of neighbour smoothing widen that blend over the neck. Jaw and ear bones keep no weights.
    (A plane across the neck->head bone does not work on this bowed head: the skull top and ears fall behind it.)
    Returns new weights and the per-vertex head share b."""
    ji = {n: i for i, n in enumerate(names)}
    h = ji['head']
    hp = W[:, [ji[p] for p in HEAD_PARTS]].sum(1)
    t = ((hp - band[0]) / (band[1] - band[0])).clamp(0, 1)
    b = t * t * (3 - 2 * t)
    e = torch.cat([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    e = torch.cat([e, e.flip(1)])
    deg = torch.zeros(v.shape[0], device=v.device).index_add_(0, e[:, 0], torch.ones(len(e), device=v.device))
    for _ in range(smooth_iters):  # smooth the ramp, keep the rigid core at exactly 1
        acc = torch.zeros_like(b).index_add_(0, e[:, 0], b[e[:, 1]])
        b = torch.where(b > 0.999, b, 0.5 * b + 0.5 * acc / deg.clamp_min(1))
    W = W.clone()
    for p in HEAD_PARTS[1:]:  # jaw / ear weights fold into the head bone
        W[:, h] += W[:, ji[p]]
        W[:, ji[p]] = 0
    onehot = torch.zeros_like(W)
    onehot[:, h] = 1
    W = b[:, None] * onehot + (1 - b[:, None]) * W
    top = W.topk(4, dim=1)
    W = torch.zeros_like(W).scatter_(1, top.indices, top.values)
    return W / W.sum(1, keepdim=True), b


def build(fit_npz, verts, faces, device='cuda', frame_from_asset=None, frame='asset_zup', head_rigid=True):
    """Rig for target mesh (verts in the asset z-up frame) from fit.npz. frame_from_asset (4,4) similarity moves
    everything (mesh, bones) into another frame, e.g. the canonical Blender frame."""
    from .viz import vertex_normals
    smal = SMAL(device)
    z = np.load(fit_npz)
    betas = torch.tensor(z['betas'], device=device)
    R_bind = torch.tensor(z['R'], device=device)
    Mg = torch.eye(4, device=device)
    Mg[:3, :3] *= float(z['s'])
    Mg[:3, 3] = torch.tensor(z['t'], device=device)
    F = torch.eye(4, device=device) if frame_from_asset is None else torch.tensor(frame_from_asset, dtype=torch.float32, device=device)
    Mg = F @ Mg
    v_shaped, J = smal.shaped(betas)
    sv, _, _ = smal.forward(betas, R_bind[None], pose_blend=True)
    sv = (Mg[:3, :3] @ sv[0].T).T + Mg[:3, 3]
    dv = torch.tensor(verts, dtype=torch.float32, device=device)
    dv = (F[:3, :3] @ dv.T).T + F[:3, 3]
    df = torch.tensor(np.asarray(faces), dtype=torch.long, device=device)
    # weld UV-seam duplicates so normals and smoothing see one connected surface (else seams crack when posed)
    _, first, inv = np.unique(np.round(np.asarray(verts, np.float64), 6), axis=0, return_index=True, return_inverse=True)
    inv_t = torch.tensor(inv.reshape(-1), dtype=torch.long, device=device)
    wv, wf = dv[torch.tensor(first, device=device)], inv_t[df]
    W = transfer_weights(sv, vertex_normals(sv, smal.faces), smal.weights, wv, vertex_normals(wv, wf), wf)
    rig = Rig(list(NAMES), list(smal.parents), J, R_bind, Mg, None, dv, df, None, frame)
    rig.bind_world = rig.fk(R_bind[None])[0]
    rig.head_share = None
    if head_rigid:
        W, b = rigid_head(W, wv, wf, rig.bind_world, rig.names)
        rig.head_share = b[inv_t]
    rig.weights = W[inv_t]
    return rig, sv
