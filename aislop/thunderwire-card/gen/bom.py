"""BOM from the model: bom/thunderwire-bom.csv and a markdown table for BOM.md."""
from __future__ import annotations
import csv
import os
import sys
from model import natural
from circuit import c


def rows():
    groups = {}
    for p in c.parts.values():
        if p.ref.startswith("TP"):
            continue
        key = (p.value, p.footprint, p.mpn, p.mfr, p.desc, p.dnp, p.lcsc)
        groups.setdefault(key, []).append(p.ref)
    out = []
    for (value, fp, mpn, mfr, desc, dnp, lcsc), refs in groups.items():
        refs.sort(key=natural)
        out.append(dict(refs=refs, qty=len(refs), value=value, footprint=fp.split(":")[1], mpn=mpn, mfr=mfr, desc=desc, dnp=dnp, lcsc=lcsc))
    order = {"U": 0, "J": 1, "X": 2, "Y": 2, "D": 3, "L": 4, "FB": 5, "C": 6, "R": 7}
    out.sort(key=lambda r: (r["dnp"], order.get(natural(r["refs"][0])[0], 9), natural(r["refs"][0])))
    return out


def compress(refs):
    """R1,R2,R3,R7 -> R1-R3, R7"""
    res, i = [], 0
    while i < len(refs):
        j = i
        while j + 1 < len(refs) and natural(refs[j + 1])[0] == natural(refs[i])[0] and natural(refs[j + 1])[1] == natural(refs[j])[1] + 1:
            j += 1
        res.append(refs[i] if j == i else (f"{refs[i]}-{refs[j]}" if j > i + 1 else f"{refs[i]}, {refs[j]}"))
        i = j + 1
    return ", ".join(res)


def main(outdir):
    os.makedirs(outdir, exist_ok=True)
    rs = rows()
    with open(os.path.join(outdir, "thunderwire-bom.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Qty", "Refs", "Value", "Footprint", "Manufacturer", "MPN", "Description", "DNP", "LCSC"])
        for r in rs:
            w.writerow([r["qty"], " ".join(r["refs"]), r["value"], r["footprint"], r["mfr"], r["mpn"], r["desc"], "DNP" if r["dnp"] else "", r["lcsc"]])
    with open(os.path.join(outdir, "bom-table.md"), "w") as f:
        f.write("| Qty | Refs | Value | Part | LCSC | Description |\n|---:|---|---|---|---|---|\n")
        for r in rs:
            part = f"{r['mfr']} {r['mpn']}".strip() or "generic"
            f.write(f"| {r['qty']} | {compress(r['refs'])} | {r['value']}{' (DNP)' if r['dnp'] else ''} | {part} | {r['lcsc']} | {r['desc']} |\n")
    fit = [r for r in rs if not r["dnp"]]
    kinds = {k: sum(1 for r in fit if natural(r["refs"][0])[0] == k) for k in ("R", "C")}
    print(f"{len(rs)} BOM lines ({len(fit)} to buy, {len(rs) - len(fit)} for unfitted options), "
          f"{sum(r['qty'] for r in fit)} fitted parts, {sum(r['qty'] for r in rs if r['dnp'])} DNP; "
          f"{kinds['R']} resistor lines, {kinds['C']} capacitor lines")


if __name__ == "__main__":
    main(sys.argv[1])
