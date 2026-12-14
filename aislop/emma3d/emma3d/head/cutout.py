"""Head + neck + ruff cut-outs from full-resolution gallery originals.

Each pick is (photo, crop box as fractions of the EXIF-rotated image) chosen by eye on gridded contact sheets. The crop is
matted with BiRefNet (rembg's 'birefnet-general' ONNX session, CPU), the matte multiplies the crop, and the result is
centred on a 1024^2 tile premultiplied on black (TRELLIS' own compositing), alpha thresholded at 0.03 so ReconViaGen's
hard alpha>0.8 cut keeps the soft fur. The neck ends where the crop box ends (a straight cut at the shoulders).

  env/run trellis python -m emma3d.head.cutout --out data/sets/head/v1
"""
import argparse, json
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps

RAW = Path('/home/erin/nepeat/aislop/emmanet/data/raw/emma_pet/images')   # read-only originals
# picks files (emma3d/head/picks_v*.json): name -> {file, box: [x0, y0, x1, y1] as fractions, view}


def load_picks(path):
    return json.loads(Path(path).read_text())


def tile(rgb, a, size=1024, margin=0.06):
    ys, xs = np.nonzero(a > 0.03)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    rgb, a = rgb[y0:y1, x0:x1].astype(np.float32) / 255, a[y0:y1, x0:x1]
    s = size * (1 - 2 * margin) / max(y1 - y0, x1 - x0)
    w, h = max(1, round((x1 - x0) * s)), max(1, round((y1 - y0) * s))
    im = Image.fromarray((rgb * 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)
    al = Image.fromarray((a * 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)
    rgb, a = np.asarray(im, np.float32) / 255, np.asarray(al, np.float32) / 255
    out = np.zeros((size, size, 4), np.float32); oy, ox = (size - h) // 2, (size - w) // 2
    out[oy:oy + h, ox:ox + w, :3] = rgb * a[..., None]
    out[oy:oy + h, ox:ox + w, 3] = (a > 0.03)
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8), 'RGBA')


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--picks', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--only', nargs='*', help='names to (re)do; onnxruntime CPU memory grows per new image size, so')
    a = ap.parse_args()                                                  # the caller runs one process per image
    from rembg import new_session, remove
    sess = new_session('birefnet-general')
    out = Path(a.out); (out / 'alpha').mkdir(parents=True, exist_ok=True); (out / 'crop').mkdir(exist_ok=True)
    jf = out / 'cutouts.json'
    meta = json.loads(jf.read_text())['picks'] if jf.exists() else {}
    for name, p in load_picks(a.picks).items():
        if a.only and name not in a.only: continue
        im = ImageOps.exif_transpose(Image.open(RAW / p['file'])).convert('RGB'); W, H = im.size
        box = [round(p['box'][0] * W), round(p['box'][1] * H), round(p['box'][2] * W), round(p['box'][3] * H)]
        crop = im.crop(box)
        alpha = np.asarray(remove(crop, session=sess, only_mask=True), np.float32) / 255
        rgb = np.asarray(crop)
        tile(rgb, alpha).save(out / f'{name}.png')
        crop.save(out / 'crop' / f'{name}.jpg', quality=95)
        Image.fromarray((alpha * 255).astype(np.uint8)).save(out / 'alpha' / f'{name}.png')
        meta[name] = dict(file=str(RAW / p['file']), image_wh=[W, H], crop_xyxy=box, view=p.get('view', ''),
                          crop_px=[box[2] - box[0], box[3] - box[1]])
        print(name, box, flush=True)
    jf.write_text(json.dumps(dict(matte='rembg birefnet-general', picks=meta), indent=1))


if __name__ == '__main__':
    main()
