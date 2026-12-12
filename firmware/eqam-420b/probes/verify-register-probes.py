#!/usr/bin/env python3
"""Verify decoded LAB register controls against post-fit Verilog and routing."""

import argparse
from collections import Counter, defaultdict
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
from register_topology import Link, decode_register

spec = importlib.util.spec_from_file_location("register_bits", ROOT / "register-bits.py")
raw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(raw)
GEOMETRY = {1539: (2386, 2354), 5079: (4575, 4314), 7443: (5568, 5084)}
VODEF = re.compile(r"// Location: FF_X(\d+)_Y(\d+)_N(\d+)\ndffeas (reg\d+)\s*\((.*?)\);", re.S)
VOPORT = re.compile(r"\.(clk|clrn|ena|sclr|sload)\(([^)]*)\)")
CLOCK_SRC = {"LAB_CONTROL_MUX": 0, "BLK_CLK_BUF": 4}
CLEAR_SRC = CLOCK_SRC
DEFAULT_PORTS = {"CLRN": "vcc", "ENA": "vcc", "SCLR": "gnd", "SLOAD": "gnd"}


def fit_placement(vo):
    result = {}
    for x,y,n,name,ports in VODEF.findall(vo.read_text()):
        result[name] = (int(x), int(y), int(n)//2), {
            tag.upper(): val.strip() for tag,val in VOPORT.findall(ports)
        }
    return result


def mux_codes(entry, source):
    """Code per mux stage. None represents an ASMDB stage that is skipped."""
    value = entry["values"][0]
    codes = []
    for stage, word in zip(("aux", "next_selection"), entry["sites"][0], strict=False):
        v = value[stage][source]
        assert v != -2, (source, entry)
        if v == -5:
            codes.append(None)
        elif word["kind"] in ("Simple", "MappedSimple"):
            assert v >= 0, v
            codes.append(1 << v)
        else:
            assert word["kind"] in ("Encoded", "MappedEncoded") and v >= 0, word
            codes.append(v)
    return codes


