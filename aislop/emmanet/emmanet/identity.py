"""The Emma identity model as the remaining Python uses it (infer.py, curate.py, export_onnx.py,
make_fixtures.py): the checkpoint loader, the model, the eval transform, batched scoring and the crop
rectangle of build_dataset.crop_box.

Identity training and evaluation are Rust now (rust/train-id, rust/eval: `train-id train`,
`emmanet-eval id [--causal]`, `emmanet-eval empty`); this module only loads and runs the
checkpoints they and the older Python runs wrote (data/weights/id_*.pt: weights, cfg, T, threshold).
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

MEAN, STD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)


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
