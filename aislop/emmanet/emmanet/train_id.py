"""Stage 2: Emma identity score on cat crops, a graded and calibrated similarity.

    python -m emmanet.train_id --crops data/datasets/v1/id/crops.jsonl [--name v2]

Spec (owner): real Emma -> high emma %, Emma look-alikes (same coat/build) -> high-ish
but clearly lower than Emma, different-looking cats -> low. So this is NOT a
saturated emma/not-emma classifier:

  * backbone: DINOv2 ViT (timm, pretrained), last --unfreeze-blocks blocks tuned
  * head: MLP -> L2-normalised embedding; score = s * max_k cos(emb, emma_proto_k) + b
    (K sub-prototypes for photo / day / night-IR / pose modes of Emma). The logit is a
    bounded affine map of a cosine, so it cannot run off to +-inf.
  * targets are SOFT and graded by evaluation bucket (id_bucket):
      emma 0.97, strong look-alike 0.65, near look-alike 0.40, other cats
      0.03..0.25 by how Emma-like the frozen backbone finds them (cosine to the mean of
      Emma *photos*, so camera domain does not count as Emma-likeness), clearly
      different coats (CLIP 'different', incl. the outdoor cats) 0.03.
  * sampling: fixed shares per bucket (Emma photos / kitten / Tapo / indoor day / IR;
    strong / near / other / different / home-camera cats), each group inside a bucket
    weighted 1/sqrt(size), so the 6 huge Tapo sessions do not dominate.
  * shortcut fighting (the Tapo bowl says "Emma", all Tapo frames share one scene, and
    almost every non-Emma cat is an internet photo while Emma is mostly NVR video):
      - context swap: with --ctx-p everything outside the cat box is replaced by a
        patch of a home-camera clean plate (median of the camera's frames, or the
        empty Tapo background frames, cut at the rect of a real Emma crop on that
        camera, bowl included) or of a COCO background image. Symmetric for both
        classes, so the scene carries no label.
      - camera-look degradation for every crop: low-res resampling, JPEG, blur,
        grayscale (night IR), random erasing (cutout; collar tag etc.).
  * no hue jitter (coat colour IS identity).
  * model selection on val: bucket-balanced soft-target BCE. Temperature T fitted on
    val (bucket-balanced), threshold for "emma" from val (bucket-balanced Emma recall
    --target-recall). Test is never read here.

Checkpoint: runs/id/<name>/best.pt (+ copy data/weights/id_<name>.pt) holding the
weights, config, T, threshold and val metrics; runs/id/<name>/calibration.json repeats
T + threshold. infer.py/evaluate.py load the checkpoint (load_identity).
"""
from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
import random
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from . import labels as L

MEAN, STD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)


# ---------------------------------------------------------------- model
class IdentityModel(nn.Module):
    def __init__(self, backbone: str = "vit_base_patch14_dinov2.lvd142m", img_size: int = 224,
                 emb_dim: int = 256, n_proto: int = 4, pretrained: bool = True, global_pool: str | None = None):
        super().__init__()
        import timm
        self.cfg = dict(backbone=backbone, img_size=img_size, emb_dim=emb_dim, n_proto=n_proto)
        kw = {}
        if global_pool is not None:  # only stored when set, so older checkpoints' cfg stays as it was
            self.cfg["global_pool"] = kw["global_pool"] = global_pool
        self.backbone = timm.create_model(backbone, pretrained=pretrained, num_classes=0, img_size=img_size, **kw)
        d = self.backbone.num_features
        self.head = nn.Sequential(nn.Linear(d, 512), nn.GELU(), nn.Linear(512, emb_dim))
        self.protos = nn.Parameter(torch.randn(n_proto, emb_dim) * 0.02)
        self.scale = nn.Parameter(torch.tensor(10.0))
        self.bias = nn.Parameter(torch.tensor(-5.0))
        self.register_buffer("temperature", torch.tensor(1.0))

    def features(self, x):
        return self.backbone(x)

    def embed(self, x):
        return F.normalize(self.head(self.features(x)).float(), dim=-1)

    def cos(self, emb):
        return (emb @ F.normalize(self.protos.float(), dim=-1).T).max(dim=-1).values

    def forward(self, x):
        emb = self.embed(x)
        c = self.cos(emb)
        logit = self.scale.clamp(1.0, 40.0) * c + self.bias
        return logit, emb, c

    @torch.no_grad()
    def score(self, x):
        """Calibrated emma probability in [0, 1] for a preprocessed batch."""
        logit, _, _ = self(x)
        return torch.sigmoid(logit / self.temperature)


def eval_transform(img_size: int):
    from torchvision import transforms as T
    return T.Compose([T.Resize((img_size, img_size), interpolation=T.InterpolationMode.BICUBIC),
                      T.ToTensor(), T.Normalize(MEAN, STD)])


def load_identity(path: str | Path, device: str = "cuda"):
    """-> (model in eval mode on device, checkpoint meta dict)."""
    ck = torch.load(path, map_location="cpu", weights_only=False)
    m = IdentityModel(**ck["cfg"], pretrained=False)
    m.load_state_dict({k: v.float() for k, v in ck["state_dict"].items()})
    m.temperature.fill_(ck.get("T", 1.0))
    m.eval().to(device)
    meta = {k: v for k, v in ck.items() if k != "state_dict"}
    return m, meta


@torch.no_grad()
def score_pils(model, pils, img_size: int, device: str = "cuda", batch: int = 64) -> np.ndarray:
    tf = eval_transform(img_size)
    out = []
    for i in range(0, len(pils), batch):
        x = torch.stack([tf(p.convert("RGB")) for p in pils[i:i + batch]]).to(device)
        with torch.autocast("cuda", dtype=torch.bfloat16, enabled=device.startswith("cuda")):
            out.append(model.score(x).float().cpu().numpy())
    return np.concatenate(out) if out else np.zeros(0, np.float32)


