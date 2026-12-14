# Paint: a fur albedo texture from real sightings

Code: `emma3d/paint/project.py` (phase 1). Results: `data/out/paint/`. Date: 2026-12-14.

## Phase 1: conditioning keyframes only, no rig

**Inputs.**
- **Mesh:** the generated walk mesh (`data/out/gen/BEST/walk/emma_walk_mesh.glb`, 7.5k vertices, xatlas UVs). The rest
  mesh `data/out/asset/emma_rest.*` did not exist yet. Re-running with `--mesh` (plus an asset_frame mapping) is one
  command once it does.
- **Keyframes:** the generator's 8 conditioning frames, with rigid floor poses from `data/out/refine/best_walk`.

**Method.** Per keyframe:
1. Rasterise the mesh in the 1024 px crop camera (nvdiffrast).
2. Warp the real crop onto the mesh outline with the silhouette warp. Mesh/mask IoU after the warp is 0.90–0.96.
3. White-balance to neutral grey on her white fur.

Per texel of a 4096² atlas (9.7M chart texels):
- **Score:** depth-tested visibility, inside her mask, cos² of the viewing angle, footprint², distance from the mask edge,
  and frame sharpness. In the head region the score is boosted x3 for front / front-left / front-right keyframes.
- **Selection:** scores are smoothed over the atlas (sigma 64 texels) and each texel takes one keyframe (argmax), never
  an average.
- **Seams:** one colour offset per keyframe, from 32k seam texel pairs.
- **Unseen texels (23 %):** the generated albedo plus the seen-minus-generated residual, low-passed and diffused in by
  push-pull.

`source_map.png` and `source_map_legend.json` record which keyframe or "filled" each texel came from. Keyframe shares
of the chart texels: 0.098, 0.189, 0.052, 0.107, 0.072, 0.005, 0.098, 0.146; filled 0.233.

**Own-view table** (`own_view.json`). Each texture is rendered from each keyframe's own camera at 1024 px and compared
with that warped frame on her pixels, with the same per-frame gain fit for every texture.

| keyframe | single keyframe PSNR / DINO | painted PSNR / DINO / sharpness | generated PSNR / DINO / sharpness |
|---|---|---|---|
| left | 27.5 / 0.168 | 15.9 / 0.397 / 1.08 | 14.6 / 0.354 / 0.26 |
| right | 29.0 / 0.206 | 18.2 / 0.250 / 1.00 | 15.9 / 0.319 / 0.20 |
| rear-left | 26.6 / 0.224 | 12.7 / 0.468 / 1.62 | 12.7 / 0.399 / 0.30 |
| front | 28.1 / 0.225 | 17.9 / 0.274 / 1.24 | 15.2 / 0.353 / 0.48 |
| front-left | 28.0 / 0.218 | 14.9 / 0.381 / 1.03 | 15.4 / 0.448 / 0.22 |
| front-right | 27.8 / 0.246 | 13.5 / 0.423 / 0.99 | 14.3 / 0.389 / 0.27 |
| rear-right | 26.9 / 0.258 | 16.0 / 0.424 / 2.36 | 14.4 / 0.449 / 0.44 |
| rear | 25.8 / 0.264 | 15.3 / 0.457 / 0.98 | 14.1 / 0.447 / 0.22 |

**The projection is right.** Each keyframe's own projection reproduces its frame at 26–29 dB, DINO 0.17–0.26.

**The combined texture is not.** From each keyframe's camera, most texels come from other keyframes, taken at moments
when her legs, head and tail were elsewhere. So:
- It reproduces each frame only at 13–18 dB.
- It beats the generated albedo on DINO for 4 of 8 keyframes and loses on the other 4.
- It is sharper than the frames (sharpness 1.0–2.4): the seams and collage edges count as texture.

To the eye (`turntable.mp4`, `turntable_sheet.jpg`, `closeups/`):
- **Face:** her real face is recognisable from the front keyframe.
- **Body:** reads as a collage of real fur with visible seams and doubled patches along the back and legs.

