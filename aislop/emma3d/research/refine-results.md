# Refinement: pulling the generated splat back to the real cat

Code: `emma3d/refine/`.
- Round 1, averaging: splat.py, frames.py, register.py, fuse.py, run.py.
- Round 2, selection: align.py, select.py, progressive.py, lpips_eval.py.
- Rounds 3–4, view-dependent keyframes: keyframes.py, final.py.

Runs are in `data/out/refine/<run>/`. Date: 2026-12-14.

**Verdict after three rounds: no refinement beats its base yet.** `data/out/refine/BEST/` ships the generator's v2
splats unchanged (`walk/base.ply`, `loaf/base.ply`). Every refined candidate sits beside them with its sheets, and
`best.json` has the numbers. The common cause in all three rounds: her pose differs in every sighting, and the rigid
asset plus a 2D warp cannot put her legs, head, tail or patches where another frame had them.

## Calmer real-fur splats re-exported (FINAL and data/out/final)

What was re-run: all six real-fur splats (walk and loaf; neutral, lamp, and fluff on the fur base) with the round-5
defaults. Those defaults are:
- virtual base-colour samples 10x stronger in directions no keyframe covers;
- each Gaussian's view-dependent part shrunk so its colour stays in [0, 1] from every direction.

Where they went: `data/out/refine/FINAL` and `data/out/final`, same file names (fluff = `realfur_neutral_fur`).
The turntable mp4s and variant sheets in data/out/final were not refreshed.

**Held-out** (lower is better; generated base in brackets):

| | LPIPS | DINO | frames better than base on DINO |
|---|---|---|---|
| walk neutral | 0.379 (0.403) | 0.463 (0.430) | 1 of 23 |
| loaf neutral | 0.366 (0.438) | 0.448 (0.439) | 6 of 19 |
| walk fluff | 0.393 | 0.440 | 9 of 23 |

**Viewer proof.** Shot one file at a time in `data/out/final/viewer-proof/single_*/` (front, right, back, top-left).
Viewer vs gsplat from the same camera, mean abs diff:

| file | mean abs diff |
|---|---|
| walk neutral | 0.021 |
| walk fluff | 0.024 |
| loaf neutral | 0.030 |
| generated (degree 0) | 0.016 |

By eye at full size:
- **No more harsh blotches or leg speckle:** the calm versions are soft.
- **From above (55 degrees, outside the keyframes) they go bland instead of speckled.** Only the walk tail keeps a light
  grain.
- **The cost:** they are less crisp than the round-4 files.

## Round 5: viewer versus gsplat for the SH files (bug hunt)

**Neither the files nor the viewer are at fault.**
- **Writer:** `save_ply` writes the standard channel-major f_rest layout (15 R, then 15 G, then 15 B).
- **Engine:** PlayCanvas 2.24.4 evaluates SH in the splat's model frame (`viewDir * mat3(modelView)`) with the INRIA
  constants and sign convention, and adds the result to 0.5 + C0*f_dc, as gsplat does.
- **Storage:** the engine packs SH at 11/10/11 bits with a per-splat scale. Our coefficients are small (per-splat max
  |f_rest| median 0.04, p99 0.33), and emulating that quantisation in gsplat changes nothing measurable.

**Parity check.** `emma3d/refine/viewer_parity.py` renders with gsplat from exactly the viewer's camera:
bounding-box centre of the splat centres, up=-y roll, az 90 / el 30 at 2.6 x radius, 40 degree vertical fov, 900x700.
It compares the result with the screenshot in `data/out/final/viewer-proof/` on her pixels.

| file (viewer-proof side view) | mean abs diff R / G / B | 95th pct |
|---|---|---|
| walk generated (degree 0) | 0.016 / 0.017 / 0.014 | 0.057 |
| walk realfur_neutral (SH 3) | 0.031 / 0.033 / 0.033 | 0.104 |
| walk realfur_fluff (SH 3) | 0.028 / 0.030 / 0.030 | 0.095 |

