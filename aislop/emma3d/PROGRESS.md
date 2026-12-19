# emma3d — a 3D model of Emma

Goal (owner, 2026-12-13): research how to build a 3D model of Emma (the cat) from the food-camera
footage and the photo gallery, then build it.

Inputs are read-only and live in ../emmanet/data (NVR clips + frames, emma.pet photos). Everything
heavy here goes under data/ (gitignored): data/src (third-party clones), data/weights, data/sets
(curated frames + masks), data/out (results).

## v7 · 2026-12-16 · a standing rig and the front entry crossing

Open `data/out/asset_v7/review.html` locally to view the comparisons and step through the walk.
The clip `data/out/asset_v7/renders/entry_vs_v7.mp4` pairs 54
consecutive camera frames with 54 frames of the model, once at normal speed and once at half
speed. The view of the model stays low to expose the foot contacts. `steps.jpg` compares four
poses from higher up. `face_comparison.jpg` pairs a separate gallery photo with the front render.
Keep the footage, photos and comparison files local.

Open `data/out/asset_v7/final/emma_v7.blend` for the full coat or
`data/out/asset_v7/final/emma_rigged_v7.glb` for the browser version. The default manifest
in `viewer/serve` puts v7 first and retains v6 and the earlier models. The new rest frame is
the fitted stand. Use v6 for actions that depend on the previous skeleton.

### What changed

The old shoulder weights kept the bib nearly immobile while the front legs swung.
The new armature has a blade on each side, distinct fore and hind swing paths, a soft limit
on elbow extension and a spine that transfers weight between the forequarters and pelvis.
The head reaches forward, the ears swivel separately, and the tail follows the hips through
a low delayed sweep. The gait comes from the rightward crossing in Front Entry 5544d4e4.
The camera runs at about 30 fps. I aligned the first right fore contact to frame 352.
The far feet are sometimes hidden. Their timing and the joint paths are estimates.

| paw | landing relative to the first right fore contact | support duration in frame intervals |
| --- | ---: | ---: |
| right fore | 0 | 17 |
| left hind | 8 | 17 |
| left fore | 13 | 17 |
| right hind | 22 | 18 |

One stride spans 27 frames and 334 mm in the model. Physical scale remains approximate.
The in-place `walk` and travelling `crossing` span two strides over 1.8 seconds. Play frames
0–53 at 30 fps. Frame 54 is the closing key, with 668 mm of forward travel in `crossing`.
The short travelling `stride` ends at frame 27. The five-second `idle` ends at frame 150.
The viewer follows root motion and draws contact shadows on its own ground plane.

I projected IMG_1003 through the eye and nose landmarks onto the original head atlas.
IMG_5805 and IMG_3914 helped check the forehead markings, eyes, ears, collar and white
cheeks. The shoulder, thigh and saddle masks use the same standing coordinates across
the torso and neck texture tiles. The striped collar is a separate skinned mesh. Its
pendant is omitted. The new groom grows on the fitted surface. The build tests for hair
roots that stay behind during a crossing, then filters residual seam failures at evaluation.

### Checks and limits

The GLB check evaluates the exported skin on every baked frame, including both travelling clips.
It tests contact height, forward motion, loop closure, tail clearance and the head, blades and
pelvis. The rear pads land within 5 mm of the previous fore prints on their side by design.
The largest planted displacement is below 0.001 mm per frame at the baked keys.
These figures describe the rig. The footage alone cannot recover exact 3D paw or joint trajectories.
The eyes still follow the head and the lids do not blink. The under-chin shape, rear-leg
feathering and transitions into the shoulder are approximate. Browser fur strips are coarser
than the Blender strands.

### Rebuild locally

Requires the packed v6 file, the original v4.9 paint tiles, local gallery and entry clip.
The GPU lock serializes Blender jobs. Keep render batches short on the shared machine.

```sh
emma_job() {
    systemd-run --user --scope -q -p MemoryMax=10G -p MemorySwapMax=0 flock data/gpu.lock env/blender "$@"
}
emma_job emma3d/asset/stand_v7.py
env/run base python -m emma3d.asset.paint_v7
emma_job emma3d/asset/refine_v7.py -- --build --save
emma_job emma3d/asset/export_v5.py -- --v7
env/run base python -m emma3d.asset.check_v5 --v7
emma_job emma3d/asset/refine_v7.py -- --width 1024 --spp 34 --views face hero
emma_job emma3d/asset/refine_v7.py -- --width 1024 --spp 30 --views right side
emma_job emma3d/asset/refine_v7.py -- --width 688 --spp 14 --entry --frames 0 8 14 22
for first in $(seq 0 6 53)
do
    emma_job emma3d/asset/refine_v7.py -- --width 768 --spp 14 --frames $(seq "$first" "$((first+5))")
done
env/run base python curate/review_v7.py
```

