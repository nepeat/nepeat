"""Refinement track: pull a generated splat of Emma back to the real cat ("measured where seen, generated where unseen").

splat.py     load / save / render 3DGS .ply with gsplat (matches TRELLIS' own mip-splatting renderer)
frames.py    food-camera sightings -> undistorted, gravity-upright pinhole crops with mask, valid map, K, world->crop pose
register.py  floor-constrained render-and-compare registration (one global scale, per-frame x, y, yaw, small tilt)
fuse.py      progressive colour fusion: State (splat + per-Gaussian evidence) + sightings -> State
run.py       the whole pipeline for one generated asset -> data/out/refine/<run>/
"""
