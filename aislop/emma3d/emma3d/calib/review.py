"""Fit, validate and write the food-camera calibration.

  python -m emma3d.calib.review [--quick]

Writes data/calib/tapo_c120.json (+ a copy next to this file), data/calib/review/*.jpg and
data/calib/review/metrics.json. Validation:
  - leave-one-corner-out: refit without a corner and the edge points within 150 px of it, predict it
  - held-out frames: corners re-detected in every empty-scene frame (not used in the fit, which only sees the
    per-epoch medians), compared with the projection; also shows any drift over the epoch
  - plumb lines (baseboard top, door casing, door jambs) straight in a virtual pinhole view; the vertical
    ones must be parallel to the fitted floor normal
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np

from . import fit
from .camera import Camera, Lens, _rodrigues, virtual_crop

ROOT = Path(__file__).resolve().parents[2]
WORK = ROOT / "data/calib/work"
REV = ROOT / "data/calib/review"
OUT = ROOT / "data/calib/tapo_c120.json"
FREE = ("f", "c", "k1", "k2")
VARIANTS = (("f", "c", "k1"), ("f", "c", "k1", "k2"), ("f", "c", "k1", "k2", "k3"), ("f", "k1", "k2"))


def cam_of(model, e):
    return Camera(model.lens_obj(), _rodrigues(model.pose[e][0]), np.asarray(model.pose[e][1], float), e)


def loo(meds, free):
    errs = []
    for e in fit.SEEDS:
        for uv in fit.SEEDS[e]:
            m, *_r, held = fit.calibrate(meds, free=free, hold=(e, uv), verbose=False)
            p = m.project(e, np.array([[uv[0], uv[1], 0.0]]))[0][0]
            errs.append(dict(epoch=e, corner=list(uv), err_px=float(np.linalg.norm(p - held[2]))))
    return errs


def frame_corners(model, eps, mot):
    """Corners re-detected in every negative frame of each epoch (held-out frames)."""
    rows = []
    for ep in eps:
        e = ep["name"]
        if e not in model.pose:
            continue
        uvs = list(fit.SEEDS[e].keys())
        pred = model.project(e, np.array([[u, v, 0.0] for u, v in uvs]))[0]
        for i in range(ep["first"], ep["last"] + 1):
            o = mot[i]
            if o["kind"] != "neg":
                continue
            g = fit.gray(cv2.imread(o["path"]))
            det = fit.refine_corners(g, pred)
            for uv, p, d in zip(uvs, pred, det):
                rows.append(dict(epoch=e, t=o["t"], corner=list(uv), dx=float(d[0] - p[0]), dy=float(d[1] - p[1])))
    return rows


def draw_grid(img, cam, color=(0, 255, 0), span=(-3, 5), corners=None):
    for axis in "uv":
        for k in range(span[0], span[1] + 1):
            s = np.linspace(span[0], span[1], 3000)
            P = np.stack([np.full_like(s, k), s, 0 * s], 1) if axis == "u" else np.stack([s, np.full_like(s, k), 0 * s], 1)
            uv, z = cam.project_world(P)
            ok = (z > 0.05) & (np.abs(uv) < 5000).all(1)
            # split into runs so a line leaving through the back does not wrap
            idx = np.where(ok)[0]
            for run in np.split(idx, np.where(np.diff(idx) > 1)[0] + 1):
                if len(run) > 1:
                    cv2.polylines(img, [np.int32(np.round(uv[run] * 4))], False, color, 2, cv2.LINE_AA, shift=2)
    if corners:
        for (u, v), p in corners.items():
            q = cam.project_world(np.array([u, v, 0.0]))[0]
            cv2.circle(img, (int(p[0]), int(p[1])), 12, (0, 255, 255), 2)
            cv2.drawMarker(img, (int(q[0]), int(q[1])), (0, 0, 255), cv2.MARKER_CROSS, 18, 2)
    return img


def stamp(img, text):
    cv2.putText(img, text, (20, img.shape[0] - 25), 0, 1.4, (0, 0, 0), 6, cv2.LINE_AA)
    cv2.putText(img, text, (20, img.shape[0] - 25), 0, 1.4, (255, 255, 255), 2, cv2.LINE_AA)
    return img


def pinhole_review(model, meds_bgr, straight, e, name, box, size):
    cam = cam_of(model, e)
    vc = virtual_crop(meds_bgr[e], cam.lens, box, out_size=size, margin=0.02)
    img, K, Rv = vc["image"], vc["K"], vc["R"]
    img[~vc["valid"]] = (40, 0, 40)
    # tile grid as straight lines in the pinhole view
    for axis in "uv":
        for k in range(-3, 6):
            s = np.linspace(-3, 6, 400)
            P = np.stack([np.full_like(s, k), s, 0 * s], 1) if axis == "u" else np.stack([s, np.full_like(s, k), 0 * s], 1)
            Xc = P @ cam.R.T + cam.t
            Xv = Xc @ Rv.T
            ok = Xv[:, 2] > 0.05
            p = (Xv[ok, :2] / Xv[ok, 2:]) * K[0, 0] + K[:2, 2]
            if len(p) > 1:
                cv2.polylines(img, [np.int32(np.round(p * 4))], False, (0, 255, 0), 1, cv2.LINE_AA, shift=2)
    stats = {}
    for k, pts in straight[e].items():
        if len(pts) < 8:
            continue
        rv = cam.lens.unproject(pts) @ Rv.T
        q = rv[:, :2] / rv[:, 2:] * K[0, 0] + K[:2, 2]
        # straight line through the two extreme points, and the deviation of every point from it
        a, b = q[np.argmin(q @ (q[-1] - q[0]))], q[np.argmax(q @ (q[-1] - q[0]))]
        d = (b - a) / np.linalg.norm(b - a)
        dev = (q - a) @ np.array([-d[1], d[0]])
        # also the best straight line (total least squares)
        c = q.mean(0); _, _, vt = np.linalg.svd(q - c); dev2 = (q - c) @ vt[-1]
        stats[k] = dict(n=len(q), rms_tls_px=float(np.sqrt(np.mean(dev2 ** 2))), max_dev_from_chord_px=float(np.abs(dev).max()),
                        length_px=float(np.linalg.norm(b - a)))
        cv2.line(img, tuple(np.int32(a - d * 60)), tuple(np.int32(b + d * 60)), (0, 0, 255), 1, cv2.LINE_AA)
        for p in q:
            cv2.circle(img, (int(round(p[0])), int(round(p[1]))), 2, (255, 255, 0), -1)
    cv2.imwrite(str(REV / f"pinhole_{name}.jpg"), stamp(img, f"virtual pinhole, epoch {e}: green = tile grid, red = straight chord, cyan = traced edge"), [cv2.IMWRITE_JPEG_QUALITY, 90])
    return stats


def fov(lens):
    W, H = lens.width, lens.height
    def ang(a, b):
        ra, rb = lens.unproject(np.array(a, float)), lens.unproject(np.array(b, float))
        return float(np.degrees(np.arccos(np.clip(ra @ rb, -1, 1))))
    return dict(horizontal=ang((-0.5, lens.cy), (W - 0.5, lens.cy)), vertical=ang((lens.cx, -0.5), (lens.cx, H - 0.5)),
                diagonal=ang((-0.5, -0.5), (W - 0.5, H - 0.5)),
                horizontal_through_centre_row=ang((-0.5, (H - 1) / 2), (W - 0.5, (H - 1) / 2)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="skip model comparison")
    args = ap.parse_args()
    REV.mkdir(parents=True, exist_ok=True)
    eps = json.loads((WORK / "epochs.json").read_text())
    mot = json.loads((WORK / "motion.json").read_text())
    meds_bgr = {e: cv2.imread(str(WORK / f"median_{e}.png")) for e in fit.SEEDS}
    meds = {e: fit.gray(m) for e, m in meds_bgr.items()}
    metrics = {}

    # model comparison by leave-one-corner-out
    if not args.quick:
        comp = {}
        for free in VARIANTS:
            m, corners, edges, straight, r, cov, _ = fit.calibrate(meds, free=free, verbose=False)
            l = loo(meds, free)
            le = np.array([x["err_px"] for x in l])
            comp[",".join(free)] = dict(f=m.lens["f"], cx=m.lens["cx"], cy=m.lens["cy"], k=m.lens["k"].tolist(),
                                       loo_median_px=float(np.median(le)), loo_max_px=float(le.max()), loo=l,
                                       fov=fov(m.lens_obj()),
                                       edge_abs_median_px=float(np.median(np.concatenate([np.abs(fit.edge_resid_px(m, e, edges[e])) for e in edges]))))
            print(",".join(free), {k: v for k, v in comp[",".join(free)].items() if k != "loo"})
        metrics["model_comparison"] = comp

    model, corners, edges, straight, r, cov, _ = fit.calibrate(meds, free=FREE, verbose=True)
    sd = np.sqrt(np.diag(cov))
    names = ["f", "cx", "cy", "k1", "k2"]
    metrics["formal_std"] = dict(zip(names, map(float, sd[:5])))
    lens = model.lens_obj()
    metrics["fov_deg"] = fov(lens)
    print("fov", metrics["fov_deg"])

    # residuals on the fitted data
    fitres = {}
    for e in model.epochs:
        rr = np.abs(fit.edge_resid_px(model, e, edges[e]))
        gw = np.array([[u, v, 0] for (u, v) in corners[e]], float)
        cr = np.linalg.norm(model.project(e, gw)[0] - np.array(list(corners[e].values())), axis=1)
        cam = cam_of(model, e)
        pl = {}
        for k, pts in straight[e].items():
            if len(pts) < 8:
                continue
            rs, n = fit.straight_resid(lens, pts)
            pl[k] = dict(n=len(pts), rms_px=float(np.sqrt(np.mean(rs ** 2))))
            if k in fit.VERTICAL:
                pl[k]["angle_to_floor_normal_deg"] = float(np.degrees(np.arcsin(abs(n @ cam.up_cam))))
        fitres[e] = dict(corners_px=dict((f"{u},{v}", [round(float(c), 2) for c in p]) for (u, v), p in corners[e].items()),
                         corner_err_px=dict((f"{u},{v}", float(x)) for (u, v), x in zip(corners[e], cr)),
                         edge_n=len(rr), edge_abs_median_px=float(np.median(rr)), edge_abs_p95_px=float(np.percentile(rr, 95)),
                         plumb_lines=pl, camera_center_tiles=cam.center.tolist(), height_tiles=cam.height)
    metrics["fit"] = fitres

    # held-out 1: leave one corner out
    l = loo(meds, FREE)
    le = np.array([x["err_px"] for x in l])
    metrics["loo_corners"] = dict(per_corner=l, median_px=float(np.median(le)), p95_px=float(np.percentile(le, 95)), max_px=float(le.max()))
    print("loo", metrics["loo_corners"]["median_px"], metrics["loo_corners"]["max_px"])

    # held-out 2: every empty frame
    rows = frame_corners(model, eps, mot)
    hf = {}
    for e in model.epochs:
        d = np.array([[x["dx"], x["dy"]] for x in rows if x["epoch"] == e])
        n = np.linalg.norm(d, axis=1)
        good = n < 8  # cornerSubPix slid off (bowl or cat over the corner, lamp glare)
        hf[e] = dict(n=int(len(n)), n_rejected=int((~good).sum()), median_px=float(np.median(n[good])),
                     p95_px=float(np.percentile(n[good], 95)))
        # drift: per corner, offset in the first vs last quarter of the epoch
        drift = {}
        for uv in fit.SEEDS[e]:
            s = [x for x in rows if x["epoch"] == e and tuple(x["corner"]) == uv and np.hypot(x["dx"], x["dy"]) < 8]
            s.sort(key=lambda x: x["t"])
            q = max(1, len(s) // 4)
            a = np.mean([[x["dx"], x["dy"]] for x in s[:q]], 0); b = np.mean([[x["dx"], x["dy"]] for x in s[-q:]], 0)
            drift[f"{uv[0]},{uv[1]}"] = dict(first_quarter=a.round(2).tolist(), last_quarter=b.round(2).tolist(),
                                             shift_px=float(np.linalg.norm(b - a)))
        hf[e]["drift"] = drift
    metrics["heldout_frames"] = hf
    (REV / "frame_corners.json").write_text(json.dumps(rows))
    print("heldout frames", {e: {k: v for k, v in x.items() if k != "drift"} for e, x in hf.items()})

    # overlays on frames from different times
    picks = []
    for ep in eps:
        negs = [i for i in range(ep["first"], ep["last"] + 1) if mot[i]["kind"] == "neg"]
        clips = [i for i in range(ep["first"], ep["last"] + 1) if mot[i]["kind"] == "clip"]
        picks += [negs[0], negs[len(negs) // 2], negs[-1], clips[len(clips) // 3]]
        if ep["name"] == "B":
            picks += [negs[len(negs) // 4], negs[3 * len(negs) // 4]]
    for i in picks:
        o = mot[i]
        e = next(ep["name"] for ep in eps if ep["first"] <= i <= ep["last"])
        img = cv2.imread(o["path"])
        cam = cam_of(model, e)
        draw_grid(img, cam, corners=corners[e])
        stamp(img, f"epoch {e}  {o['kind']}  t={o['t']}  green: reprojected tile grid, red +: projected corner, yellow o: detected")
        cv2.imwrite(str(REV / f"overlay_{e}_{o['t']}_{o['kind']}.jpg"), img, [cv2.IMWRITE_JPEG_QUALITY, 88])

    # the camera move: epoch-A grid drawn on the last A frame and on the first B frame
    a, b = eps[0], eps[1]
    pair = []
    for i in (a["last"], b["first"]):
        img = cv2.imread(mot[i]["path"])
        draw_grid(img, cam_of(model, "A"), color=(0, 255, 0))
        draw_grid(img, cam_of(model, "B"), color=(255, 0, 255))
        pair.append(stamp(cv2.resize(img, (1280, 720), interpolation=cv2.INTER_AREA), f"t={mot[i]['t']}: green = epoch A pose, magenta = epoch B pose"))
    cv2.imwrite(str(REV / "camera_move_A_to_B.jpg"), np.hstack(pair), [cv2.IMWRITE_JPEG_QUALITY, 88])

    # plumb lines in virtual pinhole views
    metrics["pinhole_lines"] = {}
    for e in model.epochs:
        metrics["pinhole_lines"][e] = dict(
            wide=pinhole_review(model, meds_bgr, straight, e, f"wide_{e}", (0, 0, 2559, 1439), (1920, 1080)),
            door=pinhole_review(model, meds_bgr, straight, e, f"door_{e}", (0, 0, 2559, 700), (1600, 800)))
        # same median, distorted, with the traced edges for comparison
        img = meds_bgr[e].copy()
        for pts in straight[e].values():
            for p in pts:
                cv2.circle(img, (int(p[0]), int(p[1])), 3, (255, 255, 0), -1)
        draw_grid(img, cam_of(model, e))
        cv2.imwrite(str(REV / f"distorted_{e}.jpg"), stamp(img, f"distorted median, epoch {e}"), [cv2.IMWRITE_JPEG_QUALITY, 88])

    write_json(model, eps, cov, metrics)
    (REV / "metrics.json").write_text(json.dumps(metrics, indent=1, default=float))


def write_json(model, eps, cov, metrics):
    L = model.lens
    out = dict(
        camera="Tapo C120 food camera (protect/tp-link-tapo-c120), 2560x1440",
        width=fit.W, height=fit.H,
        model="kannala_brandt",
        model_note="theta_d = theta(1+k1 t^2+k2 t^4+k3 t^6+k4 t^8); identical to cv2.fisheye (K, D) for theta < 90 deg; pixel (0,0) = centre of the top-left pixel",
        lens=dict(fx=L["f"], fy=L["f"], cx=L["cx"], cy=L["cy"], D=L["k"].tolist(),
                  K=[[L["f"], 0, L["cx"]], [0, L["f"], L["cy"]], [0, 0, 1]], free=list(FREE),
                  formal_std=metrics.get("formal_std")),
        fov_deg=metrics.get("fov_deg"),
        units="tiles: 1.0 = one floor tile edge. Not metric; see metric_guess.",
        world=("Floor = plane z=0, z up. x, y run along the two tile-edge directions; origin = the tile corner just "
               "left of the water bowl in epoch B (X1); +x towards the corner below/right of it (X4), +y towards the "
               "corner by the door (X2). Tile [i,i+1]x[j,j+1] is dark brown when i+j is even."),
        pose_convention="X_cam = R @ X_world + t (OpenCV camera: x right, y down, z forward)",
        epochs=[],
        metric_guess=dict(tile_m=0.457, range_m=[0.40, 0.52],
                          basis=("GUESS, not measured: nothing of standard size is cleanly in view. The fitted camera "
                                 "height is ~0.78 tile; the brief says the camera is ~30-40 cm above the floor, which "
                                 "fits 18-inch (0.457 m) or 50 cm tiles. Measure one tile edge to replace this.")),
        validation={k: metrics[k] for k in ("loo_corners", "heldout_frames") if k in metrics},
    )
    for ep in eps:
        e = ep["name"]
        R = _rodrigues(model.pose[e][0]); t = model.pose[e][1]
        C = -R.T @ t
        out["epochs"].append(dict(name=e, start_ms=ep["start_ms"], end_ms=ep["end_ms"], R=R.tolist(), t=t.tolist(),
                                  grid_corners_px=metrics["fit"][e]["corners_px"],
                                  rvec=model.pose[e][0].tolist(), camera_center=C.tolist(), height_tiles=float(C[2]),
                                  pitch_down_deg=float(np.degrees(np.arcsin(-R[2, 2]))),
                                  roll_deg=float(np.degrees(np.arctan2(R[0, 2], -R[1, 2]))),
                                  n_negative_frames=ep["n_neg"], n_clip_dirs=ep["n_clip"]))
    out["epoch_gap_note"] = ("Clip start times in [A.end_ms, B.start_ms) have no calibration: the camera was being "
                             "moved by hand (clip at A.end_ms shows it).")
    txt = json.dumps(out, indent=1)
    OUT.write_text(txt)
    shutil.copy(OUT, Path(__file__).with_name("tapo_c120.json"))
    print("wrote", OUT)


if __name__ == "__main__":
    main()
