"""Regenerate the engineering views from both PCBs and the mechanical model."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from PIL import Image, ImageDraw, ImageFont

from copper import draw_lane

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "renders"
SCAD = (ROOT / "enclosure.scad").read_text().split('if(part=="host")')[0]
VIEWS = ("host-board", "host-carrier", "donor-study", "dock-board", "dock-assembly",
         "plug-detail", "cable-coil", "dock-power")


def run(work, *args):
    result = subprocess.run(args, cwd=work, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed\n{result.stdout[-4000:]}")


def board(work, name):
    pcb = ROOT / f"{name}.kicad_pcb"
    bare = work / f"{name}-bare.kicad_pcb"
    # The assembly overlays its dimensioned component models on the bare mask image.
    bare.write_text(re.sub(r"\n\t\t\(model\b.*?\n\t\t\)", "", pcb.read_text(), flags=re.S))
    run(work, "kicad-cli", "pcb", "render", "--side", "top", "--width", "1800", "--height", "1600",
        "--zoom", ".84", "--background", "transparent", "-o", f"{name}-bare.png", bare)
    with Image.open(work / f"{name}-bare.png") as img:
        rgb = img.convert("RGBA")
        mask = Image.new("L", rgb.size)
        mask.putdata([255 if g > r * 1.2 and g > 35 and a > 220 else 0
                      for r, g, _, a in rgb.get_flattened_data()])
        rgb.crop(mask.getbbox()).save(work / f"{name}-tex.png")

    run(work, "kicad-cli", "pcb", "export", "ipc2581", "-o", f"{name}.xml", pcb)
    holes = set()
    for _, node in ElementTree.iterparse(work / f"{name}.xml"):
        if node.tag.split("}")[-1] == "Hole" and node.get("platingStatus") in {"NONPLATED", "PLATED"}:
            holes.add((float(node.get("x")), -float(node.get("y")), float(node.get("diameter"))))
        node.clear()
    if len(holes) < (8 if name == "host" else 165):
        raise ValueError(f"missing {name} component drills in IPC export")
    if name == "host":
        cuts = "".join(f"drill_z({x},{y},-1,{d},5);" for x, y, d in sorted(holes))
        return "difference(){host_pcb();" + cuts + "}"
    cuts = "".join(f"translate([{x},{y}])circle(d={d});" for x, y, d in sorted(holes))
    return "linear_extrude(1.6) difference(){square([140,110]);" + cuts + "}"


def boardsheet(work):
    sheet = Image.new("RGB", (1760, 1080), "#f3f6f3")
    for name, x, width in (("host", 60, 655), ("dock", 775, 928)):
        with Image.open(work / f"{name}-tex.png") as img:
            img.thumbnail((width, 900), Image.Resampling.LANCZOS)
            sheet.paste(img, (x + (width - img.width)//2, 75 + (900 - img.height)//2), img)
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default(size=31)
    for x, name in ((70, "host"), (830, "dock")):
        draw.text((x, 1000), f"{name} · component side", font=font, fill="#203c37")
    sheet.save(work / "bare-boards.png", optimize=True)


def main():
    geometry = {"carrier": "host();", "casecut": "difference(){dock(); box([-1,-1,23],[dock_length+2,100,dock_height]);}",
                "plate": "usb_plate();", "saddle": "card_support();", "snout": "plug_snout();",
                "shell": "plug_shell();", "boot": "plug_boot();", "tab": "plug_tab();", "wire": "cable_jacket();"}
    with TemporaryDirectory() as tmp, ThreadPoolExecutor(max_workers=3) as workers:
        work = Path(tmp)
        for name, geom in zip(("host", "dock"), workers.map(lambda n: board(work, n), ("host", "dock"))):
            geometry[name] = geom
        boardsheet(work)
        draw_lane(work / "dock.xml", work / "dock-lane.svg")

        def mesh(item):
            name, code = item
            (work / f"{name}.scad").write_text(SCAD + "\n" + code + "\n")
            run(work, "openscad", "--hardwarnings", "--export-format", "binstl",
                "-o", f"{name}.stl", f"{name}.scad")

        list(workers.map(mesh, geometry.items()))
        run(work, sys.executable, ROOT / "rendering/scenes.py", work)

        def render(name):
            run(work, "povray", "-D", f"+I{name}.pov", f"+O{name}.png", "+W1500", "+H960",
                "+A0.17", "+AM2", "+R2", "+WT3", "+Q9")

        list(workers.map(render, VIEWS))
        OUTPUT.mkdir(exist_ok=True)
        shutil.copyfile(work / "dock-lane.svg", OUTPUT / "dock-lane.svg")
        for name in (*VIEWS, "bare-boards"):
            shutil.copyfile(work / f"{name}.png", OUTPUT / f"{name}.png")


if __name__ == "__main__":
    main()
