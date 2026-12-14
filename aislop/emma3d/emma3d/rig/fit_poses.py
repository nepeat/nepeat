"""Pose the rig to every rigidly registered food-camera sighting (data/out/refine/best_walk).

Per frame: root = the rigid registration p (refined a little), joints = R_init @ delta with delta optimised against
  * soft silhouette IoU of the posed mesh vs her SAM mask in the virtual crop (nvdiffrast, antialiased edges),
  * a per-joint L2 prior on delta + joint limits (tanh), paws not below the floor, the lowest paws near it,
  * temporal smoothness of delta between frames of one clip less than 1.5 s apart.
Two inits per frame (the bind pose, and AniMer+'s articulation on that crop); the lower final loss wins.

  env/run base python -m emma3d.rig.fit_poses [--iters 300] [--dev-clips 4]
Writes data/out/rig/poses.jsonl (line 1 = meta), eval.json, overlays/.
"""
from __future__ import annotations

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import torch

from emma3d.refine.frames import index_rows, load_crop
from emma3d.refine.register import make_target
from .pose import asset_offset, to_world, OUT
from .rig import Rig
from .smal import aa_to_mat

ROOT = Path(__file__).resolve().parents[2]
REG = ROOT / 'data/out/refine/best_walk/registrations.json'
GROUPS = {'head': ['neck', 'head', 'jaw', 'ear.L', 'ear.R'], 'tail': [f'tail_0{i}' for i in range(1, 8)],
          'front_legs': ['shoulder.L', 'elbow.L', 'wrist.L', 'front_paw.L', 'shoulder.R', 'elbow.R', 'wrist.R', 'front_paw.R'],
          'hind_legs': ['hip.L', 'knee.L', 'hock.L', 'hind_paw.L', 'hip.R', 'knee.R', 'hock.R', 'hind_paw.R']}
# per-axis prior weights in bone-local axes (x: along the body / twist for the spine, y: flexion, z: sideways).
# Legs bend mainly about y; sideways (x) and twist (z, along a vertical leg) are expensive. Tail bends freely in y, z.
PRIOR_W = {'head': (1.0, 0.2, 0.3), 'tail': (2.0, 0.1, 0.1), 'front_legs': (4.0, 0.3, 4.0),
           'hind_legs': (4.0, 0.3, 4.0), 'body': (8.0, 1.0, 2.0)}
LIMIT = {'head': 1.0, 'tail': 1.3, 'front_legs': 1.0, 'hind_legs': 1.0, 'body': 0.35}
PAWS = ['front_paw.L', 'front_paw.R', 'hind_paw.L', 'hind_paw.R']
# per-joint overrides (radians, per axis through tanh): the head is rigid and jaw/ear bones carry no weights, so they
# stay at rest; neck and head each get ~26 deg so their sum stays within a cat's range (silhouette fits used to
# spend up to 70 deg per joint there on depth-ambiguous twists that smeared the head)
LIMIT_JOINT = {'jaw': 1e-4, 'ear.L': 1e-4, 'ear.R': 1e-4, 'neck': 0.45, 'head': 0.45}


def group_of(names):
    g = []
    for n in names:
        g.append(next((k for k, v in GROUPS.items() if n in v), 'body'))
    return g


def raster(ctx, v_cam, faces, K, res):
    """v_cam (B,V,3) crop-camera coords, K (B,3,3) at res -> antialiased coverage (B,res,res) and rast."""
    import nvdiffrast.torch as dr
    z = v_cam[..., 2:3].clamp_min(1e-3)
    u = K[:, None, 0, 0, None] * v_cam[..., :1] / z + K[:, None, 0, 2, None]
    w = K[:, None, 1, 1, None] * v_cam[..., 1:2] / z + K[:, None, 1, 2, None]
    n, f = 0.05, 50.0
    zn = (f + n) / (f - n) - 2 * f * n / ((f - n) * z)
    clip = torch.cat([(2 * u / res - 1) * z, (2 * w / res - 1) * z, zn * z, z], -1).contiguous()
    fi = faces.int().contiguous()
    rast, _ = dr.rasterize(ctx, clip, fi, (res, res))
    one = torch.ones_like(v_cam[..., :1])
    a, _ = dr.interpolate(one, rast, fi)
    a = dr.antialias(a, rast, clip, fi)
    return a[..., 0], rast