Side by side (`viewer_parity --save`) the gsplat render shows the same harsh contrast, near-black blotches and leg
speckle as the viewer. The slightly higher diff on SH files comes from the denser high-frequency texture combined with
sub-pixel framing differences, not from SH. **So the harsh look is the model itself from that camera.** My earlier sheets
(448 px, a different framing) hid it.

**Safety change (in keyframes.py, not yet re-exported).**
- Virtual base-colour samples in uncovered directions are 10x stronger (`--w-virt 0.02`).
- A per-Gaussian shrink of the view-dependent part removes any overshoot of [0, 1] anywhere on the sphere, so
  off-keyframe views go bland instead of speckled.

Result on walk (`data/out/refine/kf5_walk_neutral`):
- From the viewer camera: softer, fewer near-black blotches and less leg speckle.
- Held-out: DINO 0.465, sharpness 0.34 (was 0.460 / 0.46).
- Combined own-view PSNR: 20–23 dB (was 24–27).

It trades some crispness for calm. FINAL and data/out/final still hold the round-4 files.

## Round 4: real-fur candidates (data/out/refine/FINAL/, BEST unchanged)

**SH interpolation, not projection.** Projecting a smooth target onto degree-3 SH low-passes over roughly 60 degrees, so
round 3's combined model did not reproduce its own keyframes. The fit is now per Gaussian:
- a weighted least-squares interpolation through its (direction_k, colour_k, v_k) samples, with a tiny ridge that
  grows with SH order;
- virtual base-colour samples (weight 0.002 each) only in directions no keyframe covers.

Combined model, from each walk keyframe's own camera (`FINAL/tables.json` → own_view):

| | single keyframe | combined | base |
|---|---|---|---|
| smooth projection (round 3) | DINO 0.16–0.31, PSNR 26–29 | DINO 0.22–0.34, PSNR 20.5–26 | |
| interpolation (round 4) | | DINO 0.19–0.30, PSNR 24–27 | DINO 0.30–0.43, PSNR 13–16 |

So the combined model now reproduces every keyframe about as well as the single-keyframe gate.

**Densify.** Gaussians that a keyframe sees well and that are wider than 1 px (std) in it are split, 39k on walk and
50k on loaf:
- own-view sharpness: 0.47–0.84 → 0.51–0.86 (with interpolation);
- held-out sharpness: 0.27 → 0.46.

**Colour.** The orange fraction is measured inside her mask from each keyframe's own direction:
- **Raw frames:** 0.6–0.99, mostly lamp cast on white fur.
- **Neutral white balance:** 0.33–0.62.
- **Combined render:** 0.34–0.65, at or above the balanced frames.

So the model does not lose orange relative to its inputs; the neutral white balance is what removes the lamp's orange.
`realfur_lamp` keeps the common warm cast instead (target white 0.75 / 0.68 / 0.62).

**Held-out** (whole unseen clips; LPIPS / DINO / sharpness, lower / lower / higher is better):

| | generated (base) | realfur_neutral | realfur_lamp | realfur_neutral_fur |
|---|---|---|---|---|
| walk | 0.402 / **0.430** / 0.28 | **0.369** / 0.460 / 0.46 (8 of 23 frames better on DINO) | 0.368 / 0.461 / 0.46 | 0.385 / 0.444 / 0.33 |
| loaf | 0.438 / **0.439** / 0.28 | **0.350** / 0.441 / 0.47 (10 of 19 frames better on DINO) | 0.349 / 0.442 / 0.47 | 0.372 / 0.456 / 0.44 |

- The realfur variants use 12 keyframes for walk and 10 for loaf (conditioning frames + 4 gap-fillers); the fur variant
  for walk uses 8.
- The fur base was scored against its own (fur) base, DINO 0.434 / 0.461. The fur layer helps walk DINO and costs
  LPIPS; on loaf it is worse on both.
