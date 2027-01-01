# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0"]
# ///
"""Bench bus bar for one device with the 12 V connector modelled in ../cad/connector.py.

    uv run test_bar.py     write stl/*.stl (in print position) and test-bar.step

Frame, in mm: x across the bars, y up from the bench (along the rack bars), z away from the device.
z = 0 is the stop face, which touches the tips of the connector's side walls. The bars reach to z = -DEPTH.
Bar A is the short one, at -x. Bar B is the long one, at +x. Neither has a fixed polarity.
"""

from pathlib import Path

import cadquery as cq

HERE = Path(__file__).resolve().parent

# Connector, from Amphenol GS-20-0451 revision A
PITCH = 17.0
DEPTH = 18.0             # bar past the stop face; 14.85 minimum, 20.10 maximum
# Copper
BAR_T, BAR_W = 3.0, 30.0
LENGTH = {"a": 80.0, "b": 120.0}
PIN_HOLE = 38.0          # from the mating end to the centre of the hole
BOLT_HOLE = {"a": 65.0, "b": 105.0}
HOLE = 8.5               # every hole in the copper: M8 clearance, and the pin
# Cable and lug
CABLE = 12.0             # outside diameter of the cable
CABLE_X = 15.0
# Print
GAP_T, GAP_W = 0.4, 0.6  # bar slot wider than the bar, in total
PIN = 8.2
HALF_W, HALF_H = 35.0, 21.0
POCKET_X = 31.5          # room for an M8 x 25 bolt, from its head to past its nut
CAVITY = BAR_W / 2 + GAP_W / 2
SOCKET_X, SOCKET_Y = 16.5, 18.6     # inside of the socket around the connector
SOCKET_WALL = 2.0
SOCKET_Z = -20.0
NOSE_Z = 10.5            # room for the nose plates, which stand 8.66 past the stop face
CLAMP_Z, END_Z = 130.0, 150.0
SCREWS = [(-24, 18), (24, 18), (24, 53), (-28.3, 95), (-28, 140), (0, 140), (28, 140)]
FOOT_X, FOOT_T = 54.0, 6.0
TAG, TAG_RIM, TAG_RIM_T = 15.0, 18.0, 1.6
TAG_X = 12.0

SIDE = {"a": -1, "b": 1}


def box(x0, x1, y0, y1, z0, z1):
    return cq.Workplane("XY").box(x1 - x0, y1 - y0, z1 - z0, centered=False).translate((x0, y0, z0))


def rod(x0, x1, y, z, d):
    return cq.Workplane("YZ", origin=(x0, y, z)).circle(d / 2).extrude(x1 - x0)


def bolt_z(k):
    return BOLT_HOLE[k] - DEPTH


def end_z(k):
    return LENGTH[k] - DEPTH


def cavities():
    """Everything cut from the block. Above and below the split it is the same, so both halves print open side up."""
    h = CAVITY
    za, zb = bolt_z("a"), bolt_z("b")
    slot = (BAR_T + GAP_T) / 2
    outer = PITCH / 2 + slot
    inner = PITCH / 2 - slot
    cuts = [
        box(-SOCKET_X, SOCKET_X, -SOCKET_Y, SOCKET_Y, SOCKET_Z, 0),
        box(-outer, outer, -h, h, 0, NOSE_Z),
        box(-outer, -inner, -h, h, 0, end_z("a") + 1),
        box(inner, outer, -h, h, 0, end_z("b") + 1),
        # Bar A: lug and nut outside, bolt head inside, then lug barrel and cable
        box(-POCKET_X, -inner, -h, h, za - 14, za + 23),
        box(-inner - 1, 1.0, -h, h, za - 11, za + 11),
        box(-24, -6, -h, h, end_z("a"), CLAMP_Z),
        # Bar B
        box(inner, POCKET_X, -h, h, zb - 14, zb + 23),
        box(-1.0, inner + 1, -h, h, zb - 11, zb + 11),
        box(6, 24, -h, h, end_z("b"), CLAMP_Z),
        # Pin through both bars, closed at both ends
        rod(-16.5, 16.5, 0, PIN_HOLE - DEPTH, PIN + 0.3),
    ]
    for s in (-1, 1):
        c = cq.Workplane("XY", origin=(s * CABLE_X, 0, CLAMP_Z - 1)).circle(CABLE / 2 + 0.3).extrude(END_Z - CLAMP_Z + 2)
        for z in (CLAMP_Z + 4, CLAMP_Z + 10, CLAMP_Z + 16):   # teeth that bite 0.6 into the jacket
            c = c.cut(cq.Workplane("XY", origin=(s * CABLE_X, 0, z - 0.8)).circle(CABLE).circle(CABLE / 2 - 0.6).extrude(1.6))
        cuts.append(c)
    out = cuts[0]
    for c in cuts[1:]:
        out = out.union(c)
    return out


