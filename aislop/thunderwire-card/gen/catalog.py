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
    # ---- resistors: 16 values in 0402 and three in 0201 -----------------------------------------
    ("R", "0", "0402"): dict(desc="Resistor 0 ohm jumper 0402", mfr="YAGEO", mpn="RC0402FR-070RL", lcsc="C106231"),
    ("R", "56.2", "0402"): dict(desc=R1.format("56.2 ohm"), mfr="RALEC", mpn="RTT0256R2FTH", lcsc="C159009"),      # 1394 termination
    ("R", "470", "0402"): dict(desc=R1.format("470 ohm"), mfr="UNI-ROYAL", mpn="0402WGF4700TCE", lcsc="C25117"),
    ("R", "1k", "0402"): dict(desc=R1.format("1 kohm"), mfr="FOJAN", mpn="FRC0402F1001TS", lcsc="C2906864"),
    ("R", "4.7k", "0402"): dict(desc=R1.format("4.7 kohm"), mfr="UNI-ROYAL", mpn="0402WGF4701TCE", lcsc="C25900"),
    ("R", "10k", "0402"): dict(desc=R1.format("10 kohm"), mfr="UNI-ROYAL", mpn="0402WGF1002TCE", lcsc="C25744"),
    ("R", "11.3k", "0402"): dict(desc=R1.format("11.3 kohm"), mfr="LIZ", mpn="CR0402FF1132G", lcsc="C100212"),    # lower leg of the 4.0 V sense and the 11.9 V feedback
    ("R", "12.1k", "0402"): dict(desc=R1.format("12.1 kohm"), mfr="YAGEO", mpn="RC0402FR-0712K1L", lcsc="C132157"),    # ASM2464PD REXT; lower leg of the 2.9 V sense
    ("R", "40.2k", "0402"): dict(desc=R1.format("40.2 kohm"), mfr="UNI-ROYAL", mpn="0402WGF4022TCE", lcsc="C25893"),
    ("R", "75k", "0402"): dict(desc=R1.format("75 kohm"), mfr="UNI-ROYAL", mpn="0402WGF7502TCE", lcsc="C25798"),
    ("R", "100k", "0402"): dict(desc=R1.format("100 kohm"), mfr="UNI-ROYAL", mpn="0402WGF1003TCE", lcsc="C25741"),
    ("R", "102k", "0402"): dict(desc=R01.format("102 kohm"), mfr="YAGEO", mpn="RT0402BRD07102KL", lcsc="C852473"),   # 0.1 %: lower leg of the 1.9 V divider
    ("R", "150k", "0402"): dict(desc=R1.format("150 kohm"), mfr="UNI-ROYAL", mpn="0402WGF1503TCE", lcsc="C25755"),    # lower leg of the 1.0 V divider; boost frequency
    ("R", "220k", "0402"): dict(desc=R01.format("220 kohm"), mfr="YAGEO", mpn="RT0402BRD07220KL", lcsc="C852641"),   # 0.1 %: upper leg of the 1.9 V divider
    ("R", "453k", "0402"): dict(desc=R1.format("453 kohm"), mfr="UNI-ROYAL", mpn="0402WGF4533TCE", lcsc="C27009"),
    ("R", "1M", "0402"): dict(desc=R1.format("1 Mohm"), mfr="UNI-ROYAL", mpn="0402WGF1004TCE", lcsc="C26083"),
    ("R", "220k", "0201"): dict(desc="Resistor 220 kohm 1% 0201", mfr="YAGEO", mpn="RC0201FR-07220KL", lcsc="C142020"),
    # the FW643E's two reference resistors (Apple's values): 0201 because they sit on a via between others 0.5 mm away
    ("R", "191", "0201"): dict(desc="Resistor 191 ohm 1% 0201"),
    ("R", "2.94k", "0201"): dict(desc="Resistor 2.94 kohm 1% 0201", mfr="FH", mpn="RC-01W2941FT", lcsc="C320809"),
    # ---- capacitors ---------------------------------------------------------------------------
    ("C", "10p", "0402"): dict(desc="MLCC 10 pF 50 V C0G 0402", mfr="FH", mpn="0402CG100J500NT", lcsc="C1545"),
    ("C", "18p", "0402"): dict(desc="MLCC 18 pF 50 V C0G 0402", mfr="Murata", mpn="GRM1555C1H180JA01D", lcsc="C33149"),   # 24.576 MHz crystal load
    ("C", "120p", "0402"): dict(desc="MLCC 120 pF 50 V C0G 0402", mfr="YAGEO", mpn="CC0402JRNPO9BN121", lcsc="C106996"),
    ("C", "270p", "0402"): dict(desc="MLCC 270 pF 50 V C0G 0402", mfr="YAGEO", mpn="CC0402JRNPO9BN271", lcsc="C107003"),
    ("C", "10n", "0402"): dict(desc="MLCC 10 nF 50 V X7R 0402", mfr="CCTC", mpn="TCC0402X7R103M500AT", lcsc="C696856"),
    ("C", "100n", "0402"): dict(desc="MLCC 100 nF 50 V X7R 0402", mfr="Samsung", mpn="CL05B104KB5NNNC", lcsc="C960916"),
    ("C", "1u", "0402"): dict(desc="MLCC 1 uF 10 V X5R 0402", mfr="Samsung", mpn="CL05A105KP5NNNC", lcsc="C14445"),
    ("C", "220n", "0201"): dict(desc="MLCC 220 nF 6.3 V X5R 0201", mfr="CCTC", mpn="TCC0201X5R224K6R3ZT", lcsc="C5142561"),
    ("C", "330n", "0201"): dict(desc="MLCC 330 nF 25 V X5R 10% 0201", mfr="Murata", mpn="GRM033R61E334KE15D", lcsc="C723889"),
    ("C", "2.2u", "0201"): dict(desc="MLCC 2.2 uF 6.3 V X5R 0201", mfr="Samsung", mpn="CL03A225MQ3CRNC", lcsc="C77762"),
    ("C", "4.7u", "0603"): dict(desc="MLCC 4.7 uF 25 V X5R 0603", mfr="Samsung", mpn="CL10A475KA8NQNC", lcsc="C69335"),
    ("C", "10u", "0603"): dict(desc="MLCC 10 uF 10 V X5R 0603", mfr="Samsung", mpn="CL10A106KP8NNNC", lcsc="C19702"),
    ("C", "22u", "0603"): dict(desc="MLCC 22 uF 6.3 V X5R 0603", mfr="Samsung", mpn="CL10A226MQ8NRNC", lcsc="C59461"),
    ("C", "22u", "0805"): dict(desc="MLCC 22 uF 25 V X5R 0805", mfr="Samsung", mpn="CL21A226MAYNNNE", lcsc="C602037"),
    # ---- ferrite bead: one part for the analog supply filters and for cable power (0.46 A) ----------
    ("FB", "120R", "0402"): dict(desc="Ferrite bead 120 ohm at 100 MHz, 2 A, 55 mohm, 0402", mfr="TDK", mpn="MPZ1005S121HT000", lcsc="C275478"),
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
