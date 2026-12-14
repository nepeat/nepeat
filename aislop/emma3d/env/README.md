# emma3d GPU environment

An FHS container (nix `buildFHSEnv`/bubblewrap) per CUDA toolkit version, hosting per-repo **uv**
virtualenvs with upstream torch wheels. The container gives NixOS a normal `/lib64/ld-linux`, `/usr/lib`
and ldconfig cache, so uv's own CPython builds, manylinux wheels and pip-shipped binaries (ninja, cmake)
just work; nix supplies nvcc + headers, a gcc that nvcc accepts, build tools and common libs.
No nix-ld, no system changes. nixpkgs is pinned to the same rev as `aislop/emmanet`.

## Use

```sh
env/run <venv> <cmd...>        # e.g. env/run base python env/smoke.py   (any cwd; cwd is kept)
env/run - <cmd...>             # no venv (EMMA3D_CUDA=cu126 env/run - nvcc --version)
env/run --new <name> [py] [cuda]   # make data/venvs/<name>; defaults 3.11 cu128
```
Heavy jobs: wrap the whole thing, e.g.
`XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -p MemoryMax=10G -p MemorySwapMax=0 -- flock data/gpu.lock env/run base python train.py`.

`env/run` builds the container on first use / after any edit of flake.nix or flake.lock (gcroot in
`data/gcroots/`, ~5 s), scrubs host PYTHONPATH/LD_LIBRARY_PATH/CC/PATH leaks, then inside sets:
`CUDA_HOME` (nix toolkit, has `lib64 -> lib`), `CC=gcc CXX=g++`, `LD_LIBRARY_PATH=/run/opengl-driver/lib`
(driver only), `TORCH_CUDA_ARCH_LIST=8.6`, `MAX_JOBS=4`, and HF_HOME / TORCH_HOME / TORCH_EXTENSIONS_DIR /
UV_CACHE_DIR / UV_PYTHON_INSTALL_DIR / PIP_CACHE_DIR / XDG_CACHE_HOME under `data/cache/`. Override any of
those by exporting them before `env/run`.
Interactive: `nix develop --accept-flake-config ./env#cu128` (an FHS bash; never `path:.`). Inside it no
venv is active and your host PATH is appended (a host `python3` may show through): `source data/venvs/<name>/bin/activate`.
`nix develop -c` / piped stdin do not enter the container; use `env/run` for anything scripted.

## Shells (CUDA toolkit / host gcc)

| shell | nvcc | gcc | use with torch wheels |
|---|---|---|---|
| cu126 | 12.6 | 13 | cu121, cu124, cu126 (minor mismatch only warns) |
| cu128 | 12.8 | 14 | cu128 (default; base venv) |
| cu129 | 12.9 | 14 | cu129 |
| cu130 | 13.0 | 15 | cu130 and later 13.x |

All four verified 2026-12-13: plain `nvcc` and a CMake `find_package(CUDAToolkit)` project build and run
an sm_86 kernel. nvcc must match torch's CUDA **major**. There is no CUDA 11 shell: this nixpkgs dropped CUDA 11.8–12.5.
For a repo pinned to `+cu118`, use the same torch version's cu121 wheel (torch >= 2.1) in the cu126 shell.
Python: whatever uv can download (3.10 and 3.11 tested; 3.12/3.13 should work, untested); it is fetched to `data/cache/uv-python`.

## New research venv

```sh
env/run --new foo 3.10 cu126
env/run foo uv pip install torch==2.1.2 torchvision==0.16.2 --index-url https://download.pytorch.org/whl/cu121
env/run foo uv pip install 'setuptools<70' wheel ninja      # see pitfalls
cd data/src/foo && MAX_JOBS=4 env/run foo uv pip install --no-build-isolation -e .   # CUDA extensions
env/run foo python /home/erin/nepeat/aislop/emma3d/env/smoke.py gpu ext     # proves torch + nvcc
```
(Exactly this — python 3.10, torch 2.1.2+cu121, cu126 shell — passed `gpu ext` on 2026-12-13.)
```sh
```
`env/run foo pip ...` also works (venvs are seeded with pip).

## base venv (data/venvs/base, python 3.11, cu128)