## v6 · 2026-12-16 · shorter coat, narrower build and a three-stride walk

Open `data/out/asset_v6/final/emma_v6.blend` for the full groom. `viewer/serve` opens
`data/out/asset_v6/final/emma_rigged_v6.glb` in a three-quarter view that shows her tail.
Choose `walk` to see the revised gait. The model picker keeps v5 available.

Compare both flanks at the same scale in `data/out/asset_v6/renders/compare.jpg`. Watch
`compare_walk.mp4` for v5 and v6 at the same point in each step, or `emma_v6_walk.mp4` for v6 alone.
The videos repeat over 5.4 seconds. The studio camera is stationary.

### Shape

I reviewed the side cutout and the front entry sequences again. The long locks in v5 obscured
the elbows and hocks. I tightened the waist, raised the belly between the legs and tapered the
socks into smaller paws. I reduced clumping and shortened the strands by region. The bib and
tail have extra short undercoat to keep the skin covered. The GLB samples those hairs for the
coat strips and bakes the leg colours from the Blender groom.

The numbers below describe the two assets at model scale. The actual cat's size remains approximate.
`measurements.json` contains the full comparison. The strand figures are median lengths in the
rest groom. Widths measure the mesh before fur in the stand pose.

| measurement (mm) | v5 | v6 |
| --- | ---: | ---: |
| body coat | 42.9 | 27.5 |
| ruff | 25.1 | 16.7 |
| tail coat | 48.0 | 37.4 |
| body width at y = 20 mm | 117.6 | 101.5 |
| foreleg at z = 45 mm | 30.2 | 25.4 |
| hock at z = 67 mm | 36.0 | 27.4 |
| forepaw at z = 8 mm | 38.0 | 33.6 |

### Motion

The wrist leads the toes through swing, the hind paw tucks earlier and passes just outside
the forepaw. The underside of the belly follows the spine where the inside knee used to pull it.
The camera-based foot timings from v5 still apply. The tail is hand animated with seven segments
that follow the hips at different delays. The tip curls over a slower sweep with two short flicks.
The amplitude is an artistic estimate. The v5 timing notes and reference sheets are below.

- `walk` loops frames 0–80 at 30 fps. The feet repeat every 27 frames. The tail returns at frame 81.
- `stride` still travels 300 mm over 27 frames with a smaller tail swing for that short loop.
- `idle` still plays over frames 0–149, now with its own sweep and tip movement.

The GLB check uses the skinned paw vertices and the vertices weighted mostly to the final tail bone.
During the in-place walk the tip centre's vertical range changed from 30 to 62 mm and side range
from 73 to 91 mm. Planted paws move less than 0.002 mm per frame relative to the ground on the
baked keys. A foretoe reaches 0.072 mm below the plane during the transition. The fur where the
inner thigh meets the belly is still uneven in some views. The GLB strips look coarser up close.
The fixed gaze and simplified toes remain.

### Rebuild locally

Use the same packaged v4 and v4.9 inputs as v5. The comparison scripts also read the v5 files.
Without `--v6` the shared build scripts still target v5.

```sh
emma_job() {
    systemd-run --user --scope -q -p MemoryMax=10G -p MemorySwapMax=0 flock data/gpu.lock env/blender "$@"
}
emma_job emma3d/asset/refine_v5.py -- --v6 --save
emma_job emma3d/asset/export_v5.py -- --v6
emma_job emma3d/asset/measure_v6.py
env/run base python -m emma3d.asset.check_v5 --v6
emma_job emma3d/asset/render_v5.py -- --v6 --width 912 --spp 36 --views right side
emma_job emma3d/asset/render_v5.py -- --v6 --width 890 --spp 32 --views hero
for first in $(seq 0 5 80)
do
    last=$((first+4 < 81 ? first+4 : 80))
    emma_job emma3d/asset/render_v5.py -- --v6 --walk --width 704 --spp 12 --frames $(seq "$first" "$last")
done
systemd-run --user --scope -q -p MemoryMax=10G -p MemorySwapMax=0 env/run base python curate/review_v6.py
```

## v5 · 2026-12-16

Open `data/out/asset_v5/final/emma_v5.blend` for the packed textures, rig and full strand coat.
Blender shows a subset of the strands in the viewport. Cycles renders the whole groom.
`viewer/serve data/out/asset_v5/final` loads `emma_rigged_v5.glb` with simplified coat strips and starts in `idle`.
Earlier versions are still in the model picker. The GLB also retains the old pose and test clips.

