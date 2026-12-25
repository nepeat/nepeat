"""Bodies of the bought parts, for the checks and the renders. Nothing here is printed."""
import numpy as np
import trimesh
from build123d import Axis, Compound, Cone, Cylinder, Plane, Pos, RegularPolygon, extrude, fillet

from chassis import (BASE, BUTTON, CLAMP_Y, EPS_X0, FAN_SCREWS, FLANGE_X, FLANGE_Z, FRONT_Y, LEDS, LUGS, POSTS, REAR_Y, SIDE_X, SIDE_Z,
                     TIE_Y, TURN, box, fuse, rod)
from params import *


def cbox(x0, x1, y0, y1, d0, d1):
    """Box on the card: x and y as in card-requirements.md, d above the component side of the PCB."""
    return box(CARD_X0 + x0, CARD_X0 + x1, y0 + CARD_DY, y1 + CARD_DY, CARD_HIGH + d0, CARD_HIGH + d1)


def bracket(holes=()):
    z0, z1 = BRACKET_Z
    p = box(.05, .86, BRACKET_Y[0], BRACKET_Y[1] + .86, z0, z1) + box(.05, .86, TONGUE_Y, BRACKET_Y[0] + .1, *TONGUE_Z)
    p += box(TAB_X, .86, BRACKET_Y[1] + .02, BRACKET_Y[1] + .86, z0, z1)
    for y0, y1, d0, d1 in holes:
        p -= box(-1, 2, y0 + CARD_DY, y1 + CARD_DY, CARD_HIGH + d0, CARD_HIGH + d1)
    return p


# Scaled from the top and bottom views in NVIDIA's user guide, page 29, and compared with the photo: +/- 1 mm.
# https://docs.nvidia.com/nvidia-bluefield-2-ethernet-dpu-user-guide.pdf
TABS = [(0, 15.4), (33.0, 41.3)]                          # on the card's lower edge, down to y 4.5
EARS = [(5.9, 13.0, 9.5), (96.6, 103.7, 100.2)]           # the bracket's ears under the card: y from, to, and of the screw
RJ45_PINS = [(x, y) for x in (1.45, 4.2, 6.7) for y in (57.7, 72.6)]
UNDER_TAIL = [(163.2, 164.9, 24.3, 28.1, .6), (164.0, 166.0, 38.7, 42.9, 1.2), (160.0, 163.9, 36.4, 43.7, 2.6),
              (161.4, 165.6, 72.2, 76.9, 1.2), (163.9, 165.0, 78.9, 80.6, .6)]        # parts on the underside: x, y and height
USB = (157.8, 165.0, 65.2, 69.9, 6.0)                     # upright USB header with its solder pads; the height is an estimate


def pcb():
    p = cbox(0, CARD_LEN, 12.7, 111.15, -CARD_T, 0) + cbox(44.8, 95.9, 0, 12.8, -CARD_T, 0)
    p += [cbox(a, b, 4.5, 12.8, -CARD_T, 0) for a, b in TABS]
    return p - cbox(56.1, 57.9, -3, 8, -3, 2) - rod("z", (CARD_X0 + 37.2, 8.2 + CARD_DY, CARD_LOW - 1), 3.0, 9)


def lower_edge():
    """The two tabs and the ear that reach over the front edge of our board."""
    return [cbox(a, b, 4.5, 12.8, -CARD_T, 0) for a, b in TABS] + [cbox(-.5, 13.4, *EARS[0][:2], BRACKET_Z[0] - CARD_HIGH, -CARD_T)]


def underside():
    """What hangs below the card near its edges. The ears may be as thick as the bracket is deep there, and their
    screws reach the 2.67 the CEM allows."""
    ears = [cbox(-.5, 13.4, a, b, -CARD_T - (CARD_LOW - BRACKET_Z[0]), -CARD_T) + rod("z", (CARD_X0 + 8.2, y + CARD_DY, CARD_LOW - BACK + .02), 3, BACK - .1)
            for a, b, y in EARS]
    pins = [rod("z", (CARD_X0 + x, y + CARD_DY, CARD_LOW - 1.9), 1.6, 1.9) for x, y in RJ45_PINS]
    return Compound([s for p in (*ears, *pins, *(cbox(*q, -CARD_T - h, -CARD_T) for *q, h in UNDER_TAIL)) for s in p.solids()])


SINK = [(43, 132, 56, 111), (62, 132, 46, 56.1), (62, 132, 13.5, 40)]      # x and y of its blocks
SINK_BASE, SINK_H, FIN = (2.6, 6.6), 14.2, 3.0


