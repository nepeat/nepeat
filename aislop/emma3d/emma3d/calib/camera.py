"""Calibrated food camera: Kannala-Brandt (OpenCV fisheye) lens + floor plane.

Conventions
- Pixels: OpenCV, (0, 0) is the centre of the top-left pixel; frames are 2560x1440.
- Camera frame: OpenCV (x right, y down, z forward).
- World frame: the tile floor. Units are TILES (one square tile edge = 1.0), z up, the floor is z = 0.
  Origin and axes are a fixed tile corner and the two tile-edge directions (see tapo_c120.json "world").
- Pose: X_cam = R @ X_world + t (world -> camera), camera centre C = -R.T @ t.
- Lens: theta_d = theta (1 + k1 theta^2 + k2 theta^4 + k3 theta^6 + k4 theta^8),
  u = fx theta_d cos(phi) + cx, v = fy theta_d sin(phi) + cy. Same as cv2.fisheye for theta < 90 deg,
  so K and D can be fed to cv2.fisheye / gsplat's "fisheye" camera model unchanged.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
DEFAULT_JSON = HERE / "tapo_c120.json"


def _rodrigues(rvec):
    rvec = np.asarray(rvec, float)
    th = np.linalg.norm(rvec)
    if th < 1e-12:
        return np.eye(3)
    k = rvec / th
    Kx = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + np.sin(th) * Kx + (1 - np.cos(th)) * Kx @ Kx


@dataclass
class Lens:
    fx: float
    fy: float
    cx: float
    cy: float
    k: np.ndarray  # (4,) k1..k4
    width: int = 2560
    height: int = 1440

    @property
    def K(self):
        return np.array([[self.fx, 0, self.cx], [0, self.fy, self.cy], [0, 0, 1.0]])

    def _dist(self, th):
        t2 = th * th
        k1, k2, k3, k4 = self.k
        return th * (1 + t2 * (k1 + t2 * (k2 + t2 * (k3 + t2 * k4))))

    def _ddist(self, th):
        t2 = th * th
        k1, k2, k3, k4 = self.k
        return 1 + t2 * (3 * k1 + t2 * (5 * k2 + t2 * (7 * k3 + t2 * 9 * k4)))

    def project(self, X):
        """Camera-frame points or directions (...,3) -> pixels (...,2). Works past 90 deg."""
        X = np.asarray(X, float)
        r = np.hypot(X[..., 0], X[..., 1])
        th = np.arctan2(r, X[..., 2])
        s = np.where(r > 1e-12, self._dist(th) / np.maximum(r, 1e-12), 1.0 / np.maximum(X[..., 2], 1e-12))
        return np.stack([self.fx * s * X[..., 0] + self.cx, self.fy * s * X[..., 1] + self.cy], -1)

    def unproject(self, uv):
        """Pixels (...,2) -> unit rays (...,3) in the camera frame (Newton on theta)."""
        uv = np.asarray(uv, float)
        mx = (uv[..., 0] - self.cx) / self.fx
        my = (uv[..., 1] - self.cy) / self.fy
        thd = np.hypot(mx, my)
        th = thd.copy()
        for _ in range(20):
            th = th - (self._dist(th) - thd) / self._ddist(th)
            th = np.clip(th, 0.0, np.pi)
        s = np.where(thd > 1e-12, np.sin(th) / np.maximum(thd, 1e-12), 1.0)
        return np.stack([mx * s, my * s, np.cos(th)], -1)


@dataclass
class Camera:
    lens: Lens
    R: np.ndarray  # world -> camera rotation
    t: np.ndarray  # world -> camera translation (tile units)
    name: str = ""

    @property
    def center(self):
        return -self.R.T @ self.t

    @property
    def height(self):
        """Camera centre above the floor, tile units."""
        return float(self.center[2])

    def project_world(self, Xw):
        Xc = np.asarray(Xw, float) @ self.R.T + self.t
        return self.lens.project(Xc), Xc[..., 2]

    def ray_world(self, uv):
        """Pixels -> unit rays in world coordinates (origin = self.center)."""
        return self.lens.unproject(uv) @ self.R  # (R.T @ d) for row vectors

    def floor_point(self, uv, z=0.0):
        """Pixels -> (...,3) world point where the ray meets the plane z (tile units); NaN if it never does."""
        d = self.ray_world(uv)
        C = self.center
        s = (z - C[2]) / np.where(np.abs(d[..., 2]) > 1e-12, d[..., 2], np.nan)
        s = np.where(s > 0, s, np.nan)
        return C + s[..., None] * d

    def floor_distance(self, uv, z=0.0):
        """Distance in tiles from the camera centre to the floor point, and its horizontal part."""
        P = self.floor_point(uv, z)
        D = P - self.center
        return np.linalg.norm(D, axis=-1), np.linalg.norm(D[..., :2], axis=-1)

    @property
    def up_cam(self):
        """World +z (up) expressed in the camera frame."""
        return self.R[:, 2]


def virtual_rotation(z_dir, up_cam=None):
    """Rotation R_vc (camera -> virtual) whose optical axis is z_dir (camera frame).
    Roll: virtual -y follows up_cam (e.g. Camera.up_cam for gravity-upright crops); default keeps the
    camera's own y axis as close as possible."""
    z = np.asarray(z_dir, float)
    z = z / np.linalg.norm(z)
    down = -np.asarray(up_cam, float) if up_cam is not None else np.array([0.0, 1.0, 0.0])
    y = down - z * (down @ z)
    if np.linalg.norm(y) < 1e-6:
        y = np.array([0.0, 1.0, 0.0]) - z * z[1]
    y = y / np.linalg.norm(y)
    x = np.cross(y, z)
    return np.stack([x, y, z])  # rows: virtual axes in camera coords


