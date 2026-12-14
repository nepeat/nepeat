"""LPIPS (AlexNet, spatial) inside her region for the held-out crops written by progressive.py.
Runs in the trellis venv (lpips 0.1.4 lives there, not in base):
  env/run trellis python -m emma3d.refine.lpips_eval <run>/heldout_crops.npz <run>/lpips.json
"""
import json
import sys

import numpy as np
import torch


def main():
    import lpips
    z = np.load(sys.argv[1])
    net = lpips.LPIPS(net='alex', spatial=True, verbose=False).cuda().eval()
    to = lambda a: torch.tensor(a).permute(0, 3, 1, 2).float().cuda() / 127.5 - 1
    real = to(z['real'])
    m = torch.tensor(z['mask']).float().cuda()
    out = {}
    with torch.no_grad():
        for k in z.files:
            if k.startswith('m_'):
                d = torch.cat([net(to(z[k][i:i + 8]), real[i:i + 8]) for i in range(0, len(real), 8)])
                out[k[2:]] = ((d[:, 0] * m).sum((1, 2)) / m.sum((1, 2)).clamp_min(1)).tolist()
    json.dump(out, open(sys.argv[2], 'w'))
    print('lpips', {k: round(float(np.mean(v)), 4) for k, v in out.items()})


if __name__ == '__main__':
    main()