def bf2(detail=False):
    """Dell 0JNDCM, positions from card-requirements.md section 5 and one photo, +/- 5 mm."""
    ports = [(20.3, 32.4, 1, 9.6), (37, 48.8, 1, 9.6), (57.5, 73, .2, 13)]
    vents = [(y, y + 4.6, d, d + 4.6) for y in (78, 84, 90, 96) for d in (1.2, 7.2)]
    vents += [(y, y + 4.6, 10.6, 13.6) for y in (20, 26, 37, 43)]
    out = {"pcb": pcb(), "bracket": bracket(ports + vents)}
    out["cages"] = Compound([cbox(-4.5, 44.3, 19.2, 33.5, .2, 9.7) - cbox(-6, 40, 20.3, 32.4, 1, 8.8),
                             cbox(-4.5, 44.3, 35.9, 49.9, .2, 9.7) - cbox(-6, 40, 37, 48.8, 1, 8.8)])
    out["rj45"] = cbox(-3, 20.7, 56.6, 73.9, .2, 13.4) - cbox(-4, 8, 59.5, 71, 3.5, 11.5)
    b0, b1 = SINK_BASE
    if not detail:
        out["heatsink"] = fuse(cbox(*s, b0, 14.5) for s in SINK)
    else:
        holes = [cbox(x, x + 9.4, 74, 84.5, b1, 20) for x in (58.5, 100.7)]
        holes += [cbox(103, 111, 26, 41, b1, 20), cbox(60, 66, 26, 33, b1, 20)]
        solid = []
        for x0, x1, y0, y1 in SINK:
            solid.append(cbox(x0, x1, y0, y1, b0, b1))
            n = round((y1 - y0) / FIN)
            step = (y1 - y0) / n
            for i in range(n):
                a = y0 + i * step
                fin = cbox(x0, x1, a, a + .5, b1 - .1, SINK_H) + cbox(x0, x1, a, a + step - .22, SINK_H - .5, SINK_H)
                for h in holes:
                    fin = fin - h
                solid += list(fin.solids())
        out["heatsink"] = Compound(solid)
        out["dimples"] = Compound([cbox(x - 1, x + 1, s[2] + 1.2 + i * FIN, s[2] + 2.4 + i * FIN, SINK_H - .2, SINK_H + .12)
                                   for s in SINK for x in (47, 54.5, 71, 91, 114, 125.5) if x > s[0] + 2
                                   for i in range(int((s[3] - s[2]) / FIN))
                                   if not any(hx - 1.5 < x < hx + 11 and ha < s[2] + 1.8 + i * FIN < hb
                                              for hx, ha, hb in ((58.5, 73, 86), (100.7, 73, 86), (103, 25, 42), (60, 25, 34)))])
        out["heatpipes"] = Compound([cbox(72, 101, 40.4, 45.8, 3, 8)])
    out["inductors"] = Compound([cbox(x, x + 7.5, y, y + 7.5, .1, 6) for x, y in
                                 ((135, 85), (133, 74), (133, 63), (138, 53), (139, 42), (139.5, 31.5), (140, 20.5))])
    out["chips"] = Compound([cbox(x, x + a, y, y + b, .1, 1.6) for x, y, a, b in
                             ((147, 76, 5, 5), (146, 64, 6, 6), (152, 50, 12, 9), (151, 33, 6, 6), (151, 20, 6, 6), (26, 84, 11, 14),
                              (8, 86, 12, 12), (24, 100, 14, 9), (152, 63, 7, 7), (48, 28, 7, 7), (49, 38, 6, 8))])
    out["caps"] = Compound([cbox(143 + 4 * i, 145.4 + 4 * i, y, y + 4.5, .1, 2.6) for i in range(3) for y in (24, 35, 46, 57, 84)])
    out["battery"] = rod("z", (CARD_X0 + 150.2, 100.2 + CARD_DY, CARD_HIGH + .1), 12.5, 5.9)
    out["nc-si"] = cbox(158.4, 166.6, 81.4, 99.6, .1, 6)
    out["usb"] = cbox(*USB[:4], .05, .6) + cbox(USB[0], USB[1], 66.5, 69.8, .1, USB[4])
    out["tab screws"] = Compound([rod("z", (CARD_X0 + 8.2, y + CARD_DY, CARD_HIGH), 5.6, 2.2) for *_, y in EARS])
    out["under"] = underside()
    out["label"] = cbox(133.5, 148, 93, 109.5, .05, .3)
    return out


