"""Landmarks picked on the MESH (flat-shaded, gridded, head-framed views) and lifted exactly through the rasterizer.

  grid: env/run trellis python -m emma3d.head2.meshpick grid <mesh.glb> <out_prefix>      -> <out_prefix>_<az>.jpg + views json
  lift: env/run trellis python -m emma3d.head2.meshpick lift <mesh.glb> <out_prefix> <picks.json> <landmarks_rawframe.json>
picks.json: {"points": {name: [az, x, y] (pixels of the 600 px view), ...}, "midline": [names]}. Views: pitch 10 deg,
camera framing the head = front 45 % of the mesh along -y (generators make whole cats facing -y). eye_* picks are the
centre of the eyeball; the lifted point is on its front surface. The far ear shows higher than the near one in side
views, so check left/right on the front view.
"""
import json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from emma3d.head2.review import load_mesh, look_at, render

AZ = [180, 90, 270, 135, 225, 0]; RES = 600; PITCH = 10.0


def views(V):
    y0, y1 = np.percentile(V[:, 1], [0.5, 99.5]); H = V[V[:, 1] < y0 + 0.45 * (y1 - y0)]
    ctr = (H.min(0) + H.max(0)) / 2; rad = np.linalg.norm(H.max(0) - H.min(0)) / 2
    f = 0.5 * RES / np.tan(np.deg2rad(15)); K = np.array([[f, 0, RES / 2], [0, f, RES / 2], [0, 0, 1]])
    out = {}
    for az in AZ:
        Rm, t = look_at(az, PITCH, ctr, rad / np.sin(np.deg2rad(15)) * 0.9); out[az] = (K, Rm, t)
    return out


def raycast(V, F, K, Rm, t, x, y):
    o = -Rm.T @ t; d = Rm.T @ np.linalg.inv(K) @ np.array([x, y, 1.0]); d /= np.linalg.norm(d)
    v0, v1, v2 = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    e1, e2 = v1 - v0, v2 - v0; p = np.cross(d, e2); det = (e1 * p).sum(1)
    ok = np.abs(det) > 1e-12; inv = np.where(ok, 1 / np.where(ok, det, 1), 0)
    s = o - v0; u = (s * p).sum(1) * inv; q = np.cross(s, e1); v = (q @ d) * inv; tt = (e2 * q).sum(1) * inv
    hit = ok & (u >= 0) & (v >= 0) & (u + v <= 1) & (tt > 0)
    if not hit.any(): raise ValueError(f'no surface under ({x}, {y})')
    return o + tt[hit].min() * d


def main():
    cmd, mesh, pre = sys.argv[1], sys.argv[2], sys.argv[3]
    V, F = load_mesh(mesh); VW = views(V)
    if cmd == 'grid':
        font = ImageFont.load_default(size=13)
        for az, (K, Rm, t) in VW.items():
            img, _ = render(V, F, K, Rm, t, RES, RES); im = Image.fromarray((img * 255).astype(np.uint8)).convert('RGB')
            im = im.resize((RES * 2, RES * 2), Image.LANCZOS); d = ImageDraw.Draw(im)
            for k in range(0, RES, 10):
                big = k % 50 == 0; c = (200, 0, 0) if big else (0, 90, 170)
                d.line([(2 * k, 0), (2 * k, 2 * RES)], fill=c, width=1); d.line([(0, 2 * k), (2 * RES, 2 * k)], fill=c, width=1)
                if big: d.text((2 * k + 2, 2), str(k), fill=(255, 255, 0), font=font); d.text((2, 2 * k + 2), str(k), fill=(255, 255, 0), font=font)
            d.text((6, 2 * RES - 20), f'az {az}', fill=(0, 255, 0), font=font)
            im.save(f'{pre}_{az:03d}.jpg', quality=90)
        return
    picks, outp = json.loads(Path(sys.argv[4]).read_text()), Path(sys.argv[5])
    L = {}
    for n, (az, x, y, *rest) in picks['points'].items():
        K, Rm, t = VW[az]; p = None
        for r in range(0, 9):                     # tips and rims: nearest pixel within 8 px that hits the surface
            for dx, dy in sorted({(dx, dy) for dx in range(-r, r + 1) for dy in range(-r, r + 1) if max(abs(dx), abs(dy)) == r}, key=lambda q: q[0] ** 2 + q[1] ** 2):
                try: p = raycast(V, F, K, Rm, t, x + dx, y + dy); break
                except ValueError: pass
            if p is not None: break
        if p is None: raise ValueError(f'{n}: no surface near ({x}, {y}) in az {az}')
        L[n] = dict(xyz=[round(float(c), 5) for c in p], from_mesh_view=dict(az=az, px=x, py=y, pitch=PITCH, res=RES))
    mid_x = (L['eye_left']['xyz'][0] + L['eye_right']['xyz'][0]) / 2
    for n in picks.get('midline', []):
        L[n]['xyz'][0] = round(float(mid_x), 5); L[n]['snapped_to_midline_x'] = True
    outp.parent.mkdir(parents=True, exist_ok=True); outp.write_text(json.dumps(L, indent=1)); print(json.dumps(L))


if __name__ == '__main__':
    main()
