# Fur: volume for the long-haired coat (2026-12-14)

Code: `emma3d/fur/` (body.py, measure.py, grow.py, verify.py, recipe.json). Results: `data/out/fur/{walk,loaf}/`.
Base: `data/out/gen/BEST/{walk,loaf}` v2 splats. Registrations are reused unchanged from `data/out/refine/best_{walk,loaf}`
(the shared scale, the heading and the per-frame rigid poses of accepted frames).

```
env/run base python -m emma3d.fur.measure --posture walk                    # deficit.{json,md}
env/run base python -m emma3d.fur.grow --base <ply> --posture walk --out <ply> [--calibrate]
env/run base python -m emma3d.fur.verify --posture walk --fur data/out/fur/walk/fur.ply
```
`grow` writes the furred .ply (base Gaussians first and unchanged, then the fur) and `<out>.fur.npz`, which holds
`n_base`, `parent` (the base index of each fur Gaussian), `segment` (0 = root .. 3 = tip) and `region`.
Fur colour is the parent's f_dc, copied exactly.

## 1. Deficit: what the silhouettes say

Frames are split by clip: walk has 115 measurement and 35 held-out frames, loaf 86 and 38.
- At every silhouette-boundary pixel of the rigid render, the signed distance to her SAM mask outline is converted to
  tiles using the render depth.
- Each frame gets one median per region. The table gives the median and quartiles of those medians.
- Full tables per view are in `deficit.md`. The picture (chart plus region maps on frames) is `deficit.png`.

| median offset, tiles (% of body length) | back | head | face+ears | chest | belly | britches | tail | leg | paw |
|---|---|---|---|---|---|---|---|---|---|
| walk (body 0.777 tiles) | +0.005 (0.6%) | -0.010 | +0.010 (1.3%) | -0.004 | **+0.022 (2.8%)** | +0.008 (1.0%) | -0.003 | +0.004 | -0.011 |
| loaf (body 0.698 tiles) | -0.002 | -0.009 | +0.017 (2.5%) | +0.009 (1.2%) | +0.003 | +0.003 | -0.025 | | -0.028 |

**Main finding:** at the registered scale the base is not much smaller than she is.
- The interquartile ranges are about ±0.01 tiles, so pose noise is as large as most of the medians.
- The clear deficits are the walking belly fringe (+2.8 % of body length), the walking britches seen from the right
  (+0.021), and the head/face (about 1.3-2.5 %, but I gave the face no fur).
- Walk tail: the median offset is about 0. On held-out frames, real tail-zone area divided by render area is 1.23
  (1.03 on the measurement frames). So the plume is at most about 20 % wider than the model's tail in silhouette,
  not several times wider.
- The likely reason is that the registration fitted one scale against these same fluffy masks. Uniform fluff cannot be
  told apart from scale, so it has already been absorbed into s. On top of that, SAM trims the fur tips.
- Silhouettes therefore cannot justify a thick uniform coat. Only the region-specific excess above is real.

## 2. Growth

- Each strand has 4 elongated, ribbon-like Gaussians. They start at visible, opaque surface Gaussians, 90 k strands per asset.
- Normals are the negative gradient of a blurred opacity grid.
- Flow per region: back to the tail and down the flanks; belly down; britches back and down; chest forward and down;
  tail along its local axis, outward; legs down.
- Opacity fades from 0.45 to 0.06. Strand directions are jittered.
- Length = max(deficit, 0) + a "wisp" margin, about 0.012-0.045 tiles by region.
- Each strand is sunk into the shell by a per-region depth. The depth is calibrated on the measurement frames (3
  iterations) so that the outline moves out by the measured deficit and nowhere past it.
- A region still more than 0.006 tiles past her outline at the deepest sink gets no fur. That dropped the loaf's
  britches and tail.
- Regions with a deficit below -0.01 get no fur. Neither do face, ears or paws, nor any root within 0.03 tiles of them.
- No roots on the floor contact, and nothing below z = 0. The first loaf version grew fur under her belly, which pushed
  the outline out and covered her nose; this fixed it.

## 3. Verification (held-out clips; `verify.md`, `offsets.png`, `overlays.jpg`)

| | silhouette IoU median | frames better |
|---|---|---|
| walk | 0.759 → **0.770** | 29 / 35 |
| loaf | 0.845 → **0.851** | 33 / 38 |

Region by region, scored as zone IoU on a fixed partition taken from the base render:
- **Walk improves:** belly 0.704 → 0.796, back, tail (+0.005), leg and paw.
- **Walk is neutral:** head and face.
- **Walk is worse:** chest (0.619 → 0.610) and the britches median (0.865 → 0.847; the mean is 0.794 → 0.799).
- **Loaf improves:** back, belly and head.
- **Loaf is worse:** chest (0.754 → 0.747) and the britches median.
- So "better in every region" is **not** met. The chest is worse in both postures, and on held-out frames its outline
  overshoots by about 0.004-0.015 tiles, although it was on target on the measurement frames.
- I did not tune against the held-out frames.
- Tail width (walk, tail-zone area real / render on the same partition): 1.23 → 1.17. The tail moved a little toward
  her plume, not all the way.

**By eye** (`turntable_sheet.jpg`: base and fur rows at -10°, 15°, 35° and 65°; `turntable.mp4` base | fur):
- It reads as a fluffy cat, not a hedgehog. Hard shell edges become soft, translucent wisps. The jagged walking belly
  line becomes a hanging fringe. The loaf looks like a pooled long-haired loaf.
