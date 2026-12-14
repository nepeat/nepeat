# Generative route: image-to-3D for Emma (research, 2026-12-13)

Scope: open image-to-3D and multi-image-to-3D models that run locally on the shared RTX 3090 with about 16 GB free, fed with real cut-outs of a long-haired dilute calico. Nothing here was installed or run. VRAM numbers are the authors' claims or issue reports, not measurements on this machine. Facts were checked on the linked pages (GitHub API/README/source, Hugging Face API/model cards, arXiv). **UNVERIFIED** marks anything not confirmed on a page actually opened.

## Verdict in five lines

1. **First choice tonight: TRELLIS (v1) `TRELLIS-image-large`, `run_multi_image`.** It is MIT, the weights are ungated safetensors, it outputs **Gaussians + mesh** natively, and it accepts **several unposed photos** without training. The stated minimum is 16 GB, which is right at our ceiling. Install ReconViaGen v0.2 in the same venv as an add-on: it is TRELLIS plus VGGT cameras and fusion of all views.
2. **Second choice: Hunyuan3D-2mv (shape from front/left/back/right) + Hunyuan3D-2 Paint (texture from a list of reference photos).** Mesh plus UV texture, 6 GB for shape and 16 GB for shape plus texture, and a different extension stack, so it fails independently of TRELLIS.
3. **Smoke test, 15 minutes: TripoSplat.** Single image to splat, pure PyTorch, ungated MIT bundle. Use it to validate the input cut-outs before the heavy installs.
4. **Not tonight:** the whole TRELLIS.2 family (TRELLIS.2, Pixal3D, BLIP-3D, ReconViaGen v0.5) needs the **manually gated** DINOv3 weights, and TRELLIS.2 itself states 24 GB. SAM 3D Objects states 32 GB. Hunyuan3D-2.1 texture states 21 GB. Hunyuan3D 2.5/3.x are hosted only. Multi-view/video diffusion front ends either do not fit or add nothing over a 3D-native generator fed real photos.
5. **Expectations:** no paper, card or issue I found shows any of these on a long-haired cat. Every one of them hallucinates the unseen sides, and the meshes render fur as a smooth shell. "Measured where seen" needs our own post-step, described below: camera registration by render-and-compare, then colour-only fitting with geometry frozen.

## Ranked shortlist

Licences: "NC" means non-commercial. "Territory" means the Tencent Hunyuan community licence, which does not apply in the EU, UK or South Korea. The repo commit is the default-branch HEAD as of today.