def soft_iou(a, m, w):
    inter = (a * m * w).sum((-1, -2))
    return inter / ((a + m - a * m) * w).sum((-1, -2)).clamp_min(1e-6)


def load_frames(rig, res):
    reg = json.loads(REG.read_text())
    rows = {r['id']: r for r in index_rows()}
    an = np.load(OUT / 'crops/animer.npz')
    aidx = {str(k): i for i, k in enumerate(an['ids'])}
    F = []
    for f in reg['frames']:
        c = load_crop(rows[f['id']], 640)
        tg = make_target(c, res)
        K = c['K'].copy()
        K[:2] *= res / c['mask'].shape[0]
        i = aidx[f['id']]
        F.append(dict(id=f['id'], clip=f['clip_id'], ts=f['ts_ms'], p=np.array(f['pose'], np.float32), crop=c, tg=tg,
                      K=K, Vw=c['Vw'], accepted=not f['reject'], rigid_iou_splat=f['hard_iou'], view=f['view'],
                      posture=f['posture'], epoch=rows[f['id']].get('epoch'), ts_ms=rows[f['id']].get('ts_ms'),
                      animer_pose=an['pose'][i]))
    return reg, F


def optimise(rig, F, s, off, res, iters, init, log=print, fixed_delta=False, pscale_mult=1.0, temporal_w=0.05):
    dev = rig.device
    import nvdiffrast.torch as dr
    ctx = dr.RasterizeCudaContext()
    B, nj = len(F), len(rig.names)
    grp = group_of(rig.names)
    pw = torch.tensor([PRIOR_W[g] for g in grp], device=dev)  # (35,3)
    lim = torch.tensor([LIMIT_JOINT.get(n, LIMIT[g]) for n, g in zip(rig.names, grp)], device=dev)[None, :, None]
    R0 = rig.R_bind[None].repeat(B, 1, 1, 1)
    if init == 'animer':
        R0[:, 1:] = torch.tensor(np.stack([f['animer_pose'] for f in F]), dtype=torch.float32, device=dev)
        keep = [j for j, n in enumerate(rig.names) if n in LIMIT_JOINT]  # limited joints start (and are bounded) at rest
        R0[:, keep] = rig.R_bind[keep]
    P0 = torch.tensor(np.stack([f['p'] for f in F]), device=dev)
    Vw = torch.tensor(np.stack([f['Vw'] for f in F]), dtype=torch.float32, device=dev)
    K = torch.tensor(np.stack([f['K'] for f in F]), dtype=torch.float32, device=dev)
    M = torch.stack([f['tg'].mask for f in F])
    W = torch.stack([f['tg'].weight for f in F])
    q = torch.zeros(B, nj, 3, device=dev, requires_grad=not fixed_delta)
    dp = torch.zeros(B, 6, device=dev, requires_grad=True)
    pscale = torch.tensor([0.02, 0.02, 0.01, 0.05, 0.05, 0.05], device=dev) * pscale_mult
    paw_idx = [rig.names.index(n) for n in PAWS]
    # straight-on front views hide the tail behind her: the outline would pull it up over her back, so pin it
    tail = torch.tensor([g == 'tail' for g in grp], device=dev)
    front = torch.tensor([f['view'] == 'front' for f in F], device=dev)
    pw_f = pw[None].repeat(B, 1, 1)
    pw_f[front[:, None] & tail[None]] *= 30
    # temporal neighbours inside a clip
    order = sorted(range(B), key=lambda i: (F[i]['clip'], F[i]['ts']))
    pairs = [(a, b) for a, b in zip(order, order[1:]) if F[a]['clip'] == F[b]['clip'] and abs(F[a]['ts'] - F[b]['ts']) < 1500]
    pa = torch.tensor([a for a, _ in pairs] or [0], device=dev)
    pb = torch.tensor([b for _, b in pairs] or [0], device=dev)
    params = [dp] + ([] if fixed_delta else [q])
    opt = torch.optim.Adam(params, lr=0.03)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, iters)
    for it in range(iters):
        delta = lim * torch.tanh(q / lim)
        delta = torch.cat([torch.zeros_like(delta[:, :1]), delta[:, 1:]], 1)  # root orientation lives in p
        R = R0 @ aa_to_mat(delta)
        v = rig.skin(R)
        p = P0 + dp * pscale
        w = to_world(v, p, s, off)
        vc = w @ Vw[:, :3, :3].transpose(1, 2) + Vw[:, None, :3, 3]
        a, _ = raster(ctx, vc, rig.faces, K, res)
        l_sil = 1 - soft_iou(a, M, W)
        l_prior = (pw_f * delta ** 2).sum((1, 2)) * 0.03
        l_root = (dp ** 2).sum(1) * 0.002
        # floor: nothing below z=0; the two lowest paws (stance) near their rest height
        z = w[..., 2]
        l_floor = torch.relu(-z).mean(1) * 20
        jw = to_world(rig.joints(R), p, s, off)[..., 2]
        pawz = jw[:, paw_idx].sort(1).values[:, :2]
        l_floor = l_floor + 0.5 * (pawz - pawz.detach().new_tensor(F[0].get('paw_h', 0.0))).clamp_min(0).pow(2).sum(1)
        l_temp = torch.zeros(B, device=dev)
        if pairs and not fixed_delta:
            dd = ((delta[pa] - delta[pb]) ** 2).sum((1, 2)) * temporal_w
            l_temp = l_temp.index_add(0, pa, dd * 0.5).index_add(0, pb, dd * 0.5)
        loss = l_sil + l_prior + l_root + l_floor + l_temp
        opt.zero_grad()
        loss.sum().backward()
        opt.step()
        sched.step()
        if it % 100 == 0 or it == iters - 1:
            log(f'  [{init}] it {it:3d} sil {l_sil.mean().item():.4f} prior {l_prior.mean().item():.4f} floor {l_floor.mean().item():.4f}')
    with torch.no_grad():
        delta = lim * torch.tanh(q / lim)
        delta = torch.cat([torch.zeros_like(delta[:, :1]), delta[:, 1:]], 1)
        R = R0 @ aa_to_mat(delta)
        frozen = [j for j, n in enumerate(rig.names) if LIMIT_JOINT.get(n, 1) < 1e-3]
        R[:, frozen] = rig.R_bind[frozen]  # exactly at rest (also for the AniMer+ init)
    return dict(R=R.detach(), p=(P0 + dp * pscale).detach(), loss=loss.detach(), sil=l_sil.detach())


