"""Forward kinematics for the seven tail bones. The plume follows a slower rhythm than the feet."""

import itertools
from math import cos, pi, radians, sin

from mathutils import Matrix, Vector

# Centreline in the v4 stand pose (mm). The rig's bone tails point across the tail.
CENTRES = [
    Vector(c)
    for c in [
        (-3, 151, 194),
        (-1, 177, 157),
        (-3, 188, 134),
        (-4, 209, 106),
        (0, 234, 84),
        (3, 256, 78),
        (11, 279, 87),
        (24, 310, 111),
    ]
]


def follow(poses, t, walking, sway, cycles, low=False):
    slow = 2 * pi * t / cycles
    stride = 2 * pi * t
    if not walking:
        slow += 1.22
    pivot = CENTRES[0] + Vector((-sway, 0, -6 if walking else 0))
    for i, (a, b) in enumerate(itertools.pairwise(CENTRES)):
        f = i / 6
        lag = slow - 1.35 * f
        # Let the hips lead, the middle follow and the tip curl back independently.
        sweep = (7 + 21 * f) * sin(lag + 0.35) + 8 * f * sin(2 * lag - 0.65)
        pitch = [-39, -52, -56, -45, -25, -5, 17][i] + (3 + 8 * f) * sin(lag - 0.45)
        if walking:
            sweep += (3 + 4 * f) * sin(stride - 2.4 * f)
            pitch += (1.1 + 3 * f) * sin(stride - 2.1 * f)
        else:
            sweep += 10 * sin(lag - 0.65)
        # Compact, periodic flicks travel along the last third of the tail.
        flick = (0.5 + 0.5 * cos(2 * slow - 2.4 * f - 0.8)) ** 5
        sweep += 23 * f**3 * flick
        pitch += f**2 * (24 * flick + 11 * sin(2 * lag + 0.1))
        if walking and cycles == 1:
            # The single root-motion stride loops in 0.9 s, keep it quiet.
            sweep *= 0.51
            pitch = 0.42 * pitch + 0.58 * [-39, -52, -56, -45, -25, -5, 17][i]
        if low:
            # A low trailing plume through the rug crossing. Keep the phase
            # delay and tip response, with less lateral throw at this speed.
            sweep = 0.49 * sweep + 3 * sin(stride - 2.2 * f)
            pitch = 0.41 * pitch + 0.59 * [-43, -48, -52, -44, -28, -10, 3][i]
        az, el = radians(sweep), radians(pitch)
        direction = Vector((sin(az) * cos(el), cos(az) * cos(el), sin(el)))
        delta = b - a
        rotation = delta.rotation_difference(direction).to_matrix().to_4x4()
        poses[f'tail_{i + 1:02d}'] = Matrix.Translation(pivot * 0.001) @ rotation @ Matrix.Translation(-a * 0.001)
        pivot += direction * delta.length