- Degree-0 companions are worse than the SH files on every metric; they are kept for viewers and meshes without SH.

**By eye** (`FINAL/*/sheet_el30.jpg`, rendered from the .ply files themselves): the interpolated real-fur models keep
her orange and patch contrast and look like photographs of a long-haired cat. Generated still has bolder plush-toy
blobs. On novel postures, DINO still favours generated on walk and ties on loaf.

`FINAL/README.txt` has one line per file saying what is real and what is generated.

Re-run on any base .ply in the same frame:
`python -m emma3d.refine.keyframes --reg data/out/refine/best_<p> --base <ply> --out <dir> --steps 4 --densify-px 1.0 [--warm]`,
then `lpips_eval`, `--report`, and `python -m emma3d.refine.final`.

## Round 3: view-dependent keyframe projection (kf_walk, kf_loaf)

How it works:
- **Keyframes:** the generator's own conditioning frames, 8 for walk and 6 for loaf. The 7th loaf input is a phone
  photo, not a food-camera frame.
- **Per keyframe:** rigid floor pose, silhouette warp, and white balance on her white fur (neutral grey). Each Gaussian
  gets a colour c_k sampled at its centre and a confidence v_k.
  - v_k is the fraction of the Gaussian's own 2D mass that reaches the camera through the splat's transmittance
    (gsplat conics/opacities), times inside the mask and away from its edge, times facing the camera.
- **SH bake:** f(d) = sum_k v_k exp(kappa (cos(d, d_k) - 1)) c_k / sum_k ..., falling back to the base colour
  (balanced to the same white). It is projected onto SH degree 3 on 192 directions with a ridge on the high orders.
  - The coefficients are written in the y-up file frame as standard f_rest_* (`keyframes_sh.ply`).
- **Degree-0 companion** (`keyframes_d0.ply`): keyframes weighted by how well they face the oriented outward normal
  (feathered, beta 8).
- **Any base, one command:**
  `env/run base python -m emma3d.refine.keyframes --reg data/out/refine/best_walk --base <fluffier.ply> --out <dir>`.
  The pose frame is taken from the registration's asset, so a fluffier .ply in the same frame works.
- **Scoring:** then `lpips_eval` and `keyframes --report`.

**Gate (holds).** Each keyframe, projected alone and rendered from its own camera:

| | own-view DINO | own-view PSNR | own-view sharpness |
|---|---|---|---|
| walk, keyframe projection | 0.19–0.33 | 25–28 dB | 0.44–0.88 |
| walk, base | 0.30–0.44 | 13–16 dB | |
| loaf, keyframe projection | 0.21–0.37 | 22–27 dB | 0.34–0.71 |
| loaf, base | 0.39–0.53 | | |

Sharpness stays below 1 because the Gaussians are coarser than the frame. I wrote `select.densify` but did not run
it: it cannot help the held-out problem below. `gate.json` has the per-keyframe numbers.

**Held-out** (whole unseen clips, same geometry-only warp for every model, per-frame gain fit; lower is better):

| | keyframes | LPIPS | DINO | sharpness |
|---|---|---|---|---|
| walk base | 0 | 0.407 | **0.432** | 0.27 |
| walk SH | 8 (conditioning) | **0.381** | 0.475 (2/23 frames better) | 0.33 |
| walk SH | 12 / 16 / 24 | 0.377 / 0.390 / 0.406 | 0.476 / 0.498 / 0.509 | 0.30 / 0.26 / 0.22 |
| walk degree 0 | 8 | 0.406 | 0.489 | 0.44 |
| loaf base | 0 | 0.447 | **0.438** | 0.26 |
| loaf SH | 6 / 10 / 14 / 22 | 0.404 / **0.380** / 0.407 / 0.440 | 0.520 / 0.470 / 0.507 / 0.538 | 0.28 / 0.23 / 0.17 / 0.11 |
| loaf degree 0 | 10 | 0.436 | 0.547 | 0.35 |

