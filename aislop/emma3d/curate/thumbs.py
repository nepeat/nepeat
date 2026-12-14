"""thumbs.py set_dir in.jsonl -> set_dir/thumbs/<id>.jpg (masked cat on grey, 256 px) and ctx/<id>.jpg (unmasked padded crop, 256 px)"""
import sys, json, os, numpy as np
from PIL import Image, ImageOps
sd, inp = sys.argv[1], sys.argv[2]
os.makedirs(sd+'/thumbs', exist_ok=True); os.makedirs(sd+'/ctx', exist_ok=True)
rows = {json.loads(l)['id']: json.loads(l) for l in open(inp)}
for l in open(sd+'/meta.jsonl'):
    m = json.loads(l); i = m['id']
    if os.path.exists(f'{sd}/thumbs/{i}.jpg'): continue
    im = ImageOps.exif_transpose(Image.open(rows[i]['path'])).convert('RGB').crop(m['crop'])
    mk = Image.open(f'{sd}/masks/{i}.png').convert('L')
    a = np.asarray(im, np.float32); k = np.asarray(mk, np.float32)[...,None]/255
    c = Image.fromarray((a*k + 110*(1-k)).astype(np.uint8))
    for img, d in ((c,'thumbs'), (im,'ctx')):
        t = img.copy(); t.thumbnail((256,256), Image.LANCZOS); t.save(f'{sd}/{d}/{i}.jpg', quality=88)
print('ok')
