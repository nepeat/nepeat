# emma3d — a 3D model of Emma

Goal (owner, 2026-12-13): research how to build a 3D model of Emma (the cat) from the food-camera
footage and the photo gallery, then build it.

Inputs are read-only and live in ../emmanet/data (NVR clips + frames, emma.pet photos). Everything
heavy here goes under data/ (gitignored): data/src (third-party clones), data/weights, data/sets
(curated frames + masks), data/out (results).


## Round 2: owner rejected v3.2 (2026-12-14, afternoon)

The owner looked at the v3.2 renders and said: "why does her head look like that", "her overall neck feels odd",
"the fur fluff is super wrong". Compared at full size with gallery photos, all three hold:

- **Head:** generated from one frontal portrait, so depth is invented; the photo region carries no strands and ends
  in a hard edge (mask look); ears tall and upright; the display poses point her nose at the ceiling.
- **Neck:** a thin stalk with a groove, a flap under the chin and a hole at the shoulder; real Emma shows no neck
  at all, the head sits in a thick ruff. The neck tile is brownish where she is white.
- **Fur:** 12 mm back coat and 27 mm tail against several centimetres of dense, laid-down plush on the real cat;
  sparse fill plus wiry guard hairs; skin shrunk without the fur filling back, so she reads thin and leggy.
- **Correction:** "no profile or back-of-head photo exists" was false. It held only for the 7 portraits used in
  round one. The gallery (data/sets/photos, 225) has sharp 3/4, profile and rear views, e.g. the DSLR series
  `ph_2021031x-7N5A*`. Cheek width in photos (2.93 eye distances) is mostly fur, not skull.
- **Rule for judging:** side-by-side with a real photo from a matching camera, at close framing, from views the
  model was not fitted to. Round one was judged from too far and from the fitted camera.

### Result: asset v4 (2026-12-15, early morning)

THE ASSET is now data/out/asset_v4/final/: `emma_v4.blend` (armature, skinned mesh, three 4k texture tiles, strand
fur, poses as actions; opens in "stand"), `emma_rigged_v4.glb` (no fur, 11 actions), `models.json` for the viewer
(`viewer/serve` opens v4 first, v3.2 second). Renders: data/out/asset_v4/renders/emma_v4_*.png (both sides, both
3/4 fronts, front portrait, rear 3/4; 384 samples, no denoiser). v3.2 stays in data/out/asset/ untouched.

What changed against v3.2, each judged side by side with a photo from a matching camera:
- Head: regenerated from several real views, measured against the gallery with fitted cameras, grafted; its fur
  outline sits within -1.5..+0.3 mm of her matte in the fitted views. Eyeballs re-seated on the eye landmarks.
- Neck: no stalk any more; the head sits in a thick ruff, the nape dips 14 mm in "stand" (hers 15), gaze level.
- Body: measured with her head as ruler on 8 photos (paint/head2/body_ruler.md); back raised 33-40 mm, tail and plume
  longer and thicker. Overlap with 141 food-camera outlines 0.75 -> 0.83 after refitting the poses.
- Paint: gallery photos, one photo per region (right side from IMG_3207 alone, left from IMG_1239), white-normalised;
  forelegs and paws white, collar removed; a hue gate (paint/hue_gate.py) removes blue and green casts from screens
  and windows. Her dark patches are about 1/15-1/25 as reflective as her white fur; the model is inside that range.
- Fur: dense strands grown out to the measured outline; skin sunk by the coat depth except on the rump. The owner
  renders are raw: the denoiser had been painting the sub-pixel strands into brush strokes.

Known faults, roughly by how much they show:
- Eyes: round, wide open, with a dark ring about 1 mm wide, so she looks startled; the lids should cut the iris.
- Coat reads as long smooth sweeps rather than separate locks.
- Against IMG_3207 (level side): overlap 0.75, model 40 mm shorter than her, rump 15-20 mm low, tail hanging lower;
  in look_right the head tips up and sits about 40 mm ahead of hers.
- Forelegs read as stepping; paws blobby; in stand a web of skin from chest to foreleg (a carve was tried, failed).
- Small glitches: pale crease at the tail tip, a red tint on the dark part of the tail, a dark strip at the nape on
  the left, a dark notch on the left foreleg, nape face flips in look_right.
- Paint filled in rather than photographed: forelegs 47 %, back 41 %, tail 35 %, belly 32 %. The right shoulder in the
  rear 3/4 view is darker than IMG_1532 shows. In the bare GLB a flat patch shows on the left shoulder.
- Scale still rests on a guessed eye distance and tile size.
- The original question, a model fused from MANY sightings ("progressive splats"), is still unsolved (see below).

How to change things: mesh and poses in emma3d/asset (v4 scripts; package_v4.py makes the final files), paint in
emma3d/paint (body_fit/body_paint/right3207/hue_gate; output paint/head2/final49), fur in emma3d/fur (groom.py with
groom_v49.json; eye_apply.py re-applies the eye shader without regrooming; owner_cams.py frames the renders; posed
renders with groom_pose.py, one tile at a time under the 10 GB cap, --denoise 0 --spp 384).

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

State (2026-12-14, ~09:00 local): first complete rigged, furred, painted Emma (v3.2; superseded by v4 above).
- THE v3.2 ASSET: data/out/asset/ (README.md there is the guide). emma.blend = armature + skinned mesh + three 4k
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