- Adding greedy gap-filling keyframes beyond the conditioning set makes things worse. Each new keyframe is another
  moment, and they cross-fade into ghosts; sharpness falls as more blend.
- kappa 20 (sharper view selection) barely changes the result: walk DINO 0.468 instead of 0.475.

By eye (`BEST/walk/turntable_el{0,30,60}.jpg`, `BEST/*/heldout_keyframes_sheet.jpg`):
- **Better than round 2:** the SH coat looks like real fur, with no marbling and no ghost limbs at body scale.
- **Worse than the base:** it is softer and more mottled, and loses the distinct dark patches the held-out frames show.
- **Posture floor:** at 60 degrees elevation the tail picks up white streaks from keyframes where her tail was
  somewhere else.
- So the base still looks more like her in novel frames, and DINO agrees.

**Viewer colours (fixed).** The PlayCanvas viewer rendered splats about x^2.2 too dark. With `gammaCorrection:
GAMMA_NONE` the engine's gsplat shader decodes the colours to linear (`prepareOutputFromGamma`) and never re-encodes
them. The fix is `viewer/viewer.js` → `GAMMA_SRGB` with no tone mapping. Median colour inside the base walk splat
from the front, viewer vs gsplat:

| | R | G | B |
|---|---|---|---|
| gsplat | 0.348 | 0.307 | 0.245 |
| viewer after fix | 0.349 | 0.310 | 0.247 |
| viewer before fix | 0.075 | 0.059 | 0.043 |

The SH file loads and renders in the viewer (`data/out/viewer-test/keyframes_sh`, `keyframes_d0`). The engine
enables 3 SH bands when f_rest is present. I did not pixel-compare its SH evaluation against gsplat.

**Next.** Per-keyframe 3D deformation of the base: a deformation graph or cage with ARAP, or the SMAL-bound avatar of
recon.md section 2, so that keyframe k's legs, head and tail are where frame k had them before projecting. Then the
projection (which passes the gate) would carry across views. Until then, the base is the better model of her.

## Round 2: select, do not average (BEST v2 assets)

Pipeline, per sighting and then per Gaussian:
1. **Rigid floor registration**, as in round 1.
   - Scale: 1.043 tiles per asset unit for walk (v1 gave 1.046), 0.773 for loaf (v1 0.779).
   - Accepted frames, with IoU >= 0.8, tilt <= 25 degrees and yaw within 50 degrees of the view label:
     walk 150/197 (walking + standing, all 8 view bins), loaf 124/149.
2. **Silhouette-driven 2D warp** of the real crop onto the model outline: a 10x10 smooth control grid. Median IoU goes
   from 0.77 to 0.94 for walk and from 0.84 to 0.97 for loaf.
   - Sightings warped by more than 3.5 % of the crop side on average, or 12 % at the worst point, are rejected
     (33 for walk, 12 for loaf).
   - Held-out frames get the same geometry-only warp for every colouring, so the comparison is fair.
3. **Harmonise** each sighting with a per-channel gain toward the generated render's lighting.
4. **Score** each Gaussian for each sighting. The score is zero unless the Gaussian passes the depth test and lies
   inside the mask; otherwise it is |n.v| x footprint^2 x distance from the mask edge x frame quality (IoU,
   sharpness), and views more grazing than about 70 degrees are excluded.
5. **Select per surface patch.** Each of 150 k-means patches of the surface takes its best sighting, and each Gaussian
   in it takes the colour sampled from that sighting.
6. **Level seams** with one constant offset per (patch, sighting) region. The generated regions are held fixed as the
   anchor.
7. **Progressive order:** the generator's own conditioning frames first, then the rest in time order. A new sighting
   takes a patch only if it scores at least 30 % better.

Held-out results: whole clips the generator never saw, 23 frames for walk and 19 for loaf. Lower is better for LPIPS
and DINO; sharpness is render gradient energy over real, so 1 means as sharp as the frame.

