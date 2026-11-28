"""(b) Loss goldens: TaskAlignedAssigner internals, CIoU / DFL / BCE terms, weighted sum, gradients.

    python rust/reference/det/g_loss.py      -> data/tmp/det-goldens/loss/

Model: det_v1.pt built like the trainer builds it (the start state of det_v2's training), TRAIN mode (BN batch
statistics), fp32 exact mode. Batch: batch_b (4 frozen-test images letterboxed to 640x640, their real labels).
Cases: 'full' (all labels; forward + loss + backward), 'one_empty' (image 3's labels dropped),
'all_empty' (no labels at all). The loss is v8DetectionLoss(model) (tal_topk=10, alpha 0.5, beta 6.0) exactly as
BaseModel.loss calls it; the returned loss is (box*7.5, cls*0.5, dfl*1.5) * batch_size and the trainer
backpropagates its sum."""
import copy
import json

import torch

from common import (DET_V1, INPUTS, NAMED, OUT, env_info, exact_mode, letterbox_batch, make_batch, param_table, save_json,
                    save_st, sha, trainer_model, v2_args)

D = OUT / "loss"


def capture_assigner(crit, store):
    a = crit.assigner
    f0, gp, sh = a.forward, a.get_pos_mask, a.select_highest_overlaps

    def forward(pd_scores, pd_bboxes, anc_points, gt_labels, gt_bboxes, mask_gt):
        store.update({"in.pd_scores": pd_scores, "in.pd_bboxes": pd_bboxes, "in.anc_points": anc_points,
                      "in.gt_labels": gt_labels, "in.gt_bboxes": gt_bboxes, "in.mask_gt": mask_gt})
        out = f0(pd_scores, pd_bboxes, anc_points, gt_labels, gt_bboxes, mask_gt)
        for k, v in zip(("target_labels", "target_bboxes", "target_scores", "fg_mask", "target_gt_idx"), out):
            store[f"out.{k}"] = v
        return out

    def get_pos_mask(*args):
        mask_pos, align_metric, overlaps = gp(*args)
        store.update({"mid.mask_pos": mask_pos.clone(), "mid.align_metric": align_metric.clone(),
                      "mid.overlaps": overlaps.clone()})
        return mask_pos, align_metric, overlaps

    def select_highest_overlaps(*args):
        r = sh(*args)
        store["mid.mask_pos_final"] = r[2].clone()
        return r

    a.forward, a.get_pos_mask, a.select_highest_overlaps = forward, get_pos_mask, select_highest_overlaps


def loss_case(model, batch, backward: bool):
    m = copy.deepcopy(model).train()
    m.criterion = m.init_criterion()
    store = {}
    capture_assigner(m.criterion, store)
    preds = m(batch["img"])                      # train mode: dict(boxes, scores, feats)
    if backward:
        preds["boxes"].retain_grad()
        preds["scores"].retain_grad()
    loss, items = m.loss(batch, preds)
    res = {"loss_vec": loss.detach(), "loss_items": items, "preds.boxes": preds["boxes"].detach(),
           "preds.scores": preds["scores"].detach(), **{k: v.detach() for k, v in store.items()}}
    g = None
    if backward:
        loss.sum().backward()
        res["grad.preds.boxes"], res["grad.preds.scores"] = preds["boxes"].grad, preds["scores"].grad
        g = {n: p.grad for n, p in m.named_parameters() if p.grad is not None}
    return m, res, g


def main():
    dev = exact_mode()
    man = json.loads((INPUTS / "manifest.json").read_text())
    x, _, labs, geo = letterbox_batch(man["batch_b"], (640, 640))
    model = trainer_model(DET_V1, dev, args=v2_args())
    hyp = {"box": model.args.box, "cls": model.args.cls, "dfl": model.args.dfl}
    rows = param_table(model)
    groups = {r["name"]: r["group"] for r in rows}
    summary = {"env": env_info(), "model": "det_v1.pt (trainer-built, train mode)", "hyp": hyp,
               "assigner": {"topk": 10, "alpha": 0.5, "beta": 6.0, "eps": 1e-9, "num_classes": 2},
               "batch": {"files": [g_["file"] for g_ in geo], "shape": list(x.shape)}, "cases": {}}
    cases = {"full": labs, "one_empty": labs[:3] + [(labs[3][0][:0], labs[3][1][:0])],
             "all_empty": [(c[:0], b[:0]) for c, b in labs]}
    for name, lb in cases.items():
        batch = make_batch(x, lb, dev)
        back = name == "full"
        m, res, grads = loss_case(model, batch, back)
        items = res["loss_items"].tolist()
        bs = x.shape[0]
        info = {"n_targets": int(batch["cls"].shape[0]),
                "loss_items_weighted": dict(zip(("box", "cls", "dfl"), items)),
                "loss_terms_unweighted": {"box_ciou": items[0] / hyp["box"], "cls_bce": items[1] / hyp["cls"],
                                          "dfl": items[2] / hyp["dfl"]},
                "loss_total_backpropagated": float(res["loss_vec"].sum()),
                "loss_total_formula": "sum(loss_items_weighted) * batch_size",
                "fg_count": int(res["out.fg_mask"].sum()) if "out.fg_mask" in res else 0,
                "target_scores_sum": float(res["out.target_scores"].sum()) if "out.target_scores" in res else 0.0}
        tensors = {"batch.img": batch["img"], "batch.cls": batch["cls"], "batch.bboxes": batch["bboxes"],
                   "batch.batch_idx": batch["batch_idx"]}
        tensors.update({k: (v.float() if v.dtype == torch.bool else v) for k, v in res.items() if isinstance(v, torch.Tensor)})
        if back:
            norms = {n: float(g_.norm()) for n, g_ in grads.items()}
            gn = {}
            for grp in ("weight", "bn", "bias"):
                gn[grp] = float(torch.stack([grads[n].norm() for n in grads if groups[n] == grp]).norm())
            total = float(torch.stack([g_.norm() for g_ in grads.values()]).norm())
            info.update({"grad_norm_total_l2": total, "grad_norm_by_group": gn,
                         "clip_grad_norm_max_norm": 10.0, "clip_coef": min(1.0, 10.0 / (total + 1e-6)),
                         "params_without_grad": [n for n, p in m.named_parameters() if p.grad is None]})
            save_json(D / "grad_norms_per_param.json", norms)
            for n in NAMED:
                tensors[f"grad.{n}"] = grads[n]
            # determinism: run again, compare loss and every gradient bit for bit
            _, res2, grads2 = loss_case(model, batch, True)
            info["deterministic_rerun"] = {
                "loss": sha(res["loss_vec"]) == sha(res2["loss_vec"]),
                "assigner": all(sha(res[k]) == sha(res2[k]) for k in res if k.startswith("out.")),
                "grads_bit_equal": sum(sha(grads[n]) == sha(grads2[n]) for n in grads), "grads_total": len(grads),
                "grads_max_abs_diff": max(float((grads[n] - grads2[n]).abs().max()) for n in grads)}
            # AMP (fp16 autocast) loss for the tolerance scale only
            ma = copy.deepcopy(model).train()
            with torch.autocast("cuda"):
                la, ia = ma(batch)
            info["amp_loss_items"] = ia.tolist()
        save_st(D / f"{name}.safetensors", tensors)
        info["sha1"] = {k: sha(v) for k, v in tensors.items()}
        summary["cases"][name] = info
    save_json(D / "summary.json", summary)
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "sha1"} for k, v in summary["cases"].items()}, indent=1))


if __name__ == "__main__":
    main()
