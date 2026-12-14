# What the footage holds (data curation, 2026-12-14)

Curated inputs live in `data/sets/` (gitignored): `foodcam/`, `photos/`, `hero/`, `review/` (contact sheets). Recipes are in `curate/`
(`stage_a.py` masks + metrics + features, `stage_b.py`/`facing.py` head-side classifier, `decode_best.py` 24 fps re-decode,
`export_set.py`, `hero.py`, `review_sheets.py`). All ran in emmanet's `sam3` dev shell under the memory scope and the GPU lock.

## Food camera: 484 frames from 119 clips

Picked from the 1,682 boxed 2 fps frames plus 606 frames re-decoded at 24 fps around walking/standing moments (the 2 sharpest
frames per ±0.25 s window, box re-detected with yolo11x). 170 of the final frames are re-decoded ones. Gates: mask long side ≥ 450 px
(median in set 988 px), < 5 % blown pixels on the cat, sharpness ≥ 1200 (≥ 700 for walking/standing), near-duplicates within a
clip removed (DINOv2 cosine > 0.93), at most 4 per clip × view × posture. 121 are clipped by the frame edge (flagged).
Lighting: 353 warm lamp, 131 daylight (rule: hour 19–06 lamp, 11–16 daylight, 07–10 by frame R/B ratio).

View = which side of her the camera sees ("left" = her left flank faces the camera). Rows are hand-checked labels.

| posture \ view | front | front-left | left | rear-left | rear | rear-right | right | front-right | total |
|---|---|---|---|---|---|---|---|---|---|
| loaf-eating | · | 47 | 55 | 3 | · | 1 | 13 | 28 | 147 |
| crouch-drinking | · | 36 | 6 | 10 | · | 6 | 17 | 3 | 78 |
| sitting | 6 | 36 | 2 | 3 | · | · | 8 | 7 | 62 |
| standing | 12 | 13 | 12 | 13 | · | 3 | 4 | 8 | 65 |
| walking | 17 | 12 | 23 | 24 | 20 | 7 | 20 | 9 | 132 |
| **total** | 35 | 144 | 98 | 53 | 20 | 17 | 62 | 55 | 484 |

- **Missing:** rear loaf / rear crouch (she always faces the bowls, which sit between her and the camera or the wall), rear sitting,
  digging (none found in the 2 fps frames I reviewed), any view from above or below. **Weak:** rear-right of everything (17), front loaf (0; front
  views exist only for walking/standing/sitting), right-side loaf (13, one session per side mostly), sitting left/rear.
- Walking frames are the softest (motion blur at 1.7 Mbps); the 24 fps re-decode gained a median 1.2× (top quartile ≥ 1.6×) in sharpness.
- Many standing frames have the head down at a bowl; head-up standing views are few.

## Photos: 225 of 790 kept

From the 580 adult single-cat records in `curated_v2/emma_pet.jsonl` (kittens and multi-cat/no-cat review piles excluded), every cut-out was
looked at; rejected: face/head close-ups, partial bodies, colour-cast lighting (purple/blue/red), soft images, two burst near-duplicates.
Image long side 1000–1778 px (median 1333); 48 clipped by the photo edge (flagged). Extra view bins: `top`, `belly`.

| posture \ view | front | front-left | left | rear-left | rear | rear-right | right | front-right | top | belly | total |
|---|---|---|---|---|---|---|---|---|---|---|---|
| loaf | 2 | 2 | · | · | · | · | 1 | 7 | · | · | 12 |
| lying-sphinx | 1 | 20 | 5 | · | · | · | 5 | 11 | · | · | 42 |
| lying-side | 1 | 3 | 15 | · | · | · | 16 | 1 | · | · | 36 |
| lying-curled | · | 1 | 7 | · | · | · | 4 | · | 8 | · | 20 |
| lying-belly-up | · | · | · | · | · | · | · | · | 1 | 24 | 25 |
| sitting-upright | 15 | 10 | · | 4 | 3 | 1 | 3 | 9 | · | · | 45 |
| sitting | · | 2 | · | · | · | · | 1 | 1 | · | · | 4 |
| standing | 7 | 5 | 1 | · | · | · | 2 | 5 | · | · | 20 |
| walking | 4 | 7 | 2 | · | · | · | 5 | · | · | · | 18 |
| stretching | 1 | · | · | · | · | · | 1 | · | · | · | 2 |
| other | 1 | · | · | · | · | · | · | · | · | · | 1 |
| **total** | 32 | 50 | 30 | 4 | 3 | 1 | 38 | 34 | 9 | 24 | 225 |

