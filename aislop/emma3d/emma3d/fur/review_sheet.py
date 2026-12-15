"""Side-by-side review sheets: a real photo crop beside a render from a matching camera (base venv).

  env/run base python emma3d/fur/review_sheet.py spec.json out_dir
spec: [{"name", "real": {"id": <photo index id>, "box": [x0, y0, x1, y1]}, "render": <png>, "render_box": [..]?, "title"}]
Both panels are scaled to the same height (>= 1000 px) and padded to >= 800 px wide; photos stay on this machine.
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
H = 1000


def font(sz):
    try:
        return ImageFont.truetype('DejaVuSans.ttf', sz)
    except Exception:
        return ImageFont.load_default()


def panel(im, label):
    s = H / im.size[1]
    im = im.resize((max(1, round(im.size[0] * s)), H), Image.LANCZOS)
    if im.size[0] < 800:
        bg = Image.new('RGB', (800, H), (40, 40, 40)); bg.paste(im, ((800 - im.size[0]) // 2, 0)); im = bg
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, im.size[0], 34], fill=(0, 0, 0))
    d.text((8, 6), label, fill=(255, 255, 255), font=font(20))
    return im


def main():
    spec = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    idx = {json.loads(l)['id']: json.loads(l) for l in open(ROOT / 'data/sets/photos/index.jsonl')}
    for s in spec:
        r = idx[s['real']['id']]
        a = Image.open(r['source_image']).convert('RGB').crop(tuple(s['real']['box']))
        b = Image.open(ROOT / s['render']).convert('RGB')
        if s.get('render_box'):
            b = b.crop(tuple(s['render_box']))
        pa = panel(a, f"real: {s['real']['id']}  {tuple(s['real']['box'])}  ({a.size[0]}x{a.size[1]} px source)")
        pb = panel(b, f"model v4: {s.get('title', s['name'])}")
        sheet = Image.new('RGB', (pa.size[0] + pb.size[0] + 10, H), (255, 255, 255))
        sheet.paste(pa, (0, 0)); sheet.paste(pb, (pa.size[0] + 10, 0))
        sheet.save(out / f"{s['name']}.jpg", quality=92)
        print(out / f"{s['name']}.jpg", sheet.size)


if __name__ == '__main__':
    main()