torch 2.8.0+cu128, torchvision 0.23.0, gsplat 1.5.3 and nvdiffrast 0.4.0 built from source
(data/src, see below), numpy 2.4, opencv-python-headless 5.1, pillow, trimesh, open3d 0.20, imageio[ffmpeg],
plyfile, scipy, tqdm, huggingface_hub, safetensors, einops, kornia, ninja, jaxtyping, rich, cmake.
`env/run base python env/smoke.py` checks it all.

| source | repo | commit | licence |
|---|---|---|---|
| data/src/gsplat | github.com/nerfstudio-project/gsplat, tag v1.5.3 (+ glm submodule 33b4a62) | 937e29912570c372bed6747a5c9bf85fed877bae | Apache-2.0 |
| data/src/nvdiffrast | github.com/NVlabs/nvdiffrast, tag v0.4.0 | 253ac4fcea7de5f396371124af597e6cc957bfae | NVIDIA Source Code License (non-commercial) |

Rebuild either: `cd data/src/gsplat && MAX_JOBS=4 env/run base uv pip install --no-build-isolation --no-deps .`

## Blender (env/blender)

`env/blender <script.py> [--] [args]` runs `blender -b --factory-startup --python <script>` from any cwd (exit code 1 on a
Python error; args after `--` in sys.argv; PYTHONPATH = project root, so `import emma3d` works). Blender 5.2.3 LTS,
Python 3.13, numpy 2.5 + scipy 1.18; from nixpkgs (flake `#blender`, CUDA build from cache.nixos-cuda.org, no compile),
not inside the FHS container. More modules: add nixpkgs python3.13 packages to `withPackages` in flake.nix (anything
torch-like stays in a venv; exchange files instead). `env/blender --cycles-devices` lists devices.
Checked 2026-12-14 (`env/blender env/blender_smoke.py -- --device OPTIX|CUDA|CPU [--eevee]`): Cycles sees the 3090
as CUDA and OPTIX; EEVEE renders headless (first run ~30 s of shader compiles, then ~2 s). Sphere + 200k hair-curve
strands, 128 spp, 1024 px: CUDA 11 s, OptiX 18 s, CPU (32 threads) 71 s. GPU renders under `flock data/gpu.lock`.
Caches/user resources go to data/cache/{blender,xdg}. Pitfall: `bpy.ops.wm.read_factory_settings` frees
`bpy.context.preferences`; re-fetch the Cycles prefs after it (a stale reference segfaults).

## Pitfalls hit

- CUDA extension builds use ~2–2.5 GB RAM per nvcc job: nvdiffrast with MAX_JOBS=6 was OOM-killed in a
  10G scope; MAX_JOBS=2 peaked at 4G. Default is now 4. Scale MAX_JOBS to the scope's MemoryMax.
- Always `--no-build-isolation` for torch extensions (else pip builds against a fresh CPU torch).
- Old torch (<= 2.3) `cpp_extension` imports `pkg_resources`, gone from current setuptools: install
  `setuptools<70` in such venvs.
- open3d needs libusb/libudev/libidn2 at import; they are in the container now. If a wheel says
  `libFOO.so: cannot open shared object`, add the nixpkgs lib to `targetPkgs` in flake.nix (env/run rebuilds).
- nvdiffrast 0.4.0 removed the OpenGL backend; `RasterizeGLContext` is a deprecated alias of the CUDA
  rasteriser. Repos that need real GL/EGL nvdiffrast must pin <= 0.3.x (EGL headers/libglvnd are present, untested).
- nixpkgs' nvcc.profile only points at the cuda_nvcc store path, so bare nvcc/CMake could not find
  `cuda_runtime.h`; CUDA_HOME now carries a real nvcc whose profile adds CUDA_HOME/include and /lib.
- `CUDA_HOME/lib` is deliberately not on LD_LIBRARY_PATH (torch must load its own pip CUDA libs).
  A non-torch binary that needs toolkit libs at runtime: `LD_LIBRARY_PATH=$CUDA_HOME/lib:$LD_LIBRARY_PATH`.
- The repo-root .gitignore ignores `env/`; `aislop/emma3d/.gitignore` re-includes it. New files here need
  `git add -N` before nix sees them.

## Containers (checked 2026-12-13)

Rootless podman reaches the GPU as-is via CDI (`/var/run/cdi/nvidia-container-toolkit.json`):
`podman run --rm --device nvidia.com/gpu=all docker.io/library/ubuntu:24.04 nvidia-smi -L` lists the 3090.
`docker` is podman's docker CLI shim (no dockerd); use podman.