# ---------------------------------------------------------------- buckets
EMMA_BUCKETS = ("emma/adult_photo", "emma/kitten", "emma/tapo", "emma/indoor_day", "emma/indoor_ir")
OTHER_BUCKETS = ("other/strong", "other/near", "other/other", "other/different", "other/homecam")
BUCKETS = EMMA_BUCKETS + OTHER_BUCKETS


def id_bucket(r: dict) -> str:
    """Evaluation bucket of an identity crop row (crops.jsonl)."""
    src = str(r.get("source", ""))
    if r["label"] == "emma":
        if r.get("kitten"):
            return "emma/kitten"
        st = r.get("stratum") or ""
        if st == "protect/tapo" or "tapo" in str(r.get("camera", "")).lower():
            return "emma/tapo"
        if st.startswith("protect/") or src.startswith("protect"):
            return "emma/indoor_ir" if r.get("ir") else "emma/indoor_day"
        return "emma/adult_photo"
    if src.startswith("protect"):
        return "other/homecam"
    t = r.get("lookalike_tier")
    if t in ("strong", "near"):
        return f"other/{t}"
    if r.get("lookalike"):
        return "other/near"
    return "other/different" if r.get("different") else "other/other"


# ---------------------------------------------------------------- augmentation
class Degrade:
    """Camera-look degradation on a PIL image: low-res resample, JPEG, both optional."""

    def __init__(self, p_lowres=0.3, p_jpeg=0.3, lowres=(28, 112), q=(20, 85)):
        self.p_lowres, self.p_jpeg, self.lowres, self.q = p_lowres, p_jpeg, lowres, q

    def __call__(self, img):
        import io
        from PIL import Image
        if random.random() < self.p_lowres:
            w, h = img.size
            s = random.randint(*self.lowres) / max(1, min(w, h))
            if s < 1:
                img = img.resize((max(8, int(w * s)), max(8, int(h * s))), Image.BILINEAR).resize((w, h), Image.BILINEAR)
        if random.random() < self.p_jpeg:
            b = io.BytesIO()
            img.save(b, format="JPEG", quality=random.randint(*self.q))
            b.seek(0)
            img = Image.open(b).convert("RGB")
        return img


class LookAug:
    """v3 looks, applied on the PIL crop after the context swap (before train_transform).

    * IR look (grayscale + gamma / contrast change + sensor noise + slight blur), drawn per row with a
      probability by row type: Emma crops that are not already night IR (p_emma), look-alike-ish not-Emma
      cats (near tier or fluffy_light: white / cream / grey long-hairs; p_fluffy) and every other not-Emma
      cat (p_other). The point is that "greyscale + fluffy" must not be an Emma cue: in v2b greyscale was
      mostly Emma (night IR) and a greyscale fluffy white long-hair scored 0.95. With a context swap the IR
      look prefers the IR clean plates (indoor cameras at night), so IR scenes also show not-Emma cats.
    * low light / backlight (symmetric, both classes, p_low): darkened, noisy crops and a bright gradient
      from one side with the cat darkened (a backlit silhouette). Symmetric, so dark is not a cue either way.
    """

    def __init__(self, p_emma=0.15, p_other=0.3, p_fluffy=0.45, p_low=0.15):
        self.p_emma, self.p_other, self.p_fluffy, self.p_low = p_emma, p_other, p_fluffy, p_low

    def p_ir(self, r) -> float:
        if r.get("is_emma"):
            return 0.0 if r.get("ir") else self.p_emma
        if r.get("fluffy_light") or r.get("bucket") == "other/near":
            return self.p_fluffy
        return self.p_other

    @staticmethod
    def ir_look(img):
        from PIL import Image, ImageFilter, ImageOps
        a = np.asarray(ImageOps.grayscale(img), np.float32) / 255.0
        a = a ** random.uniform(0.7, 1.4)
        m = a.mean()
        a = (a - m) * random.uniform(0.6, 1.1) + m + random.uniform(-0.08, 0.08)
        a = a + np.random.normal(0, random.uniform(0.005, 0.04), a.shape).astype(np.float32)
        im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).convert("RGB")
        if random.random() < 0.5:
            im = im.filter(ImageFilter.GaussianBlur(random.uniform(0.3, 1.2)))
        return im

    @staticmethod
    def low_light(img):
        from PIL import Image
        a = np.asarray(img, np.float32) / 255.0
        if random.random() < 0.5:                       # dim room: darker, gamma, noise
            a = (a ** random.uniform(1.2, 2.2)) * random.uniform(0.3, 0.7)
        else:                                           # backlight: dark subject, bright gradient from one side
            a = a ** random.uniform(1.5, 3.0) * random.uniform(0.4, 0.8)
            h, w = a.shape[:2]
            ax = np.linspace(0, 1, w if random.random() < 0.5 else h, dtype=np.float32)
            if random.random() < 0.5:
                ax = ax[::-1]
            g = ax[None, :, None] if ax.size == w else ax[:, None, None]
            g = np.clip((g - random.uniform(0.2, 0.6)) * random.uniform(1.5, 3.0), 0, 1) * random.uniform(0.4, 0.9)
            a = a * (1 - g) + g
        a = a + np.random.normal(0, random.uniform(0.005, 0.03), a.shape).astype(np.float32)
        return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))

    def __call__(self, img, ir: bool):
        if ir:
            img = self.ir_look(img)
        if random.random() < self.p_low:
            img = self.low_light(img)
        return img


