"""Bodies of the bought parts, for the checks and the renders. Nothing here is printed."""
import numpy as np
import trimesh
from build123d import Compound, Cone, Cylinder, Plane, Pos, RegularPolygon, extrude

from chassis import (BASE, BUTTON, CLAMP_Y, EPS_X0, FLANGE_X, FLANGE_Z, FRONT_Y, LEDS, LUGS, POSTS_A, POSTS_B, REAR_Y, SIDE_X,
                     SIDE_Z, TIE_Y, TURN, USB, box, fuse, rod)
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


def pcb():
    p = cbox(0, CARD_LEN, 13, 111.15, -CARD_T, 0) + cbox(45.2, 95.9, 0, 13.1, -CARD_T, 0)
    return p - cbox(56.1, 57.9, -3, 8, -3, 2)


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
    out["nc-si"] = cbox(158.4, 166.6, 81.4, 96.6, .1, 6)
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


def power_plug():
    """8-pin plug and first bend of its cable on a BlueField-3; position scaled from NVIDIA's drawing."""
    return cbox(CARD_LEN + .1, 193, 94, 110, .3, 14.5)


def fan_blocks():
    out = {}
    for r, (x0, x1) in enumerate((ROW1, ROW2)):
        for i, y in enumerate(FAN_Y):
            out[f"fan {3 * r + i + 1}"] = box(x0 + FAN_PAD, x1 - FAN_PAD, y - FAN / 2, y + FAN / 2, FAN_Z - FAN / 2, FAN_Z + FAN / 2)
    return out


def enclosure(detail=False):
    m = MODULE
    x0, x1, y0, y1 = m["x0"], m["x0"] + m["l"], m["yc"] - m["w"] / 2, m["yc"] + m["w"] / 2
    z0 = m["z0"] + .02
    p = box(x0, x1, y0, y1, z0, z0 + m["h"] - .02)
    if detail:
        p = p - [box(x0 + 7.5 + i * 6.55, x0 + 12.2 + i * 6.55, y0 - 1, y1 + 1, z0 + 12, z0 + 30) for i in range(18)]
        p -= box(x0 - 1, x0 + 6, USB[0] - 4.5, USB[0] + 4.5, USB[1] - 1.6, USB[1] + 1.6)
    return p


CON = {c["ref"]: c for c in IFACE["connectors"]}
J1_PLUG = (156.1, 189.0, 49.5, 66.5, -.4, 9.8)
J2_PLUG = (118.0, 145.9, 24.0, 43.0, .3, 14.0)
CABLE_Z = BOARD_TOP + 2.2                    # axis of J1's cable
CABLE_D = 6.5


def on_board(x0, x1, y0, y1, z0, z1):
    return box(bx(x0), bx(x1), by(y1), by(y0), BOARD_TOP + z0, BOARD_TOP + z1)


def board_blank():
    b = box(BOARD["x0"], BOARD["x1"], BOARD["y0"], BOARD["y1"], BOARD_TOP - BOARD_T, BOARD_TOP)
    b -= box(NOTCH[0], NOTCH[1] + 1, NOTCH[2], NOTCH[3], 0, 20)
    return b - [rod("z", (x, y, 0), 3.2, 20) for x, y in HOLES]


def header(ref, h, pitch=2.54, wide=2.54):
    """Upright pin header with its row along x."""
    x, y = CON[ref]["pin1_xy_mm"]
    n = CON[ref].get("pins", 2)
    return on_board(x - pitch / 2, x + (n - .5) * pitch, y - wide / 2, y + wide / 2, .01, h)