def envelope():
    """Any full-height, half-length, one-slot card with parts up to the CEM limits. The outer 6 mm of
    the tail edge and the strip over the gate are left to the check of the card at hand."""
    p = {"pcb": cbox(0, CARD_LEN, 11.3, 111.15, -CARD_T, 0) + cbox(45.2, 129, 0, 11.4, -CARD_T, 0) - cbox(56.1, 57.9, -3, 8, -3, 2)}
    p["front"] = cbox(1, 125.4, 16, 110.1, .02, ONE_SLOT)
    p["front, tail part"] = cbox(134, CARD_LEN - 6, 16, 110.1, .02, ONE_SLOT)
    p["back"] = cbox(5, CARD_LEN - 5, 16, 108, -CARD_T - BACK, -CARD_T - .02)
    p["bracket"] = bracket()
    return p


def fan_blocks():
    """The fans' frames as full blocks with their four 4.3 mm holes, silicone pads left out."""
    out, h = {}, FAN_HOLES / 2
    for r, (x0, x1) in enumerate((ROW1, ROW2)):
        for i, y in enumerate(FAN_Y):
            out[f"fan {3 * r + i + 1}"] = box(x0 + FAN_PAD, x1 - FAN_PAD, y - FAN / 2, y + FAN / 2, FAN_Z - FAN / 2, FAN_Z + FAN / 2) \
                - [rod("x", (x0, y + a * h, FAN_Z + b * h), 4.3, 30) for a in (-1, 1) for b in (-1, 1)]
    return out


J2_PLUG = (118.0, 145.9, 24.0, 43.0, .3, 14.0)


def on_board(x0, x1, y0, y1, z0, z1):
    return box(bx(x0), bx(x1), by(y1), by(y0), BOARD_TOP + z0, BOARD_TOP + z1)


def board_blank():
    b = box(BOARD["x0"], BOARD["x1"], BOARD["y0"], BOARD["y1"], BOARD_TOP - BOARD_T, BOARD_TOP)
    return b - [rod("z", (x, y, 0), 3.2, 20) for x, y in HOLES]


def header(ref, h, pitch=2.54, wide=2.54):
    """Upright pin header with its row along x."""
    x, y = CON[ref]["pin1_xy_mm"]
    n = CON[ref].get("pins", 2)
    return on_board(x - pitch / 2, x + (n - .5) * pitch, y - wide / 2, y + wide / 2, .01, h)


def oculink_socket():
    """Shell of J1 with its tongue, from SFF-8612."""
    x, y, z = PORT
    p = box(x, x + 9.2, y - 6.72, y + 6.72, BOARD_TOP + .01, BOARD_TOP + IFACE["oculink"]["shell_height_mm"])
    return p - (box(x - 1, x + 4.15, y - 6.42, y + 6.42, z - 1.41, z + 1.41) - box(x + .85, x + 5, y - 5.6, y + 5.6, z - .54, z + .54))


def board_blocks():
    """Our board as plain blocks from board-interface.json: outline, socket and everything over 6 mm."""
    s = IFACE["socket"]
    out = {"board": board_blank()}
    slot = on_board(*s["body_x_mm"], *s["body_y_mm"], .01, s["body_height_mm"])
    out["J12"] = slot - on_board(s["body_x_mm"][0] + 1.2, s["body_x_mm"][1] - 1.2, -1, 8.2, s["card_centre_plane_z_mm"] - 1, s["card_centre_plane_z_mm"] + 1)
    out["J1"] = oculink_socket()
    for ref in ("J2", *(f"J{i}" for i in range(21, 27))):
        x0, y0, x1, y1 = CON[ref]["courtyard_mm"]
        out[ref] = on_board(x0 + .5, x1 - .25, y0 + .25, y1 - .25, .01, CON[ref].get("bare_mm", 10.0))
    out |= {ref: header(ref, CON[ref]["bare_mm"]) for ref in ("J7", "J8", "J10", "J11")}
    x, y = CON["J9"]["pin1_xy_mm"]
    out["J9"] = on_board(x - 2.5, x + 5, y - 3.5, y + 2.4, .01, 7)
    for t in IFACE["tall_parts"]:
        if t["what"] == "J1":
            continue
        for i, (x0, y0, x1, y1) in enumerate(t["areas_mm"]):
            out[f"{t['what']} {i + 1}"] = on_board(x0 + .5, x1 - .5, y0 + .3, y1 - .3, .01, t["mm"])
    return out


