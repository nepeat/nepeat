"""Trains a network that reads one line of print, on drawn lines and on real ones, and writes it as ONNX. See README.md."""
import argparse
import hashlib
import json
import math
import random
import re
import time
from pathlib import Path

import cv2
import numpy as np
import torch
from torch import nn
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

import real
from draw import CHARS, HEIGHT, MONTHS, draw_line, line_text, no_date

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


class Published(nn.Module):
    """A PP-OCRv6 recognizer (Apache-2.0) that knows only our letters. It gets the line that ours gets, and answers with as many steps."""

    def __init__(self, folder):
        super().__init__()
        from transformers import AutoModelForTextRecognition
        net = AutoModelForTextRecognition.from_pretrained(folder)
        letters = json.loads((Path(folder) / "preprocessor_config.json").read_text())["character_list"]
        rows = [0] + [letters.index(char) for char in CHARS]
        self.eyes, self.mix, self.name = net.model, net.head.encoder, nn.Linear(net.head.head.in_features, len(rows))
        with torch.no_grad():
            self.name.weight.copy_(net.head.head.weight[rows])
            self.name.bias.copy_(net.head.head.bias[rows])

    def forward(self, x):
        # 48 high as it was trained, and a third wider than it is, so that each step is 4 of our pixels.
        x = nn.functional.interpolate(x, scale_factor=(1.5, 2.0), mode="bilinear", align_corners=False)
        x = self.mix(self.eyes(x).last_hidden_state).last_hidden_state
        return self.name(x).log_softmax(2)


def network(name):
    return Reader() if name == "ours" else Published(name)


def normal(im):
    """Brightness and contrast of one cut-out, as cutLine() in src/reader/stamp.hpp does it."""
    im = im.astype(np.float32) / 255
    gray = im.mean(2)
    return ((im - gray.mean()) / max(.04, gray.std())).clip(-5, 5)


