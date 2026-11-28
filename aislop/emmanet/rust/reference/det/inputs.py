"""Pick and copy the fixed input images of every golden (run once, first): inputs/manifest.json.

batch_a: 4 frozen-test 16:9 images (2 with a cat box, 2 with an animal box) -> letterboxed 384x640
batch_b, batch_c: 4 + 4 frozen-test non-16:9 images with >= 2 boxes -> letterboxed 640x640
aug: 24 train images (16:9 and other shapes, some background) for the augmentation goldens
val: the first 256 val images, for the validator goldens
Selection is a pure function of runs/det/v2_data/*.txt order, so re-running picks the same files."""
from common import INPUTS, copy_inputs, pick_images, save_json


def is169(w, h):
    return w * 9 == h * 16


def main():
    a = (pick_images("test", 2, lambda w, h, r: is169(w, h) and any(x[0] == "1" for x in r))
         + pick_images("test", 2, lambda w, h, r: is169(w, h) and any(x[0] == "0" for x in r)))
    bc = pick_images("test", 8, lambda w, h, r: not is169(w, h) and len(r) >= 2)
    aug = (pick_images("train", 8, lambda w, h, r: is169(w, h) and len(r) >= 1)
           + pick_images("train", 12, lambda w, h, r: not is169(w, h) and len(r) >= 1)
           + pick_images("train", 4, lambda w, h, r: len(r) == 0))
    val = pick_images("val", 256, lambda w, h, r: True)
    man = {"batch_a": copy_inputs(a, "test"), "batch_b": copy_inputs(bc[:4], "test"),
           "batch_c": copy_inputs(bc[4:], "test"), "aug": copy_inputs(aug, "train"), "val": copy_inputs(val, "val"),
           "note": "copies of dataset-v2 images + YOLO label files (class xc yc w h, normalized); file names are the "
                   "dataset uids (hashes)"}
    save_json(INPUTS / "manifest.json", man)
    print({k: len(v) for k, v in man.items() if isinstance(v, list)})


if __name__ == "__main__":
    main()
