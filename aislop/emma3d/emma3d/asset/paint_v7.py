"""Project the face markings from the gallery into the head atlas. Run locally with env/run base."""

import cv2
import numpy as np

from emma3d.asset.frame import ROOT

OUT = ROOT / 'data/out/asset_v7'


def ramp(x, lo, hi):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def surface(mesh, tile, size):
    """Interpolate 3D coordinates at texel centres in bounded strips of the atlas."""
    uv, idx, tri = (mesh[k] for k in ('uv', 'idx', 'tri'))
    faces = tri[np.floor(uv[tri[:, 0], 0]) == tile]
    loc = (uv[faces] - [tile, 1]) * [size, -size] - 0.5
    head = tile == 1
    coords = mesh['bind' if head else 'stand'][idx[faces]]
    labels = np.zeros((size, size), np.int32)
    for i, t in enumerate(np.rint(loc).astype('i')):
        cv2.fillConvexPoly(labels, t, i + 1)

    def det(a, b):
        return a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]

    for j in range(0, size, 128):
        v, u = np.nonzero(labels[j : j + 128])
        if not len(u):
            continue
        v += j
        i = labels[v, u] - 1
        a, b, c = loc[i].transpose(1, 0, 2)
        d = np.stack((u, v), 1) - a
        b, c = b - a, c - a
        den = det(b, c)
        den = np.where(abs(den) < (1e-9 if head else 1e-6), 1, den)
        t, f = det(d, c) / den, det(b, d) / den
        if not head:
            t, f = np.clip(t, 0, 1), np.clip(f, 0, 1)
        w = np.stack((1 - t - f, t, f), 1)
        xyz = np.einsum('ij,ijk->ik', w, coords[i])
        yield v, u, xyz.T, w.min(axis=1)


def coat(mesh):
    # The masks cross the boundary of the two forequarter tiles in stand coordinates.
    for tile, name in [(0, 'body'), (2, 'neck')]:
        atlas = cv2.imread(str(OUT.parent / f'paint/head2/final49/albedo_{name}46b_4k.png'))
        for v, u, (x, y, z), _ in surface(mesh, tile, atlas.shape[0]):
            rgb = atlas[v, u].astype(float)
            side = ramp(x, 20, -15)
            # Pale shoulder and breeches seen on the right, warm break in the dark saddle.
            edge = y + 0.24 * (z - 183) + 3 * np.sin(x * 0.13) + 1.4 * np.sin(z * 0.28)
            white = side * ramp(edge, -39, -75) * ramp(y, -172, -119)
            white += ramp(y, 46, 94) * ramp(y, 174, 128) * ramp(z, 177, 118) * ramp(abs(x), 17, 28)
            ivory = np.array([197, 211, 218])
            rgb += np.maximum(0, ivory - rgb) * white[:, None] * 0.88
            stripe = (
                np.exp(-(((y - 78 - 0.21 * (z - 232) + 3 * np.sin(x * 0.13)) / 14) ** 2)) * side * ramp(z, 166, 220)
            )
            rgb += stripe[:, None] * np.maximum(0, [115, 154, 181] - rgb) * 0.86
            atlas[v, u] = np.clip(rgb, 0, 255)
        cv2.imwrite(str(OUT / f'textures/{name}.png'), atlas)


def paint():
    mesh = np.load(OUT / 'stand/mesh.npz')
    atlas = cv2.imread(str(OUT.parent / 'paint/head2/final49/albedo_head_v49_4k.png'))
    photo = cv2.imread(str(ROOT.parent / 'emmanet/data/raw/emma_pet/images/IMG_1003.JPG'))
    photo = cv2.resize(photo, (563, 1000), interpolation=cv2.INTER_AREA).astype('f')
    # Use actual cheek and forehead colours, suppress the lighting gradient across the face.
    brightness = cv2.GaussianBlur(photo.mean(2), (0, 0), 29)
    src = photo * np.clip(208 / np.maximum(1, brightness), 0.86, 1.33)[:, :, None] ** 0.67
    for v, u, (x, y, z), margin in surface(mesh, 1, atlas.shape[0]):
        x = x - 19.7
        # IMG_1003. Eye centres (204,283), (343,300), leather (259,363).
        U = 274 + 3.47 * x + 0.43 * (z - 236) - 5 * ramp(y, -190, -216)
        V = 291 + 0.43 * x - 3.27 * (z - 236)
        sample = src[np.clip(np.rint(V).astype(int), 0, 999), np.clip(np.rint(U).astype(int), 0, 562)]
        # Avoid projecting the eyes, leather, lip, outer background or shadow below the chin.
        a = abs(x)
        m = ramp(y, -146, -181) * ramp(z, 192, 209) * ramp(z, 272, 259) * ramp(a, 56, 43)
        m *= ramp(np.hypot((a - 19.7) / 9.5, (z - 236) / 6.8), 0.94, 1.40)
        m *= 1 - ramp(a, 14, 8) * ramp(z, 224, 218)
        m *= ramp(sample.mean(1), 72, 145)
        m *= ramp(margin, -0.35, -0.015)
        prev = atlas[v, u].astype(float)
        # Keep the asymmetric charcoal crown from the multi-view atlas.
        m *= ramp(prev.mean(1), 76, 141) * 0.87
        white = ramp(a, 11, 5) * ramp(z, 262, 246) * ramp(z, 204, 224) * ramp(y, -161, -183)
        col = prev + (sample - prev) * m[:, None]
        col += white[:, None] * np.maximum(0, [227, 234, 239] - col) * 0.77
        # The dark, split crown and warmer apricot temples show up in IMG_5805.
        crown = ramp(z, 249, 266) * ramp(y, -135, -166) * ramp(a, 31, 22)
        pigment = np.exp(-(((x + 19 - 0.48 * (z - 260)) / 5) ** 2)) + np.exp(
            -(((x - 12 + 0.28 * (z - 261)) / 4.4) ** 2)
        )
        col -= (crown * pigment)[:, None] * np.maximum(0, col - [60, 62, 66]) * 0.71
        temple = (
            ramp(a, 9, 19)
            * ramp(y, -149, -172)
            * ramp(z, 225, 242)
            * ramp(z, 276, 264)
            * ramp(col.mean(1), 100, 176)
        )
        col += temple[:, None] * [-20, -12, 3]
        atlas[v, u] = np.clip(col, 0, 255)
    (OUT / 'textures').mkdir(exist_ok=True)
    cv2.imwrite(str(OUT / 'textures/head.png'), atlas)
    coat(mesh)


if __name__ == '__main__':
    paint()
