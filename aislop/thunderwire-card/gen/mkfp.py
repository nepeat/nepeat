"""Generate the project footprints (hw/lib/thunderwire.pretty)."""
from __future__ import annotations
import os
import sys
from sexpr import Q, dump
from model import load_balls

SILK = ["stroke", ["width", 0.12], ["type", "solid"]]
FAB = ["stroke", ["width", 0.1], ["type", "solid"]]
CRT = ["stroke", ["width", 0.05], ["type", "solid"]]
PRJ3D = "${KIPRJMOD}/lib/3d/"


def header(name, descr, tags, smd=True, ref_y=-3.0, val_y=3.0):
    fp = ["footprint", Q(name), ["version", "20260206"], ["generator", Q("thunderwire-gen")], ["layer", Q("F.Cu")],
          ["descr", Q(descr)], ["tags", Q(tags)],
          ["property", Q("Reference"), Q("REF**"), ["at", 0, ref_y, 0], ["layer", Q("F.SilkS")],
           ["effects", ["font", ["size", 0.8, 0.8], ["thickness", 0.12]]]],
          ["property", Q("Value"), Q(name), ["at", 0, val_y, 0], ["layer", Q("F.Fab")],
           ["effects", ["font", ["size", 0.8, 0.8], ["thickness", 0.12]]]],
          ["attr", "smd" if smd else "through_hole"]]
    return fp


def line(x1, y1, x2, y2, layer, st):
    return ["fp_line", ["start", x1, y1], ["end", x2, y2], st, ["layer", Q(layer)]]


def rect(x1, y1, x2, y2, layer, st):
    return ["fp_rect", ["start", x1, y1], ["end", x2, y2], st, ["fill", "no"], ["layer", Q(layer)]]


def circle(x, y, r, layer, st, fill="no"):
    return ["fp_circle", ["center", x, y], ["end", x + r, y], st, ["fill", fill], ["layer", Q(layer)]]


def smd(num, shape, x, y, w, h, mask=None, paste=True, extra=()):
    layers = ["layers", Q("F.Cu"), Q("F.Mask")] + ([Q("F.Paste")] if paste else [])
    p = ["pad", Q(num), "smd", shape, ["at", x, y], ["size", w, h], layers]
    if shape == "roundrect":
        p.append(["roundrect_rratio", 0.25])
    if mask is not None:
        p.append(["solder_mask_margin", mask])
    if paste and paste is not True:
        p.append(["solder_paste_margin_ratio", round((paste ** 0.5 - 1) / 2, 3)])       # share of the pad's area
    p += list(extra)
    return p


def model(fname, off=(0, 0, 0), rot=(0, 0, 0)):
    return ["model", Q(PRJ3D + fname), ["offset", ["xyz", *off]], ["scale", ["xyz", 1, 1, 1]], ["rotate", ["xyz", *rot]]]