- Eyes, nose, ears and paws stay clear.
- A version with 1.7x longer wisps looked spiky around the neck and smeared the patches. It also lowered IoU on the
  measurement frames, so it was rejected.
- Cost: the coat's patch contrast is slightly softened, because the translucent strands blend over the surface.

## Caveats

- All gains are small (about +0.01 IoU). They sit near the size of the pose noise and are measured in tiles, an
  unknown real length.
- The parent mapping and colour inheritance are verified exactly: base unchanged, fur f_dc equal to the parent's.
- Re-running `grow` is not bit-identical. Visibility and normals use GPU atomics, so the root set changes by about 0.1 %.
- The walk head region ends up bare: the 0.03-tile guard around face and ears covers it.
- The growth is a hand-set prior (flow, lift, wisp). Only the outline extent per region is fitted to data.


# Groom: strand fur in Blender (2026-12-14, second job)

Code:
- `emma3d/fur/groom.py` is the Blender script. It reads one JSON, `emma3d/fur/groom.json`.
- `groom_maps.py` bakes the UV region map (base venv).
- `groom_render.py` renders the studio turntable, close-ups, keyframe cameras and silhouettes.
- `fur_check.py` checks the silhouettes against her masks.
- `groom_keys.py` writes the cameras for the real keyframes.
- `groom_pose.py` is the rig pose test.

Outputs:
- `data/out/fur/groom/emma_fur.blend` and `turntable.mp4`.
- `renders/`: `turntable_sheet.jpg` (8 azimuths at 20°), `closeups_sheet.jpg` (head, ruff, flank, tail), `keyframes_sheet.jpg`, `pose_sheet.jpg`.
- `check/score_*.json` and the paintable region map `groom_regions.png`.

```
env/run base python -m emma3d.fur.groom_maps                  # regions of body.py -> UV map (paint it to move borders)
env/blender emma3d/fur/groom.py [-- --params <json> --out <blend>]
env/blender emma3d/fur/groom_render.py -- --blend data/out/fur/groom/emma_fur.blend --out <dir> --what turntable,closeups
```

## Build

**Hair system: Blender's hair-curves object (`Curves`), not particle hair.** It is attached to the surface through
`surface` + `surface_uv_coordinate`, and everything runs headless.
- Python combs about 9 k guide strands plus 3 k guard-hair guides, each with 9 points. Every guide follows the flow
  field of `emma3d.fur.grow`:
  - head to tail along the body, and down the flanks
  - a ruff that runs forward and down
  - belly fur hanging down, britches running back and down
  - a tail that flares outward and back along its own axis
  - fur pointing down the legs
- Each guides object carries one geometry-nodes modifier made of **Blender's own procedural hair assets**:
  1. Interpolate Hair Curves, to render density: about 260 k coat strands plus 30 k guard hairs.
  2. Trim, for length variation.
  3. Clump Hair Curves.
  4. Frizz Hair Curves.
  5. Set Hair Curve Profile, for taper.
  6. **Deform Curves on Surface**, so the strands follow any deformation of the mesh.
- Regions come from a UV-space map, `groom_regions.png`, baked from `body.py`, so the script works on any mesh with
  these UVs. The mesh also gets vertex groups `fur_<region>` and the attributes `fur_length`, `fur_density` and `fur_shrink`.
- **Colour:** Principled Hair, direct colouring. The albedo texture is looked up at each strand's root UV, so
  repainting the PNG recolours the fur. Tips are 10 % lighter and 15 % less saturated, plus ±6 % brightness per strand.
  In the renders, whites come out brighter than the generated albedo's whites (sRGB 0.82-0.86 against 0.59-0.67 at
  the 95th-99th percentile). The grey cast is the generated albedo, not the hair shader.
- **Skin:** a Displace modifier sinks the skin along its normals by `fur_shrink`. The amount is capped at 30 % of
  the local thickness (an inward ray to the opposite wall) and smoothed across region borders.
- **Bare spots:** the eyes and nose are located from the albedo and kept bare within 6 mm, with fur shortening toward
  them over 4 cm.

| region | coat length mm | guard mm | lift | density | skin shrink mm |
|---|---|---|---|---|---|
| back | 12.0 | 30 | 0.2 | 1 | 4.5 |
| head | 5.0 | 0 | 0.12 | 1.3 | 3.0 |
| face | 1.5 | 0 | 0.02 | 0.7 | 0.0 |
| chest | 34.0 | 44 | 0.35 | 1.2 | 13.0 |
| belly | 35.0 | 45 | 0.3 | 1 | 4.0 |
| britches | 40.0 | 50 | 0.35 | 1.1 | 15.5 |
| tail | 27.0 | 40 | 0.3 | 1.3 | 12.0 |
| leg | 7.0 | 0 | 0.12 | 1.4 | 4.0 |
| paw | 4.0 | 0 | 0.15 | 1.6 | 5.0 |

**What is measured and what is taste:**
- Measured: only how far each region's furred outline reaches. The **shrink depths** were tuned in 4 rounds on the 115
  measurement frames so that skin plus fur reaches her outline.
