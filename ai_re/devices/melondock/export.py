"""Write the files a board maker needs into fabrication/. Run inside ai_re#pcb:

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/export.py

Gerbers and drills go into one zip. The parts and position files use JLCPCB's column names. JLCPCB asks for
the centre of each part, but KiCad gives the footprint's origin, which on connectors is pin 1 or the board
edge. Where the two are more than 1 mm apart, the centre of the solder pads is written instead. Refuses to
export while DRC reports anything.
"""
import csv
import json
import math
from pathlib import Path
import subprocess
import tempfile
import zipfile

import review

ROOT = Path(__file__).resolve().parent
BOARD = ROOT / "melondock.kicad_pcb"
OUT = ROOT / "fabrication"
LAYERS = "F.Cu,In1.Cu,In2.Cu,In3.Cu,In4.Cu,B.Cu,F.Mask,B.Mask,F.Paste,B.Paste,F.SilkS,B.SilkS,Edge.Cuts"


def kicad(*args):
    subprocess.run(["kicad-cli", *map(str, args)], check=True, stdout=subprocess.DEVNULL)


def centre(board, place):
    x, y = float(place["PosX"]), float(place["PosY"])
    x1, y1, x2, y2 = board.pads[place["Ref"]]
    pads = (x1 + x2) / 2, -(y1 + y2) / 2
    return pads if math.dist(pads, (x, y)) > 1 else (x, y)


def main():
    OUT.mkdir(exist_ok=True)
    board = review.Board()
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        kicad("pcb", "drc", "--severity-all", "--schematic-parity", "--refill-zones", "--format", "json", "-o", temp / "drc.json", BOARD)
        report = json.loads((temp / "drc.json").read_text())
        if any(report[k] for k in ("violations", "unconnected_items", "schematic_parity")):
            raise SystemExit("FAIL: DRC reports problems, nothing exported")

        plots = temp / "gerbers"
        plots.mkdir()
        kicad("pcb", "export", "gerbers", "--check-zones", "--subtract-soldermask", "-l", LAYERS, "-o", plots, BOARD)
        kicad("pcb", "export", "drill", "--excellon-separate-th", "-o", f"{plots}/", BOARD)
        with zipfile.ZipFile(OUT / "melondock-rev-a-gerbers.zip", "w", zipfile.ZIP_DEFLATED) as z:
            for f in sorted(plots.iterdir()):
                z.write(f, f.name)

        kicad("pcb", "export", "pos", "--format", "csv", "--units", "mm", "--exclude-dnp", "-o", temp / "pos.csv", BOARD)
        with (temp / "pos.csv").open() as source:
            places = [r for r in csv.DictReader(source) if not r["Ref"].startswith(("FID", "H", "TP", "JP2", "JP3", "JP4"))]
        with (OUT / "positions-jlcpcb.csv").open("w", newline="") as target:
            w = csv.writer(target, lineterminator="\n")
            w.writerow(["Designator", "Mid X", "Mid Y", "Layer", "Rotation"])
            for r in places:
                x, y = centre(board, r)
                w.writerow([r["Ref"], f"{x:.3f}mm", f"{y:.3f}mm", r["Side"].capitalize(), f"{float(r['Rot']) % 360:g}"])

    with (ROOT / "parts.csv").open() as source:
        parts = [r for r in csv.DictReader(source) if r["fitted"] == "yes"]
    listed = {ref for r in parts for ref in r["refs"].split()}
    placed = {r["Ref"] for r in places}
    if listed != placed:
        raise SystemExit(f"FAIL: parts.csv and the board disagree on {sorted(listed ^ placed)}")
    with (OUT / "parts-jlcpcb.csv").open("w", newline="") as target:
        w = csv.writer(target, lineterminator="\n")
        w.writerow(["Comment", "Designator", "Footprint", "JLCPCB Part #"])
        for r in parts:
            w.writerow([r["part"], ",".join(r["refs"].split()), r["footprint"], r["lcsc"]])
    kicad("sch", "export", "pdf", "-o", ROOT / "schematic.pdf", ROOT / "melondock.kicad_sch")
    print(f"exported {len(placed)} fitted parts, {len(parts)} lines, gerbers and drills to {OUT.name}/ and schematic.pdf")


if __name__ == "__main__":
    main()
