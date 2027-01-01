# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0", "pyvista==0.47.0", "matplotlib"]
# ///
"""Draw pictures/test-bar.png and pictures/copper.png.

    uv run render.py
"""

import sys
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pyvista as pv
from matplotlib.patches import Circle, Rectangle

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "cad"))
import connector
import test_bar as tb

OUT = Path(__file__).resolve().parent / "pictures"
PARTS = {n: (s.val(), c) for n, (s, c) in tb.parts().items()}
TIP = connector.load(1.0)["W9"]
DEVICE = [(s.translate((0, 0, -TIP)), c[:3]) for s, c in connector.build(1.0).values()]


def mesh(shape):
    v, t = shape.tessellate(0.03, 0.15)
    return pv.PolyData(np.array([p.toTuple() for p in v]), np.c_[np.full(len(t), 3), np.array(t)].ravel()).clean(tolerance=1e-4, absolute=True)


def scene(items, direction, focus, half, size=(1500, 1050)):
    """items: (shape, colour, shift, opacity)"""
    pl = pv.Plotter(off_screen=True, window_size=size, lighting="none")
    pl.set_background("white")
    for pos, power in (((-250, 330, -160), 0.7), ((300, 200, -80), 0.35), ((0, 300, 320), 0.4)):
        pl.add_light(pv.Light(position=pos, focal_point=(0, 0, 50), intensity=power))
    pl.enable_anti_aliasing("ssaa")
    for shape, colour, shift, opacity in items:
        m = mesh(shape).translate(shift)
        pl.add_mesh(m, color=colour, opacity=opacity, ambient=0.25, diffuse=0.8, smooth_shading=True, split_sharp_edges=True, feature_angle=25)
        pl.add_mesh(m.extract_feature_edges(25, boundary_edges=False, manifold_edges=False, non_manifold_edges=False), color="#1c2230", line_width=1.5)
    d = np.array(direction, float) / np.linalg.norm(direction)
    pl.camera_position = [tuple(np.array(focus) + 500 * d), focus, (0, 1, 0)]
    pl.enable_parallel_projection()
    pl.camera.parallel_scale = half
    img = pl.screenshot(return_img=True)
    pl.close()
    return img


def pick(*names, shift=(0, 0, 0), opacity=1.0):
    return [(*PARTS[n], shift, opacity) for n in names]


def pictures():
    live = ("bar_a", "bar_b", "joint_a", "joint_b", "cable_a", "cable_b", "pin")
    tags = ("tag_plus", "tag_minus")
    device = [(s, c, (0, 0, 0), 1.0) for s, c in DEVICE]
    views = [
        ("Closed, cap pulled off", scene(pick("base", "lid", *live, *tags) + pick("cap", shift=(0, 0, -32)), (-0.75, 0.62, -0.75), (0, 0, 52), 84)),
        ("Lid off: everything drops in from above", scene(pick("base", *live), (-0.55, 0.95, -0.45), (0, -5, 72), 80)),
        ("Seated on the connector, lid off, from above", scene(pick("base", *live) + device, (0, 1, 0.0001), (0, 0, 52), 94)),
        ("Into the socket: bars stand 2 behind its rim", scene(pick("base", "lid", *live), (-0.28, 0.22, -1), (0, 0, 0), 34)),
    ]
    fig, ax = plt.subplots(2, 2, figsize=(22, 16))
    for a, (title, img) in zip(ax.flat, views):
        a.imshow(img)
        a.set_title(title, loc="left", fontsize=19)
        a.axis("off")
    fig.tight_layout()
    fig.savefig(OUT / "test-bar.png", dpi=80)


def drawing():
    fig, ax = plt.subplots(figsize=(15, 7.2))
    ax.set_aspect("equal")
    ax.axis("off")
    def dim(x0, x1, y, text):
        ax.annotate("", (x0, y), (x1, y), arrowprops=dict(arrowstyle="<->", color="#b0005a", lw=1.2))
        ax.text((x0 + x1) / 2, y + 0.8, text, ha="center", fontsize=14, color="#b0005a")
    for row, k in enumerate("ab"):
        y = -62 * row
        ax.add_patch(Rectangle((0, y), tb.LENGTH[k], tb.BAR_W, fc="#e0a070", ec="black", lw=1.4))
        ax.add_patch(Rectangle((0, y), 1.2, tb.BAR_W, fc="#8a4b20", ec="none"))
        for x in (tb.PIN_HOLE, tb.BOLT_HOLE[k]):
            ax.add_patch(Circle((x, y + 15), tb.HOLE / 2, fc="white", ec="black", lw=1.4))
            ax.plot([x, x], [y - 15, y + 36], color="#555", lw=0.7, ls="-.")
        ax.plot([-4, tb.LENGTH[k] + 4], [y + 15, y + 15], color="#555", lw=0.7, ls="-.")
        dim(0, tb.PIN_HOLE, y - 5, f"{tb.PIN_HOLE:.0f}")
        dim(0, tb.BOLT_HOLE[k], y - 10, f"{tb.BOLT_HOLE[k]:.0f}")
        dim(0, tb.LENGTH[k], y - 15, f"{tb.LENGTH[k]:.0f}")
        ax.text(0, y + 32, f"Bar {k.upper()}:  3.0 x 30 x {tb.LENGTH[k]:.0f}", fontsize=17, weight="bold")
        ax.text(tb.LENGTH[k] + 6, y + 13.6, "two holes 8.5, on the middle line (15 from each edge)", fontsize=13)
    ax.text(-3, 15, "mating end: chamfer\nboth faces 0.5 to 1", fontsize=13, ha="right", va="center")
    ax.text(-3, -47, "mating end: chamfer\nboth faces 0.5 to 1", fontsize=13, ha="right", va="center")
    ax.set_xlim(-45, 205)
    ax.set_ylim(-81, 40)
    fig.tight_layout()
    fig.savefig(OUT / "copper.png", dpi=90)


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    drawing()
    pictures()