- Taste: lengths, guard hairs, lift, clump and frizz are a groomer's prior for a long-haired cat. The masks cannot see
  inside the outline, and SAM trims the wisps.
- Everything in metres assumes the **guessed** 0.457 m tile.

## Silhouette check

Setup:
- Rigid registrations of `best_walk`, with cameras built as `Vw @ world_from_canon`.
- Cycles alpha at 320 px.
- Base = the rest mesh as it is. Groom = shrunk skin plus fur.
- Zones use the base's region partition.

| | IoU, base → groom | frames better |
|---|---|---|
| measurement, 115 frames | 0.767 → 0.775 | 52 |
| held-out clips, 35 frames | 0.759 → 0.764 | 22 |

Held-out results by region:

| region | zone IoU, base → groom | outline offset, tiles (+ = she is bigger) | verdict |
|---|---|---|---|
| belly | 0.875 → 0.918 | +0.036 → +0.015 | gap half closed |
| legs | 0.737 → 0.749 | | better |
| tail | 0.562 → 0.581 | +0.008 → -0.013 | about 6 mm too wide now |
| britches | 0.885 → 0.868 | | worse; about 4 mm overshoot |
| head | 0.928 → 0.920 | | slightly worse |
| chest, back, face, paws | within ±0.01 | | about equal |

- **The groom is silhouette-neutral to slightly better.** The volume comes mostly from shrinking the skin, not from
  growing her outline. The data never allowed a fat plume: the generated tail is already as wide as her masked tail,
  so the tail fur is 2.7 cm long and lifted only 0.3.
- The first, untuned groom overshot badly: IoU 0.738, with the tail 3 cm too wide. That is why the skin shrink exists.

## By eye

- **Body:** from 2-3 body lengths away it reads as a long-haired calico. Flanks, britches and belly fringe look like
  soft, clumped long fur, the legs are fuzzy, and the tail is bushy.
- **Head:** not yet good.
  - The face is still the generated face. The short facial fur shows **white speckles in close-ups**, probably the
    ends of the very short strands catching the light.
  - Ears are thin and plastic-looking.
  - The eye/nose finder is a heuristic I did not verify. Its eye estimates are asymmetric by 3 cm, so they are
    probably wrong.
- **Against real keyframes** (`keyframes_sheet.jpg`): the left view lines up well. Her real coat is much warmer and
  more saturated; that is the generated albedo, waiting for PAINT's real texture.
- **Rig** (`pose_sheet.jpg`, `emma_rig_poses.blend`, actions `walking_left` and `standing_front-left`):
  - Skin weights were transferred to `emma_rest` by nearest vertex; the largest match distance was 0.0001 mm.
  - The strands follow the posed body, with no floating hair.
  - **The head deforms badly in both poses** (smeared ears and face). That is the rig's head skinning, not the fur.

Not done:
- Per-region clump and frizz.
- Ear tufts.
- A loaf groom.
- A render with PAINT's real albedo.


## Round 2: painted albedo, face, ears, rig, hand-over (2026-12-14)

**Changes**
- **Colour.** Default albedo is now PAINT's `data/out/paint/albedo_4k.png` (`--albedo` overrides it). The skin uses
  the same image, rough, with sheen tinted by the albedo.
- **Face layer.** A third hair layer, `face`: 60 k short (3.5 mm), fine, dense strands on face, head and ears, with
  almost no clump or frizz. It replaces the sparse long strands that caused the speckle.
  - Face fur radiates from the nose over muzzle and brow.
  - Cheeks below the eyes grow 2.2× longer and sweep back (cheek ruff).
  - Ears are a new region in the UV map (index 9): short fur on the backs, tufts 3× longer inside, standing up.
- **Eyes** are placed from the painted texture: groom.json `features_uv`, read by eye at 4k px (3245, 535) and
  (3385, 855). They stay bare within 5.5 mm. The **nose leather** is placed from geometry: the lowest midline point at
  0.6 eye-distances from the eyes, bare within 5 mm. **This nose placement is a heuristic I have not verified**;
  give `nose: [u, v]` once someone reads it off the head island.

**Painted vs generated albedo** (`renders/albedo_compare_sheet.jpg`, `renders/keyframes_sheet.jpg`):
- **The painted albedo reads more like her where it matters most:** her real eyes and face, and clean white chest,
  legs and paws. Whites stay white under the hair shader.
- **The generated albedo has bolder, more coherent patches on the flanks.** The painted flanks are paler and more
  mottled.
- **Neither is as warm or saturated as the real lamp-lit frames,** whose orange and black patches are much stronger.
  - Part of that is lighting: neutral studio light against her warm lamp.
  - Part may be the shader's tip desaturation (15 %).
- Patch borders do not turn to mud. Strands take their colour at the root, so borders stay as sharp as the texture.
- Still wrong:
  - Small glossy white spots on the white skin of the hind legs, where the fur is sparse.
  - The painted top of the head shows a second, ghost-like face pattern: a texture issue.

**Silhouette after round 2** (held-out 35 frames): IoU 0.759 → 0.764, 23 of 35 frames better. Per region it is as
before: belly better, britches slightly worse, tail about 6 mm too wide.

**Rig**
- Weights come from `emma_rig_canonical.glb` (rigid head) and `emma_rig_poses.blend`, matched to emma_rest by nearest
  vertex; the largest match distance is 0.0001 mm.
