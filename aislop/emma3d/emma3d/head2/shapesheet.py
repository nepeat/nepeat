"""Flat-shaded 8-azimuth sheet of a head mesh (shape only, no texture) for screening candidates.

  env/run trellis python -m emma3d.head2.shapesheet <mesh.glb> <out.jpg> [--pitch 10] [--res 480] [--center-from L.json]
Azimuths in the TRELLIS convention (180 = facing the camera, 90 = her left side, 270 = her right side, 0 = rear).
"""
import argparse, json
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from emma3d.head2.review import load_mesh, look_at, render


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('mesh'); ap.add_argument('out')
    ap.add_argument('--pitch', type=float, default=10); ap.add_argument('--res', type=int, default=480)
    ap.add_argument('--fov', type=float, default=30); ap.add_argument('--landmarks')
    a = ap.parse_args()
    L3 = None
    if a.landmarks:
        from emma3d.head2.review import load_lm
        L3 = load_lm(a.landmarks)
    V, F = load_mesh(a.mesh)
    lo, hi = V.min(0), V.max(0); ctr = (lo + hi) / 2; rad = np.linalg.norm(hi - lo) / 2
    f = 0.5 * a.res / np.tan(np.deg2rad(a.fov / 2)); K = np.array([[f, 0, a.res / 2], [0, f, a.res / 2], [0, 0, 1]])
    dist = rad / np.sin(np.deg2rad(a.fov / 2)) * 1.02
    font = ImageFont.load_default(size=18)
    sheet = Image.new('RGB', (4 * a.res, 2 * a.res), (20, 20, 20)); d = ImageDraw.Draw(sheet)
    for k, az in enumerate(range(0, 360, 45)):
        Rm, t = look_at(az, a.pitch, ctr, dist)
        img, _ = render(V, F, K, Rm, t, a.res, a.res)
        x, y = (k % 4) * a.res, (k // 4) * a.res
        sheet.paste(Image.fromarray((img * 255).astype(np.uint8)), (x, y)); d.text((x + 6, y + 4), f'az {az}', fill=(255, 255, 0), font=font)
        for n, p in (L3 or {}).items():
            pc = Rm @ p + t; u, v = K[0, 0] * pc[0] / pc[2] + K[0, 2] + x, K[1, 1] * pc[1] / pc[2] + K[1, 2] + y
            col = (255, 80, 80) if n.endswith('right') else (80, 160, 255) if n.endswith('left') else (80, 255, 80)
            d.ellipse([u - 4, v - 4, u + 4, v + 4], outline=col, width=2); d.text((u + 5, v - 6), n, fill=col, font=ImageFont.load_default(size=11))
    d.text((6, 2 * a.res - 24), Path(a.mesh).parent.name, fill=(255, 255, 0), font=font)
    sheet.save(a.out, quality=90)


if __name__ == '__main__':
    main()
