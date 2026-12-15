"""Feed the router's findings back into the placement.

usage: tune.py ROUTES

twroute reports every pad it found boxed in ("boxed NET LAYER X Y CELLS" in its output): fixed
copper or the pads of neighbouring parts leave no way out, so no amount of rerouting helps.  Each
such spot becomes a circle in placement_keepouts.json that mkpcb.py keeps free of autoplaced parts
on both sides; a spot that is reported again grows.  The file is checked in, so a normal build
reproduces the tuned placement without running this loop.

Exit status 0: keep-outs were added, place and route again.  1: nothing was boxed in.
"""
import json
import os
import sys

path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "placement_keepouts.json")
keep = json.load(open(path)) if os.path.exists(path) else []
new = 0
for line in open(sys.argv[1]):
    f = line.split()
    if not f or f[0] != "boxed":
        continue
    x, y = float(f[3]), float(f[4])
    near = [k for k in keep if abs(k["x"] - x) < 0.3 and abs(k["y"] - y) < 0.3]
    if near:
        near[0]["r"] = round(near[0]["r"] + 0.4, 2)
    else:
        keep.append({"x": x, "y": y, "r": 0.9, "why": f"{f[1]} boxed in on {f[2]}"})
    new += 1
if new:
    json.dump(keep, open(path, "w"), indent=1)
print(f"{new} boxed-in pads; {len(keep)} placement keep-outs")
sys.exit(0 if new else 1)