Under `data/out/asset_v5/renders/`, start with `emma_v5_walk.mp4`, `compare_walk.jpg` and
`compare.jpg`. The walk comparison follows Emma in the front entry from frame 135, aligned to
the near forepaw landing in the render. Both columns advance by six frames per row. Allow for
the two camera angles. The face comparison uses IMG_1003 from emma.pet and approximate eye spacing.
Keep these comparisons local along with the footage.

### Shape and gait

- The review set in `ref/` adds 80 gallery photos and one visible-light frame per selected clip
  from four cameras (32 food camera, 16 front entry, 16 kitchen entry, 7 G4 Instant). The script
  skips v4's selected photo and food-camera paths. I also checked the live gallery index and
  six originals against the local mirror. The extra views guided the sculpt and animation by eye.
- The v4 upper lids and eyeballs made her look startled. The new lids overlap the irises, the
  muzzle has rounded whisker pads and a shaped nose and lip seam, and the ears angle out.
  The coat forms smaller locks on her face, with longer ones over the ruff, rump and tail.
- Her rump sits higher and farther back, the belly hangs lower, and the forelegs can move
  independently of the bib. The forelegs and hind legs have separate skinned sections with
  toe grooves, wrist and hock bends, and short fur over the feet.
- Front entry clip `f8391782` at 29.98 fps shows successive near forepaw contacts at roughly
  4.5 and 5.4 seconds, with about 0.55 seconds in stance. The food camera recorded
  `ec54abf5` at 20.03 fps. Approximate landings around the bowl were right fore 120,
  left hind 125, left fore 128, right hind 133, right fore 137. Contact labels can be off
  by a frame or two. `48b12f53_4` and `792e300e_2` show shorter steps near the bowl.
- I used 27 frames at 30 fps with 61% stance. Each hind foot lands about a fifth of a cycle
  before the forefoot on that side. The shoulders slide, hips and chest shift in opposition,
  and head and tail follow with different timing. This is hand animation with a two-bone solve.
  The 300 mm stride is an estimate based on the food-camera floor projection and assumed tile size.
- `idle` plays frames 0–149. `walk` loops in place over 0–26. Frame 27 repeats frame 0.
  `stride` advances 300 mm over 0–27, so accumulate root motion for continuous travel.
  The simple viewer resets it at the end. The preview video repeats `walk` six times.
- `contacts.json` measures the lowest paw ring in mm, compensating for travel before measuring
  slip and loop error. `check_v5.py` independently skins the exported legs and checks the
  planted vertices at every baked frame. Maximum movement during support was under 0.002 mm
  per frame in both exports. The lowest GLB toe reached about 0.07 mm below the plane.
  These tests check the animation against the chosen timing. They do not measure physical accuracy.

### Remaining faults

The gaze is fixed relative to the head. The forehead fur has some regular ridges and one cheek
fans out more than the other. The legs overlap the body inside the coat, and a small seam can
show near the shoulder. The socks and toes are simplified. The GLB loses much of the chest
volume and fine fur. The raw face render preserves hairs with some grain. Denoising smooths
the chest and paws in the other views.

### Rebuild locally

Uses the packaged v4, `asset_v4/v49work/eyes_v49_{balls.json,D.npz}` and the existing rig clips.
Run from `aislop/emma3d` with the local source mirror available.

```sh
emma_job() {
    systemd-run --user --scope -q -p MemoryMax=10G -p MemorySwapMax=0 flock data/gpu.lock env/blender "$@"
}
emma_job emma3d/asset/refine_v5.py -- --save
emma_job emma3d/asset/export_v5.py
env/run base python -m emma3d.asset.check_v5
emma_job emma3d/asset/render_v5.py -- --width 912 --spp 48 --views hero portrait right side back
emma_job emma3d/asset/render_v5.py -- --width 912 --spp 180 --raw --views face
for first in 0 5 10 15 20 25
do
    last=$((first+4 < 27 ? first+4 : 26))
    emma_job emma3d/asset/render_v5.py -- --width 740 --spp 20 --walk --frames $(seq "$first" "$last")
done
systemd-run --user --scope -q -p MemoryMax=10G -p MemorySwapMax=0 env/run base python curate/review_v5.py
out=data/out/asset_v5
ffmpeg -framerate 30 -i "$out/walk/%03d.png" -vf 'loop=loop=5:size=27:start=0' \
    -pix_fmt yuv420p -c:v libx264 -crf 15 -movflags +faststart "$out/renders/emma_v5_walk.mp4"
```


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

The previous asset is in data/out/asset_v4/final/: `emma_v4.blend` (armature, skinned mesh, three 4k texture tiles, strand
fur, poses as actions; opens in "stand"), `emma_rigged_v4.glb` (no fur, 11 actions), `models.json` for the viewer
(v4 first, v3.2 second in that manifest). Renders: data/out/asset_v4/renders/emma_v4_*.png (both sides, both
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
