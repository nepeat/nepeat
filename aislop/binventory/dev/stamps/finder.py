"""Trains the network that finds dates on a photo of a whole package, and writes it as ONNX. See README.md.

Usage: finder.py FOLDER OUT [--steps N]    FOLDER has the manifest.jsonl and photos/ that the programs in gather/ made
"""
import argparse
import hashlib
import json
import math
import random
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

SIDE, AREA, CELL = 1280, 1280 * 960, 4
KEPT = 1800


def small_size(w, h):
    """The size at which src/reader looks at a photo."""
    scale = min(SIDE / max(w, h), math.sqrt(AREA / (w * h)))
    return max(32, round(w * scale / 32) * 32), max(32, round(h * scale / 32) * 32)


def conv(a, b, stride=1, size=3, groups=1):
    return nn.Sequential(nn.Conv2d(a, b, size, stride, size // 2, groups=groups, bias=False), nn.BatchNorm2d(b), nn.ReLU(inplace=True))


class Block(nn.Module):
    """Each channel by itself over a wide window, then the channels among each other."""

    def __init__(self, a, b, stride=1):
        super().__init__()
        self.body = nn.Sequential(conv(a, a, stride, 5, a), nn.Conv2d(a, 2 * b, 1, bias=False), nn.BatchNorm2d(2 * b), nn.ReLU(inplace=True), nn.Conv2d(2 * b, b, 1, bias=False), nn.BatchNorm2d(b))
        self.is_same = a == b and stride == 1

    def forward(self, x):
        y = self.body(x)
        return x + y if self.is_same else y


class Finder(nn.Module):
    """For each cell of 4 x 4 pixels: is it the middle of a date, how far is the middle, how large is the date and which way does it run."""

    def __init__(self):
        super().__init__()
        self.first = nn.Sequential(conv(3, 16, 2), conv(16, 16, 1, 3, 16))
        sizes = [16, 32, 64, 112, 160]
        self.down = nn.ModuleList(nn.Sequential(Block(a, b, 2), *(Block(b, b) for _ in range(n))) for a, b, n in zip(sizes, sizes[1:], (1, 2, 3, 3)))
        self.side = nn.ModuleList(nn.Conv2d(size, 48, 1) for size in sizes[1:])
        self.join = nn.ModuleList(conv(48, 48, 1, 3, 48) for _ in range(3))
        self.out = nn.Sequential(conv(48, 48), nn.Conv2d(48, 7, 1))
        nn.init.constant_(self.out[-1].bias[:1], -5)

    def forward(self, x):
        steps, x = [], self.first(x)
        for part in self.down:
            x = part(x)
            steps.append(x)
        x = self.side[3](steps[3])
        for i in (2, 1, 0):
            x = self.join[i](nn.functional.interpolate(x, scale_factor=2.0, mode="nearest") + self.side[i](steps[i]))
        return self.out(x)


class Published(nn.Module):
    """The same answer from the eyes of PP-OCRv6 (Apache-2.0), which have seen far more print than these photos hold."""

    def __init__(self, folder):
        super().__init__()
        from transformers import AutoModelForObjectDetection
        self.eyes = AutoModelForObjectDetection.from_pretrained(folder).model
        with torch.no_grad():
            size = self.eyes(torch.zeros(1, 3, 64, 64)).last_hidden_state.shape[1]
        self.out = nn.Sequential(conv(size, 48), nn.Conv2d(48, 7, 1))
        nn.init.constant_(self.out[-1].bias[:1], -5)
        self.register_buffer("mean", torch.tensor([.406, .456, .485]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("spread", torch.tensor([.225, .224, .229]).view(1, 3, 1, 1), persistent=False)

    def forward(self, x):
        # It learned with blue first.
        return self.out(self.eyes((x.flip(1) + .5 - self.mean) / self.spread).last_hidden_state)


def network(name):
    return Finder() if name == "ours" else Published(name)


def photos_of(folder, split):
    """The photos with their dates as corners, and those without any date."""
    out = []
    for row in map(json.loads, (Path(folder) / "manifest.jsonl").open()):
        if row["split"] != split or row.get("copy_of"):
            continue
        lines = [line for line in row["lines"] if line["status"] in ("accepted", "third", "out", "open")]
        good = [line for line in row["lines"] if line["status"] == "accepted"]
        if good or row.get("status") == "counterexample":
            boxes = [(line.get("date_frame") or line["frame"], line["status"] == "accepted") for line in lines]
            out.append((row, boxes))
    return out


def shrunk(folder, row):
    """A copy that is large enough for the training, kept so that a photo is unpacked in full only once."""
    path = Path(folder) / "small" / (row["id"].replace("/", "_") + ".jpg")
    if not path.exists():
        im = cv2.imread(str(Path(folder) / row["file"]), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if im.shape[1::-1] != (row["w"], row["h"]):
            im = cv2.imread(str(Path(folder) / row["file"]))
        scale = min(1, KEPT / max(im.shape))
        path.parent.mkdir(exist_ok=True)
        part = path.with_suffix(f".{random.random()}.jpg")
        cv2.imwrite(str(part), cv2.resize(im, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else im, [cv2.IMWRITE_JPEG_QUALITY, 92])
        part.replace(path)
    im = cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)
    return im, im.shape[1] / row["w"]


def target(shape, boxes, turn):
    """What the network should say. Cells near a date that nobody confirmed count neither way."""
    h, w = shape[0] // CELL, shape[1] // CELL
    heat, care, goal = np.zeros((h, w), np.float32), np.ones((h, w), np.float32), np.zeros((6, h, w), np.float32)
    v, u = np.mgrid[:h, :w].astype(np.float32) * CELL + CELL / 2
    for (x, y, wide, tall, angle), is_sure in boxes:
        ends = np.float32([[x + s * math.cos(angle) * wide / 2, y + s * math.sin(angle) * wide / 2] for s in (-1, 1)] + [[x - math.sin(angle) * tall / 2, y + math.cos(angle) * tall / 2], [x, y]])
        a, b, c, m = ends @ turn[:, :2].T + turn[:, 2]
        along, down = b - a, 2 * (c - m)
        wide, tall = math.hypot(*along), max(1, abs(along[0] * down[1] - along[1] * down[0]) / max(1e-6, math.hypot(*along)))
        angle = math.atan2(along[1], along[0])
        du, dv = u - m[0], v - m[1]
        p, q = (du * math.cos(angle) + dv * math.sin(angle)) / wide, (dv * math.cos(angle) - du * math.sin(angle)) / tall
        inside = (np.abs(p) < .5) & (np.abs(q) < .75)
        if not is_sure or tall < 6 or wide < 16:
            care[inside] = 0
            continue
        spot = np.exp(-(np.square(p / .16) + np.square(q / .4)) / 2) * inside
        close = spot > np.maximum(heat, .3)
        heat = np.maximum(heat, spot)
        goal[:, close] = np.stack([-du, -dv, np.full_like(du, math.log(wide)), np.full_like(du, math.log(tall)), np.full_like(du, math.cos(2 * angle)), np.full_like(du, math.sin(2 * angle))])[:, close]
        goal[:2, close] /= 32
    top = heat == cv2.dilate(heat, np.ones((3, 3))) if boxes else np.zeros_like(heat, bool)
    return np.concatenate([np.where(top & (heat > .8), 1, heat)[None], care[None], goal])


def vary(im, scale, boxes, rng, size):
    """Another photo of the same package: turned, nearer or farther, darker or blurred."""
    h, w = im.shape[:2]
    boxes = [((x * scale, y * scale, wide * scale, tall * scale, angle), ok) for (x, y, wide, tall, angle), ok in boxes]
    fit = min(size / w, size / h)
    zoom = fit * math.exp(rng.uniform(math.log(.6), math.log(2.4)))
    sure = [box for box, ok in boxes if ok]
    if sure:
        # The date stays at least as high as the reader can use, and does not fill the photo.
        tall = max(box[3] for box in sure)
        zoom = min(max(zoom, 9 / tall), 110 / tall)
    turn = rng.gauss(0, 5) + (rng.choice([0, 90, 180, 270]) if rng.random() < .5 else rng.uniform(0, 360) if rng.random() < .3 else 0)
    x, y = rng.choice(sure)[:2] if sure and rng.random() < .85 else (rng.uniform(0, w), rng.uniform(0, h))
    matrix = cv2.getRotationMatrix2D((x, y), turn, zoom)
    reach = size * .42
    if zoom <= fit * 1.05 and rng.random() < .7:
        middle = matrix @ np.float32([w / 2, h / 2, 1])
        matrix[:, 2] += size / 2 - middle
    else:
        matrix[:, 2] += [size / 2 + rng.uniform(-reach, reach) - x, size / 2 + rng.uniform(-reach, reach) - y]
    matrix = matrix.astype(np.float32)
    if zoom < .6:
        im = cv2.GaussianBlur(im, (0, 0), .35 / zoom)
    out = cv2.warpAffine(im, matrix, (size, size), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=[rng.randrange(256) for _ in range(3)]).astype(np.float32) / 255
    out = out ** rng.uniform(.6, 1.6) * rng.uniform(.5, 1.1)
    if rng.random() < .2:
        out = np.repeat(out.mean(2, keepdims=True), 3, 2)
    if rng.random() < .25:
        out = cv2.GaussianBlur(out, (0, 0), rng.uniform(.3, 1.4))
    if rng.random() < .4:
        out += np.random.default_rng(rng.getrandbits(32)).normal(0, rng.uniform(.005, .05), out.shape)
    out = np.clip(out, 0, 1)
    if rng.random() < .4:
        out = cv2.imdecode(cv2.imencode(".jpg", (out * 255).astype(np.uint8), [cv2.IMWRITE_JPEG_QUALITY, rng.randrange(35, 95)])[1], cv2.IMREAD_COLOR).astype(np.float32) / 255
    return out, target(out.shape, boxes, matrix)


class Photos(IterableDataset):
    def __init__(self, folder, size, seed, part=1):
        self.folder, self.size, self.seed, self.part = folder, size, seed, part

    def __iter__(self):
        cv2.setNumThreads(1)
        rng = random.Random(self.seed * 1000 + (get_worker_info().id if get_worker_info() else 0))
        rows = [r for r in photos_of(self.folder, "train") if int(hashlib.sha256(r[0]["id"].encode()).hexdigest(), 16) % 1000 < self.part * 1000]
        dated, bare = [r for r in rows if any(ok for _, ok in r[1])], [r for r in rows if not any(ok for _, ok in r[1])]
        while True:
            row, boxes = rng.choice(bare if bare and rng.random() < .12 else dated)
            im, scale = shrunk(self.folder, row)
            x, y = vary(im, scale, boxes, rng, self.size)
            # As bytes, because a waiting photo of numbers takes four times the memory.
            yield torch.from_numpy((x * 255 + .5).astype(np.uint8).transpose(2, 0, 1)), torch.from_numpy(y.astype(np.float16))


def loss_of(said, goal):
    heat, care, places = goal[:, :1], goal[:, 1:2], goal[:, 2:]
    p = said[:, :1].float().sigmoid().clamp(1e-5, 1 - 1e-5)
    hit = heat >= 1
    count = hit.sum().clamp(min=1)
    find = -torch.where(hit, (1 - p) ** 2 * p.log(), (1 - heat) ** 4 * p ** 2 * (1 - p).log() * care).sum() / count
    near = (heat > .3).float()
    place = (nn.functional.smooth_l1_loss(said[:, 1:].float(), places, reduction="none", beta=.1) * near * heat).sum() / near.sum().clamp(min=1)
    return find, place


def dates_in(said, least=.1, most=8):
    """The best places of one answer, as src/reader/finder.hpp picks them: (how sure, x, y, wide, tall, angle)."""
    heat = 1 / (1 + np.exp(-said[0]))
    top = np.argwhere((heat == cv2.dilate(heat, np.ones((3, 3)))) & (heat >= least))
    found = []
    for y, x in sorted(top, key=lambda p: -heat[p[0], p[1]]):
        u, v, wide, tall = x * CELL + CELL / 2 + said[1, y, x] * 32, y * CELL + CELL / 2 + said[2, y, x] * 32, math.exp(min(8, said[3, y, x])), math.exp(min(8, said[4, y, x]))
        if all(math.hypot(u - a[1], v - a[2]) > max(tall, a[4]) * .6 for a in found):
            found.append((float(heat[y, x]), u, v, wide, tall, math.atan2(said[6, y, x], said[5, y, x]) / 2))
        if len(found) == most:
            break
    return found


def test(model, folder, device, split="tune", most=600):
    """How often a date of a photo that was never trained on is among the first few places."""
    rows = [r for r in photos_of(folder, split) if any(ok for _, ok in r[1])]
    rows = random.Random(5).sample(rows, min(most, len(rows)))
    right = [0, 0, 0]
    model.eval()
    for row, boxes in rows:
        im, _ = shrunk(folder, row)
        w, h = small_size(row["w"], row["h"])
        im = cv2.resize(im, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32) / 255 - .5
        with torch.no_grad():
            found = dates_in(model(torch.from_numpy(im.transpose(2, 0, 1))[None].to(device))[0].float().cpu().numpy())
        scale = w / row["w"]
        ranks = [i for i, (_, x, y, wide, tall, _) in enumerate(found) for (a, b, across, high, _), ok in boxes
                 if ok and math.hypot(x - a * scale, y - b * scale) < .3 * across * scale + .3 * high * scale and .4 < tall / (high * scale) < 2.5]
        for i, limit in enumerate((1, 3, 8)):
            right[i] += bool(ranks) and min(ranks) < limit
    model.train()
    return len(rows), [round(r / max(1, len(rows)), 3) for r in right]


def export(model, path):
    model.eval()
    torch.onnx.export(model.cpu(), (torch.zeros(1, 3, 640, 480),), path, input_names=["x"], output_names=["y"], opset_version=17, dynamo=False, dynamic_axes={"x": {2: "h", 3: "w"}, "y": {2: "a", 3: "b"}})


if __name__ == "__main__":
    ask = argparse.ArgumentParser()
    ask.add_argument("folder")
    ask.add_argument("out")
    ask.add_argument("--steps", type=int, default=40000)
    ask.add_argument("--batch", type=int, default=12)
    ask.add_argument("--size", type=int, default=960)
    ask.add_argument("--workers", type=int, default=7)
    ask.add_argument("--rate", type=float, default=1.5e-3)
    ask.add_argument("--memory", type=float, default=.55, help="how much of the memory of the card to use")
    ask.add_argument("--start")
    ask.add_argument("--part", type=float, default=1, help="how much of the photos to use")
    ask.add_argument("--net", default="ours", help="ours, or the folder of a published text detector")
    args = ask.parse_args()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda":
        # Others use the card too.
        torch.cuda.set_per_process_memory_fraction(args.memory)
    model = network(args.net).to(device, memory_format=torch.channels_last)
    if args.start:
        model.load_state_dict(torch.load(args.start, map_location=device))
    slow = torch.optim.swa_utils.AveragedModel(model, multi_avg_fn=torch.optim.swa_utils.get_ema_multi_avg_fn(.999), use_buffers=True)
    optimizer = torch.optim.AdamW(model.parameters(), args.rate, weight_decay=.02)
    plan = torch.optim.lr_scheduler.OneCycleLR(optimizer, args.rate, args.steps, pct_start=.06, div_factor=10, final_div_factor=100)
    data = iter(DataLoader(Photos(args.folder, args.size, 1, args.part), batch_size=args.batch, num_workers=args.workers, prefetch_factor=2 if args.workers else None, pin_memory=device == "cuda"))
    began, total = time.time(), [0, 0]
    for step in range(1, args.steps + 1):
        x, y = (part.to(device, non_blocking=True).float() for part in next(data))
        x = x / 255 - .5
        with torch.autocast(device, torch.bfloat16):
            said = model(x.contiguous(memory_format=torch.channels_last))
        find, place = loss_of(said, y)
        optimizer.zero_grad()
        (find + 2 * place).backward()
        nn.utils.clip_grad_norm_(model.parameters(), 5)
        optimizer.step()
        plan.step()
        slow.update_parameters(model)
        total[0] += find.item()
        total[1] += place.item()
        if step % 200 == 0 or step == args.steps:
            print(step, f"find {total[0] / 200:.3f}, place {total[1] / 200:.3f}, {step * args.batch / (time.time() - began):.0f} photos a second", flush=True)
            total = [0, 0]
        if step % 4000 == 0 or step == args.steps:
            print("photos kept for tuning, a date is the first place, among 3, among 8:", *test(slow.module, args.folder, device), flush=True)
            torch.save(slow.module.state_dict(), args.out + ".pt")
    export(slow.module, args.out + ".onnx")
