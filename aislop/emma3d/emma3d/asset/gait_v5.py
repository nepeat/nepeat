"""Emma's weight shifts and floor contacts, relative to the v4 stand. All distances here are mm."""

from math import cos, pi, radians, sin

import bpy
from mathutils import Matrix, Vector

from emma3d.asset import tail_v6
from emma3d.asset.stance_v49b import set_action

# Front Entry f8391782: near fore contacts ~4.5 and 5.4 s, ~0.55 s on floor.
# Tapo ec54abf5 f120, 125, 128, 133, 137: RF, LH, LF, RH, RF (20 fps).
PERIOD = 27
STRIDE = 300
STANCE = 0.61
LAG = 0.20
SIDES = [('L', 1), ('R', -1)]


def offset(p):
    return Matrix.Translation(Vector(p) * 0.001)


def turn(center, pitch=0, yaw=0, roll=0, shift=(0, 0, 0)):
    r = Matrix.Rotation(radians(yaw), 4, 'Z') @ Matrix.Rotation(radians(pitch), 4, 'X')
    r @= Matrix.Rotation(radians(roll), 4, 'Y')
    return offset(Vector(center) + Vector(shift)) @ r @ offset(-Vector(center))


def chain(front, side):
    return [
        f'{b}.{side}'
        for b in (['shoulder', 'elbow', 'wrist', 'front_paw'] if front else ['hip', 'knee', 'hock', 'hind_paw'])
    ]


def joints(front, s, v6=False):
    if front:
        points = [(44, -104, 181), (38, -74, 117), (34, -97, 46), (33, -106, 16)]
    else:
        points = [(38, 129, 196), (42, 81, 119), (39, 146, 58), (36, 117, 15)]
    if v6:
        if front:
            points = [(38, -104, 183), (34, -74, 116), (31, -99, 45), (30, -105, 15)]
        else:
            points = [(36, 129, 196), (39, 81, 121), (36, 141, 68), (33, 116, 15)]
    return [Vector((s * x, y + (-6 * s if front else 6 * s), z)) for x, y, z in points]


def step(t):
    """Linear support in body coordinates, C1 return with a folded wrist and a late reach."""
    if t <= STANCE:
        return STRIDE * (t - 0.5 * STANCE), 0, 0
    u = (t - STANCE) / (1 - STANCE)
    y = STRIDE * (t - 0.5 * STANCE - u * u * (3 - 2 * u))
    h = sin(pi * u) ** 2
    return y, 38 * h, (29 + 22 * cos(pi * u)) * h


def segment(a, b, c, d):
    rot = (b - a).rotation_difference(d - c).to_matrix().to_4x4()
    return offset(c) @ rot @ offset(-a)


def limb(front, s, phase, sway, bob, v6=False):
    a, b, c, d = joints(front, s, v6)
    y, lift, flex = step(phase)
    # The shoulders slide along the ribcage. The pelvis moves less.
    dy = (0.35 if front else 0.18) * y
    root = a + Vector((sway, dy, bob - (2 if front else 6)))
    foot = d + Vector((-s * (8 if front else 10), y, lift))
    if v6:
        # Tuck the rear paw slightly earlier and carry it outside the forepaw.
        u = max(0, (phase - STANCE) / (1 - STANCE))
        lift *= 1 + (0.08 if front else 0.14) * cos(pi * u)
        flex *= 0.94 if front else 0.72
        foot.x = s * ((23 if front else 27) + (2 if front else 5) * sin(pi * u) ** 2)
        foot.z = d.z + lift
    paw = turn(d, flex, shift=foot - d)
    angle = (-y * (0.12 if front else 0.27)) + (0.92 if front else 0.20) * flex
    if v6:
        # During swing the wrist leads the hanging toes, then straightens at reach.
        angle = (-y * (0.19 if front else 0.29)) + (-0.92 if front else 0.24) * flex
    lower = Matrix.Rotation(radians(-angle), 3, 'X') @ (c - d)
    end = foot + lower
    # Two bone IK in the sagittal plane. At full reach the scapula drops to keep the pad planted.
    u = end - root
    l1, l2 = (a - b).length, (b - c).length
    limit = 0.995 * (l1 + l2)
    if u.length > limit:
        root = end - u.normalized() * limit
        u = end - root
    length = u.length
    u.normalize()
    along = (l1 * l1 + length * length - l2 * l2) / (2 * length)
    pole = Vector((0, 1 if front else -1, 0))
    pole = (pole - u * pole.dot(u)).normalized()
    knee = root + u * along + pole * max(0, l1 * l1 - along * along) ** 0.5
    return [segment(a, b, root, knee), segment(b, c, knee, end), segment(c, d, end, foot), paw]


