# Generative track results (2026-12-14)

Image-to-3D on curated cut-outs of Emma, all local on the 3090. Assets: `data/out/gen/<run>/` (inputs, `splat.ply`, `mesh.glb`,
`turntable.mp4` 10 s, `sheet.jpg` = 8 azimuths of splat and mesh at ~30° elevation above the input views, `run.json`).
Winners: `data/out/gen/BEST/{walk,loaf}/` (v2, round 2 below) + `BEST/best.json`; the round-1 picks stay in `BEST/{walk,loaf}_v1/`.
Regenerate BEST: `emma3d/gen/best.sh`.

## What ran

35 runs (2 smoke on the TRELLIS example, 33 on Emma). Settings: each checkpoint's own sampler defaults (25 + 25 steps;
TRELLIS cfg 7.5 / 3, ReconViaGen cfg 5 / 5 with interval [0.5, 1]), GLB simplify 0.95, 1024 texture. Inputs are 1024² RGBA
cut-outs fed with `preprocess_image=False`; the pipelines only crop, pad and resize them to 518.

| model / mode | input sets (views) | seeds | outcome |
|---|---|---|---|
| TRELLIS single image | loaf left, loaf front-left, walk right (1) | 1 | walk-right: one coherent cat, invented left side. Loaf views: melted shell or a second face. |
| TRELLIS `stochastic` | foodcam loaf (5), hero loaf (4), walk (5) | 1 | Doubled heads in all 3. |
| TRELLIS `multidiffusion` | foodcam loaf (5), hero loaf 2/4/7, walk 3/5, hero standing (8) | 1-4 | Loaf-4 seed 1 coherent; seeds 2-4 doubled heads or holes. Walk-5 seeds 1-2 coherent, seed 3 has an odd extra face. Standing-8 melted. Loaf-LR, loaf-7 and walk-3 have Janus heads. |
| ReconViaGen v0.2 (VGGT-fused) | foodcam loaf (5), hero loaf 2/3/4/7, walk 3/5, hero standing (8) | 1-3 | Hero standing-8 seed 1 coherent. Loaf-7 seeds 1-2 coherent, seed 3 doubled. Walk-5 seed 1 coherent, seeds 2-3 have a flattened or doubled face. Loaf-LR, loaf-4 and foodcam loaf have doubled heads. |

"walk" = foodcam pool ids 19 (front), 273 (left), 328 (rear-left), 338 (rear) and 412 (right): side-on walking frames with a level head.
"walk-3" = 19, 273 and 412. Hero sets are `data/sets/hero/{standing,loaf}`.

Not run:
- Hunyuan3D-2mv + Paint (second choice): not needed, since TRELLIS installed and ran. Untested.
- TripoSplat smoke test: skipped (optional).
- RVG `app_fine` refinement (DreamSim + camera-optimised sampling): not run.
- The second and third seeds of RVG standing-8: stopped when told to converge.

## Measured cost (RTX 3090, about 16 GB free, our process only)

| | load | generate | GLB bake | torch max allocated | torch max reserved | nvidia-smi peak (0.5 s polling) |
|---|---|---|---|---|---|---|
| TRELLIS, all on GPU | 16-35 s | 9-10 s (1 view), 25 s (5), 40 s (7-8) | 10-14 s | 10.0-10.5 GB | 11.9-14.0 GB | 12.5-14.3 GB |
| RVG, all on GPU (3 views) | 23 s | 11 s | 10 s | 13.2 GB | 16.0 GB | **16.4 GB**: over budget |
| RVG `--low-vram` (stage offload, VGGT in bf16) | 22-38 s | 13-33 s | 10-13 s | 7.2-9.1 GB | 9.3-13.9 GB | 5-12.4 GB (under-reads; use reserved) |

Notes on these numbers:
- All Emma RVG runs used `--low-vram`.
- RAM is the binding limit for RVG: in low-vram mode the models sit in host memory.
  - Several jobs in one process were OOM-killed at the 12G scope cap.
  - The 8-view job was OOM-killed once and succeeded on retry.
  - One job per process works.
- The authors' original RVG loader does not fit in 12 GB of RAM: it loads DINOv2 twice, plus fp32 VGGT, BiRefNet and DreamSim.
  `generate.load_rvg` trims that.
- Wall-clock time per run was dominated by waiting for the shared GPU lock (the refine track was using it), not by compute.

## Which won and why

Judged by looking at the 8-azimuth renders against the inputs. The first test was always one head, four legs, one tail; the second was the patch layout.

