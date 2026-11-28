"""Is ultralytics' training data order / augmentation stream a function of args.seed? (item 4 of P0)

    python rust/reference/det/g_dataloader_seed.py      -> data/tmp/det-goldens/dataloader_seed.json

Builds the real train dataloader (build_yolo_dataset + build_dataloader, shuffle, 2 workers, batch 4) over the
24 copied train images three times: after init_seeds(1) (= det_v2's seed 0 + 1), after init_seeds(2)
(= seed 1 + 1), and after init_seeds(2) with train_seed.py's generator offset; compares the first 3 batches'
file order and pixel hashes."""
import ultralytics.data.build as B
from ultralytics.data.build import build_dataloader, build_yolo_dataset
from ultralytics.utils.torch_utils import init_seeds

from common import INPUTS, OUT, save_json, sha, v2_args


def first_batches(seed, offset=0):
    init_seeds(seed)
    B.RANK = -1 + offset
    data = {"names": {0: "animal", 1: "cat"}, "nc": 2, "channels": 3}
    ds = build_yolo_dataset(v2_args(), str(INPUTS / "train" / "images"), 4, data, mode="train", stride=32)
    dl = build_dataloader(ds, 4, 2, shuffle=True, rank=-1)
    out = []
    for k, b in enumerate(dl):
        out.append({"files": [f.rsplit("/", 1)[-1] for f in b["im_file"]], "sha1_img": sha(b["img"])})
        if k == 2:
            break
    B.RANK = -1
    return out


def main():
    a, b, c = first_batches(1), first_batches(2), first_batches(2, 7919)
    a2 = first_batches(1)
    res = {"seed0_vs_seed1_same_files": [x["files"] == y["files"] for x, y in zip(a, b)],
           "seed0_vs_seed1_same_pixels": [x["sha1_img"] == y["sha1_img"] for x, y in zip(a, b)],
           "seed0_rerun_same_pixels": [x["sha1_img"] == y["sha1_img"] for x, y in zip(a, a2)],
           "seed1_with_train_seed_offset_same_files": [x["files"] == y["files"] for x, y in zip(a, c)],
           "batches": {"seed0": a, "seed1": b, "seed1_offset": c}}
    save_json(OUT / "dataloader_seed.json", res)
    print({k: v for k, v in res.items() if k != "batches"})


if __name__ == "__main__":
    main()