- `renders/pose_sheet.jpg` shows `walking_left`, `standing_front-left` and a hand-set `head_turn` (neck and head
  lifted about 0.35 rad and turned about 0.3 rad). The canonical-glb version is `pose_head_turn_canonicalglb_*`.
- The fur follows the pose.
- The head itself is no longer smeared, but **on the side away from the turn, the neck and cheek skin still stretch
  into a smear**, and the fur on it stretches too. I can't tell whether that is the neck weights or my rough hand pose
  (bone-local Euler angles I did not check against the rig's axes).

**Hand-over for assembly** (`emma3d/asset/assemble.py`):
- **What to take:** `data/out/fur/groom/emma_fur.blend`, not an .npz. Append `emma_rest` plus the three curves
  objects `fur_coat`, `fur_guard` and `fur_face`.
- **What the curves carry:** each has its geometry-nodes modifier, with local copies of Blender's hair node groups, so
  no asset library is needed. It also has the `emma_fur_strands` material. Guides are attached through
  `surface = emma_rest`, UV map `UVMap` and `surface_uv_coordinate`.
- **What the mesh needs:** `add_rest_position_attribute = True`. The Armature modifier must come **before**
  `fur_shrink` (Displace).
- **Verified** by `groom_append_check.py`, log in `append_check.txt`:
  1. Appended into an empty file and bound to the canonical rig.
  2. Posed so the skin moves up to 107 mm.
  3. 260 k + 30 k + 60 k strands evaluate, and every sampled root stays on the posed skin (max 0.00 mm).
- **Using another mesh object:** point each curves object's `surface` at it.
- **Regrooming a grafted head:** rerun `groom.py`. Everything is driven by `groom_regions.png` (UV space) and
  `groom.json`; only `features_uv` must be re-read if the head island's texture changes.


## Round 3: colour calibration (2026-12-14)

Code: `emma3d/fur/color_stages.py`. Tables: `data/out/fur/groom/color/stages_<tag>.md`.

**Method.** Sample about 4,900 rest-mesh points that are visible (ray cast) from the 3 keyframes PAINT painted its big
regions from (left and right flank, front), and that lie well inside her mask. Class them by painted-albedo colour.
Median per stage:

| class | (a) real, PAINT white balance | (b) painted albedo | (c) bare mesh, studio | (d) groom round 2 | (d) groom round 3 |
|---|---|---|---|---|---|
| dark | Y 0.041, S 0.43 | Y 0.006, S 0.74 | Y 0.015, S 0.41 | Y 0.045, S 0.18 | **Y 0.014, S 0.15** |
| orange | Y 0.152, S 0.45 | Y 0.098, S 0.50 | Y 0.121, S 0.47 | Y 0.123, S 0.37 | **Y 0.082, S 0.54** |
| white | Y 0.405, S 0.19 | Y 0.566, S 0.04 | Y 0.640, S 0.04 | Y 0.460, S 0.02 | **Y 0.429, S 0.02** |
| mid flank | Y 0.161, S 0.37 | Y 0.144, S 0.28 | Y 0.170, S 0.25 | Y 0.191, S 0.18 | **Y 0.132, S 0.30** |
| white/dark Y ratio | 9.8 | 99 | 42 | 10 | **30** |

Y is linear luminance; S is HSV saturation. In (a), each real point is the projected pixel of a rigidly registered
mesh. Her pose differs per frame, so classes mix at patch borders and (a) is noisy.

**Where the contrast went: the fur shader, not the texture.**
- The painted albedo is darker and more saturated than its source frames, not paler. There is no reason to send it
  back to PAINT.
- The bare mesh keeps most of it (contrast 42).
- Round-2 fur flattened it to 10: dark patches 3× too bright and grey, every class desaturated.
- The fitted response was about groom = 0.5 · albedo^0.5 per channel: multiple scattering lifts the darks.

**Fix**, in `groom.json material`:
- **Pre-compensation:** per-channel strand colour = clamp(gain · albedo^power), with power 2.46 / 2.65 / 2.75 and gain
  13.4 / 24.1 / 39.3. Fitted in 2 iterations.
- **Tip lightening and tip desaturation removed:** `tip_lighten` and `tip_desaturate` are 0.
- **IOR 1.55 → 1.35:** the white specular sheen on dark strands was what greyed the dark patches.
- **Results:**
  - Dark luminance now matches the bare mesh (0.014 vs 0.015); dark saturation is still low (0.15 vs 0.41).
  - Orange and mid are about 25 % darker than bare, and slightly more saturated.
  - White is neutral, but 0.43 vs 0.64. White strands are already at the shader's maximum colour, so it cannot
    get brighter without blowing out.
- **Rejected:**
  - One shared power and gain kept hues but cost 20-35 % brightness (`stages_fur_c3.md`).
  - The Huang hair model came out too dark overall without a refit.

**In her light** (`renders/keyframes_sheet.jpg`: real as filmed | neutral studio | warm lamp-like key):
- Dark patches are now near-black brown, orange is orange, white is white. The warm render of the left keyframe reads
  like her.
- Mismatches that remain: pose, and her face against the bowed asset head.

**Not fixed:**
- **(4) Glowing white patches on the thin-furred hind leg and thigh.** Visible in `renders/close_flank.png` and
  `close_tail.png`. Making the skin matte (specular 0, sheen 0.15) and darkening it to 0.85 of the albedo did not
  remove them. Not diagnosed: either bare skin is showing, or it is the leg-fur strands.
- **A slight yellow-green cast on beige fur around the rump and tail root**, probably from the per-channel powers.


## Head groom on the grafted head (v2 mesh, 2026-12-14)

Code: `emma3d/fur/head.py` (numpy), called by `groom.py` when groom.json has a `head` block. groom.py is again the
single entry point. It replaces the MESH builder's `emma3d/asset/groom_v2.py`, whose UV-map repaint is no longer
needed: the head ignores the UV region map.

**Landmark-driven**
- The head frame comes from the landmarks in the graft's `placement.json`; v2 is copied to
  `data/out/fur/groom/head_placement_v2.json`.
  - Origin: the eye midpoint. Axes: the eye axis, and nape → nose. Unit: the eye distance.
  - The eye spheres `eye_L` / `eye_R` in the mesh file override the eye landmarks.
- Head vertices = mesh part 1 in front of the neck cut plane. The neck sleeve behind it gets body fur: back fur on
  top, chest ruff below.
- Zones and lengths, in mm. All are a groomer's prior; none are measured.

| zone | length | note |
|---|---|---|
| eye opening | bare | 1.15 × the opening's radius |
| nose leather | bare | |
| bridge and muzzle | 2 | dense |
| whisker pads | 2.5 | |
| chin | 5 | |
| brow | 4 | |
| under-eye cheeks | 5 | |
| forehead and crown | 9 | flows back between the ears |
| cheek ruff | 36 | swept back and down, growing toward the neck so it merges with the chest ruff |
| throat | 30 | |
| ear backs | 3 | |
| ear rims | 7 | |
| inner-ear tufts | 12 | pale |

- Zone borders are smoothed over the mesh (length, lift, flow).

**Layers** (object names are listed in groom.json `objects`):
- `fur_face`: 240 k fine, short strands. This is now the dense head layer.
- `fur_ruff`: 64 k strands.
- `fur_eartuft`: 2.5 k strands, tinted 50 % toward white.
- `fur_whiskers`: 33 whiskers, not interpolated, thick tapering roots, white Principled Hair.
  - 12 per side from the pads (4 rows × 3, fanned, slight droop), 3 brow whiskers per eye, 3 on the chin.
- Hair materials use the shared node group `EmmaAlbedo` when the mesh file has one, otherwise `albedo_paint_4k.png`.

**Checks**
- Appended into the MESH builder's `emma.blend` rig and posed with the head lifted and turned (skin moves up to
  112 mm): all six hair objects evaluate, and every sampled root stays on the posed skin (0.00 mm). Log in
  `append_check.blend`; render `renders_head/pose_head_turn_*`.
