import sys, numpy as np
out = sys.argv[1]; zs = [np.load(p) for p in sys.argv[2:]]
np.savez(out, **{k: np.concatenate([z[k] for z in zs]) for k in ('ids','dino','dino_flip','clip','clip_flip')})