def evaluate(rig, F, R, p, s, off, res=320):
    """hard IoU and per-part precision (fraction of a part's visible pixels inside her mask)."""
    import nvdiffrast.torch as dr
    ctx = dr.RasterizeCudaContext()
    dev = rig.device
    grp = group_of(rig.names)
    gnames = ['body', 'head', 'tail', 'front_legs', 'hind_legs']
    vg = torch.tensor([gnames.index(grp[j]) for j in rig.weights.argmax(1).tolist()], device=dev)
    out = []
    for i, f in enumerate(F):
        tg = make_target(f['crop'], res)
        K = torch.tensor(f['K'], dtype=torch.float32, device=dev)
        K[:2] *= res / 256
        Vw = torch.tensor(f['Vw'], dtype=torch.float32, device=dev)
        with torch.no_grad():
            v = rig.skin(R[i:i + 1])
            w = to_world(v, p[i:i + 1], s, off)
            vc = w @ Vw[:3, :3].T + Vw[:3, 3]
            a, rast = raster(ctx, vc, rig.faces, K[None], res)
        a = a[0]
        m, wt = tg.mask, tg.weight
        ah, mh = (a > 0.5).float(), (m > 0.5).float()
        iou = float((ah * mh * wt).sum() / ((ah + mh - ah * mh).clamp(max=1) * wt).sum().clamp_min(1))
        vv = torch.tensor(cv2.resize(f['crop']['valid'].astype(np.uint8), (res, res), interpolation=cv2.INTER_NEAREST), device=dev).float()
        iou_plain = float((ah * mh * vv).sum() / ((ah + mh - ah * mh).clamp(max=1) * vv).sum().clamp_min(1))
        tri = rast[0, ..., 3].long() - 1
        part = torch.full_like(tri, -1)
        hit = tri >= 0
        part[hit] = vg[rig.faces[tri[hit], 0]]
        md = torch.tensor(cv2.dilate((m.cpu().numpy() > 0.5).astype(np.uint8), np.ones((5, 5), np.uint8)), device=dev).float()
        valid = torch.tensor(cv2.resize(f['crop']['valid'].astype(np.uint8), (res, res), interpolation=cv2.INTER_NEAREST), device=dev) > 0
        prec = {}
        for gi, gn in enumerate(gnames):
            sel = (part == gi) & valid
            n = int(sel.sum())
            prec[gn] = (float(md[sel].mean()), n) if n > 30 else (None, n)
        out.append(dict(iou=iou, iou_plain=iou_plain, part_precision=prec))
    return out


