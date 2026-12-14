"""Level close-up renders of a head run (splat), for side-by-side comparison with portraits.
  env/run trellis python -m emma3d.head.closeups <run dir> [--pitch 0.05] [--r 1.1]
writes <run>/closeup/splat_<az>.png for az in 180 (front), 135/225 (three-quarters), 90/270 (profiles), 0 (back), and top."""
import argparse
from pathlib import Path
from PIL import Image
from emma3d.gen import render as gr


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('run'); ap.add_argument('--pitch', type=float, default=0.05)
    ap.add_argument('--r', type=float, default=1.1)
    a = ap.parse_args()
    run = Path(a.run); (run / 'closeup').mkdir(exist_ok=True)
    gr.R = a.r
    gs = gr.load_splat(run / 'splat.ply')
    import numpy as np, torch
    xyz = gs.get_xyz; c = (xyz.min(0).values + xyz.max(0).values) / 2       # centre the cut head in the frame
    gs._xyz = ((xyz - c) - gs.aabb[None, :3]) / gs.aabb[None, 3:]
    views = [(180, a.pitch), (135, a.pitch), (225, a.pitch), (90, a.pitch), (270, a.pitch), (0, a.pitch), (180, 1.2)]
    for az, p in views:
        im = gr.render_all(gs, [np.deg2rad(az)], p)[0]
        Image.fromarray(im).save(run / 'closeup' / f'splat_{az:03d}_p{int(round(p * 100)):03d}.png')


if __name__ == '__main__':
    main()
