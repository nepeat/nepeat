"""Standing neutral, scapular glide and staggered paw placements for Emma."""

from math import cos, hypot, pi, radians, sin

import bpy
from mathutils import Matrix, Vector

from emma3d.asset import bl, tail_v6
from emma3d.asset.footfalls_v7 import BEATS, PERIOD, STRIDE
from emma3d.asset.gait_v5 import SIDES, chain, joints, offset, segment, set_action, turn

SPINE = {
    'pelvis': (0, 127, 209),
    'spine_01': (0, 83, 216),
    'spine_02': (0, 43, 216),
    'spine_03': (0, 5, 214),
    'spine_04': (0, -37, 218),
    'chest': (0, -89, 213),
}
NECK = (0, -125, 234)
HEAD = (0, -167, 258)


def skeleton(arm):
    # All mesh and hair coordinates have already been converted to the stand.
    arm.animation_data_clear()
    for act in list(bpy.data.actions):
        bpy.data.actions.remove(act)
    for b in arm.pose.bones:
        b.matrix_basis = Matrix.Identity(4)
    bl.activate(arm)
    bpy.ops.object.mode_set(mode='EDIT')
    bones = arm.data.edit_bones
    for b in bones:
        b.use_connect = False

    def place(n, a, b, parent):
        bone = bones.get(n) or bones.new(n)
        bone.head = Vector(a) * 0.001
        bone.tail = Vector(b) * 0.001
        bone.roll = 0
        bone.parent = bones[parent] if parent else None

    place('root', (0, 0, 0), (0, 0, 40), None)
    parent = 'root'
    line = {**SPINE, 'neck': NECK, 'head': HEAD}
    for (n, a), b in zip(line.items(), [*list(line.values())[1:], (0, -223, 264)]):
        place(n, a, b, parent)
        parent = n
    place('jaw', (0, -180, 244), (0, -228, 236), 'head')
    for side, s in SIDES:
        place('ear.' + side, (35 * s, -181, 290), (49 * s, -175, 329), 'head')
        for front in (True, False):
            pts = joints(front, s, True)
            parent = 'pelvis'
            if front:
                parent = 'blade.' + side
                place(parent, (37 * s, -75, 252), pts[0], 'chest')
            for n, a, b in zip(chain(front, side), pts, pts[1:] + [pts[-1] + Vector((0, -28, -8))]):
                place(n, a, b, parent)
                parent = n
    parent = 'pelvis'
    for i, (a, b) in enumerate(zip(tail_v6.CENTRES, tail_v6.CENTRES[1:]), 1):
        n = f'tail_{i:02d}'
        place(n, a, b, parent)
        parent = n
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.context.view_layer.update()


def contact(front, s):
    return BEATS[('fore' if front else 'hind') + ('.L' if s > 0 else '.R')]


def footpath(frame, front, s):
    """Hind follows the ipsilateral fore print. Toe peels up early and uncurls before landing."""
    onset, duration = contact(front, s)
    age = (frame - onset) % PERIOD
    u = max(0, (age - duration) / (PERIOD - duration))
    # Asymmetric swing with no velocity discontinuity across toe-off or landing.
    bell = sin(pi * u) ** 2
    advance = u * u * (3 - 2 * u) + (0.92 if front else 0.32) * u * u * (1 - u) ** 2
    y = -229 + STRIDE * (age / PERIOD - advance)
    if not front:
        lag = (onset - contact(True, s)[0]) % PERIOD
        y += STRIDE * lag / PERIOD - 3
    x = s * ((22 if front else 26) + (2 if front else 8) * bell)
    lift = bell * ((42 if front else 35) + (10 if front else 14) * cos(pi * u))
    pitch = bell * ((24 if front else 17) + (25 if front else 22) * cos(pi * u))
    return Vector((x, y, 15 + lift)), pitch, age / PERIOD


def leg(frame, front, s, torso):
    a, b, c, d = joints(front, s, True)
    foot, flex, phase = footpath(frame, front, s)
    paw = turn(d, flex, shift=foot - d)
    # Orient the short metacarpus and long metatarsus independently.
    mid = -125 if front else 133
    reach = foot.y - mid
    angle = (0.24 * reach + flex * 1.38) if front else (0.31 * reach - 0.47 * flex)
    end = foot + Matrix.Rotation(radians(angle), 3, 'X') @ (c - d)
    origin = torso @ (a * 0.001) * 1000
    w = phase * 2 * pi
    if front:
        # Slide down the ribs on reach, roll up over the supporting elbow.
        origin.y = -111 - 36 * cos(w - 0.50)
        origin.z += -8 + 5 * sin(w - 0.16)
    else:
        origin.y = 130 - 15 * cos(w - 0.66)
        origin.z -= 3
    # Soft reach limit avoids an elbow snap while preserving both bone lengths.
    u = end - origin
    l1, l2 = (b - a).length, (c - b).length
    limit = l1 + l2 - 1.6
    excess = u.length - limit
    origin += u.normalized() * (excess + hypot(excess, 6)) / 2
    u = end - origin
    length = u.length
    u.normalize()
    along = (l1 * l1 + length * length - l2 * l2) / (2 * length)
    pole = Vector((0, 1 if front else -1, 0))
    pole = (pole - u * pole.dot(u)).normalized()
    knee = origin + u * along + pole * max(0, l1 * l1 - along * along) ** 0.5
    chainm = [segment(a, b, origin, knee), segment(b, c, knee, end), segment(c, d, end, foot), paw]
    blade = turn(a, pitch=(origin.y - a.y) * 0.39, shift=origin - a)
    return chainm, blade


