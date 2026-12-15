"""Shape review: a real head view beside the head mesh rendered flat-shaded from a camera fitted to that photo.

The camera is a pinhole on the ORIGINAL photo (no EXIF here: phone-like horizontal FOV ~67 deg on the full frame, principal
point at the frame centre), posed by PnP on hand-placed landmarks (eyes, nose tip, chin, ear tips/bases: pixel picks on the
gridded crop, emma3d/head2/photo_landmarks.json) against the candidate's 3D landmarks (landmarks.json 'landmarks_raw' or a
landmarks_rawframe.json). The landmarks only pose the camera; outline disagreement elsewhere (muzzle, forehead/stop line,
crown, ear edges, skull behind the ears) is the shape error. Panels: photo | flat render with the photo's matte outline
(cyan) | photo with the render's outline (red). Each panel's short side is 900 px.

  env/run trellis python -m emma3d.head2.review --mesh head_mesh.glb --landmarks L.json --views a b ... --out DIR [--tag name]
"""
import argparse, json
from pathlib import Path
import numpy as np, cv2, torch, trimesh
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
SET = ROOT / 'data/sets/head2/v1'
GLB_TO_RAW = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], float)      # raw = file @ GLB_TO_RAW.T
HFOV_DEG = 67.0
PANEL_H = 900
# head-view label -> (azimuth deg in the TRELLIS render convention: 180 = camera in front of the face, 90 = her left side
# (+x), 270 = her right side; pitch deg)
VIEW_INIT = {'front': (180, 10), '3/4 right': (225, 10), '3/4 left': (135, 10), 'right profile': (270, 5),
             'left profile': (90, 5), 'rear': (0, 25), 'rear 3/4 left': (45, 20), 'rear 3/4 right': (315, 20), 'top': (180, 60)}


def load_mesh(path):
    m = trimesh.load(path, force='mesh', process=False)
    return np.asarray(m.vertices, float) @ GLB_TO_RAW.T, np.asarray(m.faces, np.int64)


def load_lm(path):
    L = json.loads(Path(path).read_text())
    L = L.get('landmarks_raw', L)
    return {k: np.array(v['xyz'], float) for k, v in L.items() if isinstance(v, dict) and 'xyz' in v}


def intrinsics(meta, scale):
    W, H = meta['image_wh']; x0, y0 = meta['crop_xyxy'][:2]
    f = 0.5 * max(W, H) / np.tan(np.deg2rad(HFOV_DEG / 2))
    return np.array([[f * scale, 0, (W / 2 - x0) * scale], [0, f * scale, (H / 2 - y0) * scale], [0, 0, 1]])


def look_at(az, el, ctr, dist):
    a, e = np.deg2rad(az), np.deg2rad(el)
    o = ctr + dist * np.array([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)])
    fwd = (ctr - o) / np.linalg.norm(ctr - o); rt = np.cross(fwd, [0, 0, 1.]); rt /= np.linalg.norm(rt); dn = np.cross(fwd, rt)
    Rm = np.stack([rt, dn, fwd]); return Rm, -Rm @ o


def head_yaw_offset(L3):
    """Azimuth offset of the head's own front from the asset's -y (generated heads are often turned a little)."""
    if not all(k in L3 for k in ('nose_tip', 'eye_left', 'eye_right')): return 0.0
    f = L3['nose_tip'] - (L3['eye_left'] + L3['eye_right']) / 2
    return float(np.rad2deg(np.arctan2(f[0], f[1]))) - 180.0


