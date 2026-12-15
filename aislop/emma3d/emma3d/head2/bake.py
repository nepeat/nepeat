"""Texture the closed head solid from the same generation's Gaussians with TRELLIS' own baker (xatlas UVs + multiview
optimisation), no simplification and no hole filling, and write head_mesh.glb in the usual convention (y-up, as to_glb).

  env/run trellis python -m emma3d.head2.bake <candidate dir> [--texture-size 2048]

Reads <dir>/head_solid_raw.ply (raw frame) and <dir>/splat.ply (TRELLIS ply convention, y-up file).
"""
import argparse, sys, tempfile
from pathlib import Path
from types import SimpleNamespace
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)
REP = dict(sh_degree=0, aabb=[-0.5, -0.5, -0.5, 1.0, 1.0, 1.0], mininum_kernel_size=9e-4, scaling_bias=4e-3, opacity_bias=0.1,
           scaling_activation='softplus')       # slat_dec_gs_swin8_B_64l8gs32_fp16.json representation_config


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('cand'); ap.add_argument('--texture-size', type=int, default=2048)
    a = ap.parse_args(); d = Path(a.cand)
    sys.path.insert(0, str(ROOT / 'data/src/TRELLIS'))
    import torch, trimesh, utils3d
    from plyfile import PlyData
    from trellis.representations import Gaussian
    from trellis.utils import postprocessing_utils
    ply = PlyData.read(str(d / 'splat.ply')); v = ply['vertex'].data.copy()
    xyz = np.stack([v['x'], v['y'], v['z']], 1).astype(np.float64) @ T                 # file y-up -> raw
    q = np.stack([v[f'rot_{i}'] for i in range(4)], 1).astype(np.float64)
    q = utils3d.numpy.matrix_to_quaternion(T.T @ utils3d.numpy.quaternion_to_matrix(q))  # save_ply did R_file = T @ R
    v['x'], v['y'], v['z'] = xyz.T
    for i in range(4): v[f'rot_{i}'] = q[:, i]
    with tempfile.TemporaryDirectory() as td:
        p = Path(td) / 'raw.ply'; PlyData([ply['vertex'].__class__.describe(v, 'vertex')]).write(str(p))
        gs = Gaussian(**REP); gs.load_ply(str(p), transform=None)
    # load_ply takes sqrt(scale^2 - kernel^2): rounding makes it NaN for the smallest Gaussians; redo it clamped
    s = torch.exp(torch.tensor(np.stack([v[f'scale_{i}'] for i in range(3)], 1), dtype=torch.float32, device='cuda'))
    inner = torch.sqrt(torch.clamp(s ** 2 - REP['mininum_kernel_size'] ** 2, min=1e-12))
    gs._scaling = gs.inverse_scaling_activation(inner) - gs.scale_bias
    assert torch.isfinite(gs.get_scaling).all() and torch.isfinite(gs.get_xyz).all()
    m = trimesh.load(str(d / 'head_solid_raw.ply'), process=False)
    mesh = SimpleNamespace(vertices=torch.tensor(np.asarray(m.vertices), dtype=torch.float32, device='cuda'),
                           faces=torch.tensor(np.asarray(m.faces), dtype=torch.int64, device='cuda'))
    torch.set_grad_enabled(True)
    glb = postprocessing_utils.to_glb(gs, mesh, simplify=0.0, fill_holes=False, texture_size=a.texture_size, verbose=False)
    glb.export(str(d / 'head_mesh.glb'))
    g = trimesh.load(str(d / 'head_mesh.glb'), force='mesh', process=False)
    w = trimesh.Trimesh(g.vertices, g.faces, process=True)
    print(f'head_mesh.glb: {len(g.faces)} faces, {len(g.vertices)} verts (with UV seams), {len(w.vertices)} welded verts, '
          f'watertight when welded: {w.is_watertight}')


if __name__ == '__main__':
    main()
