# Measured reconstruction of Emma: research verdict (2026-12-13)

Scope: build a 3D Emma (Gaussian splat plus a mesh) from the fixed food camera, plus the photo gallery as an
optional extra, on one RTX 3090 with about 16 GB free, locally. This file is the decision for the builder. The
generative (image-to-3D) route lives in `generative.md`; what the footage holds is in `data.md`.

How to read the evidence. Every claim about a tool links to the page it comes from. Three Sonnet research
passes opened the papers, repos, LICENSE files and issues. I re-opened the load-bearing ones myself (marked
**[re-checked]**). I installed and ran AniMer+ on our own frames (section 5). Anything nobody could open is
marked **UNVERIFIED**. Repo SHAs are the default-branch HEAD on 2026-12-13.

## 0. The verdict in one paragraph

No released method takes "one fixed camera, many short clips of a moving fluffy cat" and returns an
animatable splat. The tools that do exist split the problem in a way we can use. Because the camera never
moves, we can calibrate it once against the tile floor and treat the floor as a known world plane. Then the
per-frame "camera pose in the cat's frame" is just the inverse of the cat's root pose on that floor. A root
pose on a floor is mostly x, y and yaw, and the articulation can come from a cat-capable SMAL template.
**Recommended build: calibrate the floor; mask with SAM 2.1; cut per-frame virtual pinhole crops around her;
initialise SMAL pose and shape per frame with AniMer+; fit a temporally smooth, floor-constrained SMAL track
per clip (our code, pure PyTorch); then train a Gaussian avatar bound to the SMAL surface with gsplat, with
per-frame colour correction. The mesh is SMAL plus a learned fur-hull displacement, with a texture baked from
the splat.** The fallback is Lab4D's documented multi-video cat pipeline (BANMo lineage), run on our masks and
our floor-constrained root poses. Its install is the riskiest part: it is pinned to CUDA 11.7 and our env
starts at 12.6. Do not spend time on the monocular-4D splat family (Shape of Motion, MoSca and relatives),
the feed-forward pose models (VGGT, π³, MapAnything) for root pose, BundleSDF-style rigid tracking, or the
"rigid loaf" shortcut. Section 4 says why.

## 1. Ranked shortlist

"Use" means it is a stage in the recommended pipeline. VRAM is what the source states, or what we measured.

