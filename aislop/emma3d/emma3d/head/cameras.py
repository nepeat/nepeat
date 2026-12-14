"""Rough cameras for the portraits against the generated head, by silhouette search.

For each portrait crop (data/sets/head/<set>/crop/<name>.jpg with its BiRefNet matte alpha/<name>.png), render the head
splat's silhouette over a yaw x pitch grid (fixed r and fov, as emma3d.gen.render), map the render's mask bbox onto the
portrait mask bbox (uniform scale + shift) and keep the best IoU. The result is a full pinhole camera for the crop image:
extrinsics (OpenCV world->camera, head raw frame) and intrinsics in crop pixels; add crop_xyxy[:2] to cx, cy for the
original photo. These are silhouette fits of a generated head: rough (+-10 deg), not a calibration.

  env/run trellis python -m emma3d.head.cameras <head dir> <cutout set dir> <name> [<name> ...]
"""
import json, sys
from pathlib import Path
import numpy as np, torch
from PIL import Image
from emma3d.gen import render as gr
from trellis.utils.render_utils import yaw_pitch_r_fov_to_extrinsics_intrinsics, render_frames

RES = 256


def bbox(m):
    ys, xs = np.nonzero(m); return np.array([xs.min(), ys.min(), xs.max() + 1, ys.max() + 1], np.float64)


def main():
    # names may carry a yaw prior from the view label, name:deg (180 = front, 135 = her left three-quarter, 225 = her
    # right); the search then stays within +-40 deg of it, since a bust silhouette alone cannot tell front from side
    head, cset = Path(sys.argv[1]), Path(sys.argv[2])
    prior = {n.split(':')[0]: (float(n.split(':')[1]) if ':' in n else None) for n in sys.argv[3:]}; names = list(prior)
    gs = gr.load_splat(head / 'splat.ply')
    yaws = np.deg2rad(np.arange(90, 271, 10)); pitches = np.arange(-0.4, 1.21, 0.2)
    grid = [(y, p) for y in yaws for p in pitches]
    ex, inn = yaw_pitch_r_fov_to_extrinsics_intrinsics([g[0] for g in grid], [g[1] for g in grid], gr.R, gr.FOV)
    sil = [c.max(2) > 8 for c in render_frames(gs, ex, inn, {'resolution': RES, 'bg_color': (0, 0, 0)}, verbose=False)['color']]
    meta = json.loads((cset / 'cutouts.json').read_text())['picks']
    out = {}
    for n in names:
        a = np.asarray(Image.open(cset / 'alpha' / f'{n}.png'), np.float32) / 255 > 0.5
        bb = bbox(a); H, W = a.shape
        best = None
        for k, s in enumerate(sil):
            if not s.any(): continue
            if prior[n] is not None and abs(np.rad2deg(grid[k][0]) - prior[n]) > 40: continue
            rb = bbox(s); sc = ((bb[2] - bb[0]) / (rb[2] - rb[0]) + (bb[3] - bb[1]) / (rb[3] - rb[1])) / 2
            sh = (bb[:2] + bb[2:]) / 2 - sc * (rb[:2] + rb[2:]) / 2
            ys, xs = np.nonzero(s); px = np.round(xs * sc + sh[0]).astype(int); py = np.round(ys * sc + sh[1]).astype(int)
            ok = (px >= 0) & (px < W) & (py >= 0) & (py < H)
            proj = np.zeros_like(a); proj[py[ok], px[ok]] = True
            from scipy.ndimage import binary_closing
            proj = binary_closing(proj, iterations=max(1, int(sc)))
            iou = (proj & a).sum() / max(1, (proj | a).sum())
            if best is None or iou > best[0]: best = (iou, k, sc, sh)
        iou, k, sc, sh = best
        K = inn[k].cpu().numpy() * RES                     # normalised -> render pixels
        K[2, 2] = 1
        Kc = np.array([[K[0, 0] * sc, 0, K[0, 2] * sc + sh[0]], [0, K[1, 1] * sc, K[1, 2] * sc + sh[1]], [0, 0, 1]])
        out[n] = dict(photo=meta[n]['file'], crop_xyxy=meta[n]['crop_xyxy'], yaw_deg=round(float(np.rad2deg(grid[k][0])), 1),
                      pitch_deg=round(float(np.rad2deg(grid[k][1])), 1), silhouette_iou=round(float(iou), 3),
                      extrinsics_world_to_cam_opencv=ex[k].cpu().numpy().round(6).tolist(),
                      intrinsics_crop_px=Kc.round(3).tolist(), crop_wh=[W, H])
        print(n, out[n]['yaw_deg'], out[n]['pitch_deg'], out[n]['silhouette_iou'], flush=True)
    (head / 'cameras.json').write_text(json.dumps(dict(frame='head raw frame (z up, nose -y, her left +x; landmarks.json)',
        method='silhouette grid search within +-40 deg of the labelled view, yaw 90-270/10 deg, pitch -23..69/11 deg, r and fov fixed, uniform 2D scale+shift; rough',
        cameras=out), indent=1))


if __name__ == '__main__':
    main()
