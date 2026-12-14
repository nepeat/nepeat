"""Self-test of the calibration module: python -m emma3d.calib.selftest  (exits non-zero on failure)."""
from __future__ import annotations

import sys

import cv2
import numpy as np

from .camera import epoch_of, load, virtual_crop


def check(name, ok, detail):
    print(f"{'PASS' if ok else 'FAIL'}  {name}: {detail}")
    return ok


def main():
    ok = True
    rng = np.random.default_rng(0)
    for ep in ("A", "B"):
        cam = load(epoch=ep)
        L = cam.lens
        uv = np.stack(np.meshgrid(np.linspace(0, L.width - 1, 64), np.linspace(0, L.height - 1, 36)), -1).reshape(-1, 2)
        rays = L.unproject(uv)
        e = np.abs(L.project(rays) - uv).max()
        ok &= check(f"{ep} project(unproject(px)) round trip", e < 1e-6, f"max {e:.2e} px")
        ok &= check(f"{ep} unit rays", np.abs(np.linalg.norm(rays, axis=1) - 1).max() < 1e-9, "")
        # same as OpenCV fisheye where it is defined
        X = rays[rays[:, 2] > 0.1] * rng.uniform(0.5, 5, (int((rays[:, 2] > 0.1).sum()), 1))
        cvp, _ = cv2.fisheye.projectPoints(X.reshape(-1, 1, 3), np.zeros(3), np.zeros(3), L.K, L.k.reshape(4, 1))
        e = np.abs(cvp.reshape(-1, 2) - L.project(X)).max()
        ok &= check(f"{ep} matches cv2.fisheye.projectPoints", e < 1e-4, f"max {e:.2e} px")
        # floor: integer tile corners come back as integers
        g = np.stack(np.meshgrid(np.arange(-1, 3), np.arange(-1, 3)), -1).reshape(-1, 2)
        Xw = np.concatenate([g, np.zeros((len(g), 1))], 1).astype(float)
        px, z = cam.project_world(Xw)
        vis = (z > 0) & (px[:, 0] >= 0) & (px[:, 0] < L.width) & (px[:, 1] >= 0) & (px[:, 1] < L.height)
        back = cam.floor_point(px[vis])
        e = np.abs(back - Xw[vis]).max()
        ok &= check(f"{ep} floor_point(project(corner)) round trip", e < 1e-6, f"{vis.sum()} corners, max {e:.2e} tiles")
        d3, dh = cam.floor_distance(px[vis])
        ok &= check(f"{ep} floor distance consistent", np.allclose(d3 ** 2, dh ** 2 + cam.height ** 2), f"h={cam.height:.3f} tiles")
        # virtual pinhole crop: crop pixel -> ray (K, R) -> distorted pixel == remap map
        for box in ((800, 300, 1500, 1300), (2000, 0, 2560, 900), (0, 600, 700, 1440)):
            vc = virtual_crop(None, L, box, out_size=(512, 384), up_cam=cam.up_cam)
            K, Rv, m = vc["K"], vc["R"], vc["map"]
            p = np.stack([rng.uniform(0, 511, 200), rng.uniform(0, 383, 200)], 1)
            ray = np.concatenate([(p - K[:2, 2]) / K[0, 0], np.ones((200, 1))], 1) @ Rv
            q = L.project(ray)
            pi = np.round(p).astype(int)
            ray_i = np.concatenate([(pi - K[:2, 2]) / K[0, 0], np.ones((200, 1))], 1) @ Rv
            e = np.abs(L.project(ray_i) - m[pi[:, 1], pi[:, 0]]).max()
            ok &= check(f"{ep} crop {box} map == project(R^T K^-1 p)", e < 1e-2, f"max {e:.2e} px (float32 map)")
            # world point -> crop pixel via K,R  ==  world point -> distorted pixel, sampled through the map
            Xc = ray * rng.uniform(1, 4, (200, 1))
            pc = (Xc @ Rv.T)
            pc = pc[:, :2] / pc[:, 2:] * K[0, 0] + K[:2, 2]
            e = np.abs(pc - p).max()
            ok &= check(f"{ep} crop {box} pinhole projection inverse", e < 1e-6, f"max {e:.2e} px")
            ok &= check(f"{ep} crop {box} orthonormal R", np.allclose(Rv @ Rv.T, np.eye(3)) and np.linalg.det(Rv) > 0, "")
            # the box corners land inside the crop
            bc = L.unproject(np.array([[box[0], box[1]], [box[2], box[1]], [box[0], box[3]], [box[2], box[3]]], float)) @ Rv.T
            bp = bc[:, :2] / bc[:, 2:] * K[0, 0] + K[:2, 2]
            inside = (bp >= -0.5).all() and (bp[:, 0] <= 511.5).all() and (bp[:, 1] <= 383.5).all()
            ok &= check(f"{ep} crop {box} contains the box", inside, f"f={K[0, 0]:.1f}, valid {vc['valid'].mean():.2f}")
    # epochs by time
    camA, camB = load(epoch="A"), load(epoch="B")
    ok &= check("epoch_of picks A early, B late", epoch_of(1795685587109) == "A" and epoch_of(1795776747109) == "B", "")
    ok &= check("the two epochs share one camera position", np.linalg.norm(camA.center - camB.center) < 0.02,
                f"|dC| = {np.linalg.norm(camA.center - camB.center):.4f} tiles")
    print("ALL PASS" if ok else "SOME FAILED")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
