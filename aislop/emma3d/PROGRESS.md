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

State (2026-12-14, ~09:00 local): first complete rigged, furred, painted Emma.
- THE ASSET: data/out/asset/ (README.md there is the guide). emma.blend = armature + skinned mesh + three 4k
  textures + strand fur (six hair objects) + display poses as actions; emma_rigged.glb = the same without fur;
  renders/ = turntable_stand.mp4, turntable_alert.mp4, hero_alert.png, head_vs_portraits.jpg.
  Rebuild chain: graft_head.sh -> head_refine.py -> rig.build -> rig.display -> fur/groom.py -> asset/assemble.sh.
  Browser: viewer/serve data/out/asset/emma_rigged.glb (pose buttons) or viewer/serve data/out/final (splats).
- Body: generated shape (ReconViaGen), 35-bone fitted SMAL skeleton with a rigid head (emma3d/rig), texture from 8
  real food-camera keyframes in 16 regions + generated fill (emma3d/paint), strand fur coloured from the texture
  with a shader calibrated so dark stays dark (emma3d/fur). In warm light the left side matches the real frame.
- Head: generated from one gallery portrait (emma3d/head), warped so eyes, nose, chin and ears sit where hers do
  in the frontal plane (asset/head_refine.py, head_fit.md), grafted (asset/graft_head.py). Face texture and eyes
  are her real portraits (paint/head31.py). On the face the photograph IS the fur: no strands over it, strands
  fade in at cheeks, crown, ears and throat. From portrait p24's camera it is her.
- Known faults: from the side the face is a flat disc (no profile or back-of-head photo exists, depth is a guess);
  cheeks too narrow (2.22 vs her 2.93 eye distances); looks up slightly in "stand"; neck stretches on head lift;
  a full sit crumples (plain skinning); thin-fur glow spots on the hind legs; a seam at the neck in the bare GLB.
- Unsolved research problem: fusing MANY sightings. Averaging blurs, per-patch selection marbles, and
  silhouette-fitted rig poses align her outline but not her coat (held-out DINO got worse with more sightings).
  Next step would be pose refinement against interior features (patch edges, eyes, ears), not outlines.
- Lengths are in metres by a GUESSED 0.457 m floor tile.

Would help most, from the owner: sharp photos around her head (both profiles, back, top), and the length of one
floor tile edge.
