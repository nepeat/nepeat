"""Dump the rest mesh for head_solid.py:  env/blender emma3d/asset/rest_parts.py -- OUT.npz [y_cut leg_z]
V, F (triangles, canonical metres), part per triangle, and the region the graft replaces: the old head island plus the
body faces connected to it that lie in front of y_cut above the leg tops (region_poly: polygon ids; inR per triangle).
"""
import bpy
import numpy as np

from emma3d.asset import bl, frame

a = bl.args()
y_cut, leg_z = (float(a[1]), float(a[2])) if len(a) > 2 else (-0.10, 0.065)
v1 = frame.ASSET / 'emma_rest_v1.blend'      # the graft always starts from the ungrafted rest mesh
bpy.ops.wm.open_mainfile(filepath=str(v1 if v1.exists() else frame.ASSET / 'emma_rest.blend'))
ob = bpy.data.objects['emma_rest']
me = ob.data
part = np.empty(len(me.polygons), np.int32); me.attributes['part'].data.foreach_get('value', part)
cen = np.array([p.center[:] for p in me.polygons])
ok = (part == 1) | ((part == 0) & (cen[:, 1] < y_cut) & (cen[:, 2] > leg_z))
ef = {}
for p in me.polygons:
    for k in p.edge_keys:
        ef.setdefault(k, []).append(p.index)
adj = [[] for _ in me.polygons]
for fs in ef.values():
    if len(fs) == 2:
        adj[fs[0]].append(fs[1]); adj[fs[1]].append(fs[0])
reg = np.zeros(len(me.polygons), bool)
stack = list(np.flatnonzero(part == 1))
reg[stack] = True
while stack:
    f = stack.pop()
    for g in adj[f]:
        if ok[g] and not reg[g]:
            reg[g] = True; stack.append(g)
me.calc_loop_triangles()
T = np.empty(len(me.loop_triangles) * 3, np.int64); me.loop_triangles.foreach_get('vertices', T)
P = np.empty(len(me.loop_triangles), np.int64); me.loop_triangles.foreach_get('polygon_index', P)
np.savez(a[0], V=bl.verts(ob), F=T.reshape(-1, 3), part=part[P], inR=reg[P], region_poly=np.flatnonzero(reg),
         y_cut=y_cut, leg_z=leg_z)
print('graft region', int(reg.sum()), 'faces')