def motion(frame, clip, count):
    walking = clip in ('walk', 'stride', 'crossing')
    cycles = count // PERIOD if walking else 1
    t = frame * cycles / count
    w = 2 * pi * t
    slow = w / cycles
    m = {}
    # The body follows the supporting side. Peak height is at mid-support.
    front = -7.4 * cos(w - 1.65)
    hind = -6.8 * cos(w - 0.27)
    for n, pivot in SPINE.items():
        u = (127 - pivot[1]) / 216
        if walking:
            lift = (1 - u) * (4.8 * cos(2 * w - 0.42) - 5) + u * (5.5 * cos(2 * w - 3.4) - 7)
            x = hind * (1 - u) + front * u + 2.8 * sin(pi * u) * sin(w - 0.18)
            roll = (1 - u) * 5.4 * cos(w - 0.20) + u * 5.7 * cos(w - 1.9)
            yaw = 4.8 * cos(w + 0.24) * (1 - u) - 4.1 * cos(w - 0.46) * u
            m[n] = turn(pivot, yaw=yaw, roll=roll, shift=(x, -2.6 * u * cos(2 * w - 0.5), lift))
        else:
            m[n] = turn(pivot, roll=0.9 * sin(w), shift=(2.4 * sin(w), 0, (1.4 + u) * sin(2 * w)))
    if walking:
        yaw = -3 + 7 * sin(slow - 0.5)
        pitch = 6.4 + 3.7 * cos(slow + 0.6) + 2.1 * cos(2 * w - 1.2)
        roll = 1.7 * cos(w - 1.6) + 1.8 * sin(slow + 0.4)
        shift = (front * 0.59, -18 + 3.7 * cos(2 * w - 0.8), -30 + 3.1 * cos(2 * w - 2.45) + 6 * cos(slow - 1.6))
    else:
        yaw = -19 - 19 * cos(w - 0.32) + 4 * sin(2 * w)
        pitch = -4.5 + 3.5 * sin(w - 0.3) + 1.6 * sin(2 * w)
        roll = 3 + 3 * cos(w + 1.5)
        shift = (-5 - 6 * cos(w), 3 + 2 * cos(w), 3 + 3.6 * sin(2 * w + 0.25))
    m['neck'] = turn(NECK, pitch * 0.55, yaw * 0.34, roll * 0.4, shift=Vector(shift) * 0.49)
    m['jaw'] = m['head'] = turn(HEAD, pitch, yaw, roll, shift)
    for side, s in SIDES:
        # Delayed swivels are local to each pinna.
        swivel = (0.5 + 0.5 * cos(slow - 1.8 * s)) ** 12
        m['ear.' + side] = m['head'] @ turn((35 * s, -181, 290), 3 * swivel, s * (14 * swivel + 3 * sin(slow)))
        if walking:
            for front_leg in (True, False):
                vals, blade = leg(frame, front_leg, s, m['chest' if front_leg else 'pelvis'])
                m.update(zip(chain(front_leg, side), vals))
                if front_leg:
                    m['blade.' + side] = blade
    tail_v6.follow(m, t, walking, -hind if walking else -2.4 * sin(w), cycles, low=walking)
    if clip in ('stride', 'crossing'):
        root = offset((0, -STRIDE * t, 0))
        m = {n: root @ value for n, value in m.items()}
        m['root'] = root
    return m


def bake(arm):
    pb = arm.pose.bones
    bind = {b.name: b.bone.matrix_local.copy() for b in pb}
    for name, count in [('stand', 0), ('idle', 150), ('walk', 54), ('stride', 27), ('crossing', 54)]:
        act = bpy.data.actions.new(name)
        act.use_fake_user = True
        arm.animation_data_create().action = act
        prev = {}
        for i in range(count + 1):
            delta = motion(i, name, count) if count else {}
            target = {n: delta.get(n, Matrix.Identity(4)) @ rest for n, rest in bind.items()}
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
    set_action(arm, bpy.data.actions['idle'])
