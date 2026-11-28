"""(g) Validation goldens: the trainer's built-in val (what picks best.pt), on det_v2, val split.

    python rust/reference/det/g_val.py      -> data/tmp/det-goldens/val/

Runs DetectionValidator exactly as BaseTrainer.validate calls it during training (a stand-in trainer object:
EMA model in FP16 because AMP is on, val dataset rect=True / pad 0.5 / batch 2*16 = 32, conf 0.001, iou 0.7,
multi_label NMS, max_det 300) with det_v2.pt's weights (= the epoch-5 EMA, stored in FP16), and compares with
the val metrics the trainer stored in det_v2.pt (train_metrics) / runs/det/v2/results.csv epoch 5.
Every image's post-NMS predictions and labels (letterboxed-input pixels, xyxy) are written, then the metrics
are recomputed from those arrays twice: with ultralytics' matching + ap_per_class (must equal the validator)
and with emmanet/eval_det.py's match_tp + ap_table (the method the Rust eval already reproduces)."""
import json
from copy import copy
from types import SimpleNamespace

import numpy as np
import torch

from common import DET_V2, LISTS, OUT, env_info, save_json, trainer_model, v2_args

D = OUT / "val"


def main():
    from ultralytics.data.build import build_dataloader, build_yolo_dataset
    from ultralytics.models.yolo.detect import DetectionValidator
    from ultralytics.utils.metrics import DetMetrics
    from ultralytics.utils.torch_utils import ModelEMA
    dev = torch.device("cuda")
    args = v2_args()
    data = {"names": {0: "animal", 1: "cat"}, "nc": 2, "channels": 3, "val": str(LISTS / "val.txt")}
    ds = build_yolo_dataset(args, data["val"], 32, data, mode="val", rect=True, stride=32)   # as DetectionTrainer.build_dataset
    dl = build_dataloader(ds, 32, 2, shuffle=False, rank=-1)
    model = trainer_model(DET_V2, dev, args=args)
    ema = ModelEMA(model)
    trainer = SimpleNamespace(device=dev, data=data, amp=True, ema=ema, model=model, args=args, world_size=1,
                              loss_items=torch.zeros(3, device=dev), stopper=SimpleNamespace(possible_stop=False),
                              epoch=4, epochs=5, label_loss_items=lambda x, prefix="val": {
                                  f"{prefix}/{k}": float(v) for k, v in zip(("box_loss", "cls_loss", "dfl_loss"), x)})
    vargs = copy(args)
    vargs.plots = False
    v = DetectionValidator(dl, save_dir=D, args=vargs)
    rows = []
    upd = v.update_metrics

    def capture(preds, batch):
        for si, p in enumerate(preds):
            pb = v._prepare_batch(si, batch)
            rows.append({"im": pb["im_file"].rsplit("/", 1)[-1], "imgsz": list(pb["imgsz"]),
                         "p": torch.cat([p["bboxes"], p["conf"][:, None], p["cls"][:, None]], 1).float().cpu().numpy(),
                         "g": torch.cat([pb["cls"][:, None].float(), pb["bboxes"].float()], 1).cpu().numpy()})
        return upd(preds, batch)

    v.update_metrics = capture
    res = v(trainer=trainer)
    stored = {"metrics/precision(B)": 0.91338, "metrics/recall(B)": 0.82496, "metrics/mAP50(B)": 0.88878,
              "metrics/mAP50-95(B)": 0.72421, "val/box_loss": 0.6893, "val/cls_loss": 0.552, "val/dfl_loss": 1.12129}
    # arrays: preds (N, 7) = image index, x1 y1 x2 y2, conf, cls; labels (M, 6) = image index, cls, x1 y1 x2 y2
    P = np.concatenate([np.c_[np.full(len(r["p"]), i), r["p"]] for i, r in enumerate(rows)]).astype(np.float32)
    G = np.concatenate([np.c_[np.full(len(r["g"]), i), r["g"]] for i, r in enumerate(rows)]).astype(np.float32)
    np.savez_compressed(D / "preds_labels.npz", preds=P, labels=G,
                        images=np.array([r["im"] for r in rows]), imgsz=np.array([r["imgsz"] for r in rows]))
    # recompute 1: ultralytics matching + DetMetrics from the saved arrays (float32 -> torch, CPU)
    dm, vv = DetMetrics(), DetectionValidator(args=copy(vargs))
    dm.names = {0: "animal", 1: "cat"}
    from ultralytics.utils.metrics import box_iou
    for i, r in enumerate(rows):
        p, g = torch.from_numpy(r["p"]), torch.from_numpy(r["g"])
        if len(g) and len(p):
            tp = vv.match_predictions(p[:, 5], g[:, 0], box_iou(g[:, 1:], p[:, :4])).numpy()
        else:
            tp = np.zeros((len(p), 10), bool)
        cls = g[:, 0].numpy()
        dm.update_stats({"tp": tp, "target_cls": cls, "target_img": np.unique(cls), "conf": p[:, 4].numpy(),
                         "pred_cls": p[:, 5].numpy(), "im_name": r["im"]})
    dm.process()
    re1 = {k: float(x) for k, x in dm.results_dict.items()}
    per1 = {dm.names[int(c)]: {"mAP50": float(dm.box.ap50[j]), "mAP50-95": float(dm.box.ap[j]),
                               "P": float(dm.box.p[j]), "R": float(dm.box.r[j])} for j, c in enumerate(dm.box.ap_class_index)}
    # recompute 2: eval_det.py's mAP on the same arrays
    from emmanet import eval_det as ED
    from collections import Counter
    tps, confs, pcls, ng = [], [], [], Counter()
    for r in rows:
        gc, gx = r["g"][:, 0].astype(int), r["g"][:, 1:].astype(np.float64)
        pc, px = r["p"][:, 5].astype(int), r["p"][:, :4].astype(np.float64)
        tps.append(ED.match_tp(gc, gx, pc, px))
        confs.append(r["p"][:, 4].astype(np.float64))
        pcls.append(pc)
        ng.update(gc.tolist())
    re2 = ED.ap_table(np.concatenate(tps), np.concatenate(confs), np.concatenate(pcls), ng)
    out = {"env": env_info(), "validator_as_in_training": res, "stored_in_det_v2_pt": stored,
           "max_abs_diff_vs_stored": max(abs(res[k] - stored[k]) for k in stored),
           "fitness": "mean mAP50-95 over classes (Metric.fitness weights [0, 0, 0, 1] on P, R, mAP50, mAP50-95)",
           "recomputed_ultralytics_from_arrays": {"all": re1, "per_class": per1},
           "recomputed_eval_det_from_arrays": re2,
           "n_images": len(rows), "n_preds": int(len(P)), "n_labels": int(len(G)),
           "val_settings": {"half": True, "batch": 32, "rect": True, "pad": 0.5, "conf": v.args.conf, "iou": v.args.iou,
                            "max_det": v.args.max_det, "multi_label": True, "agnostic": False,
                            "letterbox": "load_image long side -> 640 (ceil, INTER_LINEAR) then LetterBox(rect batch shape, "
                                         "scaleup=False, center), pad 114",
                            "batch_shapes": "images sorted by aspect ratio; per batch of 32: ceil(shape * 640 / 32 + 0.5) * 32 "
                                            "(e.g. 16:9 -> 384 x 672)"}}
    save_json(D / "summary.json", out)
    print(json.dumps({k: out[k] for k in ("validator_as_in_training", "max_abs_diff_vs_stored",
                                          "recomputed_ultralytics_from_arrays", "recomputed_eval_det_from_arrays")}, indent=1))


if __name__ == "__main__":
    main()
