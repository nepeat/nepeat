"""Sheet layouts for the generated schematic, and the generator entry point."""
from __future__ import annotations
import os
import sys
from sexpr import Q, dump
from model import natural, NC
import ksym
import parts
from mksch import Sheet, uid, PROJECT, RAILS

HERE = os.path.dirname(os.path.abspath(__file__))


def build(circuit, outdir):
    ksym.LOCAL[parts.LIB] = os.path.join(outdir, "lib", f"{parts.LIB}.kicad_sym")
    c = circuit
    # nets that appear on more than one sheet become global labels
    seen = {}
    for p in c.parts.values():
        for net in p.pins.values():
            if net != NC:
                seen.setdefault(net, set()).add(p.sheet)
    multi = {n for n, s in seen.items() if len(s) > 1}
    root_uuid = uid("root")
    S = {}

    def sheet(name, title, paper):
        S[name] = Sheet(name, title, paper, c, multi, root_uuid)
        return S[name]

    def ics_row(s, refs, x, y, dx):
        for i, r in enumerate(refs):
            s.ic(r, x + i * dx, y)

    def flag(s, net, x, y):
        s.wire(x, y, x, y + 2.54)
        s.power("PWR_FLAG", x, y)
        s.label(net, x, y + 2.54, (0, 1))

    # ---------------------------------------------------------------- usbc --
    s = sheet("usbc", "USB-C port, ESD, AC coupling, 5 V input", "A3")
    s.text("USB Type-C plug (fixed; the card plugs straight into the laptop)", 30, 60, 2.2, True)
    s.ic("J1", 66.04, 104.14)
    s.text("CC / SBU / USB 2.0 ESD", 139.7, 30, 1.6, True)
    s.ic("U3", 165.1, 50.8)
    s.text("Cable marker: answers the host's SOP' query in place of the cable this card does not have", 139.7, 84, 1.6, True)
    s.ic("U6", 165.1, 104.14)
    s.bank("", s.twopin("usbc_mark"), 200.66, 111.76, cols=2)
    s.tps("USB-PD probe pads", s.group("usbc_tp"), 165.1, 149.86)
    g = s.group("usbc_hs")
    caps = [r for r in g if r.startswith("C")]
    res = [r for r in g if r.startswith("R")]
    dio = [r for r in g if r.startswith("D")]
    s.bank("USB4 / TB3 lanes: TX 220 nF, RX 330 nF (0201, at the connector)", caps, 236.22, 50.8, cols=8)
    s.bank("220 k bleed resistors (connector side of every lane wire)", res, 236.22, 96.52, cols=8)
    s.text("One single-line ESD diode per lane wire (no multi-line arrays on the 20 Gbit/s pairs)", 233.68, 119.4, 1.6, True)
    for i, r in enumerate(dio):
        s.ic(r, 238.76 + (i % 8) * 20.32, 137.16 + (i // 8) * 25.4)
    s.text("5 V bus power in: surge clamp, 20 V-tolerant eFuse (5.4 V clamp, 2.4 A limit, soft start), VBUS sense", 30, 185, 2.0, True)
    s.ic("D20", 50.8, 220.98)
    s.ic("U4", 109.22, 220.98)
    s.bank("input + VBUS-sense passives", s.twopin("vbus_in"), 180.34, 223.52, cols=10)
    s.text("Budget: 12 W at 4.0-5.5 V if the port grants 3 A; many ports give 1.5 A until asked (see README).\n"
           "U4 limits the input current (2.27-2.57 A).  ASM2464PD <= 2.8 W, FW643E ~0.5 W, converter losses ~1 W: about 5 W (0.4 A at 12 V)\n"
           "is left for FireWire cable power.  U18 sheds the boost if the 5 V input sags below 4.0 V.",
           180, 262, 1.5)
    flag(s, "VBUS", 320.04, 213.36)
    flag(s, "GND", 335.28, 213.36)

    # ------------------------------------------------------------------ tb --
    s = sheet("tb", "ASM2464PD USB4 / Thunderbolt to PCIe bridge", "A2")
    s.text("U1 ASM2464PD: USB4 / TB3 device controller with integrated Type-C CC + PD sink; PCIe lane 0 to the FireWire controller",
           25, 22, 2.4, True)
    s.ic("U1", 76.2, 91.44, unit=1)
    s.ic("U1", 185.42, 91.44, unit=2)
    s.ic("U1", 294.64, 119.38, unit=3)
    s.ic("U1", 406.4, 129.54, unit=4)
    s.ic("U1", 513.08, 96.52, unit=5)
    s.text("Lanes 1-3 unused (x1 link trains on lane 0).\nGPIO8 = CLKREQ#, GPIO22 = WAKE#, GPIO2 = PRSNT#,\nHDDPC = downstream power enable -> FW_EN.\nU5: PERST# to the FW643E only once its rails are good (FW_RST#).\nQ1: CLKREQ# low while the 1394 side has its 3.3 V.", 150, 150, 1.5)
    s.ic("U5", 452.12, 302.26)
    s.ic("Q1", 513.08, 302.26)
    y = 248.92
    s.bank("reset / REXT / TEST_EN / straps / VCCA33 filter", s.twopin("asm_misc"), 30.48, y, cols=11)
    s.text("25 MHz crystal (differential mode: one 10 pF across XI/XO)", 180, y - 20.3, 1.6, True)
    s.ic("Y1", 198.12, y)
    s.bank("", [r for r in s.twopin("asm_xtal")], 228.6, y, cols=2)
    s.text("SPI flash: bridge firmware (SOIC-8 so a clip fits)", 262, y - 20.3, 1.6, True)
    s.ic("U2", 292.1, y)
    s.bank("", s.twopin("asm_flash"), 330.2, y, cols=4)
    s.bank("PCIe sideband, FW_EN, PERST#", s.twopin("asm_pcie"), 391.16, y, cols=13)
    y2 = 337.82
    s.bank("+1V05 core decoupling (0201 under the BGA + bulk)", s.twopin("asm_dec_1v05"), 30.48, y2, cols=15)
    s.bank("+1V9 decoupling", s.twopin("asm_dec_1v9"), 185.42, y2, cols=9)
    s.bank("+3V3 decoupling", s.twopin("asm_dec_3v3"), 284.48, y2, cols=7)
    s.tps("debug pads", [r for r in s.group("asm_tp") if r.startswith("TP")], 363.22, y2 - 2.54)
    s.text("Straps: SPI_DO/GPIO5 = SKT_DET (H: PCIe hot-plug support), UART_TX = MEMREPAIR (H: enabled).\n"
           "Both have pull-up fitted (chip default) and a DNP pull-down footprint.\n"
           "Firmware: ASMedia image in U2; flash with a SOIC clip or over USB with the ASMedia MP tool.", 30, 392, 1.5)
    flag(s, "+3V3A", 548.64, 248.92)

    # ------------------------------------------------------------------ fw --
    s = sheet("fw", "FW643E-2 PCIe to 1394b OHCI + PHY", "A2")
    s.text("U20 LSI L-FW643E-2: PCIe x1 to 1394b OHCI link + three-port PHY (port 1 in use)", 25, 22, 2.4, True)
    s.ic("U20", 76.2, 99.06, unit=1)
    s.ic("U20", 190.5, 99.06, unit=2)
    s.ic("U20", 312.42, 124.46, unit=3)
    s.text("No public datasheet.  Ball assignment and hookup follow the FW643E-2 pages of Apple board\n"
           "schematics (MacBook Pro 13-inch, Thunderbolt Display), which are not in this repository.\n"
           "\n"
           "DS0-DS2: one per port, internal 100 k pull-down.  Low = bilingual, high = data-strobe only.\n"
           "REGCTL: internal pull-down, left open (its pull-up is an unfitted option on the Apple boards).\n"
           "OCR_CTL_V10: drives a pass transistor when the chip makes its own 1.0 V; open here (U13 does it).\n"
           "Ports 0 and 2, test controller, SCIF, factory test pins: open, as Apple has them.\n"
           "EEPROM: not fitted (SCL pulled down, like the MacBook Pro).  To fit U21: remove the SCL\n"
           "pull-down, fit U21, both 4.7 k pull-ups and the 100 nF.  The image format is not public.", 385, 60, 1.5)
    y = 248.92
    s.bank("PCIe AC coupling, WAKE#", s.twopin("lsi_pcie"), 30.48, y, cols=3)
    s.bank("references: REXT, R0", s.twopin("lsi_ref"), 83.82, y, cols=2)
    s.bank("straps: port modes, VAUX_DETECT, TRST#, power-on reset", s.twopin("lsi_strap"), 127.0, y, cols=10)
    s.text("24.576 MHz crystal (2 x 18 pF, 470R in series with XO)", 320, y - 20.3, 1.6, True)
    s.ic("Y2", 337.82, y)
    s.bank("", s.twopin("lsi_xtal"), 370.84, y, cols=4)
    y2 = 320.04
    s.text("GUID / config EEPROM (option, not fitted)", 28, y2 - 20.3, 1.6, True)
    s.ic("U21", 45.72, y2)
    s.bank("", s.twopin("lsi_rom"), 78.74, y2, cols=4)
    s.tps("", [r for r in s.group("lsi_rom") if r.startswith("TP")], 137.16, y2 - 2.54)
    s.text("PERST# gate: released 300 ms after +3V3_FW is above 2.92 V and the 1.0 V is good", 165, y2 - 20.3, 1.6, True)
    s.ic("U22", 190.5, y2)
    s.bank("", s.twopin("lsi_reset"), 226.06, y2, cols=5)
    s.bank("1.0 V core (VDD10) and filtered 1.0 V SerDes (VP)", s.twopin("lsi_dec_10"), 292.1, y2, cols=12)
    y3 = 386.08
    s.bank("3.3 V I/O and VREG_PWR, filtered 1394 PHY (+3V3A_FW) and SerDes (+3V3P_FW)", s.twopin("lsi_dec_33"), 30.48, y3, cols=30)
    for i, net in enumerate(("+1V0A_FW", "+3V3A_FW", "+3V3P_FW")):
        flag(s, net, 401.32 + i * 20.32, 139.7)

    # ---------------------------------------------------------------- port --
    s = sheet("port", "1394b port, termination, protection, cable power", "A3")
    s.text("9-pin bilingual socket.\nPad numbers = tail order;\nIEEE contact numbers in [brackets]", 25, 34, 1.6, True)
    s.ic("J2", 68.58, 71.12)
    s.text("live-insertion (late-VG) detector\n+ TP clamps", 140, 34, 1.6, True)
    s.ic("U23", 170.18, 66.04)
    s.text("cable power: 11.9 V -> eFuse 0.46 A (gated by FWPWR_EN)\n-> Schottky -> bead -> VP", 240, 34, 1.6, True)
    s.ic("U24", 271.78, 66.04)
    y = 149.86
    s.bank("termination: 56.2R per leg; TPA to TPBIAS, TPB to 5k (2 x 10k) || 270p", s.twopin("fw_term"), 30.48, y, cols=12)
    s.bank("pair shields + shell", s.twopin("fw_conn"), 182.88, y, cols=4)
    s.bank("clamp supply", s.twopin("fw_esd"), 246.38, y, cols=3)
    y2 = 228.6
    s.bank("cable-power path", s.twopin("fw_vp"), 30.48, y2, cols=16)
    s.tps("", [r for r in s.group("fw_vp") if r.startswith("TP")], 246.38, y2 - 2.54)
    s.text("Why this much protection: TI SLEA072A - every 1394 PHY dies from a 'late VG' hot-plug (cable power reaching TPx\n"
           "before ground mates).  U23 clamps the pairs and flags the event on FWPWR_EN (0.5-5 us); D26 pulls U24's enable low and\n"
           "U24 opens ~10 us later.  The ~0.2 uF already behind the switch still reaches the fault, so this bounds the stress, it does\n"
           "not remove it: run the fault test in the README before trusting it.  12 V (not 25-30 V) cable power keeps the energy low.\n"
           "U24 also needs the boost output valid (9.8 V) and opens above 13.7 V.  D22 blocks other providers on the bus (socket: 30 V).", 30, 268, 1.5)

    # --------------------------------------------------------------- power --
    s = sheet("power", "Power tree", "A2")
    s.text("TB side (always on with VBUS): +3V3 -> PG -> +1V9, +1V05", 25, 22, 2.0, True)
    xs = (55.88, 152.4, 248.92, 345.44)
    for x, ref, grp, cap in zip(xs, ("U10", "U11", "U12", "U13"), ("pwr_3v3", "pwr_1v9", "pwr_1v05", "pwr_1v0"),
                                ("+3V3", "+1V9  ASM VCCL (1.85-1.95 V)", "+1V05  ASM core (1.8 A)", "+1V0_FW  FW643E core, EN = +3V3_FW through an RC")):
        s.text(cap, x - 22, 34, 1.6, True)
        s.ic(ref, x, 55.88)
        s.bank("", s.twopin(grp), x - 20.32, 106.68, cols=7)
    s.text("FireWire side (FW_EN): 3V3_FW switch first, 1V0 enabled from it, 11.9 V boost (shed on input sag)", 25, 150, 2.0, True)
    s.ic("U15", 55.88, 180.34)
    s.bank("", s.twopin("pwr_fw33"), 96.52, 182.88, cols=2)
    s.ic("U16", 281.94, 185.42)
    s.bank("boost passives (compensation calculated, verify on the bench)", s.twopin("pwr_boost"), 30.48, 246.38, cols=16)
    s.tps("rail test pads", [r for r in s.group("pwr_tp") if r.startswith("TP")], 248.92, 243.84)
    s.text("Input-sag guard: releases BST_EN 0.3 s after +5V is back above 4.0 V", 25, 306, 1.6, True)
    s.ic("U18", 66.04, 332.74)
    for i, net in enumerate(("+3V3", "+1V9", "+1V05", "+1V0_FW")):
        flag(s, net, 330.2 + i * 17.78, 177.8)

    # ---------------------------------------------------------------- root --
    order = ["usbc", "tb", "fw", "port", "power"]
    missing = [(r, p.sheet) for r, p in c.parts.items()
               if not all((r, u) in S[p.sheet].placed for u in range(1, ksym.unit_count(ksym.get(p.lib_id)) + 1))]
    assert not missing, f"unplaced parts: {missing[:20]}"
    root = ["kicad_sch", ["version", "20260306"], ["generator", Q("thunderwire-gen")], ["generator_version", Q("10.0")],
            ["uuid", Q(root_uuid)], ["paper", Q("A4")],
            ["title_block", ["title", Q("thunderwire card: Thunderbolt 3/4 to FireWire 800, Framework Expansion Card")], ["rev", Q("A")],
             ["company", Q("look at my cat at emma.pet")]],
            ["lib_symbols"]]
    root.append(["text", Q("USB-C (TB3/TB4/USB4)  ->  ASM2464PD  ->  PCIe x1  ->  FW643E-2  ->  1394b 9-pin bilingual\n"
                           "5 V bus power  ->  3V3 / 1V9 / 1V05   +   FW_EN-gated 1V0 / 3V3_FW / 11.9 V cable power"),
                 ["exclude_from_sim", "no"], ["at", 25.4, 38.1, 0],
                 ["effects", ["font", ["size", 2.2, 2.2]], ["justify", "left", "bottom"]], ["uuid", Q(uid("root", "text"))]])
    for i, name in enumerate(order):
        sh = S[name]
        x, y = 25.4 + (i % 3) * 88.9, 60.96 + (i // 3) * 50.8
        root.append(["sheet", ["at", x, y], ["size", 68.58, 30.48], ["exclude_from_sim", "no"], ["in_bom", "yes"],
                     ["on_board", "yes"], ["dnp", "no"], ["stroke", ["width", 0.1524], ["type", "solid"]],
                     ["fill", ["color", 0, 0, 0, 0]], ["uuid", Q(sh.sym_uuid)],
                     ["property", Q("Sheetname"), Q(sh.title), ["at", x, y - 0.7, 0],
                      ["effects", ["font", ["size", 1.27, 1.27]], ["justify", "left", "bottom"]]],
                     ["property", Q("Sheetfile"), Q(f"{name}.kicad_sch"), ["at", x, y + 31.2, 0],
                      ["effects", ["font", ["size", 1.27, 1.27]], ["justify", "left", "top"]]],
                     ["instances", ["project", Q(PROJECT), ["path", Q(f"/{root_uuid}"), ["page", Q(str(i + 2))]]]]])
    root.append(["sheet_instances", ["path", Q("/"), ["page", Q("1")]]])
    root.append(["embedded_fonts", "no"])
    with open(os.path.join(outdir, f"{PROJECT}.kicad_sch"), "w") as f:
        f.write(dump(root) + "\n")
    for i, name in enumerate(order):
        with open(os.path.join(outdir, f"{name}.kicad_sch"), "w") as f:
            f.write(dump(S[name].sexpr(i + 2)) + "\n")
    print("wrote", len(order) + 1, "schematic files;", sum(len(S[n].items) for n in order), "items")


if __name__ == "__main__":
    from circuit import c
    build(c, sys.argv[1])
