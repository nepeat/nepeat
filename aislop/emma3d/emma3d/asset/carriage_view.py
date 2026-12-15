"""Render the bare skinned model from a calibrated food-camera view (Blender), placed by a sighting's registration, for
head-carriage overlays: the rest body is the registered walk asset, so only the neck / head differ by pose.

  env/blender emma3d/asset/carriage_view.py -- --blend B --cam CAM.json --reg 'x,y,dz,yaw,pitch,roll' --out DIR
      [--poses rest,stand] [--extra NAME[@base]:bone=x,y,z;...] [--crop x0,y0,x1,y1]
Writes DIR/<pose>.png (RGBA, the crop of the full 2560x1440 pinhole frame of CAM.json).
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import bpy
import numpy as np
from mathutils import Matrix

from emma3d.asset import bl, frame
from emma3d.asset.neck_review import set_pose


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--blend', required=True); ap.add_argument('--cam', default=None); ap.add_argument('--reg', default=None)
    ap.add_argument('--out', required=True); ap.add_argument('--poses', default='rest')
    ap.add_argument('--extra', action='append', default=[]); ap.add_argument('--crop', default=None)
    ap.add_argument('--shade', default='geo', choices=['geo', 'tex'])
    ap.add_argument('--orbit', default=None, help='az,el,dist,tx,ty,tz,lens_mm,W,H: a look-at camera in the canonical frame '
                    '(az 0 = from the front, +90 = from her left), no registration (--cam / --reg ignored)')
    ap.add_argument('--lm', default=None, help='JSON {name: vertex id} of head landmarks to project (nose_tip, chin, ...)')
    a = ap.parse_args(bl.args())
    bpy.ops.wm.open_mainfile(filepath=a.blend)
    arm, body = bpy.data.objects['Emma_skin'], bpy.data.objects['emma_rest']
    for m in body.modifiers:
        if m.type != 'ARMATURE':
            m.show_render = m.show_viewport = False
    for o in bpy.data.objects:
        if o.type == 'CURVES' or o.name in ('floor',) or o.type == 'LIGHT':
            o.hide_render = True
    if a.orbit:
        az, el, dist, tx, ty, tz, lens, W, H = [float(x) for x in a.orbit.split(',')]
        W, H = int(W), int(H)
        tgt = np.array([tx, ty, tz])
        az_, el_ = np.radians(az), np.radians(el)
        eye = tgt + dist * np.array([np.sin(az_) * np.cos(el_), -np.cos(az_) * np.cos(el_), np.sin(el_)])
        f = tgt - eye; f /= np.linalg.norm(f)
        r = np.cross(f, [0, 0, 1.0]); r /= np.linalg.norm(r); u = np.cross(r, f)
        Rc = np.stack([r, -u, f])                       # OpenCV camera: x right, y down, z forward
        Vw = np.eye(4); Vw[:3, :3] = Rc; Vw[:3, 3] = -Rc @ eye
        fx = lens / 36 * W
        K = np.array([[fx, 0, W / 2], [0, fx, H / 2], [0, 0, 1]])
    else:
        M = frame.world_from_canon([float(x) for x in a.reg.split(',')])
        arm.matrix_world = bl.mat(M)
        C = json.loads(Path(a.cam).read_text())
        K = np.array(C['K']); W, H = C['W'], C['H']
        Vw = np.eye(4); Vw[:3, :3] = np.array(C['R']); Vw[:3, 3] = np.array(C['t'])
    sc = bpy.context.scene
    cam = bpy.data.objects.get('cam') or bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    if cam.name not in sc.collection.all_objects:
        sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.type = 'PERSP'; cam.data.sensor_fit = 'HORIZONTAL'; cam.data.sensor_width = 36
    cam.data.lens = K[0, 0] / W * 36; cam.data.clip_start = 0.01; cam.data.clip_end = 100
    cam.data.shift_x = (W / 2 - K[0, 2]) / W; cam.data.shift_y = (K[1, 2] - H / 2) / W
    cam.matrix_world = Matrix(np.linalg.inv(Vw).tolist()) @ Matrix(np.diag([1, -1, -1, 1]).tolist())
    sc.render.resolution_x, sc.render.resolution_y = W, H
    if a.crop:
        x0, y0, x1, y1 = map(int, a.crop.split(','))
        sc.render.use_border = True; sc.render.use_crop_to_border = True
        sc.render.border_min_x, sc.render.border_max_x = x0 / W, x1 / W
        sc.render.border_min_y, sc.render.border_max_y = 1 - y1 / H, 1 - y0 / H
    sc.render.engine = 'BLENDER_WORKBENCH'
    sh = sc.display.shading
    sh.light = 'STUDIO'; sh.show_cavity = True; sh.color_type = 'SINGLE' if a.shade == 'geo' else 'TEXTURE'
    sh.single_color = (0.75, 0.73, 0.70)
    sc.render.film_transparent = True
    sc.view_settings.view_transform = 'Standard'
    extra = {}
    for e in a.extra:
        k, spec = e.split(':', 1)
        base = None
        if '@' in k:
            k, base = k.split('@')
        extra[k] = (base, {b: [float(x) for x in v.split(',')] for b, v in (p.split('=') for p in spec.split(';') if p)})
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    lm = json.loads(Path(a.lm).read_text()) if a.lm else {}
    eyes = [o for o in bpy.data.objects if o.name.startswith('eye_')]
    proj = {}
    for p in [p for p in a.poses.split(',') if p] + list(extra):
        set_pose(arm, p, extra)
        sc.render.filepath = str(out / f'{p}.png'); bpy.ops.render.render(write_still=True)
        # landmarks in pixels of the rendered image: eyes, head landmarks, the withers (highest back point over the
        # shoulders), all through the same camera
        dg = bpy.context.evaluated_depsgraph_get(); ev = body.evaluated_get(dg); me = ev.to_mesh()
        P = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', P); P = P.reshape(-1, 3); ev.to_mesh_clear()
        mw = np.array(body.matrix_world); P = P @ mw[:3, :3].T + mw[:3, 3]
        V0 = bl.verts(body)
        ws = np.flatnonzero((np.abs(V0[:, 0]) < 0.025) & (V0[:, 1] > -0.07) & (V0[:, 1] < -0.02))
        pts = {k: P[int(v)] for k, v in lm.items()}
        pts['withers'] = P[ws[np.argmax(P[ws, 2])]]
        for o in eyes:
            pts[o.name] = np.array(o.matrix_world.translation)
        q = {}
        for k, X in pts.items():
            c = Vw[:3, :3] @ X + Vw[:3, 3]; u = K @ c
            x, y = u[0] / u[2], u[1] / u[2]
            if a.crop:
                x, y = x - x0, y - y0
            q[k] = [round(float(x), 1), round(float(y), 1)]
        proj[p] = q
    (out / 'landmarks_px.json').write_text(json.dumps(proj, indent=1))


if __name__ == '__main__':
    main()
