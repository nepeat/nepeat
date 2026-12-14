"""hero.py picks.json out_dir : 1024x1024 RGBA, cat centred, same mask height across a set (fit-checked), premultiplied Lanczos"""
import sys, json, os, numpy as np
from PIL import Image
picks, od = json.load(open(sys.argv[1])), sys.argv[2]
N, FIT = 1024, 0.86
meta = {}
for setname, views in picks.items():
    os.makedirs(f'{od}/{setname}', exist_ok=True)
    ims = {}
    for v, p in views.items():
        im = np.asarray(Image.open(p['cutout']).convert('RGBA')).astype(np.float32)
        a = im[..., 3] > 127
        ys, xs = np.nonzero(a)
        ims[v] = (im[ys.min():ys.max()+1, xs.min():xs.max()+1], p)
    # common target height so the widest/tallest one still fits
    H = min(FIT * N * im.shape[0] / max(im.shape[0], im.shape[1]) for im, _ in ims.values())
    meta[setname] = {'mask_height_px': round(H), 'views': {}}
    for v, (im, p) in ims.items():
        s = H / im.shape[0]
        h, w = max(1, round(im.shape[0]*s)), max(1, round(im.shape[1]*s))
        a = im[..., 3:4] / 255
        pre = np.concatenate([im[..., :3]*a, im[..., 3:4]], -1)
        chans = [np.asarray(Image.fromarray(pre[..., c].astype(np.float32), 'F').resize((w, h), Image.LANCZOS)) for c in range(4)]
        out = np.stack(chans, -1); al = np.clip(out[..., 3], 0, 255)
        rgb = np.where(al[..., None] > 0.5, out[..., :3] / np.maximum(al[..., None]/255, 1e-3), 0)
        tile = np.zeros((N, N, 4), np.uint8)
        y0, x0 = (N - h)//2, (N - w)//2
        tile[y0:y0+h, x0:x0+w, :3] = np.clip(rgb, 0, 255).astype(np.uint8)
        tile[y0:y0+h, x0:x0+w, 3] = al.astype(np.uint8)
        Image.fromarray(tile, 'RGBA').save(f'{od}/{setname}/{v}.png')
        meta[setname]['views'][v] = {'file': f'{setname}/{v}.png', 'scale': round(s, 4), 'size_in_tile_wh': [w, h], 'upscaled': s > 1, **p['info']}
json.dump(meta, open(f'{od}/hero_meta.json', 'w'), indent=1)
print(json.dumps({k: m['mask_height_px'] for k, m in meta.items()}))
