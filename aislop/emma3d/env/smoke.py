#!/usr/bin/env python3
"""emma3d env smoke test:  env/run base python env/smoke.py

Prints evidence that: torch sees the GPU; gsplat rasterises random Gaussians and backprops; a CUDA
extension compiles from source with this env's nvcc; nvdiffrast rasterises a triangle; the rest of
the base stack imports and does a tiny bit of work. Uses < 1 GB of VRAM. Exits non-zero on failure. Optional args pick checks:
versions gpu gsplat ext nvdiffrast io  (e.g. a fresh research venv: "python env/smoke.py gpu ext").
"""
import importlib, os, shutil, subprocess, sys, tempfile, time, traceback

results = {}
ONLY = [a.lower() for a in sys.argv[1:]]  # e.g. "python env/smoke.py gpu ext" runs only those checks


def check(name, key):
    def deco(fn):
        if ONLY and key not in ONLY:
            return fn
        t0 = time.time()
        try:
            fn()
            results[name] = "PASS"
            print(f"[PASS] {name} ({time.time() - t0:.1f}s)\n", flush=True)
        except Exception:
            traceback.print_exc()
            results[name] = "FAIL"
            print(f"[FAIL] {name}\n", flush=True)
        return fn
    return deco


def sh(*cmd):
    return subprocess.run(cmd, capture_output=True, text=True).stdout.strip()


@check("versions", "versions")
def _():
    print("python      ", sys.version.split()[0], sys.executable)
    print("EMMA3D_SHELL", os.environ.get("EMMA3D_SHELL"), " CUDA_HOME", os.environ.get("CUDA_HOME"))
    print("nvcc        ", sh("nvcc", "--version").splitlines()[-1])
    print("gcc         ", sh("gcc", "--version").splitlines()[0])
    print("driver      ", sh("nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"))
    mods = ["torch", "torchvision", "gsplat", "nvdiffrast", "numpy", "cv2", "PIL", "trimesh", "open3d",
            "imageio", "imageio_ffmpeg", "plyfile", "scipy", "tqdm", "huggingface_hub", "safetensors",
            "einops", "kornia", "ninja"]
    missing = []
    for m in mods:
        try:
            mod = importlib.import_module(m)
            v = getattr(mod, "__version__", None)
            if v is None:
                from importlib.metadata import version
                v = version({"PIL": "pillow"}.get(m, m))
            print(f"  {m:16s} {v}")
        except Exception as e:
            missing.append(m)
            print(f"  {m:16s} MISSING ({e})")
    import torch
    print("torch.cuda  ", torch.version.cuda, " cudnn", torch.backends.cudnn.version())
    print("HF_HOME     ", os.environ.get("HF_HOME"))
    print("TORCH_HOME  ", os.environ.get("TORCH_HOME"))
    assert not missing, missing


@check("torch sees the GPU", "gpu")
def _():
    import torch
    assert torch.cuda.is_available(), "torch.cuda.is_available() is False"
    p = torch.cuda.get_device_properties(0)
    free, total = torch.cuda.mem_get_info()
    print(f"device {p.name}  sm_{p.major}{p.minor}  {total / 2**30:.1f} GiB total, {free / 2**30:.1f} GiB free")
    a = torch.randn(4096, 4096, device="cuda")
    torch.cuda.synchronize(); t = time.time()
    for _ in range(10):
        b = a @ a
    torch.cuda.synchronize()
    print(f"fp32 matmul 4096^3 x10: {10 * 2 * 4096**3 / (time.time() - t) / 1e12:.1f} TFLOP/s, checksum {b.float().abs().mean().item():.2f}")