def motion(t, walking, travel=False, v6=False, cycles=1):
    w = 2 * pi * t
    breath = sin(2 * w)
    swing = sin(w - 0.4)
    sway = 6 * swing if walking else 1.9 * sin(w)
    rise = -3 * cos(2 * w - 0.4) if walking else 1.65 * breath
    m = {}
    for i, n in enumerate(['pelvis', 'spine_01', 'spine_02', 'spine_03', 'spine_04', 'chest', 'neck', 'head']):
        u = i / 7
        bend = (2 * u - 1) * sway
        m[n] = turn(
            (0, 125 - 240 * u, 192),
            yaw=(2 * u - 1) * swing * (3 if walking else 0.65),
            shift=(bend, 0, rise * u - (6 if walking else 0)),
        )
    # At rest, tip her nose down and track a sound. While walking the head counteracts the shoulders.
    nod = 19 + 1.7 * sin(2 * w + 0.4) if walking else 12 + 2.5 * sin(2 * w)
    glance = -6 - 2.5 * sin(w) if walking else -13 + 10 * sin(w - 0.35) + 3 * sin(2 * w)
    for n, f in [('neck', 0.4), ('head', 1), ('ear.L', 1), ('ear.R', 1), ('jaw', 1)]:
        m[n] = turn(
            (5, -105, 227),
            nod * f,
            glance * f,
            (4 + 2 * cos(w)) * f,
            shift=(sway * 0.6, 6 * f, (rise * 0.55 - (11 if walking else 3)) * f),
        )
    for side, s in SIDES:
        for front in (True, False):
            phase = (t + (0.5 if s < 0 else 0) + (0 if front else LAG)) % 1
            vals = (
                limb(front, s, phase, sway if front else -sway, rise, v6) if walking else [Matrix.Identity(4)] * 4
            )
            m.update(zip(chain(front, side), vals))
    if v6:
        tail_v6.follow(m, t, walking, sway, cycles)
    else:
        # Successive rotations about the joints preserve arc length. The tip follows the hips with a delay.
        T = offset((-sway, 0, -6 if walking else 0))
        centers = [
            (0, 151, 194),
            (0, 177, 157),
            (0, 188, 134),
            (0, 209, 106),
            (0, 234, 84),
            (8, 269, 80),
            (11, 281, 87),
        ]
        for i, center in enumerate(centers):
            flutter = sin((2 if walking else 1) * w - 0.48 * i)
            pitch = [12, 0, -4, -8, -14, -13, -6][i] + flutter * (1.8 if walking else 3.2)
            T = T @ turn(center, pitch, 2 + sin(w - 0.4 * i) * (3.7 if walking else 5))
            m[f'tail_{i + 1:02d}'] = T.copy()
    if travel:
        m['root'] = offset((0, -STRIDE * t, 0))
        for n in m.keys() - {'root'}:
            m[n] = m['root'] @ m[n]
    return m


def author(arm, v6=False):
    """Bake relative joint transforms, avoiding a full groom evaluation on each key."""
    set_action(arm, bpy.data.actions['stand'])
    pb = arm.pose.bones
    base = {b.name: b.matrix.copy() for b in pb}
    bind = {b.name: b.bone.matrix_local.copy() for b in pb}
    for name, count in [('idle', 150), ('walk', PERIOD), ('stride', PERIOD)]:
        cycles = 3 if v6 and name == 'walk' else 1
        count *= cycles
        action = bpy.data.actions.new(name)
        action.use_fake_user = True
        arm.animation_data.action = action
        prev = {}
        for i in range(count + 1):
            transforms = motion(i * cycles / count, name != 'idle', name == 'stride', v6, cycles)
            target = {n: transforms.get(n, Matrix.Identity(4)) @ base[n] for n in base}
            for b in pb:
                n = b.name
                local = bind[n].inverted()
                if b.parent:
                    p = b.parent.name
                    local = local @ bind[p] @ target[p].inverted()
                basis = local @ target[n]
                q = basis.to_quaternion()
                if n in prev and q.dot(prev[n]) < 0:
                    q.negate()
                prev[n] = q
                b.rotation_mode = 'QUATERNION'
                b.rotation_quaternion = q
                b.location = basis.translation
                for key in ('location', 'rotation_quaternion'):
                    b.keyframe_insert(key, frame=i, group=n)
        print('authored', name, action.frame_range[:])
    set_action(arm, bpy.data.actions['idle'])
    sc = bpy.context.scene
    sc.frame_start, sc.frame_end = 0, 149
    return base


def validate(arm, legs):
    """Check pad height, slip relative to the floor, and loop closure in millimetres."""
    import numpy as np

    from emma3d.asset.stance_v49b import posed

    sc = bpy.context.scene
    assert {ob.name for ob in legs} == {'fore.L', 'fore.R', 'hind.L', 'hind.R'}
    report = {}
    for name in ('walk', 'stride'):
        set_action(arm, bpy.data.actions[name])
        count = int(bpy.data.actions[name].frame_range[1])
        assert count in (PERIOD, 3 * PERIOD)
        distance = STRIDE * count / PERIOD
        data = {ob.name: [] for ob in legs}
        for frame in range(count + 1):
            sc.frame_set(frame)
            for ob in legs:
                data[ob.name].append(posed(ob)[:64] * 1000)
        metrics = {}
        for n, samples in data.items():
            contacts = []
            p = np.array(samples)
            # Move the treadmill into the same world frame as the travelling clip.
            world = p.copy()
            if name == 'walk':
                world[:, :, 1] -= np.linspace(0, distance, count + 1)[:, None]
            dz = p[:, :, 2].min(axis=1)
            for i in range(count):
                u = (
                    i % PERIOD / PERIOD + (0.5 if n.endswith('.R') else 0) + (LAG if n.startswith('hind') else 0)
                ) % 1
                if u + 1 / PERIOD <= STANCE:
                    contacts.append(float(np.linalg.norm(world[i + 1] - world[i], axis=1).max()))
                    assert max(abs(dz[i]), abs(dz[i + 1])) < 0.1, (n, i, dz[i : i + 2])
            residual = world[-1] - world[0] + [0, distance, 0]
            metrics[n] = {
                'min_z': float(dz.min()),
                'lift': float(dz.max()),
                'travel': float(np.mean(p[0, :, 1] - p[-1, :, 1])),
                'loop_error': float(np.linalg.norm(residual, axis=1).max()),
                'max_contact_step': max(contacts),
            }
            assert dz.min() > -0.1 and dz.max() > 22, metrics[n]
            assert max(contacts) < 0.1 and metrics[n]['loop_error'] < 0.1, metrics[n]
        report[name] = metrics
    set_action(arm, bpy.data.actions['idle'])
    return report
