"""export_set.py rows.json : write RGBA cut-out + binary mask per row.
row: id, src (image path), sam_crop [x0,y0,x1,y1], mask (png over sam_crop), out_crop [x0,y0,x1,y1] (frame coords), cutout, maskout"""
import sys, json, os, numpy as np
from PIL import Image, ImageOps
rows = json.load(open(sys.argv[1]))
for r in rows:
    im = ImageOps.exif_transpose(Image.open(r['src'])).convert('RGB'); W, H = im.size
    full = np.zeros((H, W), np.uint8)
    sx0, sy0, sx1, sy1 = r['sam_crop']
    mk = np.asarray(Image.open(r['mask']).convert('L'))
    full[sy0:sy0+mk.shape[0], sx0:sx0+mk.shape[1]] = (mk > 127) * 255
    x0, y0, x1, y1 = r['out_crop']
    rgb = np.asarray(im)[y0:y1, x0:x1]; a = full[y0:y1, x0:x1]
    os.makedirs(os.path.dirname(r['cutout']), exist_ok=True); os.makedirs(os.path.dirname(r['maskout']), exist_ok=True)
    Image.fromarray(np.dstack([rgb, a])).save(r['cutout'], optimize=False, compress_level=6)
    Image.fromarray(a).save(r['maskout'])
print('ok', len(rows))