- The gallery is dominated by lying poses and close-ups; it fills the food camera's gaps for **front loaf/sphinx, upright sitting from the
  front, and a few rear sitting views**, but has almost no rear-diagonal or rear views of a standing cat and no rear loaf either.
- Lighting, lens and season vary per photo; coat looks warmer and brighter than in the food camera.

## Labels: how and how right

Proposals came from DINOv2 k-means clusters (36, named by eye) for posture/axis plus a head-side classifier (antisymmetric left-minus-right DINOv2
patch features, flip-augmented logistic regression, 94–100 % on held-out seed clusters). **The proposals were poor: 38 % of views and 43 % of
postures had to be changed** on the first pass (590 frames reviewed one by one on contact sheets; drinking vs eating and standing vs crouch
were the main misses). DINOv2 global features are almost mirror-invariant (every cluster's mirror was itself), so left/right cannot come
from clustering. A second pass over the per-view sheets found **17 / 484 (3.5 %) clear residual errors in the food camera** and **6 / 227
(2.6 %) in the photos**; all fixed. Both passes were mine, so this is not an independent check. Adjacent-bin calls (front-left vs left, front
vs front-left on a sitting cat, crouch vs standing while drinking) are judgement calls; I would expect roughly one in ten to be argued
into the neighbouring bin by a second reader.

## Masks

SAM 3.1 (`sam3.1_multiplex.pt` through ultralytics 8.4.148), box prompt on the box crop padded 15 %, so the cat fills the 1008 px input;
~0.5 s per frame, 2.4 GB VRAM. Post-processing: keep components ≥ 5 % of the largest (drops kibble stuck to her mouth), fill holes. Edges are
binary and smooth: wispy fur tips and the fluffy tail outline are slightly under-segmented (the silhouette is a bit "trimmed"), the tail itself
is reliably included. Seen failures: a paw cut off where it overlaps a same-coloured tile, bowl rim included when her head is in the bowl,
1 photo with no mask. emmanet's own comparison (`runs/sam_cmp.log`) has SAM 2.1-base vs 3.1 at IoU 0.97–0.99 on colour frames; I did
not use the Rust SAM 2.1 runtime. For splatting, feathering or a matting pass on the fur edge is still worth doing.

## Hero sets (1024², same mask height within a set, centred)

- standing/walking: all 8 views, all warm-lamp food camera. Weak: front-left, left and front-right have her head down sniffing; rear is small
  and slightly soft; rear-left/rear/rear-right are walking-away poses (tail down).
- loaf: 7 of 8. **rear is missing** (none anywhere). front is a gallery photo (different light, 1.15× upscale). rear-left and rear-right are
  crouched at the water bowl (more upright than a loaf), right is a crouched eat with legs showing.

## Other indoor cameras (not processed)

The same manifest has 1,393 Emma frames on Front Entry (554 clips, 42 days, 187 IR), 232 on Kitchen Entry (42 clips, 13 IR) and 78 on the
G4 Instant (13 clips, 28 IR), 2688×1512, sampled from ~970 clips. She is small: box long side median ~230–250 px (p10 ~140–170, p90
~290–320), short side ~140–180 px, i.e. about a quarter of the food camera's linear size. The cameras sit near the ceiling and look steeply
down, so they **do** add what the food camera lacks: her back/top, both flanks including plenty of her right side, and rear views of her
walking, but at low resolution with heavy compression noise, motion blur and monochrome IR at night. Good for coarse shape/pose
priors or a top-view silhouette, not for texture. The 22 cat-bed clips in `emmanet/runs/catbed_ir_review/clips` were not examined.
