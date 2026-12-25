# /// script
# requires-python = ">=3.12"
# dependencies = ["cadquery==2.8.0", "pyvista==0.47.0", "scipy"]
# ///
"""Compare connector.py with the scan and draw where they differ.

    uv run check_scan.py            print the table and write ../pictures/deviation.png
    uv run check_scan.py other.ply  use another mesh in the same frame

Distance is from each scan point to the nearest model surface; positive means the scan is outside the model.
Points are spread evenly over the scanned area first, so dense patches do not count more.
"""

import sys
from pathlib import Path

import cadquery as cq
import numpy as np
import pyvista as pv
from scipy.spatial import cKDTree

import connector as model

HERE = Path(__file__).resolve().parent
# Pose of the panel in the scan: the connector floats, so it sat turned by 3.9 degrees and 1.0 low of the middle.
PANEL_R = np.array([[0.99770, 0.06782, 0.00146], [-0.06779, 0.99757, -0.01589], [-0.00254, 0.01576, 0.99987]])
PANEL_T = np.array([0.0621, -1.0245, -0.0164])


def surface(shapes):
    verts, tris = [], []
    for s in shapes:
        v, t = s.tessellate(0.01, 0.1)
        base = sum(map(len, verts))
        verts.append(np.array([p.toTuple() for p in v]))
        tris.append(np.array(t) + base)
    v, t = np.vstack(verts), np.vstack(tris)
    return pv.PolyData(v, np.c_[np.full(len(t), 3), t].ravel()).compute_normals(cell_normals=True, point_normals=False, auto_orient_normals=False)


def distance(points, mesh):
    return np.asarray(pv.PolyData(points).compute_implicit_distance(mesh)["implicit_distance"])


def sample(scan, n, seed=0):
    tri = scan.faces.reshape(-1, 4)[:, 1:]
    p = np.asarray(scan.points, float)
    a, b, c = p[tri[:, 0]], p[tri[:, 1]], p[tri[:, 2]]
    cross = np.cross(b - a, c - a)
    area = np.linalg.norm(cross, axis=1) / 2
    rng = np.random.default_rng(seed)
    i = rng.choice(len(tri), n, p=area / area.sum())
    u, v = rng.random((2, n))
    flip = u + v > 1
    u[flip], v[flip] = 1 - u[flip], 1 - v[flip]
    return a[i] + u[:, None] * (b - a)[i] + v[:, None] * (c - a)[i], (cross / np.maximum(2 * area, 1e-12)[:, None])[i]


def regions(p, m):
    """Label scan points by where they are, not by how well they fit."""
    x, y, z = p.T
    ax, ay = np.abs(x), np.abs(y)
    cage, wall = m["S4"] / 2, m["S4"] / 2 + (m["S1"] + m["S2"]) / 2
    out = np.full(len(p), "", dtype=object)
    body = (ax < m["W1"] / 2 + 0.6) & (ay < m["G1"] / 2 + 0.6) & (z > -1.0)
    rib = (ax < m["K3"] / 2 + 0.4) & (y > m["G1"] / 2) & (y < m["K2"] + 0.4) & (z > 0.3)
    mouth = m["W9"] - m["S7"]
    # The slots are open at both ends, so the end faces of cage and wall belong to the outside.
    in_slot = body & (ax > cage - 0.7) & (ax < wall + 0.7) & (z < mouth - 0.2) & (ay < m["W3"] / 2 - 0.4)
    in_window = body & (ax < m["G11"] / 2 + 0.3) & (ay < m["G4"] / 2 + 0.3) & (z < mouth + 1.5)
    out[body | rib] = "housing, outside"
    out[in_slot | in_window] = "inside the slots and window"
    r = np.hypot(ax - m["M1"] / 2, y)
    out[(r < 9.2) & (r > 3.4) & (z > 0.9)] = "washer tops"
    out[(r < 3.0) & (z > m["N9"] + 0.15)] = "screw heads"
    out[(out == "") & (z < -1.0) & (z > -1.9) & (ax > 15.9) & (ax < 19.0) & (ay < 11.2)] = "flange, in the opening"
    return out


