"""House parts: the only resistors, capacitors and ferrite beads the netlist may use.

One entry here is one BOM line.  Circuit.R / C / FB (model.py) look every part up in this table and
refuse a value that is not in it, so a new BOM line is a decision made in this file, not a side
effect of a calculation in circuit.py.  What a part does at one particular place goes in that part's
note, which does not split BOM lines.

The ratings are the worst case over every place the value is used (all 100 nF parts are 50 V because
two of them sit on cable power), which is what lets one line cover them all.
"""

R1 = "Resistor {} 1% 0402"
R01 = "Resistor {} 0.1% 0402, thin film"

PARTS = {
    # ---- resistors: 17 values in 0402 and one in 0201 -------------------------------------------
    ("R", "0", "0402"): dict(desc="Resistor 0 ohm jumper 0402"),
    ("R", "56.2", "0402"): dict(desc=R1.format("56.2 ohm")),      # 1394 termination; oscillator series
    ("R", "470", "0402"): dict(desc=R1.format("470 ohm")),
    ("R", "1k", "0402"): dict(desc=R1.format("1 kohm")),
    ("R", "4.7k", "0402"): dict(desc=R1.format("4.7 kohm")),
    ("R", "6.34k", "0402"): dict(desc=R1.format("6.34 kohm")),    # 1394 PHY bias: TI's value, nothing else fits
    ("R", "10k", "0402"): dict(desc=R1.format("10 kohm")),
    ("R", "11.3k", "0402"): dict(desc=R1.format("11.3 kohm")),    # lower leg of the 4.0 V sense and the 11.9 V feedback
    ("R", "12.1k", "0402"): dict(desc=R1.format("12.1 kohm")),    # ASM2464PD REXT; lower leg of the 2.9 V sense
    ("R", "14.5k", "0402"): dict(desc=R01.format("14.5 kohm") + " (E192)", mfr="Yageo", mpn="RT0402BRE0714K5L"),
    ("R", "40.2k", "0402"): dict(desc=R1.format("40.2 kohm")),
    ("R", "75k", "0402"): dict(desc=R1.format("75 kohm")),
    ("R", "100k", "0402"): dict(desc=R1.format("100 kohm")),
    ("R", "150k", "0402"): dict(desc=R01.format("150 kohm")),     # 0.1 %: half of the 1.9 V divider
    ("R", "324k", "0402"): dict(desc=R01.format("324 kohm")),     # 0.1 %: the other half
    ("R", "453k", "0402"): dict(desc=R1.format("453 kohm")),
    ("R", "1M", "0402"): dict(desc=R1.format("1 Mohm")),
    ("R", "220k", "0201"): dict(desc="Resistor 220 kohm 1% 0201"),
    # only on footprints that are not fitted (the XIO2213A option's 1.95 V regulator)
    ("R", "25.5k", "0402"): dict(desc=R1.format("25.5 kohm"), option_only=True),
    # ---- capacitors ---------------------------------------------------------------------------
    ("C", "10p", "0402"): dict(desc="MLCC 10 pF 50 V C0G 0402"),
    ("C", "120p", "0402"): dict(desc="MLCC 120 pF 50 V C0G 0402"),
    ("C", "270p", "0402"): dict(desc="MLCC 270 pF 50 V C0G 0402"),
    ("C", "1n", "0402"): dict(desc="MLCC 1 nF 50 V C0G 0402"),
    ("C", "10n", "0402"): dict(desc="MLCC 10 nF 50 V X7R 0402"),
    ("C", "100n", "0402"): dict(desc="MLCC 100 nF 50 V X7R 0402"),
    ("C", "1u", "0402"): dict(desc="MLCC 1 uF 10 V X5R 0402"),
    ("C", "220n", "0201"): dict(desc="MLCC 220 nF 6.3 V X5R 0201"),
    ("C", "330n", "0201"): dict(desc="MLCC 330 nF 6.3 V X5R 0201"),
    ("C", "2.2u", "0201"): dict(desc="MLCC 2.2 uF 6.3 V X5R 0201"),
    ("C", "4.7u", "0603"): dict(desc="MLCC 4.7 uF 25 V X5R 0603"),
    ("C", "10u", "0603"): dict(desc="MLCC 10 uF 10 V X5R 0603"),
    ("C", "22u", "0603"): dict(desc="MLCC 22 uF 6.3 V X5R 0603"),
    ("C", "22u", "0805"): dict(desc="MLCC 22 uF 25 V X5R 0805"),
    # ---- ferrite bead: one part for the analog supply filters and for cable power (0.46 A) ----------
    ("FB", "120R", "0402"): dict(desc="Ferrite bead 120 ohm at 100 MHz, 2 A, 55 mohm, 0402", mfr="Murata", mpn="BLM15PX121SN1D"),
}


def ohms(value):
    """'453k' -> 453000.0"""
    mult = {"k": 1e3, "M": 1e6}.get(value[-1])
    return float(value[:-1]) * mult if mult else float(value)


def lookup(kind, value, size, dnp=False):
    """Description / manufacturer / MPN of a house part; raises on anything that is not one."""
    part = PARTS.get((kind, value, size))
    if part is None:
        have = ", ".join(f"{v} ({s})" for (k, v, s) in PARTS if k == kind)
        raise KeyError(f"{kind} {value} {size} is not a house part.  Use one of: {have}; or add a line to catalog.py")
    if part.get("option_only") and not dnp:
        raise KeyError(f"{kind} {value} {size} is listed for unfitted option footprints only")
    return part
