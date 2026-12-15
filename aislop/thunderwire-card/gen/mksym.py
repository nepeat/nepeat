"""Generate hw/lib/thunderwire.kicad_sym: box symbols for the custom parts + power-rail symbols."""
from __future__ import annotations
import os
import sys
from sexpr import Q, dump, parse, find, find_all
import ksym
import parts

FONT = ["effects", ["font", ["size", 1.27, 1.27]]]
SMALL = ["effects", ["font", ["size", 1.016, 1.016]]]
PITCH = 2.54
PINLEN = 2.54


def prop(name, value, x, y, hide=False, justify=None):
    p = ["property", Q(name), Q(value), ["at", x, y, 0]]
    if hide:
        p.append(["hide", "yes"])
    eff = ["effects", ["font", ["size", 1.27, 1.27]]]
    if justify:
        eff.append(["justify", justify])
    p.append(eff)
    return p


def unit_geometry(left, right):
    n = max(len(left), len(right), 1)
    wl = max([len(p[0]) for p in left] + [1])
    wr = max([len(p[0]) for p in right] + [1])
    width = max(15.24, (wl + wr) * 0.95 + 5.08)
    half = (int(width / 2 / 2.54) + 1) * 2.54
    top = (int((n - 1) * PITCH / 2 / 2.54) + 1) * 2.54
    return half, top, n


def box_symbol(name, d):
    sym = ["symbol", Q(name), ["pin_names", ["offset", 0.762]], ["exclude_from_sim", "no"], ["in_bom", "yes"],
           ["on_board", "yes"]]
    half0, top0, _ = unit_geometry(d["units"][0][1], d["units"][0][2])
    sym += [prop("Reference", d["ref"], -half0, top0 + 3.81, justify="left"),
            prop("Value", name, -half0, top0 + 1.905, justify="left"),
            prop("Footprint", "", 0, 0, hide=True), prop("Datasheet", "", 0, 0, hide=True),
            prop("Description", d["desc"], 0, 0, hide=True)]
    for ui, (title, left, right) in enumerate(d["units"], start=1):
        half, top, n = unit_geometry(left, right)
        bottom = top - (n - 1) * PITCH - 2.54
        body = ["symbol", Q(f"{name}_{ui}_1"),
                ["rectangle", ["start", -half, top + 2.54], ["end", half, bottom],
                 ["stroke", ["width", 0.254], ["type", "default"]], ["fill", ["type", "background"]]],
                ["text", Q(title), ["at", 0, bottom - 1.778, 0], ["effects", ["font", ["size", 1.27, 1.27], ["italic", "yes"]]]]]
        for side, plist in (("L", left), ("R", right)):
            for i, (pname, num, etype) in enumerate(plist):
                y = top - i * PITCH
                x, ang = (-half - PINLEN, 0) if side == "L" else (half + PINLEN, 180)
                body.append(["pin", etype, "line", ["at", x, y, ang], ["length", PINLEN],
                             ["name", Q(pname), SMALL], ["number", Q(num), SMALL]])
        sym.append(body)
    return sym


def rail_symbol(rail, template):
    """Clone the stock power:+3V3 symbol under a new name/value."""
    import copy
    s = copy.deepcopy(template)

    def walk(node):
        for i, x in enumerate(node):
            if isinstance(x, list):
                walk(x)
            elif isinstance(x, str) and "+3V3" in x:
                node[i] = type(x)(x.replace("+3V3", rail))
    walk(s)
    return s


def main(out):
    lib = ["kicad_symbol_lib", ["version", "20251024"], ["generator", Q("thunderwire-gen")],
           ["generator_version", Q("10.0")]]
    for name, d in parts.SYMS.items():
        lib.append(box_symbol(name, d))
    tmpl = ksym.get("power:+3V3")
    for rail in parts.RAILS:
        lib.append(rail_symbol(rail, tmpl))
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w") as f:
        f.write(dump(lib) + "\n")
    print("wrote", out, len(lib) - 4, "symbols")


if __name__ == "__main__":
    main(sys.argv[1])
