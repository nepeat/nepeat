# emmanet/rust: identity training in Rust (tch / libtorch), ONNX patching, evaluation

The identity model (DINOv2 ViT-B/14 + Emma prototype head) is trained in Rust by `train-id`, written
into a copy of the shipped ONNX graph and scored through the Rust runtime (emmanet-rt), with no
Python in the loop. Measured on this machine (RTX 3090) on 2026-11-28 while a YOLO training run and
an evaluation agent shared the GPU (95-100 % utilisation the whole time): all speeds are relative,
Rust and PyTorch were run back to back.

## Layout

| path | what |
|---|---|
| `flake.nix` | one dev shell: cargo/rustc, libtorch 2.15 (nixpkgs' CUDA torch), libjpeg-turbo, onnxruntime 1.27.1 |
| `train-id/` | identity training, candidate export, the equivalence dump, a speed bench (one binary) |
| `onnx-patch/` | lib + CLI: writes new weights into an existing ONNX graph (same-length raw_data overwrite at the protobuf wire level; the weight-to-initializer plan is discovered from the base checkpoint). Reads .pt and .safetensors |
| `common/` | pure-Rust PyTorch checkpoint reader (zip + pickle), safetensors in/out, identity fixtures, VRAM sampler. Binary `pt2st`: .pt -> .safetensors |
| `eval/` | `emmanet-eval`: identity buckets + owner criteria, evaluate.py's causal shortcut checks (`id --causal`, `empty`), detector mAP (eval_det.py), end to end |
| `train-det/` | detector training (YOLO11m, ultralytics 8.4.51's recipe as det_v2 ran it), its golden checks, the Rust split_lists, candidate export (one binary; replaces the data-bench spike) |
| `reference/` | the PyTorch side of the measurements (`ref_torch.py`; the detector goldens' generators are in git history); they run in `../`'s Python shell and go away with the Python. `reference/det/`: ultralytics 8.4.51 goldens and the written-down recipe for the detector trainer (forward, loss, optimizer, schedule, EMA, augmentation, validation), output in `data/tmp/det-goldens/` (README there); `train_seed.py` is det_v2's training step with a seed that reaches the data loader. `ref_train_id.py` was deleted with train_id.py (its numbers stay below) |

## train-id

The plain recipe of `train_id.py`, as v3-plain / v3-plain-s1 ran it (the v2b recipe, i.e. what
produced the shipped model): timm's pretrained DINOv2 ViT-B/14 at 224 px (CLS token), last 4 blocks +
final norm tuned; MLP head -> L2-normalised 256-d embedding; logit = clamp(scale, 1, 40) * max_k
cos(emb, proto_k) + bias with 4 prototypes initialised from Emma crops; graded soft targets by bucket
(Emma 0.97, strong 0.65, near 0.40, different 0.03, other cats 0.03..0.25 by their frozen-backbone
rank); bucket-share sampling with 1/sqrt(group size) weights (other/strong keeps dataset v2's draws per unit of group mass: a crop list with more strong look-alikes than v2 widens that share in proportion, `STRONG_MASS_V2` in data.rs; factor 1 on v2); context swap (p 0.5) onto home clean
plates, empty Tapo frames or COCO backgrounds; 2000 empty-scene rows (target 0.02); Degrade (low-res,
JPEG), RandomResizedCrop, flip, ColorJitter (no hue), grayscale, blur, rotation, erasing; AdamW
(head 1e-3, backbone 2e-5, wd 0.05), warm-up + cosine, grad-norm clip 1.0; batch 64, 10 x 12288
samples; bf16 by explicit casts that reproduce torch.autocast (bf16 matmuls/attention/cosine, fp32
residual stream, layer norms and normalisations); best epoch by bucket-balanced val BCE;
temperature (exact 1-D minimum) and threshold (train_id.choose_threshold) on val. The recipe numbers
are constants by default. The calico experiment below sets an optional training-only target cap.

Left out on purpose (tested as noise, or not part of the plain recipe): the IR look, low-light and
low-res extras (and the IR branch of the context patch they feed), the cross-validation hold-out,
backbone / pooling / size flags, every hyperparameter flag, plots, out-of-fold dumps, copying into
data/weights.

Pretrained weights: timm's own `model.safetensors` for vit_base_patch14_dinov2.lvd142m from the HF
cache (`data/cache/hf/hub/models--timm--vit_base_patch14_dinov2.lvd142m/snapshots/*/model.safetensors`).
It is already safetensors, so no pt2st conversion is needed; the 37x37 position grid is resampled
to 16x16 on load exactly as timm does (libtorch's antialiased bicubic). Clean plates are rebuilt by
Rust into `data/cache/id_ctx_rs/plates/` (gitignored), the frame sizes come from the manifests.

Outputs: `runs/id/NAME/` (`model.safetensors` with T / threshold / best epoch in the metadata,
`calibration.json`, `metrics.json` with history and timing, `val_scores.jsonl`, `targets.jsonl`);
`train-id export` writes `id_NAME.onnx` and its FP16 alternative into `data/onnx-candidates/NAME/`.
Both come from the same checkpoint. The candidate spec records their filenames and the validation
threshold. Export checks 52 crops against tch and checks FP16 against FP32 before publishing.
The other models use relative links. On a reflink-capable filesystem, export clones a reference graph
and writes the 128 KiB records that differ. The default reference is the live identity graph with
the shipped template as fallback. To share both precisions with an earlier export, pass
`--share-from ../data/onnx-candidates/rs-fool-b-s1-fast`. Four candidate exports each shared about
328 MiB of matching records with that reference. All three re-exports preserved their original graph hashes.

The frozen teacher pass caches one float per training and validation crop under
`data/cache/id_teacher/`. The key covers the ordered crop bytes, manifest, backbone, implementation
and GPU configuration. The cap, sampler and trainable head still run per experiment. On the arm B
manifest (32,631 train and 4,525 validation rows), cold passes took 80.62–126.85 s and repeats took
1.11–1.19 s including hashing. All 37,156 target rows were byte-identical. The cache file was 148,656
bytes. Those timings were measured on the 3090 alongside other GPU work. One-step training
runs still show GPU variation on validation. At the same threshold 0.626, two of 4,525
decisions differed cold-to-warm and five differed warm-to-warm.

## Commands (exact)

From `aislop/emmanet/rust`, inside the dev shell (`git add -N flake.nix flake.lock` once: Nix only
sees tracked files). Wrap long runs in
`XDG_RUNTIME_DIR=/run/user/1001 systemd-run --user --scope -q -p MemoryMax=12G -p MemorySwapMax=0 --`.

~~~sh
nix develop --accept-flake-config -c cargo build --release --workspace
B=./target/release
C=../data/datasets/v2/id/crops.jsonl
# train (10 epochs, ~10-13 min here), export the candidate, score it
nix develop --accept-flake-config -c sh -c "$B/train-id train --crops $C --name rs-plain-s0 --seed 0 --threads 12 > ../runs/id/rs-plain-s0.log 2>&1"
nix develop --accept-flake-config -c $B/train-id export --run ../runs/id/rs-plain-s0 --name rs-plain-s0
M=../data/onnx-candidates/rs-plain-s0
for s in test test_v2_extra; do
  nix develop --accept-flake-config -c $B/emmanet-eval id --split $s --models $M --out ../runs/id/rs-plain-s0/eval_$s --gpu-mem 2048
done
nix develop --accept-flake-config -c $B/emmanet-eval empty --split test --models $M --gpu-mem 2048   # empty home scenes, gate max < 0.15
# the causal shortcut checks (evaluate.py --causal): report_id.json "causal", report_id.md, causal_trace.json
nix develop --accept-flake-config -c $B/emmanet-eval id --split test --models $M --out ../runs/id/rs-plain-s0/eval_test --causal --gpu-mem 2048
# train-id equiv still writes the equivalence inputs; their Python reader (ref_train_id.py) went with train_id.py
nix develop --accept-flake-config -c $B/train-id equiv --crops $C --out ../data/tmp/rust-train/equiv
nix develop --accept-flake-config -c $B/train-id bench --crops $C --n 8192 --threads 12   # pipelines alone, GPU alone
~~~

## Equivalence with train_id.py

| check | result |
|---|---|
| soft targets, all 35,812 train + val crops (each side's own frozen-backbone bf16 pass) | max abs diff 3.3e-5 (32 rows > 1e-6, all other/other rank ties); teacher cosine max diff 1.5e-6 |
| sampler weights, 31,446 train + 2,000 empty rows | max relative diff 2e-14; bucket shares equal to 1.5e-15 |
| one real batch (first 64 train crops, eval transform, each side decodes and resizes) | input max abs diff 7.2e-7 |
| same initial weights, fp32 (TF32 off): logits / losses of 3 AdamW steps (2 groups, clip, schedule) | logits 1.5e-5; losses .1691336/.1634665/.1545851 (Python) vs .1691336/.1634666/.1545852: max 7.5e-8 |
| same, mixed bf16 vs torch.autocast | losses within 1.5e-4; logits differ by whole bf16 steps of the cosine (21/64 bit-equal, median one step), i.e. bf16 rounding of tiny upstream differences |
| augmented training tensors, 8192 sampler draws (ref augstats vs bench) | channel means within 0.011 (normalised units), stds within 0.005, per-sample std 1.0026 vs 0.9996, mean abs gradient 0.0993 vs 0.0990 |
| patched candidate graph (ORT CPU) vs the tch fp32 model, 52 fixture crops | max abs score diff 7.5e-7 / 1.1e-6 / 1.1e-6 (seeds 0 / 1 / 2) |
| emmanet-eval vs Python evaluate on the shipped v2b graph, test split | bucket stats within 0.0067 (fp32 vs bf16), same recall and owner checks |
| the empty-scene check (then `train-id empty`, now `emmanet-eval empty`), Python sample, on v3-plain's weights vs Python's causal check | Tapo max 0.0257 vs 0.0260, plate day 0.126 vs 0.124, plate IR 0.0347 vs 0.0356 |
| `emmanet-eval id --causal` vs evaluate.causal_checks on id_v2b, test split, both through id_v2b.onnx (ORT CUDA fp32, TF32 off; Python's score_pils swapped for onnxruntime) | same 10 bucket shuffles, same 433 COCO picks, 203 score calls / 9,910 crops with bit-identical 224 px inputs (sha1) and identical scores; all 336 numbers equal (max diff 0). Against the bf16 torch report (runs/id/v4_bakeoff/v2b/eval_test): 11 of ~300 values differ by more than 0.01 (max 0.030, all max / p95 / one-crop statistics) |

Train / val loss curves track the Python runs (seed 0: train .3088 .2799 .2720 ... vs .3101 .2807
.2713 ...; best val BCE .2725 vs .2710, both at epoch 6; seed 1: .2712 vs .2762, both epoch 6).

## Gate (dataset v2 test and test_v2_extra; scored by emmanet-eval on ORT fp32)

The Python checkpoints were patched into the same graph and scored by the same runtime, so every
row below is like for like. Pairs are test / test_v2_extra. Empty scenes: evaluate.py's own sample
(random.Random(0) shuffle, first 60 per bucket, reproduced); "all" = every Emma crop of the bucket.

| model | thr (val) | Emma recall | strong median | strong max | near median | different median | different p95 | homecam p95 | empty max (sample / all) | AUROC Emma vs strong | misses |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Python v3-plain (s0) | 0.833 | 0.993 | 0.647 / 0.635 | 0.700 / 0.706 | 0.391 / 0.390 | 0.041 / 0.046 | 0.180 / 0.187 | 0.040 | 0.126 / 0.126 | 0.997 / 0.997 | - |
| Python v3-plain-s1 | 0.818 | 0.998 | 0.577 / 0.559 | 0.648 / 0.677 | 0.360 / 0.354 | 0.036 / 0.044 | 0.176 / 0.203 | 0.037 | 0.040 / 0.419 | 0.998 / 0.998 | different p95 (extra) |
| Rust rs-plain-s0 | 0.816 | 0.998 | 0.607 / 0.592 | 0.654 / 0.677 | 0.409 / 0.391 | 0.042 / 0.047 | 0.184 / 0.220 | 0.059 | 0.117 / 0.462 | 0.999 / 0.999 | different p95 (extra) |
| Rust rs-plain-s1 | 0.835 | 0.997 | 0.620 / 0.601 | 0.666 / 0.683 | 0.428 / 0.416 | 0.038 / 0.043 | 0.190 / 0.213 | 0.038 | 0.058 / 0.499 | 0.997 / 0.997 | near median (test), different p95 (extra) |
| Rust rs-plain-s2 | 0.824 | 0.997 | 0.605 / 0.594 | 0.770 / 0.667 | 0.414 / 0.392 | 0.042 / 0.049 | 0.189 / 0.212 | 0.044 | 0.051 / 0.069 | 0.998 / 0.998 | different p95 (extra) |

Gate items: recall >= 0.99; strong median 0.55-0.68 and none at or above the threshold; near median
0.33-0.42; different median <= 0.05 and p95 <= 0.20; homecam p95 <= 0.06; empty max < 0.15; AUROC
Emma vs strong >= 0.995. The owner's three criteria (evaluate.bucket_report) pass on test for every
row; on test_v2_extra criterion 3 fails exactly where the different-cat p95 exceeds 0.20 (Python s1
and all three Rust seeds). Across seeds the Rust runs score near look-alikes about 0.03 higher than
the Python pair (0.41-0.43 vs 0.36-0.39, target 0.40) and the different-cat tail about 0.01-0.02
higher; with two Python seeds this is not separable from seed noise.
The "all" empty-scene column has one Tapo background frame / Emma rect pair near 0.4-0.5 for three
of the five models (Python s1 included); still far below every threshold.

## Speed and memory (same GPU state, back to back)

| | PyTorch (train_id.py / ref_torch.py) | Rust (train-id) |
|---|---|---|
| training step, batch 64, bf16 (synthetic batch) | 198 / 201 ms (autocast) | 210 / 209 ms (explicit casts) |
| one epoch, 192 steps incl. data loading | 47 s (4 workers) | 44-52 s |
| frozen-backbone soft-target pass, 35,812 crops | 77 s | 68-131 s (273-526 crops/s; GPU-bound, varies with the shared load) |
| full run, 10 epochs incl. targets and 10 val passes | ~12.3 / ~11.5 min (v3-plain / -s1, file times, the day before) | 10.1 / 11.7 / 12.9 min (seeds 2 / 1 / 0) |
| peak VRAM | 2.8 GB allocated, 4.0 GB nvidia-smi (step bench) | 3.9 GB nvidia-smi (whole run) |

Where the time goes: the GPU. The Rust input pipeline needs 4.6-5.7 ms of CPU per training sample
(decode 0.35 ms, context swap + augmentation 4.3 ms) and makes 1,850-2,600 samples/s on 12 threads
alone, eight times what the GPU consumes; over a whole run the training loop waited 0.03-0.05 s for
data. The eval pipeline (decode + PIL-exact bicubic) does 11-12k crops/s; val pixels are decoded
once and cached (8.5-10 s per val pass). The step is ~5 % slower than PyTorch's: libtorch's C++
AdamW and the grad clip run per tensor (tch exposes no foreach / fused optimizer kernels). The spike's
all-bf16 residual stream was ~35 % faster than autocast at batch 16 (61 vs 98 ms) but does not
reproduce autocast's numbers; it is not used.

## Identity handoff for other calicos

The Emma column counts real Emma crops accepted. The negative cohorts count false calls,
and the last column gives the highest score on an empty scene.
Each head uses its own validation threshold. The two ordinary test splits share the same 615 Emma
crops. The GIF panel has 28 frames from 18 non-Panko source groups. The photo panel has 126
crops from 48 groups. The independent panel contains 17 detections across five cat/video groups
and seven public source files. Its images, source credits and sampling rule are in
`data/datasets/calico_holdout_v1/`. All 17 frames had a detected cat. Unknown subjects in older
training material make complete subject disjointness unverifiable.

| identity | Emma / 615 | calico GIF / 28 | calico photo / 126 | independent / 17 | Panko / 47 | other negatives, test / extra | all empty max |
|---|---:|---:|---:|---:|---:|---|---:|
| arm B seed 1 (live weights) | 614 | 5 | 1 | 1 | 1 | 3/2161, 1/1713 | 0.116 |
| same weights + selective mirror, FP16 | 614 | 3 | 1 | 1 | 1 | 3/2161, 1/1713 | 0.115 |
| calico cap 0.25, seed 1 | 613 | 2 | 1 | 0 | 1 | 5/2161, 2/1713 | 0.056 |
| arm B seed 1, cleaned train/validation | 612 | 1 | 0 | 0 | 0 | 2/2161, 2/1713 | 0.064 |
| arm B seed 0 | 614 | 4 | 0 | 1 | 1 | 2/2161, 2/1713 | 0.943 |
| calico cap 0.25, seed 0 | 614 | 4 | 2 | 1 | 0 | 2/2161, 2/1713 | 0.499 |

The cleaned seed (`rs-fool-b-clean-s1`) used the same ten-epoch arm B recipe and the exclusions
below. As exported it called one calico GIF Emma, and detected all 32 independent panel frames
with zero false calls. It missed two more Emma crops than the live head. A separate cutoff chosen
only on the 4,514 cleaned validation rows allowed the same one false positive as the live head
and accepted 818/818 validation Emma crops. On frozen test it yielded 613/615 Emma, 5/28 calico
GIF and 6/47 Panko calls (`threshold=0.677`). Use the original live weights for the selective
mirror candidate. The cleaned data remains available for subsequent training runs.

The capped runs used `--calico-target-cap 0.25` on `data/datasets/v3/id/crops_b.jsonl`.
It changed 236 training targets for labeled other cats with coat tags C, CT, DC or DCT. Neither
seed met the combined goal. Averaging the seed-1 baseline and capped weights and recalibrating on
validation gave 613/615 Emma and 5/28 GIF calls. Lifting the baseline threshold to 0.875 preserved
817/818 on validation but dropped to 611/615 on test.

The candidate `rs-fool-b-s1-mirror` shares both graphs with `rs-fool-b-s1-fast`. Its spec sets
`identity.mirror_margin` to 0.10. A crop within that distance of the original validation threshold
(0.802412) gets a second forward pass on a horizontal flip. The runtime averages both scores.
The second pass was needed by 18 of 6,219 distinct frozen test crops. The three false GIF
calls came from three groups, down from five, with the same 614 Emma crops
accepted. The independent panel still had one false call on Callie. Continue with new identified
calicos in separate source groups before drawing a population-wide conclusion. In a second
panel frozen after the mirror rule, both models detected all 15 calicos from different credited
photographers and called zero Emma. Assets and licenses are in `data/datasets/calico_photos_holdout_v1/`.
The food-bowl replay stays out of training. Full cohort counts and highest-scoring failures are in
`runs/foolers_v3/calico_handoff/report.md`.

For new exports the evaluator accepts `--id-fp16`. With the mirror disabled, the FP16 export of
the live weights matched all FP32 decisions on three frozen splits (6,219 distinct crop paths).
The largest absolute score change was 0.00556. At batch 32 on 2,776 test crops,
FP32 model time was 8.66 s vs 3.55 s for FP16 (2.44×). Wall times were 8.79 s vs 3.67 s
on the warm 3090 host across an FP32/FP16/FP16/FP32 sequence. Check both `max_python_sample` and `max_all` in
`empty_test/empty_scenes.json` when evaluating a new head.

### Local video confirmation and single-pass weight averaging

The local camera candidate `rs-fool-b-s1-video-confirm` shares the seed-1 graphs and sets
`tracker.confirm_emma = true`. The same track must clear the identity threshold on two adjacent
frames. On 18 held-out calico posts the camera runtime showed a false Emma label on 5 posts
with the incumbent and 2 with confirmation. On the 13 moving clips alone this was 3 vs 2.
All nine positive day/infrared camera windows still showed Emma, one frame later (33–50 ms).
Still image decisions use the original threshold directly.

`train-id blend --base RUN --second RUN --crops SECOND_MANIFEST --name NAME` averages two
same-seed, same-backbone checkpoints and refits temperature and threshold on the second parent's
validation targets. The single-pass `rs-fool-b-clean-mean-s1` recovered 614/615 real Emma crops,
reduced other-calico GIF calls from 5/28 to 3/28 and Panko calls from 1/47 to 0/47. It tied the
incumbent at 9/460 across all non-Panko GIF crops, and still called one of Callie's frames Emma.
All three leading heads recognized Emma on 20/20 sampled frames of the preserved food-burying
clip, with zero calls on nine empty frames. Reproduction commands, group counts and per-frame
replay results are in `runs/foolers_v3/local_accuracy_speed/report.md`.

### Training data overlap and storage

The byte-content audit in `runs/foolers_v3/calico_handoff/split_audit.json` covered 43,334 identity
paths and 83,511 distinct detector paths across all splits. No exact image bytes crossed splits.
Duplicate JPEGs on separate inodes accounted for 423,917 bytes for identity and 1,357,693 bytes
for detection. Screening 55,038 labeled public detector training images against 5,738 labeled
public test images also yielded 20 visually confirmed matches. The detector reports in
`eval_no_known_public_duplicates/` omit those 20 test images. Panko is deliberately present in both training (13 posts) and the fooler panel
(14 different posts). Report her as a known-cat test. Total image payload of the detector
training list alone was 17.50 GiB across 66,636 distinct paths.

A separate visual-duplicate audit found 60 cross-split identity pairs, including 25 pairs across
train and fooler_test. They include reposted GIF frames and different encodes of the same stills.
The scan compared grayscale 64-bit difference hashes (Hamming distance ≤3) and 16×16 RGB crops
(mean absolute channel difference ≤5/255). All 60 pairs were reviewed side by side. This is a
lower bound. Excluding the affected evaluation source groups still gives 5/27 vs 3/27 calico GIF
calls for baseline vs selective mirror and 1/122 photo calls for both. The paired inputs, counts,
and scripts are in `runs/foolers_v3/calico_handoff/`.

To regenerate the cleaned training input, run `python runs/foolers_v3/calico_handoff/make_clean_manifest.py data/datasets/v3/id/crops_b_clean.jsonl`
from `aislop/emmanet`. It removes 154 train and 11 validation rows from 37 lower-priority source
groups, keeping every test row. Panko's source unit is the post. The generated manifest SHA-256 is
`e87b58bc77f0319b0398ba816907c2c0f807b1cf718fc5d2846262e3b511d304`.

## train-det

Detector training: YOLO11m (2 classes) fine-tuned with ultralytics 8.4.51's recipe as det_v2 / det_v2_s1
ran it (`runs/det/v2/args.yaml`, `data/tmp/det-goldens/recipe.json`): start det_v1.pt, 5 full epochs,
batch 16, SGD nesterov 0.937 in three groups (113 conv weights with decay 5e-4, 106 BN weights, 112
biases), lr0 0.003 cosine to lrf 0.05 per epoch, warm-up over max(round(0.5 nb), 100) = 2296 iterations
(bias LR from 0.1, momentum from 0.8, accumulation 1 -> 4), fp16 autocast (tch::autocast = torch's own
CUDA autocast) with a GradScaler (2^16, x0.5 on inf, x2 after 2000 clean steps), clip at norm 10,
ModelEMA (params and BN statistics), mosaic + mixup off for the last 2 epochs; the LAST EMA weights,
rounded to fp16 like ultralytics saves them, are the result (no per-epoch validation: both Python runs'
best epoch was the last). Input pipeline: mosaic partners from a per-worker buffer of the last 128
images (ultralytics' rule), OpenCV-exact INTER_LINEAR resize, warpAffine, HSV conversions.

~~~sh
B=./target/release
$B/train-det lists --out DIR                       # train_det.split_lists (protect=3), from the manifests
$B/train-det train --name NAME [--seed 0] [--workers 8]   # -> runs/det/rs-NAME (ema.safetensors, ema_eN, log.jsonl, metrics.json)
$B/train-det export --checkpoint ../runs/det/rs-NAME/ema.safetensors --name NAME   # -> data/onnx-candidates/NAME
$B/emmanet-eval det predict --split test --models ../data/onnx-candidates/NAME --out DIR/preds_test_640.jsonl --gpu-mem 3072
$B/emmanet-eval det report --preds DIR/preds_test_640.jsonl --split test --conf 0.35 --out DIR --name NAME
$B/train-det parity | golden --what forward|loss|optim|schedule|augment | bench-data | bench-step
~~~

Run training under the systemd-run scope; pipe stderr through `grep -v autocast_mode` (libtorch prints a
deprecation warning on every tch::autocast call). Goldens: `NVIDIA_TF32_OVERRIDE=0` (they were made
with TF32 off; tch has no TF32 switch).

| check (data/tmp/det-goldens, ultralytics 8.4.51) | result |
|---|---|
| forward det_v2 / yolo11m.pt, eval and train mode, batches 384x640 + 640x640 | head logits max abs 1e-4..4e-4 (fp32 noise; values up to 90), every layer of image 0 <= 5e-5, BN stats after one train forward <= 2.4e-7 |
| vs data/onnx/det_v2.onnx (ORT CPU, 53 fixture frames, BN folded) | scores 8.9e-6, boxes 1.8e-4 px where score > 0.1 |
| loss + assigner on Python's predictions (full, one image empty, all empty) | bit-identical: assigner inputs, align metric, overlaps, masks, targets, the 3 loss items and d loss / d head (max abs 0) |
| whole step det_v1 fp32 (forward, loss, backward) | items 2.4e-7, total grad norm 51.80258 vs 51.80249, per-param norms rel 1.2e-5 |
| same step under fp16 autocast | items 1.12015/1.13898/1.12701 vs Python AMP 1.12044/1.13953/1.12705 (fp32: 1.11929/1.14482/1.12721) |
| 4 optimizer steps fp32 (3 warm-up iterations + 1 accumulated epoch-2 step) | params / EMA / EMA-from-5000 <= 1.4e-6, BN stats <= 1e-6, grad norms rel 2e-5 |
| schedule, all 22,955 iterations of 5 epochs | accumulate, step flags, mosaic, EMA updates identical; LR 1.4e-17, momentum 1.1e-16 |
| augmentation, 7 recorded samples replayed (mosaic, letterbox, affine, mixup, HSV, flip) | every stage image and the final tensors bit-identical, boxes identical |
| lists from the manifests vs runs/det/v2_data | train / val / test byte-identical |
| export round trip: det_v2.pt through safetensors + onnx-patch | byte-identical to det_v2.onnx |

Two independently trained Rust seeds were scored on the frozen v2 test split with detector confidence 0.35.

| | cat mAP50 / 50-95 | animal mAP50 / 50-95 | Emma boxes | COCO-random bg with a box |
|---|---|---|---|---|
| det_v2 / det_v2_s1 (Python) | 0.971 / 0.838, 0.968 / 0.838 | 0.817 / 0.635, 0.818 / 0.639 | 612, 611 of 613 | 10, 15 of 300 |
| gate | >= 0.963 / 0.830 | >= 0.810 / 0.628 | >= 610 | <= 19 |
| **rs-det-gate-s0 (Rust)** | **0.970 / 0.842** | **0.818 / 0.636** | **611** | **15** |
| **rs-det-gate-s1 (Rust)** | **0.969 / 0.840** | **0.817 / 0.637** | **610** | **10** |

Both seeds passed the four gates. Seed 1 trained for 22,955 steps and 6,281 EMA updates in
78.9 minutes while other jobs shared the GPU. The five unique checkpoint files total 192.0 MiB.
The last epoch and `ema.safetensors` share an inode. Excluding the 20 reviewed detector
train/test matches left seed 1 at cat 0.9693/0.8393 and animal 0.8165/0.6361 with
610/613 Emma and 10/300 backgrounds. The full and restricted results are in
`runs/det/rs-gate-s1/eval_test/` and `eval_no_known_public_duplicates/`.

These were the commands for seed 1, from `aislop/emmanet/rust` in the training shell.

~~~sh
B=./target/release
run=../runs/det/rs-gate-s1
systemd-run --user --scope -q -p MemoryMax=12G -p MemorySwapMax=0 -- "$B/train-det" train --name gate-s1 --seed 1
"$B/train-det" export --checkpoint "$run/ema.safetensors" --name rs-det-gate-s1
"$B/emmanet-eval" det predict --split test --models ../data/onnx-candidates/rs-det-gate-s1 --out "$run/eval_test/preds_test_640.jsonl" --gpu-mem 3072
"$B/emmanet-eval" det report --split test --conf 0.35 --preds "$run/eval_test/preds_test_640.jsonl" --out "$run/eval_test" --name rs-det-gate-s1
~~~

The live model directory
currently points to `rs-fool-b-s1` for identity and uses the v2 detector. Keep the
food-bowl replay separate from training for runtime comparisons.

Detector checkpoints store the already-rounded EMA weights as FP16. Each numbered epoch is
retained. The trainer atomically publishes `ema.safetensors` as a hard link to the latest
epoch on filesystems that support it, with a copy fallback. Treat both names as the same
snapshot. Older FP32 checkpoints remain readable. Repeated paths in the detector train list
encode sampling weights, and dataset detector images normally hard-link to their raw inputs.

Train losses per epoch (box / cls / dfl), Rust vs det_v2_s1: 0.883/0.866/1.299 vs 0.886/0.867/1.303;
0.882/0.869/1.295 vs 0.889/0.877/1.298; 0.859/0.832/1.276 vs 0.863/0.837/1.278; 0.724/0.557/1.197 vs
0.724/0.559/1.201; 0.689/0.515/1.171 vs 0.690/0.515/1.174. 6281 EMA updates (= the schedule).

Speed: training step at batch 16 (synchronised, fixed batch) 138 ms = 7.2 it/s (forward 45, loss 3,
backward 88, optimizer + EMA 3 ms amortised), 8.4 GB peak; the gate run took 56 min (epochs 2-5
650 s each = 7.05 it/s, data wait 0.25 s per epoch) vs det_v2_s1's 61 min (6.4-6.8 it/s in its log,
~40 s val per epoch). Input pipeline alone: 518 images/s mosaic, 617 letterbox on 8 threads (training
consumes ~113). The detector accepts `--channels-last` on both `train` and `bench-step`.
NCHW tensor dimensions stay the same while the channel stride becomes 1. On this 3090 at
batch 16, paired fixed batches rose from 115.1 to 138.2 images/s (+20.0%), using an extra 24 MiB.
Four short runs through the normal loader, warmup schedule, optimizer and EMA used the same seed
and 151 mosaic batches each. Over the last 100 steps, mean throughput went from 104.9 to 122.8
images/s (+17.1%). Both full five-epoch detector gates above used the default layout.
A full five-epoch seed-0 channels-last run (`rs-gate-cl-s0`) completed all 22,955 steps
in 46.02 min vs 56.07 min with the original layout, a 17.9% reduction. Epochs 2–5 took
546–549 s each vs 649–654 s. On 6,736 frozen test images, cat AP50/AP50–95 was 0.9693/0.8385
and animal 0.8190/0.6369. It found 610/613 annotated Emma boxes and fired on 17/300 random
backgrounds, compared with 611/613 and 15/300 originally. It also passed after excluding the
20 reviewed public train/test matches. Use `train-det train --name NAME --seed 0 --channels-last`
for faster local experiments. The setting is opt-in and has one fully scored seed. Run detail,
the interrupted first attempt, and both reports are indexed by `runs/foolers_v3/local_accuracy_speed/report.md`.

## Versions and Nix

- tch 0.27.0 / torch-sys 0.27.0 need exactly libtorch 2.15.0: the shell points LIBTORCH_INCLUDE /
  LIBTORCH_LIB at nixpkgs' `python3Packages.torch` 2.15.0 (CUDA 13.5) `dev` / `lib` outputs
  (`LIBTORCH_BYPASS_VERSION_CHECK=1`, libtorch on LD_LIBRARY_PATH); same nixpkgs rev as `../flake.nix`,
  so it comes from cache.nixos-cuda.org. Every torch bump needs the matching tch release.
- onnxruntime 1.27.1 (CUDA EP) is dlopen'ed via ORT_DYLIB_PATH (ort 2.0.0-rc.15, api-27).
- libjpeg-turbo through pkg-config (turbojpeg 1.5): the codec Pillow uses, so decoded pixels match.

For rented GPUs, compare `train-det bench-step --batch 16 --iters 40` on the same inputs before
extrapolating training time. This libtorch build contains native sm_86, sm_89 and sm_120 code.
The 17.50 GiB detector training payload alone takes about 25 minutes at a sustained 100 Mbit/s.
A timestamped read-only Vast search is in `runs/foolers_v3/calico_handoff/vast_snapshot.json`,
with 80 GB of disk and the host's incoming transfer price. No project data was uploaded.

## The framework spike (2026-11-27, kept for the numbers)

DINOv2 ViT-B on the 52 fixture crops and a fixed training batch; burn and candle were removed.

| | PyTorch 2.15 | tch 0.27 | candle 0.11.1 | burn 0.22.1 |
|---|---|---|---|---|
| fp32 forward parity, max abs | ref | 1.9e-7 | 5.2e-7 | 7.4e-5 |
| fp32 step / bf16 step, batch 16 | 233 / 98 ms | 211 / 61 ms | 756 / 626 ms | 352 / 313 ms |
| peak VRAM, batch 16 bf16 | 1.8 GB | 2.2 GB | 4.1 GB | 4.0 GB |
| build under Nix | - | 1m52s | 1m37s | 3m41s after 3 fixes, downloads LLVM at build time |

ONNX patching (onnx-patch): id_v2b.onnx has 187 float initializers, 181 bit-exact copies or
transposes, 1 derived (normalised prototypes), 5 graph constants, T from the checkpoint; det_v2.onnx
226 of 231 bit-exact with BatchNorm folded. Input pipelines (the data-bench spike, removed since: train-id bench / train-det bench-data replace it; 4 threads): 2550 identity
crops/s, 154 detector mosaics/s.
