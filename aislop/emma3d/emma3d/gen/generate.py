"""One generation run: RGBA views of one posture -> Gaussian splat (.ply, y-up) + textured mesh (.glb).

Runs in the `trellis` venv. --model trellis uses data/src/TRELLIS (run_multi_image, unposed views
averaged); --model rvg uses data/src/ReconViaGen v0.2 (TRELLIS fine-tuned with VGGT tokens fusing all views).
Both repos ship a package called `trellis`, so the repo is put on sys.path here, one per process.

  env/run trellis python -m emma3d.gen.generate --model trellis --mode multidiffusion --seed 1 \
      --out data/out/gen/<run> img1.png img2.png ...
"""
import argparse, json, os, sys, threading, time, subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
REPOS = {'trellis': ROOT / 'data/src/TRELLIS', 'rvg': ROOT / 'data/src/ReconViaGen'}
WEIGHTS = {'trellis': 'microsoft/TRELLIS-image-large', 'rvg': 'Stable-X/trellis-vggt-v0-2'}
# TRELLIS' own z-up -> y-up convention for .ply (Gaussian.save_ply default)
T_PLY = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]


class GpuPeak(threading.Thread):
    """Polls nvidia-smi for this process' GPU memory (what the driver sees, incl. allocator cache + context)."""
    def __init__(self):
        super().__init__(daemon=True); self.peak = 0; self.stop = False
    def run(self):
        pid = str(os.getpid())
        while not self.stop:
            try:
                out = subprocess.run(['nvidia-smi', '--query-compute-apps=pid,used_memory', '--format=csv,noheader,nounits'],
                                     capture_output=True, text=True, timeout=5).stdout
                for line in out.splitlines():
                    p, m = [x.strip() for x in line.split(',')]
                    if p == pid: self.peak = max(self.peak, int(m))
            except Exception:
                pass
            time.sleep(0.5)


def save_ply_yup(gs, path, model):
    if model == 'trellis':
        gs.save_ply(str(path))  # applies T_PLY itself
        return
    # ReconViaGen's save_ply writes raw z-up: write it, then rotate like TRELLIS does
    import numpy as np
    from plyfile import PlyData
    from scipy.spatial.transform import Rotation
    raw = path.with_suffix('.zup.ply')
    gs.save_ply(str(raw))
    ply = PlyData.read(str(raw), mmap=False); v = ply['vertex'].data
    T = np.array(T_PLY, dtype=np.float64)
    xyz = np.stack([v['x'], v['y'], v['z']], 1) @ T.T
    q = np.stack([v['rot_0'], v['rot_1'], v['rot_2'], v['rot_3']], 1).astype(np.float64)  # wxyz
    q /= np.linalg.norm(q, axis=1, keepdims=True)
    R = Rotation.from_quat(q[:, [1, 2, 3, 0]]).as_matrix()
    qn = Rotation.from_matrix(T @ R).as_quat()[:, [3, 0, 1, 2]]
    for i, c in enumerate('xyz'): v[c] = xyz[:, i]
    for i in range(4): v[f'rot_{i}'] = qn[:, i]
    ply.write(str(path)); raw.unlink()


def load_rvg(tp, low_vram):
    """TrellisVGGTTo3DPipeline.from_pretrained, trimmed to fit a 12 GB RAM cap: moves each part to the GPU as it
    loads, keeps VGGT in bf16 (it only ever runs under bf16 autocast), loads DINOv2 once instead of twice, and
    skips BiRefNet (inputs are already RGBA) and DreamSim (only used by app_fine's refinement)."""
    import torch
    from wheels.vggt.vggt.models.vggt import VGGT
    dev = torch.device('cuda')
    base = tp.TrellisImageTo3DPipeline.from_pretrained(WEIGHTS['rvg'])   # flow/decoder/vggt-cond models + DINOv2
    if not low_vram:
        base.cuda()
    pipe = tp.TrellisVGGTTo3DPipeline(); pipe.__dict__ = base.__dict__
    pipe.VGGT_dtype = torch.bfloat16
    vggt = VGGT.from_pretrained('Stable-X/vggt-object-v0-1')
    del vggt.depth_head, vggt.track_head
    pipe.VGGT_model = vggt.to(torch.bfloat16).eval().to(dev if not low_vram else 'cpu')
    pipe.birefnet_model = pipe.dreamsim_model = None
    pipe._device, pipe.low_vram = dev, low_vram
    return pipe