def audit(geometry, fields, path):
    pitch,height = GEOMETRY[geometry["labs"]]
    sof = path/"output_files/top.sof"
    vo = path/"simulation/modelsim/top.vo"
    data = raw.sof_cram(sof, pitch*height)
    placement = fit_placement(vo)
    assert len(placement) == 16
    routes = raw.rcf_endpoints(path/"top.rcf")
    seen_controls = set()
    global_clears = {way[-1][1:3] for (_,port),(_,way) in routes.items() if port == "CLRN" and way[-1][0] == "BLK_CLK_BUF"}
    lab_sync = defaultdict(set)
    positive = Counter()
    baseline = Counter()

    def read(x,y,arch,group=-1,slot=0):
        base = (geometry["row_anchor"] - y * 70) * pitch + geometry["cols"][str(x)]
        return [raw.field_value(data,base,pitch,word,True) for word in fields[arch][group]["sites"][slot]]

    def check_mux(x,y,arch,group,source):
        actual = read(x,y,arch,group)
        expect = mux_codes(fields[arch][group],source)
        assert all(e is None or a == e for a,e in zip(actual,expect,strict=True)), (path.name,x,y,arch,group,source,actual,expect)

    def endpoint(name, port, wiretype):
        info = routes.get((name,port))
        if info is None:
            assert wiretype == DEFAULT_PORTS[port], (name,port,wiretype)
            return None
        net, way = info
        assert way
        expected_net = wiretype.lstrip("!\\").removesuffix("_o").removesuffix("_outclk")
        assert net == expected_net or net.startswith(expected_net+"~"), (path.name, name, port, wiretype, net)
        kind,x,y,index = way[-1]
        if kind == "LAB_CONTROL_MUX":
            prev, sx, sy, source = way[-2]
            assert (prev,sx,sy)==("LOCAL_INTERCONNECT",x,y)
            key=(x,y,index)
            if key not in seen_controls:
                check_mux(x,y,"LAB_PIA_TO_INPUT",index,source)
                seen_controls.add(key)
        return way[-1]

    occupied = {site for site,_ in placement.values()}
    for name, ((x,y,slot), ports) in placement.items():
        ck = endpoint(name,"CLK",ports["CLK"])
        assert ck is not None and ck[1:3] == (x,y)
        clock_group = 1 - read(x,y,"LE_CLOCK_SELECT",slot=slot)[0]
        check_mux(x,y,"LAB_CLOCK_FAST_MUX",clock_group,CLOCK_SRC[ck[0]]+ck[3])
        inverted = ports["CLK"].startswith("!")
        assert read(x,y,"LAB_INVERT",clock_group*2) == [int(inverted ^ (ck[0] == "LAB_CONTROL_MUX"))]
        positive["clock"]+=1
        positive[("clock source",ck[0],ck[3])]+=1

        aclr = endpoint(name,"CLRN",ports["CLRN"])
        clear_group = 1 - read(x,y,"LE_CLEAR_SELECT",slot=slot)[0]
        if aclr is not None:
            assert aclr[1:3] == (x,y)
            check_mux(x,y,"LAB_CLEAR_FAST_MUX",clear_group,CLEAR_SRC[aclr[0]]+aclr[3])
            if aclr[0] == "LAB_CONTROL_MUX":
                assert (read(x,y,"LAB_CLR_INVERT_PAIR",6)[0] >> clear_group) & 1 == int(ports["CLRN"].startswith("!"))
            positive["async clear"]+=1
        else:
            if (x,y) in global_clears:
                assert read(x,y,"LAB_CLEAR_FAST_MUX",clear_group)[0] == 0
            else:
                assert read(x,y,"LAB_CLEAR_FAST_MUX",clear_group) == [0,0]
            baseline["clear disconnected"] += 1

        sync_ports = set()
        for port,arch in (("SCLR","LAB_SYNC_CLR_FAST_MUX"),("SLOAD","LAB_SYNC_LOAD_FAST_MUX_MAG")):
            sync = endpoint(name,port,ports[port])
            if sync is None:
                continue
            assert sync[:3] == ("LAB_CONTROL_MUX",x,y)
            check_mux(x,y,arch,0,sync[3])
            if port == "SCLR":
                assert read(x,y,"LAB_INVERT",5) == [int(ports[port].startswith("!"))]
            sync_ports.add(port)
            positive[port] += 1
        assert read(x,y,"LE_USE_SYNC_CLEAR",slot=slot) == read(x,y,"LE_USE_SYNC_LOAD",slot=slot) == [2 * bool(sync_ports)]
        lab_sync[x,y].update(sync_ports)
        if not sync_ports:
            baseline["sync disconnected"]+=1

        ena = endpoint(name,"ENA",ports["ENA"])
        if ena is not None:
            assert ena[:3] == ("LAB_CONTROL_MUX",x,y)
            check_mux(x,y,"LAB_CE_FAST_MUX",clock_group,ena[3])
            assert read(x,y,"LAB_ENABLE_CE",clock_group) == [0]
            assert read(x,y,"LAB_INVERT",2*clock_group+1) == [int(not ports["ENA"].startswith("!"))]
            positive["enable"] += 1
        else:
            assert read(x,y,"LAB_ENABLE_CE",clock_group) == [1]
            baseline["clock enable disabled"] += 1

        physical = decode_register(fields, lambda arch,group,le: read(x,y,arch,group,le), slot)
        expected = {}
        for port in ("CLK", "CLRN", "ENA", "SCLR"):
            info = routes.get((name,port))
            if not info or (port == "CLRN" and (x,y) in global_clears):
                continue
            _, way = info
            wire = way[-2] if way[-1][0] == "LAB_CONTROL_MUX" else way[-1]
            expected[port] = Link(wire[0], wire[3], ports[port].startswith("!"))
        assert physical.links == expected, (path.name, name, physical, expected)
        assert physical.unresolved == ({"CLRN"} if (x,y) in global_clears else set())
        positive["independent physical links"] += len(expected)

    sync_codes = {frozenset(): 1, frozenset({"SCLR"}): 0}
    for (x,y), ports in lab_sync.items():
        assert read(x,y,"LAB_ENABLE_SYNC_SIGNALS") == [sync_codes[frozenset(ports)]]
    positive["LAB control muxes"] = len(seen_controls)
    for x,y in {site[:2] for site in occupied}:
        # Positions n=30, n=0 are not always free across both sites.
        for unused in range(16):
            if (x,y,unused) in occupied:
                continue
            for field in ("LE_CLOCK_SELECT", "LE_CLEAR_SELECT", "LE_USE_SYNC_CLEAR"):
                assert read(x,y,field,slot=unused) == [0]
    baseline["unused sites in placed LABs"] = 32-len(occupied)
    print(path.name)
    print("  fitted:", sorted(positive.items(),key=str))
    print("  controls absent:", sorted(baseline.items()))
    for name in ("top.v","top.qsf","top.rcf","output_files/top.sof","simulation/modelsim/top.vo"):
        print(f"  {hashlib.sha256((path/name).read_bytes()).hexdigest()}  {name}")
    return positive, baseline


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mapping", type=Path)
    parser.add_argument("geometry", type=Path)
    parser.add_argument("project", nargs="+", type=Path)
    args = parser.parse_args()
    fields = {field:{int(g): data for g,data in groups.items()} for field,groups in json.loads(args.mapping.read_text()).items()}
    geometry = json.loads(args.geometry.read_text())
    totals, negative = Counter(), Counter()
    for project in args.project:
        found, absent = audit(geometry, fields, project)
        totals.update(found)
        negative.update(absent)
    print("Total fitted:", sorted(totals.items(),key=str))
    print("Total absent:", sorted(negative.items()))
