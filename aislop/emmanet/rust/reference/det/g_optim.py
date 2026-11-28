"""(c) optimizer steps and (e) EMA goldens, with the exact ultralytics param grouping and warmup logic.

    python rust/reference/det/g_optim.py      -> data/tmp/det-goldens/optim/

Start state = det_v1.pt built like the trainer builds it (det_v2's real start). Optimizer = BaseTrainer.build_optimizer
(SGD, lr0 0.003, momentum 0.937, nesterov, weight_decay 0.0005 on the 'weight' group only; the scaled decay
0.0005 * 16 * 4 / 64 = 0.0005 for batch 16), LambdaLR with one_cycle(1, 0.05, 5). Each step is
BaseTrainer.optimizer_step without AMP: clip_grad_norm_(all params, 10.0), optimizer.step(), zero_grad, ema.update.
Steps 1-3 are det_v2's real first three iterations (ni = 0, 1, 2: each is an optimizer step because
accumulate = round(interp(ni, [0, nw], [1, 4])) = 1; lr/momentum from the warmup interpolation with nw = 2296);
step 4 is a post-warmup epoch-2 step: 4 batches accumulated (accumulate = 4), lr = 0.003 * lf(1), momentum 0.937.
Batches: batch_b, batch_c, batch_b, then [b, c, b, c] (4 images each, 640x640, train-mode BN)."""
import copy
import json
from types import SimpleNamespace

import numpy as np
import torch

from common import (DET_V1, INPUTS, NAMED, NAMED_BN, OUT, env_info, exact_mode, letterbox_batch, make_batch, param_table,
                    save_json, save_st, sha, trainer_model, v2_args)

D = OUT / "optim"
NB, NW, EPOCHS = 4591, 2296, 5


def build(model, args):
    from ultralytics.engine.trainer import BaseTrainer
    from ultralytics.utils.torch_utils import ModelEMA, one_cycle
    fake = SimpleNamespace(args=args, data={"nc": 2})
    opt = BaseTrainer.build_optimizer(fake, model, name="SGD", lr=args.lr0, momentum=args.momentum,
                                      decay=args.weight_decay * 16 * 4 / args.nbs, iterations=1e5)
    lf = one_cycle(1, args.lrf, EPOCHS)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lf)
    return opt, sched, lf, ModelEMA(model), ModelEMA(model, updates=5000)


def warmup(opt, ni, epoch, lf, args):
    """The trainer's warmup block, verbatim logic (ni <= nw)."""
    xi = [0, NW]
    acc = max(1, int(np.interp(ni, xi, [1, args.nbs / 16]).round()))
    for x in opt.param_groups:
        x["lr"] = np.interp(ni, xi, [args.warmup_bias_lr if x.get("param_group") == "bias" else 0.0,
                                     x["initial_lr"] * lf(epoch)])
        if "momentum" in x:
            x["momentum"] = np.interp(ni, xi, [args.warmup_momentum, args.momentum])
    return acc


