"""Head landmarks from pixel picks on the az renders, the head+neck cut, and an overlay to check them.

Picks are (view azimuth deg, pixel x, pixel y) on emma3d.gen.render's 512^2 az renders (pitch 0.52 rad, r 1.7, fov 40).
A pick becomes the 3D centre of the front-most opaque Gaussian projecting within 4 px. Frame = the generator's raw
z-up asset frame (what emma3d.gen.render.load_splat returns; nose toward -y, her left +x, unit cube), same as BEST/walk.

  env/run base python -m emma3d.head.landmarks <run dir> <picks.json> <out dir>
"""
import json, sys
from pathlib import Path
import numpy as np
from plyfile import PlyData
from PIL import Image, ImageDraw

T_UP = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], np.float64)
R, FOV, PITCH, RES = 1.7, 40.0, 0.52, 512


def load_gs(path):
    v = PlyData.read(str(path))['vertex'].data
    xyz = np.stack([v['x'], v['y'], v['z']], 1) @ T_UP           # file y-up -> z-up raw
    op = 1 / (1 + np.exp(-np.asarray(v['opacity'], np.float64)))
    return xyz, op


def cam(az_deg, pitch=PITCH):
    yaw = np.deg2rad(az_deg)
    o = np.array([np.sin(yaw) * np.cos(pitch), np.cos(yaw) * np.cos(pitch), np.sin(pitch)]) * R
    f = -o / np.linalg.norm(o); rt = np.cross(f, [0, 0, 1]); rt /= np.linalg.norm(rt); dn = np.cross(f, rt)
    return o, np.stack([rt, dn, f])                                   # rows: camera x (right), y (down), z (forward)


def project(p, az):
    o, Rm = cam(az); pc = (p - o) @ Rm.T
    fpx = 0.5 / np.tan(np.deg2rad(FOV / 2)) * RES
    return np.stack([pc[:, 0] / pc[:, 2] * fpx + RES / 2, pc[:, 1] / pc[:, 2] * fpx + RES / 2], 1), pc[:, 2]


def lift(xyz, op, az, px, py, rad=7.0):
    uv, z = project(xyz, az)
    m = (np.hypot(uv[:, 0] - px, uv[:, 1] - py) < rad) & (op > 0.3)
    if not m.any(): raise ValueError(f'no gaussian under pick az {az} ({px},{py})')
    i = np.flatnonzero(m)[np.argmin(z[m])]
    return xyz[i], z[i]


def main():
    run, picks, out = Path(sys.argv[1]), json.loads(Path(sys.argv[2]).read_text()), Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    xyz, op = load_gs(run / 'splat.ply')
    fpx = 0.5 / np.tan(np.deg2rad(FOV / 2)) * RES
    L = {}
    for name, (az, px, py, *rest) in picks['points'].items():
        p, z = lift(xyz, op, az, px, py)
        L[name] = dict(xyz=[round(float(c), 5) for c in p], from_view=dict(az=az, px=px, py=py))
        if rest: L[name]['radius'] = round(float(rest[0] * z / fpx), 5)
    # side-view picks land on the near-side surface: put midline landmarks on the midline (mean eye x)
    mid_x = (L['eye_left']['xyz'][0] + L['eye_right']['xyz'][0]) / 2
    for name in picks.get('midline', []):
        L[name]['xyz'][0] = round(float(mid_x), 5); L[name]['snapped_to_midline_x'] = True
    for name, (a, b) in picks.get('midpoints', {}).items():
        L[name] = dict(xyz=[round(float(c), 5) for c in (np.array(L[a]['xyz']) + np.array(L[b]['xyz'])) / 2],
                       from_points=[a, b])
    # neck: centre = midpoint of nape and throat; axis = from the head centre (mid-eyes) through the neck centre
    nape, throat = np.array(L['nape']['xyz']), np.array(L['throat']['xyz'])
    ctr = (nape + throat) / 2
    head_c = (np.array(L['eye_left']['xyz']) + np.array(L['eye_right']['xyz'])) / 2
    axis = ctr - head_c; axis /= np.linalg.norm(axis)
    L['neck'] = dict(center=[round(float(c), 5) for c in ctr], axis_toward_body=[round(float(c), 5) for c in axis],
                     radius_est=round(float(np.linalg.norm(nape - throat) / 2), 5),
                     note='cut plane: points p with dot(p - center, axis) > 0 belong to the body side')
    (out / 'landmarks_rawframe.json').write_text(json.dumps(L, indent=1))
    # overlay check on the picked views
    views = sorted({v[0] for v in picks['points'].values()})
    tiles = []
    for az in views:
        im = Image.open(run / 'az' / f'splat_{az:03d}.png').convert('RGB'); d = ImageDraw.Draw(im)
        for name, l in L.items():
            p = np.array(l.get('xyz', l.get('center')))[None]
            (u, v), = project(p, az)[0]
            d.ellipse([u - 4, v - 4, u + 4, v + 4], outline=(0, 255, 0), width=2); d.text((u + 5, v - 5), name, fill=(255, 255, 0))
        tiles.append(im)
    m = Image.new('RGB', (RES * len(tiles), RES))
    for i, t in enumerate(tiles): m.paste(t, (i * RES, 0))
    m.save(out / 'landmarks_check.jpg', quality=92)
    print(json.dumps(L))


if __name__ == '__main__':
    main()
