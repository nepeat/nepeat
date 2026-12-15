"""Undistort a food-camera frame to a pinhole image with the same K (base venv), for overlays with pinhole renders.
  env/run base python -m emma3d.asset.fc_undistort FRAME.jpg OUT.png [--ts MS] [--cam OUT.json]
--cam writes the pinhole camera (K, R, t world->OpenCV camera, size, epoch) for that clip time."""
from __future__ import annotations

import argparse
import json

import cv2
import numpy as np

from emma3d.calib import camera


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('frame'); ap.add_argument('out')
    ap.add_argument('--ts', type=int, default=None)
    ap.add_argument('--cam', default=None)
    a = ap.parse_args()
    cam = camera.load(t_ms=a.ts)
    L = cam.lens
    img = cv2.imread(a.frame)
    K = L.K; D = np.array(L.k, float).reshape(4, 1)
    und = cv2.fisheye.undistortImage(img, K, D, Knew=K, new_size=(img.shape[1], img.shape[0]))
    cv2.imwrite(a.out, und)
    if a.cam:
        json.dump(dict(K=K.tolist(), R=np.asarray(cam.R).tolist(), t=np.asarray(cam.t).ravel().tolist(),
                       W=img.shape[1], H=img.shape[0], epoch=str(getattr(cam, 'epoch', getattr(cam, 'name', '')))), open(a.cam, 'w'), indent=1)


if __name__ == '__main__':
    main()