def train_transform(img_size: int, erase_p: float = 0.3, gray_p: float = 0.2, degrade: bool = True,
                    p_lowres: float = 0.3, lowres=(28, 112)):
    from torchvision import transforms as T
    return T.Compose([
        *([Degrade(p_lowres=p_lowres, lowres=tuple(lowres))] if degrade else []),
        T.RandomResizedCrop(img_size, scale=(0.45, 1.0), ratio=(0.8, 1.25),
                            interpolation=T.InterpolationMode.BICUBIC),
        T.RandomHorizontalFlip(),
        T.RandomApply([T.ColorJitter(brightness=0.3, contrast=0.3, saturation=0.15, hue=0.0)], p=0.8),
        T.RandomGrayscale(p=gray_p),                    # NVR night IR is grayscale; both classes
        T.RandomApply([T.GaussianBlur(5, sigma=(0.1, 1.5))], p=0.2),
        T.RandomRotation(10, interpolation=T.InterpolationMode.BILINEAR),
        T.ToTensor(), T.Normalize(MEAN, STD),
        T.RandomErasing(p=erase_p, scale=(0.02, 0.12), ratio=(0.3, 3.3), value="random"),
    ])


# ---------------------------------------------------------------- context (scene) pool
CTX_DIR = L.DATA_ROOT / "cache" / "id_ctx"


def crop_rect(xyxy, W, H, pad: float = 0.10, square: bool = True):
    """The pixel rect build_dataset.crop_box cuts (same arithmetic)."""
    x1, y1, x2, y2 = xyxy
    w, h = x2 - x1, y2 - y1
    x1, x2 = x1 - pad * w, x2 + pad * w
    y1, y2 = y1 - pad * h, y2 + pad * h
    if square:
        s = max(x2 - x1, y2 - y1)
        cx, cy = (x1 + x2) / 2, (y1 + y2) / 2
        x1, x2, y1, y2 = cx - s / 2, cx + s / 2, cy - s / 2, cy + s / 2
    x1, y1 = max(0, int(round(x1))), max(0, int(round(y1)))
    x2, y2 = min(W, int(round(x2))), min(H, int(round(y2)))
    return x1, y1, max(x2, x1 + 1), max(y2, y1 + 1)


def source_sizes(rows, workers: int = 16) -> dict:
    """src_path -> (W, H) as displayed, cached in data/cache/id_ctx/sizes.json."""
    from concurrent.futures import ThreadPoolExecutor
    CTX_DIR.mkdir(parents=True, exist_ok=True)
    f = CTX_DIR / "sizes.json"
    sizes = json.loads(f.read_text()) if f.exists() else {}
    need = sorted({r["src_path"] for r in rows if r.get("src_path") and r["src_path"] not in sizes})
    if need:
        with ThreadPoolExecutor(workers) as ex:
            for p, wh in zip(need, ex.map(lambda p: L.image_size(p), need)):
                sizes[p] = list(wh)
        f.write_text(json.dumps(sizes))
    return sizes


def attach_rects(rows, workers: int = 16):
    sizes = source_sizes(rows, workers)
    for r in rows:
        W, H = sizes[r["src_path"]]
        r["src_wh"] = (W, H)
        r["rect"] = crop_rect(r["xyxy"], W, H)


def build_context_pool(train_rows, dataset_dir: Path, n_frames: int = 48) -> dict:
    """Clean plates per home camera (median of its train frames, day and IR separately),
    the empty Tapo background frames, crop-rect distributions per camera, COCO backgrounds."""
    import numpy as np
    from PIL import Image
    plates_dir = CTX_DIR / "plates"
    plates_dir.mkdir(parents=True, exist_ok=True)
    by_cam = defaultdict(list)
    for r in train_rows:
        if str(r.get("source", "")).startswith("protect") and r.get("camera"):
            by_cam[(r["camera"], bool(r.get("ir")))].append(r)
    pool = {"plates": [], "coco": [], "tapo_bg": []}
    for (cam, ir), rs in sorted(by_cam.items()):
        rects = [((r["rect"][0] / r["src_wh"][0]), (r["rect"][1] / r["src_wh"][1]),
                  (r["rect"][2] / r["src_wh"][0]), (r["rect"][3] / r["src_wh"][1])) for r in rs]
        key = "".join(ch if ch.isalnum() else "_" for ch in f"{cam}_{'ir' if ir else 'day'}")
        pf = plates_dir / f"{key}.jpg"
        srcs = sorted({r["src_path"] for r in rs})
        if len(srcs) < 12:
            continue
        if not pf.exists():
            pick = [srcs[int(i * len(srcs) / min(n_frames, len(srcs)))] for i in range(min(n_frames, len(srcs)))]
            ims = []
            for p in pick:
                im = L.open_image(p)
                im = im.resize((960, int(960 * im.height / im.width)), Image.BILINEAR)
                if ims and im.size != (ims[0].shape[1], ims[0].shape[0]):
                    continue
                ims.append(np.asarray(im))
            med = np.median(np.stack(ims), axis=0).astype(np.uint8)
            Image.fromarray(med).save(pf, quality=92)
        pool["plates"].append({"camera": cam, "ir": ir, "path": str(pf), "rects": rects,
                               "is_tapo": "tapo" in cam.lower(), "n": len(rs)})
    man = dataset_dir / "manifests" / "train.jsonl"
    if man.exists():
        for line in open(man):
            d = json.loads(line)
            if d.get("label") != "background":
                continue
            if d["source"] == "protect":
                if L.stable_hash(d["path"]) % 2 == 0:      # odd half is kept for evaluate's empty-scene check
                    pool["tapo_bg"].append(d["path"])
            elif d["source"].startswith("public/coco"):
                pool["coco"].append(d["path"])
    return pool


