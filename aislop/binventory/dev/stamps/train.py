"""Trains the stamp reader on drawn lines, and on real ones if there are any, and writes it as ONNX. See README.md."""
import argparse
import math
import random
import tempfile
import time

import cv2
import numpy as np
import torch
import torch.distributed as group
from torch import nn
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

import real
from draw import CHARS, HEIGHT, draw_line, line_text

INDEX = {char: i + 1 for i, char in enumerate(CHARS)}


def conv(a, b, stride=1):
    return nn.Sequential(nn.Conv2d(a, b, 3, stride, 1, bias=False), nn.BatchNorm2d(b), nn.ReLU(inplace=True))


class Residual(nn.Module):
    def __init__(self, size):
        super().__init__()
        self.body = conv(size, size)

    def forward(self, x):
        return x + self.body(x)


class Mix(nn.Module):
    """Looks a few letters to each side, and no further, so that a year is read and not guessed from what is around it."""

    def __init__(self, size, reach):
        super().__init__()
        self.body = nn.Sequential(nn.Conv1d(size, size, 5, padding=2 * reach, dilation=reach, bias=False), nn.BatchNorm1d(size), nn.ReLU(inplace=True))

    def forward(self, x):
        return x + self.body(x)


class Reader(nn.Module):
    def __init__(self):
        super().__init__()
        self.eyes = nn.Sequential(
            conv(3, 24, 2), conv(24, 48, 2), Residual(48), conv(48, 96, (2, 1)), Residual(96), conv(96, 144, (2, 1)))
        self.squeeze = nn.Conv2d(144, 144, (2, 1))
        self.mix = nn.Sequential(Mix(144, 1), Mix(144, 2), Mix(144, 4), nn.Dropout(.1))
        self.name = nn.Linear(144, len(CHARS) + 1)

    def forward(self, x):
        x = self.mix(torch.relu(self.squeeze(self.eyes(x))).squeeze(2))
        return self.name(x.transpose(1, 2)).log_softmax(2)


def normal(im):
    """Brightness and contrast of one cut-out, as cutLine() in src/reader/stamp.hpp does it."""
    im = im.astype(np.float32) / 255
    gray = im.mean(2)
    return ((im - gray.mean()) / max(.04, gray.std())).clip(-5, 5)


class Lines(IterableDataset):
    def __init__(self, seed, batch, folders, share):
        self.seed, self.batch, self.folders, self.share = seed, batch, folders, share

    def __iter__(self):
        cv2.setNumThreads(1)
        info = get_worker_info()
        rng = random.Random(self.seed * 1000 + (info.id if info else 0))
        np_rng = np.random.default_rng(self.seed * 1000 + (info.id if info else 0))
        found = [line for folder in self.folders for line in real.load(folder)]
        pool = []
        while True:
            for _ in range(self.batch * 2):
                if found and rng.random() < self.share:
                    im, text = rng.choice(found)
                    if rng.random() < .5:
                        im, text = real.beside(im, text, rng, np_rng)
                    im = real.vary(im, rng, np_rng)
                else:
                    text = line_text(rng)
                    im = draw_line(text, rng)
                if im.shape[1] / 4 >= len(text) * 1.6:
                    pool.append((im, text))
            # Drawing is slow, so every line is used about twice.
            pool = pool[-self.batch * 16:]
            lines = sorted(rng.sample(pool, min(len(pool), self.batch * 4)), key=lambda line: line[0].shape[1])
            groups = [lines[i:i + self.batch] for i in range(0, len(lines) - self.batch + 1, self.batch)]
            rng.shuffle(groups)
            yield from map(together, groups)