| # | Model | First open release | Repo (HEAD) | Weights | Licence (code / weights) | VRAM (stated) | Input | Output | Verdict for Emma | Install risk |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **TRELLIS** image-large, multi-image mode | 2024-12-02 (multi-image added 2024-12-18) | [microsoft/TRELLIS](https://github.com/microsoft/TRELLIS) (`193e0502`, 2026-10-27) | [microsoft/TRELLIS-image-large](https://huggingface.co/microsoft/TRELLIS-image-large): safetensors, about 3.3 GB, not gated | MIT / MIT | at least 16 GB (README) | 1 to N unposed RGBA images | **3D Gaussians (.ply)**, radiance field, mesh, baked GLB | **Run first.** Only official, ungated model that takes several real photos and outputs a splat. | High: spconv, kaolin, nvdiffrast, diffoctreerast, mip-splatting rasteriser, xformers or flash-attn |
| 1b | **ReconViaGen v0.2** (TRELLIS + VGGT) | 2025-10 (arXiv 2510.23306) | [GAP-LAB-CUHK-SZ/ReconViaGen](https://github.com/GAP-LAB-CUHK-SZ/ReconViaGen) (`f6720923`, 2026-04-04) | [Stable-X/trellis-vggt-v0-2](https://huggingface.co/Stable-X/trellis-vggt-v0-2) (MIT, safetensors); [Stable-X/vggt-object-v0-1](https://huggingface.co/Stable-X/vggt-object-v0-1) (safetensors, **no licence tag**; derived from VGGT, which is [CC-BY-NC](https://huggingface.co/facebook/VGGT-1B)) | MIT / MIT + unclear (treat as NC) | under 18 GB for 16 images, no refinement; under 24 GB with refinement (README); low-VRAM offload on by default | multiple unposed RGBA images | Gaussians (.ply) + GLB | **Run in the same venv as #1.** Designed for "accurate reconstruction via generation". VGGT assumes a rigid object, so feed it views of one pose. Use 4 to 8 images to stay under 16 GB (UNVERIFIED). | Same stack as #1 (torch 2.4 + cu121) |
| 2 | **Hunyuan3D-2mv** shape + **Hunyuan3D-2 Paint** | 2mv 2025-03; 2.0 2025-01-21 | [Tencent-Hunyuan/Hunyuan3D-2](https://github.com/Tencent-Hunyuan/Hunyuan3D-2) (`f8db6309`, 2025-10-28) | [tencent/Hunyuan3D-2mv](https://huggingface.co/tencent/Hunyuan3D-2mv), [tencent/Hunyuan3D-2](https://huggingface.co/tencent/Hunyuan3D-2): safetensors and .ckpt side by side, not gated | Tencent Hunyuan 3D community licence (territory; licence needed above 1M MAU) | 6 GB shape; 16 GB shape + texture (README); `--low_vram_mode` | 2mv: dict of `front`/`left`/`back`/`right` views at fixed 90° steps; Paint: a list of reference images | Mesh + 2048 UV texture (not PBR, no splat) | **Second choice.** Fits. The canonical four views match the food-cam azimuths. Paint delights the references first, which can shift colours. | Medium: two local CUDA extensions (`custom_rasterizer`, `differentiable_renderer`) |
| 3 | **TripoSplat** (VAST) | 2026-05-31 | [VAST-AI-Research/TripoSplat](https://github.com/VAST-AI-Research/TripoSplat) (`d8db9e01`, 2026-08-13) | [VAST-AI/TripoSplat](https://huggingface.co/VAST-AI/TripoSplat): safetensors, about 4.5 GB, bundles BiRefNet, DINOv3-H and the FLUX.2 VAE, **not gated** | MIT / MIT | not stated (UNVERIFIED). Idol, built on it, peaks at 7.2 GB | 1 image | Gaussians, up to 262,144 (.ply / .splat) | **Smoke test and single-view baseline.** Fast, but the unseen side is invented. | Very low: torch, numpy, safetensors, pillow, tqdm |
| 4 | Idol (speridlabs) | 2026-10-28 | [speridlabs/idol-sdk](https://github.com/speridlabs/idol-sdk) (`568a9621`, 2026-12-04) | [speridlabs/idol](https://huggingface.co/speridlabs/idol): safetensors, not gated, **but** needs the gated [DINOv3 ViT-H+](https://huggingface.co/facebook/dinov3-vith16plus-pretrain-lvd1689m) (manual) and [FLUX.2-dev](https://huggingface.co/black-forest-labs/FLUX.2-dev) (auto, FLUX NC) | Apache-2.0 / Apache-2.0 | 7.2 GB peak; 19.1 s on a 4090 (README) | 1 image, `--mode real` | Gaussians up to 1M (.ply) + predicted camera json | Better single-image numbers than TripoSplat on its own benchmark. Only worth it once the owner has the DINOv3 grant. Its README says FLUX.2-klein-4B (Apache-2.0, ungated) can supply the VAE. | Low (pure PyTorch) |
| 5 | Pixal3D multi-view (Tencent ARC, SIGGRAPH 2026) | 2026-04-30; multi-view code 2026-09 | [TencentARC/Pixal3D](https://github.com/TencentARC/Pixal3D) (`f7cf3842`, 2026-09-01) | [TencentARC/Pixal3D](https://huggingface.co/TencentARC/Pixal3D): safetensors, about 46 GB repo; uses gated DINOv3-L and RMBG-2.0 (`pipeline_mv.json`) | MIT / MIT, but the card sets `extra_gated_eu_disallowed` | not stated. `--low_vram` exists (README). About 11 GB at 1024 is a community claim in issue #7 (UNVERIFIED) | several views with **known cameras** (transforms.json), first view = front | PBR GLB | **Best later candidate for "measured where seen"**: pixel back-projection. Needs DINOv3 approval and our camera estimates. | High: TRELLIS.2 stack + natten + MoGe |
| 6 | TRELLIS.2-4B | 2025-12-16 (arXiv 2512.14692) | [microsoft/TRELLIS.2](https://github.com/microsoft/TRELLIS.2) (`75fbf018`, 2026-06-05) | [microsoft/TRELLIS.2-4B](https://huggingface.co/microsoft/TRELLIS.2-4B): safetensors, about 16 GB; needs gated DINOv3-L ([manual](https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m)) and RMBG-2.0 ([auto, Bria NC](https://huggingface.co/briaai/RMBG-2.0)) | MIT / MIT | **at least 24 GB** (README). `low_vram` offload exists. Issue [#188](https://github.com/microsoft/TRELLIS.2/issues/188): OOM on a 23 GB card at 1024 | 1 image (no official multi-image, [#10](https://github.com/microsoft/TRELLIS.2/issues/10)) | PBR GLB; **no Gaussians**; separate texturing pipeline (`example_texturing.py`: mesh + 1 image) | Not tonight: VRAM, gating, single view, no splat. | High: flash-attn, cumesh, flex_gemm, o-voxel, nvdiffrast/nvdiffrec |
| 7 | BLIP-3D (Salesforce) | 2026-11-30 | [SalesforceAIResearch/BLIP-3D](https://github.com/SalesforceAIResearch/BLIP-3D) (`ed3b0e4e`, 2026-12-10) | [weikaih/BLIP-3D](https://huggingface.co/weikaih/BLIP-3D): safetensors, about 20 GB; conditions on Qwen3-VL-2B + DINOv3 | NOASSERTION / CC-BY-NC-4.0 | not stated; "run on H200" | 1 to 4 unposed RGBA views | PBR O-Voxel GLB | Watch list: two weeks old, DINOv3-gated, VRAM unknown. Its 2 to 4 unposed views would suit us. | High: TRELLIS.2 stack |
| 8 | SPAR3D / SF3D (Stability) | 2025-01 / 2024-07 | [stable-point-aware-3d](https://github.com/Stability-AI/stable-point-aware-3d), [stable-fast-3d](https://github.com/Stability-AI/stable-fast-3d) | gated (auto), safetensors | Stability Community (free under US$1M revenue) | about 7 to 10.5 GB / about 6 GB | 1 image | UV-textured GLB | Skip: single image, mesh only, older quality tier. | Medium |
| 9 | Step1X-3D | 2025-05-13 | [stepfun-ai/Step1X-3D](https://github.com/stepfun-ai/Step1X-3D) | [stepfun-ai/Step1X-3D](https://huggingface.co/stepfun-ai/Step1X-3D) safetensors | Apache-2.0 | 27 GB together (README); about 18 GB geometry (issue #3) | 1 image | textured mesh | Skip: over budget, single image. | High (pytorch3d, kaolin, 2 custom rasterisers) |
| 10 | SAM 3D Objects (Meta) | 2025-11-19 | [facebookresearch/sam-3d-objects](https://github.com/facebookresearch/sam-3d-objects) (`f91db411`, 2026-06-02) | [facebook/sam-3d-objects](https://huggingface.co/facebook/sam-3d-objects): **manual gate**, mostly .ckpt pickles | SAM License | **at least 32 GB** ([setup.md](https://github.com/facebookresearch/sam-3d-objects/blob/main/doc/setup.md)) | 1 image + mask ("single view only", [#21](https://github.com/facebookresearch/sam-3d-objects/issues/21)) | Gaussians + mesh | Skip: VRAM, gating, pickles, single view. | High (pytorch3d, kaolin, patched hydra) |
| 11 | Hunyuan3D-2.1 | 2025-06-13 | [Tencent-Hunyuan/Hunyuan3D-2.1](https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1) | DiT is .ckpt only | Territory | 10 GB shape, **21 GB texture**, 29 GB total (README) | 1 image | PBR mesh | Skip: texture stage over budget, pickle DiT. | Medium |
| 12 | Direct3D-S2 / Direct3D-V3, TripoSG, TripoSF | 2025 / 2026-11 / 2025-03 | [DreamTechAI/Direct3D-S2](https://github.com/DreamTechAI/Direct3D-S2), [Direct3D-V3](https://github.com/DreamTechAI/Direct3D-V3), [TripoSG](https://github.com/VAST-AI-Research/TripoSG), [TripoSF](https://github.com/VAST-AI-Research/TripoSF) | S2 .ckpt; V3, TripoSG and TripoSF safetensors | MIT | S2: 10 GB at 512, about 24 GB at 1024; TripoSG at least 8 GB | 1 image | **shape only** (TripoSF is only a VAE) | Skip: no texture, so no calico. | S2 high (torchsparse) |
| 13 | Grog3D (Meta), Hunyuan3D 2.5/3.0/3.1, Seed3D | 2026 | — | Grog3D: [facebook/grog3d](https://huggingface.co/facebook/grog3d), FAIR NC; the others hosted only (UNVERIFIED that no weights exist) | — | Grog3D at least 48 GB | — | — | Out. | — |

Sources for the rows: GitHub repo API (licence, HEAD commit), README files and `setup.sh` / `doc/setup.md` at the links above, Hugging Face model API (`gated`, licence tag, file list) at the weight links. The TRELLIS multi-image date and the at-least-16 GB claim come from the [TRELLIS README](https://github.com/microsoft/TRELLIS/blob/main/README.md). The TRELLIS.2 24 GB claim comes from the [TRELLIS.2 README](https://github.com/microsoft/TRELLIS.2/blob/main/README.md). The DINOv3/RMBG dependency comes from [TRELLIS.2-4B pipeline.json](https://huggingface.co/microsoft/TRELLIS.2-4B/raw/main/pipeline.json) and [Pixal3D pipeline_mv.json](https://huggingface.co/TencentARC/Pixal3D/raw/main/pipeline_mv.json).

## Input preparation (both choices)

The input matters more than the model choice.

- **One pose per run.** None of these models handles a cat that changes pose between photos. They assume one rigid object. TRELLIS multi-image averages the conditioning images, so it tolerates small inconsistencies. VGGT in ReconViaGen and the 2mv canonical views do not. Pick one pose family, the crouched "loaf" (eating) or a sitting pose, and choose 3 to 4 images of it:
  - left side (the food-cam's most common view)
  - right side
  - front
  - rear (or 3/4 rear)
- **Re-cut the photos at full resolution.** The existing `projects/emma-wrap/portraits/*.png` are RGBA but small: about 290 to 440 px on a side (read from their PNG headers). The models resize to 512 to 518 px, so low-res cut-outs lose the pattern. Re-cut originals from the photo gallery or food-cam frames with BiRefNet ([ZhengPeng7/BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet): MIT, safetensors, not gated). Do not use the pipelines' own background removal: TRELLIS uses rembg, Hunyuan3D its own remover, TRELLIS.2/Pixal3D the NC-licensed RMBG-2.0. Hand the pipelines RGBA with `preprocess_image=False` where available, or let them only crop and pad.
- **Food-cam frames.** Undistort first: strong barrel distortion warps the silhouette, and generators assume a pinhole camera. Use only sharp, unclipped frames: no edge-clipped boxes, no walking blur. Prefer daylight frames. If lamp frames must be used, white-balance them against a daylight frame of the same tiles. Fur colour under a warm lamp will otherwise bake in.
- **Framing.**
  - Object centred, about 10 to 15 % margin, square canvas, transparent background.
  - TRELLIS crops to the alpha bounding box itself.
  - Hunyuan3D pads with `border_ratio=0.15` and resizes to 512 ([preprocessors.py](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/hy3dgen/shapegen/preprocessors.py)).
  - Aim for 1024 px or more on the long side before the model resizes.
- **Views for Hunyuan3D-2mv:** `front`, `left`, `back`, `right` map to view indices 0/1/2/3. The code comment reads "front, front clockwise 90, back, front clockwise 270" ([preprocessors.py](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/hy3dgen/shapegen/preprocessors.py)). So the views are assumed 90° apart at roughly the same elevation, which suits the fixed-height food cam. Check which of Emma's sides "left" means with one test run (UNVERIFIED convention: the HF example uses front/left/back only).

## First choice: TRELLIS multi-image (+ ReconViaGen in the same venv)

Why this one:
- It is the only official model in budget that conditions on several real photos and decodes **Gaussians** directly.
- MIT, with ungated safetensors.
- Its DINOv2 encoder comes from `torch.hub.load('facebookresearch/dinov2', ...)` ([pipeline source](https://github.com/microsoft/TRELLIS/blob/main/trellis/pipelines/trellis_image_to_3d.py)). That is Meta's official repo, Apache-2.0, not gated ([facebook/dinov2-large](https://huggingface.co/facebook/dinov2-large)).

How multi-image works, from the source:
- `run_multi_image(images, mode='stochastic'|'multidiffusion')`. Views are unposed, and nothing tells the model which side each photo shows.
- `stochastic` gives each sampler step one image's conditioning, cycling through them. Keep the number of images at or below the step count, or the code warns.
- `multidiffusion` averages the flow predictions over all images at every step.
- The README calls it "tuning-free… may not give the best results for all input images" ([README](https://github.com/microsoft/TRELLIS/blob/main/README.md), [source](https://github.com/microsoft/TRELLIS/blob/main/trellis/pipelines/trellis_image_to_3d.py)).
- ReconViaGen's own app defaults to `multidiffusion` with low-VRAM offload on ([app.py](https://github.com/GAP-LAB-CUHK-SZ/ReconViaGen/blob/main/app.py)).

### Install

The official docs use conda (`. ./setup.sh --new-env --basic --xformers --flash-attn --diffoctreerast --spconv --mipgaussian --kaolin --nvdiffrast`). On this NixOS box, do the same with a venv and the env/ CUDA recipe. All pins below are copied from [TRELLIS setup.sh](https://github.com/microsoft/TRELLIS/blob/main/setup.sh) and [ReconViaGen setup.sh](https://github.com/GAP-LAB-CUHK-SZ/ReconViaGen/blob/main/setup.sh).

1. Clone into `data/src/`, pinned:
   - `microsoft/TRELLIS` at `193e0502b5cb…` (`git clone --recurse-submodules`)
   - `GAP-LAB-CUHK-SZ/ReconViaGen` at `f672092326…` (`--recursive`, main branch = v0.2)
2. Venv `data/venvs/trellis`, Python 3.10. Install `torch==2.4.0 torchvision==0.19.0` from the cu121 index. ReconViaGen pins 2.4.0 + cu121, and TRELLIS supports 2.4.0 with both cu118 and cu121. One torch serves both repos.
3. Basic packages (setup.sh `--basic`): `pillow imageio imageio-ffmpeg tqdm easydict opencv-python-headless scipy ninja rembg onnxruntime trimesh open3d xatlas pyvista pymeshfix igraph transformers` and `git+https://github.com/EasternJournalist/utils3d.git@9a4eb15e4021b67b12c460c7057d642626897ec8`.
4. Attention: `xformers==0.0.27.post2 --index-url https://download.pytorch.org/whl/cu121`, then set `ATTN_BACKEND=xformers`. This skips the slow flash-attn compile; the example scripts document the switch.
5. `spconv-cu120` (prebuilt wheel), set `SPCONV_ALGO=native`.
6. `kaolin -f https://nvidia-kaolin.s3.us-east-2.amazonaws.com/torch-2.4.0_cu121.html` (prebuilt wheel).
7. Compiled from source, each under `systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0` with `MAX_JOBS=8` and `TORCH_CUDA_ARCH_LIST=8.6`:
   - [NVlabs/nvdiffrast](https://github.com/NVlabs/nvdiffrast)
   - [JeffreyXiang/diffoctreerast](https://github.com/JeffreyXiang/diffoctreerast) (TRELLIS author's)
   - `mip-splatting/submodules/diff-gaussian-rasterization` from [autonomousvision/mip-splatting](https://github.com/autonomousvision/mip-splatting)
   - Pin each to its HEAD at clone time.
8. Extra for ReconViaGen: its `requirements.txt` and the vendored `wheels/vggt`, `wheels/dust3r`, `wheels/mast3r` sources in the repo (source code, not binaries). `--demo` adds `gradio==4.44.1 gradio_litmodel3d==0.0.1`.
   - DUSt3R/MASt3R are CC BY-NC-SA. That is fine for a private asset.
   - The GUI is only local Gradio. Do not use the HF Spaces linked in the README: that would mean uploading Emma.
9. Weights into `HF_HOME=data/cache/hf`: `microsoft/TRELLIS-image-large`, then for 1b `Stable-X/trellis-vggt-v0-2` and `Stable-X/vggt-object-v0-1`.

### Inference

TRELLIS, from [example_multi_image.py](https://github.com/microsoft/TRELLIS/blob/main/example_multi_image.py), run under the GPU lock:

```python
os.environ['ATTN_BACKEND'] = 'xformers'; os.environ['SPCONV_ALGO'] = 'native'
pipeline = TrellisImageTo3DPipeline.from_pretrained("microsoft/TRELLIS-image-large"); pipeline.cuda()
out = pipeline.run_multi_image(images, seed=1, mode='stochastic',           # also try 'multidiffusion'
        formats=['gaussian', 'mesh'],                                       # skip radiance_field to save memory
        sparse_structure_sampler_params={"steps": 12, "cfg_strength": 7.5},
        slat_sampler_params={"steps": 12, "cfg_strength": 3})
out['gaussian'][0].save_ply('data/out/generative/trellis_mi.ply')
glb = postprocessing_utils.to_glb(out['gaussian'][0], out['mesh'][0], simplify=0.95, texture_size=1024)
```

Run it as `flock data/gpu.lock systemd-run --user --scope -p MemoryMax=12G -p MemorySwapMax=0 -- python …` after checking `nvidia-smi`. Use the defaults from `example.py` for single-image control runs on each view.

ReconViaGen:
- The repo ships only Gradio apps (`app.py`, `app_fine.py`). Their core is `TrellisVGGTTo3DPipeline`, then `pipeline.low_vram = True`, then `pipeline.run(image=[...], formats=["gaussian","mesh"], preprocess_image=False, …)`, then `gs.save_ply` and `postprocessing_utils.to_glb` ([app.py](https://github.com/GAP-LAB-CUHK-SZ/ReconViaGen/blob/main/app.py)).
- Either bind the local app to 127.0.0.1 or lift those calls into a 30-line script.
- Start with 4 views. 16 views is the stated under-18 GB case, so 4 to 8 should fit 16 GB, but that is UNVERIFIED.

Known issues:
- The baked GLB comes out too dark in Blender because it is baked in linear RGB ([TRELLIS #103](https://github.com/microsoft/TRELLIS/issues/103)). Judge colour on the Gaussian .ply.
- Rasteriser build failures are reported in issues #26 and #54.
- Issue [#31](https://github.com/microsoft/TRELLIS/issues/31) has 10 GB cards working with host-memory spill.

Expected runtime:
- Idol's benchmark table puts TRELLIS at 7.1 s per request on an H100 ([idol-sdk README](https://github.com/speridlabs/idol-sdk)). On a 3090 expect roughly 30 to 90 s per generation plus 1 to 2 minutes of GLB bake. This is an estimate: no official 3090 figure exists.
- Model load and first-run spconv/xformers warm-up add a few minutes.
- Budget 2 to 3 hours for the install, most of it compiling the three extensions.

## Second choice: Hunyuan3D-2mv + Hunyuan3D-2 Paint

- **Install** ([README](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/README.md)):
  - Clone `Tencent-Hunyuan/Hunyuan3D-2` at `f8db63096c82` into `data/src`.
  - Venv `data/venvs/hunyuan3d2`. Install PyTorch "from the official site": the README pins no version. Use the same torch 2.4.0/cu121 as above, or the 2.5.1/cu124 that 2.1 uses (UNVERIFIED which is best).
  - `pip install -r requirements.txt && pip install -e .`
  - `cd hy3dgen/texgen/custom_rasterizer && python3 setup.py install`
  - `cd ../differentiable_renderer && python3 setup.py install`
  - Build both inside the memory-capped scope, with `CUDA_HOME` set to the nix CUDA. CUDA_HOME errors are the common failure (agent report of issues #189 and #49).
- **Shape** (from the [2mv card](https://huggingface.co/tencent/Hunyuan3D-2mv)):

  ```python
  Hunyuan3DDiTFlowMatchingPipeline.from_pretrained('tencent/Hunyuan3D-2mv', subfolder='hunyuan3d-dit-v2-mv', use_safetensors=True)
  pipeline(image={"front": f, "left": l, "back": b, "right": r}, num_inference_steps=30, octree_resolution=380, num_chunks=20000, generator=torch.manual_seed(12345), output_type='trimesh')[0]
  ```

  `use_safetensors=True` matters: the repo also carries .ckpt pickles.
- **Texture** (from [examples/fast_texture_gen_multiview.py](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/examples/fast_texture_gen_multiview.py)):
  - `Hunyuan3DPaintPipeline.from_pretrained('tencent/Hunyuan3D-2', subfolder='hunyuan3d-paint-v2-0-turbo')`, then `pipeline(mesh, image=[front, left, back])`, then export the GLB.
  - Pass the same RGBA cut-outs.
  - Use `--low_vram_mode` / `enable_model_cpu_offload` if the 16 GB total overflows.
- **Licence:** check before use. The licence "does not apply in the European Union, United Kingdom and South Korea" ([LICENSE](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/blob/main/LICENSE)). I assume the owner is outside those territories (UNVERIFIED).
- **Fidelity caveats:**
  - The paint model synthesises multi-view images and bakes them. The references condition it but are not projected pixel-for-pixel, so the calico patch layout will be approximate.
  - Early users reported burned-out, normalised colours ([#42](https://github.com/Tencent-Hunyuan/Hunyuan3D-2/issues/42)).
  - There is no splat output. Convert the mesh to a splat only if needed.
- **Runtime:** not stated in the README. Expect a few minutes per asset on a 3090 (UNVERIFIED estimate).

## Smoke test: TripoSplat

Before either heavy install:
1. Clone [VAST-AI-Research/TripoSplat](https://github.com/VAST-AI-Research/TripoSplat) at `d8db9e018b`.
2. `hf download VAST-AI/TripoSplat --local-dir data/weights/triposplat`.
3. Install torch, plus `pip install numpy safetensors pillow tqdm`.
4. Run `python run_example.py` on one RGBA cut-out (README).

This shows within minutes whether the cut-outs and framing are good. Its output is a single-view generation, a baseline to beat, not the deliverable.

## What is not worth trying (and why)

- **TRELLIS.2, Pixal3D, BLIP-3D, ReconViaGen v0.5 tonight.** All load `facebook/dinov3-vitl16-pretrain-lvd1689m`, which is **gated=manual** ([HF](https://huggingface.co/facebook/dinov3-vitl16-pretrain-lvd1689m)). That needs the owner's HF account and Meta's approval, an external action that is not ours to take. TRELLIS.2 also states 24 GB and has no Gaussian output. Pixal3D (pose-aware multi-view with back-projection) is the strongest next-week candidate once DINOv3 access and our camera estimates exist.
- **SAM 3D Objects:** 32 GB, manual gate, .ckpt pickles, single view.
- **Hunyuan3D-2.1:** 21 GB for texture, .ckpt DiT.
- **Hunyuan3D 2.5/3.x:** no open weights in the [tencent HF org](https://huggingface.co/tencent) (agent check of the HF author listing; hosted only, UNVERIFIED from Tencent's own statement).
- **Shape-only generators** (TripoSG, TripoSF, Direct3D-S2/V3): no texture means no calico.
- **Step1X-3D, SPAR3D, SF3D, UniLat3D:** single image, and no advantage over TRELLIS for us. Step1X-3D also exceeds the budget.
- **Multi-view / video diffusion as a front end.** It is decisively not worth it here:
  - [Stable Virtual Camera](https://github.com/Stability-AI/stable-virtual-camera) is the only one that takes N real views. It needs about 18 to 22 GB ([#14](https://github.com/Stability-AI/stable-virtual-camera/issues/14), [#59](https://github.com/Stability-AI/stable-virtual-camera/issues/59)) and is non-commercial.
  - [SV3D](https://huggingface.co/stabilityai/sv3d), [Zero123++](https://github.com/SUDO-AI-3D/zero123plus) (CC-BY-NC weights, about 5 GB), [Era3D](https://github.com/pengHTYX/Era3D), [Wonder3D](https://github.com/xxlong0/Wonder3D) and [MV-Adapter](https://github.com/huanngzh/MV-Adapter) (about 14 GB) are single-image with fixed azimuths. They hallucinate the same unseen sides a 3D-native generator does, then add cross-view inconsistency that a splat fit turns into floaters and fur mush.
  - The scene/video models are out of budget: [ViewCrafter](https://github.com/Drexubery/ViewCrafter) 23.5 GB, [GEN3C](https://github.com/nv-tlabs/GEN3C) about 43 GB, [Lyra 2](https://huggingface.co/nvidia/Lyra-2.0) H100-only research licence, [Voyager](https://github.com/Tencent-Hunyuan/HunyuanWorld-Voyager) 60 GB, ReCamMaster (video-to-video).
- **Hosted demos and Spaces of any of the above:** forbidden by the privacy rule, even where a README pushes them.

## Pulling the asset back to the real cat ("measured where seen, generated where unseen")

No open tool does this for a non-rigid animal out of the box. The rigid 6D pose estimators are poor fits:
- [FoundationPose](https://github.com/NVlabs/FoundationPose): RGB-D, NVIDIA licence.
- [GigaPose](https://github.com/nv-nguyen/gigapose): rigid CAD.
- MegaPose/HappyPose: rigid.

The simplest robust toolchain is about 300 lines of our own code on [gsplat](https://github.com/nerfstudio-project/gsplat) (Apache-2.0) and nvdiffrast:

1. **Camera per real photo, by render-and-compare.**
   - Load the generated Gaussians (from TRELLIS, or a mesh from Hunyuan).
   - For each RGBA cut-out, grid-search azimuth, elevation and scale by silhouette IoU against the alpha mask.
   - Refine the 6-DoF pose and focal length with gsplat's differentiable rasteriser, using mask BCE plus a small photometric term.
   - For food-cam frames, fix the intrinsics and distortion from the checkerboard calibration (data track). The floor plane constrains elevation and roll.
   - Optional initialisation of relative cameras: [HunyuanWorld-Mirror](https://github.com/Tencent-Hunyuan/HunyuanWorld-Mirror) (about 14 GB for 8 images per [#4](https://github.com/Tencent-Hunyuan/HunyuanWorld-Mirror/issues/4), territory licence) or VGGT (CC-BY-NC). Both assume rigidity, so use them only within one pose set.
2. **Colour-only fit (splat).**
   - Freeze means, scales, rotations and opacities. Optimise SH degree 0 (and maybe 1) against the registered photos with masked L1 + SSIM.
   - Add a per-Gaussian prior that pulls colour back to the generated value, weighted by how often the Gaussian was visible in the photos. Seen Gaussians take measured colour; unseen ones keep generated colour.
   - gsplat's trainer has per-parameter learning-rate flags but no freeze or PLY-load switch, so this is a custom script (agent read of [simple_trainer.py](https://github.com/nerfstudio-project/gsplat/blob/main/examples/simple_trainer.py)).
3. **Mesh texture (optional).** Export the cameras and bake with [mvs-texturing](https://github.com/nmoehrle/mvs-texturing) (BSD-3, view selection plus seam levelling), or optimise the UV texture with nvdiffrast. The nvdiffrast licence is NVIDIA's, fine for private use.
4. **Non-rigidity.**
   - Use only photos whose silhouette registers well (IoU threshold).
   - Down-weight head, tail and legs per photo where residuals stay high.
   - Allow a small per-photo affine colour correction for lighting: daylight versus lamp.
   - Articulated alternatives are research-grade and heavy: [BANMo](https://github.com/facebookresearch/banmo) (archived, has cat sequences), [3DAnimals / 3D-Fauna](https://github.com/3DAnimals/3DAnimals) (MIT), [AnimalAvatar](https://github.com/facebookresearch/AnimalAvatar), and SMAL via [SMALify](https://github.com/benjiebob/SMALify) (code MIT; shape family 0 is "Cat"; the [SMAL model is non-commercial](https://smal.is.tue.mpg.de/license.html)). None is a tonight task.

## Auto-rigging for quadrupeds

- **Blender Rigify "cat" metarig + automatic weights:** deterministic, fully local, no ML. The metarig exists at `rigify/metarigs/Animals/cat.py` in the [blender-addons](https://github.com/blender/blender-addons/tree/main/rigify/metarigs/Animals) mirror, next to horse, wolf, bird and shark. Fit it to the mesh by hand, then bind with Ctrl+P "With Automatic Weights". **Recommended first.**
- **[UniRig](https://github.com/VAST-AI-Research/UniRig)** (VAST, MIT): skeleton plus skinning prediction, "humans, animals, objects", at least 8 GB for generation (README). Weights are [.ckpt pickles](https://huggingface.co/VAST-AI/UniRig) from the official VAST org. No cat-specific evidence found.
- **[SkinTokens / TokenRig](https://github.com/VAST-AI-Research/SkinTokens)** (VAST, MIT, UniRig's successor): at least 14 GB (README). Its demo is `examples/giraffe.glb`, the only quadruped example seen. Weights are .ckpt.
- **Puppeteer / MagicArticulate** ([Seed3D](https://github.com/Seed3D/Puppeteer), Apache-2.0): .pth weights, heavy pins (torch 2.1.1, flash-attn 2.6.3, bpy). Quadruped evidence UNVERIFIED.
- **Anymate, RigAnything:** licence unclear (no licence file / NOASSERTION). Skip.
- **Mixamo:** humanoid-only and hosted. Out.
- **For the splat:** rig the mesh, then skin each Gaussian to its nearest mesh triangles. Custom, but straightforward.

## Unverified / open questions

- Real peak VRAM of TRELLIS multi-image and ReconViaGen with 4 to 8 views on our 16 GB budget. The first run must log `torch.cuda.max_memory_allocated`.
- Any model's behaviour on long fur or calico patterns: no evidence found anywhere. 12 papers were searched by the sweep agent, with zero "cat"/"dog" hits in their text.
- TripoSplat VRAM; Hunyuan3D-2 and TRELLIS runtimes on a 3090.
- Licence of `Stable-X/vggt-object-v0-1` (no tag).
- Whether Hunyuan3D-2 Paint treats the reference list positionally.
- The Hunyuan 2mv left/right convention for a cat.