class ContextSwap:
    """Replace everything outside the cat box of a crop with a scene patch."""

    def __init__(self, pool: dict, p: float, p_home: float = 0.6):
        self.pool, self.p, self.p_home = pool, p, p_home
        self._cache = {}
        tapo = [x for x in pool["plates"] if x["is_tapo"]]
        self.tapo_rects = [r for x in tapo for r in x["rects"]]
        pl = pool["plates"]
        # camera weights: Tapo + indoor cameras (Emma's scenes) dominate, outdoor less
        self.plate_w = np.array([3.0 if x["is_tapo"] else (2.0 if x["n"] > 100 else 1.0) for x in pl], float)
        self.plate_w /= self.plate_w.sum() if len(pl) else 1

    def _img(self, path):
        im = self._cache.get(path)
        if im is None:
            im = L.open_image(path)
            if max(im.size) > 1280:
                s = 1280 / max(im.size)
                im = im.resize((int(im.width * s), int(im.height * s)))
            if len(self._cache) >= 6:            # per dataloader worker; keep host RAM bounded
                self._cache.pop(next(iter(self._cache)))
            self._cache[path] = im
        return im

    def patch(self, size, p_home: float | None = None, ir: bool = False):
        w, h = size
        irp = [x for x in self.pool["plates"] if x["ir"]]
        if ir and irp and random.random() < 0.6:        # IR look -> mostly a night-IR home scene
            x = random.choice(irp)
            im = self._img(x["path"])
            rect = random.choice(x["rects"])
            W, H = im.size
            box = (int(rect[0] * W), int(rect[1] * H), max(int(rect[2] * W), int(rect[0] * W) + 4),
                   max(int(rect[3] * H), int(rect[1] * H) + 4))
            return im.crop(box).resize((w, h))
        if random.random() < (self.p_home if p_home is None else p_home) and (self.pool["plates"] or self.pool["tapo_bg"]):
            if self.pool["tapo_bg"] and self.tapo_rects and random.random() < 0.3:
                im = self._img(random.choice(self.pool["tapo_bg"]))
                rect = random.choice(self.tapo_rects)
            else:
                x = self.pool["plates"][np.random.choice(len(self.pool["plates"]), p=self.plate_w)]
                im = self._img(x["path"])
                rect = random.choice(x["rects"])
            W, H = im.size
            box = (int(rect[0] * W), int(rect[1] * H), max(int(rect[2] * W), int(rect[0] * W) + 4),
                   max(int(rect[3] * H), int(rect[1] * H) + 4))
        else:
            im = self._img(random.choice(self.pool["coco"]))
            W, H = im.size
            s = int(min(W, H) * random.uniform(0.3, 1.0))
            x0, y0 = random.randint(0, W - s), random.randint(0, H - s)
            box = (x0, y0, x0 + s, y0 + s)
        return im.crop(box).resize((w, h))

    def __call__(self, img, row, ir: bool = False):
        if random.random() >= self.p or "rect" not in row:
            return img
        rx1, ry1, rx2, ry2 = row["rect"]
        s = img.width / max(1, rx2 - rx1)
        bx1, by1, bx2, by2 = row["xyxy"]
        m = random.uniform(0.0, 0.04)                 # keep a hair of the box border sometimes
        bw, bh = bx2 - bx1, by2 - by1
        b = (max(0, int((bx1 - m * bw - rx1) * s)), max(0, int((by1 - m * bh - ry1) * s)),
             min(img.width, int((bx2 + m * bw - rx1) * s)), min(img.height, int((by2 + m * bh - ry1) * s)))
        if b[2] - b[0] < 4 or b[3] - b[1] < 4 or (b[2] - b[0]) * (b[3] - b[1]) > 0.97 * img.width * img.height:
            return img
        bg = self.patch(img.size, ir=ir)
        bg.paste(img.crop(b), b[:2])
        return bg


# ---------------------------------------------------------------- data
class CropSet(torch.utils.data.Dataset):
    def __init__(self, rows, tf, ctx: ContextSwap | None = None, look: LookAug | None = None):
        self.rows, self.tf, self.ctx, self.look = rows, tf, ctx, look

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, i):
        from PIL import Image
        r = self.rows[i]
        ir = self.look is not None and random.random() < self.look.p_ir(r)
        if r.get("empty"):                       # an empty home scene at an Emma crop rect: no cat at all
            img = self.ctx.patch((336, 336), p_home=0.9, ir=ir)
            if self.look is not None:
                img = self.look(img, ir)
            return self.tf(img), torch.tensor(r["target"], dtype=torch.float32), i
        img = Image.open(L.resolve_path(r["path"])).convert("RGB")
        if self.ctx is not None:
            img = self.ctx(img, r, ir=ir)
        if self.look is not None:
            img = self.look(img, ir)
        return self.tf(img), torch.tensor(r.get("target", float(r["is_emma"])), dtype=torch.float32), i


def read_crops(path: Path) -> list[dict]:
    rows = [json.loads(l) for l in open(path) if l.strip()]
    for r in rows:
        r["is_emma"] = r["label"] == "emma"
        r["lookalike"] = bool(r.get("lookalike")) and not r["is_emma"]
        r["bucket"] = id_bucket(r)
    return rows


DEFAULT_SHARES = ("emma/adult_photo=0.33,emma/kitten=0.08,emma/tapo=0.17,emma/indoor_day=0.26,emma/indoor_ir=0.16,"
                  "other/strong=0.12,other/near=0.22,other/other=0.28,other/different=0.28,other/homecam=0.10,other/empty=0.06")


