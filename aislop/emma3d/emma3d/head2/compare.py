"""Stitch review sheets of several candidates for one real view: photo, then each candidate's flat render with the photo
matte outline (cyan), then each candidate's outline (red) over the photo.

  env/run base python -m emma3d.head2.compare <out.jpg> <view> <review_dir> [<review_dir> ...] [--rows render,overlay]
"""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('out'); ap.add_argument('view'); ap.add_argument('dirs', nargs='+')
    ap.add_argument('--scale', type=float, default=1.0)
    a = ap.parse_args(); font = ImageFont.load_default(size=24)
    sheets = [Image.open(Path(d) / f'{a.view}.jpg') for d in a.dirs]
    W = (sheets[0].size[0] - 20) // 3; H = sheets[0].size[1] - 40
    n = len(sheets); out = Image.new('RGB', (W * (n + 1) + 10 * n, 2 * H + 90), (25, 25, 25)); d = ImageDraw.Draw(out)
    out.paste(sheets[0].crop((0, 40, W, 40 + H)), (0, 40)); d.text((6, 8), f'{a.view}: photo', fill=(255, 255, 0), font=font)
    for i, (s, dd) in enumerate(zip(sheets, a.dirs)):
        x = (i + 1) * (W + 10)
        out.paste(s.crop((W + 10, 40, 2 * W + 10, 40 + H)), (x, 40))
        out.paste(s.crop((2 * W + 20, 40, 3 * W + 20, 40 + H)), (x, H + 80))
        d.text((x + 6, 8), Path(dd).name, fill=(255, 255, 0), font=font)
    if a.scale != 1: out = out.resize((int(out.size[0] * a.scale), int(out.size[1] * a.scale)), Image.LANCZOS)
    out.save(a.out, quality=90)


if __name__ == '__main__':
    main()