# What chassis-interface.md allows the board: x0, x1, y0, y1 and the height, plugs included.
GENERAL = 25.0
LIMITS = [(0, 15.5, 0, 5.2, 2.8), (29, 40.5, 0, 5.2, 2.8), (75, 118, 23, 44, 6.0), (0, 7, 0, 24, 20.0), (0, 16, 14, 25, 18.5), (0, 20, 56, 80, 8.0), (0, 1, 56, 76, 6.5), (0, 12, 33, 51, 4.0)]


def board_allowance():
    """Everything the board thread may fill, as one body: 3.0 below, and the height limits above."""
    x1, y1 = BOARD["x1"] - bx(0), -BOARD["y0"]
    p = on_board(0, x1, 0, y1, 0, GENERAL)
    for a, b, c, d, h in LIMITS:
        p -= on_board(a - (1 if a == 0 else 0), b + (1 if b == 168 else 0), c - (1 if c == 0 else 0), d + (1 if d == 80 else 0), h, 99)
    p += on_board(0, x1, 0, y1, -BOARD_T - UNDER + .05, 0) - [rod("z", (x, y, 0), 8, 20) for x, y in (*HOLES, *REST)]
    p -= [box(bx(-1), x + 4.75, y - 4.5, y + 4.5, BOARD_TOP, 99) for x, y in FRONT_HOLES]             # the front panel's lugs
    p -= on_board(118, 146, 23, 44, -9, 99)                          # J2's plug
    p -= on_board(*IFACE["socket"]["body_x_mm"], -1, IFACE["socket"]["body_y_mm"][1], 0, 99)
    return p


def eps_socket():
    """Wire-to-wire plug housing at the free end of the extension, Molex 39-01-2081 without its ears."""
    l, w, h = EPS
    p = box(EPS_X0, X1, EPS_Y - w / 2, EPS_Y + w / 2, EPS_Z - h / 2, EPS_Z + h / 2)
    p += box(X1 - 4.2, X1 - .4, EPS_Y - 1.8, EPS_Y + 1.8, EPS_Z + h / 2 - .1, EPS_Z + h / 2 + 1.4)
    return p - [rod("x", (X1 - 14, EPS_Y - 6.3 + 4.2 * i, EPS_Z - 2.1 + 4.2 * j), 3.6, 20) for i in range(4) for j in range(2)]


def eps_lead():
    """Plug of the outside 12 V lead with its latch, seated in the socket."""
    p = box(X1 + .1, X1 + 13, EPS_Y - 9, EPS_Y + 9, EPS_Z - 4.8, EPS_Z + 4.8)
    return p + box(X1 - 4.6, X1 + 9, EPS_Y - 3.5, EPS_Y + 3.5, EPS_Z + 6.3, EPS_Z + 8.3) + box(X1 + 4, X1 + 7, EPS_Y - 3.5, EPS_Y + 3.5, EPS_Z + 4.7, EPS_Z + 6.4)


def tube(path, d, n=14, wide=1.0):
    """Closed round tube along a dense path, or one that much wider than high."""
    p = np.asarray(path, float)
    t = np.gradient(p, axis=0)
    t /= np.linalg.norm(t, axis=1)[:, None]
    u = np.cross(t[0], [0, 0, 1.0] if abs(t[0][2]) < .9 else [1.0, 0, 0])
    rings = []
    for q, k in zip(p, t):
        u = u - k * (u @ k)
        u /= np.linalg.norm(u)
        v = np.cross(k, u)
        a = np.linspace(0, 2 * np.pi, n, endpoint=False)
        rings.append(q + d / 2 * (np.cos(a)[:, None] * u * wide + np.sin(a)[:, None] * v))
    v = np.vstack([*rings, p[0], p[-1]])
    f, m = [], len(p)
    for i in range(m - 1):
        for j in range(n):
            a, b, c, e = i * n + j, i * n + (j + 1) % n, (i + 1) * n + j, (i + 1) * n + (j + 1) % n
            f += [(a, b, c), (b, e, c)]
    for j in range(n):
        f += [(m * n, (j + 1) % n, j), (m * n + 1, (m - 1) * n + j, (m - 1) * n + (j + 1) % n)]
    g = trimesh.Trimesh(v, np.array(f), process=False)
    g.fix_normals()
    return g


