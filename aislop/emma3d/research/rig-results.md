# RIG track: results

Code: `emma3d/rig/`. Outputs: `data/out/rig/`. Date: 2026-12-14.

## Milestone 1: the rig (SMAL cat skeleton + skin weights)

**How it was built**
1. Render the generated walk splat from 6 known cameras (`render_views.py`).
2. Run AniMer+ on each render (`animer_infer.py`, animerplus venv). On these renders its heading is right in all 6:
   nose -y, left +x, up z.
3. Fit SMAL in 3D to the asset mesh (`fit_asset.py`, base venv): pose (35 joints), 41 shape betas, scale and
   translation, with L1 chamfer against 20k surface samples. Each AniMer+ view is one init; the lowest loss wins.
   - Best mean distances, SMAL→asset and asset→SMAL: 0.0105 / 0.0184 (p95 0.037) asset units. Nose-to-tail is
     about 1.0 unit, so that is about 1–2 % of body length.
4. Skin weights (`rig.py: transfer_weights`):
   - SMAL's own LBS weights from the fitted SMAL surface, using 8 nearest vertices weighted by distance and
     normal agreement.
   - UV-seam duplicates are welded first. Without that the mesh cracked at seams when posed.
   - 10 rounds of neighbour smoothing, pruned to 4 influences.
5. Bind (rest) pose = the asset's own walking pose. Pose rotations use the SMAL / AniMer+ convention, so AniMer+
   output drives the rig directly.

**Files** (`data/out/rig/`)
- `emma_rig.glb`: skinned mesh with 35 bones.
- `emma_rig.npz`: names, parents, J, R_bind, Mg, bind_world, verts, faces, weights (V×35); load with
  `emma3d.rig.rig.Rig.load()`.
- `bone_map.md`, `weights_sheet.jpg`, `posetest_sheet.jpg`, `posetest.json`.
- `fit.npz` (the SMAL fit) and `fit_smal.ply`.

**Frame** (milestone 1; see the re-bind section for the rest mesh). Everything is in the asset's z-up frame (the splat's in-memory frame: glb (x,y,z) → (x,−z,y)). She faces
−y, her left is +x. `data/out/asset/asset_frame.json` did not exist yet. Re-bind to the MESH track's rest mesh and
canonical frame with:
`env/run base python -m emma3d.rig.build --mesh data/out/asset/emma_rest.glb --frame-json data/out/asset/asset_frame.json`.
That takes seconds; weights transfer by nearest surface, so it works for any mesh.

**Blender check** (`env/blender emma3d/rig/blender_check.py`, Blender 5.2.3):
- The glb imports as an armature with 35 bones and a mesh with 35 vertex groups. Rest positions match ours to
  2e-7.
- Posed by our own skinning transforms (head turn, tail raise, two leg swings), Blender's deformed mesh equals our
  LBS to 1e-5. glTF cannot carry bone scale, so the uniform scale is folded into the joint offsets.

**Deformation tests** (`posetest_sheet.jpg`, looked at by eye; `posetest.json`):

| pose | volume ratio | edge stretch p99 / max | by eye |
|---|---|---|---|
| head turn 50° | 1.00 | 1.58 / 4.8 | clean, no candy-wrapper |
| head lift 45° | 1.03 | 1.52 / 6.5 | clean; the chin/chest join stretches |
| tail curl (7×18°) | 1.00 | 1.26 / 3.6 | clean |
| tail raise | 1.01 | 1.60 / 8.1 | good; a few long edges where the tail base meets the haunch |
| front leg swing | 1.00 | 1.51 / 3.9 | small crease at the armpit |
| hind leg swing | 0.96 | 1.62 / 6.1 | groin crease |
| sit (crude composite) | 0.83 | 1.94 / 9.1 | **poor**: groin and haunch crumple under extreme hip flexion |

- Plain LBS from a walking rest pose is fine for head, tail and moderate leg swings. It is **not** good for a full
  sit or a crouch: that needs corrective shapes, dual-quaternion skinning, or a second rest pose.
- The large single-edge stretches come from the generated mesh itself, where the lowered chin touches the chest and
  the tail base touches the haunch.
- SMAL's spine runs through the middle of the body and dips at the lumbar joints. That is SMAL's design, not a
  fitting error.
- Not done: the UniRig / Rigify comparison.

## Re-bind to the MESH track's rest mesh

- `data/out/rig/emma_rig_canonical.{npz,glb}` is the rig bound to `data/out/asset/emma_rest_asset.glb`: 22,301
  vertices, in the same vertex order as `emma_rest.glb`.
  - Built with `build.py --mesh data/out/asset/emma_rest_asset.glb --frame-json data/out/asset/asset_frame.json`.
  - The mesh and bones are moved into the canonical frame (metres, Z up, facing −Y).
  - The bind pose reproduces `emma_rest.glb` to 6e-8 m.
  - Blender imports it with 35 bones and 35 vertex groups, and its skinning equals ours.