def body():
    sx, h = SOCKET_X + SOCKET_WALL, HALF_H
    b = box(-HALF_W, HALF_W, -h, h, 0, END_Z).union(box(-sx, sx, -h, h, SOCKET_Z, 0))
    return b.cut(cavities())


def base():
    b = body().intersect(box(-99, 99, -99, 0, -99, 199))
    for s in (-1, 1):
        for z0, z1 in ((5, 35), (112, 142)):
            x0, x1 = sorted((s * (HALF_W - 0.5), s * FOOT_X))
            b = b.union(box(x0, x1, -HALF_H, -HALF_H + FOOT_T, z0, z1))
            slot = cq.Workplane("XZ", origin=(s * (HALF_W + FOOT_X) / 2, 0, (z0 + z1) / 2)).slot2D(12.0, 5.5).extrude(99)
            b = b.cut(slot)
    for x, z in SCREWS:
        b = b.cut(cq.Workplane("XZ", origin=(x, 0, z)).circle(2.25).extrude(16))
        w = 3.65                          # half of a 7.0 nut plus clearance
        if x == 0:
            b = b.cut(box(-w, w, -11.6, -8, z - 4.2, END_Z + 1))
        else:
            x0, x1 = sorted((x - 4.2 * (1 if x > 0 else -1), (HALF_W + 1) * (1 if x > 0 else -1)))
            b = b.cut(box(x0, x1, -11.6, -8, z - w, z + w))
    return b


def lid():
    b = body().intersect(box(-99, 99, 0, 99, -99, 199))
    for x, z in SCREWS:
        b = b.cut(cq.Workplane("XZ", origin=(x, 99, z)).circle(2.25).extrude(199))
    for k, s in SIDE.items():
        x, z, r, t = s * TAG_X, bolt_z(k), TAG_RIM / 2 + 0.2, TAG / 2 + 0.15
        b = b.cut(box(x - r, x + r, CAVITY - 0.1, CAVITY + TAG_RIM_T + 0.2, z - r, z + r))
        b = b.cut(box(x - t, x + t, CAVITY, HALF_H + 1, z - t, z + t))
    return b


def tag(sign):
    """Drops into the lid from inside, so it cannot fall out. Either sign fits either bar."""
    r, t = TAG_RIM / 2, TAG / 2
    y0 = CAVITY + 0.1
    b = box(-r, r, y0, y0 + TAG_RIM_T, -r, r).union(box(-t, t, y0, HALF_H, -t, t))
    b = b.union(box(-5, 5, HALF_H, HALF_H + 1.0, -1.25, 1.25))
    if sign == "+":
        b = b.union(box(-1.25, 1.25, HALF_H, HALF_H + 1.0, -5, 5))
    return b


def pin():
    """Carries the push and pull of mating. Two flats let it print lying down."""
    return rod(-16, 16, 0, 0, PIN).intersect(box(-20, 20, -PIN / 2 + 0.6, PIN / 2 - 0.6, -20, 20))


def cap():
    """Plugs the socket when no device is on it."""
    sx, x, y = SOCKET_X + SOCKET_WALL, SOCKET_X - 0.25, SOCKET_Y - 0.25
    b = box(-sx, sx, -HALF_H, HALF_H + 12, SOCKET_Z - 2.4, SOCKET_Z)
    b = b.union(box(-x, x, -y, y, SOCKET_Z, -2).cut(box(-x + 1.8, x - 1.8, -y + 1.6, y - 1.6, SOCKET_Z, 0)))
    for s in (-1, 1):                     # small ribs that give the plug its grip
        for v in (-9, 9):
            b = b.union(box(*sorted((s * (x - 0.5), s * (x + 0.3))), v - 0.5, v + 0.5, SOCKET_Z, -6))
    return b


def fit_gauge():
    """The front of the base alone: bar slots, spacing, stop face, nose room, pin groove, lower half of the socket."""
    sx = SOCKET_X + SOCKET_WALL
    return body().intersect(box(-sx, sx, -HALF_H, 0, SOCKET_Z, 30))


def fit_strip():
    """Plastic stand-in for the front of a bar, so that the gauge can be tried before any copper is cut."""
    return strip(50.0, (PIN_HOLE,))