| asset | sightings | LPIPS | DINO | sharpness | frames better (LPIPS / DINO) |
|---|---|---|---|---|---|
| walk v2 base | 0 | 0.408 | **0.431** | 0.27 | |
| walk v2 selected | 5 (generator inputs) | 0.396 | 0.505 | 0.41 | |
| walk v2 selected | 94 | **0.395** | 0.517 | 0.54 | 14 / 0 of 23 |
| loaf v2 base | 0 | 0.447 | **0.438** | 0.26 | |
| loaf v2 selected | 3 (generator inputs) | 0.415 | 0.514 | 0.63 | |
| loaf v2 selected | 93 | **0.416** | 0.516 | 0.66 | 17 / 0 of 19 |

Full curves are in `best_*/progress_select.png` and `.json`. The v1 assets (`best_*_v1`) behaved the same way:
LPIPS better, DINO worse.

What the pictures show (`BEST/walk/turntable_select_sheet.jpg`, `BEST/*/heldout_select_sheet.jpg`):
- The selected coat is sharper and has real fur texture.
- It is also marbled and grainy. The source map in the third panel shows interleaved sources, not clean charts.
- The face and head are smeared.
- The v2 base, with its corrected palette, looks cleaner and more like her. That matches DINO, where the base wins on
  every held-out frame. LPIPS disagrees: the refined model is better on 14/23 (walk) and 17/19 (loaf) frames.

Diagnostics, which say where it fails:
- **Even on its own source views the selected model loses on DINO:** 0.424 against the base's 0.370 on the 5 walk
  conditioning frames. In any one view most patches come from other sightings, and those sightings saw a differently
  posed cat (legs, head, tail). A silhouette warp aligns outlines, not the head or the patches inside them. Texture
  projected from frame A onto a rigid asset only lines up in frame A.
- **Dense optical flow** (DIS, render to real, smoothed and clamped at 4 %) made it worse: 0.545 → 0.565 held-out
  DINO with the inputs only. The flows hit the clamp, because generated and real texture do not match well enough to
  flow between.
- **Two levelling variants failed:**
  - A smooth per-Gaussian seam-levelling field blurred texture: sharpness 0.87 → 0.45.
  - Assigning whole patches, including Gaussians that fail the depth test, was worse: 0.545 against 0.505.
  - Region-constant offsets fixed the blur.
- **Fitting each Gaussian to its own sighting** (render-and-compare with masked gradients) gave half-hidden Gaussians
  extreme colours (blue/cyan speckle), which show from other views. Direct sampling is used instead.
- **Densification was written** (`select.densify`: split measured Gaussians larger than 1.5 px in their source) but
  was not evaluated end to end. It cannot fix the cross-view misalignment above.

What would actually work: a per-sighting **3D** non-rigid deformation of the asset before projecting, so that her head,
legs and tail are where that frame has them. Options are a deformation graph or cage with an ARAP prior, or the
SMAL-bound avatar of recon.md section 2. 2D warps are not enough; that is the measured finding of this round. Until
then the generated v2 splat is the better model of her.

Reproduce:
`env/run base python -m emma3d.refine.run --asset data/out/gen/BEST/walk --posture walking standing --out data/out/refine/best_walk --stage register --min-iou 0.8 --max-tilt 25 --scales 0.9 1.0 1.1`,
then `python -m emma3d.refine.progressive --run …`, then `env/run trellis python -m emma3d.refine.lpips_eval …`, then
`progressive --report`. Run each GPU step under the gpu.lock; peak memory is about 6 GB.

## Round 1 (kept): averaging ~100 sightings blurs her

Round 1 is `heroloaf7` and `fcloaf_v5`, on TRELLIS loaf assets, before the v2 BEST existed. **PSNR rewards blur, so
it is not a headline metric.** The numbers below are kept because they show the failure.

## What was built and checked

