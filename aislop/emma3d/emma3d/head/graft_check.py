"""Plausibility check of the head graft: scale the head by Emma's real head/body length ratio and place it on the rig body.

Body = data/out/rig/emma_rig_canonical.npz (rest mesh in canonical metres, z up, nose -y) with its own head removed
(head_share > 0.5). Head = cut head mesh (raw frame: z up, nose -y). Scale so that head length (nose tip -> nape) =
RATIO x body length (body nose tip -> tail_01 joint, horizontal). Place the head's neck centre on the rig's 'head'
joint (level head, no pitch). Renders grey body + textured head from two angles with nvdiffrast; writes the transform.

  env/run base python -m emma3d.head.graft_check <head dir> <out dir> [--ratio 0.23]
"""
import argparse, json
from pathlib import Path
import numpy as np, torch, trimesh, nvdiffrast.torch as dr
from PIL import Image

T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)
RIG = Path(__file__).resolve().parents[2] / 'data/out/rig/emma_rig_canonical.npz'


def look(o, t, fov=35, res=768, near=0.01, far=10):
    f = t - o; f /= np.linalg.norm(f); r = np.cross(f, [0, 0, 1]); r /= np.linalg.norm(r); u = np.cross(r, f)
    V = np.eye(4); V[0, :3], V[1, :3], V[2, :3] = r, u, -f; V[:3, 3] = -V[:3, :3] @ o
    th = 1 / np.tan(np.deg2rad(fov) / 2)
    P = np.array([[th, 0, 0, 0], [0, th, 0, 0], [0, 0, -(far + near) / (far - near), -2 * far * near / (far - near)], [0, 0, -1, 0]])
    return P @ V


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('head'); ap.add_argument('out'); ap.add_argument('--ratio', type=float, default=0.23)
    a = ap.parse_args()
    head, out = Path(a.head), Path(a.out); out.mkdir(parents=True, exist_ok=True)
    L = json.loads((head / 'landmarks_rawframe.json').read_text())
    rig = np.load(RIG, allow_pickle=True); names = [str(n) for n in rig['names']]
    bv, bf = rig['verts'].astype(np.float64), rig['faces']
    bf = bf[~(rig['head_share'][bf] > 0.5).all(1)]                          # drop the body's own head
    # (the npz joints J are not in the verts' frame, so landmarks come from the mesh + skin weights instead)
    v0, W, hs = rig['verts'].astype(np.float64), rig['weights'], rig['head_share']
    nose_b = v0[np.argmin(v0[:, 1])]
    tail = v0[W[:, [names.index(f'tail_0{i}') for i in range(1, 8)]].sum(1) > 0.5]
    tail_base = tail[np.argsort(tail[:, 1])[:max(5, len(tail) // 50)]].mean(0)
    body_len = abs(tail_base[1] - nose_b[1])
    ring = v0[(hs > 0.3) & (hs < 0.7)]; neck_b = ring.mean(0)          # head/neck boundary ring of the rig skin
    nose_h = np.array(L['nose_tip']['xyz']); nape_h = np.array(L['nape']['xyz']); neck_h = np.array(L['cut_plane']['point'])   # head's cut face sits on the body's neck ring
    head_len = np.linalg.norm(nape_h - nose_h)
    s = a.ratio * body_len / head_len
    t = neck_b - s * neck_h
    hm = trimesh.load(str(head / 'mesh.glb'), force='mesh', process=False)
    hv = (np.asarray(hm.vertices) @ T_UP.T) * s + t
    tex = np.asarray(hm.visual.material.baseColorTexture.convert('RGB'), np.float32) / 255
    uv = np.asarray(hm.visual.uv, np.float32).copy(); uv[:, 1] = 1 - uv[:, 1]
    V = np.concatenate([bv, hv]); F = np.concatenate([bf, np.asarray(hm.faces) + len(bv)])
    UV = np.concatenate([np.zeros((len(bv), 2), np.float32), uv])
    nb = len(bf)
    dev = 'cuda'; ctx = dr.RasterizeCudaContext()
    vt = torch.tensor(V, dtype=torch.float32, device=dev); ft = torch.tensor(F, dtype=torch.int32, device=dev)
    uvt = torch.tensor(UV, device=dev); text = torch.tensor(tex, device=dev)[None]
    fn = torch.nn.functional.normalize(torch.cross(vt[ft[:, 1].long()] - vt[ft[:, 0].long()], vt[ft[:, 2].long()] - vt[ft[:, 0].long()], dim=1), dim=1)
    ctr = np.array([0, (nose_b[1] + tail_base[1]) / 2, 0.15]); dist = body_len * 2.6
    tiles = []
    for name, d in (('side_left', [1, 0.0, 0.2]), ('front_three_quarter', [0.7, -0.7, 0.35])):
        d = np.array(d) / np.linalg.norm(d); M = torch.tensor(look(ctr + d * dist, ctr), dtype=torch.float32, device=dev)
        clip = (torch.cat([vt, torch.ones_like(vt[:, :1])], 1) @ M.T)[None].contiguous()
        rast, _ = dr.rasterize(ctx, clip, ft, (768, 768))
        tri = rast[0, ..., 3].long() - 1; hit = tri >= 0
        uvi, _ = dr.interpolate(uvt[None], rast, ft); col = dr.texture(text, uvi.contiguous())[0]
        shade = (fn[tri.clamp(min=0)] @ torch.tensor(d, dtype=torch.float32, device=dev)).abs()[..., None]
        grey = 0.35 + 0.5 * shade.expand(-1, -1, 3)
        img = torch.where((tri >= nb)[..., None], col, grey); img = torch.where(hit[..., None], img, torch.full_like(img, 0.1))
        im = Image.fromarray((img.flip(0).clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)); im.save(out / f'graft_{name}.png'); tiles.append(im)
    m = Image.new('RGB', (768 * len(tiles), 768))
    for i, t_ in enumerate(tiles): m.paste(t_, (i * 768, 0))
    m.save(out / 'graft_check.jpg', quality=92)
    info = dict(ratio_head_to_body=a.ratio, body_length_m=round(float(body_len), 4), head_length_raw=round(float(head_len), 4),
                scale_raw_to_canonical_m=round(float(s), 5), translation_m=[round(float(x), 5) for x in t],
                rotation='identity (head raw frame and canonical share axes: z up, nose -y, her left +x)',
                placed='head cut-plane point on the rig skin head/neck boundary ring (head_share 0.3-0.7) centroid; level head', body_nose=[round(float(x), 4) for x in nose_b], body_tail_base=[round(float(x), 4) for x in tail_base], body_neck_ring=[round(float(x), 4) for x in neck_b], p_canonical='s * p_raw + translation')
    (out / 'graft_transform.json').write_text(json.dumps(info, indent=1)); print(json.dumps(info))


if __name__ == '__main__':
    main()