# -- ASM2464PD ---------------------------------------------------------------
def asm2464pd():
    name = "ASMedia_FCCSP-273_10x10mm"
    fp = header(name, "ASMedia ASM2464PD/PDX FCCSP-273, 10x10 mm: two 0.46 mm pitch perimeter rings "
                "(outer ring 7x13 mil oblong pads per the ASMedia layout note) + 11x11 inner matrix at 0.65 mm",
                "BGA FCCSP 273 ASM2464PD USB4", ref_y=-6.2, val_y=6.2)
    for b in load_balls("asm2464pd_balls.json"):
        n, x, y, ring = b["ball"], b["x"], b["y"], b["ring"]
        row, col = n.rstrip("0123456789"), int(n[len(n.rstrip("0123456789")):])
        if ring == 1:
            left_col = (col == 1 and row != "A")            # includes AA1 (see datasheet figure 6)
            right_col = (col == 21 and row not in ("A", "AA"))
            top_row = (row == "A" and col not in (1, 21))
            bot_row = (row == "AA" and col != 21 and col != 1)
            if left_col or right_col:
                fp.append(smd(n, "oval", x, y, 0.33, 0.18, mask=0))
            elif top_row or bot_row:
                fp.append(smd(n, "oval", x, y, 0.18, 0.33, mask=0))
            else:
                fp.append(smd(n, "circle", x, y, 0.18, 0.18, mask=0))
        elif ring == 2:
            fp.append(smd(n, "circle", x, y, 0.18, 0.18, mask=0))
        else:
            fp.append(smd(n, "circle", x, y, 0.2, 0.2, mask=0))
    h = 5.0
    fp += [rect(-h, -h, h, h, "F.Fab", FAB), rect(-h - 0.25, -h - 0.25, h + 0.25, h + 0.25, "F.CrtYd", CRT)]
    c = h + 0.11
    for sx, sy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        fp += [line(sx * c, sy * c, sx * (c - 1.0), sy * c, "F.SilkS", SILK),
               line(sx * c, sy * c, sx * c, sy * (c - 1.0), "F.SilkS", SILK)]
    fp.append(circle(-h - 0.45, -h + 0.4, 0.12, "F.SilkS", ["stroke", ["width", 0.2], ["type", "solid"]]))   # A1
    fp.append(line(-h + 1, -h, -h, -h + 1, "F.Fab", FAB))
    fp.append(model("ASM2464PD.wrl"))
    return name, fp


# -- LSI L-FW643E-2, 127-ball BGA ---------------------------------------------
# No package drawing is public.  Body 7x7 mm (LSI product brief), 13x13 grid from the ball names, so
# the pitch can only be 0.5 mm; the land diameter is a choice.  0.23 mm copper-defined lands leave
# 0.27 mm between neighbours, which is one 0.089 mm track with 0.089 mm on either side.
def fw643e():
    name = "LSI_FW643E_BGA-127_7x7mm_P0.5mm"
    fp = header(name, "LSI (Agere) L-FW643E-2, 127-ball BGA 7x7 mm, 13x13 grid at 0.5 mm with 42 positions unpopulated. "
                "Pitch inferred from the body size, lands 0.23 mm copper-defined: check against a real part before ordering boards",
                "BGA 127 FW643E 1394b", ref_y=-4.6, val_y=4.6)
    for b in load_balls("fw643e_balls.json"):
        fp.append(smd(b["ball"], "circle", b["x"], b["y"], 0.23, 0.23, mask=0))
    h = 3.5
    fp += [rect(-h, -h, h, h, "F.Fab", FAB), rect(-h - 0.15, -h - 0.15, h + 0.15, h + 0.15, "F.CrtYd", CRT)]
    c = h + 0.11
    for sx, sy in ((1, 1), (1, -1), (-1, 1), (-1, -1)):
        fp += [line(sx * c, sy * c, sx * (c - 0.8), sy * c, "F.SilkS", SILK),
               line(sx * c, sy * c, sx * c, sy * (c - 0.8), "F.SilkS", SILK)]
    fp.append(circle(-h - 0.45, -h + 0.4, 0.12, "F.SilkS", ["stroke", ["width", 0.2], ["type", "solid"]]))   # A1
    fp.append(line(-h + 1, -h, -h, -h + 1, "F.Fab", FAB))
    fp.append(model("FW643E_BGA127.wrl"))
    return name, fp


# -- 1394b 9-pin bilingual receptacle ----------------------------------------
# Land pattern from the YWF PI4FW-R22B-003 drawing (P-I4F-005, LCSC C55061496); the Adam Tech
# MFW-D-S-RA-SMT-2 catalog drawing gives the same pattern and the PCB-edge distances.
# Origin: centre of the PCB edge under the mating face.  +Y points out of the board (towards the
# cable), so the pads sit at negative Y.  Pads 1..9 are numbered left to right looking into the socket.
FW_EDGE_TO_PAD = 10.42        # pad-row centre behind the PCB edge (9.22 near end + 2.40/2)
FW_OVERHANG = 0.83            # shell front face beyond the PCB edge