def report(name, d):
    q = np.percentile(np.abs(d), [50, 95])
    print(f"| {name} | {len(d):,} | {np.median(d):+.2f} | {np.sqrt(np.mean(d ** 2)):.2f} | {q[0]:.2f} | {q[1]:.2f} | {100 * np.mean(np.abs(d) < 0.1):.0f} % | {100 * np.mean(np.abs(d) < 0.25):.0f} % |")


def main():
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "scan" / "connector-scan.ply"
    scan = pv.read(path)
    m = model.load(1.0)
    parts = {k: v[0] for k, v in model.build(1.0).items()}
    names = list(parts)
    fixed, panel = surface([parts[k] for k in names if not k.startswith(("panel", "contacts"))]), surface([parts[names[-1]]])

    p, _ = sample(scan, 400_000)
    lab = regions(p, m)
    print("| Part of the scan | Points | Median | RMS | Half are within | 95 % are within | Within 0.1 | Within 0.25 |\n|---|---|---|---|---|---|---|---|")
    for k in ("housing, outside", "washer tops", "screw heads", "flange, in the opening", "inside the slots and window"):
        report(k, distance(p[lab == k], fixed))
    # The panel is compared in its own pose, on its front and raised pads. Two small screws beyond x = 43 are not in the model.
    q = (p - PANEL_T) @ PANEL_R
    r = np.hypot(np.abs(p[:, 0]) - m["M1"] / 2, p[:, 1])
    k = (lab == "") & (r > m["M3"] / 2 + 0.6) & (np.abs(q[:, 0]) < 43) & (q[:, 1] < m["N14"] + m["M8"] + 2) & (q[:, 1] > -m["N15"] + 1.5) & (np.abs(q[:, 2] - 0.2) < 0.7)
    report("panel front", distance(q[k], panel))

    # How much of the housing the scan saw at all.
    v, n = sample(surface([parts[names[0]]]), 60_000, 1)
    near = cKDTree(p).query(v)[0] < 0.35
    front = v[:, 2] > 0.0
    print(f"\nHousing surface above the panel with scan points within 0.35: {100 * near[front].mean():.0f} %")
    picture(scan, fixed, m, v[front & ~near])


def picture(scan, fixed, m, unseen):
    lab = regions(np.asarray(scan.points, float), m)
    use = lab != ""
    sub = scan.extract_points(use, adjacent_cells=False).extract_surface(algorithm="dataset_surface")
    sub["deviation"] = distance(np.asarray(sub.points, float), fixed)
    pl = pv.Plotter(off_screen=True, shape=(1, 3), window_size=(2700, 1050), border=False)
    cams = [((0.0, 0.0, 1.0), (0, 1, 0), 21, (0, 3, 10), "From the rack"),
            ((0.0, -1.0, 0.0), (0, 0, 1), 22, (0, 0, 14), "Along the bars"),
            ((-0.75, 0.55, 0.62), (0, 0, 1), 25, (0, 2, 13), "Grey: housing surface the scan never saw")]
    for i, (d, up, half, focus, title) in enumerate(cams):
        pl.subplot(0, i)
        pl.set_background("white")
        pl.add_text(title, font_size=17, color="black", position="upper_left")
        pl.add_mesh(sub, scalars="deviation", cmap="RdBu_r", clim=(-0.3, 0.3), show_scalar_bar=i == 1, lighting=True, ambient=0.45, copy_mesh=True,
                    scalar_bar_args=dict(title="scan minus model, mm", color="black", vertical=False, position_x=0.2, position_y=0.02, width=0.6, height=0.11, title_font_size=30, label_font_size=26, n_labels=5, fmt="%.2f"))
        if i == 2:
            pl.add_points(unseen, color="#9a9a9a", point_size=5, render_points_as_spheres=True)
        pl.enable_parallel_projection()
        d = np.array(d) / np.linalg.norm(d)
        pl.camera_position = [tuple(np.array(focus) + 200 * d), focus, up]
        pl.camera.parallel_scale = half
    out = HERE.parent / "pictures" / "deviation.png"
    out.parent.mkdir(exist_ok=True)
    pl.screenshot(str(out))
    print("wrote", out.relative_to(HERE.parent))


if __name__ == "__main__":
    main()