This is the same posture problem as in research/refine-results.md, now on a mesh. Phase 2 (each sighting posed by the
rig before projection) is the planned fix.

**For hand painting.** `layers/` holds each keyframe's projection as an RGBA texture: alpha is that keyframe's
confidence, colours are seam-levelled. In Blender these can be stacked and masked by hand, which may beat the automatic
selection while there is no rig.

## Phase 1b: large anatomical regions, one keyframe each (`emma3d/paint/regions.py`)

**Regions.** Sixteen regions, from emma3d/fur/body.py's labels in the body frame, split by side and limb:
- flank L / R, back and top, chest, face, top of head, ear L / R;
- legs FL / FR / HL / HR (outer side only), tail L / R, hindquarters L / R;
- belly, inner legs and soles are filled (16 % of texels).

**Keyframe choice.** Each region takes the keyframe with the best mean score times sqrt(coverage). It takes a
neighbouring region's keyframe instead when that one is within 15 % of the best.

| region | keyframe (coverage) |
|---|---|
| flanks | left (0.86) / right (0.96) |
| back and top | front-left (0.55) |
| face | front (0.86) |
| ears | front-left / front |
| hindquarters and tail | rear / rear-right |

**Local alignment.** A rigid (rotation + translation) ECC alignment of the real crop to the generated render of the
region, accepted only if it moves less than 4 % of the crop, rotates less than 10 degrees and raises the correlation.
- Accepted for 4 of 16 regions (face, flank L, tail L, hind leg L).
- Affine ECC was unstable: scales from 0.05 to 6.6.
- **The face does land.** Rigid ECC: 4.7 degrees rotation, 1.3 % shift, correlation 0.43 → 0.48. The generated face
  has painted generic eyes and a nose in roughly the right places. But the head geometry is bowed and generic, so the
  real face is only approximately on it.

**Borders.** One colour offset per region (clamped to ±0.12), then a 3D feather 0.04 tiles wide toward the nearest
other region's colour. There is no blending inside a region.

A Poisson blend in UV space was not attempted: the xatlas atlas is hundreds of small charts, so gradient-domain work
must run on the mesh, not in UV.

**Own view** (`own_view.json`; PSNR / DINO / sharpness for v1b, DINO only for the others):

| keyframe | v1b regions | v1 per texel | generated |
|---|---|---|---|
| left | 14.4 / 0.374 / 0.54 | 0.398 | 0.355 |
| right | 15.3 / 0.368 / 0.95 | 0.250 | 0.319 |
| rear-left | 11.0 / 0.493 / 0.88 | 0.469 | 0.400 |
| front | 16.2 / 0.332 / 1.42 | 0.274 | 0.353 |
| front-left | 17.4 / 0.338 / 0.69 | 0.381 | 0.449 |
| front-right | 12.3 / 0.463 / 1.11 | 0.422 | 0.389 |
| rear-right | 14.5 / 0.440 / 1.63 | 0.423 | 0.449 |
| rear | 14.3 / 0.430 / 0.66 | 0.457 | 0.447 |

**By eye** (`turntable.mp4`, `closeups/`):
- **Better than v1:** each flank reads as one piece of real coat, the right flank especially; her real face sits on the
  head; there are far fewer scraps.
- **Still a collage:**
  - Borders show at the shoulder and along the back.
  - The back-and-top region, seen by the front-left keyframe at 0.55 coverage, is streaked.
  - Legs and tail carry patches from moments when they were elsewhere.

On the numbers it is no better than v1 and does not beat the generated albedo on every view (4 of 8 better on DINO).

v1 is kept beside it as `*_v1.*`.

## Seams: Poisson blend of phase 1b on the rest mesh (`emma3d/paint/poisson.py`)

