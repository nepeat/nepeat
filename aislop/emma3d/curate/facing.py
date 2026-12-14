"""facing.py: antisymmetric DINOv2 grid features -> P(head at image-left); seeds from food clusters"""
import sys, json, numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.decomposition import PCA
FD, PD, out = sys.argv[1], sys.argv[2], sys.argv[3]
def load(sd):
    z = np.load(sd+'/grid.npz'); g = z['grid'].astype(np.float32); f = z['grid_flip'].astype(np.float32)
    d = lambda x: (x[:, :, :2].mean(2) - x[:, :, 2:].mean(2)).reshape(len(x), -1)
    return list(z['ids']), d(g), d(f)
fi, fd, ff = load(FD); pi, pd_, pf = load(PD)
cos = (fd*ff).sum(1)/np.linalg.norm(fd,axis=1)/np.linalg.norm(ff,axis=1)
print('antisymmetry cos(d, d_flip) median', np.median(cos))
cl = json.load(open(FD+'/clusters.json'))['labels']
L, R = {7,8,19,27}, {9,4,31}
y = np.array([1 if cl[i] in L else 0 if cl[i] in R else -1 for i in fi])
s = y >= 0
X = np.concatenate([fd[s], ff[s]]); Y = np.concatenate([y[s], 1-y[s]])
# leave-one-cluster-out check
cs = np.array([cl[i] for i in fi])
for c in sorted(L|R):
    tr = s & (cs != c); te = cs == c
    m = LogisticRegression(C=0.1, max_iter=2000).fit(np.concatenate([fd[tr], ff[tr]]), np.concatenate([y[tr], 1-y[tr]]))
    print('held-out cluster', c, 'left' if c in L else 'right', 'mean P(left)=%.2f' % m.predict_proba(fd[te])[:,1].mean(), 'acc=%.2f' % ((m.predict_proba(fd[te])[:,1] > 0.5) == (c in L)).mean())
m = LogisticRegression(C=0.1, max_iter=2000).fit(X, Y)
pf_ = m.predict_proba(fd)[:,1]; pp = m.predict_proba(pd_)[:,1]
# symmetry check: P(left | flipped) should be 1 - P(left)
print('sym err food', np.abs(m.predict_proba(ff)[:,1] - (1-pf_)).mean(), 'photos', np.abs(m.predict_proba(pf)[:,1] - (1-pp)).mean())
res = dict(food=dict(zip(fi, map(float, pf_))), photos=dict(zip(pi, map(float, pp))))
for sd in sys.argv[4:]:
    xi, xd, xf = load(sd); res[sd.rstrip('/').split('/')[-1]] = dict(zip(xi, map(float, m.predict_proba(xd)[:,1])))
json.dump(res, open(out,'w'))
print('food frac left', (pf_>0.5).mean(), 'confident', ((pf_>0.8)|(pf_<0.2)).mean(), 'photos frac left', (pp>0.5).mean(), 'confident', ((pp>0.8)|(pp<0.2)).mean())
