"""Write data/out/asset/asset_frame.json and verify it: points through both chains coincide, and the rest mesh,
placed through the canonical chain into two registered food-camera sightings, lands where the splat registration did.

  env/run base python -m emma3d.asset.check_frame [--ids ID ID]
Writes asset_frame.json (with the self-check), frame_check.jpg (real crop | rest-mesh outline (green) + registered splat
outline (red) + real mask (blue)).
"""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np
import torch
import trimesh

from emma3d.asset import frame as fr
from emma3d.refine import frames, register as rg
from emma3d.refine.splat import load_ply


def glb_verts(path):
    m = trimesh.load(str(path), force='mesh', process=False)
    return np.asarray(m.vertices, np.float64), np.asarray(m.faces)


def project(K, V, P):
    X = P @ V[:3, :3].T + V[:3, 3]
    uv = X @ K.T
    return uv[:, :2] / uv[:, 2:], X[:, 2]


def silhouette(K, V, P, F, S):
    uv, z = project(K, V, P)
    assert (z > 0).all()
    img = np.zeros((S, S), np.uint8)
    pts = np.round((uv - 0.5) * 16).astype(np.int32)   # gsplat K: pixel i spans [i, i+1]; 4 bits subpixel
    cv2.fillPoly(img, list(pts[F]), 255, lineType=cv2.LINE_8, shift=4)
    return img


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ids', nargs='*', default=None)
    a = ap.parse_args()
    out = fr.ASSET
    js = fr.frame_json()
    chk = {}
    rng = np.random.default_rng(0)

    # 1. splat points: in-memory loader (asset frame) vs raw .ply file coordinates
    sp = load_ply(fr.WALK / 'emma_walk_splat.ply', 'cpu')
    idx = rng.choice(sp.n, 2000, replace=False)
    raw = sp.means.numpy()[idx].astype(np.float64)
    from plyfile import PlyData
    v = PlyData.read(str(fr.WALK / 'emma_walk_splat.ply'))['vertex'].data
    filep = np.stack([np.asarray(v[k], np.float64)[idx] for k in 'xyz'], 1)
    c1 = fr.apply(np.array(js['asset_to_canonical']), raw)
    c2 = fr.apply(np.array(js['canon_from_plyfile']), filep)
    back = fr.apply(np.array(js['canonical_to_asset']), c1)
    chk['splat_points'] = dict(n=len(idx), loader_vs_plyfile_max_m=float(np.abs(c1 - c2).max()),
                               roundtrip_max_asset_units=float(np.abs(back - raw).max()))
    # offset is what register.prepare_asset computes now
    off = rg.prepare_asset(sp).offset.numpy()
    chk['register_offset_matches'] = bool(np.allclose(off, fr.OFFSET, atol=1e-6))

    # 2. mesh vertices: emma_rest.glb (canonical) vs emma_rest_asset.glb (asset frame) through asset_to_canonical;
    #    rest vertices vs the generator's own mesh surface (through canon_from_glb)
    vc, F = glb_verts(out / 'emma_rest.glb')
    va, _ = glb_verts(out / 'emma_rest_asset.glb')
    vc = fr.apply(np.linalg.inv(fr.T_GLB), vc)      # glTF Y-up on disk -> canonical
    va = fr.apply(np.linalg.inv(fr.T_GLB), va)      # -> asset
    src, sF = glb_verts(fr.WALK / 'emma_walk_mesh.glb')
    srcc = fr.apply(np.array(js['canon_from_glb']), src)
    import open3d as o3d
    scn = o3d.t.geometry.RaycastingScene()
    scn.add_triangles(o3d.core.Tensor(srcc.astype(np.float32)), o3d.core.Tensor(sF.astype(np.uint32)))
    d = scn.compute_distance(o3d.core.Tensor(vc.astype(np.float32))).numpy()
    chk['rest_mesh'] = dict(verts=len(vc), faces_tri=len(F), canonical_vs_asset_glb_max_m=float(np.abs(fr.apply(np.array(js['asset_to_canonical']), va) - vc).max()),
                            to_generated_surface_mm=dict(median=float(np.median(d) * 1e3), max=float(d.max() * 1e3)),
                            min_z_m=float(vc[:, 2].min()), bounds_m=[vc.min(0).round(4).tolist(), vc.max(0).round(4).tolist()])

    # 3. registered sightings: world points via register's own chain vs world_from_canon, then pixels; overlays
    hdr, regs = fr.registrations()
    rows = {r['id']: r for r in frames.index_rows()}
    if a.ids:
        ids = a.ids
    else:   # best-fitting left-ish and right-ish sightings
        good = sorted(regs.values(), key=lambda f: -f['soft_iou'])
        ids = [next(f['id'] for f in good if 'left' in f['view']), next(f['id'] for f in good if 'right' in f['view'] or 'front' in f['view'])]
    asset = rg.prepare_asset(load_ply(fr.WALK / 'emma_walk_splat.ply'))
    s = hdr['scale_tiles_per_unit']
    tiles, chk['sightings'] = [], []
    for fid in ids:
        f, r = regs[fid], rows[fid]
        c = frames.load_crop(r)
        S = c['mask'].shape[0]
        p = torch.tensor([f['pose']], dtype=torch.float32, device='cuda')
        W_m = rg.pose_mats(p)[0].double().cpu().numpy()
        Pm = asset.splat.means.double().cpu().numpy()[idx]                      # register's model frame
        w_reg = (Pm * s) @ W_m[:3, :3].T + W_m[:3, 3]
        Wc = fr.world_from_canon(f['pose'], s)
        w_can = fr.apply(Wc, fr.apply(fr.CANON_FROM_RAW, raw))
        px1, _ = project(c['K'], c['Vw'], w_reg)
        px2, _ = project(c['K'], c['Vw'], w_can)
        # splat registration render (gsplat, as register.py scores it) and rest mesh through the canonical chain
        Vt = torch.tensor(c['Vw'], dtype=torch.float32, device='cuda')[None] @ rg.pose_mats(p)
        _, alpha = rg.render_views(rg.scaled(asset.splat, s), Vt, torch.tensor(c['K'], dtype=torch.float32, device='cuda')[None], S)
        al = (alpha[0].cpu().numpy() > 0.5).astype(np.uint8) * 255
        Vcan = c['Vw'] @ Wc                                                    # canonical -> crop camera
        sil = silhouette(c['K'], Vcan, vc, F, S)
        mk = c['mask']
        iou = lambda x, y: float(((x > 127) & (y > 127)).sum() / max(((x > 127) | (y > 127)).sum(), 1))
        chk['sightings'].append(dict(id=fid, view=f['view'], registration_soft_iou=f['soft_iou'],
                                     world_chain_max_tiles=float(np.abs(w_reg - w_can).max()),
                                     pixel_chain_max_px=float(np.abs(px1 - px2).max()),
                                     iou_restmesh_vs_splat=iou(sil, al), iou_restmesh_vs_real_mask=iou(sil, mk),
                                     iou_splat_vs_real_mask=iou(al, mk),
                                     camera_from_canonical=np.round(Vcan, 9).tolist(), K=np.round(c['K'], 6).tolist(), crop_px=S))
        im = cv2.cvtColor(c['img'], cv2.COLOR_RGB2BGR)
        ov = im.copy()
        for m_, col in ((mk, (255, 128, 0)), (al, (0, 0, 255)), (sil, (0, 255, 0))):
            cs, _ = cv2.findContours((m_ > 127).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            cv2.drawContours(ov, cs, -1, col, 2)
        fill = ov.copy(); fill[sil > 127] = (0.55 * fill[sil > 127] + 0.45 * np.array([0, 255, 0])).astype(np.uint8)
        cv2.putText(ov, f"{fid[:22]} {f['view']}", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 2)
        cv2.putText(ov, 'green rest mesh (canonical chain)  red splat (registration)  blue real mask', (8, S - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (255, 255, 255), 1)
        tiles.append(np.concatenate([im, ov, fill], 1))
    cv2.imwrite(str(out / 'frame_check.jpg'), np.concatenate(tiles, 0), [cv2.IMWRITE_JPEG_QUALITY, 90])
    js['self_check'] = chk
    js['self_check_note'] = ('splat_points: canonical from the in-memory splat vs from the raw .ply coordinates; rest_mesh: '
                             'the two glb exports agree through asset_to_canonical and lie on the generator surface; '
                             'sightings: register.py world chain vs world_from_canon (tiles, pixels) and silhouette IoUs')
    (out / 'asset_frame.json').write_text(json.dumps(js, indent=1))
    print(json.dumps(chk, indent=1)[:6000])


if __name__ == '__main__':
    main()
