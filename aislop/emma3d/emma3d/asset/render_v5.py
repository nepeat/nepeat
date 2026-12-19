"""Render the packaged asset and verify its idle and floor contacts after reopening."""

import argparse
import json

import bpy

from emma3d.asset import bl, gait_v5
from emma3d.asset.refine_v5 import OUT, aim, gr


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--walk', action='store_true')
    ap.add_argument('--frames', type=int, nargs='+')
    ap.add_argument('--views', nargs='+', default=['face', 'hero', 'portrait', 'side', 'right', 'back'])
    ap.add_argument('--width', type=int, default=864)
    ap.add_argument('--spp', type=int, default=24)
    ap.add_argument('--raw', action='store_true')
    ap.add_argument('--v6', action='store_true')
    a = ap.parse_args(bl.args())
    version = 'v6' if a.v6 else 'v5'
    out = OUT.parent / f'asset_{version}'
    bpy.ops.wm.open_mainfile(filepath=str(out / f'final/emma_{version}.blend'))
    sc = bpy.context.scene
    arm = bpy.data.objects['Emma_skin']
    assert arm.animation_data.action.name == 'idle'
    assert all(im.packed_file for im in bpy.data.images if im.source == 'FILE' and im.users)
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
    checks = gait_v5.validate(arm, [ob for ob in bpy.data.objects if ob.name.startswith(('fore.', 'hind.'))])
    (out / 'contacts.json').write_text(json.dumps(checks, indent=1))
    gr.gpu()
    sc.cycles.samples = a.spp
    sc.cycles.use_denoising = not a.raw
    sc.render.resolution_x = a.width
    sc.render.resolution_y = int(a.width * 0.65) // 2 * 2 if a.walk else a.width
    if a.walk:
        (out / 'walk').mkdir(exist_ok=True)
        gait_v5.set_action(arm, bpy.data.actions['walk'])
        for i in a.frames or range(int(bpy.data.actions['walk'].frame_range[1])):
            sc.frame_set(i)
            gr.orbit(sc.camera, (0, 0.018, 0.155), 1.7, -76, 8, 78)
            gr.render(out / 'walk' / f'{i:03d}.png')
    else:
        for view in a.views:
            aim(sc.camera, arm, view)
            sc.render.resolution_y = int(a.width * 0.7) // 2 * 2 if view in ('side', 'right') else a.width
            gr.render(out / 'renders' / f'emma_{version}_{view}.png')


if __name__ == '__main__':
    main()
