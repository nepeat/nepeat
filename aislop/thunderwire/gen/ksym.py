"""Read KiCad symbol libraries: resolve 'extends', list pins with positions."""
from __future__ import annotations
import copy
import os
from functools import lru_cache
from sexpr import parse, find, find_all, Q, num

STOCK = os.environ.get("KICAD10_SYMBOL_DIR", "")
LOCAL = {}  # nickname -> path, for project libs


@lru_cache(maxsize=None)
def _lib(nick: str):
    path = LOCAL.get(nick) or os.path.join(STOCK, nick + ".kicad_sym")
    with open(path, encoding="utf-8") as f:
        root = parse(f.read())
    return {s[1]: s for s in find_all(root, "symbol")}


def _rename(sym, old, new):
    sym = copy.deepcopy(sym)
    sym[1] = Q(new)
    for sub in find_all(sym, "symbol"):
        sub[1] = Q(new + sub[1][len(old):])
    return sym


def get(lib_id: str):
    """Fully-resolved symbol s-expr named by its bare name (for lib_symbols)."""
    nick, name = lib_id.split(":", 1)
    lib = _lib(nick)
    sym = lib[name]
    ext = find(sym, "extends")
    if ext is not None:
        base = lib[ext[1]]
        merged = _rename(base, base[1], name)
        # child properties override the parent's
        props = {p[1]: p for p in find_all(sym, "property")}
        out = []
        for x in merged:
            if isinstance(x, list) and x and x[0] == "property" and x[1] in props:
                out.append(props.pop(x[1]))
            else:
                out.append(x)
        idx = max(i for i, x in enumerate(out) if isinstance(x, list) and x[0] == "property") + 1
        out[idx:idx] = list(props.values())
        sym = out
    return sym


def pins(sym):
    """[(unit, number, name, x, y, angle, length, etype)] in symbol coords (Y up)."""
    res = []
    for sub in find_all(sym, "symbol"):
        # sub name: NAME_<unit>_<style>
        parts = sub[1].rsplit("_", 2)
        unit = int(parts[1])
        for p in find_all(sub, "pin"):
            at = find(p, "at")
            length = find(p, "length")
            res.append((unit, str(find(p, "number")[1]), str(find(p, "name")[1]),
                        num(at[1]), num(at[2]), num(at[3]) if len(at) > 3 else 0.0,
                        num(length[1]) if length else 0.0, p[1]))
    return res


def prop(sym, key, default=""):
    for p in find_all(sym, "property"):
        if p[1] == key:
            return str(p[2])
    return default


def unit_count(sym):
    return max([u for u, *_ in pins(sym)] + [1])
