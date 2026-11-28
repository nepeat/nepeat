"""det_v2's lineage step again with a seed that reaches the data pipeline (noise band for the Rust gate).

    python rust/reference/det/train_seed.py --seed 1 -- <emmanet.train_det arguments>

ultralytics 8.4.51 seeds every DataLoader's torch.Generator with the constant
6148914691236517205 + RANK (data/build.py build_dataloader), whatever args.seed is: the shuffle order and
every worker's random/np.random seed (seed_worker -> torch.initial_seed()) come from that generator, so
'seed=1' alone would replay det_v2's data order and augmentation draws, and only the GPU's own
nondeterminism (deterministic=False) would differ (see goldens/dataloader_seed.json). This wrapper sets
build.py's module-level RANK (used only in that line) to RANK + 7919 * seed (seed 0 keeps ultralytics'
value), passes seed=<seed> to ultralytics, then runs emmanet.train_det."""
import argparse
import sys

import ultralytics.data.build as B


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, required=True)
    a, rest = ap.parse_known_args()
    if rest and rest[0] == "--":
        rest = rest[1:]
    B.RANK = B.RANK + 7919 * a.seed
    print(f"[train_seed] DataLoader generator seed = 6148914691236517205 + {B.RANK}; ultralytics seed={a.seed}")
    from emmanet import train_det
    return train_det.main(rest + [f"seed={a.seed}"])


if __name__ == "__main__":
    sys.exit(main())
