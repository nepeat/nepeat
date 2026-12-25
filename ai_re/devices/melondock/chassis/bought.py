"""Bodies of the bought parts, for the checks and the renders. Nothing here is printed."""
from build123d import Compound

from chassis import box, fuse, rod
from params import *

FRONT = -CARD_T / 2


def card_x(x):
    return CARD_X0 + x


def card_z(y):
    return CARD_SEAT + y


def cbox(x0, x1, y0, y1, d0, d1):
    """Box on the heatsink side of the card: x and y as in card-requirements.md, d above the PCB."""
    return box(card_x(x0), card_x(x1), FRONT - d1, FRONT - d0, card_z(y0), card_z(y1))


def bracket(slots, holes=()):
    y0 = -15.6 - (SLOT_PITCH if slots == 2 else 0)
    p = box(.05, .86, y0, 2.8, BRACKET_BOTTOM + 8, BRACKET_TOP + .86)
    p += box(.05, .86, -11.5, -1.5, BRACKET_BOTTOM, BRACKET_BOTTOM + 8.1)
    p += box(-11.4, .86, y0, 2.8, BRACKET_TOP + .02, BRACKET_TOP + .86)
    for y0, y1, d0, d1 in holes:
        p -= box(-1, 2, FRONT - d1, FRONT - d0, card_z(y0), card_z(y1))
    return p


def pcb():
    p = box(card_x(0), card_x(CARD_LEN), FRONT, -FRONT, card_z(13), card_z(111.15))
    return p + box(card_x(45.2), card_x(95.9), FRONT, -FRONT, card_z(0), card_z(13.1)) \
        - box(card_x(56.1), card_x(57.9), -2, 2, 0, card_z(8))


SINK = [(43, 132, 56, 111), (62, 132, 46, 56.1), (62, 132, 13.5, 40)]      # x and y of its blocks
SINK_BASE, SINK_TOP, FIN = (2.6, 6.6), 14.2, 3.0