def smooth(points, step=1.0):
    """Even samples along straight lines and arcs already given as dense points, with a smoothed height."""
    p = np.asarray(points, float)
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    t = np.arange(0, s[-1], step)
    q = np.stack([np.interp(t, s, p[:, i]) for i in range(3)], 1)
    k = np.hanning(17)[1:-1]
    k /= k.sum()
    pad = np.pad(q, ((7, 7), (0, 0)), mode="reflect", reflect_type="odd")
    return np.stack([np.convolve(pad[:, i], k, "valid") for i in range(3)], 1)


def arc(x, y, r, a0, a1, z0, z1, n=600):
    a = np.radians(np.linspace(a0, a1, n))
    return np.stack([x + r * np.cos(a), y + r * np.sin(a), np.linspace(z0, z1, n)], 1)


def foam_strips():
    """Every strip of the 4.8 foam as it sits when squeezed: x, y and z, the axis it is squeezed along, and what it pushes
    apart. The assembly notes give the sizes to cut."""
    out = {"over the heatsink": ((*GATE_X, *SINK_Y, SINK_TOP, GATE_Z), 2, "card and lid"),
           "heatsink to the lid's side wall": ((*GATE_X, CARD_Y1, LID_WALL + POCKET, RIB_Z, GATE_Z), 1, "sideways"),
           "heatsink to the wall beside our board": ((*GATE_X, SIDE_Y[1], SINK_Y[0], CARD_HIGH, GATE_Z), 1, "sideways"),
           "under the card": ((*GATE_X, SIDE_Y[1], CARD_Y1, RIB_Z, CARD_LOW), 2, "tray and card"),
           "in the wall beside our board": ((GATE_X[0], 170.8, *SIDE_Y, *LOW_WALL), 2, "tray and lid")}
    return out | {f"lid pin {i + 1}": ((PIN_X[0], TAIL, y - PIN_W / 2, y + PIN_W / 2, CARD_HIGH, CARD_HIGH + PIN_GAP), 2, "card and lid") for i, y in enumerate(PIN_Y)}


def pads():
    """Solid silicone on the rests under the card's tail."""
    return [box(x, TAIL, *y, CARD_LOW - PAD, CARD_LOW) for x, *y in RESTS]


def foam():
    return Compound([box(*b) for b, *_ in foam_strips().values()] + pads())


def plug_bodies():
    """Everything that is plugged in on our board: J2, the six fans, button, lights and sensor."""
    out = {"J2 plug": on_board(*J2_PLUG)}
    for i in range(21, 27):
        x, y = CON[f"J{i}"]["pin1_xy_mm"]
        out[f"J{i} plug"] = on_board(x - 1.4, x + 9, y - 2.4, y + 2.4, 10.05, 14)
    x, y = CON["J9"]["pin1_xy_mm"]
    out["J9 plug"] = on_board(x - 2.5, x + 5, y - 3.5, y + 2.4, 7.05, CON["J9"]["with_plug_mm"])
    return out | {f"{ref} plug": header(ref, 16.5) - header(ref, 8.65) for ref in ("J7", "J8")}


# Two cables: the largest plug the standard allows with a round 7 mm cable, and a common one with a flat braided cable.
# Housing width, height, reach below the middle, length; flex relief or sleeve; cable height and width.
CABLES = {"largest": ((*PLUG[:2], PLUG_LOW, PLUG[2]), (14.0, 6.6, RELIEF), (7.0, 7.0)),
          "flat": ((16.9, 7.0, 2.2, 20.0), (13.0, 5.6, 30.0), (5.0, 13.0))}


