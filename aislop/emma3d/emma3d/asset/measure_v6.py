"""Compare the packed v5 and v6 shapes, independently of the comparison camera."""

import json

import bpy
import numpy as np

from emma3d.asset.frame import ROOT
from emma3d.asset.stance_v49b import posed, set_action

OUT = ROOT / 'data/out'


def strand_length(curves):
    """Median arc length in the rest groom in mm, counting each hair once."""
    xyz = np.empty((len(curves.points), 3), 'f')
    curves.attributes['position'].data.foreach_get('vector', xyz.ravel())
    paths = xyz.reshape(len(curves.curves), -1, 3)
    lengths = np.linalg.norm(np.diff(paths, axis=1), axis=2).sum(axis=1)
    return round(float(np.median(lengths) * 1000), 2)


def section(ob, axis, center, radius):
    """Outer lateral span of a cross section in the stand pose, in mm."""
    xyz = posed(ob) * 1000
    section = xyz[abs(xyz[:, axis] - center) < radius]
    return round(float(np.ptp(section[:, 0])), 2)


def measure(version):
    path = OUT / f'asset_{version}/final/emma_{version}.blend'
    bpy.ops.wm.open_mainfile(filepath=str(path))
    scene = bpy.context.scene
    arm = bpy.data.objects['Emma_skin']
    assert arm.animation_data.action.name == 'idle'
    assert scene.render.fps == 30
    for ob in bpy.data.objects:
        if ob.type == 'CURVES':
            for modifier in ob.modifiers:
                modifier.show_viewport = False
    set_action(arm, bpy.data.actions['stand'])
    coat = {
        layer: strand_length(bpy.data.objects['fur_' + layer].data)
        for layer in ('coat', 'ruff', 'tail', 'fore.L', 'fore.R', 'hind.L', 'hind.R')
    }
    body = bpy.data.objects['emma_rest']
    widths = {f'body_y{y}': section(body, 1, y, 6) for y in (-35, 20, 40, 90)}
    for side in ('L', 'R'):
        fore = bpy.data.objects['fore.' + side]
        widths['wrist.' + side] = section(fore, 2, 45, 3)
        widths['hock.' + side] = section(bpy.data.objects['hind.' + side], 2, 67, 3)
        widths['paw.' + side] = section(fore, 2, 8, 3)
    return {'median_strand_mm': coat, 'mesh_width_mm': widths}


def main():
    report = {v: measure(v) for v in ['v5', 'v6']}
    for metric, old in report['v5'].items():
        for name, value in old.items():
            new = report['v6'][metric][name]
            assert 0 < new < value, (metric, name, value, new)
    result = json.dumps(report, indent=2)
    (OUT / 'asset_v6/measurements.json').write_text(result + '\n')
    print(result)


if __name__ == '__main__':
    main()