- **walk (single best overall): `rvg_herostand-8_fused_s1`.** ReconViaGen on all 8 hero standing views.
  - The only standing asset with one head, four separate legs and a bushy tail at every azimuth.
  - The head carries a dark/orange cap with a white muzzle, like hers. The right flank has the white shoulder patch and dark saddle seen in input `right`.
  - Despite the warning about mixed postures, VGGT fusion produced a consistent head-down walking cat. TRELLIS on the same 8 views melted.
- **loaf: `rvg_heroloaf-7_fused_s1`.** ReconViaGen on the 7 hero loaf views.
  - One head, bowed into the bowl, with tucked front paws from all 8 azimuths.
  - Seed 2 is similar. Seed 3 and every 2-, 3- and 4-view subset doubled the head.
- **Runners-up:**
  - `trellis_heroloaf-4_md_s1` and `trellis_walk-5_md_s1` keep her muted dilute palette much better, but their heads are less clean.
  - `rvg_walk-5_fused_s1` (posture-consistent walk set) is coherent too; its face is a pink blob.

Lessons:
- Unposed multi-view generation of a cat seen from about 30° above invents a head per view direction. More, wider-spread views
  plus VGGT fusion fixed that more often than fewer "consistent" views did.
- TRELLIS `stochastic` never worked here. TRELLIS `multidiffusion` worked in about 1 of 4 seeds.
- Seed variance is large. Always render several azimuths before trusting a run.

## What is wrong with the BEST assets (honest list)

