"""Assemble data/out/refine/FINAL/: the generated base and the real-fur keyframe variants per posture, a sheet at
30 deg elevation rendered straight from the .ply files (file frame, SH evaluated), own-view and held-out tables, README.

  env/run base python -m emma3d.refine.final
"""
import json
import math
import shutil
from pathlib import Path

import cv2
import numpy as np
import torch

from .splat import T_UP, trellis_cam
from .viz import label

ROOT = Path(__file__).resolve().parents[2]
REF = ROOT / 'data/out/refine'
FIN = REF / 'FINAL'
VARIANTS = {  # name: (run dir, file in it, what it is)
    'generated.ply': (None, None, 'the v2 generated base, unchanged (data/out/gen/BEST): geometry and colour both generated'),
    'realfur_neutral.ply': ('kf4_{p}_interp' if True else None, 'keyframes_sh.ply',
                            'generated geometry (densified on the seen surface); colour = real food-camera keyframes, view-dependent (SH degree 3, interpolated through each keyframe), white-balanced to neutral on her white fur; generated colour only where no keyframe saw her'),
    'realfur_lamp.ply': ('kf4_{p}_lamp', 'keyframes_sh.ply', 'as realfur_neutral, but white-balanced to the common warm lamp cast she was seen in'),
    'realfur_neutral_d0.ply': ('kf4_{p}_interp', 'keyframes_d0.ply', 'degree-0 companion of realfur_neutral (no SH): each Gaussian coloured by the keyframes facing its normal, feathered'),
    'realfur_neutral_fur.ply': ('kf4_{p}_fur', 'keyframes_sh.ply', 'realfur_neutral on the fur-layer base (data/out/fur/{p}/fur.ply: generated geometry + extra fur Gaussians sized from the silhouette deficit)'),
}


def load_file_frame(path):
    from plyfile import PlyData
    v = PlyData.read(str(path))['vertex'].data
    col = lambda *n: torch.tensor(np.stack([np.asarray(v[k], np.float32) for k in n], 1), device='cuda')
    rest = sorted([n for n in v.dtype.names if n.startswith('f_rest_')], key=lambda s: int(s.split('_')[-1]))
    sh = col('f_dc_0', 'f_dc_1', 'f_dc_2')[:, None]
    if rest:
        sh = torch.cat([sh, col(*rest).reshape(len(v), 3, -1).transpose(1, 2)], 1)
    deg = {1: 0, 16: 3}[sh.shape[1]]
    return dict(means=col('x', 'y', 'z'), quats=torch.nn.functional.normalize(col('rot_0', 'rot_1', 'rot_2', 'rot_3'), dim=1),
                scales=torch.exp(col('scale_0', 'scale_1', 'scale_2')), op=torch.sigmoid(col('opacity')[:, 0]), sh=sh, deg=deg)


def render_file(g, yaw, pitch, res=448):
    """Render a .ply in its own (y-up file) frame: the z-up turntable camera composed with the file->z-up rotation."""
    from gsplat import rasterization
    V, K = trellis_cam(yaw, pitch=pitch, res=res)
    M = torch.eye(4, device='cuda'); M[:3, :3] = T_UP.to('cuda').T        # x_zup = T^T x_file
    V = V.float() @ M
    o, _, _ = rasterization(g['means'], g['quats'], g['scales'], g['op'], g['sh'], V[None], K.float()[None], res, res,
                            sh_degree=g['deg'], eps2d=0.1, rasterize_mode='antialiased')
    return o[0].clamp(0, 1).cpu().numpy()


def main():
    FIN.mkdir(parents=True, exist_ok=True)
    best = json.loads((ROOT / 'data/out/gen/BEST/best.json').read_text())
    lines = ['emma3d FINAL candidates (2026-12-14). Same pose frame and .ply layout as the generator output (3DGS, y-up; '
             'viewer/serve <ply>). Nothing here is metric; lengths are asset units.', '']
    tables = {}
    for p in ('walk', 'loaf'):
        d = FIN / p; d.mkdir(exist_ok=True)
        shutil.copy2(ROOT / 'data/out/gen/BEST' / best['assets'][p]['splat'], d / 'generated.ply')
        for name, (run, f, what) in VARIANTS.items():
            if run is None:
                continue
            src = REF / run.format(p=p) / f
            if src.exists():
                shutil.copy2(src, d / name)
        for name, (_, _, what) in VARIANTS.items():
            if (d / name).exists():
                lines.append(f'{p}/{name}: ' + what.format(p=p))
        # tables
        tab = dict(own_view=[], heldout={})
        g = json.loads((REF / f'kf4_{p}_interp/gate.json').read_text())
        for x in g:
            tab['own_view'].append({k: (round(x[k], 3) if isinstance(x.get(k), float) else x.get(k)) for k in
                                    ('id', 'base_dino', 'own_dino', 'comb_dino', 'base_psnr', 'own_psnr', 'comb_psnr', 'base_sharp', 'own_sharp', 'comb_sharp')})
            tab['own_view'][-1]['orange_fraction'] = {k: round(x[k]['orange'], 3) for k in ('raw_colour', 'balanced_colour', 'render_colour')}
        for name, run in (('realfur_neutral', 'interp'), ('realfur_lamp', 'lamp'), ('realfur_neutral_fur', 'fur')):
            kj = REF / f'kf4_{p}_{run}/keyframes.json'
            if kj.exists():
                v = json.loads(kj.read_text())['verdict']
                tab['heldout'][name] = dict(n_keyframes=v['sh']['n'], lpips=v['sh']['lpips'], dino=v['sh']['dino'], sharpness=v['sh']['sharp'],
                                            frames_dino_better_than_base=v['sh']['frames_dino_better'], n_heldout=v['n_heldout'],
                                            base_of_that_run=v['base'], degree0=v['d0'])
        tables[p] = tab
        # sheet at 30 deg: one row per azimuth, one column per variant
        names = [n for n in ('generated.ply', 'realfur_neutral.ply', 'realfur_lamp.ply', 'realfur_neutral_fur.ply') if (d / n).exists()]
        gs = {n: load_file_frame(d / n) for n in names}
        rows = []
        with torch.no_grad():
            for y in np.linspace(0, 2 * np.pi, 6, endpoint=False):
                rows.append(np.concatenate([label(render_file(gs[n], y, math.radians(30)), n[:-4] + '  el 30') for n in names], 1))
        cv2.imwrite(str(d / 'sheet_el30.jpg'), cv2.cvtColor(np.concatenate(rows, 0), cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 90])
        for f in ('heldout_keyframes_sheet.jpg', 'turntable_el30.mp4'):
            shutil.copy2(REF / f'kf4_{p}_interp' / f, d / ('realfur_neutral_' + f))
        del gs
        torch.cuda.empty_cache()
    (FIN / 'tables.json').write_text(json.dumps(tables, indent=1))
    lines += ['', 'Real vs generated: geometry is always generated (ReconViaGen layout, TRELLIS appearance in generated.ply). In realfur_*,',
              'every colour seen from near a keyframe direction is that food-camera frame (8 walk / 6 loaf generator-input',
              'frames + 4 gap-filling sightings), interpolated between keyframes; belly, top and any direction no keyframe',
              'covered fall back to the generated colour. Held-out numbers in tables.json (DINO favours generated on walk,',
              'ties on loaf; LPIPS and sharpness favour realfur). Own-view: tables.json own_view (single keyframe vs combined).']
    (FIN / 'README.txt').write_text('\n'.join(lines) + '\n')
    print('\n'.join(lines))


if __name__ == '__main__':
    main()