def fw800():
    name = "FW800_Receptacle_YWF_PI4FW-R22B-003"
    fp = header(name, "IEEE 1394b 9-pin bilingual receptacle, right-angle SMT with through-hole shell legs. "
                "YWF PI4FW-R22B-003 (LCSC C55061496); same land pattern as Adam Tech MFW-D-S-RA-SMT-2. "
                "Pads 1-9 = tail order left to right looking into the socket: "
                "TPB-, TPB(R), TPB+, VP, SC, VG, TPA-, TPA(R), TPA+", "FireWire 800 1394b 9P bilingual", smd=True,
                ref_y=-13.6, val_y=2.4)
    yp = -FW_EDGE_TO_PAD
    for i in range(9):
        fp.append(smd(str(i + 1), "rect", -2.6 + 0.65 * i, yp, 0.4, 2.4))
    fp.append(smd("10", "rect", -4.0, yp, 1.1, 2.4))
    fp.append(smd("11", "rect", 4.0, yp, 1.1, 2.4))
    # shell legs: 4x d1.25 plated, 10.80 apart, 2.00 pitch, first row 1.89 in front of the pad-row centre
    for num, (x, y) in zip(("15", "14", "12", "13"), ((-5.4, yp + 1.89), (-5.4, yp + 3.89), (5.4, yp + 1.89), (5.4, yp + 3.89))):
        fp.append(["pad", Q(num), "thru_hole", "circle", ["at", x, y], ["size", 1.65, 1.65], ["drill", 1.3],
                   ["layers", Q("*.Cu"), Q("*.Mask")]])
    # plastic pegs (NPTH): 2x d1.60 (7.40 apart, staggered 1.60) and 2x d1.0 front pegs (6.00 apart)
    for x, y, d in ((-3.7, yp + 2.84, 1.6), (3.7, yp + 4.44, 1.6), (-3.0, yp + 9.24, 1.05), (3.0, yp + 9.24, 1.05)):
        fp.append(["pad", Q(""), "np_thru_hole", "circle", ["at", x, y], ["size", d, d], ["drill", d],
                   ["layers", Q("*.Cu"), Q("*.Mask")]])
    back = yp - 0.4                      # rear of the shell (tails stick out behind it)
    front = FW_OVERHANG
    fp += [rect(-5.55, back + 1.25, 5.55, front, "F.Fab", FAB),
           rect(-6.6, yp - 1.5, 6.6, front + 0.25, "F.CrtYd", CRT),
           line(-5.67, yp + 5.2, -5.67, -0.3, "F.SilkS", SILK), line(5.67, yp + 5.2, 5.67, -0.3, "F.SilkS", SILK),
           line(-6.5, 0, 6.5, 0, "Dwgs.User", FAB),
           ["fp_text", "user", Q("PCB edge"), ["at", 0, 0.9, 0], ["layer", Q("Dwgs.User")],
            ["effects", ["font", ["size", 0.6, 0.6], ["thickness", 0.1]]]]]
    fp.append(circle(-3.3, yp - 1.6, 0.1, "F.SilkS", ["stroke", ["width", 0.2], ["type", "solid"]]))   # pad 1
    fp.append(model("FW800_Receptacle.wrl"))
    return name, fp


