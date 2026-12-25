"""Recompute the board's set points from the values in the schematic.

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/calculations.py

Formulas and limits come from the datasheets named below. Nothing here is a simulation or a measurement.
"""
import re
import subprocess
import tempfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent
UNITS = {"m": 1e-3, "R": 1, "k": 1e3, "p": 1e-12, "n": 1e-9, "u": 1e-6}


def read_values():
    with tempfile.TemporaryDirectory() as temp:
        xml = Path(temp) / "net.xml"
        subprocess.run(["kicad-cli", "sch", "export", "netlist", "--format", "kicadxml", "-o", xml,
                        ROOT / "melondock.kicad_sch"], check=True, stdout=subprocess.DEVNULL)
        return {c.get("ref"): c.findtext("value") for c in ElementTree.parse(xml).iter("comp")}


VALUES = read_values()


def value(ref):
    number, unit = re.match(r"([\d.]+)([mRkpnu])", VALUES[ref]).groups()
    return float(number) * UNITS[unit]


def title(text):
    print(f"\n{text}")


def row(name, result, note=""):
    print(f"  {name:<42} {result:<28} {note}")


def check(ok, text):
    if not ok:
        raise SystemExit(f"FAIL: {text}")


def divider(vref, top, bottom):
    return vref * (value(top) + value(bottom)) / value(bottom)


def hot_swap():
    title("Hot-swap switch, LM5069-2 (ti.com/lit/ds/symlink/lm5069.pdf)")
    rs = value("RS1")
    off, on = divider(2.5, "R1", "R2"), divider(2.5, "R1", "R2") + 21e-6 * value("R1")
    high = divider(2.5, "R3", "R4")
    row("Input turns the switch on / off", f"{on:.2f} V / {off:.2f} V")
    row("Overvoltage off / back on", f"{high:.2f} V / {high - 21e-6 * value('R3'):.2f} V")
    row("Current limit", " / ".join(f"{v / rs:.1f}" for v in (48.5e-3, 55e-3, 61.5e-3)) + " A", "min / typ / max, budget 20 A")
    check(48.5e-3 / rs > 20 * 1.15, "current limit too close to the 20 A budget")
    vds = 12.0
    # Datasheet equation 9 solved for power. 6 mV is the tolerance of the sense voltage it regulates to,
    # published at 25 mV and assumed to hold at this lower setting.
    power = value("R5") / (1.3e5 * rs) - 1.18e-3 * vds / rs
    sense = power * rs / vds
    limits = [(sense + d) / rs for d in (-6e-3, 0, 6e-3)]
    timer = [value("C6") * f * v / i for f, v, i in ((0.9, 3.76, 120e-6), (1, 4.0, 85e-6), (1.1, 4.16, 51e-6))]
    slope = [i / value("C7") for i in (10e-6, 16e-6, 22e-6)]
    row("Start-up ramp of the 12 V rail", " / ".join(f"{12e3 / s:.0f}" for s in slope) + " ms", "slow / typ / fast")
    inrush = [5e-3 * s for s in slope]
    row("Current into an assumed 5 mF card", " / ".join(f"{i:.1f}" for i in inrush) + " A", "card capacitance is not published")
    row("Power limit at 12 V across Q2", " / ".join(f"{i:.1f}" for i in limits) + " A", "must stay above the line before")
    check(limits[0] > 1.3 * inrush[2], "power limit could trip during a normal start")
    row("Fault timer", " / ".join(f"{t * 1e3:.0f}" for t in timer) + " ms", "then off, and a retry at 0.5% duty")
    row("Q2 starting into a short, typical", f"{limits[1]:.1f} A for {timer[1] * 1e3:.0f} ms", "PSMN1R0-30YLE curve at 125 C: about 18 A for 10 ms")
    row("Q2 starting into a short, worst case", f"{limits[2]:.1f} A for {timer[2] * 1e3:.0f} ms", "same curve: about 13 A for 100 ms")
    check(limits[2] * 1.3 < 13, "Q2 outside its safe area with TI's 1.3 margin")


def timers():
    title("Off timer and reset (ti.com/lit/ds/symlink/tps3808.pdf)")
    row("Board switches off below", f"{divider(0.405, 'R9', 'R10'):.2f} V", "U4 on the protected 12 V input")
    row("Off time after reset, nominal", f"{value('C10') * 1e9 / 175 + 5e-4:.1f} s", "1.8 to 4.2 s over TI's published spread")
    row("PERST# released above", f"{divider(0.405, 'R26', 'R27'):.2f} V", "U8 on the slot 12 V")
    row("PERST# delay after all rails are good", f"{value('C42') * 1e12 / 175 + 0.5:.0f} ms", "PCIe asks for 100 ms or more")
    check(value("C42") * 1e12 / 175 > 200, "PERST# delay too short")
    tau = value("R14") * 5e-3
    row("Card rail discharge, 5 time constants", f"{5 * tau * 1e3:.0f} ms", f"{144 / value('R14'):.1f} W peak in R14, 0.36 J")


def rails():
    title("3.3 V converters, LMR33630 (ti.com/lit/ds/symlink/lmr33630.pdf)")
    for name, top, bottom in (("U6, slot 3.3 V", "R15", "R16"), ("U7, always on with the card", "R17", "R18"), ("U21, controller only", "R95", "R96")):
        volts = divider(1.0, top, bottom)
        row(name, f"{volts:.3f} V", "PCIe slot limit is 3.3 V +/- 9%" if name[1] != "2" else "")
        check(abs(volts / 3.3 - 1) < 0.03, name)


