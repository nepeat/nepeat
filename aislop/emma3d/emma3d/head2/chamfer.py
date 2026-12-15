"""Symmetric chamfer distance between two meshes (raw frame; .glb files are turned from y-up), surface-sampled.

  env/run base python -m emma3d.head2.chamfer A B [--n 200000] [--crop landmarks_rawframe.json]

Reports mean and 95th-percentile closest-point distance both ways, in raw units and in interocular distances when
--crop is given (then only points within 2.5 IO of the mid-eye point count: the head, not the generated body).
"""
import argparse, json
import numpy as np, trimesh
from scipy.spatial import cKDTree

T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)


def load(p):
    m = trimesh.load(p, force='mesh', process=False)
    if p.endswith('.glb'): m.vertices = np.asarray(m.vertices) @ T.T
    return m


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('a'); ap.add_argument('b'); ap.add_argument('--n', type=int, default=200000)
    ap.add_argument('--crop'); a = ap.parse_args()
    A, B = load(a.a), load(a.b)
    pa, _ = trimesh.sample.sample_surface(A, a.n, seed=0); pb, _ = trimesh.sample.sample_surface(B, a.n, seed=1)
    io = 1.0
    if a.crop:
        L = json.loads(open(a.crop).read()); el, er = np.array(L['eye_left']['xyz']), np.array(L['eye_right']['xyz'])
        io = np.linalg.norm(el - er); c = (el + er) / 2
        pa = pa[np.linalg.norm(pa - c, axis=1) < 2.5 * io]; pb = pb[np.linalg.norm(pb - c, axis=1) < 2.5 * io]
    dab = cKDTree(pb).query(pa)[0]; dba = cKDTree(pa).query(pb)[0]
    r = dict(a=a.a, b=a.b, faces=[len(A.faces), len(B.faces)], verts=[len(A.vertices), len(B.vertices)], unit='raw' if io == 1 else 'interocular',
             a_to_b_mean=dab.mean() / io, a_to_b_p95=np.percentile(dab, 95) / io, b_to_a_mean=dba.mean() / io, b_to_a_p95=np.percentile(dba, 95) / io,
             chamfer_mean=(dab.mean() + dba.mean()) / 2 / io)
    print(json.dumps({k: (round(float(v), 5) if isinstance(v, (float, np.floating)) else v) for k, v in r.items()}))


if __name__ == '__main__':
    main()