def run(batches, dev, args):
    model = trainer_model(DET_V1, dev, args=args).train()
    opt, sched, lf, ema, ema_late = build(model, args)
    sched.last_epoch = -1
    sched.step()                     # start of epoch 0 (the trainer steps the scheduler at every epoch start)
    names = {id(p): n for n, p in model.named_parameters()}
    groups = [{"param_group": g["param_group"], "weight_decay": g["weight_decay"], "nesterov": g["nesterov"],
               "n_params": len(g["params"]), "names": [names[id(p)] for p in g["params"]]} for g in opt.param_groups]
    P = dict(model.named_parameters())
    rec, tens = [], {}
    for k in NAMED:
        tens[f"init.{k}"] = P[k].detach().clone()
    plan = [(0, [0]), (1, [1]), (2, [0]), ("e1", [0, 1, 0, 1])]   # batch index: 0 = batch_b, 1 = batch_c
    for si, (ni, bidx) in enumerate(plan, 1):
        if ni == "e1":
            sched.step()             # start of epoch 1 (no warmup any more: ni > nw)
            for x in opt.param_groups:
                x["momentum"] = args.momentum
            acc, ni_v = 4, NB + 3
        else:
            acc, ni_v = warmup(opt, ni, 0, lf, args), ni
        before = {k: P[k].detach().clone() for k in NAMED}
        items = []
        for b in bidx:
            loss, it = model(batches[b])
            loss.sum().backward()
            items.append(it.tolist())
        total = torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=10.0)
        gnorm_clipped = float(torch.stack([p.grad.norm() for p in model.parameters() if p.grad is not None]).norm())
        opt.step()
        opt.zero_grad()
        ema.update(model)
        ema_late.update(model)
        r = {"step": si, "ni": ni_v, "accumulate": acc, "batches": bidx,
             "lr": {g["param_group"]: float(g["lr"]) for g in opt.param_groups},
             "momentum": {g["param_group"]: float(g["momentum"]) for g in opt.param_groups},
             "loss_items_per_batch": items, "grad_norm_total_preclip": float(total),
             "grad_norm_total_postclip": gnorm_clipped, "clip_coef": min(1.0, 10.0 / (float(total) + 1e-6)),
             "ema_updates": ema.updates, "ema_decay": ema.decay(ema.updates),
             "ema_late_updates": ema_late.updates, "ema_late_decay": ema_late.decay(ema_late.updates)}
        st = opt.state
        for k in NAMED:
            tens[f"step{si}.delta.{k}"] = P[k].detach() - before[k]
            tens[f"step{si}.param.{k}"] = P[k].detach().clone()
            tens[f"step{si}.momentum_buffer.{k}"] = st[P[k]]["momentum_buffer"].clone()
        esd, lsd, msd = ema.ema.state_dict(), ema_late.ema.state_dict(), model.state_dict()
        for k in NAMED:
            tens[f"step{si}.ema.{k}"] = esd[k].clone()
            tens[f"step{si}.ema_late.{k}"] = lsd[k].clone()
        for b in NAMED_BN:
            for s in ("running_mean", "running_var"):
                tens[f"step{si}.model.{b}.{s}"] = msd[f"{b}.{s}"].clone()
                tens[f"step{si}.ema.{b}.{s}"] = esd[f"{b}.{s}"].clone()
            r[f"num_batches_tracked.{b}"] = {"model": int(msd[f"{b}.num_batches_tracked"]),
                                              "ema": int(esd[f"{b}.num_batches_tracked"])}
        rec.append(r)
    return groups, rec, tens


def main():
    dev = exact_mode()
    args = v2_args()
    man = json.loads((INPUTS / "manifest.json").read_text())
    bb, cc = (letterbox_batch(man[k], (640, 640)) for k in ("batch_b", "batch_c"))
    batches = [make_batch(bb[0], bb[2], dev), make_batch(cc[0], cc[2], dev)]
    groups, rec, tens = run(batches, dev, args)
    # the grouping in common.param_table must equal what build_optimizer did
    tbl = {r["name"]: r["group"] for r in param_table(trainer_model(DET_V1, dev, args=args))}
    agree = all(tbl[n] == g["param_group"] for g in groups for n in g["names"])
    _, rec2, tens2 = run(batches, dev, args)
    det = {"tensors_bit_equal": sum(sha(tens[k]) == sha(tens2[k]) for k in tens), "tensors_total": len(tens),
           "max_abs_diff": max(float((tens[k] - tens2[k]).abs().max()) for k in tens),
           "records_equal": json.dumps(rec) == json.dumps(rec2)}
    for bi, b in enumerate(batches):
        for k, v in b.items():
            tens[f"batch{bi}.{k}"] = v
    save_st(D / "steps.safetensors", tens)
    save_json(D / "summary.json", {
        "env": env_info(), "start": "det_v1.pt", "nb": NB, "nw": NW, "epochs": EPOCHS,
        "param_groups": [{k: v for k, v in g.items() if k != "names"} for g in groups],
        "param_group_names": {g["param_group"]: g["names"] for g in groups},
        "grouping_matches_param_table": agree, "steps": rec, "deterministic_rerun": det,
        "ema": {"decay": "0.9999 * (1 - exp(-updates / 2000))", "init": "deepcopy(model).eval() at train start, updates 0",
                "update": "every floating state_dict entry (params AND BN running_mean/var): v = d*v + (1-d)*model_v; "
                          "num_batches_tracked (int64) is never touched",
                "ema_late": "same, but started with updates=5000 (d ~ 0.918) so the averaging is visible"},
        "sha1": {k: sha(v) for k, v in tens.items()}})
    print(json.dumps({"steps": rec, "det": det, "agree": agree}, indent=1)[:6000])


if __name__ == "__main__":
    main()