- **Renderer.** gsplat with `rasterize_mode='antialiased'` and `eps2d=0.1` reproduces TRELLIS' own mip-splatting
  turntable frames. Mean absolute error is 0.04 to 0.05 / 255 and the 99th percentile 1/255, over 8 azimuths of both
  smoke assets. The .ply round trip is exact.
- **Sightings.** Each frame becomes a 640 px undistorted, gravity-upright pinhole crop from the calibration.
  Frames clipped by the image edge get their box extended past the edge, so the part of her off the sensor falls in the
  crop's invalid region, where the loss ignores it.
- **Registration.** The model-to-world pose is one shared scale plus, per frame, x, y, yaw and a small pitch, roll and
  height, all with priors.
  - The global scale and the asset's heading offset are fitted jointly on a 27-frame subset. The search scores each
    yaw only within 45 degrees of what the human view label implies. Silhouettes alone do not settle yaw: for a loaf
    the left and right silhouettes are near mirror images, and the score varied only 0.73 to 0.79 over heading.
  - Each frame is then fitted from five yaw starts around its label: soft IoU at 128 px, then IoU plus a robust colour
    term at 256 px, scored at 320 px.
  - The scale came out as 0.798 and 0.778 tiles per asset unit on the two assets: they agree to 2.5 %.
  - Rejection rule: IoU < 0.85, yaw > 50 degrees from the label, or tilt > 20 degrees. This accepted 105 of 147 frames
    (median IoU 0.916) for heroloaf-7 and 116 of 147 (median 0.939) for fcloaf.
  - Rejections: 22 low IoU (head raised out of the bowl, tail swept out, far-corner frames), 14 yaw, 13 tilt.
    See `data/out/refine/heroloaf7/rejected.jpg`; every overlay is in `data/out/refine/heroloaf7/overlays/`, and I looked through samples of both.
  - Accepted views: left 41, front-left 36, front-right 23, right 4, rear-left 1.
- **Fusion** (`fuse.add_sightings`: state in, state out). The state is the current colour plus, per Gaussian, the
  evidence W (blending weight in pixel samples) and a seen count. Each call:
  1. Re-registers the new sightings photometrically against the current model.
  2. Fits colours. The data term uses Cauchy IRLS weights and a per-frame per-channel gain (daylight vs lamp). The prior
     is (1 + W_i) times the distance to the current colour. Carried forward, this is a recursive Laplace version of the
     batch fit.
  3. Adds the new evidence.
  - Mode `detail` (the default) moves colours only by a smooth increment on a 64^3 grid. Patch colour and tone become
    measured; the generator's fur-scale texture stays.
- **Hold-out.** About 15 % of accepted frames, as whole clips, never a clip the generator took an input frame from.
  Training sightings are fed in time order. Every model, the generated one included, is re-registered to each held-out
  frame before it is scored.

## Numbers (held-out, heroloaf-7, the round-1 pick; 89 training sightings, 16 held-out frames from 11 clips)

The three metrics:
- **PSNR:** masked PSNR after a per-frame gain fit.
- **Low-pass PSNR:** the same with both images blurred (sigma 4 px at 384 px), which measures colour layout.
- **DINO:** DINOv2 ViT-L/14 patch cosine distance inside the shared silhouette; lower is better.

| sightings | PSNR | low-pass PSNR | DINO |
|---|---|---|---|
| 0 | 13.60 | 15.27 | 0.453 |
| 5 | 14.00 | 15.74 | 0.456 |
| 10 | 14.74 | 16.68 | 0.452 |
| 20 | 15.19 | 17.24 | 0.460 |
| 40 | 15.56 | 17.69 | 0.450 |
| 80 | 15.78 | 17.87 | 0.456 |
| 89 | 15.90 | 18.05 | 0.461 |

fcloaf_v5 (98 training sightings, 18 held-out frames): PSNR 13.61 → 15.80, low-pass 15.33 → 18.03, DINO 0.416 → 0.445.

