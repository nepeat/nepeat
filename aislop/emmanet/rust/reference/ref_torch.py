"""PyTorch reference for the Rust training spike (run in aislop/emmanet's dev shell; not part of the package).

    python -I ref_torch.py train  [batch]   same fixed batch + step as the Rust spikes: fp32 (TF32 off) losses, bf16 autocast timing
    python -I ref_torch.py scores CKPT OUT.json   fp32 (TF32 off) scores of a checkpoint on the identity fixture crops
"""
import json, sys, time, subprocess, os
from pathlib import Path
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image

E = Path(__file__).resolve().parents[2]   # the emmanet project directory
sys.path.insert(0, str(E))
from emmanet.identity import load_identity  # noqa: E402

MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)


def crops():
    rep = json.loads((E / "data/onnx/verify_report.json").read_text())
    rows = rep["id"]["per_crop"]
    xs = []
    for r in rows:
        a = np.asarray(Image.open(E / "data/onnx/fixtures/frames" / r["frame"] / f"crop_{r['i']}.png").convert("RGB"), np.float32) / 255.0
        xs.append(((a - MEAN) / STD).transpose(2, 0, 1))
    return rows, np.stack(xs).astype(np.float32)


def vram():
    out = subprocess.run(["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
                         capture_output=True, text=True).stdout
    for l in out.splitlines():
        p, m = [s.strip() for s in l.split(",")]
        if int(p) == os.getpid():
            return int(m)
    return -1


def train(b=32):
    rows, xs = crops()
    thr = 0.8195
    idx = [k % len(rows) for k in range(b)]
    x = torch.from_numpy(xs[idx]).cuda()
    y = torch.tensor([0.97 if rows[k]["python_live"] >= thr else 0.03 for k in idx], dtype=torch.float32).cuda()
    res = {"framework": f"pytorch {torch.__version__}", "batch": b, "modes": {}}
    for mode in ("fp32", "bf16_autocast"):
        torch.backends.cuda.matmul.allow_tf32 = mode != "fp32"
        torch.backends.cudnn.allow_tf32 = mode != "fp32"
        m, meta = load_identity(E / "data/weights/id_v2b.pt", "cuda")
        m.train()
        for p in m.backbone.parameters():
            p.requires_grad = False
        for blk in list(m.backbone.blocks[-4:]) + [m.backbone.norm]:
            for p in blk.parameters():
                p.requires_grad = True
        head = list(m.head.parameters()) + [m.protos, m.scale, m.bias]
        bb = [p for p in m.backbone.parameters() if p.requires_grad]
        opt = torch.optim.AdamW([{"params": head, "lr": 1e-3}, {"params": bb, "lr": 2e-5}], weight_decay=0.05)
        ntrain = sum(p.numel() for p in head + bb)

        def step():
            with torch.autocast("cuda", dtype=torch.bfloat16, enabled=mode != "fp32"):
                logit, _, _ = m(x)
            loss = F.binary_cross_entropy_with_logits(logit.float(), y)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0)
            opt.step()
            return float(loss.detach())
        torch.cuda.reset_peak_memory_stats()
        t0 = time.time()
        losses = [step() for _ in range(3)]
        torch.cuda.synchronize()
        warm = time.time() - t0
        n = 20
        t1 = time.time()
        for _ in range(n):
            step()
        torch.cuda.synchronize()
        ms = (time.time() - t1) * 1000 / n
        with torch.no_grad():
            torch.backends.cuda.matmul.allow_tf32 = False
            after = float(F.binary_cross_entropy_with_logits(m(x)[0].float(), y))
        res["modes"][mode] = {"losses_first3": losses, "loss_after_23_steps_fp32_eval": after, "first3_steps_s": warm,
                              "ms_per_step": ms, "vram_mib_nvidia_smi": vram(),
                              "torch_max_allocated_mib": torch.cuda.max_memory_allocated() / 2**20, "trainable_params": ntrain}
        del m, opt
        torch.cuda.empty_cache()
    print(json.dumps(res, indent=1))


def scores(ckpt, out):
    torch.backends.cuda.matmul.allow_tf32 = False
    torch.backends.cudnn.allow_tf32 = False
    rows, xs = crops()
    m, meta = load_identity(ckpt, "cuda")
    with torch.no_grad():
        s = m.score(torch.from_numpy(xs).cuda()).float().cpu().numpy()
    Path(out).write_text(json.dumps({"ckpt": str(ckpt), "T": float(meta["T"]), "threshold": float(meta["threshold"]),
                                     "rows": [{"frame": r["frame"], "i": r["i"], "score": float(v)} for r, v in zip(rows, s)]}, indent=1))
    print(out, len(rows))


if __name__ == "__main__":
    if sys.argv[1] == "train":
        train(int(sys.argv[2]) if len(sys.argv) > 2 else 32)
    else:
        scores(sys.argv[2], sys.argv[3])
