"""Soft-alpha re-cut of curated views: ViTMatte with a trimap grown from the binary SAM mask.

The SAM masks are binary and trim fur tips and the tail plume; generators then see a slimmer cat. This re-mattes the
source frame crop, then writes a 1024^2 tile the way TRELLIS composites its inputs: RGB premultiplied by the soft alpha
on black. The tile's own alpha is the matte thresholded at 0.03, so ReconViaGen's hard alpha>0.8 cut (and TRELLIS'
alpha-bbox crop) keep the wisps instead of dropping them.

  env/run trellis python -m emma3d.gen.matte --set standing --out data/sets/gen_soft/standing
"""
import argparse, json
from pathlib import Path
import numpy as np, cv2, torch
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
MODEL = 'hustvl/vitmatte-small-composition-1k'   # Apache-2.0, safetensors


def load_row(source_id):
    for pool in ('foodcam', 'photos'):
        for line in (ROOT / f'data/sets/{pool}/index.jsonl').read_text().splitlines():
            r = json.loads(line)
            if r['id'] == source_id: return pool, r
    raise KeyError(source_id)


def matte(proc, model, rgb, mask, grow, shrink):
    k = lambda n: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * n + 1, 2 * n + 1))
    fg = cv2.erode(mask, k(shrink)); unk = cv2.dilate(mask, k(grow))
    tri = np.zeros_like(mask); tri[unk > 0] = 128; tri[fg > 0] = 255
    inp = proc(images=Image.fromarray(rgb), trimaps=Image.fromarray(tri), return_tensors='pt').to('cuda')
    with torch.no_grad(), torch.autocast('cuda', dtype=torch.float16):
        a = model(**inp).alphas[0, 0].float().cpu().numpy()
    a = a[:rgb.shape[0], :rgb.shape[1]]
    a[tri == 255] = 1; a[tri == 0] = 0
    return a, tri


def tile(rgb, a, size=1024, margin=0.08):
    ys, xs = np.nonzero(a > 0.03)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    rgb, a = rgb[y0:y1, x0:x1].astype(np.float32) / 255, a[y0:y1, x0:x1]
    s = size * (1 - 2 * margin) / max(y1 - y0, x1 - x0)
    w, h = max(1, round((x1 - x0) * s)), max(1, round((y1 - y0) * s))
    rgb = cv2.resize(rgb, (w, h), interpolation=cv2.INTER_AREA); a = cv2.resize(a, (w, h), interpolation=cv2.INTER_AREA)
    out = np.zeros((size, size, 4), np.float32); oy, ox = (size - h) // 2, (size - w) // 2
    out[oy:oy + h, ox:ox + w, :3] = rgb * a[..., None]          # premultiplied on black, like TRELLIS
    out[oy:oy + h, ox:ox + w, 3] = (a > 0.03).astype(np.float32)
    return Image.fromarray((out * 255 + 0.5).astype(np.uint8), 'RGBA')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--set', required=True, help='hero set name in data/sets/hero/hero_meta.json, or "ids" with --ids')
    ap.add_argument('--ids', nargs='*', default=[], help='pool ids (view:id) when --set ids')
    ap.add_argument('--out', required=True)
    ap.add_argument('--work', type=int, default=1024, help='long side of the crop given to ViTMatte')
    ap.add_argument('--grow', type=float, default=0.03, help='unknown band outside the mask, fraction of mask long side')
    ap.add_argument('--shrink', type=float, default=0.01)
    a = ap.parse_args()
    from transformers import VitMatteImageProcessor, VitMatteForImageMatting
    proc = VitMatteImageProcessor.from_pretrained(MODEL)
    model = VitMatteForImageMatting.from_pretrained(MODEL, use_safetensors=True).cuda().eval()
    if a.set == 'ids':
        views = {v: i for v, i in (x.split(':', 1) for x in a.ids)}
    else:
        views = {k: v['source_id'] for k, v in json.loads((ROOT / 'data/sets/hero/hero_meta.json').read_text())[a.set]['views'].items()}
    out = Path(a.out); (out / 'alpha').mkdir(parents=True, exist_ok=True)
    log = {}
    for view, sid in views.items():
        pool, r = load_row(sid)
        src = cv2.cvtColor(cv2.imread(r.get('source_frame') or r['source_image']), cv2.COLOR_BGR2RGB)
        x0, y0, x1, y1 = [int(round(c)) for c in r['crop_xyxy']]
        crop = src[y0:y1, x0:x1]
        m = np.array(Image.open(ROOT / f'data/sets/{pool}' / r['mask']).convert('L'))
        if m.shape != crop.shape[:2]:    # mask stored full-frame
            m = m[y0:y1, x0:x1] if m.shape == src.shape[:2] else cv2.resize(m, crop.shape[1::-1], interpolation=cv2.INTER_NEAREST)
        m = (m > 127).astype(np.uint8) * 255
        s = min(1.0, a.work / max(crop.shape[:2]))
        if s < 1:
            crop = cv2.resize(crop, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
            m = (cv2.resize(m, crop.shape[1::-1], interpolation=cv2.INTER_LINEAR) > 127).astype(np.uint8) * 255
        ys, xs = np.nonzero(m); L = max(ys.ptp(), xs.ptp())
        alpha, tri = matte(proc, model, crop, m, max(3, int(a.grow * L)), max(2, int(a.shrink * L)))
        tile(crop, alpha).save(out / f'{view}.png')
        Image.fromarray((alpha * 255).astype(np.uint8)).save(out / 'alpha' / f'{view}.png')
        log[view] = dict(source_id=sid, pool=pool, area_sam=int((m > 0).sum()), area_soft=float(alpha.sum()),
                         gain=round(float(alpha.sum()) / max(1, int((m > 0).sum())), 3))
    (out / 'matte.json').write_text(json.dumps(dict(model=MODEL, grow=a.grow, shrink=a.shrink, views=log), indent=1))
    print(json.dumps(log))


if __name__ == '__main__':
    main()
