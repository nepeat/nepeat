# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0", "pyvista==0.47.0", "matplotlib", "scipy"]
# ///
"""Draw the model: ../pictures/model.png, evidence.png and comparison.png."""

from pathlib import Path

import cadquery as cq
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pyvista as pv
from matplotlib.patches import Circle, FancyBboxPatch, Polygon, Rectangle

import connector as model
from check_scan import surface

OUT = Path(__file__).resolve().parent.parent / "pictures"
M = model.load(model.SCALE)
PARTS = {k: v[0] for k, v in model.build().items()}
HOUSING, FLANGE, CONTACTS, WASHERS, SCREWS, PANEL = PARTS
COPPER = "#c98650"


def plotter(size):
    pl = pv.Plotter(off_screen=True, window_size=size, lighting="none")
    pl.set_background("white")
    for pos, power in (((-250, -160, 330), 0.75), ((300, -80, 200), 0.35), ((0, 320, 120), 0.35), ((0, 0, 400), 0.15)):
        pl.add_light(pv.Light(position=pos, focal_point=(0, 0, 10), intensity=power))
    pl.enable_anti_aliasing("ssaa")
    return pl


def shoot(pl, direction, focus, half, up=(0, 1, 0)):
    d = np.array(direction, float) / np.linalg.norm(direction)
    pl.camera_position = [tuple(np.array(focus) + 260 * d), focus, up]
    pl.enable_parallel_projection()
    pl.camera.parallel_scale = half
    img = pl.screenshot(return_img=True)
    pl.close()
    return img


def add(pl, shapes, colour, flat=False):
    mesh = surface(shapes).clean(tolerance=1e-4, absolute=True)
    light = dict(ambient=0.55, diffuse=0.5) if flat else dict(ambient=0.18, diffuse=0.85, specular=0.25, specular_power=20)
    pl.add_mesh(mesh, color=colour, smooth_shading=True, split_sharp_edges=True, feature_angle=25, **light)
    pl.add_mesh(mesh.extract_feature_edges(25, boundary_edges=False, manifold_edges=False, non_manifold_edges=False), color="#1c2230", line_width=1.6)


def scene(direction, focus, half, bars=False, evidence=False, size=(1500, 1200), up=(0, 1, 0)):
    pl = plotter(size)
    seen, guess, vague = "#4f7f5c", "#e0a030", "#c0504d"
    look = {PANEL: ("#d3d7da", seen), HOUSING: ("#596175", seen), FLANGE: ("#596175", guess), CONTACTS: (COPPER, vague), WASHERS: ("#aeb4ba", seen), SCREWS: ("#cfc9b4", seen)}
    for name, colours in look.items():
        add(pl, [PARTS[name]], colours[evidence], evidence)
    if bars:
        for s in (-1, 1):
            z0 = M["W9"] - 14 + (2.5 if s < 0 else 0)
            add(pl, [cq.Workplane("XY", origin=(s * M["S3"] / 2, -24, z0)).rect(3, 46).extrude(34).val()], "#d9945a")
    return shoot(pl, direction, focus, half, up)


def show(ax, img, title):
    ax.imshow(img)
    ax.set_title(title, loc="left", fontsize=15)
    ax.axis("off")


def model_picture():
    fig, ax = plt.subplots(1, 3, figsize=(24, 7.6))
    show(ax[0], scene((-0.62, 0.42, 0.75), (0, 2, 10), 34), "In its panel")
    show(ax[1], scene((0.55, 0.5, 0.75), (0, -8, 14), 41, bars=True), "With two 3 mm bars, cut away (example, not measured)")
    show(ax[2], scene((0, 0, 1), (0, 3, 0), 31), "From the rack")
    fig.tight_layout()
    fig.savefig(OUT / "model.png", dpi=80)


def evidence_picture():
    fig, ax = plt.subplots(1, 2, figsize=(19, 8.2))
    show(ax[0], scene((-0.62, 0.42, 0.75), (0, 2, 10), 34, evidence=True), "Front")
    show(ax[1], scene((-0.6, 0.5, -0.75), (0, 2, 6), 38, evidence=True), "Back: nothing behind the flange was scanned, so nothing is drawn")
    marks = [("#4f7f5c", "Measured in the scan (slot faces only at their ends; panel thickness and screw holes assumed)"),
             ("#e0a030", "Mostly hidden: only the part inside the panel opening was seen. Ends, thickness and screw pads assumed"),
             ("#c0504d", "Position only: 28 contact fingers drawn as simple strips. Do not copy")]
    fig.legend(handles=[Rectangle((0, 0), 1, 1, color=c) for c, _ in marks], labels=[t for _, t in marks], loc="lower center", fontsize=14, frameon=False)
    fig.tight_layout(rect=(0, 0.12, 1, 0.97))
    fig.savefig(OUT / "evidence.png", dpi=80)