- `posetest_sheet.jpg`, `weights_sheet.jpg` and `posetest.json` now show the rest mesh:

| pose | volume | stretch p99 / max |
|---|---|---|
| head turn | 1.01 | 1.65 / 7.4 |
| head lift | 1.03 | 1.58 / 11.7 |
| tail curl | 1.00 | 1.15 / 6.1 |
| tail raise | 1.01 | 1.21 / 14.3 |
| front leg | 1.00 | 1.50 / 7.8 |
| hind leg | 0.96 | 1.46 / 6.7 |
| sit | 0.84 | 1.97 / 6.2 |

- By eye it is as clean as on the generated mesh. The larger single-edge maxima sit at the tail base and under the
  chin, where the finer mesh has small triangles bridging two parts.
- `Posed()` (emma3d/rig/pose.py) now defaults to this rig, so `vertices(fid, frame)` returns posed vertices of
  the rest mesh in `emma_rest.glb` order. `Posed('data/out/rig/emma_rig.npz')` gives the generated walk mesh.
  - Projected into the crop, the rest mesh and the walk mesh give the same IoU to ±0.006 on the 8 generator
    keyframes.
- **The 8 generator-input keyframes** (the ids in `data/out/paint/genmesh/own_view.json`):
  - All are in poses.jsonl. Plain IoU rigid → posed: 0.887→0.917, 0.797→0.862, 0.744→0.876, 0.776→0.855,
    0.796→0.874, 0.706→0.830, 0.721→0.886, 0.694→0.793.
  - The flag marks 6 of 8 trusted. By eye (`partview_keyframes.jpg`) all 8 have head and tail on hers, including
    the 2 untrusted ones, where the flag is conservative.
- `emma_rig_poses.glb`/`.blend` and `emma_rig_walk.glb`/`.blend` are re-exported on the rest mesh.
- Pitfall fixed on the way: helpers that skin and then place in the world must move rig-frame vertices to the
  asset frame first (`Posed.skin_asset`). The fit itself always runs on the asset-frame rig.

## Milestone 2: posing the rig to sightings

**Method** (`fit_poses.py`, base venv, about 30 s for all 197 registered walking/standing frames on the 3090)
- Root: the rigid floor registration `p` from `data/out/refine/best_walk`, refined a little.
- Joints: `R = R_init · δ`, with δ solved against the soft silhouette IoU of the posed mesh vs her SAM mask in the
  virtual crop (nvdiffrast, antialiased edges).
- Priors and constraints:
  - a per-axis joint prior with tanh limits: legs mostly flex about their lateral axis, the spine barely twists,
    the tail bends freely;
  - no vertex below the floor, and the two lowest paws near paw height;
  - temporal smoothness between frames of one clip less than 1.5 s apart.
- Two inits per frame, the bind pose and AniMer+'s articulation on that crop; the lower loss wins (AniMer+ won
  about 49 %).
- Straight-on front views pin the tail; without that the outline dragged it up over her back.

**Measured** (median over frames; 4 random clips (20 frames) were the "dev" set I looked at while tuning; test = the
other 177 frames). Two IoUs are given:
- "plain": valid crop pixels only.
- "banded": also ignores a ~3 px band at the mask edge, the metric the refine track used, so comparable with its
  0.77–0.84. The band inflates thin parts.

| test frames | n | plain IoU rigid → posed | banded IoU rigid → posed | head / tail / front legs / hind legs precision, rigid → posed |
|---|---|---|---|---|
| all | 177 | 0.755 → 0.855 | 0.841 → 0.955 | 0.91→0.95 / 0.82→0.97 / 0.86→0.95 / 0.92→0.98 |
| registration-accepted | 131 | 0.766 → 0.853 | 0.860 → 0.955 | |

- Part precision is the fraction of a part's rendered pixels that land inside her (dilated) mask.
- **These are fit numbers, not validation.** The silhouette is the objective, so IoU on the same masks can only
  show the fit converged.

**Held-out evidence**
- **Temporal hold-out** (`holdout.py`, `holdout.json`): fit every other frame of each clip, predict the 44
  skipped frames by interpolating their neighbours' joint rotations (0.25–1.5 s apart), and score against masks
  never fitted.
  - Plain IoU: 0.765 rigid vs 0.764 interpolated, no gain.
  - Tail precision: better in 74 % of frames (0.84 → 0.90). Head: no gain (0.91 → 0.88).
  - So the tail articulation carries over between nearby frames; the rest does not over that time gap.
