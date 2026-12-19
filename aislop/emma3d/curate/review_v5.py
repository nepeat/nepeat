"""Recreate local reference sheets and the v4/v5 comparison. Run under env/run base."""

import json
from collections import defaultdict
from pathlib import Path

import cv2
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT.parent / 'emmanet/data'
OUT = ROOT / 'data/out/asset_v5'
REF = OUT / 'ref'


def rows(path):
    with path.open() as stream:
        for line in stream:
            yield json.loads(line)


def sample():
    # Exclude the frames and whole-cat photos selected for v4. The cached
    # gallery is the local emma.pet mirror. Use the site index if present.
    used = {
        Path(r.get('source_frame', r.get('source_image'))).resolve()
        for name in ['photos', 'foodcam']
        for r in rows(ROOT / f'data/sets/{name}/index.jsonl')
    }
    site = REF / 'index.html'
    index = site.read_text() if site.exists() else None
    cameras = defaultdict(list)
    for name in ['emma_pet', 'protect']:
        for r in rows(DATA / f'manifests/curated_v2/{name}.jsonl'):
            p = DATA / r['path']
            m = r['meta']
            if r['label'] != 'emma' or not r['boxes'] or p.resolve() in used or m.get('ir') or m.get('kitten'):
                continue
            if name == 'emma_pet' and index and m['url'].split('emma.pet/')[-1] not in index:
                continue
            b = r['boxes'][0]['xyxy']
            area = (b[2] - b[0]) * (b[3] - b[1]) / (r['height'] * r['width'])
            cameras[m.get('camera', 'site')].append((r['path'], b, area, m.get('clip_id', p.stem)))
    for camera, candidates in cameras.items():
        name = camera.split()[0]
        unique = {}
        for r in sorted(candidates, key=lambda r: -r[2]):
            unique.setdefault(r[3], r)
        picks = list(unique.values())[: {'site': 80, 'tp-link': 32}.get(name, 16)]
        (REF / f'{name}_picks.json').write_text(json.dumps(picks, indent=1))
        for z in range(0, len(picks), 40):
            panel = Image.new('RGB', (235 * 8, 186 * ((min(len(picks) - z, 40) + 7) // 8)))
            for i, (p, b, *_) in enumerate(picks[z : z + 40]):
                with Image.open(DATA / p) as source:
                    im = source.crop(b)
                im.thumbnail((233, 170))
                x, y = i % 8 * 235, i // 8 * 186
                panel.paste(im, (x, y))
                label = f'{i + z} ' + (Path(p).stem[:22] if name == 'site' else '')
                ImageDraw.Draw(panel).text((x, y + 171), label, fill='white')
            panel.save(REF / f'{name}{z}.jpg', quality=90)


def gait():
    # Fixed crop through each sequence, so contacts can be read against the floor.
    windows = [
        ('ec54abf5', '', 118, 1, 370, 580),
        ('48b12f53', '_4', 545, 1, 1200, 390),
        ('792e300e', '_2', 495, 1, 1170, 330),
        ('f8391782', '', 120, 3, 1120, 1200),
    ]
    for key, suffix, first, step, x, y in windows:
        (path,) = (DATA / 'raw/protect').glob(f'clips*/*/{key}*-????????????{suffix}.mp4')
        cap = cv2.VideoCapture(str(path))
        print(key, cap.get(cv2.CAP_PROP_FPS))
        cap.set(cv2.CAP_PROP_POS_FRAMES, first)
        sheet = Image.new('RGB', (3 * 545, 8 * 166))
        for i in range(24):
            ok, frame = cap.read()
            if not ok:
                raise ValueError(f'Missing frame {first + i * step}')
            if key == 'f8391782' and i in (5, 7, 9, 11, 13):
                # Follow her across the mat. Keep a constant crop size across the sequence.
                cx = 1442 + 8 * (i - 5) * step
                roi = frame[1180:1430, cx - 235 : cx + 235]
                cv2.imwrite(str(REF / f'step_{i}.png'), roi)
            crop = frame[y : y + 415, x : x + 1362]
            im = Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))
            im.thumbnail((545, 166))
            ImageDraw.Draw(im).text((0, 0), str(first + i * step), fill='yellow')
            sheet.paste(im, (i % 3 * 545, i // 3 * 166))
            for _ in range(step - 1):
                cap.grab()
        cap.release()
        sheet.save(REF / f'{key}_contacts.jpg', quality=94)


def compare_walk():
    """Align the near forepaw landing, then advance both sequences by six frames per row."""
    sheet = Image.new('RGB', (964, 1330), '#20252b')
    pen = ImageDraw.Draw(sheet)
    for x, title in [(8, 'front entry  /  overhead'), (486, 'v5  /  side view')]:
        pen.text((x, 10), title, fill='white', font_size=17)
    for row in range(5):
        y = 40 + row * 258
        with Image.open(REF / f'step_{5 + row * 2}.png') as im:
            sheet.paste(im, (8, y))
        with Image.open(OUT / 'walk' / f'{(14 + row * 6) % 27:03d}.png') as im:
            sheet.paste(im.crop((35, 60, 693, 410)).resize((470, 250), Image.Resampling.LANCZOS), (486, y))
        pen.text((498, y + 8), f'+{row * 0.2:.1f} s', fill='white', font_size=15)
    sheet.save(OUT / 'renders/compare_walk.jpg', quality=96)


def compare():
    # Match eye spacing approximately. These are different cameras and poses.
    sheet = Image.new('RGB', (3 * 544, 566), '#20252b')
    for i, (name, path, box) in enumerate(
        [
            ('emma.pet  /  IMG_1003', DATA / 'raw/emma_pet/images/IMG_1003.JPG', (10, 43, 530, 563)),
            ('v4', OUT.parent / 'asset_v4/renders/emma_v4_front_portrait.png', (393, 232, 1293, 1132)),
            ('v5', OUT / 'renders/emma_v5_face.png', (158, 101, 758, 701)),
        ]
    ):
        with Image.open(path) as im:
            sheet.paste(im.crop(box).resize((528, 528), Image.Resampling.LANCZOS), (544 * i + 8, 30))
        ImageDraw.Draw(sheet).text((544 * i + 12, 8), name, fill='white', font_size=15)
    sheet.save(OUT / 'renders/compare.jpg', quality=96)


if __name__ == '__main__':
    REF.mkdir(parents=True, exist_ok=True)
    sample()
    gait()
    if (OUT / 'renders/emma_v5_face.png').exists():
        compare()
    if (OUT / 'walk/026.png').exists():
        compare_walk()
