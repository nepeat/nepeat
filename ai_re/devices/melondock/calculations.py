"""Recompute the board's set points from the values in the schematic.

    nix develop ./ai_re#pcb -c python -B ai_re/devices/melondock/calculations.py

Formulas and limits come from the datasheets named below. Nothing here is a simulation or a measurement.
"""
import math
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
    # The switch holds its own loss constant, so it lets more current through as the rail rises.
    def allowed(volts):
        across = vds - volts
        return ((value("R5") / (1.3e5 * rs) - 1.18e-3 * across / rs) / across * rs - 6e-3) / rs
    full = 75 / 12 + inrush[2] + 6 * 0.46 / 12          # a whole 75 W card, charging current and fans
    start = next(v / 10 for v in range(120) if allowed(v / 10) > full)
    row("Least current allowed at 0, 3 and 6 V", " / ".join(f"{allowed(v):.1f}" for v in (0, 3, 6)) + " A", "worst case while the rail rises; both 3.3 V converters are still off")
    row("A 75 W card may draw full current from", f"{start:.1f} V", "below that, a card drawing more for 6 ms would trip the switch, which then retries")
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
    row("12 V rail discharge, 5 time constants", f"{5 * tau * 1e3:.0f} ms", f"with an assumed 5 mF card; {144 / value('R14'):.1f} W peak in R14, 0.36 J")
    for name, bleed, caps in (("Slot 3.3 V", "R63", ("C18", "C24", "C25", "C26", "C27")), ("3.3 V aux", "R64", ("C28", "C34", "C35", "C36", "C37", "C40"))):
        own = sum(map(value, caps))
        row(f"{name} discharge, no card", f"{5 * value(bleed) * own * 1e3:.0f} ms", f"5 time constants; {3.3 ** 2 / value(bleed):.1f} W in {bleed} if it ever stays on, rated 2 W")
        check(5 * value(bleed) * (own + 5e-3) < 1.8, f"{name} is not down before the shortest off time ends")
    # TI: a converter's output must not stay above its input. Its body diode conducts from about 0.5 V.
    # Start at 7 V: a card's own converters may pull 12 V down that far before they stop.
    rail = 0.8 * (value("C14") + value("C15"))
    def reverse(extra):
        a, b = value("R14") * rail, value("R63") * (110e-6 + extra)
        return max(3.3 * math.exp(-t * a / 50 / b) - 7 * math.exp(-t / 50) for t in range(1000))
    most = next(c for c in range(0, 5000, 10) if reverse(c * 1e-6) > 0.5) - 10
    row("3.3 V capacitance a card may have", f"{most} uF", "before 3.3 V could flow back through U6 or U7; more if the card also has 12 V capacitance")
    check(most > 300, "3.3 V may stay above 12 V after a reset")


def rails():
    title("3.3 V converters, LMR33630 (ti.com/lit/ds/symlink/lmr33630.pdf)")
    for name, top, bottom in (("U6, slot 3.3 V", "R15", "R16"), ("U7, always on with the card", "R17", "R18")):
        volts = divider(1.0, top, bottom)
        row(name, f"{volts:.3f} V", "PCIe slot limit is 3.3 V +/- 9%")
        check(abs(volts / 3.3 - 1) < 0.03, name)


def fans():
    title("Fan watch, 74HC123 (assets.nexperia.com/documents/data-sheet/74HC_HCT123.pdf)")
    for refs in (("R57", "C52"), ("R58", "C53"), ("R59", "C55"), ("R60", "C56")):
        width = [k * value(refs[0]) * value(refs[1]) for k in (0.45, 0.55)]
        row(f"{refs[0]} with {refs[1]}", f"{width[0] * 1e3:.0f} to {width[1] * 1e3:.0f} ms",
            f"fault below about {30 / width[1]:.0f} to {30 / width[0]:.0f} rpm at 2 pulses per turn")
    row("PWM line current, three fans at 5 mA", "15 mA", "U14 is rated 24 mA")


def load():
    title("12 V load")
    base = {"loss in U6 at 3 A": 1.1, "always-on 3.3 V at 0.6 A, 85% efficient": 0.6 * 3.3 / 0.85, "six fans at 0.46 W": 6 * 0.46}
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
    main = float(VALUES["F7"].rstrip("A"))
    keep = main * 0.75 * 0.96
    row("F7 can carry all day at 80 C", f"{keep:.1f} A", "Littelfuse 451, as F1")
    check(keep > 1.3 * amps, "F7 too small for the board")
    melt, pulse = 97.82, 30.8 ** 2 * 20e-3
    row("F7, energy to melt it", f"{melt:.0f} A2s", f"the switch lets at most {pulse:.0f} A2s through before it opens, {100 * pulse / melt:.0f}%; F1 melts at 26 A2s")
    check(pulse < 0.22 * melt, "repeated starts into a short could wear out F7")
    row("F7 with a shorted part behind it", f"{melt / 100 ** 2 * 1e3:.0f} ms at 100 A", "it can break 400 A at 32 V; at 30 A it may take up to 20 s")
    row("F7 loss at 7 A", f"{49 * 3.7e-3:.2f} W", "3.7 mohm cold")


def lights():
    title("Status lights (Everlight 19-217 data sheets: BHC-ZL1M2RY, GHC-YR1S2)")
    curve = ((1, 2.0), (2, 5.5), (3, 10.5), (5, 22.0), (10, 48.0), (20, 100.0))          # read from the printed curve, percent at mA
    def share(ma):
        i = max(0, min(len(curve) - 2, sum(ma > c[0] for c in curve) - 1))
        (a, p), (b, q) = curve[i], curve[i + 1]
        return p * (ma / a) ** (math.log(q / p) / math.log(b / a))
    # name, resistor, supply, forward voltage at no current (typical, worst), dimmest and brightest mcd, share at the current they are given for
    for name, ref, supply, volts, mcd, at in (("D7, blue", "R51", 3.25, (2.76, 2.97), (11.5, 28.5), 5), ("D6, green", "R50", 3.3, (2.77, 3.17), (112, 285), 20)):
        typical, worst = (1e3 * (supply - v) / (value(ref) + 26) for v in volts)
        bright = [m * share(typical) / share(at) for m in mcd]
        row(name, f"{typical:.1f} mA, {bright[0]:.0f} to {bright[1]:.0f} mcd", f"typical voltage; {mcd[0] * share(worst) / share(at):.1f} mcd for the worst one")
        check(mcd[0] * share(worst) / share(at) > 1.5, f"{name} may be too dim to see")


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
    print("melondock rev C set points, computed from melondock.kicad_sch")
    for part in (hot_swap, timers, rails, fans, load, lights, power):
        part()