`data/out/paint/albedo_4k.png` is now the blended texture. Unblended versions are kept beside it:
- `albedo_4k_unblended.png`: the same paint, unblended;
- `albedo_4k_v1b.png`: the earlier 1b, before the stricter edge margin.

What changed:
- **Mask edge:** phase 1b was re-run with an 8 px margin, so nothing is painted from her mask's fringe, where floor
  colour leaked in.
- **Specks:** 419 isolated texels far from their 7x7 median were replaced (never on the face).
- **Blend:** a screened Poisson solve in UV space for a correction field.
  - Each region keeps its own keyframe's gradients.
  - Across 156029 region-border and island-seam edges the step is asked to vanish. Island seams are the
    87770 texel pairs on 11 UV islands that are the same 3D point.
  - A pull to zero with a 150-texel screening length keeps absolute colours away from borders.
  - The face region is pinned (pull 1), so her face is untouched.
  - CG relative residual 9.9e-7.

By eye at close-up size (`closeups/`: real | blended | unblended):
- **Better:** the hard straight cut along the right flank and the step at the shoulder are gone, and the borders no
  longer show as edges.
- **Still visible:** the fur pattern changes character where one keyframe's region meets the next (stripe direction,
  patch shape), because the blend removes colour steps, not pattern mismatch.
- **Overall:** it reads as one coat at a glance on the flanks. Along the top of the back and at the hip it still reads
  as two photographs that agree in colour.
- **The blob:** a small yellow-brown area at the left hindquarter remains. I can't tell whether it is her orange fur or
  floor colour.

## On the rest mesh (data/out/asset), and phase 2: posed sightings

**Current deliverable.** `data/out/paint/albedo_4k.png` and `emma_textured.glb` are phase 1b re-run on the rest
mesh:
- input: `emma_rest_asset.glb` (same vertex order and UVs as `emma_rest.glb`) and `albedo_generated_4k.png`;
- `emma_textured.glb` is the canonical `emma_rest.glb` with the new texture;
- the generated-mesh versions moved to `data/out/paint/genmesh/`.

The rest-mesh UVs have few large islands. A UV-space Poisson blend is now possible, but I have not done it; borders still
use the 3D feather.

**Own view, 8 keyframes: rigid placement vs the rest mesh posed by the rig to each keyframe**
(`own_view.json`, `posed8/own_view.json`, `posed8/single_keyframe_check.json`). Cells are PSNR / DINO (lower DINO is
better); the last column is DINO only.

| keyframe | single kf, rigid | single kf, posed | 1b, rigid | 1b, posed | generated, rigid / posed |
|---|---|---|---|---|---|
| left | 29.8 / 0.079 | 30.6 / 0.061 | 15.6 / 0.317 | 14.6 / 0.361 | 0.350 / 0.283 |
| right | 32.8 / 0.078 | 33.5 / 0.087 | 15.4 / 0.331 | 16.4 / 0.345 | 0.322 / 0.355 |
| rear-left | 29.7 / 0.104 | 31.5 / 0.119 | 11.3 / 0.488 | 13.0 / 0.469 | 0.400 / 0.366 |
| front | 29.3 / 0.15 | 29 / 0.189 | 14.9 / 0.349 | 13.4 / 0.396 | 0.357 / 0.399 |
| front-left | 27.3 / 0.142 | 26.6 / 0.154 | 18.9 / 0.255 | 17.7 / 0.235 | 0.453 / 0.534 |
| front-right | 32 / 0.096 | 32.4 / 0.134 | 12.1 / 0.435 | 12.8 / 0.468 | 0.393 / 0.452 |
| rear-right | 31.7 / 0.116 | 30.5 / 0.255 | 14.7 / 0.437 | 16.6 / 0.506 | 0.452 / 0.519 |
| rear | 31.4 / 0.163 | 31.1 / 0.147 | 15.1 / 0.398 | 15.6 / 0.388 | 0.444 / 0.402 |