- The eye spheres are not parented in my test file, so they stay behind in that render. That is an artefact of the
  test, not of the asset.

**By eye** (`renders_head/head_vs_portraits.jpg`, `close_*.png`, neutral and warm):
- The mask look is gone. The face is covered in short, dense fur that follows muzzle and brow; the bare pink nose and
  the eyes stay clear.
- Whiskers read as hers.
- The cheeks run into the ruff and neck with no hard edge from the front or the three-quarter view.
- **Not right yet:**
  - The head is boxy and the eyes bulge (geometry; v3 is coming).
  - A dark ring around the eyes, an orange cheek spot and a bluish crown patch (texture).
  - Ear tufts are modest, and the back of the head still has a smooth patch where the graft meets the sleeve.
  - The ruff is wide and square from the front.


## Head on v3, outline and whites (2026-12-14)

The groom runs on rest mesh v3 in one command: `env/blender emma3d/fur/groom.py`.
- `head.landmarks` points at `data/out/fur/groom/head_placement_v3.json`, copied from the graft work dir
  (`scratchpad/g6/placement.json`).
- Hair materials call `EmmaAlbedo` (three UV tiles), and the skin material is left alone.
- Body layers take per-vertex regions in head mode, because head and neck UVs now lie beyond u = 1.
- Append check against `emma.blend` v3: all six hair objects evaluate. Roots stay on the posed skin at p99 0.00 mm,
  but a handful of body-coat roots end up 1-3 cm off: the mesh in `emma.blend` differs by up to 4.4 mm from
  `emma_rest.blend`.

**Outline** (`emma3d/fur/head_outline.py`, `data/out/fur/groom/outline/`; table in `outline_table.md`, overlays
in `overlay_*.jpg`). Measured in eye distances, from each portrait's own refined camera, head only:

| measure (eye distances) | hers | model before | model after |
|---|---|---|---|
| width_eye | 2.64 | 2.57 | 2.40 |
| width_cheek | 2.93 | 2.11 | 2.15 |
| width_jaw | 2.95 | 0.93 | 0.96 |
| crown | 0.83 | 1.45 | 1.45 |
| ear_top | 1.43 | 1.45 | 1.45 |
| ear_clear | 0.51 | 0.00 | 0.00 |
| ruff_start | -1.00 | -1.00 | -1.00 |

- Width at eye level matches: 2.40 against her 2.64.
- **The crown is 1.45 above the eye line against her 0.83, and the ears do not stand clear of it** (0.00 against
  0.51). This is the skull, not the fur: shortening crown fur 9 → 5 mm did not move it. The fix is in the mesh
  (lower crown, taller and narrower-set ears).