def board_blocks():
    """Our board as plain blocks from board-interface.json: outline, socket and everything over 6 mm."""
    s = IFACE["socket"]
    out = {"board": board_blank()}
    slot = on_board(*s["body_x_mm"], *s["body_y_mm"], .01, s["body_height_mm"])
    out["J12"] = slot - on_board(s["body_x_mm"][0] + 1.2, s["body_x_mm"][1] - 1.2, -1, 8.2, s["card_centre_plane_z_mm"] - 1, s["card_centre_plane_z_mm"] + 1)
    out["J1"] = on_board(144, CON["J1"]["mating_face_x_mm"], 50.5, 65.5, .01, 6)
    for ref in ("J2", "J3", *(f"J{i}" for i in range(21, 27))):
        x0, y0, x1, y1 = CON[ref]["courtyard_mm"]
        out[ref] = on_board(x0 + .5, x1 - .25, y0 + .25, y1 - .25, .01, CON[ref]["bare_mm"])
    out |= {ref: header(ref, CON[ref]["bare_mm"]) for ref in ("J7", "J8", "J10", "J11")}
    x, y = CON["J9"]["pin1_xy_mm"]
    out["J9"] = on_board(x - 2.5, x + 5, y - 3.5, y + 2.4, .01, 7)
    for i, (x0, y0, x1, y1) in enumerate(next(p for p in IFACE["heights_above_board"]["over_10_mm"] if p["ref"] == "C14, C15")["courtyard_mm"]):
        out[f"C{14 + i}"] = on_board(x0 + 1.5, x1 - 1.5, y0 + .3, y1 - .3, .01, 10.5)
    return out


# What chassis-interface.md allows the board: x0, x1, y0, y1 and the height, plugs included.
GENERAL = 25.0
LIMITS = [(130, 168, 45, 80, 10.0), (75, 118, 23, 44, 6.0), (0, 30, 24, 58, 8.0), (0, 22, 58, 80, 11.0), (0, 7, 0, 24, 20.0), (0, 13, 14, 25, 18.5)]


def board_allowance():
    """Everything the board thread may fill, as one body: 3.0 below, and the height limits above."""
    x1, y1 = BOARD["x1"] - bx(0), -BOARD["y0"]
    p = on_board(0, x1, 0, y1, 0, GENERAL)
    for a, b, c, d, h in LIMITS:
        p -= on_board(a - (1 if a == 0 else 0), b + (1 if b == 168 else 0), c - (1 if c == 0 else 0), d + (1 if d == 80 else 0), h, 99)
    p += on_board(0, x1, 0, y1, -BOARD_T - UNDER + .05, 0) - [rod("z", (x, y, 0), 8, 20) for x, y in (*HOLES, REST)]
    p -= on_board(118, 146, 23, 44, -9, 99)                          # J2's plug
    p -= on_board(*IFACE["socket"]["body_x_mm"], -1, IFACE["socket"]["body_y_mm"][1], 0, 99)
    return p - box(NOTCH[0], NOTCH[1] + 1, NOTCH[2], NOTCH[3], 0, 60)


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


def tube(path, d, n=14):
    """Closed round tube along a dense path."""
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
        rings.append(q + d / 2 * (np.cos(a)[:, None] * u + np.sin(a)[:, None] * v))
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


ENC_PLUG = (MODULE["x0"] + MODULE["l"] + 3, 33.0, MODULE["yc"], MODULE["z0"] + 14.0)      # x, length, y, z; an assumption until there is a sample


def oculink_path():
    """0.5 m round cable: a U-turn behind the board, then one more loop on top of the first."""
    y1, y2 = by(58), ENC_PLUG[2]
    ym, r = (y1 + y2) / 2, (y1 - y2) / 2
    xy = np.vstack([[[bx(156) + 33, y1, 0]], arc(207.0, ym, r, 90, -90, 0, 0), arc(171.0, ym, r, -90, -270, 0, 0),
                    arc(207.0, ym, r, 90, -90, 0, 0), [[ENC_PLUG[0] + ENC_PLUG[1], y2, 0]]])
    s = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))]
    t = np.arange(0, s[-1], 1.0)
    # Height along the cable: low under the enclosure's plug, then up over J1's plug.
    turn = 207.0 - xy[0][0] + np.pi * r + 36
    z = np.interp(t, [0, turn - 36, turn + 6, turn + 62, turn + 100, s[-1]], [CABLE_Z, 8.4, 11.0, 21.6, CABLE_Z + 14.2, ENC_PLUG[3]])
    k = np.hanning(33)[1:-1]
    z = np.convolve(np.pad(z, 15, mode="edge"), k / k.sum(), "valid")
    return np.stack([np.interp(t, s, xy[:, 0]), np.interp(t, s, xy[:, 1]), z], 1)