def virtual_crop(image, lens: Lens, box, out_size=(1024, 1024), margin=0.1, up_cam=None,
                 interp=None, border_value=0):
    """Undistorted perspective crop around a box in the distorted frame.

    box: (x0, y0, x1, y1) in distorted pixels. Returns dict with
      image  (H,W,...) crop (None if image is None), valid (H,W) bool (False where the ray leaves the sensor),
      K      3x3 pinhole intrinsics of the crop (OpenCV pixel convention),
      R      3x3 rotation camera -> virtual (X_virtual = R @ X_cam), so crop pixel p has camera ray R.T @ K^-1 [p,1],
      map    (H,W,2) float32 distorted-frame pixel for every crop pixel (what cv2.remap samples).
    The focal length is chosen so the whole box (plus margin) fits; aspect ratio of pixels is 1.
    """
    import cv2
    W, H = out_size
    x0, y0, x1, y1 = map(float, box)
    n = 16
    tt = np.linspace(0, 1, n)
    per = np.concatenate([np.stack([x0 + (x1 - x0) * tt, np.full(n, y0)], 1),
                          np.stack([x0 + (x1 - x0) * tt, np.full(n, y1)], 1),
                          np.stack([np.full(n, x0), y0 + (y1 - y0) * tt], 1),
                          np.stack([np.full(n, x1), y0 + (y1 - y0) * tt], 1)])
    rays = lens.unproject(per)
    zc = lens.unproject(np.array([(x0 + x1) / 2, (y0 + y1) / 2]))
    zc = zc + rays.mean(0)
    Rv = virtual_rotation(zc, up_cam)
    v = rays @ Rv.T
    if np.any(v[:, 2] <= 1e-3):
        raise ValueError("box spans >= 180 deg from the crop axis")
    tx = np.max(np.abs(v[:, 0] / v[:, 2])) * (1 + margin)
    ty = np.max(np.abs(v[:, 1] / v[:, 2])) * (1 + margin)
    f = min((W / 2) / tx, (H / 2) / ty)
    K = np.array([[f, 0, (W - 1) / 2], [0, f, (H - 1) / 2], [0, 0, 1.0]])
    uu, vv = np.meshgrid(np.arange(W, dtype=float), np.arange(H, dtype=float))
    d = np.stack([(uu - K[0, 2]) / f, (vv - K[1, 2]) / f, np.ones_like(uu)], -1) @ Rv  # camera rays
    m = lens.project(d).astype(np.float32)
    valid = (m[..., 0] >= -0.5) & (m[..., 0] <= lens.width - 0.5) & (m[..., 1] >= -0.5) & (m[..., 1] <= lens.height - 0.5)
    out = None
    if image is not None:
        out = cv2.remap(image, m[..., 0], m[..., 1], interp if interp is not None else cv2.INTER_LINEAR,
                        borderMode=cv2.BORDER_CONSTANT, borderValue=border_value)
    return dict(image=out, valid=valid, K=K, R=Rv, map=m)


def load(path=None, epoch=None, t_ms=None) -> Camera:
    """Load the calibration. Pick the extrinsic epoch by name or by a clip timestamp (ms since epoch);
    default is the latest epoch."""
    cfg = json.loads(Path(path or DEFAULT_JSON).read_text())
    L = cfg["lens"]
    lens = Lens(L["fx"], L["fy"], L["cx"], L["cy"], np.array(L["D"], float), cfg["width"], cfg["height"])
    eps = cfg["epochs"]
    if epoch is None:
        epoch = eps[-1]["name"]
        if t_ms is not None:
            for e in eps:
                if e["start_ms"] <= t_ms < e["end_ms"]:
                    epoch = e["name"]
    e = next(e for e in eps if e["name"] == epoch)
    return Camera(lens, np.array(e["R"], float), np.array(e["t"], float), epoch)


def epoch_of(t_ms, path=None):
    cfg = json.loads(Path(path or DEFAULT_JSON).read_text())
    for e in cfg["epochs"]:
        if e["start_ms"] <= t_ms < e["end_ms"]:
            return e["name"]
    return None