- **By eye** (`partview_sheet.jpg`: head red, tail blue, front legs yellow, hind legs green; rigid vs posed):
  - Head on her head in 38 of 40 inspected frames (two random samples of 16 test frames plus 8 front views).
  - Tail on her tail in 29 of 32 where visible. Posing visibly fixes the tail (raised, hanging, swung) where the
    rigid asset's tail was wrong.
  - Failures:
    - close-up frontal frames labelled "standing" that are really sitting or crouched; the rigid registration
      is already wrong there and posing fills the outline with the wrong parts;
    - one frame where SAM's mask missed her head behind an occluder, so the model was squeezed into the body.
- **Texture check** (`validate.py`): inconclusive, no power. The generated texture's patches do not line up
  with hers even for the rigid pose (gradient correlation 0.03), so pattern agreement cannot judge the pose.
- **3D plausibility** (`named_poses_sheet.jpg`, poses seen from other angles):
  - With the per-axis prior, most fitted poses look like a cat.
  - Depth-direction rotations are still under-constrained from one view: an odd tail sweep or a twisted head
    shows up in some.
  - Without that prior the most articulated fits were clearly wrong in 3D (flattened body, splayed legs), so
    treat per-frame 3D as **image-aligned, not ground truth**.

**Trust flag** (`quality.trustworthy` in poses.jsonl):
- Rule: banded IoU ≥ 0.85, every visible part ≥ 0.8 inside the mask, and not a "standing"+"front" frame (the
  observed failure class).
- Set on 76 % of test frames.
- By eye, frames passing it look right. It cannot catch a bad SAM mask.
- **Use trusted frames for painting; check the overlay `overlays/<id>.jpg` for anything important.**

**Deliverables** (`data/out/rig/`)
- `poses.jsonl`:
  - line 1: meta (scale, asset offset, bone names);
  - then per frame: `R` (35×3×3), `axis_angle`, `p`, crop `Vw`/`K` (K at `K_res` px), physical-camera
    `V_cam`, `quality`.
- `overlays/<id>.jpg`: photo | rigid | posed.
- `named_poses.json` + `emma_rig_poses.glb` (and `.blend`): 8 real poses, one per view label, best fit of each,
  plus `walk_beb9d63f`: 6 sparse frames from one clip over 1.45 s, top-clipped. Blender imports them as actions.
- `walk_ec54abf5.jsonl`, `emma_rig_walk.glb` (`.blend`), `walk_ec54abf5_strip.jpg`: a **dense 24 fps snippet**,
  9 frames / 0.40 s of walking, plain IoU 0.770 → 0.838.
  - Masks were made with SAM 3.1 in emmanet's sam3 shell (`walk_masks.py`).
  - This is less than one stride, not a full cycle. The clip jumps between moments right after frame 130, which
    broke the tracked masks there.

**API for PAINT** (`emma3d/rig/pose.py`):
`P = Posed(); v = P.vertices(fid, frame='crop'|'cam'|'world'|'rig'); P.faces; P.quality(fid)`.
- `crop` matches `emma3d.refine.frames.load_crop` (same Vw and K; K in the file is at 256 px, scale it).
- Checked: projecting `P.vertices(..., 'crop')` with that K reproduces the fit's IoU exactly.
- For the MESH track's rest mesh, re-bind (`build.py --frame-json`), then `Posed('data/out/rig/emma_rig_canonical.npz')`
  applies the same poses to it.

**Not done / limits**
- The crouched loaf was not attempted. The sit test already crumples the groin under plain LBS from this walking
  rest pose (volume 0.83). A crouch needs a second rest pose (the loaf asset) or corrective shapes.
- Left/right leg identity was not checked.
- Single-view depth ambiguity remains (see 3D plausibility above).

## Fix: rigid head (2026-12-14, after the FUR renders smeared the head)

**Cause.** Both suspected causes were present.
- Weights: nearest-surface transfer split the bowed generated skull across head, jaw, ear and neck bones.
- Rotations: the silhouette fits spent large depth-ambiguous rotations on exactly those joints. Rotation away from
  rest, median / p90 / max: neck 20 / 43 / 76°, head 20 / 49 / 72°, ears up to 58°.