def overlay(f, rig, R, p, s, off, res=320, rigid=None):
    import nvdiffrast.torch as dr
    from .viz import render, weight_colors
    dev = rig.device
    K = torch.tensor(f['K'], dtype=torch.float32, device=dev)
    K[:2] *= res / 256
    Vw = torch.tensor(f['Vw'], dtype=torch.float32, device=dev)
    img = cv2.resize(f['crop']['img'], (res, res), interpolation=cv2.INTER_AREA)
    tiles = [img]
    for RR, pp in ([rigid] if rigid else []) + [(R, p)]:
        with torch.no_grad():
            w = to_world(rig.skin(RR[None]), pp[None], s, off)[0]
            rgb, al = render(w, rig.faces, Vw, K, res, res, colors=weight_colors(rig.weights), bg=(0, 0, 0))
        rgb, al = rgb.cpu().numpy(), al.cpu().numpy()[..., None]
        blend = (img / 255 * (1 - 0.6 * al) + rgb * 0.6 * al)
        mk = (cv2.resize(f['crop']['mask'], (res, res)) > 127).astype(np.uint8)
        cnt, _ = cv2.findContours(mk, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        b = (blend * 255).astype(np.uint8).copy()
        cv2.drawContours(b, cnt, -1, (255, 255, 255), 1)
        tiles.append(b)
    return np.concatenate(tiles, 1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--iters', type=int, default=300)
    ap.add_argument('--res', type=int, default=256)
    ap.add_argument('--dev-clips', type=int, default=4, help='clips used for tuning (reported separately)')
    a = ap.parse_args()
    torch.manual_seed(0)
    rig = Rig.load(OUT / 'emma_rig.npz')
    assert rig.frame == 'asset_zup', 'fit_poses expects the rig in the asset frame (the registration frame)'
    reg, F = load_frames(rig, a.res)
    s = float(reg['scale_tiles_per_unit'])
    off = asset_offset()
    # paw rest height above the floor (world, tiles) in the bind pose
    paw_idx = [rig.names.index(n) for n in PAWS]
    jb = rig.joints(rig.R_bind[None])
    paw_h = float(((jb[0, paw_idx, 2] - off[2]) * s).sort().values[:2].mean())
    for f in F:
        f['paw_h'] = paw_h
    print(f'{len(F)} frames, paw rest height {paw_h:.3f} tiles')
    res_bind = optimise(rig, F, s, off, a.res, a.iters, 'bind')
    res_an = optimise(rig, F, s, off, a.res, a.iters, 'animer')
    pick = (res_an['loss'] < res_bind['loss'])
    R = torch.where(pick[:, None, None, None], res_an['R'], res_bind['R'])
    p = torch.where(pick[:, None], res_an['p'], res_bind['p'])
    rigid_R = rig.R_bind[None].repeat(len(F), 1, 1, 1)
    rigid_p = torch.tensor(np.stack([f['p'] for f in F]), device=rig.device)
    ev_rigid = evaluate(rig, F, rigid_R, rigid_p, s, off)
    ev_posed = evaluate(rig, F, R, p, s, off)
    clips = sorted({f['clip'] for f in F})
    rng = np.random.default_rng(0)
    dev_clips = set(rng.choice(clips, a.dev_clips, replace=False).tolist())
    od = OUT / 'overlays'
    od.mkdir(parents=True, exist_ok=True)
    from scipy.spatial.transform import Rotation
    meta = dict(kind='meta', rig=str(OUT / 'emma_rig.npz'), registration=str(REG), scale_tiles_per_unit=s,
                asset_offset=off.cpu().tolist(), rig_frame=rig.frame, names=rig.names,
                note='R = local joint rotations (SMAL/AniMer+ convention, rig frame), p = registration pose refined')
    lines = [json.dumps(meta)]
    from emma3d.calib import load as load_cam
    for i, f in enumerate(F):
        er, ep = ev_rigid[i], ev_posed[i]
        pp = ep['part_precision']
        cam = load_cam(epoch=f['epoch']) if f['epoch'] else load_cam(t_ms=f['ts_ms'])
        Vc = np.eye(4)
        Vc[:3, :3], Vc[:3, 3] = cam.R, cam.t
        ok_parts = all(v[0] is None or v[0] >= 0.8 for v in pp.values())
        # by-eye failures were close-up 'standing' frames seen from the front (really sitting / crouched, where the
        # rigid walk registration is already wrong); the metrics cannot see that, so those are never trusted
        trust = bool(ep['iou'] >= 0.85 and ok_parts and not (f['posture'] == 'standing' and f['view'] == 'front'))
        lines.append(json.dumps(dict(
            id=f['id'], clip=f['clip'], ts_ms=f['ts'], view=f['view'], posture=f['posture'],
            registration_accepted=f['accepted'], init='animer' if bool(pick[i]) else 'bind',
            R=R[i].cpu().numpy().round(6).tolist(), p=p[i].cpu().numpy().tolist(),
            axis_angle=Rotation.from_matrix(R[i].cpu().numpy()).as_rotvec().round(6).tolist(),
            Vw=f['Vw'].tolist(), K=f['K'].tolist(), K_res=a.res, V_cam=Vc.tolist(),
            quality=dict(iou_posed=ep['iou'], iou_rigid=er['iou'], iou_plain_posed=ep['iou_plain'], iou_plain_rigid=er['iou_plain'], part_precision={k: v[0] for k, v in pp.items()},
                         part_precision_rigid={k: v[0] for k, v in er['part_precision'].items()}, trustworthy=trust,
                         dev_clip=f['clip'] in dev_clips))))
        ov = overlay(f, rig, R[i], p[i], s, off, rigid=(rigid_R[i], rigid_p[i]))
        cv2.imwrite(str(od / f"{f['id']}.jpg"), cv2.cvtColor(ov, cv2.COLOR_RGB2BGR))
    (OUT / 'poses.jsonl').write_text('\n'.join(lines) + '\n')
    # summary
    summ = {}
    for split in ['dev', 'test']:
        idx = [i for i, f in enumerate(F) if (f['clip'] in dev_clips) == (split == 'dev')]
        for acc in [True, None]:
            ii = [i for i in idx if acc is None or F[i]['accepted']]
            if not ii:
                continue
            key = f"{split}_{'accepted' if acc else 'all'}"
            d = dict(n=len(ii), iou_rigid=float(np.median([ev_rigid[i]['iou'] for i in ii])),
                     iou_posed=float(np.median([ev_posed[i]['iou'] for i in ii])),
                     iou_plain_rigid=float(np.median([ev_rigid[i]['iou_plain'] for i in ii])),
                     iou_plain_posed=float(np.median([ev_posed[i]['iou_plain'] for i in ii])),
                     frac_improved=float(np.mean([ev_posed[i]['iou'] > ev_rigid[i]['iou'] for i in ii])),
                     trustworthy=float(np.mean([json.loads(lines[1 + i])['quality']['trustworthy'] for i in ii])),
                     init_animer=float(np.mean([bool(pick[i]) for i in ii])))
            for g in ['body', 'head', 'tail', 'front_legs', 'hind_legs']:
                for nm, ev in [('rigid', ev_rigid), ('posed', ev_posed)]:
                    vals = [ev[i]['part_precision'][g][0] for i in ii if ev[i]['part_precision'][g][0] is not None]
                    d[f'{g}_prec_{nm}'] = float(np.median(vals)) if vals else None
            summ[key] = d
    (OUT / 'eval.json').write_text(json.dumps(summ, indent=1))
    print(json.dumps(summ, indent=1))


if __name__ == '__main__':
    main()