def oculink_plug(kind="flat", detail=False):
    """A seated OCuLink plug with its cable, held down on the support."""
    (x, y, z), ((w, h, low, l), (rw, rh, rl), (ch, cw)) = PORT, CABLES[kind]
    x -= SEAT
    p = box(x - l, x, y - w / 2, y + w / 2, z - low, z - low + h)
    if detail:
        p = fillet(p.edges().filter_by(Axis.X), .6)
        p -= [box(x - 11, x - .8, *sorted((y + s * 5.6, y + s * 6.1)), z - low + h - .8, 40) for s in (-1, 1)]       # the latch's press tab
        p += [box(x - a - .4, x - a, y - 3, y + 3, z - low + h - .1, z - low + h + .25) for a in (2.0, 3.4, 4.8, 6.2)]
    p += box(x - 1, x + 5.95, y - 6.36, y + 6.36, z - 1.36, z + 1.36) - box(x + 2, x + 9, y - 5.64, y + 5.64, z - .61, z + .61)
    held, end = SHELF_TOP + .02, X0 - SHELF
    if rl < 10:                                                                 # short relief at the height of the housing
        relief = box(x - l - rl, x - l + .1, y - rw / 2, y + rw / 2, z - low, z - low + rh)
        path = [[x - l - rl + 1, y, z - low + ch / 2 + .02], [X0 - TIE_X[0] + 2, y, held + ch / 2], [end - 45, y, held + ch / 2]]
    else:                                                                       # shrink sleeve that comes down to the shelf
        relief = tube(smooth(np.array([[x - l + .5, y, z - low + rh / 2], [x - l - 4, y, z - low + rh / 2], [x - l - 12, y, held + rh / 2], [x - l - rl, y, held + rh / 2]])), rh, 24, rw / rh)
        path = [[x - l - rl + 3, y, held + rh / 2], [end - 45, y, held + rh / 2]]
    return {"OCuLink plug": p, "OCuLink relief": relief, "OCuLink cable": tube(smooth(np.array(path)), ch, 24, cw / ch)}


def cable_ties(kind="flat"):
    """The two 2.5 mm cable ties that hold the OCuLink cable down."""
    _, y, _ = PORT
    _, (rw, rh, rl), (ch, cw) = CABLES[kind]
    h, w = (ch, cw) if rl < 10 else (rh, rw)
    a, b = next(q for q in TIE_SLOTS if q[1] > w / 2 + 1)
    top = SHELF_TOP + .02 + h + .1
    arch = lambda p, r: fillet(p.edges().filter_by(Axis.X).group_by(Axis.Z)[-1], r)
    return Compound([arch(box(X0 - x - 1.25, X0 - x + 1.25, y - b + .1, y + b - .1, SHELF_Z + .15, top + 1.1), 2.6)
                     - arch(box(X0 - x - 2, X0 - x + 2, y - b + 1.2, y + b - 1.2, SHELF_Z + 1.25, top), 1.5) for x in TIE_X])


def sensor():
    """2N3904 in a TO-92 case and shrink tube, with the cable tie that holds it under its tab on the front panel."""
    x, y, z = SENSOR
    tie = box(x - 1.25, x + 1.25, y - 3.8, y + 3.8, z - 6.2, z + 3.1) - box(x - 2, x + 2, y - 2.9, y + 2.9, z - 5.2, z + 2.1)
    return Compound([rod("x", (x - 3, y, z - 2.6), 5, 9), tie])


LEAD_D = 3.2                                 # sleeved fan lead, scaled from Noctua's drawing
LEAD = 200.0                                 # the fan's own lead


def curved(points, r=5.0):
    """Path through corner points with every corner rounded."""
    p, out = np.asarray(points, float), []
    for i in range(1, len(p) - 1):
        a, b = p[i - 1] - p[i], p[i + 1] - p[i]
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        k = min(r, la / 2, lb / 2)
        t = np.linspace(0, 1, 12)[:, None]
        out.append((1 - t) ** 2 * (p[i] + a / la * k) + 2 * t * (1 - t) * p[i] + t ** 2 * (p[i] + b / lb * k))
    return np.vstack([p[:1], *out, p[-1:]])


def length(path):
    return np.linalg.norm(np.diff(path, axis=0), axis=1).sum()


# Fan 1 is the one beside our board in the inner row, fan 4 the one behind it; fan n goes to J20 + n.
LANE = {1: 215.4, 2: 212.0, 3: 208.6}        # X in the notch, by the fan's place in its row


def fan_leads():
    """Six fan leads from their real exit, a notch in the frame's edge 9.7 mm from a corner, over the 12 V wires to J21 to J26.
    The two layers turn towards the front one inside the other."""
    leads = {}
    for n in range(1, 7):
        x, y = CON[f"J{20 + n}"]["pin1_xy_mm"]
        x, y = bx(x) + 3.8, by(y)
        k, inner = (n - 1) % 3 + 1, n < 4
        side = 1 if k == 1 else -1                   # the two fans beside our board are turned half round
        face = ROW1[1] - FAN_PAD + 1.7 if inner else ROW2[0] + FAN_PAD - 1.7
        top, lane = 33.9 if inner else 30.2, LANE[k]
        way = {(1, True): [(lane, 8, top)], (1, False): [(lane, 12, top)],
               (2, True): [(212, 24, 10.2), (212, 5, top)], (2, False): [(216, 25, 10.2), (215.4, 8, 10.2), (lane, -9, top)],
               (3, True): [(207, 64.5, 12), (lane, 54, 22), (lane, 14, 22), (lane, -9, top)],
               (3, False): [(216, 64, 10.2), (lane, 46, 17), (lane, 14, 17), (lane, -9, top)]}[k, inner]
        bend = -18.5 - 2.5 * (4 - k)                 # the outer lanes turn later, which keeps the leads apart on the slant
        turn = max(lane - (bend - y), x + 6)         # where it meets its row of connectors
        p = [(face, FAN_Y[k - 1] + side * 18.2, FAN_Z + side * 10.3), *way, (lane, bend, top), (turn, y, top), (x, y, top), (x, y, BOARD_TOP + 14)]
        leads[n] = smooth(curved(p, 5))
    return leads


