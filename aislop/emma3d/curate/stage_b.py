"""stage_b.py set_dir in.jsonl : DINOv2 patch tokens -> 4x4 pooled grid over the cat (orig + flipped) -> set_dir/grid.npz"""
import sys, json, numpy as np, torch
from PIL import Image, ImageOps
import timm
sd, inp = sys.argv[1], sys.argv[2]
rows = {json.loads(l)['id']: json.loads(l) for l in open(inp)}
dev='cuda'
m = timm.create_model('vit_base_patch14_dinov2.lvd142m', pretrained=True, num_classes=0, img_size=448).to(dev).eval().half()
MEAN = torch.tensor([0.485,0.456,0.406]).view(3,1,1); STD = torch.tensor([0.229,0.224,0.225]).view(3,1,1)
def prep(rgb, mk, S=448):
    ys, xs = np.nonzero(mk); y0,y1,x0,x1 = ys.min(), ys.max()+1, xs.min(), xs.max()+1
    c = rgb[y0:y1,x0:x1].astype(np.float32); k = mk[y0:y1,x0:x1].astype(np.float32)
    h,w = k.shape; s = max(h,w)
    C = np.full((s,s,3),127,np.float32); K = np.zeros((s,s),np.float32)
    oy, ox = (s-h)//2, (s-w)//2
    C[oy:oy+h, ox:ox+w] = c*k[...,None] + 127*(1-k[...,None]); K[oy:oy+h, ox:ox+w] = k
    C = np.asarray(Image.fromarray(C.astype(np.uint8)).resize((S,S), Image.BICUBIC), np.float32)
    K = np.asarray(Image.fromarray((K*255).astype(np.uint8)).resize((S//14,S//14), Image.BILINEAR), np.float32)/255
    return C, K
ids, G, GF = [], [], []
for l in open(sd+'/meta.jsonl'):
    mt = json.loads(l); i = mt['id']
    im = np.asarray(ImageOps.exif_transpose(Image.open(rows[i]['path'])).convert('RGB').crop(mt['crop']))
    mk = np.asarray(Image.open(f'{sd}/masks/{i}.png')) > 127
    C, K = prep(im, mk)
    out = []
    for flip in (False, True):
        c, k = (C[:, ::-1].copy(), K[:, ::-1].copy()) if flip else (C, K)
        t = ((torch.from_numpy(c).permute(2,0,1)/255 - MEAN)/STD)[None].to(dev).half()
        with torch.no_grad():
            tok = m.forward_features(t)[0, m.num_prefix_tokens:].float().cpu().numpy()   # 1024 x 768
        n = int(np.sqrt(tok.shape[0])); tok = tok.reshape(n, n, -1)
        g = np.zeros((4,4,tok.shape[-1]), np.float32)
        for a in range(4):
            for b in range(4):
                ww = k[a*n//4:(a+1)*n//4, b*n//4:(b+1)*n//4]
                tt = tok[a*n//4:(a+1)*n//4, b*n//4:(b+1)*n//4]
                g[a,b] = (tt*ww[...,None]).sum((0,1)) / (ww.sum()+1e-3)
        out.append(g)
    ids.append(i); G.append(out[0]); GF.append(out[1])
np.savez(sd+'/grid.npz', ids=np.array(ids), grid=np.stack(G).astype(np.float16), grid_flip=np.stack(GF).astype(np.float16))
print('done', len(ids))