# -- TPD4S1394 (TI DQL, X2SON-8, 2.0 x 1.4 mm body, 0.5 mm pitch) -------------
# Land pattern from the datasheet's "Land pattern data" page (TI drawing 4210300/B); the stock KiCad
# library has no footprint for this package.
def dql():
    name = "TI_DQL_X2SON-8_2.0x1.4mm_P0.5mm"
    fp = header(name, "TI DQL X2SON-8, 2.0x1.4 mm body, 0.5 mm pitch (TPD4S1394DQLR). Land pattern per TI drawing "
                "4210300/B: 0.25 x 0.575 mm lands, 0.70 mm between the rows, 1.85 mm over all",
                "X2SON 8 DQL TPD4S1394", ref_y=-1.9, val_y=1.9)
    for i in range(4):
        y = -0.75 + 0.5 * i
        fp.append(smd(str(i + 1), "roundrect", -0.6375, y, 0.575, 0.25))
        fp.append(smd(str(8 - i), "roundrect", 0.6375, y, 0.575, 0.25))
    fp += [rect(-0.7, -1.0, 0.7, 1.0, "F.Fab", FAB), rect(-1.18, -1.25, 1.18, 1.25, "F.CrtYd", CRT),
           line(-0.7, -1.11, 0.7, -1.11, "F.SilkS", SILK), line(-0.7, 1.11, 0.7, 1.11, "F.SilkS", SILK)]
    fp.append(circle(-1.15, -1.12, 0.08, "F.SilkS", ["stroke", ["width", 0.16], ["type", "solid"]]))
    return name, fp


# -- USB Type-C plug, Molex 105444-0001 (straddle mount on a 0.8 mm board) ----
# Pads as in the stock KiCad footprint and in the one of Framework's Expansion Card reference design
# (Expansion Cards (c) 2021 Framework Computer Inc, CC BY 4.0); both follow Molex drawing SD-105444-001.
# Origin as there: the floor of the slot in the board, 0.96 mm behind the edge of the tongue that the
# contacts straddle; the plug points to -y.  Row A is on the front and row B on the back (a plug has no
# B6/B7), same numbers opposite each other mirrored: B12 lies under A1.  The slot is part of the board
# outline (gen/mkpcb.py), not of the footprint.  The two SH pads take the shell's side latches.
PLUG_PAD_Y = 0.04             # pad centre behind the slot floor (pads 1.0 long: -0.46 to 0.54)
PLUG_TONGUE = -0.96           # edge of the tongue
PLUG_SLOT_HALF = 4.7          # half width of the slot between the board's two ears
PLUG_TONGUE_HALF = 3.05       # half width of the tongue
PLUG_LAND_X, PLUG_LAND_Y, PLUG_LAND = 5.7, -1.0, 1.5   # shell lands on the ears (centre offsets, size)


def usbc_plug():
    name = "USB_C_Plug_Molex_105444_Straddle"
    fp = header(name, "USB Type-C plug, Molex 105444-0001, straddle mount on a 0.8 mm board, 22 contacts and two shell "
                "latch pads. Row A on the front, row B on the back. Origin: floor of the board slot; plug towards -y",
                "USB Type-C plug straddle edge mount", smd=True, ref_y=2.7, val_y=3.9)

    def back(p):
        return [[x[0]] + [Q(str(l).strip('"').replace("F.", "B.")) for l in x[1:]] if isinstance(x, list) and x[0] == "layers" else x for x in p]

    for i in range(12):
        # (no paste on any of the plug's lands: it goes on last, by hand, and printed bumps would keep it off the tongue)
        fp.append(smd(f"A{i + 1}", "rect", -2.75 + 0.5 * i, PLUG_PAD_Y, 0.38, 1.0, paste=False))
        if 12 - i not in (6, 7):
            fp.append(back(smd(f"B{12 - i}", "rect", -2.75 + 0.5 * i, PLUG_PAD_Y, 0.38, 1.0, paste=False)))
    fp.append(smd("SH", "rect", -3.42, 0.88, 0.7, 1.15, paste=False))
    fp.append(back(smd("SH", "rect", 3.42, 0.88, 0.7, 1.15, paste=False)))
    # Four lands on the board's two ears, beside the plug's shell on both faces: Framework's template has
    # them (as test points, 1.5 mm square, 5.7 mm either side of the centre line and 1 mm towards the plug)
    # "for manual soldering for additional strength".  The plug has no board lock of its own, and every
    # insertion of the card goes through its joints.  No paste: they are bridged to the shell by hand.
    for sx in (-1, 1):
        fp.append(smd("SH", "rect", sx * PLUG_LAND_X, PLUG_LAND_Y, PLUG_LAND, PLUG_LAND, paste=False))
        fp.append(back(smd("SH", "rect", sx * PLUG_LAND_X, PLUG_LAND_Y, PLUG_LAND, PLUG_LAND, paste=False)))
    fp += [rect(-4.17, -10.96, 4.17, -0.96, "F.Fab", FAB),                  # plug shell: 10 mm from the edge of the tongue
           rect(-4.3, -1.46, 4.3, 1.6, "F.CrtYd", CRT), rect(-4.3, -1.46, 4.3, 1.6, "B.CrtYd", CRT),
           line(-PLUG_TONGUE_HALF, PLUG_TONGUE, PLUG_TONGUE_HALF, PLUG_TONGUE, "Dwgs.User", FAB)]
    fp.append(model("USB_C_Plug_105444.wrl"))
    return name, fp


