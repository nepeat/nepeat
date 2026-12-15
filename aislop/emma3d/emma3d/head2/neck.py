"""Neck plane for generated cats whose head runs straight into the body (no nape notch to pick).

Replaces nape / throat / neck in a landmarks_rawframe.json by a rule scaled by the interocular distance IO (eye centres):
back = horizontal unit vector from the nose tip to the mid-eyes; neck centre = mid-eyes + k_back*IO*back - k_down*IO*z;
axis_toward_body = back tilted down by tilt_deg. Defaults reproduce the round-one p24 head's cut (plane 1.27 IO behind
the eyes, axis 28 deg down), which keeps the whole cranium. nape / throat = the plane's top and bottom on the midline.

  env/run base python -m emma3d.head2.neck <landmarks_rawframe.json> [--k-back 1.3] [--k-down 0.7] [--tilt-deg 28]
"""
import argparse, json
from pathlib import Path
import numpy as np


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('landmarks')
    ap.add_argument('--k-back', type=float, default=1.3); ap.add_argument('--k-down', type=float, default=0.7)
    ap.add_argument('--tilt-deg', type=float, default=28)
    a = ap.parse_args(); p = Path(a.landmarks); L = json.loads(p.read_text())
    g = lambda n: np.array(L[n]['xyz'], float)
    el, er, nose = g('eye_left'), g('eye_right'), g('nose_tip')
    me = (el + er) / 2; io = np.linalg.norm(el - er)
    back = me - nose; back[2] = 0; back /= np.linalg.norm(back)
    up = np.array([0, 0, 1.]); t = np.deg2rad(a.tilt_deg)
    ctr = me + a.k_back * io * back - a.k_down * io * up
    axis = np.cos(t) * back - np.sin(t) * up
    perp = np.cross(axis, np.cross(up, axis)); perp /= np.linalg.norm(perp)          # in-plane, pointing up
    r = 0.9 * io
    r5 = lambda v: [round(float(c), 5) for c in v]
    L['nape'] = dict(xyz=r5(ctr + r * perp), rule='top of the rule-based neck plane (emma3d.head2.neck)')
    L['throat'] = dict(xyz=r5(ctr - r * perp), rule='bottom of the rule-based neck plane (emma3d.head2.neck)')
    L['neck'] = dict(center=r5(ctr), axis_toward_body=r5(axis), radius_est=round(float(r), 5), interocular=round(float(io), 5),
                     rule=f'centre = mid-eyes + {a.k_back} IO back - {a.k_down} IO down; axis = back tilted {a.tilt_deg} deg down',
                     note='cut plane: points p with dot(p - center, axis) > 0 belong to the body side')
    p.write_text(json.dumps(L, indent=1)); print(json.dumps(L['neck']))


if __name__ == '__main__':
    main()
