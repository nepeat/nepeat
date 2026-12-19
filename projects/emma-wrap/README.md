# emma on the 2021 model 3

[import the wrap](Emma%202021.png) · [nine-view proof](views/proof.png)

The wrap uses 179 different photos of emma. The 77 main portraits overlap across the car, with 102 smaller cutouts filling the roof rails, mirrors, rocker panels and gaps near panel edges. Each photo appears once. The PNG fits the classic Model 3, including 2021. In the Tesla mobile app, open **Creations → Wrap → Upload** and choose `Emma 2021.png`. On USB, put the PNG inside `Wraps/`. Select it in **Toybox → Paint Shop → Wraps**. [Tesla’s import instructions](https://github.com/teslamotors/custom-wraps)

## render a wrap

From this directory, with Node 22+ and Chromium on the path, run the following. Set `CHROMIUM` to the browser executable if needed.

```sh
npm ci
npm run render
npm run render -- /path/to/another-wrap.png /path/to/previews
```

The renderer downloads and checksums the classic Model 3 mesh and the official template on first use. Later renders use the local cache. It applies the supplied PNG to the body's second UV channel and writes nine PNGs plus a labeled proof sheet. The rear preview shows the exposed trunk recess without a license plate. Wheels are drawn at the model's four wheel mounts. Lighting, glass and wheel covers approximate the in-car display. [Classic model and UV source](https://github.com/ArtyomPrisyazhnyy/Tesla-3D-Wrap/tree/b158e541f9393662c856ea98fced2153edb5c863/public/models/Model3_High) · [Tesla template](https://github.com/teslamotors/custom-wraps/tree/86c7d31454caf0f20af6f6af105f577643f13bce/model3)

## move a portrait

`layout.json` lists portraits in back-to-front stacking order and specifies each eye midpoint and pupil spacing in vehicle-space metres. Each `tilt` rotates the portrait clockwise in degrees about its eye midpoint. Optional `tongue` coordinates are fractions of the original cutout width and height. Move an entry later to bring its fur in front of a neighbor. For doors, `center` runs along the car, positive toward the nose, and `eye_line` is height. For the trunk face, `center` runs across the car, positive toward the passenger side. For the hood and trunk lid, `eye_line` is a longitudinal coordinate, positive toward the nose. The nose and rear bumper use height for `eye_line`. `selection.json` records each portrait's source, crop and facial landmarks. `details.json` places the smaller cutouts by eye midpoint (x, y) and eye span in template pixels, with rotation in degrees. The bake rejects duplicate source photos. The shipping portraits in `portraits/` are enough to rebuild the wrap.

```sh
EXPORT_SURFACE=1 npm run render
wrap_python="$(nix build --no-link --print-out-paths ../../aislop/emmanet#python)/bin/python"
"$wrap_python" bake.py
npm run render
```

The bake follows the surface of each panel and carries its silhouette up to the edge of Tesla’s template. The renderer raycasts both pupils and the nose for every main portrait, checks marked tongues and records their UV coordinates in `work/alignment.json`. After rendering, run `"$wrap_python" bake.py --measure work/alignment.json` to write `work/overlap.json`. It reports how much each silhouette overlaps other cutouts and how much of each facial landmark remains visible after all layers are applied. `work/detail-coverage.json` counts the visible pixels of each smaller cutout at half opacity or above.

## find more emma expressions

Run the scanner from the existing emmanet checkout. Its data directory holds the gallery mirror, indoor Protect archive and local model weights. The optional `--clips` input accepts additional **plain** reaction recordings and samples them at two frames per second. Use the same work directory to resume an interrupted scan. Use a fresh work directory when replacing models or input files.

```sh
cd ../../aislop/emmanet
nix develop --command python ../../projects/emma-wrap/candidates.py \
  --data data --work ../../projects/emma-wrap/work --batch 6 \
  --clips runs/catbed_ir_review/clips/*.mp4
cd ../../projects/emma-wrap
for source in emma_pet protect; do
  "$wrap_python" shortlist.py --work work --source "$source"
done
"$wrap_python" shortlist.py --work work --source reaction --book
```

The scan uses the detector, identity model, crop rule and threshold identified by the reaction model spec. The filterable index is `work/candidates.csv`. Each accepted detection has a JPEG in `work/crops/` and an entry in `work/samples.jsonl` with its source, bounding box, detector score and identity score. The PDF in `work/face-review.pdf` and contact sheets in `work/review/` use OpenCV's frontal-cat-face proposals, interleave camera events, and suppress near-duplicate faces. The full crop collection retains profiles, sleeping poses and adjacent video frames.

For new artwork, mark a normalized head box on a chosen crop, then mark `eyes` and `nose` relative to that box in `selection.json`. `prepare.py` uses the emma reaction SAM masks and selects a matte containing both eyes. The surrounding room stays out of the chosen portraits.

```sh
"$wrap_python" prepare.py --data ../../aislop/emmanet/data \
  --runtime ../../aislop/emma_reaction/result/bin/emmanet-rt
"$wrap_python" bake.py
npm run render
```

[Emma’s public gallery](https://emma.pet/) · [emmanet](../../aislop/emmanet) · [emma reaction](../../aislop/emma_reaction)
