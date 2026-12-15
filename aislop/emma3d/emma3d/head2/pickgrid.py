"""Gridded, head-zoomed copies of a run's splat az renders, for reading landmark pixels by eye (emma3d.head.landmarks
takes (az, x, y) in the 512 px render). Crops to the head: the front 45 % of the asset along -y, projected per view.

  env/run base python -m emma3d.head2.pickgrid <run dir> <out.jpg> [az ...]
"""
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from emma3d.head.landmarks import load_gs, project


def main():
    run, out = Path(sys.argv[1]), sys.argv[2]
    azs = [int(a) for a in sys.argv[3:]] or [180, 90, 270, 135, 225]
    xyz, op = load_gs(run / 'splat.ply'); xyz = xyz[op > 0.3]
    y0, y1 = np.percentile(xyz[:, 1], [0.5, 99.5]); head = xyz[xyz[:, 1] < y0 + 0.45 * (y1 - y0)]
    font = ImageFont.load_default(size=13); S = 3; tiles = []
    for az in azs:
        im = Image.open(run / 'az' / f'splat_{az:03d}.png').convert('RGB')
        uv, _ = project(head, az)
        x0, ya = np.clip(uv.min(0) - 12, 0, 511).astype(int); x1, yb = np.clip(uv.max(0) + 12, 0, 511).astype(int)
        c = im.crop((x0, ya, x1, yb)).resize(((x1 - x0) * S, (yb - ya) * S), Image.LANCZOS); d = ImageDraw.Draw(c)
        for x in range((x0 // 8 + 1) * 8, x1, 8):
            X = (x - x0) * S; big = x % 32 == 0
            d.line([(X, 0), (X, c.size[1])], fill=(255, 0, 0) if big else (0, 120, 255), width=1)
            if big: d.text((X + 2, 2), str(x), fill=(255, 255, 0), font=font)
        for y in range((ya // 8 + 1) * 8, yb, 8):
            Y = (y - ya) * S; big = y % 32 == 0
            d.line([(0, Y), (c.size[0], Y)], fill=(255, 0, 0) if big else (0, 120, 255), width=1)
            if big: d.text((2, Y + 2), str(y), fill=(255, 255, 0), font=font)
        d.text((4, c.size[1] - 18), f'az {az}', fill=(0, 255, 0), font=font); tiles.append(c)
    W = sum(t.size[0] for t in tiles[:3]) + 20; H = max(t.size[1] for t in tiles[:3]) + max([t.size[1] for t in tiles[3:]] + [0]) + 10
    sheet = Image.new('RGB', (max(W, sum(t.size[0] for t in tiles[3:]) + 20), H), (30, 30, 30)); x = 0
    for t in tiles[:3]: sheet.paste(t, (x, 0)); x += t.size[0] + 10
    x = 0; yo = max(t.size[1] for t in tiles[:3]) + 10
    for t in tiles[3:]: sheet.paste(t, (x, yo)); x += t.size[0] + 10
    sheet.save(out, quality=92)


if __name__ == '__main__':
    main()