| # | Method (year) | Repo @ SHA | Licence | Weights? | VRAM | Inputs | Output | Verdict for Emma | Install risk |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **AniMer+** (2025; [arXiv 2508.00298](https://arxiv.org/abs/2508.00298)) | [AniMerPlus/AniMerPlus](https://github.com/AniMerPlus/AniMerPlus) @ `bddb074` **[cloned]** | MIT code. SMAL model files (bundled in `data/smal/`) fall under SMAL's [non-commercial licence](https://smal.is.tue.mpg.de/license.html). | Yes: `checkpoint.ckpt` (Lightning pickle) on the authors' Google Drive | **3.9 GB peak, measured** (with detector) | RGB crop + box | SMAL pose (35 joints), shape, root rotation, crop camera | **Use**: per-frame initialiser for root rotation and articulation. On 18 Emma frames the heading looked right; crouch pitch and legs were often wrong; the body is thinner than the fur. | Low–medium. We installed it: torch 2.4/cu124 and pytorch3d compiled in the FHS env; we bypassed detectron2 (section 5). |
| 2 | **SAM 2.1** (2024) | [facebookresearch/sam2](https://github.com/facebookresearch/sam2) @ `2b90b9f` | Apache-2.0 (code and weights) | Yes, safetensors on HF, not gated | not stated | video + box or point prompt | per-frame masks | **Use**: masks for all selected clips, prompted from emmanet's detector boxes | Low (its CUDA extension is optional) |
| 3 | **gsplat** (main, 2026) | [nerfstudio-project/gsplat](https://github.com/nerfstudio-project/gsplat) @ `512d366` | Apache-2.0 | n/a | small for one object | posed images | Gaussian rasteriser. Includes `post_processing: bilateral_grid / ppisp`, `app_opt`, `camera_model`, `with_ut` and `with_eval3d` **[re-checked in simple_trainer.py](https://github.com/nerfstudio-project/gsplat/blob/main/examples/simple_trainer.py)** | **Use**: the renderer for the SMAL-bound Gaussian avatar, with per-frame colour correction | Medium: CUDA JIT build (the env has nvcc). Open issue "main branch does not compile" (#1001), so pin a commit. |
| 4 | **Lab4D** (BANMo→RAC code base) | [lab4d-org/lab4d](https://github.com/lab4d-org/lab4d) @ `e629766` (2025-02-02; GS branch `lab4dgs` @ `334c1b4` 2024-09-23 **[re-checked]**) | MIT (preprocessing pulls third-party repos) | Yes: viewpoint net `quad.pth`, VCN, E2FGVI as Dropbox `.pth` ([install-deps.sh](https://github.com/lab4d-org/lab4d/blob/main/scripts/install-deps.sh)) | "13G GPU memory", 21 min on a 3090 for single-video cat ([tutorial](https://lab4d-org.github.io/lab4d/tutorials/single_video_cat.html) **[re-checked]**) | masks, flow, depth, features, root-pose init | neural SDF + skeleton/bones, mesh export | **Fallback**: the only maintained-ish cat-from-many-videos pipeline. The camera is an "observer", so a static camera is fine. | **High**: py3.9 / torch 2.0 / CUDA 11.7 / gcc 10 / detectron2@e9f7e2b ([environment.yml](https://github.com/lab4d-org/lab4d/blob/main/environment.yml) **[re-checked]**), and our env only has CUDA ≥ 12.6 |
| 5 | **4D-Animal** (WACV 2026; [arXiv 2507.10437](https://arxiv.org/abs/2507.10437)) | [zhongshsh/4D-Animal](https://github.com/zhongshsh/4D-Animal) @ `2b8a959` | Apache-2.0 repo (built on AnimalAvatar, CC BY-NC) | No learned weights. Needs the dog SMAL + CSE files (token-gated HF dataset). | ran on a 48 GB RTX 6000 | video, masks, CSE, DINO, BootsTAP tracks | SMAL track + texture | **Reference code** for our stage-3 losses (CSE/DINO/track terms, EPnP camera init). Dog template; cats "reasonable" in one appendix figure **[re-checked]**. | Medium–high |
| 6 | **Animal Avatars** (ECCV 2024; [arXiv 2403.17103](https://arxiv.org/abs/2403.17103)) | [facebookresearch/AnimalAvatar](https://github.com/facebookresearch/AnimalAvatar) @ `a28e905` | CC BY-NC 4.0 | No learned weights. Dog SMAL from BITE + DensePose-CSE `.pkl`. | A100 used | video, masks, **known cameras** | SMAL + duplex-mesh texture | **Reference** for the fitting + texture design. The maintainer: "you cannot directly use our solution for other species" ([#13](https://github.com/facebookresearch/AnimalAvatar/issues/13) **[re-checked]**). | Medium–high (PyTorch3D, Lightplane, CSE) |
| 7 | **GART** (CVPR 2024; [arXiv 2311.16099](https://arxiv.org/abs/2311.16099)) | [JiahuiLei/GART](https://github.com/JiahuiLei/GART) @ `16c11f8` | MIT (templates gated) | None; needs your own template poses | OOM on a 12 GB 4070 (issue #11) | images + per-frame template poses + cameras | Gaussian avatar on a template | **Reference** for the stage-4 design (Gaussians skinned to a template). Custom dog/cat video pipeline never released (#9). | Medium |
| 8 | **PAD3R** (SIGGRAPH Asia 2025; [arXiv 2509.25183](https://arxiv.org/abs/2509.25183) **[re-checked]**) | [pad3r/pad3r-public](https://github.com/pad3r/pad3r-public) @ `d6440cc` | **No licence file** **[re-checked]** | Stable Zero123 `.ckpt` + auto-downloaded CoTracker3/DINOv2 | "1.5 hours on a single NVIDIA A6000" (48 GB) for the deformation stage | one RGBA video | deformable 3DGS + per-frame object-centric camera | **Idea source only**: a PoseNet trained on renders of the current model. Has a static-camera variant, tested on synthetic Consistent4D. It is single-video, and Zero123 would hallucinate Emma's unseen side. | High: torch 2.0.1/cu118, threestudio, SuGaR |
| 9 | **MoGe-2** ([arXiv 2507.02546](https://arxiv.org/abs/2507.02546)) | [microsoft/MoGe](https://github.com/microsoft/MoGe) @ `085eb03` | MIT code, **CC BY-NC-SA weights** | Yes, `model.pt` | "60ms … RTX3090, FP16, ViT-L" | pinhole RGB | metric depth, normals, FOV | **Optional**: a normal/depth loss on the virtual crops in stage 5 | Low (pure PyTorch) |
| 10 | **TAPNext++** (CVPR Findings 2026; [arXiv 2604.10582](https://arxiv.org/abs/2604.10582)) / CoTracker3 | [google-deepmind/tapnet](https://github.com/google-deepmind/tapnet) @ `ceedd60` / [facebookresearch/co-tracker](https://github.com/facebookresearch/co-tracker) | Apache-2.0 / CC BY-NC | `.pt` (2.5 GB) / `.pth` | not stated | video + query points | 2D tracks | **Optional**: temporal correspondence term in stage 4 if silhouettes alone leave the limbs ambiguous | Low |
| 11 | **OpenCV calib3d**, cross-checked with [AnyCalib](https://github.com/javrtg/AnyCalib) (ICCV 2025, Apache-2.0) | opencv-python | Apache-2.0 | n/a | CPU | empty-floor frames | K, distortion, floor plane | **Use** (stage 0) | Low |
| 12 | **PRIMA** (WACV 2027) / **SAM 3D Animal** ([arXiv 2605.07604](https://arxiv.org/abs/2605.07604)) | [AdaptiveMotorControlLab/PRIMA](https://github.com/AdaptiveMotorControlLab/PRIMA) @ `d7c5725`, [GeorgeHux/SAM3D-Animal](https://github.com/GeorgeHux/SAM3D-Animal) @ `1644cd8` | PRIMA: "Modified MIT", non-commercial weights. SAM3D-Animal: **no licence found** | PRIMA from HF; SAM3D-Animal from Google Drive | not stated | image | SMAL / SMAL+ per image | **Second opinion** to AniMer+ if its yaw is unreliable. Not tested by us. | Medium (pytorch3d, detectron2 / DeepLabCut) |

## 2. Recommended pipeline: a floor-anchored SMAL track, then a Gaussian avatar

Coordinate idea. Fix the world frame to the floor, with z up, from the calibration. For frame *t* the cat has a
root pose `T_t` on that floor and an articulation `θ_t`. All frames share one shape `β`, plus a per-vertex
fur-hull displacement `D`. The camera extrinsic `E` is fixed. The object-centric camera pose that classic
splatting wants is then simply `E·T_t`. Nothing has to be "recovered" by SfM, because the cat is the only
thing that moves.

Wide-angle handling. Do not undistort whole frames. At 103° horizontal FOV the edges stretch badly, and 45% of
her boxes touch an edge. Instead, for every used frame, render a **virtual pinhole crop**: a 1024×1024 camera
rotated to look at her box centre, sampled from the calibrated lens model with `cv2.remap`. Pixels outside
the sensor are marked invalid. Each crop has an exact pinhole K and a known rotation relative to `E`. Every
downstream tool (AniMer+, SAM, MoGe, gsplat's plain pinhole rasteriser) then sees an ordinary perspective
image. Clipped frames become crops with an invalid region, and the losses ignore that region. gsplat's 3DGUT
distortion path (`with_ut`/`with_eval3d`, **[re-checked]**) is the alternative, but it is not needed.

| Stage | What | Tool | Work (h) | GPU (h) | Expected failure points / checks |
|---|---|---|---|---|---|
| 0. Calibrate | Pick 5–10 empty-floor frames across lighting. Detect tile corners and edges (custom: the board is large and partly occluded, and OpenCV's finder wants a whole board). Fit the OpenCV fisheye model (k1–k4, principal point and skew fixed) and a rational k1–k6 pinhole model, keep the one with lower plumb-line error. Get the floor plane from the tile-grid homography, and scale from one measured tile edge (ask the owner to measure; do not assume). Mask the burned-in timestamp at top left. | OpenCV calib3d; [AnyCalib](https://github.com/javrtg/AnyCalib) as a FOV sanity check | 3–4 | 0 | The vendor says 3.17 mm, "120°(Diagonal), 103°(Horizontal), 55°(Vertical)" ([Tapo spec](https://www.tapo.com/za/product/tapo-c120-security-camera/specs) **[re-checked]**). An equidistant model gives f ≈ 1420 px at 2560 wide, which reproduces 103°/≈58°/≈118°: use that as the init and the check (my arithmetic). Single-view plane calibration is only well posed with principal point and aspect fixed, so check the result by straightening the skirting board and door frame. |
| 1. Select + mask | Choose clips and frames: drop motion-blurred frames (Laplacian variance per crop), keep clipped frames with a flag, and balance orientations (her left side dominates). Target 1.5–3k frames. Prompt SAM 2.1 per clip with emmanet's detector boxes and propagate. | [SAM 2.1](https://github.com/facebookresearch/sam2) | 4–5 | 1–2 | Fur halo: masks are soft, so treat mask edges as uncertain (a 3–5 px band ignored in the loss). Identity drift when she leaves the frame: re-prompt per entry. SAM 3 is gated and reportedly OOMs on 16 GB with video ([sam3 #672](https://github.com/facebookresearch/sam3/issues/672)); only use it if 2.1 drifts. |
| 2. Per-frame init | Run AniMer+ on each virtual crop, mapping its crop camera to world through the crop's K and rotation. Keep root rotation, θ, β and 2D keypoints. | **AniMer+** (installed, section 5) | 3 | <1 | Measured on 18 frames: headings plausible; crouch pitch too upright; legs straightened; mesh thinner than the fur (section 5). Frames clipped by more than about half: skip the init and interpolate from neighbours. Check the flip rate on whole clips before stage 3. |
| 3. Floor-constrained SMAL track (our code) | Per clip, optimise `T_t` = (x, y, yaw) plus small pitch, roll and height with priors; θ_t; shared β; then D. Losses: silhouette IoU/chamfer against the SAM mask on valid pixels (soft rasteriser), AniMer+ keypoints (low weight), AniMer+ pose as a prior, the SMAL pose prior shipped with AniMer+ (`walking_toy_symmetric_pose_prior_with_cov_35parts.pkl`), temporal smoothness, and paw–floor contact / no penetration. **Yaw disambiguation:** for walking frames, the heading is the direction of floor-plane velocity of the root. For eating frames, the nose lies at the bowl, whose floor position is fixed per session. For left/right flips, try both mirror solutions per clip and keep the lower loss. | PyTorch + pytorch3d soft silhouette renderer (built in our venv). Borrow the loss design from [4D-Animal](https://github.com/zhongshsh/4D-Animal) / [AnimalAvatar](https://github.com/facebookresearch/AnimalAvatar). | 10–14 | 1–2 | SMAL's cat shape is short-haired, and her fur adds centimetres everywhere. Let D absorb it only after the pose has converged, or D will eat pose errors. Plume tail: SMAL's tail chain is thin; give the tail a larger displacement budget. Head-in-bowl frames are self-occluded, so down-weight them in the head-pose terms. **Exit check:** mean mask IoU ≥ 0.85 on held-out frames and stable yaw over clips (watched as an overlay video). If it fails, switch to the fallback. |
| 4. Gaussian avatar | Gaussians anchored to SMAL+D triangles (barycentric position + normal offset; GaussianAvatars/GART style), driven by the stage-3 skinning. Train with gsplat on the virtual crops: L1+SSIM inside the mask, alpha against the soft mask, and a per-frame **bilateral grid** (`post_processing: bilateral_grid`) or **PPISP** for day/lamp swings. Refine per-frame pose deltas jointly with low learning rate. Allow a fur shell of a few cm with anisotropic Gaussians. Optional: MoGe-2 normals as a weak prior. | gsplat (pinned), [GART](https://github.com/JiahuiLei/GART) as reference code | 12–16 | 2–4 | A per-frame colour grid can absorb real fur colour. Regularise it toward identity and share it per clip, not per frame, when lighting is constant within a clip. Top and belly are unseen from 35 cm: they will be blurry or SMAL-prior-only (accept, or see stage 6). Fit within 16 GB: crops at 1024², batch 1–4, ≤300k Gaussians is a few GB in gsplat (my estimate, not measured). |
| 5. Mesh | Export SMAL+D in the canonical pose (rigged, clean topology). Bake texture from the avatar by rendering it in canonical pose from many virtual views and projecting. Optional: a fur-hull mesh by TSDF-fusing rendered depth of the canonical avatar (Open3D). | Open3D, trimesh | 3–4 | <1 | No belly views, so the belly is template only. Do not expect strand-level fur in the mesh; the fur lives in the splat. |
| 6. (Optional) Gallery photos | Add a curated subset of the 180 cut-out portraits as extra views for unseen regions (top of head, back). Pose each with AniMer+ and the stage-3 fitter with a free camera (EXIF focal as init). Give each photo its own appearance code. Fine-tune appearance only. | same | 6–8 | 1 | Six years of coat and grooming changes and mixed cameras. Treat as appearance-only and keep geometry frozen, or they will fight the video. |

**Total for stages 0–5: about 35–46 hours of builder work and about 6–10 GPU hours.** The first
checkpointable win, SMAL tracks overlaid on clips, comes after stages 0–3, roughly 20–26 hours. Everything
runs inside `env/run` venvs under `systemd-run … MemoryMax=10G`, with GPU work under the `gpu.lock` flock.

## 3. Fallback: Lab4D multi-video cat, fed with our masks and root poses

When to switch: stage 3 cannot get the SMAL silhouette IoU near 0.85 because the template cannot take her
shape, or the articulation is too far off for SMAL's skeleton. Lab4D is template-free: a neural SDF with
skinning, from the BANMo lineage. It documents exactly our subject class: "Reconstruct a cat from multiple
videos", with `--fg_motion skel-quad` or `bob`. It treats the camera as an observer of an object whose
root pose is solved per frame, so a static camera is a special case and not a blocker.

- Inputs we already have: masks (stage 1) and calibrated undistorted crops (stage 0). Replace Lab4D's root
  init with our stage-3 root rotations, or AniMer+ ones if stage 3 failed outright. The built-in viewpoint net
  (`quad.pth`) and the "orthographic" bbox-centre translation guess
  ([preprocessing doc](https://lab4d-org.github.io/lab4d/tutorials/preprocessing.html) **[re-checked]**) will
  be wrong on clipped, distorted frames.
- **Turn off the static-frame filter.** Preprocessing skips frames whose flow is below a threshold
  (same doc), which would drop every loaf/eating frame on a fixed camera.
- Train with `--num_rounds 120`. The broken-leg report in [issue #46](https://github.com/lab4d-org/lab4d/issues/46)
  **[re-checked]** was resolved by training longer, because the default 20 rounds end the eikonal annealing too
  early.
- Memory: 13 GB is documented for the single-video cat; lower `--imgs_per_gpu` for multi-video on our 16 GB.
- Install: `environment.yml` pins python 3.9, `pytorch==2.0.0 … cuda11.7`, `cudatoolkit-dev=11.7`, gcc 10,
  and detectron2@e9f7e2b. Our FHS env offers CUDA 12.6–13.0 only, so the builder must port it to torch 2.4+
  with cu12x and rebuild the `lab4d/third_party/quaternion` extension. Preprocessing also wants VCNPlus flow,
  ZoeDepth and DensePose-CSE outputs in Lab4D's own formats. Writing converters from our stages is cheaper than
  running their preprocessing.
- Output: mesh + bones (no splat). Reuse stage 4 to put Gaussians on its skinned mesh. The never-merged
  `lab4dgs` branch (`projects/diffgs`, 2024-09) is reference code, not a product.
- **Size: 18–30 hours of work** (6–10 of them porting and converters, the riskiest part) **+ 4–8 GPU hours.**

## 4. Not worth trying (for this case)

| What | Why not | Source |
|---|---|---|
| Shape of Motion, MoSca, Dynamic Gaussian Marbles, MoDGS, SC-GS, Deformable-3DGS, 4DGaussians | They reconstruct what one camera saw over time in a camera/scene frame. With a fixed camera and a turning subject they overfit per-time views instead of fusing sides into one body. Shape of Motion user, static camera + rotating object: "gs overfits the camera viewing angle at different times". On MoSca, a user's static-camera attempt: the `*_round_*` results "look damaged and unrealistic". All single-video; none fuses 156 disjoint clips. | [SoM #15](https://github.com/vye16/shape-of-motion/issues/15) **[re-checked]**, [MoSca #5](https://github.com/JiahuiLei/MoSca/issues/5) **[re-checked]** |
| MonST3R, MegaSaM, CUT3R, St4RTrack, Any4D, MoVieS | Per-frame scene geometry, not a canonical body. MonST3R needs ~23–33 GB for 65 frames. MegaSaM calls a static camera an extreme case and does not support strong radial distortion. | [MonST3R](https://github.com/Junyi42/monst3r), [MegaSaM arXiv 2412.04463](https://arxiv.org/abs/2412.04463) |
| VGGT / π³ / MapAnything / DA3 / DUSt3R / MASt3R **for root pose** on masked crops | Three failure modes stack. (1) With the background visible, the static room dominates and the answer is "the camera did not move". (2) With the background blanked, the evidence is a textureless fur blob: "VGGT and Fast3R suffer from reduced feature coverage in masked images". (3) Across clips she is not rigid, and VGGT itself "fails in scenarios involving substantial non-rigid deformation" and degrades "under … extreme input rotations". MapAnything: "We currently don't support the input of foreground/background masks". Memory: VGGT needs 11.41 GB at 50 frames and 21.15 GB at 100. Not tested by us. | [PFGS arXiv 2510.15386](https://arxiv.org/abs/2510.15386) **[re-checked]**, [VGGT arXiv 2503.11651](https://arxiv.org/abs/2503.11651) **[re-checked]**, [map-anything #86](https://github.com/facebookresearch/map-anything/issues/86) **[re-checked]** |
| BundleSDF / FoundationPose / OnePose / Gen6D | Rigid objects; RGB-D (BundleSDF, FoundationPose) or a prior scan or reference views. A cat is neither rigid nor scanned. | [BundleSDF](https://github.com/NVlabs/BundleSDF), [FoundationPose](https://github.com/NVlabs/FoundationPose) |
| 3D-Fauna / MagicPony / Ponymation, LASSIE family | The 3D-Fauna paper itself: "for some fluffy animals that are highly deformable, like cats and squirrels, our model still struggles". | [arXiv 2401.02400](https://arxiv.org/abs/2401.02400) (PDF, **[re-checked]**) |
| ReWild4D (ECCV 2026) | Per-video Gaussian animal, initialised from Fauna (weak on cats). The repo is two commits old, "for non-commercial research", and the LICENSE.md it points to returned 404 for the research pass. No cats shown. | [SYL-322/ReWild4D](https://github.com/SYL-322/ReWild4D) **[re-checked]** |
| BAGS | "single 40 GB A100", SDS-heavy, camel demo only. | [arXiv 2403.11427](https://arxiv.org/abs/2403.11427) |
| BANMo / RAC originals, Agent-to-Sim | BANMo is archived and on torch 1.7–1.10 (Lab4D supersedes it). RAC never released training code. Agent-to-Sim needs RGB-D, a scene scan and "8 A100 GPUs … roughly 24 hours". | [banmo](https://github.com/facebookresearch/banmo), [rac](https://github.com/gengshan-y/rac), [arXiv 2410.16259](https://arxiv.org/abs/2410.16259) |
| SAM 3D Objects | "at least 32 Gb of VRAM", single image, no articulation. | [sam-3d-objects](https://github.com/facebookresearch/sam-3d-objects) |
| DreaMo, ORMA, OnlineSplatter, GAMMA, Mesh4D | No code found (DreaMo WACV 2025 / [arXiv 2312.02617](https://arxiv.org/abs/2312.02617); ORMA [arXiv 2609.37986](https://arxiv.org/abs/2609.37986) runs on an H100). | — |
| GOF / MILo / SuGaR mesh extraction | Old pins or high build risk (MILo: "only CUDA 11.8 has been tested"). Our mesh comes from SMAL+D anyway. | [MILo](https://github.com/Anttwo/MILo), [GOF](https://github.com/autonomousvision/gaussian-opacity-fields) |
| BITE/BARC, VAREN, Dessie, DOVE, 4DEquine | Dog-, horse- or bird-only templates. | research pass A |

## 5. Smoke test on our hardware: AniMer+ on Emma's food-camera frames

What was run (2026-12-13, on this box, inside `env/run`, a `systemd-run … MemoryMax=10G` scope, and the
`gpu.lock` flock):

- **Code**
  - [AniMerPlus/AniMerPlus](https://github.com/AniMerPlus/AniMerPlus) @ `bddb074238d9802e04dbd3673747349f26e97b69`
    (MIT; SMAL `.pkl` files ship in its `data/smal/`), cloned to `data/src/AniMerPlus`.
  - pytorch3d `v0.7.9` (`33824be`, BSD) built from source into `data/venvs/animerplus`: python 3.10,
    torch 2.4.0+cu124, cu126 FHS shell.
  - chumpy @ `9b045ff`, `numpy<1.24`.
- **Dependencies dropped from upstream**
  - detectron2: the demo only uses it for boxes, so a torchvision Faster R-CNN v2 (COCO class 17 "cat")
    replaces it.
  - mmcv: not imported on the inference path.
- **Build notes**
  - pytorch3d with `MAX_JOBS=8` was OOM-killed at the 10 GB scope cap (journal: "oom-kill … 10G memory
    peak"). With `MAX_JOBS=4` it built in 1 min 44 s.
  - The uv-managed Python in the FHS env cannot verify TLS for `urllib` downloads unless
    `SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt` is set.
- **Weights**
  - The README's Google Drive checkpoint refused to download: "Too many users have viewed or downloaded this
    file recently".
  - I took `checkpoint.ckpt` from the first author's HF repo
    [luoxue-star/AniMerPlus](https://huggingface.co/luoxue-star/AniMerPlus) @ `914a570`, the model linked
    from the README's official HF demo. It is 3,164,787,089 bytes, sha256 `08f4b7af…b646e`, matching the
    LFS pointer.
  - It is a Lightning pickle. I did not verify that it is byte-identical to the Drive file.
- **Input:** 28 full-resolution frames (2 per clip from 14 clips spread over both days) in
  `data/sets/smoke_animer/frames`.
- **Result**
  - 18 frames got a cat box at score > 0.6. 10 did not; several of those are empty-floor moments, and I did
    not check them one by one. In the real pipeline the boxes come from SAM masks.
  - Peak GPU memory (torch allocator) was **3.94 GB** including the detector.
  - Total wall time was 216 s, mostly loading the 3.2 GB checkpoint. Per-frame speed was not profiled.
- **Outputs:** overlays and `animerplus.json` (root rotation, betas, crop camera per frame) are in
  `data/out/recon/smoke_animerplus/`; the contact sheet is `data/sets/smoke_animer/animer_sheet.jpg`.
  The colour channels in the panels are swapped (a cosmetic bug in my script).

What it shows, judged by eye on all 18 overlays (no ground truth yet):
- **Heading is right in every frame I inspected**: eating at the food bowl (rear-left three-quarter), drinking
  at the wall bowl (front three-quarter), walking in at the door and walking out. I saw no left/right or
  front/back flips. Standing-and-eating poses overlay well.
- **Pitch and legs are often wrong in crouches.** Crouched drinking by the wall comes out too upright, as if
  sitting or rearing. Crouched eating sometimes gets straight standing legs.
- **The mesh is consistently thinner than her silhouette.** SMAL is a short-haired template, and her fur adds
  a thick shell.
- Conclusion: AniMer+ is a usable initialiser for **yaw and coarse articulation**. Pitch needs the floor prior,
  the legs need the silhouette fit, and the fur needs the displacement D, which is exactly stages 3–4.
  Eighteen frames is a small sample: measure the flip rate on a full clip in stage 2 before trusting it.


## 6. The two cheap ideas

**(a) Treat the crouched eating "loaf" frames as one rigid object. Verdict: no as a reconstruction; yes as
training data.**
- Within one eating session she barely moves relative to a camera that does not move, so there is almost no
  parallax and no multi-view signal.
- Across sessions the views differ only because she stands differently: head in or out of the bowl, tail
  placement, paws. That breaks the rigid assumption exactly where the views would add information.
- The orientations are also narrow. In a 28-frame sample over 14 clips (`data/sets/smoke_animer/contact.jpg`),
  eating frames cluster into about two headings: rear-left three-quarter at the food bowl, and front-left
  three-quarter at the water bowl by the wall.
- A rigid object-centric reconstruction from that would be a two-sided bas-relief.
- The loaf frames are still the best frames we have: sharp, unclipped and long. In the articulated pipeline
  they anchor shape and appearance, with SMAL pose nearly constant within a session.

**(b) Use the calibrated floor so the root pose is only x, y and yaw. Verdict: yes. It is the backbone of the
recommendation, as a strong prior rather than a hard constraint.**
- It does more than cut degrees of freedom. It fixes metric depth and scale for a monocular camera, which is
  otherwise the worst ambiguity here.
- It turns walking direction into a yaw measurement.
- Keep small pitch and roll plus height free with priors. Crouch-to-eat pitches the shoulders down, digging and
  grooming tilt the body, and paws are often hidden (clipped or occluded). Enforce contact only on paws that
  the mask shows near the floor.

## 7. Short answers per family (what we checked)

1. **Articulated reconstruction from casual videos.** Lab4D is the only maintained-ish code base that takes
   many short cat videos and solves per-frame root pose. BANMo is archived; RAC's training code is folded into
   Lab4D. Lab4D's Gaussian branch was never merged. GART and BAGS need template poses or 40 GB. Animal Avatars
   and 4D-Animal are dog-template SMAL fitters with good loss designs. Nothing in 2025–26 replaces this for a
   fixed camera; ReWild4D and ORMA do not fit (section 4).
2. **Template / feed-forward quadruped mesh recovery.** SMAL was built from toy-figurine scans that include
   cats ([SMAL page](https://smal.is.tue.mpg.de/), non-commercial). AniMer+ is installable and outputs a
   per-image SMAL root rotation plus a crop camera; section 5 shows what it does on Emma. PRIMA and SAM 3D
   Animal are 2026 alternatives with the same output form. None gives temporally consistent global
   orientation on its own; the floor and velocity priors in stage 3 supply that.
3. **Monocular 4D Gaussians.** None reconstructs a self-rotating object in a canonical body frame under a
   fixed camera (section 4). PAD3R is the one paper aimed at object-centric pose; it has a static-camera
   variant, but only tested on synthetic objects. Its pose-net-on-renders trick is worth stealing later: render
   our stage-4 avatar to train a pose regressor for hard frames.
4. **Feed-forward multi-view geometry.** Not for root pose (section 4). If anything, use DA3 or MoGe-2 per
   frame for depth and normals only.
5. **Supporting pieces.**
   - Segmentation: SAM 2.1 (Apache, safetensors).
   - Tracking: TAPNext++ (Apache, long occlusions) or CoTracker3 (CC BY-NC).
   - Depth and normals: MoGe-2 (weights CC BY-NC-SA), UniDepthV2 (the only one taking a fisheye camera model
     directly, [repo](https://github.com/lpiccinelli-eth/UniDepth), CC BY-NC).
   - Calibration: OpenCV plus AnyCalib or [GeoCalib](https://github.com/cvg/GeoCalib) as cross-checks.
   - Lighting: gsplat `bilateral_grid` or `ppisp` ([PPISP](https://github.com/nv-tlabs/ppisp), Apache, CUDA
     extension).
   - DINOv3 weights are gated (manual approval); DINOv2 is the ungated fallback.
   - DensePose-CSE animal models are generic "animals" `.pkl` files in detectron2 with no cat-specific entry
     ([doc](https://github.com/facebookresearch/detectron2/blob/main/projects/DensePose/doc/DENSEPOSE_CSE.md)),
     and the detectron2 build is a risk on CUDA 13 (issue #5503). Skip CSE unless stage 3 needs dense
     correspondences.

## 8. Unverified or uncertain

- VRAM for stages 3–4 is estimated, not measured. Only AniMer+ inference was measured.
- Whether GART's code contains a usable SMAL/dog template path (issue #9 says dog generation was not
  released): unverified.
- The 2026 trackers' claims (TAPNext++, Track-On-R) are the authors' own; nobody has evaluated them on fur.
- SAM 3 OOM on 16 GB with video ([sam3 #672](https://github.com/facebookresearch/sam3/issues/672)) and the
  MonST3R VRAM figures come from research pass B/C, not re-opened by me.
- Licence summary for a hobby project: the SMAL model files, AnimalAvatar, CoTracker3, MoGe weights and VGGT-1B
  are non-commercial; PAD3R and SAM3D-Animal have no licence at all. Fine for local personal use. Do not
  redistribute the weights.
