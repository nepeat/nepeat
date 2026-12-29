"""Reads the published product list of Open Food Facts from standard input (JSON lines) and keeps what the photos need.

Usage: curl ADDRESS | pigz -dc | meta.py FOLDER    writes images-N.parquet and products-N.parquet
"""
import multiprocessing as mp
import sys
from pathlib import Path

import orjson
import pyarrow as pa
import pyarrow.parquet as pq


def work(args):
    number, folder, block = args
    images, products = [], []
    for line in block.splitlines():
        try:
            row = orjson.loads(line)
        except orjson.JSONDecodeError:
            continue
        code = str(row.get("code") or "")
        shots = (row.get("images") or {})
        shots = shots.get("uploaded") if "uploaded" in shots else {k: v for k, v in shots.items() if k.isdigit()}
        if not code or not shots:
            continue
        for name, shot in shots.items():
            full = (shot.get("sizes") or {}).get("full") or {}
            when = shot.get("uploaded_t")
            images.append((code, str(name), int(full.get("w") or 0), int(full.get("h") or 0), int(when) if when else None, str(shot.get("uploader") or "")))
        products.append((code, str(row.get("expiration_date") or ""), str(row.get("lang") or ""), ",".join(row.get("packaging_tags") or []), ",".join(row.get("packaging_shapes_tags") or []),
                         ",".join(row.get("packaging_materials_tags") or []), ",".join(row.get("countries_tags") or []), ",".join((row.get("categories_tags") or [])[:12]), str(row.get("product_name") or "")[:120]))
    for name, rows, fields in (("images", images, "code imgid w h uploaded_t uploader"), ("products", products, "code expiration_date lang packaging shapes materials countries categories name")):
        columns = list(zip(*rows)) if rows else [[] for _ in fields.split()]
        pq.write_table(pa.table({f: list(c) for f, c in zip(fields.split(), columns)}), folder / f"{name}-{number:05}.parquet", compression="zstd")
    return len(images), len(products)


def blocks(folder):
    rest, number = b"", 0
    while part := sys.stdin.buffer.read(64 << 20):
        part = rest + part
        cut = part.rfind(b"\n") + 1
        rest = part[cut:]
        if cut:
            yield number, folder, part[:cut]
            number += 1
    if rest:
        yield number, folder, rest


if __name__ == "__main__":
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    total = [0, 0]
    gate = mp.Semaphore(16)

    def limited():
        for item in blocks(folder):
            gate.acquire()
            yield item

    with mp.Pool(8) as pool:
        for a, b in pool.imap_unordered(work, limited()):
            gate.release()
            total[0] += a
            total[1] += b
    print(total)
