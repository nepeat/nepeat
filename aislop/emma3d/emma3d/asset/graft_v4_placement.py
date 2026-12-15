"""head_placement-style JSON for the v4.5 graft (poses_v4.py --placement, head_measure.py export --placement):
landmark_vertex_ids in the pre-stitch vertex order (pass WORK/vertex_map.npz as --vmap), landmarks and eyes in canonical
metres, and 'extra': the rest head's rotation whose -y axis is the head's forward (gaze) axis. That axis is set at the
same angle to the face plane (eyes and chin) as the v3.2 head's was: v3.2 looked 24 deg below horizontal with its face
plane tipped 5.3 deg up, so forward = 29.3 deg below the face plane's normal.

  env/run base python -m emma3d.asset.graft_v4_placement WORK OUT.json
"""
import json
import math
import sys
from pathlib import Path

import numpy as np

V32_OFFSET_DEG = 24.0 + 5.3


def main():
    work, out = Path(sys.argv[1]), Path(sys.argv[2])
    g = json.loads((work / 'graft.json').read_text())
    L = {k: np.array(v) for k, v in g['landmarks_canonical_m'].items()}
    em = (L['eye_left'] + L['eye_right']) / 2
    d = L['chin'] - em
    face_up = math.degrees(math.atan2(-d[1], -d[2]))          # chin ahead of the eyes = face tipped up
    th = math.radians(V32_OFFSET_DEG - face_up)
    c, s = math.cos(th), math.sin(th)
    extra = [[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]]
    P = dict(landmark_vertex_ids=g['landmark_vertex_ids_pre'], landmarks_canonical_m={k: v.tolist() for k, v in L.items()},
             eyes=g['eyes'], extra=extra, face_up_deg=face_up, gaze_rest_below_horizontal_deg=math.degrees(th),
             note='v4.5 graft (graft_v4.py): ids are pre-stitch; map with WORK/vertex_map.npz')
    out.write_text(json.dumps(P, indent=1))
    print(json.dumps({k: P[k] for k in ('face_up_deg', 'gaze_rest_below_horizontal_deg')}))


if __name__ == '__main__':
    main()
