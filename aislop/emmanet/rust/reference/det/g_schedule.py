"""(d) LR / momentum / accumulate / EMA-decay schedule per iteration for det_v2's effective args, as a table.

    python rust/reference/det/g_schedule.py      -> data/tmp/det-goldens/schedule/

The loop below is BaseTrainer._do_train's scheduling logic (8.4.51) run on a 3-tensor stand-in model that has one
parameter in each optimizer group (weight / bn / bias), with the real build_optimizer, LambdaLR and one_cycle.
nb = ceil(73454 / 16) = 4591 batches per epoch (drop_last False), nw = max(round(0.5 * nb), 100) = 2296.
Variant 'v2_timed' replays det_v2 itself: time=1.5 h with epochs=8 at the start; after epoch 1 the trainer set
epochs = ceil(5400 s / mean epoch time) = 5 and rebuilt the scheduler (values identical to 'epochs5' because
lf(0) = 1 for any length). det_v2 then stopped inside epoch 5 when 1.5 h ran out (see summary)."""
import csv
import math

import numpy as np
import torch

from common import OUT, save_json, v2_args

D = OUT / "schedule"


def simulate(args, nb: int, epochs: int, timed_first_epochs: int | None = None):
    from ultralytics.engine.trainer import BaseTrainer
    from ultralytics.nn.modules import Conv
    from ultralytics.utils.torch_utils import one_cycle
    from types import SimpleNamespace
    m = Conv(3, 4)
    opt = BaseTrainer.build_optimizer(SimpleNamespace(args=args, data={"nc": 2}), m, name=args.optimizer, lr=args.lr0,
                                      momentum=args.momentum, decay=args.weight_decay * 16 * 4 / args.nbs, iterations=1e5)
    n_ep = timed_first_epochs or epochs
    lf = one_cycle(1, args.lrf, n_ep)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lf)
    sched.last_epoch = -1
    nw = max(round(args.warmup_epochs * nb), 100)
    accumulate = max(round(args.nbs / 16), 1)
    last_opt_step, updates = -1, 0
    rows, logged = [], []
    epoch = 0
    while True:
        sched.step()
        for i in range(nb):
            ni = i + nb * epoch
            if ni <= nw:
                xi = [0, nw]
                accumulate = max(1, int(np.interp(ni, xi, [1, args.nbs / 16]).round()))
                for x in opt.param_groups:
                    x["lr"] = np.interp(ni, xi, [args.warmup_bias_lr if x.get("param_group") == "bias" else 0.0,
                                                 x["initial_lr"] * lf(epoch)])
                    if "momentum" in x:
                        x["momentum"] = np.interp(ni, xi, [args.warmup_momentum, args.momentum])
            step = ni - last_opt_step >= accumulate
            if step:
                last_opt_step = ni
                updates += 1
            g = {x["param_group"]: x for x in opt.param_groups}
            rows.append([epoch, i, ni, accumulate, int(step), float(g["weight"]["lr"]), float(g["bn"]["lr"]),
                         float(g["bias"]["lr"]), float(g["weight"]["momentum"]),
                         int(epoch < n_ep - args.close_mosaic) if not timed_first_epochs else None, updates,
                         0.9999 * (1 - math.exp(-updates / 2000)) if step else None])
        logged.append([float(x["lr"]) for x in opt.param_groups])   # what results.csv logs as lr/pg0..2
        if timed_first_epochs and epoch == 0:
            n_ep = epochs                                            # the time-based recompute after epoch 1
            lf = one_cycle(1, args.lrf, n_ep)
            sched = torch.optim.lr_scheduler.LambdaLR(opt, lr_lambda=lf)
            sched.last_epoch = epoch
        if epoch + 1 >= n_ep:
            break
        epoch += 1
    if timed_first_epochs:
        for r in rows:
            r[9] = int(r[0] < n_ep - args.close_mosaic)
    return rows, logged, nw


def main():
    args = v2_args()
    nb = math.ceil(73454 / 16)
    cols = ["epoch", "i", "ni", "accumulate", "optimizer_step", "lr_weight", "lr_bn", "lr_bias", "momentum",
            "mosaic", "ema_updates_after", "ema_decay_used"]
    rows, logged, nw = simulate(args, nb, 5)
    D.mkdir(parents=True, exist_ok=True)
    with open(D / "det_v2_epochs5.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(cols)
        w.writerows(rows)
    rows_t, logged_t, _ = simulate(args, nb, 5, timed_first_epochs=8)
    same = all(a[:10] == b[:10] for a, b in zip(rows, rows_t)) and len(rows) == len(rows_t)
    csv_lr = [[0.003, 0.003, 0.003], [0.00272785] * 3, [0.00201535] * 3, [0.00113465] * 3, [0.000422151] * 3]  # runs/det/v2/results.csv
    match = all(abs(a - b) <= 5e-6 * max(abs(b), 1e-12) + 1e-9 for la, lb in zip(logged, csv_lr) for a, b in zip(la, lb))
    steps_per_epoch = [sum(r[4] for r in rows if r[0] == e) for e in range(5)]
    # det_v2 stopped inside epoch 5: the last progress line in runs/det/v2_train.log is 3853/4591 and the stop is
    # tested after every optimizer step (every 4th batch there), so its last batch was ~3853-3860.
    stop_i = 3856
    trunc_updates = sum(r[4] for r in rows if r[0] < 4 or (r[0] == 4 and r[1] <= stop_i))
    save_json(D / "summary.json", {
        "args": {k: getattr(args, k) for k in ("lr0", "lrf", "momentum", "weight_decay", "warmup_epochs", "warmup_momentum",
                                               "warmup_bias_lr", "nbs", "cos_lr", "close_mosaic", "optimizer")},
        "batch": 16, "train_images_incl_repeats": 73454, "nb": nb, "nw": nw,
        "weight_decay_effective": args.weight_decay * 16 * 4 / args.nbs,
        "accumulate_after_warmup": 4, "optimizer_steps_per_epoch": steps_per_epoch,
        "total_optimizer_steps_epochs5": sum(steps_per_epoch),
        "lf": "one_cycle(1, lrf, 5): lf(e) = (1 - cos(e*pi/5))/2 * (lrf - 1) + 1, applied per EPOCH (LambdaLR stepped at epoch start)",
        "logged_lr_end_of_epoch": logged, "results_csv_lr": csv_lr, "matches_results_csv": match,
        "timed_variant_identical_schedule": same, "logged_lr_timed": logged_t,
        "det_v2_truncation": {"last_logged_batch_of_epoch5": 3853, "assumed_stop_batch": stop_i,
                              "fraction_of_epoch5": round((stop_i + 1) / nb, 3),
                              "optimizer_steps_approx": trunc_updates,
                              "note": "the exact stop batch is not recorded; it is within a few batches of 3853"},
        "csv": "det_v2_epochs5.csv: one row per batch; lr/momentum are the values used for that batch's step "
               "(set before the forward); ema_decay_used is d(updates) of the EMA update made after that step"})
    print({"matches_results_csv": match, "timed_same": same, "steps_per_epoch": steps_per_epoch, "logged": logged})


if __name__ == "__main__":
    main()
