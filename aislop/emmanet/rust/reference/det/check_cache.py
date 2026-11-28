"""Check that ultralytics will READ (not rewrite) the dataset-v2 label caches for det_v2's exact list files.

    python rust/reference/det/check_cache.py runs/det/v2_data/data.yaml

A cache whose hash does not match is rebuilt by YOLODataset.get_labels, which would write into
data/datasets/v2 (read-only for this work): run this before any training/val on these lists."""
import sys
from pathlib import Path

import yaml
from ultralytics.data.base import BaseDataset
from ultralytics.data.dataset import DATASET_CACHE_VERSION
from ultralytics.data.utils import get_hash, img2label_paths, load_dataset_cache_file


def main(data_yaml):
    cfg = yaml.safe_load(Path(data_yaml).read_text())
    ok = True
    for sp in ("train", "val", "test"):
        ds = BaseDataset.__new__(BaseDataset)
        ds.prefix, ds.fraction = "", 1.0
        im_files = BaseDataset.get_img_files(ds, cfg[sp])
        lab = img2label_paths(im_files)
        cp = Path(lab[0]).parent.with_suffix(".cache")
        try:
            c = load_dataset_cache_file(cp)
            match = c["version"] == DATASET_CACHE_VERSION and c["hash"] == get_hash(lab + im_files)
        except FileNotFoundError:
            match = False
        ok &= match
        print(f"{sp}: {len(im_files)} images, cache {cp} {'MATCHES (read only)' if match else 'WOULD BE REWRITTEN'}")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