def run_job(pipe, tp, postprocessing_utils, model, job):
    """job: dict(out, images, mode, seed, ss_steps, ss_cfg, slat_steps, slat_cfg, simplify, texture_size)."""
    import torch
    from PIL import Image
    out = Path(job['out']).resolve(); (out / 'inputs').mkdir(parents=True, exist_ok=True)
    images = [Path(p).resolve() for p in job['images']]
    pre = [pipe.preprocess_image(Image.open(p)) for p in images]   # RGBA in: crop + pad + 518 only
    for p, im in zip(images, pre): im.save(out / 'inputs' / (p.stem + '.png'))
    torch.cuda.reset_peak_memory_stats()
    pick = lambda **kw: {k: v for k, v in kw.items() if v is not None}
    ssp = pick(steps=job.get('ss_steps'), cfg_strength=job.get('ss_cfg'), cfg_interval=job.get('ss_interval'))
    slp = pick(steps=job.get('slat_steps'), cfg_strength=job.get('slat_cfg'), cfg_interval=job.get('slat_interval'))
    seed, mode = job.get('seed', 1), job.get('mode', 'multidiffusion')
    torch.set_grad_enabled(False)   # pipe.run is no_grad itself; the hand-rolled branches below are not
    t1 = time.time()
    if model == 'trellis' and job.get('coords_from'):
        # hybrid: occupancy (sparse structure) from another run, e.g. ReconViaGen's, appearance from TRELLIS' own
        # structured-latent flow conditioned on the same views
        coords = torch.load(job['coords_from']).cuda()
        cond = pipe.get_cond(pre); cond['neg_cond'] = cond['neg_cond'][:1]
        torch.manual_seed(seed)
        steps = {**pipe.slat_sampler_params, **slp}.get('steps')
        with pipe.inject_sampler_multi_image('slat_sampler', len(pre), steps, mode=mode):
            slat = pipe.sample_slat(cond, coords, slp)
        res = pipe.decode_slat(slat, ['gaussian'])
        if job.get('mesh_from'):
            # TRELLIS' mesh decoder runs out of the 16 GB on ReconViaGen's denser structure: re-bake the new
            # Gaussians' colours onto the source run's (already simplified, y-up) mesh instead
            import trimesh
            import numpy as np
            from types import SimpleNamespace
            m = trimesh.load(job['mesh_from'], force='mesh', process=False)
            T = np.array([[1, 0, 0], [0, 0, -1], [0, 1, 0]], dtype=np.float32)
            res['mesh'] = [SimpleNamespace(vertices=torch.tensor(np.asarray(m.vertices, np.float32) @ T.T).cuda(),
                                           faces=torch.tensor(np.asarray(m.faces), dtype=torch.int64).cuda())]
        else:
            res.update(pipe.decode_slat(slat, ['mesh']))
        mode = f'coords:{Path(job["coords_from"]).parent.name}+trellis-slat-{mode}'
    elif model == 'trellis' and job.get('save_coords') and len(pre) == 1:
        # same steps as TrellisImageTo3DPipeline.run, but keep the sparse structure for a later appearance pass
        cond = pipe.get_cond([pre[0]])
        torch.manual_seed(seed)
        coords = pipe.sample_sparse_structure(cond, 1, ssp)
        res = pipe.decode_slat(pipe.sample_slat(cond, coords, slp), ['gaussian', 'mesh'])
        torch.save(coords.cpu(), out / 'coords.pt'); mode = 'single'
    elif model == 'trellis':
        if len(pre) == 1:
            mode = 'single'
            res = pipe.run(pre[0], seed=seed, formats=['gaussian', 'mesh'], preprocess_image=False,
                           sparse_structure_sampler_params=ssp, slat_sampler_params=slp)
        else:
            res = pipe.run_multi_image(pre, seed=seed, mode=mode, formats=['gaussian', 'mesh'], preprocess_image=False,
                                       sparse_structure_sampler_params=ssp, slat_sampler_params=slp)
    else:
        mode = 'fused'
        res, coords, _ = pipe.run(pre, seed=seed, formats=['gaussian', 'mesh'], preprocess_image=False,
                                  sparse_structure_sampler_params=ssp, slat_sampler_params=slp)
        if job.get('save_coords'): torch.save(coords.cpu(), out / 'coords.pt')
    torch.cuda.synchronize(); t_gen = time.time() - t1
    peak_alloc = torch.cuda.max_memory_allocated() / 2**20
    peak_resv = torch.cuda.max_memory_reserved() / 2**20
    gs, mesh = res['gaussian'][0], res['mesh'][0]
    save_ply_yup(gs, out / 'splat.ply', model)
    if job.get('raw_mesh'):
        # the decoder's own mesh, before to_glb simplifies it: raw frame (z up, nose -y; to_glb's y-up turn not applied)
        import trimesh
        trimesh.Trimesh(mesh.vertices.detach().cpu().numpy(), mesh.faces.detach().cpu().numpy(), process=False).export(out / 'mesh_raw.ply')
    t2 = time.time()
    simplify, tex = job.get('simplify', 0.95), job.get('texture_size', 1024)
    torch.set_grad_enabled(True)    # to_glb optimises the texture bake
    glb = postprocessing_utils.to_glb(gs, mesh, simplify=simplify, texture_size=tex, verbose=False)
    glb.export(out / 'mesh.glb')
    t_glb = time.time() - t2
    meta = dict(model=model, weights=WEIGHTS[model], mode=mode, seed=seed,
                ss={**pipe.sparse_structure_sampler_params, **ssp}, slat={**pipe.slat_sampler_params, **slp},
                low_vram=bool(getattr(pipe, 'low_vram', False)), simplify=simplify, texture_size=tex,
                inputs=[str(p) for p in images], n_views=len(images), n_gaussians=int(gs.get_xyz.shape[0]),
                seconds=dict(generate=round(t_gen, 1), glb=round(t_glb, 1)),
                vram_mib=dict(torch_max_allocated=round(peak_alloc), torch_max_reserved=round(peak_resv),
                              torch_max_allocated_incl_glb=round(torch.cuda.max_memory_allocated() / 2**20)))
    return out, meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('images', nargs='*')
    ap.add_argument('--model', choices=list(REPOS), default='trellis')
    ap.add_argument('--jobs', help='json list of jobs (keys as run_job) to run with one model load')
    ap.add_argument('--mode', choices=['stochastic', 'multidiffusion'], default='multidiffusion',
                    help='trellis: how the views are combined; rvg always fuses them (VGGT)')
    ap.add_argument('--seed', type=int, default=1)
    # sampler settings default to each checkpoint's pipeline.json (TRELLIS: 25 steps, cfg 7.5 / 3; RVG: 25, 5 / 5)
    ap.add_argument('--ss-steps', type=int); ap.add_argument('--ss-cfg', type=float)
    ap.add_argument('--slat-steps', type=int); ap.add_argument('--slat-cfg', type=float)
    ap.add_argument('--simplify', type=float, default=0.95)
    ap.add_argument('--texture-size', type=int, default=1024)
    ap.add_argument('--low-vram', action='store_true', help='rvg: keep models on CPU between stages')
    ap.add_argument('--out')
    a = ap.parse_args()
    if a.jobs:
        jobs = json.loads(Path(a.jobs).read_text())
    else:
        jobs = [dict(out=a.out, images=a.images, mode=a.mode, seed=a.seed, ss_steps=a.ss_steps, ss_cfg=a.ss_cfg,
                     slat_steps=a.slat_steps, slat_cfg=a.slat_cfg, simplify=a.simplify, texture_size=a.texture_size)]
    for j in jobs:
        j['out'] = str(Path(j['out']).resolve()); j['images'] = [str(Path(p).resolve()) for p in j['images']]

    os.environ.setdefault('ATTN_BACKEND', 'xformers')
    os.environ.setdefault('SPCONV_ALGO', 'native')
    repo = REPOS[a.model]
    os.chdir(repo); sys.path.insert(0, str(repo))   # rvg imports wheels/vggt relative to cwd
    import torch
    import trellis.pipelines.trellis_image_to_3d as tp
    from trellis.utils import postprocessing_utils

    mon = GpuPeak(); mon.start()
    t0 = time.time()
    if a.model == 'trellis':
        pipe = tp.TrellisImageTo3DPipeline.from_pretrained(WEIGHTS['trellis']); pipe.cuda()
    else:
        pipe = load_rvg(tp, a.low_vram)
    t_load = time.time() - t0
    for job in jobs:
        mon.peak = 0
        out, meta = run_job(pipe, tp, postprocessing_utils, a.model, job)
        time.sleep(0.6)
        meta['seconds']['load_once'] = round(t_load, 1)
        meta['vram_mib']['nvidia_smi_process_peak_sampled'] = mon.peak
        (out / 'run.json').write_text(json.dumps(meta, indent=1))
        print('RUNJSON', json.dumps(meta), flush=True)
    mon.stop = True


if __name__ == '__main__':
    main()