def panel_leads():
    """Two wires to the reset button, four to the lights and two to the temperature sensor."""
    out = []
    x, y = CON["J7"]["pin1_xy_mm"]
    for i in (0, 1):
        a, b = [RECESS[1] + 19.6, BUTTON[0] - 2 + 4 * i, BUTTON[1]], [bx(x) + 2.54 * i, by(y), BOARD_TOP + 16.7]
        out.append(curved([a, [30, *a[1:]], [b[0], a[1], 27.5 + 1.6 * i], [b[0], b[1], 27.5 + 1.6 * i], b], 2.5))
    x, y = CON["J8"]["pin1_xy_mm"]
    for i in range(4):                               # the fourth is the lights' shared ground
        (ly, lz), b = LEDS[min(i, 2)], [bx(x) + 2.54 * i, by(y), BOARD_TOP + 16.7]
        lz += (0, 0, -.7, .7)[i]
        out.append(curved([[X0 + 6.7, ly, lz], [8, ly, lz], [16, by(y), 26.8 + 1.5 * i], [b[0], b[1], 26.8 + 1.5 * i], b], 2.5))
    x, y, z = SENSOR
    for i in (0, 1):
        b = [bx(CON["J9"]["pin1_xy_mm"][0]) + 2.5 * i, by(CON["J9"]["pin1_xy_mm"][1]), BOARD_TOP + 9.9]
        a = [x + 6.1, y - .7 + 1.4 * i, z - 2.6]
        out.append(curved([a, [x + 14, a[1], a[2]], [b[0], a[1] - 3, 30.4], [b[0], b[1], 30.4], b], 3.0))
    return out


def eps_wires():
    """The extension's eight wires, pin for pin: forward from J2, one turn up, and back to the panel. The turn leaves the
    rows upside down, so the bundle also makes half a twist on its way. Odd ones carry 12 V: the upper row, at the latch."""
    out = []
    x0, z0, c, r = bx(J2_PLUG[0]), BOARD_TOP + 5.7, 104.0, 8.6
    x = np.linspace(c + 4, EPS_X0, 300)
    t = np.clip((x - TWIST[0]) / (TWIST[1] - TWIST[0]), 0, 1)
    turn = np.pi * t * t * (3 - 2 * t)
    pitch = np.interp(x, [c + 6, c + 24, EPS_X0 - 14, EPS_X0 - 2], [1, .58, .58, 1])         # drawn together between the connectors
    middle = np.interp(x, [c + 8, 212.0], [z0 + 2 * r, EPS_Z])
    for i in range(4):
        for j in range(2):
            a, b = -6.3 + 4.2 * i, -2.1 + 4.2 * j                                            # place in J2's plug
            loop = arc(c, 0, r - b, -90, -270, 0, 0)
            p = [np.array([[x0, EPS_Y + a, z0 + b]]), np.stack([loop[:, 0], np.full(len(loop), EPS_Y + a), z0 + r + loop[:, 1]], 1)]
            p += [np.stack([x, EPS_Y + pitch * (a * np.cos(turn) + b * np.sin(turn)), middle + pitch * (a * np.sin(turn) - b * np.cos(turn))], 1)]
            out.append(smooth(np.vstack(p)))
    return out


def panel_parts():
    x, f = X0, RECESS[1] + 1.05                 # the button's flange sits on the ring at the bottom of its pocket
    out = {"button": rod("x", (f - 1.8, *BUTTON), 14, 1.8) + rod("x", (f - 2.8, *BUTTON), 9.5, 2) + rod("x", (f, *BUTTON), 12, 18)
           + rod("x", (RECESS[1] + 2.55, *BUTTON), 14, 3)}
    return out | {f"led {i + 1}": rod("x", (x - .6, *l), 3, 7) for i, l in enumerate(LEDS)}