def sampler_weights(rows, shares: str = DEFAULT_SHARES) -> np.ndarray:
    """Each Emma bucket / not-Emma bucket gets its share of its half of the draws; inside a bucket
    each group is down-weighted by 1/sqrt(size)."""
    sh = {k: float(v) for k, v in (x.split("=") for x in shares.split(","))}
    gsize = Counter((r["bucket"], r["group"]) for r in rows)
    w = np.array([1.0 / math.sqrt(gsize[(r["bucket"], r["group"])]) for r in rows])
    b = np.array([r["bucket"] for r in rows])
    present = set(b)
    keys = set(sh) | present
    for half in (sorted(k for k in keys if k.startswith("emma/")), sorted(k for k in keys if not k.startswith("emma/"))):
        tot = sum(sh.get(k, 0.0) for k in half if k in present)
        for k in half:
            m = b == k
            if m.any() and tot > 0:
                w[m] *= 0.5 * sh.get(k, 0.0) / tot / w[m].sum()
    return w


@torch.no_grad()
def run_eval(model, rows, img_size, device, batch=128, workers=8, raw=False):
    dl = torch.utils.data.DataLoader(CropSet(rows, eval_transform(img_size)), batch_size=batch,
                                     num_workers=workers, shuffle=False)
    model.eval()
    logits, embs = [], []
    for x, _, _ in dl:
        with torch.autocast("cuda", dtype=torch.bfloat16):
            if raw:
                embs.append(F.normalize(model.features(x.to(device, non_blocking=True)).float(), dim=-1).cpu())
                continue
            lg, _, _ = model(x.to(device, non_blocking=True))
        logits.append(lg.float().cpu())
    if raw:
        return torch.cat(embs).numpy()
    return torch.cat(logits).numpy()


def assign_targets(rows, cos, ref_other_cos, a):
    """Graded soft target per row (see module doc). cos: frozen-backbone cosine to the Emma-photo mean."""
    ref = np.sort(ref_other_cos)
    for r, c in zip(rows, cos):
        b = r["bucket"]
        if r["is_emma"]:
            t = a.emma_target
        elif b == "other/strong":
            t = a.strong_target
        elif b == "other/near":
            t = a.near_target
        elif r.get("different"):
            t = a.different_target
        else:
            pct = np.searchsorted(ref, c) / max(1, len(ref))
            t = a.neg_floor + (a.other_ceil - a.neg_floor) * pct ** a.neg_gamma
        r["target"], r["teacher_cos"] = float(t), float(c)


def fit_temperature(logits: np.ndarray, targets: np.ndarray, weights: np.ndarray | None = None) -> float:
    lg, tg = torch.tensor(logits), torch.tensor(targets)
    wt = torch.tensor(weights if weights is not None else np.ones_like(targets), dtype=torch.float32)
    logT = torch.zeros(1, requires_grad=True)
    opt = torch.optim.LBFGS([logT], lr=0.1, max_iter=100)

    def closure():
        opt.zero_grad()
        loss = (F.binary_cross_entropy_with_logits(lg / logT.exp(), tg, reduction="none") * wt).sum() / wt.sum()
        loss.backward()
        return loss
    opt.step(closure)
    return float(logT.exp().clamp(0.25, 4.0))


def bucket_weights(rows) -> np.ndarray:
    """Weights that give every bucket the same total (bucket-balanced means)."""
    c = Counter(r["bucket"] for r in rows)
    return np.array([1.0 / c[r["bucket"]] for r in rows], np.float32)


def choose_threshold(scores, rows, target_recall: float, lo: float = 0.5, hi: float = 0.95) -> float:
    """Emma threshold from val: q_e = highest threshold whose bucket-balanced Emma recall is >=
    target_recall; q_n = the highest per-bucket p99 of the not-Emma buckets (strong look-alikes
    included). If q_n < q_e the threshold sits halfway between them (margin on both sides),
    else at q_e. Clipped to [lo, hi]."""
    s = np.asarray(scores)
    e = np.array([r["is_emma"] for r in rows])
    if not e.any():
        return 0.5
    bw = bucket_weights([r for r in rows if r["is_emma"]])
    se = s[e]
    q_e = lo
    for t in np.linspace(0.30, 0.99, 691):
        if float((bw * (se >= t)).sum() / bw.sum()) >= target_recall:
            q_e = float(t)
    nb = defaultdict(list)
    for v, r in zip(s, rows):
        if not r["is_emma"]:
            nb[r["bucket"]].append(v)
    q_n = max((float(np.percentile(v, 99)) for v in nb.values() if len(v) >= 5), default=0.0)
    thr = (q_e + q_n) / 2 if q_n < q_e else q_e
    return float(min(hi, max(lo, thr)))


def balanced_bce(logits, rows, T: float = 1.0) -> float:
    t = np.array([r["target"] for r in rows], np.float32)
    w = bucket_weights(rows)
    l = F.binary_cross_entropy_with_logits(torch.tensor(logits) / T, torch.tensor(t), reduction="none").numpy()
    return float((l * w).sum() / w.sum())


def bucket_medians(scores, rows) -> dict:
    d = defaultdict(list)
    for s, r in zip(scores, rows):
        d[r["bucket"]].append(float(s))
    return {k: round(float(np.median(v)), 3) for k, v in sorted(d.items())}


