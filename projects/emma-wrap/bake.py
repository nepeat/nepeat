"""Bake portraits in vehicle-space metres onto the classic Model 3 paint UVs."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt


def world_map(mesh, size):
    """Interpolate model coordinates at UV pixel centres; omit collapsed UV triangles."""
    xyz = np.full((size, size, 3), np.nan, dtype=np.float32)
    facing = np.zeros_like(xyz)
    top_panel = np.zeros((size, size), np.uint8)
    for part in mesh:
        vertices = np.array(part["vertices"])
        triangles = np.asarray(part["indices"]).reshape(-1, 3)
        positions = vertices[:, 2:]
        edges = positions[triangles[:, 1:]] - positions[triangles[:, :1]]
        normals = np.cross(edges[:, 0], edges[:, 1])
        vertex_normals = np.zeros_like(positions)
        for corner in triangles.T:
            np.add.at(vertex_normals, corner, normals)
        vertex_normals /= np.maximum(
            np.linalg.norm(vertex_normals, axis=1, keepdims=True), 1e-12
        )
        panel_code = {"Hood": 1, "Trunk": 2, "Body": 3}.get(part["part"], 0)
        for indices in triangles:
            tri = vertices[indices]
            uv = tri[:, :2] * size - 0.5
            a, b, c = uv
            e, f = b - a, c - a
            det = e[0] * f[1] - e[1] * f[0]
            if abs(det) < 0.0001 or (uv < -2).any():
                continue
            x0, y0 = np.maximum(0, np.ceil(uv.min(axis=0)).astype(int))
            x1, y1 = np.minimum(size - 1, np.floor(uv.max(axis=0)).astype(int))
            if x0 > x1 or y0 > y1:
                continue
            y, x = np.ogrid[y0 : y1 + 1, x0 : x1 + 1]
            u = ((x - a[0]) * f[1] - (y - a[1]) * f[0]) / det
            v = (e[0] * (y - a[1]) - e[1] * (x - a[0])) / det
            inside = (u >= 0) & (v >= 0) & (u + v <= 1)
            p = tri[:, 2:]
            xyz[y0 : y1 + 1, x0 : x1 + 1][inside] = (
                p[0] + u[inside, None] * (p[1] - p[0]) + v[inside, None] * (p[2] - p[0])
            )
            n = vertex_normals[indices]
            facing[y0 : y1 + 1, x0 : x1 + 1][inside] = np.abs(
                n[0] + u[inside, None] * (n[1] - n[0]) + v[inside, None] * (n[2] - n[0])
            )
            top_panel[y0 : y1 + 1, x0 : x1 + 1][inside] = panel_code
    return xyz, facing, top_panel


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return a + (b - a) * t[..., None]


def ground(outline, portraits, landmarks, details):
    """Lay small cutouts along the UV islands behind the large vehicle-space portraits."""
    size = outline.shape[0]
    base = Image.new("RGB", (size, size))
    owners = Image.new("I", base.size)
    coat = Image.open(portraits / "coat.jpg").convert("RGB").resize((180, 180))
    for y in range(0, size, 180):
        for x in range(0, size, 180):
            tile = coat
            if x // 180 % 2:
                tile = tile.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            if y // 180 % 2:
                tile = tile.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
            base.paste(tile, (x, y))

    # Coordinates are eye midpoints in the 1024 px classic template, before rotating each crop.
    def place(index, name, x, y, span, angle=0):
        im = Image.open(portraits / (name + ".png")).convert("RGBA")
        eyes = np.asarray(landmarks[name]) * im.size
        delta = eyes[1] - eyes[0]
        scale = span / np.linalg.norm(delta)
        theta = np.radians(angle) + np.arctan2(delta[1], delta[0])
        c, s = np.cos(theta) / scale, np.sin(theta) / scale
        radius = round(span * 3.5)
        mx, my = eyes.mean(axis=0)
        patch = im.transform(
            (2 * radius, 2 * radius),
            Image.Transform.AFFINE,
            (c, -s, mx - radius * (c - s), s, c, my - radius * (s + c)),
            Image.Resampling.BICUBIC,
        )
        base.paste(patch, (x - radius, y - radius), patch)

        owners.paste(
            index,
            (x - radius, y - radius, x + radius, y + radius),
            patch.getchannel("A").point(lambda a: 255 if a > 135 else 0),
        )

    for index, detail in enumerate(details, 1):
        place(
            index,
            detail["photo"],
            detail["x"],
            detail["y"],
            detail["span"],
            detail["angle"],
        )
    return np.asarray(base, dtype=np.float32), np.array(owners)


def project(xyz, facing, panel, desc, portrait, eyes):
    x, y, z = xyz.transpose(2, 0, 1)
    view, center, level = desc["surface"], desc["center"], desc["eye_line"]
    if view in ("left", "right"):
        sign = -1 if view == "left" else 1
        u, down = sign * (x - center), level - y
        region = smooth(0.51, 0.68, sign * z) * smooth(0.16, 0.55, facing[:, :, 2])
    elif view == "hood":
        u, down = -z - center, x - level
        region = panel == 1
    elif view == "deck":
        u, down = z - center, level - x
        region = (
            (panel == 2) * smooth(0.40, 0.76, facing[:, :, 1]) * smooth(0.94, 1.055, y)
        )
    elif view == "rear":
        u, down = z - center, level - y
        region = (
            smooth(1.85, 2.13, -x)
            * smooth(0.27, 0.68, facing[:, :, 0])
            * (1 - smooth(0.45, 0.82, facing[:, :, 1]))
        )
    elif view == "front":
        u, down = -z - center, level - y
        region = (
            (panel == 3) * smooth(1.90, 2.15, x) * smooth(0.25, 0.65, facing[:, :, 0])
        )
    else:
        raise ValueError(view)
    h, w = portrait.shape[:2]
    # Map the measured eye centres to a tilted line at a specified spacing in metres.
    # Both sides keep Emma's real left/right markings when viewed from outside.
    left, right = np.asarray(eyes) * [w - 1, h - 1]
    eye_x, eye_y = (left + right) / 2
    dx, dy = (right - left) / desc["eye_span"]
    tilt = np.radians(desc.get("tilt", 0))
    c, s = np.cos(tilt), np.sin(tilt)
    dx, dy = c * dx + s * dy, c * dy - s * dx
    mx = eye_x + u * dx - down * dy
    my = eye_y + u * dy + down * dx
    rgba = cv2.remap(
        portrait,
        mx.astype("f"),
        my.astype("f"),
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
    )
    return rgba[:, :, :3], (rgba[:, :, 3] / 255 * region).astype(np.float32)


class LayerAudit:
    """Measure opaque silhouette intersections and final portrait contribution at each landmark."""

    def __init__(self, rays, layout, outline):
        self.layout = layout
        self.rays = json.loads(rays.read_text())
        self.visible = outline > 200
        self.outline = outline
        self.cores = []
        self.counts = np.zeros(outline.shape, np.uint16)
        self.owners = np.array([r["placement"] for r in self.rays])

        def current(r):
            d = layout[r["placement"]]
            return r["photo"] == d["photo"] and r["pose"] == [
                d["surface"],
                d["center"],
                d["eye_line"],
                d["eye_span"],
                d.get("tilt", 0),
                d.get("tongue"),
            ]

        if len(self.rays) != sum(3 + ("tongue" in d) for d in layout) or not all(
            current(r) for r in self.rays
        ):
            raise ValueError("render this layout again before measuring it")
        uv = np.asarray([r.get("uv", [0, 0]) for r in self.rays])
        self.xy = np.clip(
            (uv * outline.shape[::-1]).astype(int), 0, outline.shape[0] - 1
        )
        self.weight = np.zeros(len(self.rays))

    def add(self, index, alpha):
        core = (alpha > 0.55) & self.visible
        self.cores.append(np.packbits(core))
        self.counts += core
        opacity = alpha[self.xy[:, 1], self.xy[:, 0]]
        self.weight *= 1 - opacity
        own = self.owners == index
        self.weight[own] = opacity[own]

    def report(self, path):
        layers = []
        for i, bits in enumerate(self.cores):
            core = (
                np.unpackbits(bits, count=self.counts.size)
                .reshape(self.counts.shape)
                .astype(bool)
            )
            area = int(core.sum())
            overlap = int(np.count_nonzero(core & (self.counts > 1)))
            samples = {
                r["feature"]: round(
                    float(
                        self.weight[n]
                        * self.outline[self.xy[n, 1], self.xy[n, 0]]
                        / 255
                    ),
                    3,
                )
                if r["ok"]
                else 0
                for n, r in enumerate(self.rays)
                if r["placement"] == i
            }
            layers.append(
                {
                    "photo": self.layout[i]["photo"],
                    "painted_texels": area,
                    "overlap_texels": overlap,
                    "overlap_fraction": round(overlap / max(1, area), 3),
                    "landmarks": samples,
                }
            )
        path.write_text(json.dumps(layers, indent=2) + "\n")


def bake(args):
    size = 1024
    xyz, facing, panel = world_map(json.loads(args.surface.read_text()), size)
    valid = np.isfinite(xyz[:, :, 0])
    distance, nearest = distance_transform_edt(~valid, return_indices=True)
    xyz = xyz[
        tuple(nearest)
    ]  # extend UV islands to the exact Tesla silhouette and its antialiased edge
    facing, panel = facing[tuple(nearest)], panel[tuple(nearest)]
    outline = np.asarray(Image.open(args.template).convert("RGBA"))[:, :, 3]
    sources = {p["name"]: p for p in json.loads(args.selection.read_text())}
    landmarks = {name: p["eyes"] for name, p in sources.items()}
    layout = json.loads(args.layout.read_text())
    details = json.loads(args.details.read_text())
    names = [d["photo"] for d in layout + details]
    photos = {sources[n].get("source_url") or sources[n]["id"] for n in names}
    if len(names) != len(photos):
        raise ValueError("use each portrait only once across layout and details")
    base, owners = ground(outline, args.portraits, landmarks, details)
    owners[outline < 200] = -1
    audit = LayerAudit(args.measure, layout, outline) if args.measure else None
    for i, desc in enumerate(layout):
        portrait = np.asarray(
            Image.open(args.portraits / (desc["photo"] + ".png")).convert("RGBA")
        )
        colors, alpha = project(
            xyz, facing, panel, desc, portrait, landmarks[desc["photo"]]
        )
        base = mix(base, colors, alpha)
        owners[alpha > 0.5] = -1
        if audit:
            audit.add(i, alpha)
    if audit:
        audit.report(args.measure.with_name("overlap.json"))
        counts = np.bincount(owners[owners > 0], minlength=len(details) + 1)
        visible_details = {d["photo"]: int(counts[i]) for i, d in enumerate(details, 1)}
        args.measure.with_name("detail-coverage.json").write_text(
            json.dumps(visible_details, indent=2) + "\n"
        )
    rgba = np.dstack([np.clip(base, 0, 255).astype("uint8"), outline])
    rgba[outline == 0] = 0
    image = Image.fromarray(rgba)
    image.save(args.out, optimize=True)
    for bits in (7, 6, 5):
        if args.out.stat().st_size <= 1_000_000:
            break
        # Reduce colour precision only. Keep all 256 levels of template transparency.
        reduced = rgba.copy()
        reduced[:, :, :3] &= 256 - (1 << (8 - bits))
        Image.fromarray(reduced).save(args.out, optimize=True)
    if args.out.stat().st_size > 1_000_000:
        raise ValueError("PNG exceeds Paint Shop's size limit")
    visible = outline > 200
    print(
        f"{args.out}: {args.out.stat().st_size:,} bytes; {(valid & visible).sum() / visible.sum():.1%} of opaque template texels directly covered by triangles; largest edge fill {distance[visible].max():.1f}px"
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--measure",
        type=Path,
        help="use the renderer landmark rays to measure face visibility and overlap",
    )
    p.add_argument("--surface", type=Path, default=Path("work/surface.json"))
    p.add_argument("--template", type=Path, default=Path("work/template.png"))
    p.add_argument("--selection", type=Path, default=Path("selection.json"))
    p.add_argument("--details", type=Path, default=Path("details.json"))
    p.add_argument("--layout", type=Path, default=Path("layout.json"))
    p.add_argument("--portraits", type=Path, default=Path("portraits"))
    p.add_argument("--out", type=Path, default=Path("Emma 2021.png"))
    bake(p.parse_args())