def screw(axis, p, length):
    """Countersunk M3 screw; p is the middle of its head's face."""
    s = Cone(2.9, 1.5, 1.5, align=BASE) + Cylinder(1.45, length, align=BASE)
    s -= extrude(Plane.XY * RegularPolygon(1.15, 6), 1.1)
    return Pos(*p) * TURN[axis] * s


def pan(axis, p, length):
    """M3 pan head screw; p is the middle of its head's seat."""
    d = {"x": (-1, 0, 0), "-x": (1, 0, 0), "z": (0, 0, -1), "-z": (0, 0, 1)}[axis]
    return rod(axis, tuple(a + PAN_H * b for a, b in zip(p, d)), PAN, PAN_H) + rod(axis, p, 2.9, length)


def nut(x, q):
    """M3 nut on a fan screw, from x towards the rear."""
    return Pos(x, *q) * TURN["x"] * (extrude(RegularPolygon(NUT / 2, 6, major_radius=False), NUT_H) - Cylinder(1.5, 9))


def screws():
    """Every screw and nut, by the part it comes off with. Fan screws come off with the fans."""
    out = {
        "front_panel": [screw("x", (X0, y, SCREW_Z), 10) for y in FRONT_Y] + [pan("-z", (*q, BOARD_TOP + LUG_T), 8) for q in FRONT_HOLES],
        "cable_support": [screw("x", (X0 - 3, y, SCREW_Z), 6) for y in TIE_Y],
        "rear_panel": [screw("-x", (X1, y, SCREW_Z), 10) for y in REAR_Y] + [screw("-y", (FLANGE_X, Y1, FLANGE_Z[0]), 8)],
        "fans_outer": [screw("-x", (X1, *q), OUTER_SCREW) for q in FAN_SCREWS] + [nut(ROW2[0] + FAN_PAD - NUT_H, q) for q in FAN_SCREWS],
        "lid": [screw("-z", (*q, TOP), 6) for q in LUGS] + [screw("-z", (*q, TOP), 8) for q in POSTS]
                    + [screw("-y", (a, Y1, SIDE_Z), 8) for a in SIDE_X],
        "lid_to_rear": [screw("-y", (FLANGE_X, Y1, FLANGE_Z[1]), 8)],
        "fans_inner": [pan("-x", (ROW1[1] - FAN_PAD, *q), INNER_SCREW) for q in FAN_SCREWS] + [nut(PLATE_X[0] + NUT_SUNK - NUT_H, q) for q in FAN_SCREWS],
        "socket_clamp": [pan("-z", (EPS_X0 + 8, y, EPS_Z + EPS[2] / 2 + 4.3), 12) for y in CLAMP_Y],
        "board": [pan("-z", (*q, BOARD_TOP), 6) for q in HOLES if q not in FRONT_HOLES],
    }
    return {k: Compound([s for p in v for s in p.solids()]) for k, v in out.items()}


def inserts():
    """Every heat-set insert as (part it sits in, body, screw's group). As wide as its hole, less 0.1."""
    long, short, d = 5.7, 4.0, INSERT - .1
    x1 = TRAY_X1
    out = [("tray", rod("x", (0, y, SCREW_Z), d, long), "front_panel") for y in FRONT_Y]
    out += [("tray", rod("-x", (x1, y, SCREW_Z), d, long), "rear_panel") for y in REAR_Y]
    out += [("tray", rod("-y", (x, 105.2, SIDE_Z), d, long), g) for x, g in [(a, "lid") for a in SIDE_X] + [(FLANGE_X, "rear_panel")]]
    out += [("lid", rod("-y", (FLANGE_X, 105.2, FLANGE_Z[1]), d, long), "lid_to_rear")]
    out += [("tray", rod("-z", (*q, WALL_TOP), d, long), "lid") for q in POSTS]
    out += [("tray", rod("-z", (EPS_X0 + 8, y, EPS_Z - EPS[2] / 2 + 6.5), d, long), "socket_clamp") for y in CLAMP_Y]
    out += [("tray", rod("-z", (*q, FLOOR + UNDER), d, short), "front_panel" if q in FRONT_HOLES else "board") for q in HOLES]
    out += [("front_panel", rod("-z", (*q, WALL_TOP), d, short), "lid") for q in LUGS]
    return out + [("front_panel", rod("x", (X0, y, SCREW_Z), d, short), "cable_support") for y in TIE_Y]