def foam():
    """Silicone foam and pads, as they sit when compressed. The assembly notes give the strips to cut."""
    (g0, g1), (w0, w1), roof = GATE_X, SIDE_Y, SINK_TOP + 2.3
    jamb = BOARD_TOP + 9.45
    out = [box(g0, g1, SINK_Y[0], SINK_Y[1], SINK_TOP, roof), box(g0, g1, SINK_Y[1], 105.5, CARD_HIGH, roof),
           box(g0, g1, w1, SINK_Y[0], CARD_HIGH, roof), box(g0, 134.2, w0, w1, jamb, jamb + .5),
           box(g0, g1, .5, 105.2, CARD_LOW - 4.0, CARD_LOW), box(g0, g1, CARD_Y1, 105.2, 9, CARD_HIGH),
           box(133.1, 171, w0, w1, CARD_LOW - .4, CARD_HIGH + .6)]
    out += [box(164.6, TAIL, y, y + 12, CARD_LOW - 1, CARD_LOW) for y in (12, 47, 88)]
    m = MODULE
    out += [box(x, x + 20, m["yc"] + d - 5, m["yc"] + d + 5, m["z0"] + m["h"], LID) for x in (15, 95) for d in (-25, 20)]
    return Compound(out + [box(163.6, 168.4, y - 2.4, y + 2.4, CARD_HIGH, CARD_HIGH + 1.6) for y in (18, 62)])


def plug_bodies():
    """Everything that is plugged in: OCuLink, J2, the six fans, button and lights."""
    x, l, y, z = ENC_PLUG
    out = {"J1 plug": on_board(*J1_PLUG[:4], *J1_PLUG[4:]), "J2 plug": on_board(*J2_PLUG),
           "enclosure plug": box(x, x + l, y - 8.5, y + 8.5, z - 5, z + 5)}
    for i in range(21, 27):
        x, y = CON[f"J{i}"]["pin1_xy_mm"]
        out[f"J{i} plug"] = on_board(x - 1.4, x + 9, y - 2.4, y + 2.4, 10.05, 14)
    x, y = CON["J9"]["pin1_xy_mm"]
    out["J9 plug"] = on_board(x - 2.5, x + 5, y - 3.5, y + 2.4, 7.05, CON["J9"]["with_plug_mm"])
    return out | {f"{ref} plug": header(ref, 16.5) - header(ref, 8.65) for ref in ("J7", "J8")}


def sensor():
    """2N3904 in a TO-92 case and shrink tube, with the cable tie that holds it under its tab on the front panel."""
    x, y, z = SENSOR
    tie = box(x - 1.25, x + 1.25, y - 3.8, y + 3.8, z - 6.2, z + 3.1) - box(x - 2, x + 2, y - 2.9, y + 2.9, z - 5.2, z + 2.1)
    return Compound([rod("x", (x - 3, y, z - 2.6), 5, 9), tie])


LEAD_D = 2.6                                 # sleeved fan lead, an estimate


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


def fan_leads():
    """Six fan leads: down the space between the rows, through the notch, over the 12 V wires and the
    OCuLink cable, and down onto J21 to J26."""
    out = []
    for i in range(6):
        row, col = divmod(i, 3)
        x, y = CON[f"J{21 + i}"]["pin1_xy_mm"]
        x, y = bx(x) + 3.8, by(y)
        lane, up = (col - 1) * 3.0, 30.0 + 3.0 * row              # three side by side, two layers
        start = [ROW1[1] + .5 if row == 0 else ROW2[0] - .5, FAN_Y[col] - 15.5, 36.0 - 2.9 * row]
        g = 212.0 + lane
        out.append(curved([start, [g, start[1], start[2]], [g, -14, up], [g, -27, up], [196 + lane, -52 - lane, up], [146, -57 + lane, up], [x, y, up - .5 * row], [x, y, BOARD_TOP + 14.3]]))
    return out


