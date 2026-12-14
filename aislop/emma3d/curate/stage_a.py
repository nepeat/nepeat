"""Stage A: SAM 3.1 box-prompt masks + quality metrics + DINOv2/CLIP features for a list of cat boxes.
usage: stage_a.py in.jsonl outdir   (in rows: id, path, box[x0,y0,x1,y1])
writes outdir/masks/<id>.png (mask over the padded crop), outdir/meta.jsonl, outdir/feats.npz"""
import sys, json, os, numpy as np, torch, cv2
from PIL import Image, ImageOps
from scipy import ndimage as ndi
from ultralytics import SAM
import timm, open_clip

inp, out = sys.argv[1], sys.argv[2]
os.makedirs(out+'/masks', exist_ok=True)
rows = [json.loads(l) for l in open(inp)]
done = set()
if os.path.exists(out+'/meta.jsonl'):
    done = {json.loads(l)['id'] for l in open(out+'/meta.jsonl')}
sam = SAM('/home/erin/nepeat/aislop/emmanet/data/weights/sam3.1_multiplex.pt')
dev = 'cuda'
dino = timm.create_model('vit_base_patch14_dinov2.lvd142m', pretrained=True, num_classes=0, img_size=224).to(dev).eval().half()
clip, _, clip_pre = open_clip.create_model_and_transforms('hf-hub:apple/DFN5B-CLIP-ViT-H-14')
clip = clip.to(dev).eval().half()
MEAN = torch.tensor([0.485,0.456,0.406]).view(3,1,1); STD = torch.tensor([0.229,0.224,0.225]).view(3,1,1)

def clean(mk):
    lab, n = ndi.label(mk)
    if n == 0: return mk
    sizes = ndi.sum(mk, lab, range(1, n+1))
    keep = [i+1 for i,s in enumerate(sizes) if s >= 0.05*sizes.max()]
    mk = np.isin(lab, keep)
    return ndi.binary_fill_holes(mk)

def square_on_grey(rgb, mk, size):
    ys, xs = np.nonzero(mk)
    y0,y1,x0,x1 = ys.min(), ys.max()+1, xs.min(), xs.max()+1
    c = rgb[y0:y1, x0:x1].astype(np.float32); m = mk[y0:y1, x0:x1, None]
    c = c*m + 127*(1-m)
    h,w = c.shape[:2]; s = int(max(h,w)*1.08)
    canvas = np.full((s,s,3), 127, np.float32)
    canvas[(s-h)//2:(s-h)//2+h, (s-w)//2:(s-w)//2+w] = c
    return Image.fromarray(canvas.astype(np.uint8)).resize((size,size), Image.BICUBIC)

metaf = open(out+'/meta.jsonl', 'a')
feats = {}
if os.path.exists(out+'/feats.npz'):
    z = np.load(out+'/feats.npz'); feats = {k: z[k] for k in z.files}
F = {k: dict(zip(feats.get('ids', []), feats.get(k, []))) for k in ('dino','dino_flip','clip','clip_flip')}
done = set(F['dino'])
if os.path.exists(out+'/meta.jsonl'):
    keep = [l for l in open(out+'/meta.jsonl') if json.loads(l)['id'] in done]
    open(out+'/meta.jsonl','w').writelines(keep)
for n, r in enumerate(rows):
    if r['id'] in done: continue
    im = ImageOps.exif_transpose(Image.open(r['path'])).convert('RGB'); W,H = im.size
    x0,y0,x1,y1 = r['box']; pw,ph = (x1-x0)*0.15, (y1-y0)*0.15
    cx0,cy0,cx1,cy1 = int(max(0,x0-pw)),int(max(0,y0-ph)),int(min(W,x1+pw)),int(min(H,y1+ph))
    crop = np.asarray(im.crop((cx0,cy0,cx1,cy1)))
    res = sam(crop[:,:,::-1].copy(), bboxes=[[x0-cx0,y0-cy0,x1-cx0,y1-cy0]], verbose=False)
    if res[0].masks is None or len(res[0].masks.data) == 0:
        print('nomask', r['id'], flush=True); continue
    mk = clean(res[0].masks.data[0].cpu().numpy() > 0.5)
    if mk.sum() < 100:
        print('empty', r['id'], flush=True); continue
    Image.fromarray(mk.astype(np.uint8)*255).save(f"{out}/masks/{r['id']}.png")
    ys, xs = np.nonzero(mk)
    mb = [int(xs.min()+cx0), int(ys.min()+cy0), int(xs.max()+cx0+1), int(ys.max()+cy0+1)]
    e = 3
    clipped = [mb[0] <= e, mb[1] <= e, mb[2] >= W-e, mb[3] >= H-e]
    g = cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY).astype(np.float32)
    inner = ndi.binary_erosion(mk, iterations=max(3, int(0.02*max(mk.shape))))
    if inner.sum() < 50: inner = mk
    lap = cv2.Laplacian(g, cv2.CV_32F, ksize=3)
    sharp = float(lap[inner].var())
    # scale-free sharpness: same measure after resizing the cat to a 512 px long side
    s = 512/max(mb[2]-mb[0], mb[3]-mb[1])
    g2 = cv2.resize(g[ys.min():ys.max()+1, xs.min():xs.max()+1], None, fx=s, fy=s, interpolation=cv2.INTER_AREA)
    i2 = cv2.resize(inner[ys.min():ys.max()+1, xs.min():xs.max()+1].astype(np.uint8), (g2.shape[1], g2.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
    sharp512 = float(cv2.Laplacian(g2, cv2.CV_32F, ksize=3)[i2].var()) if i2.sum() > 50 else 0.0
    lum = g[mk]
    full = np.asarray(im.resize((256, int(256*H/W))), np.float32)
    rgbm = crop[mk].reshape(-1,3).mean(0)
    meta = dict(id=r['id'], W=W, H=H, crop=[cx0,cy0,cx1,cy1], mask_box=mb, mask_area=int(mk.sum()),
                clipped=any(clipped), clipped_sides=clipped, sharp=sharp, sharp512=sharp512,
                lum_mean=float(lum.mean()), lum_hi=float((lum>245).mean()), lum_lo=float((lum<12).mean()),
                frame_rgb=full.reshape(-1,3).mean(0).round(2).tolist(), cat_rgb=rgbm.round(2).tolist())
    metaf.write(json.dumps(meta)+'\n'); metaf.flush()
    a = square_on_grey(crop, mk, 224); b = a.transpose(Image.FLIP_LEFT_RIGHT)
    with torch.no_grad():
        t = torch.stack([(torch.from_numpy(np.asarray(x)).permute(2,0,1).float()/255 - MEAN)/STD for x in (a,b)]).to(dev).half()
        d = torch.nn.functional.normalize(dino(t).float(), dim=-1).cpu().numpy()
        t2 = torch.stack([clip_pre(x) for x in (a,b)]).to(dev).half()
        c = torch.nn.functional.normalize(clip.encode_image(t2).float(), dim=-1).cpu().numpy()
    F['dino'][r['id']], F['dino_flip'][r['id']], F['clip'][r['id']], F['clip_flip'][r['id']] = d[0], d[1], c[0], c[1]
    if n % 50 == 0:
        print(n, len(rows), flush=True)
        ids = list(F['dino']); np.savez(out+'/feats.npz', ids=np.array(ids), **{k: np.stack([F[k][i] for i in ids]) for k in F})
ids = list(F['dino']); np.savez(out+'/feats.npz', ids=np.array(ids), **{k: np.stack([F[k][i] for i in ids]) for k in F})
print('done', len(ids))
