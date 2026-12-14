# emma3d — a 3D model of Emma

Goal (owner, 2026-12-13): research how to build a 3D model of Emma (the cat) from the food-camera
footage and the photo gallery, then build it.

Inputs are read-only and live in ../emmanet/data (NVR clips + frames, emma.pet photos). Everything
heavy here goes under data/ (gitignored): data/src (third-party clones), data/weights, data/sets
(curated frames + masks), data/out (results).

## Layout
- env/       GPU environment recipe for this NixOS box
- research/  what we found: recon.md (measured reconstruction), generative.md (image-to-3D), data.md (what the footage holds)
- data/      gitignored

## Rules for anything run here
- heavy jobs inside `systemd-run --user --scope -p MemoryMax=…G -p MemorySwapMax=0` (the host has OOM'd before)
- GPU jobs over 3 GB under `flock data/gpu.lock` (one 3090, shared with the owner's live services)
- Emma's images and home footage never leave this machine

## Status
- 2026-12-13: phase 1 done. env/ works (FHS container + uv venvs, smoke test passes). Research verdicts in
  research/generative.md (TRELLIS multi-image + ReconViaGen tonight) and research/recon.md (full articulated route =
  floor-anchored SMAL track + Gaussian avatar, ~40 h; the rigid-loaf shortcut is dead). Data: 484 hand-labelled
  food-camera cut-outs, 225 gallery photos, two hero sets (research/data.md).
- Food camera calibrated from the tile floor (emma3d/calib, ~1 px; the camera was nudged once at 05:02 on 11-26,
  so two poses share one lens). Lengths are in tile units: nobody has measured a tile yet.
- 2026-12-14 night: generative base built (research/gen-results.md). data/out/gen/BEST/{walk,loaf} = v2:
  ReconViaGen geometry (one head, four legs, tail) with TRELLIS appearance (her soft palette). Splat + mesh each.
  Weak points: generic bowed face, smooth slim fur shell, thin tail, belly and rear-of-loaf invented.
- Refinement on real frames (research/refine-results.md): floor-anchored registration works (one global scale,
  renders land on the real cat). Fusing sightings failed twice and the base was kept both times:
  averaging ~100 sightings gives beige mush (PSNR up, looks worse); best-sighting-per-patch gives sharp but marbled
  fur. Cause: her pose differs in every sighting and only her outline is aligned.
- Offline viewer: viewer/ (PlayCanvas engine, `viewer/serve <ply>`).
- Rounds 3-5 of refinement: 8 real keyframes with view-dependent colour (SH) give "real fur" splat variants
  (data/out/final, viewer/). Each keyframe reproduces itself; held-out DINO still favours the generated base on walk.
  At viewing size the real-fur splats are harsh and speckled (confirmed NOT a viewer bug: gsplat matches the viewer).
- Fur layer on the splat (emma3d/fur): soft wisps; the base outline was barely smaller than her masks.

## Direction since 2026-12-14 morning (owner)
"use this as a basis for painting the model. we'll need to model cat bones, cat fur, and texture the fur overall."
Target: a rigged asset in Blender: skeleton + skinning, strand-fur groom, one complete painted texture.

State (2026-12-14, ~06:40 local):
- env/blender: Blender 5.2.3 headless, Cycles on the 3090 (CUDA/OptiX).
- data/out/asset/: rest mesh (22k verts, 7 UV islands, canonical frame Z-up, metres by the tile GUESS),
  asset_frame.json (transforms to the generator's asset frame, so every existing registration still applies),
  emma.blend (armature + skinned mesh + painted texture + strand fur + pose actions), emma_rigged.glb, renders/.
  One command rebuilds: emma3d/asset/assemble.sh.
- data/out/rig/: 35-bone SMAL cat skeleton fitted to the asset (emma3d/rig). Head is rigid on the head bone.
  poses.jsonl: her pose in 197 registered walking/standing frames (outline overlap 0.755 rigid -> 0.85 posed;
  a fit, not validation). Grounded display poses + "stand" and "alert". A full sit crumples (plain LBS).
- data/out/paint/: 4k texture from 8 real keyframes in 16 big regions, Poisson-blended (emma3d/paint).
  Many-sighting fusion is still unsolved: silhouette-fitted poses align her outline, not her coat
  (held-out DINO got worse with more posed sightings). Needs pose refinement against interior features.
- data/out/fur/groom/: Blender hair-curves groom, ~350k strands in three layers, coloured from the texture at
  the root, shader calibrated so dark stays dark (emma3d/fur/groom.py, groom.json). In warm light the left-side
  render next to the real left-side frame is the first thing that looks like her.
- Head: the generated body head was a featureless blob. New head = TRELLIS single-image head from a gallery
  portrait (data/out/head), warped to her landmarks over 7 portraits and painted with her real portraits
  (data/out/paint/head). Depth of the face is a guess: the gallery has no profile or back-of-head photo.
  Graft onto the body, eye spheres, re-bind, re-groom, re-assemble: in progress (emma3d/asset/graft_head.py).

Would help most, from the owner: a few sharp photos around her head (both profiles, back, top), and the
length of one floor tile edge.
