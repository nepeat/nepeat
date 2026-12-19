"""Build the local walk and a synchronised review beside the entry clip. No audio or uploads."""

import argparse
import subprocess
from pathlib import Path

import cv2
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / 'data/out/asset_v7'
RENDERS = HERE / 'renders'
RAW = ROOT.parent / 'emmanet/data/raw/protect/clips_other/front-entry'
SRC = RAW / '5544d4e4-2688-4665-81e8-a19767db4dfa.mp4'
START = 352
COUNT = 54


def camera():
    video = cv2.VideoCapture(str(SRC))
    assert abs(video.get(cv2.CAP_PROP_FPS) - 30) < 0.1
    video.set(cv2.CAP_PROP_POS_FRAMES, START)
    out = HERE / 'ref/crossing'
    out.mkdir(parents=True, exist_ok=True)
    for i in range(COUNT):
        ok, frame = video.read()
        assert ok
        x = 1269 + round(6.75 * i)
        y = 1048 + round(0.95 * i)
        crop = frame[y - 130 : y + 130, x - 208 : x + 208]
        assert crop.shape == (260, 416, 3)
        cv2.imwrite(str(out / f'{i:03d}.png'), crop)
    video.release()


def compare():
    # Keep source and render as independent panels. Match scale using interocular distance.
    photo = ROOT.parent / 'emmanet/data/raw/emma_pet/images/IMG_5805.jpg'
    with Image.open(photo) as ref, Image.open(RENDERS / 'emma_v7_face.png') as render:
        panel = Image.new('RGB', (1224, 671), '#212326')
        pen = ImageDraw.Draw(panel)
        for x, image, caption in [
            (8, ref.crop((85, 185, 697, 815)), 'gallery  /  img_5805'),
            (616, render, 'v7  /  front'),
        ]:
            panel.paste(image.resize((600, 618), Image.Resampling.LANCZOS), (x, 45))
            pen.text((x + 9, 9), caption, fill='#f5f2ec', font_size=21)
        panel.save(RENDERS / 'face_comparison.jpg', quality=96)
    panel = Image.new('RGB', (1052, 1360), '#212326')
    pen = ImageDraw.Draw(panel)
    pen.text((19, 10), 'front entry  /  cropped', font_size=20, fill='#f5f2ec')
    pen.text((543, 10), 'v7  /  approximate angle', font_size=20, fill='#f5f2ec')
    for row, i in enumerate((0, 8, 14, 22)):
        y = 46 + row * 328
        for k, folder in enumerate((HERE / 'ref/crossing', HERE / 'entry')):
            with Image.open(folder / f'{i:03d}.png') as src:
                x = 10 + 520 * k
                panel.paste(src.resize((512, 320), Image.Resampling.LANCZOS), (x, y))
                pen.rounded_rectangle((x + 8, y + 8, x + 68, y + 37), 5, fill='#212326')
                pen.text((x + 16, y + 10), f'{i if k else START + i:03d}', font_size=19, fill='white')
    panel.save(RENDERS / 'steps.jpg', quality=96)


def walks():
    built = (HERE / 'final/emma_v7.blend').stat().st_mtime_ns
    for i in range(COUNT):
        f = HERE / 'walk' / f'{i:03d}.png'
        assert f.stat().st_mtime_ns > built, f
        with Image.open(f) as im:
            assert im.size == (768, 480)
            im.verify()

    def sequence(path):
        return ['-framerate', '30', '-i', str(path / '%03d.png')]

    def encode(command, target):
        subprocess.run(
            [
                'ffmpeg',
                '-hide_banner',
                '-loglevel',
                'error',
                '-y',
                *command,
                '-an',
                '-pix_fmt',
                'yuv420p',
                '-c:v',
                'libx264',
                '-crf',
                '15',
                '-movflags',
                '+faststart',
                str(RENDERS / target),
            ],
            check=True,
        )

    render = sequence(HERE / 'walk')
    encode([*render, '-vf', 'loop=loop=2:size=54:start=0'], 'emma_v7_walk.mp4')
    # A real-time pass followed by the same frames at half speed. The right
    # front touchdown is aligned once, without retiming individual steps.
    compare = (
        '[0:v]scale=768:480:flags=lanczos,setsar=1,drawtext=text=entry:fontsize=22:x=18:y=16:fontcolor=white:box=1:boxcolor=black@0.48:boxborderw=7[ref];'
        '[1:v]setsar=1,drawtext=text=v7:fontsize=22:x=18:y=16:fontcolor=white[model];'
        '[ref][model]hstack=inputs=2:shortest=1,split[run][detail];'
        '[detail]setpts=2*PTS,fps=30[slow];[run][slow]concat=n=2:v=1:a=0,fps=30'
    )
    encode([*sequence(HERE / 'ref/crossing'), *render, '-filter_complex', compare], 'entry_vs_v7.mp4')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('--camera-only', action='store_true')
    args = ap.parse_args()
    camera()
    if not args.camera_only:
        compare()
        walks()
        (HERE / 'review.html').write_text(Path(__file__).with_suffix('.html').read_text())
