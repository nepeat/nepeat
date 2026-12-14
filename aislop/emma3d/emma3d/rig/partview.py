"""Part-layout overlays for judging pose fits by eye: her photo with the posed model's head (red), tail (blue),
front legs (yellow), hind legs (green) outlined, rigid placement left, posed right.

  env/run base python -m emma3d.rig.partview [--n 16] [--seed 0] [--ids a,b,...] [--out data/out/rig/partview_sheet.jpg]
"""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np
import torch

from emma3d.refine.frames import index_rows, load_crop
from .fit_poses import group_of, raster
from .pose import Posed, OUT, to_world

COL = {'head': (255, 40, 40), 'tail': (60, 120, 255), 'front_legs': (255, 220, 0), 'hind_legs': (40, 220, 40)}


def part_image(P, R, p, f_row, res):
    import nvdiffrast.torch as dr
    rig, dev = P.rig, P.dev
    grp = group_of(rig.names)
    gn = ['body'] + list(COL)
    vg = torch.tensor([gn.index(grp[j]) for j in rig.weights.argmax(1).tolist()], device=dev)
    K = torch.tensor(f_row['K'], dtype=torch.float32, device=dev)
    K[:2] *= res / f_row['K_res']
    Vw = torch.tensor(f_row['Vw'], dtype=torch.float32, device=dev)
    with torch.no_grad():
        w = to_world(P.skin_asset(R), p, P.s, P.off)[0]
        vc = w @ Vw[:3, :3].T + Vw[:3, 3]
        _, rast = raster(dr.RasterizeCudaContext(), vc[None], rig.faces, K[None], res)
    tri = rast[0, ..., 3].long() - 1
    part = torch.full_like(tri, -1)
    hit = tri >= 0
    part[hit] = vg[rig.faces[tri[hit], 0]]
    return part.cpu().numpy(), gn


def draw(img, part, gn, label):
    out = img.copy()
    sil = (part >= 0).astype(np.uint8)
    cnt, _ = cv2.findContours(sil, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    cv2.drawContours(out, cnt, -1, (255, 255, 255), 1)
    for g, c in COL.items():
        m = (part == gn.index(g)).astype(np.uint8)
        cnt, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        cv2.drawContours(out, cnt, -1, c, 2)
    cv2.putText(out, label, (6, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--n', type=int, default=16)
    ap.add_argument('--seed', type=int, default=0)
    ap.add_argument('--ids', default=None)
    ap.add_argument('--res', type=int, default=360)
    ap.add_argument('--out', default=str(OUT / 'partview_sheet.jpg'))
    a = ap.parse_args()
    P = Posed()
    reg = {f['id']: f for f in json.loads((OUT.parent / 'refine/best_walk/registrations.json').read_text())['frames']}
    rows = {r['id']: r for r in index_rows()}
    if a.ids:
        ids = a.ids.split(',')
    else:
        pool = [i for i in P.ids if not P.rows[i]['quality']['dev_clip']]
        ids = list(np.random.default_rng(a.seed).choice(pool, min(a.n, len(pool)), replace=False))
    tiles = []
    for fid in ids:
        r = P.rows[fid]
        c = load_crop(rows[fid], 640)
        img = cv2.resize(c['img'], (a.res, a.res), interpolation=cv2.INTER_AREA)
        q = r['quality']
        pr, gn = part_image(P, P.rig.R_bind[None], torch.tensor([reg[fid]['pose']], device=P.dev), r, a.res)
        pp, _ = part_image(P, P.rotations(fid), torch.tensor([r['p']], device=P.dev), r, a.res)
        tiles.append(np.concatenate([img, draw(img, pr, gn, f"rigid IoU {q['iou_rigid']:.2f}"),
                                     draw(img, pp, gn, f"posed IoU {q['iou_posed']:.2f} {'T' if q['trustworthy'] else 'U'} {r['init']}")], 1))
        print(fid, q['iou_rigid'], q['iou_posed'], q['trustworthy'])
    rowsimg = [np.concatenate(tiles[i:i + 2], 1) if i + 1 < len(tiles) else np.concatenate([tiles[i], np.zeros_like(tiles[i])], 1)
               for i in range(0, len(tiles), 2)]
    cv2.imwrite(a.out, cv2.cvtColor(np.concatenate(rowsimg, 0), cv2.COLOR_RGB2BGR))


if __name__ == '__main__':
    main()
