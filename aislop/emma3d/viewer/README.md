# viewer - offline rigged mesh and Gaussian splat viewer

Loads standard 3DGS .ply files directly (no conversion needed), one or several with a model switcher. Everything runs from local files; no CDN, works with the network unplugged.

## Use
```sh
viewer/serve                            # latest available rigged Emma manifest
viewer/fetch-vendor                      # once, needs network: pulls the pinned engine into data/viewer-vendor/ (gitignored)
viewer/serve data/out/final/emma.ply     # one file; prints http://127.0.0.1:8765/viewer/index.html?src=...&up=-y
viewer/serve data/out/final              # several: uses final/models.json if present, else every .ply in the directory, sorted
viewer/serve data/out/final/models.json  # or name a manifest explicitly
```
Manifest: `[{"label": "fur", "file": "fur.ply", "note": "one-line description"}, ...]` (`file` relative to the manifest, or /data/...).
Switcher: buttons under the toolbar (hidden for a single file) plus the note line; keys left/right arrows or 1-9. Models load lazily
when selected (spinner at bottom left), the previous one is unloaded after the new one is in; camera, background, auto-rotate stay.
The first model fixes the centre and framing for all, so variants in one pose frame line up exactly. `?m=N` picks the start model.

Binds 127.0.0.1 only; serves only `viewer/` and `data/`; the .ply must be inside the project. `--port N`, `--up=-y|y|z|-z` (note the `=`).
Controls: left-drag orbit, right-drag / shift-drag pan, wheel zoom; touch: one finger orbit, two fingers pinch-zoom + pan.
Default view: az 90 (her side), 30 degrees above horizontal. Buttons: dark/light background, auto-rotate, reset view. URL params: `src | manifest, m, up, az, el, dist, spin=1, light=1`.

Orientation: files written by TRELLIS/our `emma3d.refine.splat.save_ply` are y-down (memory z-up = -y_file), as are
COLMAP-style 3DGS files, so the default is `up=-y` (a 180 deg roll). The model is centred on its bounding box and framed
at 2.6 x its half-diagonal. Colours: GAMMA_SRGB output, no tone mapping (matches gsplat renders). SH degree 1-3 (`f_rest_*`) is rendered by the engine: view-dependent colour, checked with keyframes_sh.ply against a copy with f_rest stripped.

## Rigged mesh (.glb)
With no arguments, `viewer/serve` loads the first available rigged manifest, starting with
`data/out/asset_v7/final/models.json`, followed by v6, v5 and v4. The v7 picker includes the
older models. Append `&clip=walk` to the printed URL to override the manifest's initial clip.
A missing clip selects `rest`.

Emma v7 starts in `idle`. Choose `walk` for two in-place strides. The exported `stride`
and `crossing` clips travel 334 mm and 668 mm respectively. The viewer keeps the cat in
frame and moves the ground lines to match. Paw shadows are approximate. Use the Blender file
at `data/out/asset_v7/final/emma_v7.blend` to see the full coat. Choose v6 for legacy poses.

`viewer/serve data/out/asset/emma_rigged.glb` (or a .glb in a manifest, mixed freely with .ply; the switcher works across both). Loaded by the
same engine (container asset, skinned mesh, textures). glTF is y-up, so `--up` is ignored for it. Default camera: three-quarter front
(az −53 for v7, 54 for older rigs, elevation 10 degrees). Lighting: ambient 0.59 + one 0.6 directional key that follows the camera (sRGB, no tone mapping).
A button row lists the clips by name plus `rest` (bind pose); each clip loops (single-frame clips are just a pose). Switching model keeps the camera
(distance rescales between splats and mesh). Proof: `node viewer/shoot.mjs <glb> <outdir>` (env `CLIPS=rest,stand,alert`, `FRONT_AZ=0`) -> `data/out/viewer-test/glb/`.

## Library
PlayCanvas engine (GSplat renderer, WebGL2) **2.24.4**, MIT licence, https://github.com/playcanvas/engine ,
npm `playcanvas@2.24.4`; vendored file `build/playcanvas.min.mjs` (2.9 MB, so not in git: `fetch-vendor` places it and
LICENSE.playcanvas in `data/viewer-vendor/`). Chosen over mkkellogg/GaussianSplats3D (last release Jan 2025, unmaintained).
The orbit/pan/zoom controls are our own ~30 lines in `viewer.js`; rendering and sorting are the engine's.

## Proof
`node viewer/shoot.mjs <ply> <outdir>` starts the server, drives headless chromium (software GL, SwiftShader) via
puppeteer-core borrowed from `projects/emma-wrap/node_modules`, and saves front/right/back/top-left PNGs.
Switcher proof: `node viewer/shoot.mjs <dir|models.json> <outdir>` clicks through the picker and shoots each model from side and rear (`data/out/viewer-test/switcher/`).
Results: `data/out/viewer-test/` (refined.ply) and `data/out/viewer-test/gen/` (a TRELLIS splat).
