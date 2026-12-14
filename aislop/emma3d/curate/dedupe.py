"""dedupe.py set_dir cands.json out.json thr : greedy within-clip near-dup removal on DINOv2 CLS, best score first"""
import sys, json, numpy as np
sd, cin, cout, thr = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
z = np.load(sd+'/feats.npz'); F = dict(zip(z['ids'], z['dino']))
cands = json.load(open(cin)); cands.sort(key=lambda c: -c['score'])
kept, byclip = [], {}
for c in cands:
    f = F[c['id']]; g = byclip.setdefault(c.get('group', c['id']), [])
    if any(float(f @ F[o]) > thr for o in g): continue
    g.append(c['id']); kept.append(c)
json.dump(kept, open(cout,'w')); print(len(cands), '->', len(kept))