def bf2(detail=False):
    """Dell 0JNDCM, positions from card-requirements.md section 5 and one photo, +/- 5 mm."""
    ports = [(20.3, 32.4, 1, 9.6), (37, 48.8, 1, 9.6), (57.5, 73, .2, 13)]
    vents = [(y, y + 4.6, d, d + 4.6) for y in (78, 84, 90, 96) for d in (1.2, 7.2)]
    vents += [(y, y + 4.6, 10.6, 13.6) for y in (20, 26, 37, 43)]
    out = {"pcb": pcb(), "bracket": bracket(1, ports + vents)}
    out["cages"] = Compound([cbox(-4.5, 44.3, 19.2, 33.5, .2, 9.7) - cbox(-6, 40, 20.3, 32.4, 1, 8.8),
                             cbox(-4.5, 44.3, 35.9, 49.9, .2, 9.7) - cbox(-6, 40, 37, 48.8, 1, 8.8)])
    out["rj45"] = cbox(-3, 20.7, 56.6, 73.9, .2, 13.4) - cbox(-4, 8, 59.5, 71, 3.5, 11.5)
    b0, b1 = SINK_BASE
    if not detail:
        out["heatsink"] = fuse(cbox(*s, b0, SINK_TOP) for s in SINK)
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
                fin = cbox(x0, x1, a, a + .5, b1 - .1, SINK_TOP) + cbox(x0, x1, a, a + step - .22, SINK_TOP - .5, SINK_TOP)
                for h in holes:
                    fin = fin - h
                solid += list(fin.solids())
        out["heatsink"] = Compound(solid)
        out["dimples"] = Compound([cbox(x - 1, x + 1, s[2] + 1.2 + i * FIN, s[2] + 2.4 + i * FIN, SINK_TOP - .2, SINK_TOP + .12)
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
    out["battery"] = rod("y", (card_x(150.2), FRONT - 6, card_z(100.2)), 12.5, 5.9)
    out["nc-si"] = cbox(158.4, 166.6, 81.4, 96.6, .1, 6)
    out["label"] = cbox(133.5, 148, 93, 109.5, .05, .3)
    return out


def envelope(slots):
    """Any full-height, half-length card of one or two slots, with components up to the CEM limits."""
    d = ONE_SLOT if slots == 1 else TWO_SLOT
    p = {"pcb": box(card_x(0), card_x(CARD_LEN), FRONT, -FRONT, CARD_SEAT + 8.3, CARD_TOP)
         + box(KEY_X - 11.7, KEY_X + 72, FRONT, -FRONT, CARD_SEAT, CARD_SEAT + 8.4)}
    p["front"] = box(card_x(1), card_x(CARD_LEN - 3), FRONT - d, FRONT - .02, card_z(13), CARD_TOP - 1)
    p["back"] = box(card_x(5), card_x(CARD_LEN - 5), -FRONT + .02, -FRONT + 2.67, card_z(13), CARD_TOP - 3)
    p["bracket"] = bracket(slots)
    return p


def power_plug():
    """8-pin plug and first bend of its cable on a BlueField-3; position scaled from NVIDIA's drawing."""
    return box(card_x(CARD_LEN) + .1, 196, -14, -1, 97, 113) + box(179, 195.5, -14, 20, 99, 113)


def fan_blocks():
    f, y, out = FAN / 2, FAN_Y, {}
    for i in range(FANS):
        out[f"fan {i + 1}"] = box(FAN_X - f, FAN_X + f, y - FAN_T, y - .02, FAN_Z - f, FAN_Z + f)
        y -= FAN_T + FAN_GAP
    return out


def enclosure(detail=False):
    m = MODULE
    x0, x1, y0, y1 = m["x0"], m["x0"] + m["l"], m["yc"] - m["w"] / 2, m["yc"] + m["w"] / 2
    z0 = BAY_IN + BAY_RIB + .02
    p = box(x0, x1, y0, y1, z0, z0 + m["h"] - .02)
    if detail:
        p = p - [box(x0 + 7.5 + i * 6.55, x0 + 12.2 + i * 6.55, y0 - 1, y1 + 1, z0 + 12, z0 + 30) for i in range(18)]
        u = m["yc"] + m["usb_y"]
        p -= box(x0 - 1, x0 + 6, u - 4.5, u + 4.5, z0 + m["usb_z"] - 1.6, z0 + m["usb_z"] + 1.6)
    return p


def placeholder_board():
    """Our board from the interface file only: outline, slot and connector bodies."""
    out = {"board": box(BOARD["x0"], BOARD["x1"], BOARD["y0"], BOARD["y1"], -BOARD["t"], 0)
           - [rod("z", (x, y, -5), 3.2, 9) for x, y in BOARD["holes"]]}
    s = IFACE["slot"]
    x0, x1 = (bx(v) for v in s["body_x_range_mm"])
    w = s["body_width_mm"] / 2
    out["slot"] = box(x0, x1, -w, w, .01, s["body_height_mm"]) - box(x0 + 1, x1 - 1, -1, 1, CARD_SEAT - .5, 20)
    for c in IFACE["connectors"]:
        x, y = bx(c["x_mm"]), by(c["y_mm"])
        a, b = c["body_xy_mm"]
        x0, x1 = (x - a, x) if c["cable_exit"] == "+x" else (x - a / 2, x + a / 2)
        out[c["ref"]] = box(x0, x1, y - b / 2, y + b / 2, .01, c["height_mm"])
    return out


def plugs():
    out = {}
    for c in IFACE["connectors"]:
        if c["cable_exit"] == "+x":
            x, y, b = bx(c["x_mm"]), by(c["y_mm"]), c["body_xy_mm"][1]
            reach = min(33.0, c["cable_clearance_mm"]) if c["ref"] == "J1" else c["cable_clearance_mm"]
            out[c["ref"] + " plug"] = box(x + .1, x + reach, y - b / 2 + 1, y + b / 2 - 1, 1, c["height_mm"] - 1)
    return out
