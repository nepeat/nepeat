"""Food-camera calibration: Kannala-Brandt lens + tile-floor plane (units: tiles). See camera.py.

    from emma3d.calib import load
    cam = load(t_ms=frame_ts_ms)        # or load(epoch="B")
    rays = cam.lens.unproject(px)       # pixel -> unit ray (camera frame)
    P = cam.floor_point(px)             # pixel -> floor point (x, y, 0) in tiles
    crop = virtual_crop(img, cam.lens, box, (1024, 1024), up_cam=cam.up_cam)  # image, K, R, map, valid
"""
from .camera import Camera, Lens, epoch_of, load, virtual_crop, virtual_rotation  # noqa: F401