- **Colour.** RVG pushes her into a high-contrast black/orange/white "classic calico". She is a *dilute* calico: grey-brown, cream
  and soft orange. Patch placement on the seen flanks is roughly right; saturation and darkness are not.
  - The baked GLB texture is additionally darker: TRELLIS bakes in linear space (TRELLIS #103). Judge colour on the splat.
  - All hero standing inputs are warm-lamp frames, so the orange cast is partly baked in.
- **Face.** Never seen clearly. Every food-cam view has her head down at the bowl, so both heads are bowed, with generic,
  slightly pink, soft faces. Her eyes, nose, muzzle and ear tufts are not hers.
- **Fur.** A smooth shell with painted fur strokes. No volume, no wisps. The long-hair silhouette is slimmer than her real
  fluffiness, because the SAM masks trim fur tips, so the model saw a thinner cat. The tail is bushy but shorter and thinner than her plume.
- **Pose.** The walk asset is a blend of several frames (sniffing, lunging and walking), resolved into a head-down stance. It is not one real moment.
- **Seen vs invented.**
  - Seen (as 2D evidence, not measured): both flanks, the back from about 30° above, the front of the head, and the rear of the walking cat.
  - Invented: the belly, chest underside, inner legs, paw pads and the top of the head. For the loaf, also the whole rear,
    since no rear loaf view exists.
  - Geometry is entirely generated. Nothing is metrically fitted to the frames: no camera registration and no scale.
    Size is a unit cube; the files are y-up, following TRELLIS' own `save_ply` / `to_glb` convention.
- **Licence.** The RVG weights `Stable-X/vggt-object-v0-1` have no licence tag and derive from CC-BY-NC VGGT. Treat the BEST assets as non-commercial.

## Round 2 (fluff, palette, face): what changed

New BEST = **ReconViaGen structure + TRELLIS appearance**:
- ReconViaGen runs as before (same inputs, seed 1) and also saves its sparse-structure voxel coords.
- TRELLIS-image-large then samples only its structured latent on those coords from the same views (`stochastic` multi-image).
- Its Gaussians are the new splat. They are baked onto the ReconViaGen mesh to make the new GLB, because TRELLIS' own mesh
  decoder runs out of the 16 GB on ReconViaGen's structure.

Effect:
- Topology is unchanged from v1: the voxel set is identical (same Gaussian count). The GLB bytes differ slightly because the kernels are not deterministic.
- The palette moves to her dilute coat: grey-brown, cream and soft orange instead of black/orange.

Measured on the foreground pixels of the 8 azimuth splat renders, with the hero inputs for reference:

| | HSV S mean | V p10 (darkest patches) |
|---|---|---|
| hero standing inputs | 0.33 | 0.22 |
| walk v1 (ReconViaGen) | 0.26 | 0.14 |
| **walk v2 (hybrid)** | 0.21 | **0.20** |
| hero loaf inputs | 0.41 | 0.19 |
| loaf v1 | 0.31 | 0.11 |
| **loaf v2** | 0.25 | **0.15** |

So the "over-saturated" look of v1 is mostly **crushed darks**: dark patches go near-black. It is not saturation, which was already below the inputs.

Cost of the hybrid's TRELLIS stage: 4-6 s to sample, 9.3-10.8 GB reserved, about 60 s including load. The ReconViaGen stage costs the same as before.

Experiments that did not change BEST:
- **Palette by guidance.** slat cfg 5 → 3 → 2 at seed 1, and cfg 3 with interval [0, 1], on standing-8: visually near-identical.
  Measured S went from 0.26 to 0.24 and V p10 stayed at 0.14. Guidance is not the cause.
- **Input colour.** Checked whether ReconViaGen's preprocessing alters the inputs. It does not change colours: hard alpha > 0.8 on black,
  bilinear/LANCZOS resize, no colour-space step. TRELLIS premultiplies soft alpha on black. The appearance difference comes from the models.
- **Fluff.** ViTMatte-small (`hustvl/vitmatte-small-composition-1k`, Apache-2.0) re-cut the 8 hero standing views from the source frames.
  - The trimap is the SAM mask eroded by 1 % and grown by 3 % of its long side.
  - Composited TRELLIS-style: RGB × soft alpha on black, with alpha thresholded at 0.03 so ReconViaGen's 0.8 cut keeps the wisps.
  - The matte added only 0-1.6 % alpha area over the SAM masks. At 1.7 Mbps the fur tips are not resolved in the frames; the codec has smeared them into the floor.
  - `rvg_soft-stand-8_fused_s1` is coherent but no wider and has no fuller tail. No gain, so not adopted.
  - Code: `emma3d/gen/matte.py`; tiles in `data/sets/gen_soft/standing`.
  - Fluff will have to come from a post-step (e.g. scale-up of edge Gaussians), not from these inputs.
- **Face.** `rvg_headup-8_fused_s1` uses 8 level-head walking frames, foodcam pool ids 23, 169, 273, 328, 338, 364, 412 and 479
  (front clockwise to front-right).
  - The head stays single and is raised.
  - The face is a pink, eyeless blob at the side views and slightly doubled at the muzzle in the front view.
  - Not clean enough to replace the head-down v1/v2 head. Kept as a run only.

Not done in round 2:
- Extra seeds for the hybrid.
- A hybrid on the head-up set.
- Hunyuan3D-2mv (still untried).

Still wrong with v2:
- Face generic. The v2 loaf has painted eyes on a bowed head, which is invented.
- Fur is a smooth shell, the silhouette slim and the tail thin.
- Overall a little darker than the lamp-lit inputs (loaf V mean 0.33 vs 0.47).
- The underside and the loaf rear are invented.
- The mesh texture is a re-bake of the v2 Gaussians onto the v1-topology ReconViaGen mesh, so the splat and mesh can disagree slightly at thin parts (ears, tail tip).

## Software (pinned, data/src)

| repo | commit | licence |
|---|---|---|
| microsoft/TRELLIS | 193e0502b5cb3eb5997ec457d5340e95d09b158e (+ FlexiCubes 815e075a) | MIT |
| GAP-LAB-CUHK-SZ/ReconViaGen (v0.2) | f6720923260927333e22761fa722144d214733d9 | MIT (vendors VGGT; DUSt3R/MASt3R CC BY-NC-SA, unused) |
| JeffreyXiang/diffoctreerast | b09c20b84ec3aace4729e6e18a613112320eca3a | per repo (TRELLIS author) |
| autonomousvision/mip-splatting (diff-gaussian-rasterization) | dda02ab5ecf45d6edb8c540d9bb65c7e451345a9 | Gaussian-Splatting licence (non-commercial) |
| NVlabs/nvdiffrast | v0.4.0 253ac4fc | NVIDIA non-commercial |

Weights (HF, safetensors):
- `microsoft/TRELLIS-image-large` (MIT)
- `Stable-X/trellis-vggt-v0-2` (MIT)
- `Stable-X/vggt-object-v0-1` (no tag; the repo also carries a `model.pt`, not loaded)
- DINOv2 `dinov2_vitl14_reg` via torch.hub (Apache-2.0)

Venv `data/venvs/trellis`:
- python 3.10, torch 2.4.0+cu121, xformers 0.0.27.post2, spconv-cu120 2.3.6, kaolin 0.17.0 (NVIDIA wheel), cu126 shell.
- The three CUDA extensions were built from source with MAX_JOBS=4 in a 10G scope, each in about 1 minute.
- BiRefNet and DreamSim are stubbed out: BiRefNet's remote code needs a newer timm than RVG's pinned 0.6.7, and neither is needed for RGBA input.

Code, in `emma3d/gen/`:
- `generate.py`: one or many runs per model load.
- `render.py`: turntable and sheet. It has its own .ply reader, because TRELLIS' `Gaussian.load_ply` has a NameError and turns opacities into inf.
- `assemble.py` + `best_recipe.json` + `best.sh`: build BEST.
