"""Cache the v6 evaluated stand, including the full surface groom, before changing bind frames."""

import bpy
import numpy as np

from emma3d.asset import bl, frame
from emma3d.asset.stance_v49b import posed, set_action

OUT = frame.ROOT / 'data/out/asset_v7'
BASE = OUT.parent / 'asset_v6/final/emma_v6.blend'
CACHE = OUT / 'stand'


def open_stand():
    bpy.ops.wm.open_mainfile(filepath=str(BASE))
    arm, body = (bpy.data.objects[n] for n in ['Emma_skin', 'emma_rest'])
    for ob in bpy.data.objects:
        if ob.type == 'CURVES' and ob.modifiers:
            ob.modifiers[0].show_viewport = False
    set_action(arm, bpy.data.actions['stand'])
    return arm, body


def cache():
    CACHE.mkdir(parents=True, exist_ok=True)
    arm, body = open_stand()
    me = body.data
    uv = np.empty((len(me.loops), 2), 'f')
    me.uv_layers['UVMap'].data.foreach_get('uv', uv.ravel())
    idx = np.empty(len(uv), 'i')
    me.loops.foreach_get('vertex_index', idx)
    tri = np.array([t.loops[:] for t in me.loop_triangles])
    head = arm.pose.bones['head']
    np.savez(
        CACHE / 'mesh.npz',
        uv=uv,
        idx=idx,
        tri=tri,
        stand=posed(body) * 1000,
        bind=bl.verts(body) * 1000,
        head=np.array(head.matrix @ head.bone.matrix_local.inverted()),
    )
    for ob in bpy.data.objects:
        if ob.type != 'CURVES' or not ob.modifiers:
            continue
        if ob.name not in ('fur_fore.L', 'fur_fore.R', 'fur_hind.L', 'fur_hind.R', 'fur_legs', 'fur_whiskers'):
            continue
        mod = ob.modifiers[0]
        for n in mod.node_group.nodes:
            if n.type == 'DELETE_GEOMETRY':
                n.mute = True
        mod.show_viewport = True
        d = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        assert len(d.curves) == len(ob.data.curves)
        co = np.empty((len(d.curves), len(d.points) // len(d.curves), 3), 'f')
        d.attributes['position'].data.foreach_get('vector', co.ravel())
        assert np.isfinite(co).all()
        np.save(CACHE / f'{ob.name}.npy', co * 1000)
        print(ob.name, len(d.curves), flush=True)
        mod.show_viewport = False


if __name__ == '__main__':
    cache()