def panel_leads():
    """Two wires to the reset button, four to the lights and two to the temperature sensor."""
    out = []
    for ref, n in (("J7", 2), ("J8", 4)):
        x, y = CON[ref]["pin1_xy_mm"]
        for i in range(n):
            a = [18.5, BUTTON[0] - 2 + 4 * i, BUTTON[1]] if ref == "J7" else [X0 + 6.7, LEDS[min(i, 2)][0] + (0 if i < 3 else 1.1), LEDS[min(i, 2)][1] + (.6 if i == 2 else -.6 if i == 3 else 0)]
            b = [bx(x) + 2.54 * i, by(y), BOARD_TOP + 16.7]
            mid = [a[0] + 5, a[1], a[2]] if ref == "J7" else [a[0] + 3.5, a[1], a[2]]
            out.append(curved([a, mid, [b[0], b[1], b[2] + 3], b], 2.5))
    x, y, z = SENSOR
    for i in (0, 1):
        b = [bx(CON["J9"]["pin1_xy_mm"][0]) + 2.5 * i, by(CON["J9"]["pin1_xy_mm"][1]), BOARD_TOP + 9.9]
        a = [x + 6.1, y - .7 + 1.4 * i, z - 2.6]
        out.append(curved([a, [b[0], a[1], a[2]], [b[0], b[1], a[2]], b], 6.0))
    return out


def eps_wires():
    """The extension's eight wires: forward from J2, one turn up, and back to the panel."""
    out = []
    x0, z0 = bx(J2_PLUG[0]), BOARD_TOP + 5.7
    for i in range(4):
        for j in range(2):
            y, dz = EPS_Y - 6.3 + 4.2 * i, -2.1 + 4.2 * j
            r = 8.6 - dz
            c, h = 104.0, z0 + 8.6
            turn = arc(c, 0, r, -90, -270, 0, 0)
            p = [np.array([[x0, y, z0 + dz]])] + [np.stack([turn[:, 0], np.full(len(turn), y), h + turn[:, 1]], 1)]
            zt = h + 8.6 - dz
            p += [np.array([[185.0, y, zt], [212.0, y, EPS_Z - dz], [EPS_X0, y, EPS_Z - dz]])]
            out.append(smooth(np.vstack(p)))
    return out


def panel_parts():
    x = X0
    out = {"button": rod("x", (x - 1.8, *BUTTON), 14, 1.8) + rod("x", (x - 2.8, *BUTTON), 9.5, 2) + rod("x", (x, *BUTTON), 12, 18)
           + rod("x", (.05, *BUTTON), 14, 3)}
    return out | {f"led {i + 1}": rod("x", (x - .6, *l), 3, 7) for i, l in enumerate(LEDS)}


def screw(axis, p, length):
    """Countersunk M3 screw; p is the middle of its head's face."""
    s = Cone(2.9, 1.5, 1.5, align=BASE) + Cylinder(1.45, length, align=BASE)
    s -= extrude(Plane.XY * RegularPolygon(1.15, 6), 1.1)
    return Pos(*p) * TURN[axis] * s


def screws():
    """All outside screws, by the part they hold, and the ones on the board and the socket clamp."""
    h = FAN_HOLES / 2
    fan = [(y + a * h, FAN_Z + a * h) for y in FAN_Y for a in (-1, 1)]
    out = {
        "front_panel": [screw("x", (X0, y, SCREW_Z), 10) for y in FRONT_Y],
        "usb_rest": [screw("x", (X0 - 3, y, SCREW_Z), 6) for y in TIE_Y],
        "rear_panel": [screw("-x", (X1, y, SCREW_Z), 10) for y in REAR_Y] + [screw("-y", (FLANGE_X, Y1, FLANGE_Z[0]), 8)]
                      + [screw("-x", (X1, *q), 30) for q in fan],
        "lid_card": [screw("-z", (*q, TOP), 8) for q in LUGS + POSTS_A] + [screw("-y", (a, Y1, SIDE_Z), 8) for a in SIDE_X] + [screw("-y", (FLANGE_X, Y1, FLANGE_Z[1]), 8)],
        "lid_tb": [screw("-z", (*q, TOP), 8) for q in POSTS_B],
        "fan_plate": [screw("x", (PLATE_X[0], *q), 30) for q in fan],
    }
    z = EPS_Z + EPS[2] / 2 + 4.3
    out["socket_clamp"] = [rod("z", (EPS_X0 + 8, y, z), 5.5, 2) + rod("-z", (EPS_X0 + 8, y, z + .1), 2.9, 12) for y in CLAMP_Y]
    out["board"] = [rod("z", (*q, BOARD_TOP), 5.5, 2) + rod("-z", (*q, BOARD_TOP + .1), 2.9, 5) for q in HOLES]
    return {k: Compound([s for p in v for s in p.solids()]) for k, v in out.items()}
