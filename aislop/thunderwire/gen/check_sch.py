"""Compare the netlist KiCad extracts from the generated schematic with the model in circuit.py:
connectivity (every net, node for node), and per part value, footprint, MPN and the DNP flag."""
from __future__ import annotations
import sys
from sexpr import parse, find, find_all
from model import NC
from circuit import c


def main(netfile):
    root = parse(open(netfile).read())
    cdata = {str(find(x, "ref")[1]): x for x in find_all(find(root, "components"), "comp")}
    comps = set(cdata)
    knets = {}
    for n in find_all(find(root, "nets"), "net"):
        name = str(find(n, "name")[1])
        knets[name] = {(str(find(nd, "ref")[1]), str(find(nd, "pin")[1])) for nd in find_all(n, "node")}
    model = {k: set(v) for k, v in c.nets().items()}
    errs = 0
    miss = set(c.parts) - comps
    extra = comps - set(c.parts)
    if miss or extra:
        errs += 1
        print("component mismatch: missing", sorted(miss)[:20], "extra", sorted(extra)[:20])
    node2k = {}
    for name, nodes in knets.items():
        for nd in nodes:
            node2k[nd] = name
    for net, nodes in sorted(model.items()):
        kn = {node2k.get(nd) for nd in nodes}
        if len(kn) != 1 or None in kn:
            errs += 1
            print(f"SPLIT/MISSING {net}: kicad nets {sorted(str(k) for k in kn)}")
            continue
        k = kn.pop()
        if knets[k] != nodes:
            errs += 1
            print(f"MERGED {net} -> {k}: extra nodes {sorted(knets[k] - nodes)[:8]}")
        base = k.rsplit("/", 1)[-1]
        if base != net:
            errs += 1
            print(f"NAME {net} != {k}")
    # explicit no-connects must not be on any multi-node net
    for ref, p in c.parts.items():
        for num, net in p.pins.items():
            if net == NC:
                k = node2k.get((ref, num))
                if k is not None and len(knets[k]) > 1:
                    errs += 1
                    print(f"NC pin {ref}.{num} is connected to {k}")
    for msg in c.check():
        errs += 1
        print("MODEL", msg)
    for ref, p in sorted(c.parts.items()):
        x = cdata.get(ref)
        if x is None:
            continue
        props = {str(find(q, "name")[1]): (str(find(q, "value")[1]) if find(q, "value") and len(find(q, "value")) > 1 else "")
                 for q in find_all(x, "property")}
        flds = {str(find(q, "name")[1]): (str(q[2]) if len(q) > 2 else "") for q in find_all(find(x, "fields") or [], "field")}
        got = {"value": str(find(x, "value")[1]), "footprint": str(find(x, "footprint")[1]),
               "MPN": props.get("MPN", flds.get("MPN", "")), "dnp": "dnp" in props}
        want = {"value": p.value + (" DNP" if p.dnp else ""), "footprint": p.footprint, "MPN": p.mpn or "", "dnp": bool(p.dnp)}
        for k in want:
            if got[k] != want[k]:
                errs += 1
                print(f"PART {ref}.{k}: schematic {got[k]!r}, model {want[k]!r}")
    print(f"{len(model)} model nets, {len(knets)} kicad nets, {len(comps)} components, {errs} problems")
    return errs


if __name__ == "__main__":
    sys.exit(1 if main(sys.argv[1]) else 0)
