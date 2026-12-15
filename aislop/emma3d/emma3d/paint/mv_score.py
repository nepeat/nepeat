"""Score head candidates (data/out/head2/candidates/<name>/head_mesh.glb + landmarks_rawframe.json) on the multi-view set.

  env/run base python -m emma3d.paint.mv_score prep            # normalise every candidate to v3.2's eye distance
  (run emma3d.paint.mv_measure on each prepared candidate)
  env/run base python -m emma3d.paint.mv_score table           # scores.md

Scale: a free camera absorbs size, so millimetres need a common gauge: every candidate is scaled so its eye distance
equals v3.2's (41.7 mm). Score per view = landmark rms + short-fur outline mean (mm); views a candidate was generated
from (data/out/head2/trellis_jobs*.json, matched by gallery index) count half.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import numpy as np

from .mv_measure import H2, LM_NAMES, ROOT, T_UP

CAND = ROOT / 'data/out/head2/candidates'
EYE_D = 0.04172


def inputs_of(name):
    idx = set()
    for f in (ROOT / 'data/out/head2').glob('trellis_jobs*.json'):
        for j in json.loads(f.read_text()):
            if j['out'].rstrip('/').split('/')[-1] == name.removesuffix('_full'):
                idx |= {int(m) for i in j['images'] for m in re.findall(r'_(\d+)\.png$', i)}
    if name.startswith('p24'):
        idx |= {-24}
    return idx


def prep():
    import trimesh
    only = sys.argv[2:]                                       # optional candidate names
    for d in sorted(CAND.iterdir()):
        if only and d.name not in only:
            continue
        if (d / 'head_mesh.glb').exists():
            m = trimesh.load(str(d / 'head_mesh.glb'), force='mesh', process=False)
            raw = np.asarray(m.vertices, np.float64) @ T_UP.T
        elif (d / 'head_solid_raw.ply').exists():                 # raw frame, z up already
            m = trimesh.load(str(d / 'head_solid_raw.ply'), force='mesh', process=False)
            raw = np.asarray(m.vertices, np.float64)
        else:
            continue
        L = json.loads((d / 'landmarks_rawframe.json').read_text())
        lm = {k: np.array(v['xyz']) for k, v in L.items() if k in LM_NAMES + ('nape', 'throat', 'ear_base_left', 'ear_base_right')}
        s = EYE_D / np.linalg.norm(lm['eye_left'] - lm['eye_right'])
        o = H2 / 'cands' / d.name; o.mkdir(parents=True, exist_ok=True)
        m.vertices = (raw * s) @ T_UP
        m.export(str(o / 'head.glb'))
        (o / 'landmarks.json').write_text(json.dumps({k: (v * s).tolist() for k, v in lm.items()}, indent=1))
        (o / 'prep.json').write_text(json.dumps(dict(source=str(d), scale_raw_to_m=s, inputs=sorted(inputs_of(d.name))), indent=1))
        print(d.name, round(s, 4), sorted(inputs_of(d.name)))


def table():
    views = json.loads((H2 / 'views.json').read_text())['views']
    runs = {'v3.2 (current asset)': (H2 / 'measure_v3.2', set())}
    for o in sorted((H2 / 'cands').iterdir()):
        if (o / 'measure' / 'residuals.json').exists():
            runs[o.name] = (o / 'measure', set(json.loads((o / 'prep.json').read_text())['inputs']))
    for fd, lab_ in (('fit_A6_full', 'v4 fit (A6_st_s1_full + mv_fit)'), ('fit_full2', 'v4b fit (A6_st_s1_full2 + mv_fit, bounded cameras, ears)')):
        fm = H2 / fd / 'measure'
        if (fm / 'residuals.json').exists():                  # the delivered fits: every view was fitted, so all marked *
            runs[lab_] = (fm, {v['index'] for v in views.values()})
    res = {n: json.loads((p / 'residuals.json').read_text()) for n, (p, _) in runs.items()}
    names = list(views)
    held = H2 / 'fit_full2_hold' / 'measure_held' / 'residuals.json'
    lines = ['# Head candidates on the 15-view gallery set', '',
             'Per view: landmark rms mm / short-fur outline mean mm (camera free per view; all heads scaled to the same',
             'eye distance, 41.7 mm). Score = weighted mean over views of (landmark rms + outline mean); a view the',
             'candidate was generated from (marked *) weighs 0.5. Lower is better.', '']
    hdr = '| view | ' + ' | '.join(runs) + ' |'
    lines += [hdr, '|' + '---|' * (len(runs) + 1)]
    score = {n: [0.0, 0.0] for n in runs}
    for vn in names:
        row = [vn.split('__')[0]]
        for n, (p, seen) in runs.items():
            r = res[n].get(vn)
            if r is None:
                row.append('-'); continue
            lmv = r['lm_rms_mm'] or 0.0; ol = r['outline_mean_mm'] if r['outline_mean_mm'] is not None else lmv
            w = 0.5 if views[vn]['index'] in seen else 1.0
            score[n][0] += w * (lmv + ol); score[n][1] += w
            row.append(f"{'' if r['lm_rms_mm'] is None else f'{lmv:.1f}'} / {'' if r['outline_mean_mm'] is None else f'{ol:.1f}'}{' *' if w < 1 else ''}")
        lines.append('| ' + ' | '.join(row) + ' |')
    lines.append('| **score** | ' + ' | '.join(f'**{s / max(w, 1e-9):.2f}**' for s, w in score.values()) + ' |')
    cand = [n for n in score if not n.startswith(('v3.2', 'v4'))]
    best = min(cand, key=lambda n: score[n][0] / max(score[n][1], 1e-9))
    lines += ['', f'Winner among the candidates: **{best}** (the *_full* columns are the solids the head agent cut from the',
              'same runs; they score like their shells). The v4 column is that solid after the multi-view fit',
              '(emma3d.paint.mv_fit), fitted on every view, so its numbers are not a fair comparison: see the held-out check.']
    if held.exists():
        H = json.loads(held.read_text())
        lines += ['', '## Held-out check', '',
                  'The same fit re-run with two views withheld (data/out/paint/head2/fit_full2_hold); those two views are',
                  'then measured with a free camera on the held-out fit. Landmark rms / outline mean, mm:', '',
                  '| held-out view | v3.2 | trellis_A6_st_s1_full2 (unfitted) | v4b fit without this view |', '|---|---|---|---|']
        for vn, r in H.items():
            a_, b_ = res['v3.2 (current asset)'].get(vn), res.get('trellis_A6_st_s1_full2', {}).get(vn)
            f_ = lambda r: f"{r['lm_rms_mm']:.1f} / {r['outline_mean_mm']:.1f}" if r and r['outline_mean_mm'] is not None else '-'
            lines.append(f"| {vn.split('__')[0]} | {f_(a_)} | {f_(b_)} | {f_(r)} |")
    (H2 / 'scores.md').write_text('\n'.join(lines) + '\n')
    print('\n'.join(lines))


if __name__ == '__main__':
    {'prep': prep, 'table': table}[sys.argv[1]]()