def solve(L3, L2, K, label, prior_deg=30.0, el_override=None):
    """Pose from 4-6 landmarks: reprojection least squares plus a soft prior (sigma prior_deg) keeping the viewing
    direction near the labelled head view, since 4 points can flip; multi-start over azimuth/elevation."""
    from scipy.optimize import least_squares
    names = [n for n in L2 if n in L3]
    if len(names) < 2: raise ValueError(f'need >= 2 shared landmarks, have {names}')
    obj = np.array([L3[n] for n in names]); img = np.array([L2[n] for n in names], float)
    ctr = obj.mean(0)
    span3 = np.linalg.norm(obj - ctr, axis=1).mean(); span2 = np.linalg.norm(img - img.mean(0), axis=1).mean()
    dist = K[0, 0] * span3 / max(span2, 1e-6)
    az0, el0 = VIEW_INIT[label]
    az0 += head_yaw_offset(L3)
    if el_override is not None: el0 = el_override
    a0, e0 = np.deg2rad(az0), np.deg2rad(el0)
    d0 = np.array([np.sin(a0) * np.cos(e0), np.cos(a0) * np.cos(e0), np.sin(e0)])
    px_sigma = 0.01 * K[1, 2] * 2                                      # 1 % of the panel height per landmark
    def resid(x):
        Rr = cv2.Rodrigues(x[:3])[0]; t = x[3:]
        pc = obj @ Rr.T + t
        uv = (pc[:, :2] / pc[:, 2:3]) * [K[0, 0], K[1, 1]] + [K[0, 2], K[1, 2]]
        o = -Rr.T @ t; dv = (o - ctr) / np.linalg.norm(o - ctr)
        ang = np.arccos(np.clip(dv @ d0, -1, 1))
        return np.concatenate([((uv - img) / px_sigma).ravel(), [np.rad2deg(ang) / prior_deg]])
    best = None
    for daz in range(-45, 46, 15):
        for dl in (-20, 0, 20):
            Rm, t = look_at(az0 + daz, el0 + dl, ctr, dist)
            x0 = np.concatenate([cv2.Rodrigues(Rm)[0].ravel(), t])
            r = least_squares(resid, x0, method='trf', max_nfev=4000)
            Rr = cv2.Rodrigues(r.x[:3])[0]; tv = r.x[3:]
            if ((obj @ Rr.T + tv)[:, 2] <= 0).any(): continue
            pr, _ = cv2.projectPoints(obj, r.x[:3], tv, K, None)
            err = np.linalg.norm(pr.reshape(-1, 2) - img, axis=1)
            if best is None or r.cost < best[4]: best = (err.mean(), Rr, tv, dict(zip(names, err.round(1).tolist())), r.cost)
    return best[:4]


def render(V, F, K, Rm, t, W, H):
    import nvdiffrast.torch as dr
    Xc = V @ Rm.T + t
    n, fz = 1e-3, 1e3
    x = (K[0, 0] * Xc[:, 0] / Xc[:, 2] + K[0, 2]) / W * 2 - 1
    y = (K[1, 1] * Xc[:, 1] / Xc[:, 2] + K[1, 2]) / H * 2 - 1
    Z = Xc[:, 2]; zc = (fz + n) / (fz - n) * Z - 2 * fz * n / (fz - n)
    clip = np.stack([x * Z, y * Z, zc, Z], 1)
    ctx = dr.RasterizeCudaContext()
    pos = torch.tensor(clip, dtype=torch.float32, device='cuda')[None]
    tri = torch.tensor(F, dtype=torch.int32, device='cuda')
    rast, _ = dr.rasterize(ctx, pos, tri, (H, W))
    fid = rast[0, ..., 3].long().cpu().numpy() - 1                     # -1 = background
    fn = np.cross(Xc[F[:, 1]] - Xc[F[:, 0]], Xc[F[:, 2]] - Xc[F[:, 0]]); fn /= np.linalg.norm(fn, axis=1, keepdims=True) + 1e-12
    fn[fn[:, 2] > 0] *= -1                                             # face the camera (double-walled / open shells)
    key = np.array([-0.5, -0.6, -0.62]); key /= np.linalg.norm(key)
    shade = 0.18 + 0.62 * np.clip(fn @ key, 0, 1) + 0.2 * np.clip(-fn[:, 2], 0, 1)
    img = np.full((H, W), 0.12); m = fid >= 0
    img[m] = shade[fid[m]]
    return img, m