# -- Hynetek HUSB332A / HUSB332B, DFN2x2-6L ------------------------------------------------------------
# Hynetek gives no land pattern; this one is drawn from the package outline in both datasheets (leads
# 0.20-0.35 wide and 0.25-0.43 long on a 0.65 mm pitch, exposed pad 1.00-1.45 (A) or 1.18-1.70 (B) long and
# 0.50-0.85 (A) or 0.63-1.10 (B) wide).  The pad under the body is kept to 0.5 x 1.0 mm, well inside the
# smallest exposed pad, so that it stays 0.35 mm from the leads: one of them is CC, the other five are
# ground or open, and a solder bridge from CC to ground would take the whole port down.
def husb332():
    name = "Hynetek_DFN-6-1EP_2x2mm_P0.65mm"
    fp = header(name, "Hynetek DFN2x2-6L with exposed pad, 2.0 x 2.0 x 0.8 mm, 0.65 mm pitch (HUSB332A_U31DA, HUSB332B_U31DA). "
                "Land pattern drawn from the package outline: 0.55 x 0.30 mm lands, 0.5 x 1.0 mm centre pad",
                "DFN 6 HUSB332 cable marker", ref_y=-1.9, val_y=1.9)
    for i in range(3):
        y = -0.65 + 0.65 * i
        fp.append(smd(str(i + 1), "roundrect", -0.875, y, 0.55, 0.30))
        fp.append(smd(str(6 - i), "roundrect", 0.875, y, 0.55, 0.30))
    fp.append(smd("7", "rect", 0, 0, 0.5, 1.0, paste=0.6))
    fp += [rect(-1.0, -1.0, 1.0, 1.0, "F.Fab", FAB), rect(-1.4, -1.25, 1.4, 1.25, "F.CrtYd", CRT),
           line(-1.0, -1.11, 1.0, -1.11, "F.SilkS", SILK), line(-1.0, 1.11, 1.0, 1.11, "F.SilkS", SILK)]
    fp.append(circle(-1.35, -1.0, 0.08, "F.SilkS", ["stroke", ["width", 0.16], ["type", "solid"]]))
    fp.append(["model", Q("${KICAD10_3DMODEL_DIR}/Package_SON.3dshapes/WSON-6-1EP_2x2mm_P0.65mm_EP1x1.6mm.stpZ"),   # same 2 x 2 x 0.8 mm body
               ["offset", ["xyz", 0, 0, 0]], ["scale", ["xyz", 1, 1, 1]], ["rotate", ["xyz", 0, 0, 0]]])
    return name, fp


def main(outdir):
    os.makedirs(outdir, exist_ok=True)
    for gen in (asm2464pd, fw643e, fw800, dql, usbc_plug, husb332):
        name, fp = gen()
        with open(os.path.join(outdir, name + ".kicad_mod"), "w") as f:
            f.write(dump(fp) + "\n")
        print("wrote", name, sum(1 for x in fp if isinstance(x, list) and x[0] == "pad"), "pads")


if __name__ == "__main__":
    main(sys.argv[1])