@check("gsplat rasterisation + backward", "gsplat")
def _():
    import torch
    from gsplat import rasterization
    torch.manual_seed(0)
    N, W, H = 5000, 320, 240
    dev = "cuda"
    means = (torch.rand(N, 3, device=dev) - 0.5) * 2.0
    means[:, 2] += 4.0  # in front of the camera
    means.requires_grad_()
    quats = torch.nn.functional.normalize(torch.randn(N, 4, device=dev), dim=-1).requires_grad_()
    scales = torch.full((N, 3), -3.5, device=dev).requires_grad_()   # log-scales
    opacities = torch.full((N,), 0.0, device=dev).requires_grad_()   # logits
    colors = torch.rand(N, 3, device=dev).requires_grad_()
    viewmats = torch.eye(4, device=dev)[None]
    K = torch.tensor([[300.0, 0, W / 2], [0, 300.0, H / 2], [0, 0, 1]], device=dev)[None]
    torch.cuda.synchronize(); t = time.time()
    img, alpha, meta = rasterization(means, quats, scales.exp(), opacities.sigmoid(), colors,
                                     viewmats, K, W, H)
    target = torch.zeros_like(img)
    loss = torch.nn.functional.mse_loss(img, target)
    loss.backward()
    torch.cuda.synchronize()
    print(f"{N} Gaussians -> image {tuple(img.shape)} in {1000 * (time.time() - t):.1f} ms (fwd+bwd, incl. warmup)")
    print(f"mean colour {img.mean().item():.4f}, covered pixels (alpha>0.5) {(alpha > 0.5).float().mean().item():.1%}, loss {loss.item():.5f}")
    for n, p in [("means", means), ("quats", quats), ("scales", scales), ("opacities", opacities), ("colors", colors)]:
        g = p.grad
        assert g is not None and torch.isfinite(g).all(), n
        print(f"  grad {n:9s} norm {g.norm().item():.3e}  nonzero {(g != 0).any(dim=-1).float().mean().item() if g.dim() > 1 else (g != 0).float().mean().item():.1%}")
    assert means.grad.abs().sum() > 0 and colors.grad.abs().sum() > 0
    import gsplat
    print("gsplat module:", gsplat.__file__)


@check("CUDA extension compiles from source (nvcc via torch.utils.cpp_extension)", "ext")
def _():
    import torch
    from torch.utils.cpp_extension import load_inline, CUDA_HOME
    print("torch cpp_extension CUDA_HOME =", CUDA_HOME)
    cuda_src = r'''
    #include <torch/extension.h>
    __global__ void saxpy_kernel(const float* x, float* y, float a, int64_t n) {
        int64_t i = blockIdx.x * (int64_t)blockDim.x + threadIdx.x;
        if (i < n) y[i] = a * x[i] + y[i];
    }
    torch::Tensor saxpy(torch::Tensor x, torch::Tensor y, double a) {
        auto out = y.clone();
        int64_t n = x.numel();
        saxpy_kernel<<<(n + 255) / 256, 256>>>(x.data_ptr<float>(), out.data_ptr<float>(), (float)a, n);
        return out;
    }
    '''
    cpp_src = "torch::Tensor saxpy(torch::Tensor x, torch::Tensor y, double a);"
    build = tempfile.mkdtemp(prefix="emma3d-smoke-ext-")
    try:
        t = time.time()
        mod = load_inline(name="emma3d_smoke_saxpy", cpp_sources=cpp_src, cuda_sources=cuda_src,
                          functions=["saxpy"], build_directory=build, verbose=False)
        print(f"compiled + loaded in {time.time() - t:.1f}s from a fresh build dir ({build})")
        x = torch.randn(1 << 20, device="cuda"); y = torch.randn(1 << 20, device="cuda")
        out = mod.saxpy(x, y, 2.5)
        err = (out - (2.5 * x + y)).abs().max().item()
        print(f"saxpy max abs error vs torch: {err:.2e}")
        assert err < 1e-5
    finally:
        shutil.rmtree(build, ignore_errors=True)


