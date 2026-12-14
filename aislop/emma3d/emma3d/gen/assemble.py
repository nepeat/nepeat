"""Copy the final stage of each entry of emma3d/gen/best_recipe.json into data/out/gen/BEST/<key>/, write BEST/best.json.

  env/run base python -m emma3d.gen.assemble                                   # assemble BEST from existing runs
  env/run base python -m emma3d.gen.assemble --job walk --stage 0 --write-job f.json   # (best.sh) job file; prints model
"""
import argparse, json, shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RECIPE = Path(__file__).with_name('best_recipe.json')
GEN = ROOT / 'data/out/gen'


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--job'); ap.add_argument('--stage', type=int, default=0)
    ap.add_argument('--write-job'); ap.add_argument('--nstages', action='store_true')
    a = ap.parse_args()
    recipe = json.loads(RECIPE.read_text())
    if a.job:
        r = recipe['runs'][a.job]
        if a.nstages: print(len(r['stages'])); return
        st = r['stages'][a.stage]
        job = {k: v for k, v in st.items() if k not in ('model', 'name')}
        for k in ('coords_from', 'mesh_from'):
            if k in job: job[k] = str(ROOT / job[k])
        job.update(out=str(GEN / st['name']), images=[str(ROOT / p) for p in r['images']])
        Path(a.write_job).write_text(json.dumps([job]))
        print(st['model']); return
    best = GEN / 'BEST'
    old = json.loads((best / 'best.json').read_text()) if (best / 'best.json').exists() else {}
    out = {'note': recipe['note'], 'overall_best': recipe['overall_best'], 'assets': {},
           'previous': {k: dict(dir=f'BEST/{k}', source_run=v) for k, v in recipe.get('previous', {}).items()}}
    for key, r in recipe['runs'].items():
        run, dst = GEN / r['stages'][-1]['name'], best / key
        if dst.exists(): shutil.rmtree(dst)
        shutil.copytree(run / 'inputs', dst / 'inputs')
        names = {'splat.ply': f'emma_{key}_splat.ply', 'mesh.glb': f'emma_{key}_mesh.glb',
                 'turntable.mp4': 'turntable.mp4', 'sheet.jpg': 'sheet.jpg', 'run.json': 'run.json'}
        for src, d in names.items(): shutil.copy2(run / src, dst / d)
        stages = []
        for st in r['stages']:
            m = json.loads((GEN / st['name'] / 'run.json').read_text())
            stages.append(dict(source_run=f'data/out/gen/{st["name"]}', model=m['model'], weights=m['weights'], mode=m['mode'],
                               seed=m['seed'], sampler=dict(ss=m['ss'], slat=m['slat']), low_vram=m['low_vram'],
                               n_gaussians=m['n_gaussians'], seconds=m['seconds'], vram_mib=m['vram_mib']))
        out['assets'][key] = dict(splat=f'{key}/{names["splat.ply"]}', mesh=f'{key}/{names["mesh.glb"]}', why=r['why'],
                                  inputs=[str(ROOT / p) for p in r['images']], stages=stages)
    (best / 'best.json').write_text(json.dumps(out, indent=1))
    print('wrote', best / 'best.json')


if __name__ == '__main__':
    main()
