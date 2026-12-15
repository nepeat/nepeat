"""Blender side of fc_refit: the furred model in a food-camera sighting's refit shape, rendered from that crop camera.

  env/blender emma3d/fur/fc_render.py -- --blend emma_fur_v49.blend --dir data/out/fur/groom2/fc49 --ids FID[,FID] [--spp 64]

DIR/<fid>.npz (fc_refit prep): posed vertices in the crop camera frame, K, W, H, the body's best rigid motion rest ->
posed (body_R, body_t) and the head's (head_R, head_t). The shape goes onto emma_rest as a shape key in the body-rigid
frame (posed brought back by the inverse body motion), so lights and floor stay in the canonical frame; the camera is
camera_from_canon = [body_R | body_t]; the eyes and corneas move with the head's motion. Hair and the sunk skin follow
emma_rest. Output DIR/fc_<fid>.png (transparent film).
"""
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from emma3d.fur import groom_render as gr    # noqa: E402


def main():
    a = gr.args()
    bpy.ops.wm.open_mainfile(filepath=a['blend'])
    gr.gpu()
    sc = bpy.context.scene
    sc.cycles.samples = int(a.get('spp', 64))
    for k in ('bounces', 'glossy_bounces', 'transmission_bounces', 'diffuse_bounces'):
        if k in a:
            setattr(sc.cycles, 'max_bounces' if k == 'bounces' else k, int(a[k]))
    sc.render.film_transparent = True
    body = bpy.data.objects['emma_rest']
    Mw = np.array(body.matrix_world); Mi = np.linalg.inv(Mw)
    if body.data.shape_keys is None:
        body.shape_key_add(name='Basis', from_mix=False)
    sk = body.shape_key_add(name='foodcam', from_mix=False); sk.value = 1.0
    eyes = {o.name: o.matrix_world.copy() for o in bpy.data.objects if o.name.startswith(('eye_', 'cornea_'))}
    cam = gr.camera()
    D = Path(a['dir'])
    for fid in a['ids'].split(','):
        z = np.load(D / f'{fid}.npz')
        Rb, tb = z['body_R'], z['body_t']
        Y = (z['posed'] - tb) @ Rb                      # Rb^T (X - tb): the shape in the body-rigid frame
        Yl = Y @ Mi[:3, :3].T + Mi[:3, 3]
        sk.data.foreach_set('co', Yl.astype(np.float32).ravel())
        Hm = np.eye(4); Hm[:3, :3] = Rb.T @ z['head_R']; Hm[:3, 3] = Rb.T @ (z['head_t'] - tb)
        for n, mw in eyes.items():
            o = bpy.data.objects[n]; o.matrix_world = Matrix(Hm.tolist()) @ mw
        body.data.update(); bpy.context.view_layer.update()
        for o in [o for o in bpy.data.objects if o.type == 'LIGHT' or o.name in ('backdrop', 'floor')]:
            bpy.data.objects.remove(o)
        bb = np.array([body.matrix_world @ Vector(c) for c in body.bound_box])
        t = ((bb.min(0) + bb.max(0)) / 2).tolist(); size = float((bb.max(0) - bb.min(0)).max())
        gr.soft_indoor(t, size, float(a.get('light_strength', 1.0)), neutral=True)
        M = np.eye(4); M[:3, :3] = Rb; M[:3, 3] = tb
        gr.opencv_camera(cam, M.tolist(), z['K'].tolist(), int(z['W']), int(z['H']))
        gr.render(D / f'fc_{fid}.png')


if __name__ == '__main__':
    main()
