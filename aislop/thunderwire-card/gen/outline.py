"""The outline of the card's board, from case/mech.json: mkpcb.py draws it, stitch.py and check_pcb.py ask it
whether a point is on the board and how far from the edge.

The part inside the card is the board of Framework's Expansion Card template (26 x 30 mm, 24 mm wide over the
first 3.5 mm, the plug in a slot between two ears; Expansion Cards (c) 2021 Framework Computer Inc, CC BY 4.0),
turned so that the plug points to -x.  Beyond the card's end face the board goes on into the lump: 27.2 mm
wide, with the tongue that carries the 1394 socket through the end wall.
"""
from __future__ import annotations
import json
import math
import os

MECH = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "case", "mech.json")))
YC = MECH["plug_origin"][1]
TONGUE_HALF, TONGUE_OUT = 3.05, 0.96        # the tongue the plug's contacts straddle (Molex 105444)


def vertices():
    """(x, y, corner radius), clockwise on the screen from the tip of the north ear."""
    xe, xs = MECH["bay_x"][0], MECH["plug_origin"][0]
    xt = xs - TONGUE_OUT
    (by0, by1), (ey0, ey1), (sy0, sy1) = MECH["bay_y"], MECH["ear_y"], MECH["slot_y"]
    (ly0, ly1), (ft0, ft1) = MECH["lump_y"], MECH["fw_tongue"]
    xn, xl, xb, xf = MECH["ear_x1"], MECH["lump_x0"], MECH["body_end"], MECH["board_end"]
    return [(xe, ey0, 0.3), (xn, ey0, 0.3), (xn, by0, 0.3), (xl - (by0 - ly0), by0, 0), (xl, ly0, 0), (xb, ly0, 1.0),
            (xb, ft0, 0), (xf, ft0, 0), (xf, ft1, 0), (xb, ft1, 0), (xb, ly1, 1.0), (xl, ly1, 0), (xl - (ly1 - by1), by1, 0),
            (xn, by1, 0.3), (xn, ey1, 0.3), (xe, ey1, 0.3), (xe, sy1, 0.3), (xs, sy1, 0.3), (xs, YC + TONGUE_HALF, 0.3),
            (xt, YC + TONGUE_HALF, 0.3), (xt, YC - TONGUE_HALF, 0.3), (xs, YC - TONGUE_HALF, 0.3), (xs, sy0, 0.3), (xe, sy0, 0.3)]


def shapes():
    """The outline as drawing items: ("seg", x1, y1, x2, y2) and ("arc", cx, cy, r, a0, a1) in degrees."""
    verts = vertices()
    ends, out = [], []
    for i, (x, y, r) in enumerate(verts):
        (px, py, _), (nx, ny, _) = verts[i - 1], verts[(i + 1) % len(verts)]
        if not r:
            ends.append(((x, y), (x, y)))
            continue
        d1, d2 = math.hypot(x - px, y - py), math.hypot(nx - x, ny - y)
        u1, u2 = ((x - px) / d1, (y - py) / d1), ((nx - x) / d2, (ny - y) / d2)
        a, b = (x - u1[0] * r, y - u1[1] * r), (x + u2[0] * r, y + u2[1] * r)
        cross = u1[0] * u2[1] - u1[1] * u2[0]
        s = 1 if cross > 0 else -1                    # the centre lies on the side the outline turns to
        cc = (a[0] - s * u1[1] * r, a[1] + s * u1[0] * r)
        a0 = math.degrees(math.atan2(a[1] - cc[1], a[0] - cc[0]))
        a1 = math.degrees(math.atan2(b[1] - cc[1], b[0] - cc[0]))
        out.append(("arc", cc[0], cc[1], r, a0, a0 + ((a1 - a0 + 180) % 360) - 180))
        ends.append((a, b))
    for i, (_, b) in enumerate(ends):
        a = ends[(i + 1) % len(ends)][0]
        if math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9:
            out.append(("seg", b[0], b[1], a[0], a[1]))
    return out


def _polyline():
    pts = []
    for sh in shapes():
        if sh[0] == "seg":
            pts.append(((sh[1], sh[2]), (sh[3], sh[4])))
        else:
            _, cx, cy, r, a0, a1 = sh
            n = 8
            p = [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * k / n)))
                 for k in range(n + 1)]
            pts += list(zip(p, p[1:]))
    return pts


_EDGES = _polyline()


def edge_distance(x, y):
    """Distance from (x, y) to the outline; negative when the point is off the board."""
    best, inside = 1e9, False
    for (x1, y1), (x2, y2) in _EDGES:
        dx, dy = x2 - x1, y2 - y1
        t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
        best = min(best, math.hypot(x - x1 - t * dx, y - y1 - t * dy))
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * dx / dy:
            inside = not inside
    return best if inside else -best


def area():
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in _EDGES)) / 2