def together(lines):
    wide = -(-max(im.shape[1] for im, _ in lines) // 16) * 16
    x = np.zeros((len(lines), 3, HEIGHT, wide), np.float32)
    for i, (im, _) in enumerate(lines):
        x[i, :, :, :im.shape[1]] = normal(im).transpose(2, 0, 1)
    texts = [text for _, text in lines]
    lengths = [im.shape[1] // 4 for im, _ in lines]
    return torch.from_numpy(x), torch.tensor([INDEX[c] for t in texts for c in t]), torch.tensor(lengths), torch.tensor(list(map(len, texts))), texts


def greedy(step):
    best = step.argmax(1).tolist()
    return "".join(CHARS[k - 1] for i, k in enumerate(best) if k and (i == 0 or k != best[i - 1]))


def export(model, path):
    model.eval()
    torch.onnx.export(model, (torch.zeros(1, 3, HEIGHT, 256),), path, input_names=["x"], output_names=["y"], opset_version=17, dynamo=False,
                      dynamic_axes={"x": {0: "n", 3: "w"}, "y": {0: "n", 1: "t"}})
    model.train()


def train(rank, args):
    torch.manual_seed(args.seed)
    torch.set_num_threads(args.threads)
    group.init_process_group("gloo", init_method=args.meet, rank=rank, world_size=args.processes)
    model = Reader().to(memory_format=torch.channels_last)
    if args.start:
        model.load_state_dict(torch.load(args.start))
    weights = list(model.parameters())
    optimizer = torch.optim.AdamW(weights, args.rate, weight_decay=.01)
    plan = torch.optim.lr_scheduler.OneCycleLR(optimizer, args.rate, args.steps, pct_start=.08, div_factor=10, final_div_factor=100)
    loss_of = nn.CTCLoss(zero_infinity=True)
    data = iter(DataLoader(Lines(args.seed * 100 + rank, args.batch, args.real, args.share), batch_size=None, num_workers=args.workers, prefetch_factor=6))
    total, right, seen, began = 0, 0, 0, time.time()
    for step in range(1, args.steps + 1):
        x, y, wide, long, texts = next(data)
        result = model(x.contiguous(memory_format=torch.channels_last))
        loss = loss_of(result.transpose(0, 1), y, wide, long)
        optimizer.zero_grad()
        loss.backward()
        flat = torch.cat([w.grad.flatten() for w in weights])
        group.all_reduce(flat)
        for w, part in zip(weights, (flat / args.processes).split([w.numel() for w in weights])):
            w.grad.copy_(part.view_as(w))
        nn.utils.clip_grad_norm_(weights, 2)
        optimizer.step()
        plan.step()
        total += loss.item()
        if step % 10 == 0:
            right += sum(greedy(r[:n]) == t for r, n, t in zip(result.detach(), wide, texts))
            seen += len(texts)
        if rank:
            continue
        if step % 200 == 0:
            speed = step * args.batch * args.processes / (time.time() - began)
            print(step, f"loss {total / 200:.3f}, whole lines right {right / seen:.1%}, {speed:.0f} lines a second", flush=True)
            total, right, seen = 0, 0, 0
            if not math.isfinite(loss.item()):
                raise SystemExit("the loss is not a number")
        if step % 1000 == 0 or step == args.steps:
            torch.save(model.state_dict(), args.out + ".pt")
            export(model, f"{args.out}-{step}.onnx")


if __name__ == "__main__":
    ask = argparse.ArgumentParser()
    ask.add_argument("out")
    ask.add_argument("--steps", type=int, default=17000)
    ask.add_argument("--batch", type=int, default=48, help="lines in a step of one process")
    ask.add_argument("--processes", type=int, default=3)
    ask.add_argument("--threads", type=int, default=4, help="for each process")
    ask.add_argument("--workers", type=int, default=2, help="that draw, for each process")
    ask.add_argument("--start", help="a .pt file to go on from")
    ask.add_argument("--real", nargs="*", default=[], help="folders with lines.jsonl")
    ask.add_argument("--share", type=float, default=.3, help="how much of the training is real lines, if there are any")
    ask.add_argument("--rate", type=float, default=3e-3)
    ask.add_argument("--seed", type=int, default=1)
    args = ask.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        args.meet = f"file://{folder}/meet"
        torch.multiprocessing.start_processes(train, (args,), args.processes, start_method="spawn")