- Below the eyes the model is narrower than she is (2.15 against 2.93). Sweeping the cheek ruff outward, and making
  it start below the cheekbones (`z_ramp`), did not widen the 50 %-alpha outline: the ruff tips are too sparse to
  count at 50 % coverage.
- The ring of short fur around the eyes is in (`_eye_ring`).

**Whites on the head**, studio light, muzzle and blaze, p90 linear Y:
- bare skin 0.47, fur 0.50, fur with 32 bounces 0.52.
- So the head's white fur is not dimmer than the skin. The grey-beige comes from the texture's whites (about 0.71
  sRGB) and neutral exposure.
- The strand colour is already at its maximum (zero absorption) for those texels, so no lower absorption floor
  exists.
- I did not test thinner strands.
- `color_stages.py` gives wrong classes on v3, because its albedo lookup ignores the new UV tiles. Not fixed.


## Final head on v3.2 and assembly (2026-12-14)

- `head.landmarks` → `data/out/asset/head_placement.json` (published by MESH).
- Eye openings and lid rims bare to the opening radius + 1.8 mm.
- **Face layer:** 400 k fine strands (radius 0.03 mm), 1.5-3 mm on muzzle, bridge, brow and under the eyes; whiskers
  as before.
  - The body colour pre-compensation (power 2.5-2.75, gain 13-39) clamped her cream-orange brow to white, so the face
    layer now has its own milder pre-compensation (power 1.6, gain 1.4).
  - With it, the brow marks, the blaze and the nose stay visible at p24's distance.
- **Cheek ruff:** 150 k strands, thicker tips (taper 0.08 → 0.04 mm), clump 0.55, starting below the cheekbones.

**Outline on v3.2** (`outline/outline_v32.json`, `overlay_v32.jpg`), eye distances:

| | hers | model |
|---|---|---|
| width at eye level | 2.64 | 2.43 |
| width at cheeks | 2.93 | 2.19 |
| crown above eye line | 0.83 | 0.92 |
| ears standing above the crown | 0.51 | 0.70 |

- **Correction:** the crown and ears-clear numbers in the previous table (1.45 / 0.00) were wrong. The head-only render
  still showed the neck sleeve, which stood above the crown from the portrait cameras. It is now masked by head zone.
- The cheeks are still about 0.7 eye distances too narrow: the denser ruff did not reach 50 % coverage at the
  silhouette.

**Assembly:** ran `emma3d/asset/assemble.sh` twice, exit 0 both times. It took the groom: all six hair objects, mesh
match 0.0001 mm. My extra renders of the assembled `emma.blend` (rest pose, its own lights, optionally warm) are in
`data/out/fur/groom/renders_final/`:
- `head_vs_portraits.jpg`: p24 and p49 cameras, neutral and warm
- `keyframes_warm_sheet.jpg`
- `turntable_stand_sheet.jpg` and `turntable_alert_sheet.jpg`, from assemble's stills

**Plain read:**
- **From the front it is not her yet.** It is a furred calico with her nose, blaze and brow marks.
- **From the side** the body reads as her: patches, long fur, plume. The head reads as a cat.
- **Three worst things:**
  1. **Eyes** (assembly, not fur): glossy, bulging domes, iris barely visible, a dark rim.
  2. **A brown "beard"** on the chin and throat: long throat and ruff strands take the brownish neck-tile colour and
     sweep in front of the white chin. This is mine to fix: shorter throat fur near the chin, and the mild
     pre-compensation on the ruff too.
  3. **The lower face is narrow and square-jawed** against her round cheeks (2.19 vs 2.93).


## Face = the photograph (2026-12-14, last round)

- **No strands over the photo region.** That is muzzle, whisker pads, brow, under the eyes, nose, eyes, the chin front
  and lips, and the forehead between the brow marks.
  - A per-vertex photo weight is smoothed over the mesh, so strand density (× (1 − w)²) and length (× (1 − 0.85 w))
    fall off over about 1-2 cm into cheeks, crown, ears, chin underside and throat.
  - The weight is stored as the mesh attribute `fur_photo`.
- **Skin under it:** the file's own EmmaAlbedo material, with roughness 0.9, specular 0.1, and sheen 0.35 tinted by
  EmmaAlbedo.
- **A whisper of fuzz** (40 k strands of 1 mm over the photo region, untinted) made no visible or measured difference
  from p24's camera, so it is off (`fuzz.strands` = 0).
- **Beard removed:**
  - throat fur shortens toward the chin (`throat_chin_ramp`)
  - the ruff layer uses the mild colour correction (power 1.6, gain 1.4)
  - the chin front and lips are photo
- **Cheek ruff:** 250 k strands, 45 mm, lift 1.3, starting below the cheekbones.

**Colour, p24's camera.** Face box: between the eyes, from 0.35 eye distances above the eye line to the nose tip;
darkest 10 % (eyes) excluded.

| | L* | chroma |
|---|---|---|
| real p24 | 68.1 | 8.6 |
| bare painted skin | 63.1 | 6.7 |
| groom | 63.0 | 6.7 |

- The groom is now exactly as bright and as coloured as the painted skin: the fur no longer pales the face.
- Both are about 5 L* below the photo in this box, under my neutral studio light. PAINT measured 64.8 / 9.3 against
  65.2 / 9.5, on its own region and light.

