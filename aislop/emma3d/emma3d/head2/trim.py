"""Drop loose sheets hanging under the jaw of a cut head (TRELLIS leaves a ring of chest/ruff surface there).

  env/run base python -m emma3d.head2.trim <candidate dir> [--below 0.25] [--ahead 0.5]

Removes faces whose centroid is more than <below> interocular distances below the chin AND less than <ahead> IO behind
the chin (i.e. hanging in front of the throat), then keeps the largest connected piece. The untrimmed mesh is kept as
head_mesh_untrimmed.glb; landmarks are unchanged (none sit in the removed region).
"""
import argparse, json, shutil
from pathlib import Path
import numpy as np, trimesh

T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)          # raw = glb @ T.T


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('cand'); ap.add_argument('--below', type=float, default=0.25)
    ap.add_argument('--ahead', type=float, default=0.5); a = ap.parse_args()
    d = Path(a.cand); src = d / 'head_mesh_untrimmed.glb'
    if not src.exists(): shutil.copy2(d / 'head_mesh.glb', src)
    L = json.loads((d / 'landmarks_rawframe.json').read_text()); P = lambda n: np.array(L[n]['xyz'])
    io = np.linalg.norm(P('eye_left') - P('eye_right')); chin = P('chin')
    m = trimesh.load(str(src), force='mesh', process=False)
    V = np.asarray(m.vertices) @ T.T; c = V[m.faces].mean(1)
    drop = (c[:, 2] < chin[2] - a.below * io) & (c[:, 1] < chin[1] + a.ahead * io)
    keep = ~drop
    # connectivity on position-welded vertices (the .glb splits vertices along UV seams)
    _, inv = np.unique(np.round(V, 6), axis=0, return_inverse=True); Fw = inv.reshape(-1)[m.faces]
    adj = trimesh.graph.face_adjacency(Fw[keep]); import scipy.sparse as sp, scipy.sparse.csgraph as cg
    n = keep.sum(); G = sp.coo_matrix((np.ones(len(adj)), (adj[:, 0], adj[:, 1])), shape=(n, n))
    k, lab = cg.connected_components(G, directed=False); big = np.bincount(lab).argmax()
    idx = np.flatnonzero(keep)[lab == big]
    out = m.submesh([idx], append=True); out.export(str(d / 'head_mesh.glb'))
    print(json.dumps(dict(faces_in=len(m.faces), dropped_under_jaw=int(drop.sum()), dropped_loose=int(n - len(idx)), faces_out=len(idx))))


if __name__ == '__main__':
    main()
