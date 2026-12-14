"""review_sheets.py set_dir prefix out_dir : contact sheets per view bin and per posture from set_dir/index.jsonl"""
import sys, json, os
sys.path.insert(0, '/home/erin/nepeat/aislop/emma3d/curate')
from sheet import sheet
sd, pre, od = sys.argv[1], sys.argv[2], sys.argv[3]
os.makedirs(od, exist_ok=True)
rows = [json.loads(l) for l in open(sd+'/index.jsonl')]
VA = {'front':'F','front-left':'FL','left':'L','rear-left':'RL','rear':'R','rear-right':'RR','right':'Rt','front-right':'FR'}
def lab(r, key):
    s = r['posture'] if key == 'view' else VA.get(r['view'], r['view'])
    return f"{rows.index(r)} {s[:14]}{' C' if r.get('clipped_by_frame_edge') else ''}"
for key in ('view', 'posture'):
    vals = sorted(set(r[key] for r in rows))
    for v in vals:
        rs = [r for r in rows if r[key] == v]
        for p in range(0, len(rs), 64):
            chunk = rs[p:p+64]
            name = f"{od}/{pre}_{key}_{v.replace(' ','-')}" + (f"_p{p//64+1}" if len(rs) > 64 else '') + '.jpg'
            sheet([(sd+'/'+r['cutout'], lab(r, key)) for r in chunk], name, 8, 200, title=f"{pre} {key}={v}  ({len(rs)} images, page {p//64+1})", bg=(70,70,80))
print('ok')