**What the table shows.**
- **Projection:** correct in both modes. Each keyframe alone reproduces its own frame at 27–34 dB, DINO 0.06–0.26.
- **Silhouettes:** posing fits them better before the warp: IoU 0.69–0.89 (rigid) → 0.79–0.92 (posed), smaller warps.
- **Combined texture:** posing does not improve it; the own-view numbers are about the same.

**Cross-keyframe consistency** (`posed8/cross_keyframe_consistency_sigma*.json`). This is the direct test of
alignment: on texels that two keyframes both see, how well do their projected colours agree (luminance NCC)?

| scale | rigid NCC | posed NCC |
|---|---|---|
| full resolution | 0.210 | 0.215 |
| patch scale (blur sigma 12 texels at 1024) | 0.340 | 0.300 |

- Per pair it is mixed: left/right improves 0.06 → 0.26.
- front/front-left (same clip, 2 s apart) gets worse, 0.20 → −0.13. That is probably a wrong depth-direction pose, which
  the rig builder warned about for close-up front frames.
- So the rig, fitted to silhouettes, does not yet put the same body point under the same patch in different sightings.

**Phase 2, held-out test** (`phase2/heldout.json`, `phase2/heldout_sheet.jpg`).
- **Held-out set:** 23 frames from 10 held-out clips. The rest mesh is posed to each by the rig, the real crop is warped
  onto it, and every texture is rendered on the same posed mesh with the same per-frame gain fit.
- **Training set:** 116 trusted posed sightings from other clips.
- **Many-sighting textures:** one sighting per region, the best of the 8 keyframes plus the 8 / 24 / 56 / 116 sharpest
  trusted sightings.

| texture | DINO | PSNR | sharpness | frames better than generated (DINO) |
|---|---|---|---|---|
| generated | 0.461 | 15.03 | 0.27 | 0/23 |
| p1b_rigid8 | 0.492 | 14.43 | 0.48 | 5/23 |
| p1b_posed8 | 0.515 | 14.26 | 0.63 | 2/23 |
| posed16 | 0.556 | 13.80 | 0.78 | 1/23 |
| posed32 | 0.565 | 13.80 | 0.78 | 0/23 |
| posed64 | 0.587 | 13.19 | 0.84 | 1/23 |
| posed124 | 0.558 | 13.97 | 0.39 | 2/23 |

**Verdict: no.**
- **Bones did not make many-sighting fusion work.** More posed sightings make the held-out score worse
  (DINO 0.515 → 0.556–0.587).
- **Nothing beats the generated albedo on new sightings.** Even 1b rigid (0.492) loses to it (0.461), better on only 5 of
  23 frames.
- **What painting does buy:** sharpness, real fur texture and her real face, as seen from the keyframes.

**Cause.** Measured above: projected texture from different sightings does not agree at the same body point, rigid or
posed. Silhouette-fitted poses get the outline right but not the twist of the body or limbs about the viewing axis. Her
long fur also looks different from each direction.

**What would change this.** Pose fits driven by interior correspondences, not just the outline:
- texture-aware pose refinement against the current painted texture;
- or keypoints for eyes, ears, nose and paws.

Until then, phase 1b from the conditioning keyframes is the best painted texture, and the generated albedo is the better
predictor of a new sighting.

## Head: painting the generated head from gallery portraits (`emma3d/paint/head.py`, data/out/paint/head/)

**Cameras.** Five portraits were used: p24, p44 and p27 (frontal) and p43 and p49 (three-quarter). On each I picked by eye,
on 2x gridded crops (±3–5 px), her eye centres, nose tip, chin, ear tips and ear bases. Pose and focal length were then
solved against landmarks.json.

| portrait | landmark rms px | rms / eye distance | landmark warp max px (eye distances) |
|---|---|---|---|
| p24 | 21.3 | 0.134 | 33 (0.21) |
| p44 | 24.5 | 0.168 | 46 (0.31) |
| p43 | 18.8 | 0.225 | 39 (0.47) |
| p49 | 23.3 | 0.241 | 47 (0.49) |
| p27 | 17.7 | 0.131 | 26 (0.19) |