def dim(ax, a, b, text, off=(0, 0), colour="#b0005a", size=11.5):
    ax.annotate("", xy=a, xytext=b, arrowprops=dict(arrowstyle="<->", color=colour, lw=1.4, shrinkA=0, shrinkB=0))
    ax.text((a[0] + b[0]) / 2 + off[0], (a[1] + b[1]) / 2 + off[1], text, color=colour, fontsize=size, ha="center", va="center", bbox=dict(fc="white", ec="none", pad=1.2))


def comparison_picture():
    """Same scale. Heights start at the face the washers press on, which is the datum of both standards."""
    fig, ax = plt.subplots(2, 3, figsize=(21, 13.2), gridspec_kw=dict(height_ratios=[52, 55]))
    body, metal, sheet = "#5a6374", COPPER, "#d7dadd"
    titles = ("This part, 12 V\nmeasured in the scan, scale not proven", "Open Rack v2, 12 V\nstandard 2.0, figures 13 and 14", "Open Rack v3, 48 V\nserver connector 1.6, figures 3 and 4")
    for a, t in zip(ax[0], titles):
        a.set_title(t, fontsize=16)
        a.set_xlim(-42, 42); a.set_ylim(-5, 47); a.axhline(0, color="#999", lw=0.8, ls="--")
    for a in ax[1]:
        a.set_xlim(-42, 42); a.set_ylim(-25, 30)
    for a in ax.flat:
        a.set_aspect("equal"); a.axis("off")

    def profile(a, slot, pitch, base, top, tip, nose, nose_w, tip_w, slope_start, floor, mouth, flange, lead_c, lead_w):
        col, wall = (pitch - slot) / 2, (pitch + slot) / 2
        for s in (-1, 1):
            a.add_patch(Polygon([(s * x, z) for x, z in ((wall, floor), (wall, mouth), (lead_w, tip), (top, tip), (base, floor + 1), (base, flange), (0, flange), (0, floor))], fc=body, ec="black", lw=1))
            a.add_patch(Rectangle((s * pitch / 2 - 1.5, tip - 14 + (2.5 if s < 0 else 0)), 3, 60, fc=metal, ec="black", lw=0.8, alpha=0.85))
        a.add_patch(Polygon([(-col, flange), (-col, mouth), (-lead_c, mouth + col - lead_c), (-nose_w / 2, slope_start), (-tip_w / 2, nose), (tip_w / 2, nose), (nose_w / 2, slope_start), (lead_c, mouth + col - lead_c), (col, mouth), (col, flange)], fc=body, ec="black", lw=1))

    # Heights of this part from the raised pads, the lowest place the washers can press on.
    z = lambda h: h - M["N11"]
    a = ax[0, 0]
    slot = (M["S1"] + M["S2"]) / 2
    tip, nose = z(M["W9"]), z(M["W10"])
    start = nose - (M["G5"] - M["N16"]) / 2 / model.tan(26.05)
    profile(a, slot, M["S3"], M["W1"] / 2, M["N17"] / 2, tip, nose, M["G5"], M["N16"], start, tip - M["S5"], tip - M["S7"], z(-M["W11"]), M["G5"] / 2, 12.8)
    dim(a, (-M["S3"] / 2, 41), (M["S3"] / 2, 41), "17.03")
    dim(a, (22, 0), (22, nose), f"{nose:.1f} or less", off=(6, 0))
    dim(a, (-M["S3"] / 2 - slot / 2, 9), (-M["S3"] / 2 + slot / 2, 9), "4.5", off=(-9.5, 0))
    dim(a, (-22, tip - M["S5"]), (-22, tip), f"{M['S5']:.1f}", off=(-1, 0))

    # Not dimensioned in the standard, scaled off figure 13: slot 3.47, base 33.0, tip width 28.2, tip height 24.2, nose width 11.0, nose plates 22.7 tall.
    a = ax[0, 1]
    profile(a, 3.47, 17.0, 16.5, 14.1, 24.2, 33.4, 11.0, 2.0, 28.9, 1.6, 21.4, -2.4, 5.5, 12.9)
    dim(a, (-8.5, 41), (8.5, 41), "17 ± 0.5")
    dim(a, (22, 0), (22, 33.4), "33.4 max")
    dim(a, (-10.24, 9), (-6.77, 9), "slot 3.5,\nscaled off\nthe drawing", off=(-17, 0), colour="#777")

    a = ax[0, 2]
    for s in (-1, 1):
        a.add_patch(Polygon([(s * x, h) for x, h in ((0, -1.55), (9.5, -1.55), (9.5, 27.7), (7.26, 29.85), (3.25, 26.75), (3.25, 4.75), (0, 1.5))], fc=body, ec=body, lw=1))
        a.add_patch(Polygon([(s * x, h) for x, h in ((0.2, 13.8 if s > 0 else 12.3), (3, 13.8 if s > 0 else 12.3), (3, 60), (0.2, 60))], fc=metal, ec="black", lw=0.8, alpha=0.85))
    a.add_patch(Polygon([(-3, 12.3), (0, 3.5), (3, 12.3)], fc="#eee", ec="black", lw=0.8))
    dim(a, (-3.25, 24), (3.25, 24), "6.50 ± 0.20", off=(-22, 0))
    a.plot([-3.25, -16], [24, 24], color="#b0005a", lw=0.8)
    dim(a, (22, 0), (22, 29.85), "29.85 ± 0.20", off=(7, 0))
    dim(a, (-3, 43), (3, 43), "one 6.00 blade, both poles", off=(20, 0))

    def front(a, window, notch, side, body_w, body_h, slots, slot_w, screws, washer, fin=None):
        w, top, bottom = window
        a.add_patch(Rectangle((-41, -24), 82, 53, fc=sheet, ec="none"))
        a.add_patch(FancyBboxPatch((-w / 2 + 1.5, bottom + 1.5), w - 3, top - bottom - 3, boxstyle="round,pad=1.5", fc="white", ec="black", lw=1.2))
        if side:
            a.add_patch(Rectangle((-side[0] / 2, -side[1] / 2), side[0], side[1], fc="white", ec="black", lw=1.2))
            a.add_patch(Rectangle((-w / 2 + 0.2, bottom + 0.2), w - 0.4, top - bottom - 0.4, fc="white", ec="none"))
        a.add_patch(Rectangle((-notch[0] / 2, top - 0.6), notch[0], notch[1] + 0.6, fc="white", ec="black", lw=1.2))
        a.add_patch(Rectangle((-notch[0] / 2 + 0.2, top - 2), notch[0] - 0.4, 3, fc="white", ec="none"))
        a.add_patch(Rectangle((-body_w / 2, -body_h / 2), body_w, body_h, fc=body, ec="black", lw=1))
        for c in slots:
            a.add_patch(Rectangle((c - slot_w / 2, -body_h / 2), slot_w, body_h, fc="#23272f", ec="black", lw=0.6))
        if fin:
            a.add_patch(Rectangle((-fin[0] / 2, body_h / 2), fin[0], fin[1] - body_h / 2, fc=body, ec="black", lw=1))
        for s in (-1, 1):
            a.add_patch(Circle((s * screws / 2, 0), washer / 2, fc="#b9bec3", ec="black", lw=1, alpha=0.8))
            a.add_patch(Circle((s * screws / 2, 0), 2.7, fc="#e2dcc4", ec="black", lw=1))

    a = ax[1, 0]
    front(a, (M["M5"], M["N14"], -M["N15"]), (M["M9"], M["M8"]), None, M["W1"], M["W3"], (-M["S3"] / 2, M["S3"] / 2), slot, M["M1"], M["M3"], (M["K3"], M["K2"]))
    a.add_patch(Rectangle((-M["G5"] / 2, -M["G1"] / 2), M["G5"], M["G1"], fc=body, ec="black", lw=1))
    dim(a, (-M["M1"] / 2, 0), (M["M1"] / 2, 0), f"screws {M['M1']:.2f}", off=(0, 0))
    dim(a, (-M["M5"] / 2, -19.5), (M["M5"] / 2, -19.5), f"opening {M['M5']:.1f}")
    dim(a, (-35, -M["G1"] / 2), (-35, M["G1"] / 2), f"{M['G1']:.1f} tall", off=(1, 16))
    a = ax[1, 1]
    front(a, (40, 16, -16), (9.7, 8.2), None, 33.0, 22.7, (-8.5, 8.5), 3.47, 60, 20, (2.7, 20.1))
    dim(a, (-30, 0), (30, 0), "screws 60 ± 0.5")
    dim(a, (-20, -20), (20, -20), "opening 40 ± 0.2")
    dim(a, (-35, -12), (-35, 12), "24 max", off=(1, 15))
    a = ax[1, 2]
    front(a, (26, 14.6, -14.6), (9, 4.5), (52, 10), 19.0, 25.2, (0,), 6.5, 40, 20)
    dim(a, (-20, 0), (20, 0), "screws 40.00")
    dim(a, (-13, -19), (13, -19), "opening 26.0")
    dim(a, (-35, -12.6), (-35, 12.6), "25.20 tall", off=(1, 16))
    fig.text(0.5, 0.512, "Above: seen along the bars, which enter from the top.  Below: seen from the rack.  All sizes in mm, same scale.", ha="center", fontsize=14)
    fig.tight_layout(h_pad=4)
    fig.savefig(OUT / "comparison.png", dpi=80)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    model_picture()
    evidence_picture()
    comparison_picture()
