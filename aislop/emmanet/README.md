# emmanet

Boxes animals in images and video with three nested labels: **animal ⊃ cat ⊃ emma**
(Emma is the owner's cat). Every box gets the most specific label that fits.

- **Stage 1**: a YOLO detector (ultralytics, fine-tuned from COCO) with 2 classes, `0=animal` (non-cat) and `1=cat`.
- **Stage 2**: an identity head on cat crops (DINOv2 ViT via timm). It outputs a calibrated
  **emma score**. The score is graded on purpose: real Emma scores high, cats that look like Emma
  score fairly high but clearly lower, and cats that look nothing like her score low.
  A threshold stored in the checkpoint turns `cat` into `emma`.

Data lives in `data/` (gitignored) and code lives in `emmanet/` (Python) and `rust/` (Rust). The data from
the NVR and from the owner's photos stays on this machine. Identity training and all evaluation are Rust
(`rust/train-id`, `rust/eval`, see rust/README.md); `emmanet/identity.py` only loads and runs identity
checkpoints for infer.py, curate.py and the ONNX export. Detector training and its report are still Python
(`train_det.py`, `eval_det.py`).

## Environment

```sh
cd aislop/emmanet
nix develop            # python 3.14, torch 2.15 (CUDA 13.5), torchvision, ultralytics 8.4, timm, opencv, sklearn, ffmpeg
```
The flake pins the same nixpkgs rev as the system flake, so the CUDA builds come straight from
cache.nixos-cuda.org and nothing gets compiled. The shell puts `PYTHONPATH` on the project and keeps
all caches under `data/cache/` (ultralytics, HF/DINOv2, torch). It also turns off ultralytics' pip
auto-install. Weights download to `data/weights/`.

Nix only sees flake files that git tracks, so `flake.nix`/`flake.lock` must be committed or at
least `git add -N`'d. **Never run `nix develop path:.`**. That form copies the whole directory,
`data/` included, into the world-readable /nix/store.

## Pipeline

All commands run inside the dev shell from `aislop/emmanet`. `EMMANET_DATA=/other/root` points everything at a different data root.

```sh
# 0. check the fetchers' manifests (schema: python -m emmanet.labels schema)
python -m emmanet.labels validate --check-files

# 1. pseudo-label boxes on unboxed records (emma photos, NVR frames/clips, image-level public sets)
python -m emmanet.autolabel data/manifests/emma_pet.jsonl data/manifests/protect.jsonl
#    -> data/manifests/auto/<stem>.jsonl, contact sheets + summary.json in data/review/<stem>/
#    look at data/review/*/{ok_lowest_conf,multi_cat,no_animal,class_swap,uncertain}_*.jpg
#    fixes: write records with box_source="human" to data/manifests/human/*.jsonl (they override)

# 2. datasets (group-aware splits; data/datasets/splits.json keeps the test set held out across rebuilds)
python -m emmanet.build_dataset --name v1 [--lookalike-rules lookalikes.json]
#    -> data/datasets/v1/{det/data.yaml, id/crops.jsonl, manifests/{train,val,test}.jsonl, stats.json}

# 3. train the detector -> data/weights/det_v2.pt
python -m emmanet.train_det --data data/datasets/v1/det/data.yaml --name v1

# 4. detector report on the held-out split -> runs/det_eval/v1/report_test_640.{json,md}
python -m emmanet.eval_det --weights data/weights/det_v2.pt --name v1

# 5. use it: images, directories, videos -> annotated copies + detections.jsonl
python -m emmanet.infer some.jpg some_dir/ clip.mp4 --out runs/infer/x
```

Identity training and the identity / end-to-end evaluation run in the Rust dev shell of `rust/` (rust/README.md has
the recipe, the equivalence measurements and the gate):

```sh
cd rust
nix develop --accept-flake-config -c cargo build --release --workspace
B=./target/release C=../data/datasets/v2/id/crops.jsonl
# train (the plain v2b recipe) -> runs/id/NAME/, then patch the weights into a copy of the shipped graph
nix develop --accept-flake-config -c $B/train-id train --crops $C --name NAME --seed 0 --threads 12
nix develop --accept-flake-config -c $B/train-id export --run ../runs/id/NAME --name NAME   # -> data/onnx-candidates/NAME/
M=../data/onnx-candidates/NAME        # or ../data/onnx for the shipped models
# identity on the held-out crops: buckets, owner criteria, tags (+ --causal: evaluate.py's causal shortcut checks:
# pasted not-Emma cats, empty scenes, clean plate, grey / COCO background, crop pad, occlusion sweep)
nix develop --accept-flake-config -c $B/emmanet-eval id --split test --models $M --out ../runs/id/NAME/eval_test --causal
nix develop --accept-flake-config -c $B/emmanet-eval id --split test_v2_extra --models $M --out ../runs/id/NAME/eval_test_v2_extra
nix develop --accept-flake-config -c $B/emmanet-eval empty --split test --models $M   # empty home scenes, gate: max < 0.15
# end to end (detector + identity tiers on the test images)
nix develop --accept-flake-config -c $B/emmanet-eval e2e --split test --models $M --out ../runs/eval/NAME
```
The causal checks write numbers only (report_id.json `causal`, report_id.md, and causal_trace.json with every
scored crop: its source ids, the sha1 of its 224 px input and its score); the Python version's contact sheets,
clean-plate JPEGs, histograms and occlusion figure are not produced.

## Curation (dataset v1)

`emmanet/curate.py` turns the fetchers' raw manifests into `data/manifests/curated/*.jsonl`, the
input of dataset v1. Raw media and raw manifests are never changed; selections are manifests
(no image copies). Teacher detections (yolo11x @1024, the autolabel settings) and CLIP embeddings
are cached in `data/cache/curate/`, so a rule change re-runs in seconds. Review piles (records that
need a human look, never used for training) go to `data/manifests/curated_review/`, contact
sheets to `data/review/curate/`.

```sh
python -m emmanet.curate emma        # emma_pet photos
python -m emmanet.curate protect     # NVR frames
python -m emmanet.curate public      # COCO / Open Images / Oxford / Commons
python -m emmanet.curate lookalike   # CLIP: outdoor species check, coat tiers, near-dup links (needs open_clip)
python -m emmanet.build_dataset --name v1 --manifests data/manifests/curated/*.jsonl --max-per-group 0
#   -> data/datasets/v1/SUMMARY.md, contact sheets per bucket in data/review/v1/
```
Order matters: `lookalike` rewrites `curated/{emma_pet,public,protect}.jsonl` in place, so rerun it
after any of the first three. `open_clip` (nixpkgs `open-clip-torch`) is not in the dev shell yet;
add it to `flake.nix` or run that step with a python that has it.

What each step does:

Camera names, MACs, the timezone and the hand-made label corrections live in `data/site.json`
(gitignored; schema in `emmanet/local_site.py`), never in code.

- **emma**: drops the known junk (IMG_3842, IMG_7230, emma_pathetic.png, the two SSTV pictures
  PXL_20220207_004506563.png and _565.jpeg; _564.jpg is a real photo and stays). An image is
  `emma` only with exactly one confident cat box (conf >= 0.5, no second cat candidate >= 0.2, no
  other animal). A class swap (teacher says dog/teddy bear) is accepted when it is confident and alone.
  Multi-cat (mirrors, reflections, head+body fragments), no-cat and low-confidence photos go to
  the review pile. `meta.kitten` = PXL_2020-10..12 by filename (+ `KITTEN_EXTRA`, filled by eye).
- **protect**: events on one camera less than 10 min apart form one group (session), so
  near-identical clips never straddle splits. Busy cameras can be pre-thinned (`thin_fps`); all kept
  frames go through the teacher; near-duplicates inside a session (same box layout, IoU >= 0.7,
  and a similar 64x36 frame thumbnail) are dropped. The Emma camera + the indoor cameras confirmed by eye
  (`approved_indoor`) give
  `emma` when exactly one cat is found; the NVR's weak track box is the cross-check
  (`meta.nvr_agree`; a teacher miss where an NVR box exists -> review). Outdoor cameras are never emma:
  cats -> `cat`, other animals -> `animal`, nothing -> dropped. 40 varied Tapo quiet-time frames
  without any teacher detection (farthest-point sampling) are backgrounds. `meta.box_short`
  keeps the box short side; build_dataset's `--min-crop 48` keeps tiny cats out of identity training
  and leaves them in the detector.
- **public**: Open Images records with depiction/group_of boxes or a review note are dropped (as are
  all public records with review notes). Open Images and Oxford images where the teacher finds an
  animal (conf >= 0.5) that no ground-truth box covers are dropped (non-exhaustive labels). All cat
  images are kept; non-cat images are water-filled per super-group (birds, dogs, arthropods, marine,
  cattle, every other class alone) and then per class to hit `--det-target` images in total,
  exhaustive COCO images first. Commons cats are boxed by the teacher.
- **lookalike**: CLIP ViT-H-14 (DFN-5B). (1) Outdoor NVR boxes are checked for species (the
  teacher calls raccoons, squirrels, birds and cat-shaped objects "cat"):
  not-an-animal boxes are removed, other species become `animal`, unsure ones are flagged
  `species_uncertain` (kept out of det and id). (2) Every non-Emma cat box gets a zero-shot coat
  label, a long-hair probability and its similarity to the adult-Emma prototype, then a tier in
  `meta.box_tier` (per box) and `meta.lookalike_tier` / `lookalike` (per record): **strong** =
  calico/dilute calico with lots of white, P >= 0.8 and Emma-similarity z >= 0.75; **near** = weaker
  calico-ish, cream-and-white or grey-tabby-and-white long-hairs, torbie-and-white; **other** = the rest.
  `box_clip.different` marks cats whose coat is confidently un-Emma-like (black, tuxedo, orange,
  pointed...). (3) Crops with CLIP cosine >= 0.95 in different records get a shared `meta.near_dup`
  so build_dataset puts them in one split. (4) Outdoor NVR cats are grouped per coat
  (`protect:outdoor_cat:<black|grey|tuxedo|other>`) so one outdoor cat stays in one split.
- **build_dataset** stratifies splits by `meta.stratum` (emma adult/kitten, Tapo, indoor day/IR,
  look-alike tiers, ...); strata with < 60 groups use 0.6/0.2/0.2 so the small ones reach test.
  Crop rows carry `lookalike_tier`, `different`, `kitten`, `ir`, `camera`, `stratum` and
  `short_side` so evaluation can report adult vs kitten, Tapo, IR and the look-alike tiers separately.

## Dataset v2

v2 = v1 + hard negatives + fixed labels + more Emma + more and better not-Emma cats. **The v1 test split stays
frozen**: every v1 record keeps its v1 split, and new groups only go to train/val or to a separate held-out pool,
`test_v2_extra` (newly fetched Open Images cats only). Inputs live in `data/manifests/v2/` (new raw records)
and `data/manifests/curated_v2/`. v1's `curated/` is untouched, so v1 still rebuilds as before. The sheets for every step
are in `data/review/v2/curation/`, and SUMMARY + decisions are in `data/datasets/v2/SUMMARY.md` (the hand-written part is
`NOTES.md`, which build_dataset appends).

```sh
# Open Images metadata, streamed and filtered (no full CSVs on disk), into data/raw/public/openimages/meta/:
#   v2-imagelabels-filtered.csv   oidv7 {train,val,test} human image labels for the cat/toy/figurine/animal mids
#                                  (curl .../v7/oidv7-<s>-annotations-human-imagelabels.csv | grep -F -f v2_mids.txt)
#   v2-cat-train-images-meta.csv  oidv6-train-images-with-labels-with-rotation.csv rows of the Cat-positive train ids
#                                  (the S3 mirror only has the boxable train subset; other images come as Flickr 300K thumbnails)
python -m emmanet.curate fetch2      # network: COCO teddy/no-animal pool, OI toys/figurines, OI image-level cats
python -m emmanet.curate bear2       # CLIP P(depiction) on every OI animal box (Bear audit)
python -m emmanet.curate audit2      # det_v1 + id_v2b over every v1 emma box -> flag sheets (fixes: LABEL_FIXES)
python -m emmanet.curate promote2    # review piles -> emma (det_v1 box, provenance label), train/val only
python -m emmanet.curate neg2        # hard negatives (det_v1 mining + CLIP real-animal check)
python -m emmanet.curate cats2       # teacher boxes + CLIP photo check on the new OI cats
python -m emmanet.curate assemble2   # curated_v2/ + human/v2_label_fixes.jsonl (applies DEP_*/PROMOTE_REJECT decisions)
python -m emmanet.curate lookalike2  # tiers over the whole cat pool, v1 z-normalisation, fluffy_light, test_v2_extra
python -m emmanet.build_dataset --name v2 --max-per-group 0 --freeze-from data/datasets/v1 --workers 8 \
  --manifests data/manifests/curated_v2/{emma_pet,protect,public,hardneg,emma_promoted_final}.jsonl \
              data/manifests/human/outdoor_cat_sessions.jsonl data/manifests/human/v2_label_fixes.jsonl
```

- All steps cache their model outputs (teacher/det_v1/CLIP/id_v2b) in `data/cache/curate/`, so a rerun takes minutes.
  Decisions taken by eye are constants in curate.py: `LABEL_FIXES`, `PROMOTE_REJECT`, `DEP_BEAR_TOP`/`DEP_P_OTHER`/`DEP_KEEP`/`DEP_PICKED`.
- `--freeze-from`: v1 records keep their split by path. Duplicate links (sha1/dhash/CLIP near_dup) never join groups
  across frozen splits. A new record that lands in a frozen test group is dropped. New groups fill train:val 8:1 per stratum.
  splits.json only gains keys (asserted).
- `test_v2_extra`: records carry `meta.holdout`; they appear in `manifests/test_v2_extra.jsonl`, `det/images/test_v2_extra`
  and in crops.jsonl with `split: "test_v2_extra"`. Identity training ignores them. Score them with
  `emmanet-eval id --split test_v2_extra ...` (rust/eval; the split's not-Emma crops are compared with the test Emma crops).
- New crops.jsonl fields: `lookalike_tier_v1` (v1 tier of the same crop, for like-for-like v1/v2 buckets), `fluffy_light`
  (white / cream / grey long-hair confuser tag), `mono_p` (CLIP P greyscale/IR), `promoted`, `v2_new`.

## ONNX export (for the Rust live service)

The per-event inference path of `aislop/emma_reaction` runs these models through ONNX Runtime. Training and
curation stay here. Everything below runs in the `onnx` dev shell (the default shell plus onnx, onnxruntime
with the CUDA EP, onnxscript and onnxslim, all from the binary cache). The default shell, which the live debug feed
uses, is unchanged.

```sh
nix develop --accept-flake-config .#onnx
python -m emmanet.export_onnx              # det + id + sam -> data/onnx/*.onnx + export_info.json (CPU, ~1 min)
python -m emmanet.make_fixtures            # python goldens -> data/onnx/fixtures/ (GPU, ~1 min)
python -m emmanet.export_onnx verify       # ONNX vs torch on the fixtures -> data/onnx/verify_report.json
python -m emmanet.onnx_ref check           # onnxruntime-only pipeline vs infer.py -> fixtures/ref_report_cuda.json
python -m emmanet.onnx_ref bench           # warm per-stage timings on the GPU
python -m emmanet.export_onnx det16        # optional FP16 detector (det_v2_fp16.onnx), closer to infer.py's FP16 boxes
python -m emmanet.onnx_ref check --no-tf32 --det-onnx det_v2_fp16.onnx   # variants
```

- `data/onnx/spec.json` is the contract between the two sides. It is written by hand from infer.py and the
  ultralytics 8.4.51 sources, and it has a `spec_version` and `changelog`. It holds the letterbox rules,
  NMS, the crop rule, the thresholds, SAM pre/post-processing, the tracker and the drawing.
- `emmanet/onnx_ref.py` is the executable version of the spec. It uses numpy, OpenCV, Pillow and onnxruntime
  only (no torch, no ultralytics, no other emmanet module).
- The graphs are traced with `torch.onnx.export(dynamo=False)`, opset 17, from the same modules infer.py runs.
  No third-party exporter is involved. There are two SAM workarounds in export_onnx.py. First, Hiera's
  positional embedding is baked in as a constant. Traced, it gave NaN on CPU and garbage on CUDA. Second, the
  prompt encoder's boolean in-place writes are rewritten with `torch.where`. The rewrite is checked equal to the
  original.
- infer.py runs the detector in FP16 and the identity model under bf16 autocast. The ONNX graphs are FP32, so
  scores differ from the python ones by up to about 0.01. verify_report.json and ref_report_*.json have the numbers.
- ONNX Runtime's CUDA EP uses TF32 by default. `use_tf32=0` brings the SAM encoder within about 3e-4 of torch fp32.

## Notes

- **Manifest contract.** `emmanet/labels.py` defines it. Each line has `path`, `source`, `label`
  (emma|cat|animal|background) and optionally `boxes`, `group`, `kind`, `lookalike`, `breed`, `coat`, `split`.
  `group` must tie near-duplicates together (event, clip, album, burst), because a group never
  straddles splits. Groups that share a `sha1`/`meta.dhash` are merged automatically.
- **Autolabel.** The teacher is COCO `yolo11x` at 1024 px. Fragment boxes (a head box inside a body
  box) are suppressed. An emma image with exactly one cat gets an `emma` box. Several cats become
  `multi_cat`: those images still train the detector but give no identity crops. Records whose
  review flags are in `--det-exclude` / `--id-exclude` stay out of the matching dataset.
- **Identity crops.** `emma` crops come only from `emma` boxes. `other_cat` crops come only from
  images labelled `cat`, meaning Emma is known to be absent. So any source that might show other
  cats (outdoor NVR cameras, for example) must not label frames `emma` unless Emma is the only cat in them.
- **Look-alikes.** A cat counts as a look-alike when its record has `lookalike: true`, or when it
  matches `--lookalike-rules` (JSON `{"breeds": [...], "coats": [...], "coat_substrings": [...]}`).
  Look-alikes are oversampled and trained toward a mid-high target score (strong 0.65, near 0.40 in
  the recipe of rust/train-id). Other non-Emma cats get soft targets that rise with how Emma-like the
  pretrained backbone finds them, so training never pushes look-alikes to 0 %.
- **Detector size.** `train_det` defaults to yolo11m at 640 px, batch 32, with AMP. For small cats in
  wide NVR frames use `--imgsz 960 --batch 16`.
- **Video in infer.** A small IoU tracker smooths the emma decision over each track's last
  `--smooth` frames.
