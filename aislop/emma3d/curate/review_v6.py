"""Matched profile and 30 fps comparisons of the packed v5 and v6 assets. Run under env/run base."""

import argparse
import subprocess
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / 'data/out'
HERE = OUT / 'asset_v6'
RENDERS = HERE / 'renders'


def profiles():
    # Same camera, focal length, resolution, and first idle frame on both models.
    panel = Image.new('RGB', (1512, 978), '#20252b')
    pen = ImageDraw.Draw(panel)
    for i, version in enumerate(['v5', 'v6']):
        x = 8 + 752 * i
        pen.text((x + 16, 10), f'emma   /   {version}', fill='white', font_size=20)
        for j, view in enumerate(['right', 'side']):
            file = OUT / f'asset_{version}/renders/emma_{version}_{view}.png'
            with Image.open(file) as img:
                assert img.size == (912, 638)
                panel.paste(img.crop((48, 88, 792, 548) if j == 0 else (120, 88, 864, 548)), (x, 42 + 468 * j))
    panel.save(RENDERS / 'compare.jpg', quality=96)


def walks():
    # Only package complete renders of this build. Do not mix draft frames with the final take.
    built = (HERE / 'final/emma_v6.blend').stat().st_mtime_ns
    for i in range(81):
        file = HERE / 'walk' / f'{i:03d}.png'
        if not file.exists() or file.stat().st_mtime_ns < built:
            raise ValueError(f'Render frame {i} from emma_v6.blend first')
        with Image.open(file) as im:
            assert im.size == (704, 456)
            im.verify()

    ffmpeg = ['ffmpeg', '-v', 'error', '-y']
    encode = ['-frames:v', '162', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '15', '-movflags', '+faststart']

    def sequence(v):
        return ['-framerate', '30', '-i', str(OUT / f'asset_{v}/walk/%03d.png')]

    repeat = 'loop=loop=1:size=81:start=0'
    subprocess.run(
        ffmpeg + sequence('v6') + ['-vf', repeat] + encode + [str(RENDERS / 'emma_v6_walk.mp4')], check=True
    )
    # Synchronise by footfall frame. No time warping or interpolation.
    split = (
        '[0:v]loop=loop=5:size=27:start=0,scale=704:456,setsar=1,'
        'drawtext=text=v5:fontcolor=white:x=24:y=20:fontsize=22[old];'
        f'[1:v]{repeat},setsar=1,drawtext=text=v6:fontcolor=white:x=24:y=20:fontsize=22[new];'
        '[old][new]hstack=inputs=2:shortest=1'
    )
    subprocess.run(
        ffmpeg
        + sequence('v5')
        + sequence('v6')
        + ['-filter_complex', split]
        + encode
        + [str(RENDERS / 'compare_walk.mp4')],
        check=True,
    )


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--stills-only', action='store_true')
    args = parser.parse_args()
    profiles()
    if not args.stills_only:
        walks()
