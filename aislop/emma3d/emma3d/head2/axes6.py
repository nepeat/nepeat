"""Six-axis orthographic flat-shaded projections of head meshes, one row per mesh, all at the same scale.

  env/run trellis python -m emma3d.head2.axes6 <out.jpg> <mesh> [<mesh> ...] [--res 600]

Meshes: .ply in the raw frame (z up, nose -y, her left +x) or .glb (y-up, turned to raw). Columns: from +x (her left
side), -x (her right side), +y (behind), -y (front), +z (top), -z (bottom).
"""
import argparse
from pathlib import Path
import numpy as np, torch, trimesh, nvdiffrast.torch as dr
from PIL import Image, ImageDraw, ImageFont

T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)
VIEWS = [('+x her left side', [1, 0, 0], [0, 0, 1]), ('-x her right side', [-1, 0, 0], [0, 0, 1]), ('+y from behind', [0, 1, 0], [0, 0, 1]),
         ('-y front', [0, -1, 0], [0, 0, 1]), ('+z top', [0, 0, 1], [0, -1, 0]), ('-z bottom', [0, 0, -1], [0, -1, 0])]


def load(p):
    m = trimesh.load(p, force='mesh', process=False); v = np.asarray(m.vertices, float)
    return (v @ T.T if p.endswith('.glb') else v), np.asarray(m.faces)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('out'); ap.add_argument('meshes', nargs='+'); ap.add_argument('--res', type=int, default=600)
    a = ap.parse_args(); ctx = dr.RasterizeCudaContext(); R = a.res
    meshes = [load(p) for p in a.meshes]
    allv = np.concatenate([v for v, _ in meshes]); ctr = (allv.min(0) + allv.max(0)) / 2; half = np.ptp(allv, 0).max() / 2 * 1.08
    font = ImageFont.load_default(size=20); sheet = Image.new('RGB', (R * 6, R * len(meshes)), (15, 15, 15)); d = ImageDraw.Draw(sheet)
    for r, ((v, f), name) in enumerate(zip(meshes, a.meshes)):
        vt = torch.tensor(v - ctr, dtype=torch.float32, device='cuda'); ft = torch.tensor(f, dtype=torch.int32, device='cuda')
        fn = torch.nn.functional.normalize(torch.cross(vt[ft[:, 1].long()] - vt[ft[:, 0].long()], vt[ft[:, 2].long()] - vt[ft[:, 0].long()], dim=1), dim=1)
        for c, (lab, dirn, up) in enumerate(VIEWS):
            dv = np.array(dirn, float); u = np.array(up, float); rgt = np.cross(u, dv); rgt /= np.linalg.norm(rgt)   # camera at +dirn looking back
            M = np.stack([rgt, u, dv]); xyz = (v - ctr) @ M.T
            clip = np.concatenate([xyz[:, :2] / half, (-xyz[:, 2:3] / (half * 4)), np.ones((len(v), 1))], 1)
            ct = torch.tensor(clip, dtype=torch.float32, device='cuda')[None].contiguous()
            rast, _ = dr.rasterize(ctx, ct, ft, (R, R)); tri = rast[0, ..., 3].long() - 1
            light = torch.tensor(dv + 0.4 * u + 0.3 * rgt, dtype=torch.float32, device='cuda'); light = light / light.norm()
            sh = (fn[tri.clamp(min=0)] @ light).abs()
            img = torch.where(tri >= 0, 0.25 + 0.7 * sh, torch.full_like(sh, 0.06))
            im = Image.fromarray((img.flip(0).clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)).convert('RGB')
            sheet.paste(im, (c * R, r * R)); d.text((c * R + 6, r * R + 4), f'{lab}  {Path(name).parent.name}', fill=(255, 255, 0), font=font)
    sheet.save(a.out, quality=92); print('wrote', a.out)


if __name__ == '__main__':
    main()
