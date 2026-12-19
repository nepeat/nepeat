"""Emma's shorter coat and leg profiles. Dimensions in mm in the v4 bind space, legs in stand space."""

import numpy as np

from emma3d.asset.face_v5 import ramp


def slim(p):
    """Tuck the belly up between the elbows and stifles. Keep the face landmarks fixed."""
    x, y, z = p.T.copy()
    torso = ramp(y, -137, -64) * ramp(y, 162, 118)
    waist = np.exp(-(((y - 30) / 58) ** 2))
    bib = ramp(y, -200, -132) * ramp(y, -48, -98) * ramp(z, 195, 146)
    p[:, 0] -= (x - 4) * ((0.078 + 0.058 * waist) * torso + 0.075 * bib)
    haunch = ramp(y, 40, 76) * ramp(y, 133, 119) * ramp(z, 128, 68)
    p[:, 1] += 5 * bib + 9 * haunch
    p[:, 2] += 12 * haunch
    p[:, 2] += 16 * ramp(z, 151, 93) * np.exp(-(((y - 54) / 32) ** 2)) * ramp(abs(x), 66, 34)
    p[:, 2] += (12 + 7 * waist) * torso * ramp(z, 190, 88) + 6 * bib
    # Round the terminal plume which tapers to a thin fan in the source.
    tail = ramp(y, 172, 219) * ramp(z, 51, 11)
    p[:, 2] += (z - 7) * tail * 0.33
    p[:, 0] += (x - 24) * tail * 0.25
    p[:, 2] -= (4 + 6 * ramp(y, 62, -20)) * torso * ramp(z, 205, 276)


def trim(points, layer):
    """Keep the coat dense at its roots while cutting back the long locks and wisps."""
    amounts = {'coat': 0.61, 'ruff': 0.72, 'tail': 0.89, 'legs': 0.54, 'face': 0.96, 'eartuft': 0.85}
    if layer not in amounts:
        return
    root = points[:, :1].copy()
    strands = points - root
    if layer == 'coat':
        # A little feathering trails her rump. Avoid long strands across the wrist.
        _, y, z = root[:, 0].T
        factor = amounts[layer] + 0.12 * ramp(y, 58, 99) + 0.26 * ramp(y, -60, -112) * ramp(z, 180, 126)
        strands *= factor[:, None, None]
    else:
        strands *= amounts[layer]
    points[:] = root + strands


# Narrow pasterns and compact, slightly flatter feet. Separate the rear ankle
# from the feathering on the thighs, with a forward slope from the hock to the pad.
PAW = [
    (0, 11.8, -26, 6, 0),
    (1, 14, -30, 9, 0),
    (4, 16, -32, 11, 0),
    (8, 16.8, -32, 12, 0),
    (12, 16.1, -30, 13, 0),
    (16, 15.2, -25, 14, 0),
    (20, 14.2, -19, 14.5, 0),
    (24, 13.1, -14, 15, 0),
    (28, 12.5, -10, 16, 0),
]
FORE = [
    (35, 12, -8, 17, 0),
    (44, 12.7, -7, 20, 0),
    (52, 12.3, -6, 20, 0),
    (67, 12.7, -5, 23, 1),
    (83, 13.6, -3, 28, 1.5),
    (102, 15, -1, 35, 2),
    (117, 16.8, -2, 39, 2),
    (126, 17.2, -6, 40, 2),
    (144, 17.8, -14, 37, 1),
    (162, 16, -15, 32, -3),
    (181, 10, -11, 23, -9),
    (198, 4, -5, 11, -12),
]
HIND = [
    (35, 12.1, -5, 20, 0),
    (46, 12, 1, 27, 0),
    (56, 12.8, 6, 33, 0.3),
    (66, 13.4, 8, 36, 0.5),
    (73, 14.2, 5, 36, 1),
    (85, 16.9, -8, 32, 1),
    (99, 19.1, -24, 24, 0),
    (115, 18.6, -39, 10, -1),
    (131, 16, -43, 2, -3),
    (152, 9, -37, -9, -6),
    (165, 5, -32, -12, -7),
]
