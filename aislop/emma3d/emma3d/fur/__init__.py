"""Fur track: give the generated splat of Emma the volume of a long-haired cat, sized from her real silhouettes.

body.py     body frame (nose / left / up, in tiles), body regions, outward normals, visible-surface roots
measure.py  silhouette deficit per region and view: real mask vs rigid render on registered food-camera frames
grow.py     grow a layer of soft, elongated fur Gaussians rooted on the surface (+ parent-index mapping); CLI
verify.py   held-out silhouette overlap, tail width, overlays, base-vs-fur turntables
"""