def outline(mask, it=2):
    k = np.ones((3, 3), np.uint8)
    return cv2.dilate(mask.astype(np.uint8), k, iterations=it).astype(bool) & ~cv2.erode(mask.astype(np.uint8), k, iterations=1).astype(bool)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--mesh', required=True); ap.add_argument('--landmarks', required=True)
    ap.add_argument('--views', nargs='+', required=True); ap.add_argument('--out', required=True); ap.add_argument('--tag', default='')
    ap.add_argument('--fitted', nargs='*', default=None, help='views that were generator inputs for this mesh (marked on the sheet)')
    ap.add_argument('--photo-landmarks', default=str(Path(__file__).with_name('photo_landmarks.json')))
    a = ap.parse_args()
    V, F = load_mesh(a.mesh); L3 = load_lm(a.landmarks)
    P2 = json.loads(Path(a.photo_landmarks).read_text())
    meta = json.loads((SET / 'cutouts.json').read_text())['picks']
    picks = json.loads((Path(__file__).with_name('picks.json')).read_text())
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    font = ImageFont.load_default(size=22)
    res = {}
    for v in a.views:
        crop = Image.open(SET / 'crop' / f'{v}.jpg').convert('RGB'); cw, ch = crop.size
        s = PANEL_H / min(cw, ch); W, H = round(cw * s), round(ch * s)          # both panel sides >= PANEL_H
        K = intrinsics(meta[v], s)
        L2 = {k: np.array(p, float) * s for k, p in P2[v]['points'].items()}
        best = solve(L3, L2, K, P2[v]['label'], P2[v].get('prior_deg', 30.0), P2[v].get('prior_el_deg'))
        if best is None: print(v, 'no pose'); continue
        err, Rm, t, per = best
        img, m = render(V, F, K, Rm, t, W, H)
        photo = np.asarray(crop.resize((W, H), Image.LANCZOS))
        alpha = np.asarray(Image.open(SET / 'alpha' / f'{v}.png').convert('L').resize((W, H))) > 127
        r = np.repeat((img * 255).astype(np.uint8)[..., None], 3, 2); r[outline(alpha)] = (0, 230, 255)
        p = photo.copy(); p[outline(m)] = (255, 40, 40)
        for nm, q in L2.items():
            cv2.circle(p, tuple(int(c) for c in q), 6, (255, 255, 0), 2)
        pr, _ = cv2.projectPoints(np.array([L3[n] for n in L2 if n in L3]), cv2.Rodrigues(Rm)[0], t, K, None)
        for q in pr.reshape(-1, 2): cv2.drawMarker(r, tuple(int(c) for c in q), (255, 200, 0), cv2.MARKER_CROSS, 14, 2)
        sheet = Image.new('RGB', (3 * W + 20, H + 40), (25, 25, 25)); d = ImageDraw.Draw(sheet)
        for i, panel in enumerate([photo, r, p]): sheet.paste(Image.fromarray(panel), (i * (W + 10), 40))
        Rr = Rm; cam_dir = -(Rr.T @ t) - np.mean([L3[n] for n in L2 if n in L3], 0); cam_dir /= np.linalg.norm(cam_dir)
        az = np.rad2deg(np.arctan2(cam_dir[0], cam_dir[1])) % 360; el = np.rad2deg(np.arcsin(cam_dir[2]))
        fit = '' if a.fitted is None else ('  [generator INPUT view]' if v in a.fitted else '  [HELD OUT: not a generator input]')
        d.text((8, 8), f"{a.tag}  {v} ({picks[v]['view']}; {Path(picks[v]['file']).name}){fit}  camera az {az:.0f} el {el:.0f}  landmark reproj {err:.1f}px of {H}px panel  | photo | flat render + photo matte (cyan) | photo + render outline (red)", fill=(255, 255, 0), font=font)
        sheet.save(out / f'{v}.jpg', quality=92)
        res[v] = dict(az_deg=round(float(az), 1), el_deg=round(float(el), 1), reproj_px_mean=round(float(err), 2), reproj_px=per,
                      panel_h=H, K_crop_scaled=K.round(3).tolist(), R_world_to_cam_opencv=Rm.round(6).tolist(), t=t.round(6).tolist(),
                      crop_scale=s)
        print(v, res[v]['az_deg'], res[v]['el_deg'], res[v]['reproj_px_mean'], flush=True)
    (out / 'review.json').write_text(json.dumps(dict(mesh=str(a.mesh), landmarks=str(a.landmarks), views=res), indent=1))


if __name__ == '__main__':
    main()
