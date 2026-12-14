"""cluster.py set_dir k out_prefix : KMeans on DINOv2 feats -> set_dir/clusters.json + sheets"""
import sys, json, numpy as np
sys.path.insert(0, '/home/erin/nepeat/aislop/emma3d/curate')
from sheet import sheet
from sklearn.cluster import KMeans
sd, k, pre = sys.argv[1], int(sys.argv[2]), sys.argv[3]
z = np.load(sd+'/feats.npz'); ids = list(z['ids']); X = z['dino']
km = KMeans(k, n_init=10, random_state=0).fit(X)
lab = km.labels_
# mirror cluster: where flipped features of the members land on average
mir = km.predict(z['dino_flip'])
out = {}
for c in range(k):
    mem = [i for i,l in zip(ids, lab) if l == c]
    mm = np.bincount(mir[lab == c], minlength=k)
    out[c] = dict(n=len(mem), mirror=int(mm.argmax()), mirror_frac=float(mm.max()/mm.sum()), members=mem)
json.dump(dict(labels=dict(zip(ids, map(int, lab))), clusters=out), open(sd+'/clusters.json','w'))
rng = np.random.default_rng(0)
per, cps = 14, 6
for s in range(0, k, cps):
    items = []
    for c in range(s, min(k, s+cps)):
        mem = out[c]['members']; pick = list(rng.choice(mem, min(per, len(mem)), replace=False))
        for j, i in enumerate(pick): items.append((f'{sd}/thumbs/{i}.jpg', f'c{c} n={out[c]["n"]} m{out[c]["mirror"]}' if j == 0 else f'c{c}'))
        items += [(__import__('PIL.Image').Image.new('RGB',(8,8),(0,0,0)), '')] * (per - len(pick))
    sheet(items, f'{pre}_{s:02d}.jpg', per, 136)
print({c: (o['n'], o['mirror'], round(o['mirror_frac'],2)) for c,o in out.items()})
