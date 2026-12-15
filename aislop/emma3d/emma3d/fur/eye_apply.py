"""Re-apply a groom json's eye shader to an existing fur .blend (no regroom) and save it under a new name.

  env/blender emma3d/fur/eye_apply.py -- --blend IN.blend --params emma3d/fur/groom_v49.json --out OUT.blend
"""
import json
from pathlib import Path

import bpy

from emma3d.fur import groom_render as gr


def main():
    a = gr.args()
    P = json.loads(Path(a['params']).read_text())['eye_shader']
    bpy.ops.wm.open_mainfile(filepath=str(Path(a['blend']).resolve()))
    done = []
    for o in [o for o in bpy.data.objects if o.name.lower().startswith('eye')]:
        for m in o.data.materials:
            if m is None or m.name in done or not m.node_tree:
                continue
            img = next((nd.image for nd in m.node_tree.nodes if nd.type == 'TEX_IMAGE' and nd.image), None)
            if img is None:
                continue
            gr.eye_shader(m, img, **{k: v for k, v in P.items() if not k.startswith('_')})
            done.append(m.name); print('eye shader', o.name, m.name, img.name, flush=True)
    assert len(done) == 2, done
    bpy.ops.wm.save_as_mainfile(filepath=str(Path(a['out']).resolve()))
    print('saved', a['out'], flush=True)


if __name__ == '__main__':
    main()