**Fix** (now the default in `build.py`; `--no-head-rigid` turns it off; a re-bind to a new mesh keeps it):
- `rig.rigid_head`:
  - The head region comes from SMAL's own part labels on this mesh: hp = transferred head + jaw + ears weight.
  - hp ≥ 0.6 goes 100 % to the head bone.
  - hp between 0.25 and 0.6 is the neck ring: smoothstep, then 6 rounds of neighbour smoothing, blending into the
    old neck/chest weights.
  - Jaw and ear bones stay in the skeleton with zero weights.
  - Result on the rest mesh: 2,030 vertices rigid, 953 in the blend, 0 with any jaw or ear weight.
  - A plane across the neck→head bone did not work: on this lowered head it cut the skull top and ears off.
- Cross-check with FUR's region map (`groom_regions.npz`, same 22,301 vertices): 68 % of FUR's head+face
  vertices are in the rigid core and 91 % in core + blend. The core reaches a little further back than FUR's head
  boundary, taking in about 300 neck/chest vertices under the chin and about 340 "back" vertices behind the ears.
- `fit_poses.py`:
  - Neck and head are each limited to about 26° per axis, measured from rest. Before, the AniMer+ init escaped the
    limit because the limit was relative to the init.
  - Jaw and ears are frozen at rest.
  - All 197 sightings refitted.

**poses.jsonl changed values.** Same convention, same ids. The jaw and ear rotations are now exactly rest. Neck and
head are smaller. Every other joint moved a little through the refit.

**Fit quality** (test, all frames):

| metric | before | after |
|---|---|---|
| plain IoU (median) | 0.855 | 0.852 |
| banded IoU (median) | 0.955 | 0.953 |
| trustworthy | 76 % | 72 % |

- The temporal hold-out got **better**: interpolated plain IoU 0.776 vs rigid
  0.765, before 0.764. Head precision 0.91 vs 0.91, before 0.88.
- 3 of the 8 named-pose sightings (walking_left, walking_rear-left, walking_rear) lost the trust flag: one part fell
  just under 0.8 inside the mask (tail 0.72 / front legs 0.72 / head 0.78). Their IoUs barely moved.

**Outputs**
- `emma_rig_canonical.{npz,glb}`: same vertex order. Blender skinning equals ours.
- `emma_rig.npz` is the walk-mesh rig the fit uses. `build.py`'s default mesh is now the generated walk mesh.
  The old default (`emma_rest.glb`, already canonical) would have been read as asset frame.
- Pose tests rerun on the rest mesh. Head turn: volume 1.01, stretch p99 1.85. Head lift: 1.03 / 1.64.
- No seam gaps in 40 sampled real poses.
- `emma_rig_poses.glb/.blend` (same 8 names and sightings as before, pinned in `named_sources.json`) and
  `emma_rig_walk.glb/.blend` are re-exported.
- `head_fix_sheet.jpg` (`head_sheet.py`): the bare rest mesh in walking_left, standing_front-left, walking_front,
  walking_rear-left and walking_right, whole body plus two head close-ups, before vs after.
  - Before: ears flattened, the skull stretched, and in walking_rear-left the whole head smeared into the neck.
  - After: the skull and ears stay intact in all five.
  - A thin vertical shading line on some close-ups is the UV seam in normal shading (welded weights, zero gap),
    not a tear.
- The pre-fix rig and poses are kept in `data/out/rig/prehead/`.
- Bug fixed on the way: `named_poses.py` used to overwrite `named_poses.json` with render stats. It now writes
  `named_poses_render.json`.

## Display poses (grounded) and presentation poses

- `display.py` grounds the named poses and walk snippets in the canonical frame:
  - levels the support-paw plane (4 paws, or the 3-paw plane that keeps the 4th above it);
  - turns her to face −Y;
  - puts the supporting paws on Z = 0 (Blender: lowest vertex −2 to −6 mm);
  - lifts a tail that dips through the floor at tail_01 (12–21° on 5 poses).
- Outputs: `emma_rig_poses.glb/.blend`, `emma_rig_walk.glb/.blend`, `display_poses.json` and `display_sheet.jpg`. The camera-aligned originals are now `*_camera.glb/.blend`.
- Dropped after grounding: walking_rear-left (tail through the hind legs), standing_front-right (head folded into the chest) and walking_rear-right (head rolled ~30°).
- New "stand" and "alert" poses, stored as joint rotations so they survive the head graft:
  - Base: a square stance made by turning the rest pose's legs 75 % and spine 60 % toward SMAL's straight-legged template. The full template pinches her chest.
  - Head turned to her left; tail in a low curve (stand) or up with a hooked tip (alert).
  - Checks: stand vol 1.04, stretch p99 2.01; alert vol 1.05, stretch p99 2.84.
  - Head raise kept small: further up, the bowed generated head stretches the throat. Retry after the graft.
- npz frames: `J` is in the SMAL model frame by design. Added `joints_rig` (rig frame) and a `frames_note`, and documented both in `bone_map.md`.
