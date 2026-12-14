"""Turntable + 8-azimuth contact sheet for a run directory (splat.ply and/or mesh.glb).

Runs in the `trellis` venv: splats through TRELLIS' own mip-splatting renderer (same as its demos),
the GLB through nvdiffrast with its baked base-colour texture (flat-lit, so the texture is what you see).

  env/run trellis python -m emma3d.gen.render data/out/gen/<run> [--real a.png b.png ...]
writes turntable.mp4 (10 s, 24 fps; splat | textured mesh), az/{splat,mesh}_000.png ..., sheet.jpg
(8 azimuths of each asset above the input views and any extra --real photos).
"""
import argparse, sys
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'data/src/TRELLIS'))

import torch, imageio, trimesh
import nvdiffrast.torch as dr
from PIL import Image, ImageDraw
from trellis.representations import Gaussian
from trellis.utils.render_utils import yaw_pitch_r_fov_to_extrinsics_intrinsics, render_frames
from trellis.renderers.mesh_renderer import intrinsics_to_projection

T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], dtype=np.float32)  # TRELLIS z-up -> y-up
RES, R, FOV, PITCH = 512, 1.7, 40, 0.52   # ~30 deg above horizontal, like the food cam


def load_splat(path):
    """Read a 3DGS .ply written by TRELLIS save_ply (y-up, activated scale/opacity logits) into a TRELLIS Gaussian.
    Done by hand: Gaussian.load_ply has a NameError in its transform branch and its sigmoid/sqrt round trips
    turn saturated opacities into inf and small scales into NaN."""
    from plyfile import PlyData
    v = PlyData.read(str(path))['vertex'].data
    col = lambda *n: torch.tensor(np.stack([v[k] for k in n], 1), dtype=torch.float32, device='cuda')
    gs = Gaussian(aabb=[-0.5, -0.5, -0.5, 1, 1, 1], sh_degree=0, mininum_kernel_size=0.0,
                  scaling_bias=4e-3, opacity_bias=0.1, scaling_activation='exp')
    T = torch.tensor(T_UP, device='cuda')
    xyz = col('x', 'y', 'z') @ T                           # saved as xyz @ T.T
    q = torch.nn.functional.normalize(col('rot_0', 'rot_1', 'rot_2', 'rot_3'), dim=1)
    gs._xyz = ((xyz - gs.aabb[None, :3]) / gs.aabb[None, 3:]).contiguous()
    gs._rotation = (mat_to_quat(T.T @ quat_to_mat(q)) - gs.rots_bias[None]).contiguous()   # saved as T @ R
    gs._features_dc = col('f_dc_0', 'f_dc_1', 'f_dc_2')[:, None].contiguous()
    gs._features_rest = None
    gs._scaling = (col('scale_0', 'scale_1', 'scale_2') - gs.scale_bias).contiguous()      # exp activation
    gs._opacity = (col('opacity').clamp(-20, 20) - gs.opacity_bias).contiguous()
    return gs


def quat_to_mat(q):  # wxyz
    w, x, y, z = q.unbind(1)
    return torch.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                        2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                        2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)


def mat_to_quat(m):
    from scipy.spatial.transform import Rotation
    q = Rotation.from_matrix(m.cpu().numpy()).as_quat()[:, [3, 0, 1, 2]]
    return torch.tensor(q, dtype=torch.float32, device='cuda')