def tolerance(ref):
    return float(re.search(r"([\d.]+)%", VALUES[ref]).group(1)) / 100


def controller():
    title("Controller supplies, TPS62823 (ti.com/lit/ds/symlink/tps62823.pdf)")
    # No public sheet for the PDX was found. The 1.9 V window is the one in aislop/thunderwire/BOM.md for the ASM2464PD, 1.05 V uses 4%.
    for name, top, bottom, low, high in (("U22, 1.9 V", "R98", "R99", 1.85, 1.95), ("U23, 1.05 V", "R100", "R101", 1.05 * 0.96, 1.05 * 1.04)):
        volts = divider(0.6, top, bottom)
        spread = 0.01 + (tolerance(top) + tolerance(bottom)) * value(top) / (value(top) + value(bottom))
        row(name, f"{volts:.3f} V, {volts * (1 - spread):.3f} to {volts * (1 + spread):.3f}", f"1% feedback and resistor tolerance; target {low:.2f} to {high:.2f}")
        check(low < volts * (1 - spread) and volts * (1 + spread) < high, name)
        ideal = 12e-6 / value(bottom)
        row("  feed-forward capacitor", f"{value({'R98': 'C91', 'R100': 'C96'}[top]) * 1e12:.0f} pF", f"TI's rule gives {ideal * 1e12:.0f} pF")
    # U21 starts first. Its power-good output, high at 97% at the latest, starts the other two.
    late = 0.07 * 6 + 0.17 + 0.25 + 2 * 1.25
    row("3.3 V good to the other two good", f"about 2 ms, {late:.1f} at most", "TI gives no maximum ramp for TPS62823; twice the typical one taken")
    row("Controller reset after that", f"{value('R82') * value('C78') * 1e3:.0f} ms time constant", "R83 holds it low until both are good")
    row("Laptop's 5 V at the sense ball", f"{5.25 * value('R79') / (value('R78') + value('R79')):.2f} V at 5.25 V", "same divider as thunderwire")
    row("Leak into a board without 12 V", f"{5.25 / value('R78') * 1e3:.1f} mA at most", "if the unpowered ball pulls the sense wire to ground")


def fans():
    title("Fan watch, 74HC123 (assets.nexperia.com/documents/data-sheet/74HC_HCT123.pdf)")
    for refs in (("R57", "C52"), ("R58", "C53"), ("R59", "C55"), ("R60", "C56")):
        width = [k * value(refs[0]) * value(refs[1]) for k in (0.45, 0.55)]
        row(f"{refs[0]} with {refs[1]}", f"{width[0] * 1e3:.0f} to {width[1] * 1e3:.0f} ms",
            f"fault below about {30 / width[1]:.0f} to {30 / width[0]:.0f} rpm at 2 pulses per turn")
    row("PWM line current, three fans at 5 mA", "15 mA", "U14 is rated 24 mA")


def load():
    title("12 V load")
    base = {"loss in U6 at 3 A": 1.1, "always-on 3.3 V at 0.6 A, 85% efficient": 0.6 * 3.3 / 0.85,
            "controller, 2.8 W behind two converters": 2.8 / 0.9 / 0.85, "six fans at 0.46 W": 6 * 0.46}
    for name, w in base.items():
        row(name, f"{w:.1f} W")
    other = sum(base.values())
    limit = 7
    amps, dpu = (75 + other) / 12, (42 + other) / 12
    row("Total at J2 with a BlueField-2 at 42 W", f"{dpu:.1f} A", f"first-test limit {limit} A")
    row("Total at J2 with a 75 W card", f"{amps:.1f} A", f"the limit allows cards up to {limit * 12 - other:.0f} W")
    check(dpu < limit, "a BlueField-2 is above the first-test limit")
    # Molex PS-5556-001 rev H2, table 3: 7 to 10 circuits, 18 AWG, 30 C rise. 7 A for brass terminals, 6 A for bronze.
    row("J2, current shared equally", f"{amps / 4:.1f} A per contact", f"rise {30 * (amps / 4 / 6) ** 2:.0f} C")
    row("J2, one contact carrying all of it", f"{amps:.1f} A", f"rise {30 * (amps / 7) ** 2:.0f} to {30 * (amps / 6) ** 2:.0f} C; Molex rates 7 A brass, 6 A bronze")
    keep = float(VALUES["F1"].rstrip("A")) * 0.75 * 0.96
    row("F1 can carry all day at 80 C", f"{keep:.1f} A", "Littelfuse 451: 25% off for continuous use, 4% for heat; slot needs 6.3 A")
    row("F1 at 20 A", "opens within 5 s", "between 10 and 20 A it may hold for hours")
    check(keep > 75 / 12, "F1 too small for the slot")


def power():
    title("Losses and contacts")
    for amps in (6.25, 12.5, 20):
        fet = amps ** 2 * 1.11e-3 * 1.7
        row(f"{amps:g} A at 12 V", f"FET {fet:.2f} W each, shunt {amps ** 2 * value('RS1'):.2f} W", "FET at 1.11 mohm x 1.7 for heat")
    for name, amps, contacts in (("J2 at 20 A, equal sharing", 20, 4),):
        per = amps / contacts
        rises = [30 * (per / rated) ** 2 for rated in (7, 6)]
        row(name, f"{per:.1f} A per contact", f"rise {rises[0]:.0f} to {rises[1]:.0f} C, so {105 - rises[1]:.0f} C air at most (30 C at rated current assumed)")


if __name__ == "__main__":
    print("melondock rev B set points, computed from melondock.kicad_sch")
    for part in (hot_swap, timers, rails, controller, fans, load, power):
        part()