def save_plots(out: Path, scores, is_emma, look, thr):
    try:
        import matplotlib
        matplotlib.use("Agg")
        import matplotlib.pyplot as plt
        from sklearn.metrics import precision_recall_curve, roc_curve
    except Exception:  # noqa: BLE001
        return
    fig, ax = plt.subplots(1, 3, figsize=(16, 4.5))
    for name, neg in (("vs other", ~is_emma & ~look), ("vs look-alike", ~is_emma & look), ("vs all", ~is_emma)):
        m = is_emma | neg
        if is_emma.any() and neg.any():
            fpr, tpr, _ = roc_curve(is_emma[m], scores[m])
            ax[0].plot(fpr, tpr, label=name)
            p, r, _ = precision_recall_curve(is_emma[m], scores[m])
            ax[1].plot(r, p, label=name)
    ax[0].set(title="ROC (emma positive)", xlabel="FPR", ylabel="TPR")
    ax[1].set(title="PR (emma positive)", xlabel="recall", ylabel="precision")
    bins = np.linspace(0, 1, 41)
    for name, m in (("emma", is_emma), ("look-alike", ~is_emma & look), ("other cat", ~is_emma & ~look)):
        if m.any():
            ax[2].hist(scores[m], bins=bins, alpha=0.5, label=f"{name} (n={m.sum()})", density=True)
    ax[2].axvline(thr, color="k", ls="--", label=f"threshold {thr:.2f}")
    ax[2].set(title="emma score by bucket", xlabel="emma probability")
    for a_ in ax:
        a_.legend()
    fig.tight_layout()
    fig.savefig(out / "id_curves.png", dpi=110)
    plt.close(fig)