**The residuals are not picking error.** They are the generated head's proportions differing from hers. Mean of
mesh minus hers over the frontal portraits, in eye distances (one eye distance ≈ 41 mm in body canonical):

| feature | horizontal | vertical | about |
|---|---|---|---|
| ear bases | (left one also 0.09 too wide) | 0.15–0.22 above hers | 6–9 mm |
| chin | 0.12 | 0.13 above hers | 5 mm (muzzle too short) |
| left eye | 0.08 | 0.07 | 3–4 mm |
| right eye and nose | | | within 0.04 (≈ 2 mm) |

A landmark-driven RBF warp moves each portrait's features onto the mesh's before projection. It moves up to 0.2–0.5
eye distances, which is more than an honest local warp; the ears and chin take most of it.

**Projection.**
- **Regions:** one portrait per region. Face and right cheek from p27, left cheek and left ear from p43, right ear from
  p44, top of the head from p24.
- **Colour:** each portrait white-balanced to neutral on her white muzzle at the body texture's white level. The back
  of the skull and the backs of the ears keep the generated colour, tinted by a global gain.
- **Blend:** Poisson at region and island borders.
- **Eye sockets:** painted dark (the eyeball goes there) with a thin rim.

**Eyes.** `eye_left.png` / `eye_right.png` are cut from p27 (frontal, sharp). eyes.json has:
- iris colour after white balance #5b4636 / #613d20, a darker amber than it looks in the photo;
- a vertical oval pupil, width/height 0.87–0.93, about 0.6–0.7 of the iris;
- the visible opening, about 9–91 % of the patch height.

**By eye** (`closeup_sheet.jpg`: real | painted | generated from each refined camera).

Hers now:
- the broad white blaze and muzzle;
- the pink nose;
- the cream-orange brow;
- the grey patches by the ears;
- the cream cheeks.

Not hers yet:
- the kitten face shape: short muzzle and chin, high ears, flat face;
- dark empty eye sockets until real eye spheres are added;
- a pale blob under her left eye, at the p27 / p43 region border;
- visible region changes on the left cheek;
- the neck colour, not yet matched to the body texture's neck ring.

**What the MESH builder should move**, before the graft: ear bases down and back about 6–9 mm, the chin and lower
muzzle down about 5 mm, the left eye about 3–4 mm. Then re-project.

### Head fit (`emma3d/paint/headfit.py`): bundle adjustment and sculpt

The bundle adjustment runs over 7 portraits (p12 and p9 added) and solves together for:
- one rigid set of skull landmarks (eye centres, nose tip, chin, ear bases);
- per-portrait ear tips;
- cameras, with focal and view direction held near their single-view solves.

Constraints: bilateral symmetry, the generated eye midpoint and eye distance as the gauge, and a ±3 mm shape prior.

| portrait | rms/eye d before | after | skull rms px |
|---|---|---|---|
| p24 | 0.134 | 0.031 | 5.2 |
| p44 | 0.168 | 0.055 | 9.3 |
| p43 | 0.225 | 0.187 | 18.0 |
| p49 | 0.241 | 0.107 | 11.9 |
| p27 | 0.131 | 0.036 | 5.6 |
| p12 | 0.165 | 0.050 | 10.8 |
| p9 | 0.135 | 0.043 | 11.6 |

Landmark moves: eye_right 0.7 mm, eye_left 3.8 mm, nose_tip 13.4 mm, chin 11.4 mm, ear_base_right 13.3 mm, ear_base_left 14.3 mm, ear_tip_right 7.8 mm, ear_tip_left 2.7 mm. `head_mesh_fit.glb` is a Gaussian-RBF sculpt (sigma 0.2 raw); neck side and back of the skull
are held, and topology and UVs are unchanged.