class TexMesh:
    def __init__(self, path):
        m = trimesh.load(str(path), force='mesh', process=False)
        v = np.asarray(m.vertices, np.float32) @ T_UP.T   # y-up GLB -> z-up world (inverse of to_glb rotation)
        self.v = torch.tensor(v, device='cuda')
        self.f = torch.tensor(np.asarray(m.faces), dtype=torch.int32, device='cuda')
        vis = m.visual
        tex = getattr(vis.material, 'baseColorTexture', None) or getattr(vis.material, 'image', None)
        if tex is not None and getattr(vis, 'uv', None) is not None:
            self.uv = torch.tensor(np.asarray(vis.uv, np.float32), device='cuda')
            self.uv[:, 1] = 1 - self.uv[:, 1]
            self.tex = torch.tensor(np.asarray(tex.convert('RGB'), np.float32) / 255, device='cuda')[None]
            self.vc = None
        else:
            self.uv = None
            vc = np.asarray(m.visual.to_color().vertex_colors, np.float32)[:, :3] / 255
            self.vc = torch.tensor(vc, device='cuda')
        self.ctx = dr.RasterizeCudaContext()

    def render(self, extr, intr, ssaa=2):
        proj = intrinsics_to_projection(intr, 0.1, 10) @ extr
        vh = torch.cat([self.v, torch.ones_like(self.v[:, :1])], 1)
        clip = (vh @ proj.T)[None].contiguous()
        rast, _ = dr.rasterize(self.ctx, clip, self.f, (RES * ssaa, RES * ssaa))
        if self.uv is not None:
            uv, _ = dr.interpolate(self.uv[None], rast, self.f)
            col = dr.texture(self.tex, uv, filter_mode='linear')
        else:
            col, _ = dr.interpolate(self.vc[None], rast, self.f)
        col = torch.where(rast[..., 3:] > 0, col, torch.zeros_like(col))
        col = dr.antialias(col.contiguous(), rast, clip, self.f)[0]
        col = torch.nn.functional.interpolate(col.permute(2, 0, 1)[None], (RES, RES), mode='area')[0]
        return (col.clamp(0, 1).permute(1, 2, 0).cpu().numpy() * 255).astype(np.uint8)


def cams(yaws, pitch):
    return yaw_pitch_r_fov_to_extrinsics_intrinsics(list(yaws), [pitch] * len(yaws), R, FOV)


def render_all(obj, yaws, pitch):
    ex, inn = cams(yaws, pitch)
    if isinstance(obj, Gaussian):
        return render_frames(obj, ex, inn, {'resolution': RES, 'bg_color': (0, 0, 0)}, verbose=False)['color']
    return [obj.render(e, i) for e, i in zip(ex, inn)]


def label(img, text):
    im = Image.fromarray(img) if isinstance(img, np.ndarray) else img
    ImageDraw.Draw(im).text((6, 4), text, fill=(255, 255, 0))
    return im


def flat(path, size):
    im = Image.open(path).convert('RGBA'); bg = Image.new('RGBA', im.size, (0, 0, 0, 255))
    im = Image.alpha_composite(bg, im).convert('RGB'); im.thumbnail((size, size))
    c = Image.new('RGB', (size, size)); c.paste(im, ((size - im.width) // 2, (size - im.height) // 2)); return c


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('run'); ap.add_argument('--real', nargs='*', default=[])
    ap.add_argument('--seconds', type=float, default=10); ap.add_argument('--fps', type=int, default=24)
    a = ap.parse_args()
    run = Path(a.run); (run / 'az').mkdir(exist_ok=True)
    assets = []
    if (run / 'splat.ply').exists(): assets.append(('splat', load_splat(run / 'splat.ply')))
    if (run / 'mesh.glb').exists(): assets.append(('mesh', TexMesh(run / 'mesh.glb')))

    # TRELLIS yaw 0 looks along +y; 8 azimuths, 45 deg apart, slightly from above like the food cam
    az = np.arange(8) * np.pi / 4
    rows = []
    for name, obj in assets:
        imgs = render_all(obj, az, PITCH)
        for k, im in enumerate(imgs): Image.fromarray(im).save(run / 'az' / f'{name}_{k * 45:03d}.png')
        rows.append([label(im, f'{name} az {k * 45}') for k, im in enumerate(imgs)])

    n = int(a.seconds * a.fps)
    yaws = np.linspace(0, 2 * np.pi, n, endpoint=False)
    frames = [render_all(obj, yaws, PITCH) for _, obj in assets]
    imageio.mimsave(run / 'turntable.mp4', [np.concatenate(fs, 1) for fs in zip(*frames)], fps=a.fps, quality=8)

    inputs = sorted((run / 'inputs').glob('*.png')) + [Path(p) for p in a.real]
    s = 256
    cols = 8
    ins = [label(flat(p, s), ('input ' if p.parent.name == 'inputs' else 'real ') + p.stem[:28]) for p in inputs]
    in_rows = [ins[i:i + cols] for i in range(0, len(ins), cols)]
    allrows = [[im.resize((s, s)) for im in r] for r in rows] + in_rows
    sheet = Image.new('RGB', (cols * s, len(allrows) * s), (40, 40, 40))
    for y, r in enumerate(allrows):
        for x, im in enumerate(r): sheet.paste(im, (x * s, y * s))
    sheet.save(run / 'sheet.jpg', quality=90)
    print('wrote', run / 'sheet.jpg', run / 'turntable.mp4')


if __name__ == '__main__':
    main()