def strip(length, holes):
    """Copper strip with its width along y, its mating end at z = -DEPTH and a 0.6 chamfer on that end."""
    b = box(-BAR_T / 2, BAR_T / 2, -BAR_W / 2, BAR_W / 2, -DEPTH, length - DEPTH)
    b = b.faces("<Z").edges("|Y").chamfer(0.6)
    for h in holes:
        b = b.cut(rod(-9, 9, 0, h - DEPTH, HOLE))
    return b


def copper(k):
    return strip(LENGTH[k], (PIN_HOLE, BOLT_HOLE[k])).translate((SIDE[k] * PITCH / 2, 0, 0))


def joint(k):
    """Lug, M8 x 25 bolt, washers and cable. Typical sizes, for clearance only. The bolt head is on the inside."""
    z, face, back = bolt_z(k), PITCH / 2 + BAR_T / 2, PITCH / 2 - BAR_T / 2
    lug = box(face, face + 2.5, -11, 11, z - 11, z + 14).union(
        cq.Workplane("XY", origin=(face + 5.5, 0, z + 12)).circle(5.5).extrude(26))
    metal = lug.union(rod(back - 1.6, back, 0, z, 16)).union(rod(back - 6.9, back - 1.6, 0, z, 15))
    metal = metal.union(rod(face + 2.5, face + 6.3, 0, z, 16)).union(rod(face + 6.3, face + 12.8, 0, z, 15))
    metal = metal.union(rod(back - 2, back - 1.6 + 25, 0, z, 8))
    cable = cq.Workplane("XY", origin=(CABLE_X, 0, z + 38)).circle(CABLE / 2 - 0.65).extrude(190 - z - 38)
    if k == "a":
        metal, cable = metal.mirror("YZ"), cable.mirror("YZ")
    return metal, cable


def parts():
    """Everything in its assembled place: name -> (shape, colour)."""
    petg, lidc, cu, steel = (0.25, 0.30, 0.38), (0.45, 0.52, 0.62), (0.85, 0.52, 0.30), (0.70, 0.72, 0.75)
    out = {"base": (base(), petg), "lid": (lid(), lidc), "pin": (pin().translate((0, 0, PIN_HOLE - DEPTH)), (0.9, 0.9, 0.85)), "cap": (cap(), (0.90, 0.55, 0.15))}
    for k, s in SIDE.items():
        m, c = joint(k)
        out[f"bar_{k}"] = (copper(k), cu)
        out[f"joint_{k}"] = (m, steel)
        out[f"cable_{k}"] = (c, (0.12, 0.12, 0.12))
    # Shown one way round. Which is right is decided with a meter.
    for k, sign, name in (("a", "-", "tag_minus"), ("b", "+", "tag_plus")):
        out[name] = (tag(sign).translate((SIDE[k] * TAG_X, 0, bolt_z(k))), (0.95, 0.95, 0.95))
    return out


def printed():
    """STL name -> shape turned into print position. None of them needs supports."""
    up = lambda s: s.rotate((0, 0, 0), (1, 0, 0), 90)       # y becomes the print height
    down = lambda s: s.rotate((0, 0, 0), (1, 0, 0), -90)
    flat = lambda s: s.rotate((0, 0, 0), (0, 1, 0), 90)
    return {
        "base": up(base()), "lid": down(lid()), "pin": up(pin()), "cap": cap(),
        "tag-plus": up(tag("+")), "tag-minus": up(tag("-")),
        "fit-gauge": up(fit_gauge()), "fit-strip": flat(fit_strip()),
    }


def main():
    (HERE / "stl").mkdir(exist_ok=True)
    for name, shape in printed().items():
        b = shape.val().BoundingBox()
        shape = shape.translate((-b.center.x, -b.center.y, -b.zmin))
        assert shape.val().isValid() and len(shape.solids().vals()) == 1, name
        cq.exporters.export(shape, str(HERE / "stl" / f"{name}.stl"), tolerance=0.02, angularTolerance=0.2)
        v = shape.val().Volume() / 1000
        print(f"{name:10} {b.xlen:6.1f} x {b.ylen:6.1f} x {b.zlen:5.1f}   {v:6.1f} cm3   {v * 1.27:5.0f} g")
    asm = cq.Assembly(name="test_bar")
    for name, (shape, colour) in parts().items():
        asm.add(shape, name=name, color=cq.Color(*colour, 1.0))
    asm.export(str(HERE / "test-bar.step"))


if __name__ == "__main__":
    main()
