# Head track results (2026-12-14)

Goal: Emma's head as its own generated asset from sharp portraits, ready for the MESH builder to graft.
Deliverable: `data/out/head/BEST/` (+ `BEST/alt_seed1/`). Code: `emma3d/head/`.

## What is in BEST

From `data/out/head/trellis_t24_single_s4`: TRELLIS-image-large, single image, seed 4, default sampler.

| file | contents |
|---|---|
| `head_mesh.glb` | textured mesh, 16k faces, open at the neck cut |
| `head_splat.ply` | 146k Gaussians |
| `landmarks.json` | eyes (centre + radius), nose tip, chin, ear tips and bases, nape, throat, neck centre and axis, cut plane. Given in the head's raw frame and in body canonical metres via `to_body_canonical` |
| `cameras.json` | rough cameras for 7 portraits |
| `portraits/` | tiles, original crops and mattes |
| `turntable.mp4`, `sheet_8az.jpg` | turntable and 8-azimuth sheet |
| `sidebyside.jpg` | real portraits above, level close-ups below |
| `graft_check.jpg`, `graft_transform.json` | the head placed on the rig body |

The head is level and alert. No bowed variant was made: every usable portrait has a level head.

Pipeline (one step each):
1. `emma3d.head.cutout`: picks in `picks_v2.json`, cut-outs in `data/sets/head/v2`.
2. `emma3d.gen.generate`.
3. `emma3d.head.landmarks` (+ `picks_landmarks_t24s4.json`).
4. `emma3d.head.cut --offset 0.12 --below-throat 0.08`.
5. `emma3d.gen.render` and `emma3d.head.closeups`.
6. `emma3d.head.cameras <head> data/sets/head/v2 p24:180 p44:180 p43:135 p49:225 p12:180 p27:180 p9:170`.
7. `emma3d.head.graft_check`.

## Inputs

I picked portraits by eye from the 152 adult face candidates of emma-wrap's `emma_pet-faces.json`, re-cut from the originals.
- The originals are only 1000-1778 px on the long side; the head is about 400-900 px.
- 11 head+ruff crops (v1) and 7 tight head crops (v2) were matted with BiRefNet (rembg `birefnet-general` ONNX, CPU; weights in `data/weights/rembg`).
- What the gallery holds: 5 good fronts, 2 three-quarters (one each side), 1 from above.
- What it lacks: no clean profile, no back of the head, no ear backs.

## What was run (TRELLIS / ReconViaGen, measured)

**ReconViaGen on 8 head+ruff views: failed.**
- Faces on three sides and extra ears.
- The views are nearly all frontal, so VGGT cannot spread them around the head.
- Peak VRAM 15.2 GB reserved, too close to the 16 GB budget. The appearance pass then ran out of GPU memory.

**TRELLIS multi-image (multidiffusion, 3, 5 and 8 views, tight or loose crops): no single clean head in any run.**
- Every run builds a whole cat behind the head.
- Every run grows a second face or eye-like spots on the body.

**My round-2 recipe (one sampled shape + multi-view appearance): worse.**
- It paints eye spots on the back of the body.

**TRELLIS single image: the only route that gave one clean head.**
- The generator always completes a whole cat (lying or sitting), so I cut the head + neck off it with a plane from the landmarks.
- 10 single runs over 5 portraits and 4 seeds.
- Runs that failed: p21 got a blanket "tail", p12 made rabbit-like ears, p27 a melted body.
- Seed 4 of the p24 portrait is the best: a sitting cat with its head held up on a visible neck. The back of the skull is closed and furred.
- Seed 1 (`alt_seed1`) is a lying cat with a flatter face and a thin back of the skull.

Cost: about 10 s to generate, 11-15 s for the GLB bake, about 13-14.5 GB reserved VRAM.

## Is it her? (honest)

It is a clean cat head:
- one nose, two eyes, two upright and cupped ears
- whiskers, white muzzle and blaze
- cream/orange brow with a dark streak, pink nose and inner ears
- no second face

It is **not recognisably Emma**:
- **Proportions:** a cartoon kitten's. The eyes are too big and round, with a yellow ring around a dark pupil; hers are amber-copper and almond-shaped. The face is broad and flat, and the muzzle has no real whisker pads.
- **Markings:** about right in kind but not in layout. She has a dark patch at the top centre-left of the forehead and orange on one brow; the model has symmetric dark brow streaks.
- **Cheek ruff:** thin.
- **Back of the head and ear backs:** invented.

The texture is generated, not projected. PAINT should project the real portraits through `cameras.json`, but only after refining those cameras, for example with PnP on eyes, nose and ears against `landmarks.json`.

The cameras are silhouette fits of a generated head:
- IoU 0.66-0.84.
- The two three-quarter portraits fitted near-frontal, which is wrong by about 30-40°.

## Graft plausibility

Emma's head length is about 0.23 of her body length, nose to tail base. I measured this on 2 food-cam side frames and 1 photo; the range was 0.22-0.26. That gives a head scale of 0.201 m per raw unit, so the head is about 8.7 cm from nose to nape.

Placed level on the rig rest mesh's head/neck ring (with the body's own head removed), the head:
- sits at a plausible size and height (`graft_check.jpg`, two angles)
- is narrower than the fluffy neck ruff of the body, so the MESH builder will need to blend the ruff over the join.

The placement is a starting transform, not a fit.