class Lines(IterableDataset):
    def __init__(self, found, seed, batch, share, uses):
        self.found, self.seed, self.batch, self.share, self.uses = found, seed, batch, share, uses

    def __iter__(self):
        cv2.setNumThreads(1)
        info = get_worker_info()
        rng = random.Random(self.seed * 1000 + (info.id if info else 0))
        np_rng = np.random.default_rng(self.seed * 1000 + (info.id if info else 0))
        pool = []
        while True:
            for _ in range(self.batch * 4 // self.uses):
                if self.found and rng.random() < self.share:
                    im, text = rng.choice(self.found)
                    if rng.random() < .3:
                        im, text = real.beside(im, text, rng, np_rng)
                    im = real.vary(im, rng, np_rng)
                else:
                    text = line_text(rng)
                    im = draw_line(text, rng)
                if im.shape[1] / 4 >= len(text) * 1.6:
                    pool.append((im, text))
            # Drawing is slow, so every line is used a few times.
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
    # The network halves the width twice and rounds up each time.
    lengths = [-(-im.shape[1] // 4) for im, _ in lines]
    return torch.from_numpy(x), torch.tensor([INDEX[c] for t in texts for c in t]), torch.tensor(lengths), torch.tensor(list(map(len, texts))), texts


def greedy(step):
    best = step.argmax(1).tolist()
    return "".join(CHARS[k - 1] for i, k in enumerate(best) if k and (i == 0 or k != best[i - 1]))


def pack(path):
    """Keeps the weights with half the bits, so that the file is half as large. They are made whole again when it is loaded."""
    import onnx
    from onnx import TensorProto, helper, numpy_helper
    net = onnx.load(path)
    for i, tensor in enumerate(net.graph.initializer):
        if tensor.data_type == TensorProto.FLOAT and math.prod(tensor.dims) > 256:
            name = tensor.name
            net.graph.initializer[i].CopyFrom(numpy_helper.from_array(numpy_helper.to_array(tensor).astype(np.float16), name + "_half"))
            net.graph.node.insert(0, helper.make_node("Cast", [name + "_half"], [name], to=TensorProto.FLOAT))
    onnx.save(net, path)


def export(model, path):
    model = model.float().cpu().eval()
    torch.onnx.export(model, (torch.zeros(1, 3, HEIGHT, 256),), path, input_names=["x"], output_names=["y"], opset_version=17, dynamo=False,
                      dynamic_axes={"x": {0: "n", 3: "w"}, "y": {0: "n", 1: "t"}})
    pack(path)


def is_day(text):
    """Whether a text holds a day that exists, so that an impossible one that was "corrected" can be told."""
    for a, b, c in re.findall(r"(?<!\d)(\d{2,4})[./-](\d\d|[A-Z]{3})[./-](\d{2,4})(?!\d)", text):
        month = MONTHS.index(b) + 1 if b in MONTHS else int(b) if b.isdigit() else 0
        for day, number in ((c if len(a) == 4 else a, month), (b, a)) if b.isdigit() else ((a, month),):
            if 1 <= int(number) <= 12 and 1 <= int(day) <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][int(number) - 1]:
                return True
    return False


def impossible(rng):
    day, month, year = no_date(rng)
    mark = rng.choice("./-")
    if month <= 12 and rng.random() < .3:
        return f"{day:02}{mark}{MONTHS[month - 1]}{mark}{year}"
    return rng.choice([f"{day:02}{mark}{month:02}{mark}{year}", f"{year}{mark}{month:02}{mark}{day:02}", f"{day:02}{mark}{month:02}{mark}{year % 100}"])


def bare(text):
    return re.sub(r"[^0-9A-Z]", "", text)


def check(model, sets, device):
    """The share of each set that is read right: every letter and mark, and the letters and digits alone."""
    model.eval()
    result = {}
    for name, lines in sets.items():
        right = [0, 0, 0]
        for start in range(0, len(lines), 64):
            part = sorted(lines, key=lambda line: line[0].shape[1])[start:start + 64]
            x, _, wide, _, texts = together(part)
            with torch.no_grad(), torch.autocast(device, torch.bfloat16, enabled=device == "cuda"):
                said = model(x.to(device)).float().cpu()
            for row, steps, text in zip(said, wide, texts):
                read = greedy(row[:steps])
                right[0] += read == text
                right[1] += bare(read) == bare(text)
                right[2] += bare(read) != bare(text) and is_day(read)
        result[name] = {"lines": len(lines), "right": round(right[0] / len(lines), 4), "letters": round(right[1] / len(lines), 4), **({"corrected": round(right[2] / len(lines), 4)} if name == "impossible" else {})}
    model.train()
    return result


def smaller(im):
    """A line as the app cuts it out: its own height is 32."""
    tall = HEIGHT / im.shape[0]
    return cv2.resize(im, (min(960, max(16, round(im.shape[1] * tall))), HEIGHT), interpolation=cv2.INTER_AREA if tall < 1 else cv2.INTER_LINEAR)


if __name__ == "__main__":
    ask = argparse.ArgumentParser()
    ask.add_argument("out")
    ask.add_argument("--net", default="ours", help="ours, or the folder of a published recognizer")
    ask.add_argument("--steps", type=int, default=20000)
    ask.add_argument("--batch", type=int, default=256)
    ask.add_argument("--workers", type=int, default=12, help="that draw")
    ask.add_argument("--uses", type=int, default=3, help="how often a drawn line is used")
    ask.add_argument("--start", help="a .pt file to go on from")
    ask.add_argument("--real", nargs="*", default=[], help="folders with lines.jsonl")
    ask.add_argument("--part", type=float, default=1, help="how much of the real lines to use")
    ask.add_argument("--share", type=float, default=.5, help="how much of the training is real lines, if there are any")
    ask.add_argument("--rate", type=float, default=2e-3)
    ask.add_argument("--seed", type=int, default=1)
    ask.add_argument("--memory", type=float, default=.55, help="how much of the memory of the card to use")
    ask.add_argument("--check", choices=["tune", "test"], help="only score the network that --start gives. The test lines are for the last word, not for choosing")
    args = ask.parse_args()
    device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda":
        # Others use the card too.
        torch.cuda.set_per_process_memory_fraction(args.memory)
    # The threads of OpenCV do not survive the fork below, and a worker would wait for them forever.
    cv2.setNumThreads(0)
    found, sets = [], {}
    for folder in args.real:
        rows = {row["file"]: row for row in map(json.loads, (Path(folder) / "lines.jsonl").read_text().splitlines())}
        found += [line for line in real.load(folder) if int(hashlib.sha256((folder + str(line[0].shape) + line[1]).encode()).hexdigest(), 16) % 1000 < args.part * 1000]
        sets[Path(folder).name] = [(smaller(im), text) for im, text in real.load(folder, args.check or "tune")]
    sets = {name: lines for name, lines in sets.items() if lines}
    fixed = random.Random(77)
    sets["impossible"] = [(draw_line(text, fixed), text) for text in (impossible(fixed) for _ in range(1500))]
    print(len(found), "real lines to train on;", {name: len(lines) for name, lines in sets.items()}, flush=True)
    # The workers are made before the card is used, and share the real lines.
    data = None if args.check else iter(DataLoader(Lines(found, args.seed, args.batch, args.share, args.uses), batch_size=None, num_workers=args.workers, prefetch_factor=8, multiprocessing_context="fork"))
    if data is not None:
        next(data)
    torch.manual_seed(args.seed)
    model = network(args.net).to(device)
    if args.start:
        model.load_state_dict(torch.load(args.start, map_location=device))
    print(sum(w.numel() for w in model.parameters()), "weights", flush=True)
    if args.check:
        print(json.dumps(check(model, sets, device)))
        raise SystemExit
    # The mean of the last few hundred steps reads steadier than any one of them.
    slow = torch.optim.swa_utils.AveragedModel(model, multi_avg_fn=torch.optim.swa_utils.get_ema_multi_avg_fn(.999), use_buffers=True)
    optimizer = torch.optim.AdamW(model.parameters(), args.rate, weight_decay=.02)
    plan = torch.optim.lr_scheduler.OneCycleLR(optimizer, args.rate, args.steps, pct_start=.08, div_factor=10, final_div_factor=100)
    loss_of, total, began = nn.CTCLoss(zero_infinity=True), 0, time.time()
    for step in range(1, args.steps + 1):
        x, y, wide, long, _ = next(data)
        with torch.autocast(device, torch.bfloat16, enabled=device == "cuda"):
            said = model(x.to(device, non_blocking=True))
        loss = loss_of(said.float().transpose(0, 1), y.to(device), wide, long)
        optimizer.zero_grad()
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 2)
        optimizer.step()
        plan.step()
        slow.update_parameters(model)
        total += loss.item()
        if step % 500 == 0:
            print(step, f"loss {total / 500:.3f}, {step * args.batch / (time.time() - began):.0f} lines a second", flush=True)
            total = 0
            if not math.isfinite(loss.item()):
                raise SystemExit("the loss is not a number")
        if step % 5000 == 0 or step == args.steps:
            print(step, json.dumps(check(slow.module, sets, device)), flush=True)
            torch.save(slow.module.state_dict(), args.out + ".pt")
    export(slow.module, args.out + ".onnx")