**Caveat: depth is not pinned.**
- **Unconstrained version:** with focal and view free, the bundle adjustment reached 0.02–0.04 eye distances by moving
  the nose 23–31 mm and the chin 30–50 mm, and some cameras flipped behind the head. That is a tilt/depth ambiguity of a
  nearly planar set of landmarks, not her geometry.
- **Constrained version:** with focal and view held, the three-quarter portraits (p43, p49) stay at 0.11–0.19 eye
  distances. They disagree with the frontals (head turn, expression, picking) and carry most of the depth evidence.
- **What the renders show:** even after the sculpt, the frontal portraits are matched by cameras that look down on the
  generated head. Its face is flatter and more upturned than hers.
- **What would pin it:** more landmarks along depth (nose bridge, eye corners, mouth corners), or a profile photo.

**Eyes.** Iris colour measured on the raw p27 pixels, with no fur white balance: lit iris #64432b / #65503d; full-iris
median #5c3a22 / #534031. It reads amber beside the portrait mostly through its contrast with the fur. eyes.json has
these values plus the pupil shape and the eye centres and radius on the fitted mesh.


## v3.1 head repaint and her real eyes (emma3d/paint/head31.py)

**What it painted.** The portraits were re-projected straight onto the grafted v3.1 head tile (glb primitive
`emma_rest_1`, u in [1,2)). The cameras are composed as `cameras_refined.json` V·inv(matrix_canonical_from_head_raw).
- No image warp was applied (0 px). The composed cameras already hit the picks to within the head_fit.json residuals.
- The face is p24 alone: 85% of the face region, with holes filled from p27/p44.
- Her right side is p27 (18%) and her left side is p43 (11%); p49 sees only 3.5%. Most of the side and back stays the v3 base.
- The crown is p44 (36%).
- The matte is eroded 9 px.
- White balance is cast-only, with mean gain 1. The other portraits are scaled to p24's white level: p43 ×1.8–2.1, p27 ×1.35–1.48.
- Screened Poisson pins only the face. The band within 12 mm of the neck cut is byte-identical to v3, so the neck feather is untouched.
- Previous tile: `albedo_head_paint_4k_v31m.png`. Source map: `data/out/paint/head31/source_map_head.png`.

**Colour on the skin** (CIELAB, p24 view, eyes masked):

| | L* | chroma |
|---|---|---|
| real | 65.2 | 9.5 |
| new | 64.8 | 9.3 |
| previous | 50.2 | 7.5 |

From p49 the new head is brighter than the photo (61.8 vs 56.8 L*), because the face is p24's indoor light.

**Eyes.** `albedo_eye_{L,R}.png` (1024², on the eyeball's own UVs) are p24 projected with its composed camera onto the
camera-facing part of each ball. The catch-light is inpainted. The rest of the ball fades from the iris colour
(#483724 / #45321c) to near-black.
- The eyeball UVs are a front orthographic projection, so front and back share texels. Only the front hemisphere is
  rasterised; the back repeats it in the dark.
- Wiring: Image Texture (sRGB) on the eyeball UVMap -> Base Color, under the existing cornea; drop the procedural iris and the lid line.

**Opening vs her eye (p24 view).** Each almond opening shows ball 0.32–0.37 eye distances above her photographed eye
centre and 0.13 below. Its centre sits 0.07–0.12 eye distances high, and it is about 0.5 eye distances wide. The photo
is extended over the whole visible ball (her upper lid there), so from p24 the region reads as the photograph.
- Lowering the upper lid by about 0.15 eye distances would make the eyes hold from other angles too.

**Verdict.** From the front (p24 composed camera, `closeup_p24.jpg`) the head is her photograph: the cream-orange
brow, the grey brow marks, the large dark pupils.
- From ±35° (`orbit.jpg`) it still reads as her.
- From ±70° and from below, the sides and the back are the soft v3 base, which no portrait covers.
- The p49 composed camera misses that photo's pose (head-fit residual 0.11 eye distances), so the p49 comparison is
  qualitative.
