"""(2) The detector recipe as data: data/tmp/det-goldens/recipe.json.

    python rust/reference/det/recipe.py

Effective hyperparameters = each run's args.yaml merged over ultralytics 8.4.51's defaults (get_cfg), plus what the
trainer derives from them at run time (read from the 8.4.51 source and checked against the runs' logs and
results.csv where possible: see the 'verified' fields)."""
import json
import math

import yaml

from common import OUT, ROOT, save_json


def effective(args_yaml):
    from ultralytics.cfg import get_cfg
    a = yaml.safe_load(args_yaml.read_text())
    for k in ("save_dir",):
        a.pop(k, None)
    return {k: v for k, v in vars(get_cfg(overrides={k: v for k, v in a.items() if k != "resume"})).items()} | {
        "resume": a.get("resume")}


def main():
    v1 = effective(ROOT / "runs/det/v1/args.yaml")
    v2 = effective(ROOT / "runs/det/v2/args.yaml")
    nb2 = math.ceil(73454 / 16)
    rec = {
        "ultralytics": "8.4.51 (nixpkgs, default dev shell of aislop/emmanet/flake.nix; python 3.14, torch 2.15.0)",
        "architecture": {"model": "YOLO11m (yolo11m.yaml, scale m: depth 0.5, width 1.0, max_channels 512)", "nc": 2,
                         "names": {"0": "animal", "1": "cat"}, "layers": 24, "detect_from": [16, 19, 22],
                         "strides": [8, 16, 32], "reg_max": 16, "params": 20054550,
                         "head": "Detect (not legacy): cv2 = Conv3x3, Conv3x3, Conv2d1x1(64) box branch; cv3 = "
                                 "[DWConv3x3, Conv1x1], [DWConv3x3, Conv1x1], Conv2d1x1(nc) class branch; DFL conv frozen (arange 0..15)",
                         "bn": {"eps": 0.001, "momentum": 0.03},
                         "activation": "SiLU", "inference_fuses": "Conv+BN folded at inference/export (AutoBackend fuse, ONNX); "
                                                                 "training and the checkpoints keep BN separate"},
        "runs": {
            "det_v1": {
                "start": "data/weights/yolo11m.pt (COCO, nc 80): every tensor transferred except the 6 class-output "
                         "convs model.23.cv3.{0,1,2}.2.{weight,bias} (shape mismatch), which keep DetectionModel's init: "
                         "PyTorch default Conv2d init under torch.manual_seed(seed+1) and bias_init(): "
                         "cls bias = log(5 / nc / (640 / stride)^2), box bias = 2.0",
                "command": "python -m emmanet.train_det --data data/datasets/v1/det/data.yaml --model yolo11m.pt --name v1 "
                           "--batch 16 --workers 4 close_mosaic=2 time=1.7 (train_det's docstring); --epochs 100 (default) "
                           "was replaced by the time rule after epoch 1 (args.yaml of the resumed run: epochs 12); the run "
                           "was resumed once from last.pt after a host OOM; it ended after 9 epochs (det_v1.pt train_args "
                           "epochs 9)",
                "effective_args": v1,
                "optimizer_actual": {
                    "name": "MuSGD (optimizer=auto: iterations = ceil(56488 / 64) * epochs (100 at the first start, 12 at the "
                            "resume) > 10000 -> MuSGD with lr0 0.01, momentum 0.9, warmup_bias_lr forced to 0.0; the lr0 / "
                            "momentum args are ignored)",
                    "groups": "8: {weight-decay conv/linear weights -> 'muon' group (ndim >= 2, decay 0.0005, use_muon), BN weights "
                              "(no decay), biases (no decay), and a 4th empty 'weight' group} each split in two: params whose name "
                              "contains '23' and 'cv3' (the class branch of the head) get lr x3",
                    "muon": "MuSGD(muon=0.2, sgd=1.0): muon groups get 0.2 * Muon update (Newton-Schulz-5 orthogonalized "
                            "nesterov momentum, bf16) + 1.0 * SGD update; see ultralytics/optim/muon.py",
                    "warmup": "3 epochs (warmup_epochs 3.0), momentum interpolated 0.8 -> 0.937 (args.momentum, not 0.9)",
                    "verified": "results.csv of runs/det/v1 has 8 lr columns with the x3 ratio (pg0 0.00999717 vs pg1 0.00333239)"},
                "epochs_actual": 9, "lrf": 0.01,
                "note": "only det_v2-style fine-tuning (plain SGD) is the Rust P3 target; reproducing det_v1 from COCO would "
                        "also need MuSGD and the time/resume history, which is not fully recorded (no v1 train log kept)"},
            "det_v2": {
                "start": "data/weights/det_v1.pt (FP16 EMA of det_v1, cast to FP32; 649/649 tensors transferred)",
                "command": "python -m emmanet.train_det --data data/datasets/v2/det/data.yaml --model data/weights/det_v1.pt "
                           "--name v2 --epochs 8 --patience 50 --batch 16 --workers 4 --val-workers 2 optimizer=SGD lr0=0.003 "
                           "lrf=0.05 warmup_epochs=0.5 close_mosaic=2 time=1.5 (under a 12 GB cgroup)",
                "effective_args": v2,
                "epochs_actual": "time=1.5 h overrides epochs=8: after epoch 1 the trainer set epochs = ceil(5400 / 1127 s) = 5 "
                                 "and rebuilt the cosine schedule over 5 epochs; epoch 5 was cut by the time limit after ~3853 "
                                 "of 4591 batches (84 %), then validated and saved. Effective: 4.84 epochs",
                "optimizer_actual": {
                    "name": "torch.optim.SGD(lr 0.003, momentum 0.937, nesterov=True)",
                    "groups": [{"pg": 0, "param_group": "weight", "n": 113, "weight_decay": 0.0005,
                                "what": "every parameter that is not a bias and not in a norm layer (conv weights)"},
                               {"pg": 1, "param_group": "bn", "n": 106, "weight_decay": 0.0,
                                "what": "weights of nn.*Norm* modules (BatchNorm2d gamma)"},
                               {"pg": 2, "param_group": "bias", "n": 112, "weight_decay": 0.0,
                                "what": "every parameter named *bias* (BN beta and conv biases)"}],
                    "frozen": "model.23.dfl.conv.weight (requires_grad False; never in a group)",
                    "weight_decay_effective": "weight_decay * batch * accumulate / nbs = 0.0005 * 16 * 4 / 64 = 0.0005",
                    "verified": "optimizer log line of runs/det/v2_train.log; goldens/optim grouping check"},
                "schedule": {"lf": "cosine one_cycle(1, lrf=0.05, epochs=5) per epoch: lr = lr0 * ((1 - cos(e*pi/5))/2 * (0.05-1) + 1)",
                             "per_epoch_lr": [0.003, 0.00272785, 0.00201535, 0.00113465, 0.000422151],
                             "warmup": {"iterations": "nw = max(round(0.5 * 4591), 100) = 2296",
                                        "lr": "interp(ni, [0, nw], [warmup_bias_lr=0.1 for 'bias' else 0, lr0 * lf(0)])",
                                        "momentum": "interp(ni, [0, nw], [0.8, 0.937]) (stays 0.937 after)",
                                        "accumulate": "max(1, round(interp(ni, [0, nw], [1, nbs/batch = 4]))) -> 4 after warmup"},
                             "optimizer_step_rule": "step when ni - last_opt_step >= accumulate (ni = global batch index)",
                             "steps_per_epoch": "1690, 1148, 1147, 1148, 1148 (5 full epochs; goldens/schedule)",
                             "verified": "goldens/schedule reproduces results.csv lr/pg0..2 for all 5 epochs"},
                "gradient": {"amp": "torch.amp.autocast('cuda') FP16 for forward + loss (check_amp passed); GradScaler('cuda') "
                                    "defaults (init_scale 65536, growth 2.0 / backoff 0.5 / interval 2000)",
                             "step": "scaler.unscale_ -> clip_grad_norm_(all params, max_norm=10.0) -> scaler.step (skipped on "
                                     "inf/nan) -> scaler.update -> zero_grad -> ema.update (EMA updates even when the scaler "
                                     "skipped the step)",
                             "loss_scale": "loss = (box*7.5 + cls*0.5 + dfl*1.5) * batch_size(16), summed over the 4 "
                                           "accumulated batches (no division by accumulate)",
                             "clip_note": "at batch 4 the fp32 golden grad norm is 41-118, so clipping at 10 is active on "
                                          "essentially every step"},
                "loss": {"class": "v8DetectionLoss", "assigner": "TaskAlignedAssigner(topk=10, alpha=0.5, beta=6.0, eps=1e-9); "
                         "candidates = anchor centres strictly inside the GT box (boxes smaller than stride 8 are widened to 16 "
                         "for this test); align = score^0.5 * clamp(CIoU, 0)^6 (score of the GT's class); top 10 anchors per GT "
                         "by align (torch.topk: ties among equal metrics are broken by the kernel); an anchor claimed by several "
                         "GTs goes to the GT with the highest CIoU; target score = one-hot * align / max_align_of_gt * max_CIoU_of_gt",
                         "box": "CIoU loss weighted by the target score sum per anchor / target_scores_sum",
                         "dfl": "DFL over reg_max 16 bins, targets clamped to [0, 14.99]",
                         "cls": "BCEWithLogits(sum) vs IoU-aligned soft targets / max(target_scores_sum, 1); cls_pw 0 -> no class weights",
                         "gains": {"box": 7.5, "cls": 0.5, "dfl": 1.5}},
                "ema": {"decay": "0.9999 * (1 - exp(-updates / 2000))", "start": "copy of the start model, updates = 0",
                        "covers": "all floating state: parameters and BN running_mean / running_var (not num_batches_tracked)",
                        "updates": "after every optimizer step"},
                "bn_train": "train mode BN (batch statistics, running stats updated with momentum 0.03) during every training "
                            "forward, including the 3 accumulated batches between optimizer steps",
                "data": {
                    "lists": "runs/det/v2_data/{train,val,test}.txt from emmanet/train_det.py split_lists(): every det image is "
                             "put in the split its record has in the dataset's CURRENT manifests/<split>.jsonl (images without a "
                             "record are dropped, duplicates dropped), lines sorted; in train, records whose source starts with "
                             "'protect' (the home cameras) are written 3 times (--oversample protect=3); val/test never repeat",
                    "counts": {"train": "66636 images + 6818 repeats = 73454 lines (8219 background)", "val": 8729, "test": 6736},
                    "labels": "YOLO txt (cls xc yc w h normalized); ultralytics drops exact duplicate rows (verify_image_label)",
                    "cache": "cache=False: no RAM/disk image cache; label cache labels/<split>.cache; each worker keeps a FIFO "
                             "buffer of its last min(n, 8*batch=128, 1000) decoded+resized images that mosaic/mixup partners "
                             "are drawn from (random.choices over that buffer)",
                    "loading": "cv2.imread (BGR), long side resized to 640 with ceil, cv2.INTER_LINEAR (up or down), then the "
                               "transforms; channels flipped to RGB at Format (bgr=0.0); /255 on GPU",
                    "rect": "train rect=False (square 640); val rect=True with pad 0.5 (per batch of 32 sorted by aspect: "
                            "ceil(shape*640/32 + 0.5)*32, e.g. 384x672 for 16:9)",
                    "loader": "shuffle=True with a torch.Generator seeded 6148914691236517205 + RANK (-1): data order and worker "
                              "seeds do NOT depend on args.seed (goldens/dataloader_seed.json); 4 workers, prefetch 4, "
                              "drop_last False; InfiniteDataLoader keeps the workers (and their RNG streams) across epochs"},
                "augment": {
                    "mosaic_phase": "epochs 1-3: Mosaic(p=1.0, 2x2, centre yc, xc ~ int(U(320, 960))) -> CopyPaste(p=0, no-op) -> "
                                    "RandomPerspective(degrees 5, translate 0.1, scale 0.5, shear 0, perspective 0, border -320) -> "
                                    "MixUp(p=0.05, Beta(32,32), partner = full mosaic+affine of another buffered image) -> CutMix(p=0) "
                                    "-> RandomHSV(h 0.005, s 0.5, v 0.4) -> flipud(p=0) -> fliplr(p=0.5) -> Format",
                    "close_mosaic_phase": "epochs 4-5 (epoch index >= epochs - close_mosaic = 3): mosaic/mixup/cutmix/copy_paste "
                                          "set to 0 and transforms rebuilt: LetterBox(640, center, pad 114, scaleup) -> "
                                          "RandomPerspective(border 0) -> HSV -> flips; the loader is reset (new workers, new seeds)",
                    "affine": "M = T @ S @ R @ P @ C in float32 (C centres, R = cv2.getRotationMatrix2D(a, scale s), T translate "
                              "U(0.4, 0.6) * out size); cv2.warpAffine(M[:2], INTER_LINEAR, border 114); boxes: 4 corners "
                              "transformed, min/max, clipped; kept if w,h > 2 px, area ratio > 0.1 (vs scaled original), aspect < 100",
                    "hsv": "r = U(-1,1)^3 * [0.005, 0.5, 0.4] (numpy RNG); cv2 BGR->HSV; LUTs hue (x + r0*180) % 180, sat/val "
                           "clip(x*(1+r)); sat LUT[0] = 0; HSV->BGR in place",
                    "not_used": "albumentations is not installed in the shell (Blur/MedianBlur/ToGray/CLAHE never ran); "
                                "erasing / auto_augment are classification-only; multi_scale 0",
                    "rng": "python random + numpy global RNG inside the workers; draw order per sample is recorded in "
                           "goldens/augment (zero-width uniform draws for shear/perspective and the p=0 gates still consume draws)"},
                "validation_each_epoch": {
                    "what": "DetectionValidator on the val split with the EMA model cast to FP16 (AMP on), batch 32, rect, "
                            "conf 0.001, iou 0.7, multi_label NMS, max_det 300; mAP = 101-point interpolated AP with "
                            "ultralytics' sentinels, mean over the 2 classes",
                    "verified": "goldens/val reproduces det_v2.pt's stored epoch-5 val metrics and val losses exactly (5 decimals)"},
                "best_pt": "fitness = val mAP50-95 (Metric.fitness weights [0,0,0,1]); best.pt is written whenever fitness equals "
                           "the best so far; det_v2: best = last = epoch 5 (mAP50-95 0.72421)",
                "final_weights": "best.pt / last.pt hold the EMA (not the raw model) as FP16, optimizer stripped "
                                 "(strip_optimizer: model = ema.half(), requires_grad False, epoch -1); train_det copies best.pt "
                                 "to data/weights/det_<name>.pt and runs a test-split val (test_metrics.json). BN is not fused in "
                                 "the .pt; fusing happens at inference/export (export_onnx.py -> data/onnx/det_v2.onnx)",
                "seed": "seed=0 -> init_seeds(1), deterministic=False (cuDNN benchmark stays off, nondeterministic kernels "
                        "allowed): reruns differ by GPU nondeterminism; the data stream is fixed by the loader generator",
                "eval": "production numbers come from emmanet/eval_det.py on the test split at conf 0.35, not from this validator"},
        },
        "nb_det_v2": nb2,
    }
    save_json(OUT / "recipe.json", rec)
    print(json.dumps({k: rec["runs"]["det_v2"]["effective_args"][k] for k in ("epochs", "time", "lr0", "optimizer")}))


if __name__ == "__main__":
    main()
