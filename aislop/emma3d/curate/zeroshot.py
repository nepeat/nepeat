"""zeroshot.py set_dir out.json : CLIP DFN5B ViT-H-14 zero-shot posture/framing on masked crops"""
import sys, json, numpy as np, torch, open_clip
sd, out = sys.argv[1], sys.argv[2]
P = {'lying-side': ['a photo of a cat lying on its side', 'a cat stretched out lying on its side'],
     'lying-belly-up': ['a cat lying on its back with its belly up', 'a cat rolling on its back'],
     'lying-sphinx': ['a cat lying on its belly with its head up', 'a cat lying down like a sphinx'],
     'curled': ['a cat curled up in a ball sleeping'],
     'loaf': ['a cat sitting in a loaf position with paws tucked under'],
     'sitting-upright': ['a cat sitting upright', 'a cat sitting up on its haunches'],
     'standing': ['a cat standing on four legs'],
     'walking': ['a cat walking', 'a cat in mid stride'],
     'face-closeup': ['a close-up photo of a cat face', 'a cat head portrait'],
     'eating': ['a cat eating from a bowl with its head down'],
     'stretching': ['a cat stretching']}
m, _, _ = open_clip.create_model_and_transforms('hf-hub:apple/DFN5B-CLIP-ViT-H-14'); m = m.cuda().eval().half()
tok = open_clip.get_tokenizer('hf-hub:apple/DFN5B-CLIP-ViT-H-14')
with torch.no_grad():
    T = []
    for k, ps in P.items():
        e = torch.nn.functional.normalize(m.encode_text(tok(ps).cuda()).float(), dim=-1).mean(0)
        T.append(torch.nn.functional.normalize(e, dim=0))
    T = torch.stack(T).cpu().numpy()
z = np.load(sd+'/feats.npz'); X = z['clip']
lg = 100 * X @ T.T; p = np.exp(lg - lg.max(1, keepdims=True)); p /= p.sum(1, keepdims=True)
keys = list(P)
json.dump({i: {k: round(float(v), 3) for k, v in zip(keys, row)} for i, row in zip(z['ids'], p)}, open(out, 'w'))
print('ok')