**Outline:**
- Cheek width is 2.22 against her 2.93; it did not move with denser and more lifted ruff.
- The face sides at cheek level now belong to the photo region (no strands), so the outline there is the bare skull.
- Widening it needs either a wider lower head in the mesh, or letting the ruff start inside the photo region's edge.
- Crown 0.91 against her 0.83; ears clear 0.60 against 0.51.


**Assembly and final renders.**
- `assemble.sh` ran with MESH's eye fix: exit 0, all six hair objects taken.
- Final renders of the assembled `emma.blend` are in `data/out/fur/groom/renders_final/`:
  - `head_vs_portraits.jpg`: p24 and p49 cameras, neutral and warm, rest pose
  - `turntable_stand_sheet.jpg` and `turntable_alert_sheet.jpg`: the file's display actions
  - `keyframes_warm_sheet.jpg`

**Exposure, measured from p24's camera** in the same face box as above (portrait: L* 68.1, chroma 8.6, 0.2 %
clipped):

| file lights, view transform, exposure | L* | chroma | clipped |
|---|---|---|---|
| AgX 0 (the file's default) | 71.9 | 4.9 | |
| AgX −0.4 | 68.1 | 5.0 | 0 % |
| Standard −1.3 | 63.8 | 6.7 | 0.2 % |
| **Standard −1.2 (used)** | **65.7** | **6.9** | **1.6 %** |

- **For assemble.py's studio: view transform Standard, look None, exposure −1.2.**
- AgX keeps the luminance but washes out the colour.

**Verdict:**
- **From the front, at p24's camera, it is her:** her face photograph, real eyes, brow marks and blaze, framed by fur.
- **From three-quarter (p49)** it is close; the lower face is narrow.
- **From the side it is not yet:**
  - the painted face reads as a flat disc against a grey, narrow head
  - a hard edge shows under the chin, where the bare chin skin meets the ruff
  - the cheek and side fur is greyer than her cream


## v4: fur rebuilt to measurements from her photos (2026-12-14)

The v3.2 groom was rejected on sight. It had a short sparse coat (back 12 mm, 260 k strands) with a 30 k halo of guard hairs, it looked skinny, and the tail was a bottle brush. This round I measured her coat from the gallery photos and regroomed.

### A. Measurements

Model scale throughout: the model's eye distance (ED) is 0.0419 m. The scale in each photo comes from its eye distance in pixels.

| photo | ED in px | model mm per px | note |
|---|---|---|---|
| ph_IMG_1239_JPG | 63 | 0.665 | face frontal |
| ph_IMG_5579_JPG | 66.7 | 0.628 | face frontal, backlit |
| ph_IMG_4132_JPG | 25 | 1.68 | face frontal |
| ph_IMG_0652_JPG | 50.6 measured, about 66 corrected | 0.635 | head 3/4; yaw about 40 deg assumed, ±20 % |
| ph_20210319-7N5A6776_jpg | about 47 | 0.89 | from the eye-opening width ratio, ±25 % |

| what | measured (model mm) | photo, crop (source px) | groom value |
|---|---|---|---|
| flank: lock length, parting to tip | 38-57 (60-90 px) | 0652 (300,260)-(660,620) | 45 |
| flank: lock width | 10-16 (15-25 px) | 0652, same crop | clump distance 7 mm (two scales: 7 / 2.5 mm) |
| flank: wave | wavelength 25-38, amplitude 2-3 (slight) | 0652, same crop | 30 mm, amplitude 5 % of length |
| lay direction | back toward the tail along the spine; down and back on the flanks; britches back and down | 0652, printer photo, PORTRAIT rear | flow field in coat.py |
| dorsal back: locks | 30-40, width 8-12 (relative scale only, no eyes visible) | printer photo, PORTRAIT rear | 38 |
| belly fringe below the opaque line | 25-38 (40-60 px) | 0652 belly, x 380-640 | 65, droop 0.8, may extend 2.2x the coat depth |
| belly fringe, lying | 27-33 (40-50 px) | 1239 (540-660, 590-640) | |
| britches beyond the thigh | 32-45 (50-70 px) | 0652 x 160-260, y 300-560 | 55; hock 16 |
| tail plume diameter | 96-113 (144-170 px) | 1239 tail | 75 mm hair at 70->35 deg on a core of 6-17 mm |
| tail plume diameter | about 109 (65 px) | 4132 | |
| tail plume, lying sideways (compressed) | about 71 (80 px) | 7N5A6776 | |
| tail: radial hair at the tip puff | about 60 (90 px) | 1239 | |
| chest bib, forward of the sternum | 27-36 (30-40 px); locks 36-53 | 7N5A6776 chest | 45, droop 0.35 |
| chest/ruff: translucent fringe | 13-22 (20-35 px) | 5579 backlit | |
| cheek: translucent fringe beyond the opaque cheek | about 11 (18 px) | 5579 backlit | |
| forelegs, front | 5-8, short and smooth | 7N5A6776, 0652, 2957 | 9 at the paw, ramping x0.7 -> x2.2 up the leg |
| foreleg rear feathering | 13-22 (15-25 px) | 7N5A6776 | 18 |
| toe tufts beyond the toes | 5-8 (8-12 px) | 1239 forepaws | 12 (it is lying, so it reads shorter) |
| back of the head / crown | 11-15 (scaled from head width at about 2.9 ED; rough) | PORTRAIT rear | 12 |

### Cheek width test

The test was whether her cheeks are wide because of fur. I could not confirm or refute it cleanly. Findings:

- **The v3.2 bare skull** measures 2.03 ED at the cheek row (head-only render from the portrait cameras, tag v4bare).
- **Her cheek width from uncropped photos:**
  - 5579, frontal: about 2.8 ED to the edge of the opaque fur and about 3.3 ED including the backlit fringe. Measured on the left half and doubled, because the right side merges with the body.
  - 1239: about 2.3 ED.
  - So her cheek fur adds roughly 0.15-0.45 ED per side.
- **The old 2.93 figure is frame-limited.** The head_outline.py number of 2.93 ED came from portrait crops only 2.55-3.47 ED wide (p24: 2.55). Model silhouettes touch the frame edges on most rows. So 2.93 is partly a frame artifact, and the round-1 "cheek 2.22 vs 2.93" comparison was not sound.
- **Measuring on v4 needs wider crops.**
- **The v4 head groom on v3.2 does not widen the cheek row.** Even with flared cheek fur (lift 1.4, tip angle 40 deg) the cheek row stays at 2.05-2.06, against 2.03 bare. The cheek-side fur hangs under the jaw instead of standing out.

### B/C. Groom

- **emma3d/fur/coat.py** (new):
  - Per-region fields plus rules: length, depth fraction, root and tip angle, droop, wave, sink cap and fringe allowance.
  - Guides lie inside the coat layer. At each step the strand is held between the original surface and the envelope (nearest-vertex plane).
  - The skin sinks by depth = depth_frac × length, capped at a per-region fraction of the local thickness (tail 0.42, legs and paws 0.1).
  - A Smooth modifier relaxes folds left by deep sinks.
- **Render strands are grown in numpy** (groom.py grow_children):
  - Each strand blends its four nearest guides in their local frames.
  - A random trim makes shorter hairs lie lower, like an undercoat.
  - Two clumping scales, a small tip spread, very little frizz.
  - There is no geometry-nodes interpolation. Blender's hair node assets went out of memory at 12 GB on 2.3 M strands.
- **Layers:**
  - fur_coat: 2.0 M strands, 12 points, root radius 0.035 mm.
  - fur_legs: 0.6 M strands.
  - Head layers from the landmarks with fur over the whole face (no photo-only region): fur_face 0.6 M, fur_ruff 0.4 M.
  - No guard layer.
- **Rendering:** OptiX is now required. CUDA builds the curve BVH on the host and ran out of memory at 12 GB. Peak about 6.5 GB of VRAM for about 3.6 M strands; host about 7.7 GB.
- **One command:** `env/blender emma3d/fur/groom.py -- --params emma3d/fur/groom_v4.json --out data/out/fur/groom2/emma_fur_v4.blend` (about 20 s). Assembled with `assemble.py -- build --fur ... --out data/out/fur/groom2/asset_v4`.

### Silhouette check

Walk registrations, rest pose, median IoU (verify / measure split):

| version | verify | measure |
|---|---|---|
| bare envelope | 0.730 | 0.735 |
| skin sunk, no fur | 0.593 | |
| fur v4 | 0.691 | 0.698 |

The fur restores the volume and ends slightly beyond her masks: back about 4 mm, chest about 8 mm, legs about 12 mm, head about 12-15 mm. Belly, britches, tail and paws are within ±6 mm. She comes out as chunky as the masks or chunkier, not slimmer.

### Colour

Groom and bare skin match in median per channel. Quantiles from the same camera, for the flank, back and front: groom 0.09 / 0.17 / 0.31 against bare 0.12 / 0.19 / 0.28. So the precomp was kept.

The brown and maroon of her dark patches and the orange of her buff patches come from the painted albedo (albedo_paint_4k.png). The bare-skin render shows them too. In 0652 and 4132 her dark patches are blue-grey and her light patches cream-buff. This is the largest visible mismatch left in the sheets, and it belongs to PAINT, not FUR.

### E. Sheets and what still looks wrong

Sheets are in data/out/fur/groom2/review/:

- whole_side
- flank
- britches_hindlegs
- back_above
- whole_front_left
- chest_ruff_fl
- forelegs_paws
- tail

The renders use the stand or alert pose under soft indoor light. Cameras were matched by eye, not solved.

What still looks wrong in these sheets:

1. **Colour:** brown/orange instead of blue-grey/cream (the texture).
2. **Proportions in the side view:** her body is deep and her legs look short; the model's torso is shallower and its legs longer and thinner. The belly fringe helps, but not enough.
3. **Forelegs and paws:**
   - The forelegs are thin.
   - Paws read as smooth white shapes with dark pad rims.
   - There is a cuff at the wrist of the extended foreleg.
   - She has plush straight forelegs and round furred paws.
4. **Head and neck** (v3.2 head, to be regroomed on v4):
   - A box-shaped jaw/throat block.
   - Stray long hairs hanging off the chest (head throat/ruff layer).
   - A dark crossing-strand web on the side of the head in the side view.
5. **Back from above:** a whorl where the neck-sleeve flow meets the back flow, and blotchy patches. Hers is smooth.
6. **Tail:** now a plume of about 60 % of body width (hers is close to that), but darker and with less of a soft fringe than hers.