# ---------------------------------------------------------------- main
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--crops", default=str(L.DATA_ROOT / "datasets" / "v1" / "id" / "crops.jsonl"))
    ap.add_argument("--name", default="v1")
    ap.add_argument("--backbone", default="vit_base_patch14_dinov2.lvd142m",
                    help="timm name; vit_small_patch14_dinov2.lvd142m for speed, vit_large_... for accuracy")
    ap.add_argument("--global-pool", default=None,
                    help="timm global_pool override (default: the model's own; DINOv2 = 'token' (CLS), timm's DINOv3 = 'avg')")
    ap.add_argument("--img-size", type=int, default=224)
    ap.add_argument("--emb-dim", type=int, default=256)
    ap.add_argument("--n-proto", type=int, default=4, help="Emma sub-prototypes (photo/day/IR/pose modes)")
    ap.add_argument("--unfreeze-blocks", type=int, default=4, help="last N ViT blocks trained (0 = head only)")
    ap.add_argument("--epochs", type=int, default=10)
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--samples-per-epoch", type=int, default=0, help="0 = len(train)")
    ap.add_argument("--lr-head", type=float, default=1e-3)
    ap.add_argument("--lr-backbone", type=float, default=2e-5)
    ap.add_argument("--wd", type=float, default=0.05)
    ap.add_argument("--emma-target", type=float, default=0.97)
    ap.add_argument("--strong-target", type=float, default=0.65)
    ap.add_argument("--near-target", type=float, default=0.40)
    ap.add_argument("--different-target", type=float, default=0.03)
    ap.add_argument("--neg-floor", type=float, default=0.03)
    ap.add_argument("--other-ceil", type=float, default=0.25, help="target of the most Emma-like 'other' cat")
    ap.add_argument("--neg-gamma", type=float, default=2.0)
    ap.add_argument("--shares", default=DEFAULT_SHARES, help="sampling share per bucket (within its half)")
    ap.add_argument("--ctx-p", type=float, default=0.5, help="context-swap probability (0 = off)")
    ap.add_argument("--erase-p", type=float, default=0.3)
    ap.add_argument("--empty-n", type=int, default=0,
                    help="pseudo rows of empty home scenes (clean plates / Tapo bg cut at Emma rects) as not-Emma; needs --ctx-p > 0")
    ap.add_argument("--empty-target", type=float, default=0.02)
    ap.add_argument("--gray-p", type=float, default=0.2)
    ap.add_argument("--no-degrade", action="store_true")
    ap.add_argument("--lowres-p", type=float, default=0.3, help="Degrade: low-res resample probability")
    ap.add_argument("--lowres-min", type=int, default=28, help="Degrade: smallest resampled short side (px)")
    ap.add_argument("--ir-p-emma", type=float, default=0.0, help="v3 IR look on Emma crops that are not night IR (0 = off)")
    ap.add_argument("--ir-p-other", type=float, default=0.0, help="v3 IR look on not-Emma cats")
    ap.add_argument("--ir-p-fluffy", type=float, default=0.0, help="v3 IR look on near / fluffy_light not-Emma cats")
    ap.add_argument("--lowlight-p", type=float, default=0.0, help="v3 low-light / backlight look, both classes")
    ap.add_argument("--target-recall", type=float, default=0.95, help="bucket-balanced val Emma recall for the threshold")
    ap.add_argument("--cv-k", type=int, default=0, help="k-fold hold-out of the strong look-alike TRAIN crops (0 = off)")
    ap.add_argument("--cv-fold", type=int, default=0)
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--device", default="cuda")
    ap.add_argument("--project", default=str(L.PROJECT_DIR / "runs" / "id"))
    ap.add_argument("--no-copy-weights", action="store_true", help="do not copy best.pt to data/weights/")
    ap.add_argument("--seed", type=int, default=0)
    a = ap.parse_args(argv)
    from .evaluate import identity_report

    random.seed(a.seed)
    torch.manual_seed(a.seed)
    np.random.seed(a.seed)
    torch.backends.cuda.matmul.allow_tf32 = True
    out = Path(a.project) / a.name
    out.mkdir(parents=True, exist_ok=True)
    rows = read_crops(Path(a.crops))
    split = defaultdict(list)
    for r in rows:
        split[r["split"]].append(r)
    tr, va = split["train"], split["val"]
    held = []
    if a.cv_k > 0:
        held = [r for r in tr if r["bucket"] == "other/strong" and L.stable_hash(r["group"]) % a.cv_k == a.cv_fold]
        hs = {id(r) for r in held}
        tr = [r for r in tr if id(r) not in hs]
        print(f"[train_id] cv fold {a.cv_fold}/{a.cv_k}: {len(held)} strong train crops held out")
    for nm, rs in (("train", tr), ("val", va)):
        print(f"[train_id] {nm}: {dict(sorted(Counter(r['bucket'] for r in rs).items()))}")
    if not any(r["is_emma"] for r in tr) or all(r["is_emma"] for r in tr):
        print("[train_id] need both emma and other_cat crops in train", file=sys.stderr)
        return 1
    dev = a.device
    model = IdentityModel(a.backbone, a.img_size, a.emb_dim, a.n_proto, global_pool=a.global_pool).to(dev)
    pc = getattr(model.backbone, "pretrained_cfg", {}) or {}
    if tuple(pc.get("mean", MEAN)) != MEAN or tuple(pc.get("std", STD)) != STD:
        print(f"[train_id] {a.backbone} expects mean/std {pc.get('mean')}/{pc.get('std')}, but eval_transform, infer and the "
              f"ONNX export use {MEAN}/{STD}", file=sys.stderr)
        return 1
    ps = getattr(getattr(model.backbone, "patch_embed", None), "patch_size", (1,))
    if a.img_size % int(ps[0] if isinstance(ps, (tuple, list)) else ps):
        print(f"[train_id] --img-size {a.img_size} is not a multiple of the patch size", file=sys.stderr)
        return 1

    # freeze all but the last N blocks
    for p in model.backbone.parameters():
        p.requires_grad = False
    blocks = getattr(model.backbone, "blocks", [])
    tuned = list(blocks[len(blocks) - a.unfreeze_blocks:]) if a.unfreeze_blocks > 0 else []
    if a.unfreeze_blocks > 0:
        tuned.append(model.backbone.norm)
    for m in tuned:
        for p in m.parameters():
            p.requires_grad = True

    # ---- soft targets from the frozen backbone (Emma-photo mean as the reference)
    t0 = time.time()
    allr = tr + va + held
    feats = run_eval(model, allr, a.img_size, dev, workers=a.workers, raw=True)
    ph = np.array([r["bucket"] == "emma/adult_photo" for r in tr] + [False] * (len(va) + len(held)))
    proto = feats[ph].mean(0)
    proto /= np.linalg.norm(proto) + 1e-8
    cos = feats @ proto
    ref = np.array([c for r, c in zip(tr, cos[:len(tr)]) if r["bucket"] in ("other/other", "other/homecam")
                    and not r.get("different")])
    assign_targets(allr, cos, ref, a)
    med_t = {}
    for b in BUCKETS:
        v = [r["target"] for r in tr if r["bucket"] == b]
        if v:
            med_t[b] = (round(float(np.median(v)), 3), round(float(np.max(v)), 3))
    print(f"[train_id] soft targets in {time.time() - t0:.0f}s (median, max): {med_t}")

    # ---- context pool (scene swap)
    ctx = None
    if a.ctx_p > 0:
        t0 = time.time()
        attach_rects(tr, a.workers)
        pool = build_context_pool(tr, Path(a.crops).parent.parent)
        print(f"[train_id] context pool in {time.time() - t0:.0f}s: {len(pool['plates'])} plates "
              f"({', '.join(x['camera'] + ('/ir' if x['ir'] else '') for x in pool['plates'])}), "
              f"{len(pool['tapo_bg'])} Tapo bg frames, {len(pool['coco'])} COCO bgs")
        ctx = ContextSwap(pool, a.ctx_p)
        if a.empty_n > 0:
            tr = tr + [{"path": None, "label": "other_cat", "bucket": "other/empty", "group": f"empty:{i}",
                        "is_emma": False, "lookalike": False, "empty": True, "target": a.empty_target}
                       for i in range(a.empty_n)]
            print(f"[train_id] + {a.empty_n} empty-scene pseudo rows (target {a.empty_target})")
        (out / "context_pool.json").write_text(json.dumps({k: (v if k != "plates" else [
            {kk: vv for kk, vv in x.items() if kk != "rects"} | {"n_rects": len(x["rects"])} for x in v])
            for k, v in pool.items() if k != "coco"} | {"coco": len(pool["coco"])}, indent=1))

    # ---- init prototypes from the head's view of Emma crops (spread over buckets)
    with torch.no_grad():
        model.eval()
        rng = random.Random(a.seed)
        emma_rows = []
        for b in EMMA_BUCKETS:
            xs = [r for r in tr if r["bucket"] == b]
            rng.shuffle(xs)
            emma_rows += xs[:128]
        dl = torch.utils.data.DataLoader(CropSet(emma_rows, eval_transform(a.img_size)), batch_size=128,
                                         num_workers=a.workers)
        embs = []
        for x, _, _ in dl:
            with torch.autocast("cuda", dtype=torch.bfloat16):
                embs.append(model.embed(x.to(dev)).float())
        e = torch.cat(embs)
        bks = [r["bucket"] for r in emma_rows]
        init = []
        for b in EMMA_BUCKETS[:a.n_proto]:
            m = torch.tensor([x == b for x in bks], device=e.device)
            if m.any():
                init.append(F.normalize(e[m].mean(0), dim=-1))
        while len(init) < a.n_proto:
            init.append(e[torch.randint(len(e), (1,))].squeeze(0))
        model.protos.copy_(torch.stack(init[:a.n_proto]))

    w = sampler_weights(tr, a.shares)
    n_ep = a.samples_per_epoch or len(tr)
    sampler = torch.utils.data.WeightedRandomSampler(torch.tensor(w, dtype=torch.double), n_ep, replacement=True)
    tf = train_transform(a.img_size, a.erase_p, a.gray_p, not a.no_degrade, a.lowres_p, (a.lowres_min, 112))
    look = None
    if a.ir_p_emma > 0 or a.ir_p_other > 0 or a.ir_p_fluffy > 0 or a.lowlight_p > 0:
        look = LookAug(a.ir_p_emma, a.ir_p_other, a.ir_p_fluffy, a.lowlight_p)
        print(f"[train_id] looks: IR p emma {a.ir_p_emma} / other {a.ir_p_other} / near+fluffy {a.ir_p_fluffy}, "
              f"low light {a.lowlight_p}; low-res p {a.lowres_p} down to {a.lowres_min} px")
    dl = torch.utils.data.DataLoader(CropSet(tr, tf, ctx, look), batch_size=a.batch,
                                     sampler=sampler, num_workers=a.workers, drop_last=True,
                                     pin_memory=True, persistent_workers=a.workers > 0)
    head_params = list(model.head.parameters()) + [model.protos, model.scale, model.bias]
    bb_params = [p for p in model.backbone.parameters() if p.requires_grad]
    opt = torch.optim.AdamW([{"params": head_params, "lr": a.lr_head},
                             {"params": bb_params, "lr": a.lr_backbone}], weight_decay=a.wd)
    steps = max(1, a.epochs * len(dl))
    warm = max(1, len(dl) // 2)
    sched = torch.optim.lr_scheduler.LambdaLR(
        opt, lambda s: min(1.0, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1.0, s / steps))))

    best, history = None, []
    for ep in range(a.epochs):
        model.train()
        tl, n, t0 = 0.0, 0, time.time()
        for x, y, _ in dl:
            x, y = x.to(dev, non_blocking=True), y.to(dev, non_blocking=True)
            with torch.autocast("cuda", dtype=torch.bfloat16):
                logit, _, _ = model(x)
            loss = F.binary_cross_entropy_with_logits(logit.float(), y)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
            sched.step()
            tl += float(loss.detach()) * len(x)
            n += len(x)
        rec = {"epoch": ep, "train_loss": round(tl / max(1, n), 4), "scale": round(float(model.scale), 3),
               "bias": round(float(model.bias), 3), "sec": round(time.time() - t0)}
        if va:
            lg = run_eval(model, va, a.img_size, dev, workers=a.workers)
            rec["val_bal_bce"] = round(balanced_bce(lg, va), 4)
            s = 1 / (1 + np.exp(-lg))
            rep = identity_report(s, np.array([r["is_emma"] for r in va]), np.array([r["lookalike"] for r in va]), 0.5)
            rec["val_auroc_emma_vs_all"] = round(rep["auroc"]["emma_vs_all"] or 0, 4)
            rec["val_auroc_emma_vs_lookalike"] = round(rep["auroc"]["emma_vs_lookalike"] or 0, 4)
            rec["val_medians"] = bucket_medians(s, va)
            key = -rec["val_bal_bce"]
        else:
            key = ep
        history.append(rec)
        print(f"[train_id] {json.dumps(rec)}", flush=True)
        if best is None or key > best[0]:
            best = (key, ep, {k: v.detach().clone() for k, v in model.state_dict().items()})

    model.load_state_dict(best[2])
    T, thr, report = 1.0, 0.5, {}
    if va:
        lg = run_eval(model, va, a.img_size, dev, workers=a.workers)
        vt = np.array([r["target"] for r in va], dtype=np.float32)
        T = fit_temperature(lg, vt, bucket_weights(va))
        s = 1 / (1 + np.exp(-lg / T))
        is_e = np.array([r["is_emma"] for r in va])
        look = np.array([r["lookalike"] for r in va])
        thr = choose_threshold(s, va, a.target_recall)
        report = identity_report(s, is_e, look, thr, sources=[r["source"] for r in va])
        report["bucket_medians"] = bucket_medians(s, va)
        save_plots(out, s, is_e, look, thr)
        with open(out / "val_scores.jsonl", "w") as f:
            for r, v, lgt in zip(va, s, lg):
                f.write(json.dumps({"path": r["path"], "bucket": r["bucket"], "target": round(r["target"], 4),
                                    "logit": round(float(lgt), 4), "score": round(float(v), 4)}) + "\n")
    model.temperature.fill_(T)
    if held:
        lg = run_eval(model, held, a.img_size, dev, workers=a.workers)
        with open(out / "oof_strong.jsonl", "w") as f:
            for r, lgt in zip(held, lg):
                f.write(json.dumps({"path": r["path"], "group": r["group"], "bucket": r["bucket"],
                                    "score": round(float(1 / (1 + np.exp(-lgt / T))), 4)}) + "\n")
    ck = {"cfg": model.cfg, "state_dict": {k: (v.half() if v.is_floating_point() else v) for k, v in model.state_dict().items()},
          "T": T, "threshold": thr, "best_epoch": best[1], "history": history, "val_report": report,
          "args": vars(a), "crops": str(a.crops)}
    torch.save(ck, out / "best.pt")
    dst = L.DATA_ROOT / "weights" / f"id_{a.name}.pt"
    if not a.no_copy_weights:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(out / "best.pt", dst)
    (out / "calibration.json").write_text(json.dumps({"T": T, "threshold": thr, "img_size": a.img_size,
                                                      "backbone": a.backbone, "checkpoint": str(out / "best.pt"),
                                                      "selected_on": "val"}, indent=1))
    summary = {"T": T, "threshold": thr, "best_epoch": best[1], "val_report": report,
               "weights": str(dst) if not a.no_copy_weights else str(out / "best.pt")}
    (out / "metrics.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps({k: v for k, v in summary.items() if k != "val_report"} |
                     {"val_bucket_medians": report.get("bucket_medians"), "val_auroc": report.get("auroc")}, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