@check("nvdiffrast rasterises a triangle (CUDA rasteriser)", "nvdiffrast")
def _():
    import torch
    import nvdiffrast.torch as dr
    glctx = dr.RasterizeCudaContext()
    pos = torch.tensor([[[-0.8, -0.8, 0.0, 1.0], [0.8, -0.8, 0.0, 1.0], [0.0, 0.8, 0.0, 1.0]]], device="cuda")
    tri = torch.tensor([[0, 1, 2]], dtype=torch.int32, device="cuda")
    col = torch.tensor([[[1.0, 0, 0], [0, 1.0, 0], [0, 0, 1.0]]], device="cuda", requires_grad=True)
    rast, _ = dr.rasterize(glctx, pos, tri, resolution=[256, 256])
    img, _ = dr.interpolate(col, rast, tri)
    img = dr.antialias(img, rast, pos, tri)
    cover = (rast[..., 3] > 0).float().mean().item()
    print(f"rast {tuple(rast.shape)}, triangle covers {cover:.1%} of pixels (expected ~32%), mean rgb {img[0].mean((0, 1)).tolist()}")
    img.sum().backward()
    print(f"colour grad norm {col.grad.norm().item():.3e}")
    assert 0.25 < cover < 0.40
    # nvdiffrast 0.4.0 dropped the OpenGL backend: RasterizeGLContext is a deprecated alias of the CUDA one
    import nvdiffrast
    print("nvdiffrast", nvdiffrast.__version__, "- GL backend removed in 0.4.0; RasterizeGLContext = CUDA rasteriser alias")


@check("mesh / point-cloud / IO stack", "io")
def _():
    import numpy as np, trimesh, open3d as o3d, plyfile, imageio.v3 as iio, cv2, kornia, torch, scipy.spatial
    from safetensors.torch import save_file, load_file
    d = tempfile.mkdtemp(prefix="emma3d-smoke-io-")
    try:
        m = trimesh.creation.icosphere(subdivisions=3)
        m.export(os.path.join(d, "s.ply"))
        ply = plyfile.PlyData.read(os.path.join(d, "s.ply"))
        print(f"trimesh icosphere {len(m.vertices)} v -> PLY -> plyfile reads {ply['vertex'].count} v, watertight={m.is_watertight}")
        o = o3d.geometry.TriangleMesh.create_sphere(radius=1.0)
        o.compute_vertex_normals()
        pc = o.sample_points_uniformly(2000)
        hull = scipy.spatial.ConvexHull(np.asarray(pc.points))
        print(f"open3d sphere {len(o.vertices)} v, sampled {len(pc.points)} pts, scipy hull volume {hull.volume:.3f} (4/3 pi = 4.189)")
        frames = [np.full((64, 64, 3), i * 20, np.uint8) for i in range(10)]
        import imageio
        imageio.mimwrite(os.path.join(d, "t.mp4"), frames, fps=10)
        back = imageio.mimread(os.path.join(d, "t.mp4"))
        import imageio_ffmpeg
        print(f"imageio-ffmpeg ({imageio_ffmpeg.get_ffmpeg_exe()}) wrote+read {len(back)} mp4 frames")
        img = cv2.GaussianBlur(np.random.randint(0, 255, (128, 128, 3), np.uint8), (5, 5), 0)
        t = kornia.color.rgb_to_grayscale(torch.from_numpy(img).permute(2, 0, 1)[None].float().cuda() / 255)
        print(f"cv2 blur + kornia grayscale on GPU -> {tuple(t.shape)} mean {t.mean().item():.3f}")
        save_file({"x": torch.arange(5.0)}, os.path.join(d, "t.safetensors"))
        assert load_file(os.path.join(d, "t.safetensors"))["x"].sum().item() == 10.0
        print("safetensors roundtrip ok")
    finally:
        shutil.rmtree(d, ignore_errors=True)


print("SUMMARY:", ", ".join(f"{k}={v}" for k, v in results.items()))
sys.exit(0 if all(v == "PASS" for v in results.values()) else 1)