Per frame (BEST): all 16 held-out frames gain PSNR (minimum +1.0 dB, median +2.3 dB) and low-pass PSNR. DINO improves
on only 6 of 16 (median change +0.013, i.e. worse). On fcloaf, DINO improves on 4 of 18.

End-point variants, given as PSNR / low-pass / DINO:
- BEST: detail: 15.90 / 18.05 / 0.461; detail+polish: 15.76 / 17.96 / 0.447; free+polish: 16.40 / 18.69 / 0.539
- fcloaf: detail: 15.80 / 18.03 / 0.445; detail+polish: 15.76 / 18.11 / 0.437; free+polish: 16.71 / 19.17 / 0.494

## What worked, what did not

- **Worked: the colour layout and tone.** The curve rises monotonically, by about +2.3 dB PSNR and +2.8 dB low-pass,
  on two different assets and on every held-out frame. Re-registering each new batch against the current model was
  needed for this. In an early test, re-registration alone moved the free fit from 16.0 to 17.1 dB.
- **Did not work: fine patch detail.** Fusion cannot recover her patches at fine scale. The DINO distance stays flat
  or gets slightly worse.
  - Free per-Gaussian colours give the best PSNR (+2.8 to 3.1 dB) but a visibly muddy, washed-out coat: DINO 0.49 to
    0.54. Compare the "free" column of `data/out/refine/heroloaf7/heldout_sheet.jpg` and `data/out/refine/fcloaf_v5/turntable_sheet.jpg`.
  - The observed colour of one surface point varies a lot between sightings. The per-Gaussian observation std has a
    median of about 0.24 in RGB. Her patches are simply not in the same place on a rigid loaf from one meal to the
    next (fluff, head angle, tail), and least squares averages them to beige.
  - The `detail` mode keeps the generated texture. Visually it trades the generator's vivid tortoiseshell for her more
    muted, dilute tones, still with blurred patch edges on her left flank (`data/out/refine/heroloaf7/turntable_sheet.jpg`). Whether those
    tones are right needs the owner's eye.
- **A pitfall fixed on the way.** A 3x4 affine per-frame colour map let the optimiser undo a washed-out model. A
  gain-only map is now used for fusion and for scoring.
- **Stage 2 (geometry).** This was only an evidence-voted carve: drop Gaussians that put more than 85 % of their
  blending weight outside her mask over all sightings. It removed 1 % of Gaussians and moved held-out IoU from 0.895 to
  0.898. That is marginal, and it is kept only because it passed the held-out check.
  - Free geometry motion was not tried. The colour stage shows that misalignment from non-rigidity is the bottleneck,
    and moving geometry would mostly fit that misalignment.
  - The janus extra ears on the fcloaf asset survive (blue regions in its overlays).

## How much of her is measured

Fraction of her rendered surface, over 64 viewpoints on a sphere, that comes from Gaussians whose evidence outweighs
the generated prior:
- **Data outweighs the prior (W > 1):** 77 %. By hemisphere of viewpoints: upper 87 %, lower 67 %.
- **At least 10 pixel samples (W > 10):** 40 %.
- **Seen at all:** 88 %.

The unmeasured parts are her right and rear-right side (only 4 right-view loaf frames survived registration), the
underside, and the far side of the tail. The magenta areas in `data/out/refine/heroloaf7/turntable.mp4` show them.
Caveat: "measured" here means colour *tone* measured at roughly 1 to 1.5 cm scale, not fur detail.

## Next

- Align non-rigidly before fusing: the SMAL-bound avatar of research/recon.md section 2, or at least a regularised
  per-sighting 2D flow. Without it more sightings will not sharpen the coat.
- Fuse at higher resolution once aligned.
- Add right-side and crouch-drinking frames with their own asset.
- Run the same pipeline on a standing/walking asset (`--posture walking standing`).
- SH degree 1 was skipped. Each point is seen from a narrow range of directions, so view dependence is unconstrained.
