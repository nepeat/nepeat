"""Head-zoomed flat-shaded views of several candidate meshes side by side (screening for shape, before landmarks).

  env/run trellis python -m emma3d.head2.screen <out.jpg> --az 270 180 90 --pitch 5 mesh1.glb mesh2.glb ...
The head is taken as the front 45 % of the mesh along -y (generators make whole cats facing -y); the camera frames it.
"""
import argparse
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from emma3d.head2.review import load_mesh, look_at, render


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('out'); ap.add_argument('meshes', nargs='+')
    ap.add_argument('--az', type=float, nargs='+', default=[270, 225, 180, 90]); ap.add_argument('--pitch', type=float, default=5)
    ap.add_argument('--res', type=int, default=420); ap.add_argument('--frac', type=float, default=0.45)
    a = ap.parse_args(); font = ImageFont.load_default(size=16); res = a.res
    sheet = Image.new('RGB', (len(a.az) * res, len(a.meshes) * res), (20, 20, 20)); d = ImageDraw.Draw(sheet)
    for i, m in enumerate(a.meshes):
        V, F = load_mesh(m)
        y0, y1 = np.percentile(V[:, 1], [0.5, 99.5]); H = V[V[:, 1] < y0 + a.frac * (y1 - y0)]
        ctr = (H.min(0) + H.max(0)) / 2; rad = np.linalg.norm(H.max(0) - H.min(0)) / 2
        f = 0.5 * res / np.tan(np.deg2rad(15)); K = np.array([[f, 0, res / 2], [0, f, res / 2], [0, 0, 1]])
        for j, az in enumerate(a.az):
            Rm, t = look_at(az, a.pitch, ctr, rad / np.sin(np.deg2rad(15)) * 0.9)
            img, _ = render(V, F, K, Rm, t, res, res)
            sheet.paste(Image.fromarray((img * 255).astype(np.uint8)), (j * res, i * res))
            d.text((j * res + 4, i * res + 4), f'{Path(m).parent.name}  az {az:.0f}', fill=(255, 255, 0), font=font)
    sheet.save(a.out, quality=90)


if __name__ == '__main__':
    main()
