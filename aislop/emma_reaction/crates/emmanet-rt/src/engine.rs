//! ONNX Runtime: one process-wide environment, sessions on CUDA (or CPU), and proof of
//! where the nodes ran (ORT's own node-placement log, captured per session).

use anyhow::{Context, Result, anyhow, bail, ensure};
use ort::{
    environment::Environment,
    ep,
    logging::LogLevel,
    session::{RunOptions, Session, builder::GraphOptimizationLevel},
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

/// Where the models run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Device {
    Cuda(i32),
    Cpu,
}

impl std::fmt::Display for Device {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Device::Cuda(id) => write!(f, "cuda:{id}"),
            Device::Cpu => f.write_str("cpu"),
        }
    }
}

static ENV: OnceLock<std::result::Result<Environment, String>> = OnceLock::new();
// ORT's VERBOSE lines about node placement, collected while a session is created.
static PLACEMENT: Mutex<Vec<String>> = Mutex::new(Vec::new());
static QUIET: OnceLock<bool> = OnceLock::new();
// the library the environment was loaded from (part of the TensorRT engine cache key)
static LOADED: OnceLock<PathBuf> = OnceLock::new();

/// The ONNX Runtime shared library: `explicit`, else $ORT_DYLIB_PATH, else the loader's search path.
pub fn dylib_path(explicit: Option<&Path>) -> PathBuf {
    explicit
        .map(Path::to_owned)
        .or_else(|| {
            std::env::var_os("ORT_DYLIB_PATH")
                .filter(|p| !p.is_empty())
                .map(PathBuf::from)
        })
        .unwrap_or_else(|| PathBuf::from("libonnxruntime.so"))
}

fn logger(level: LogLevel, category: &str, _id: &str, location: &str, message: &str) {
    let placement = message.contains("Node placements")
        || message.contains("nodes placed on")
        || message.contains("Node(s) placed on")
        || message.contains("were not assigned to the preferred execution providers");
    if placement && let Ok(mut lines) = PLACEMENT.lock() {
        lines.push(message.trim().to_owned());
    }
    if level >= LogLevel::Warning && !QUIET.get().copied().unwrap_or(false) {
        eprintln!("[onnxruntime {level:?} {category} {location}] {message}");
    }
}

/// Load ONNX Runtime and create the process-wide environment (once; later calls reuse it,
/// and a failed load stays failed with the same reason).
pub fn environment(dylib: Option<&Path>) -> Result<Environment> {
    let made = ENV.get_or_init(|| {
        let path = dylib_path(dylib);
        let _ = LOADED.set(path.canonicalize().unwrap_or_else(|_| path.clone()));
        let builder = ort::init_from(&path)
            .map_err(|e| format!("loading ONNX Runtime from {}: {e}", path.display()))?;
        builder
            .with_name("emmanet-rt")
            .with_logger(Arc::new(logger))
            .build()
            .map_err(|e| format!("creating the ONNX Runtime environment: {e}"))
    });
    made.clone().map_err(|e| anyhow!(e))
}

/// Silence ORT's warnings on stderr (placement is still captured).
pub fn quiet() {
    let _ = QUIET.set(true);
}

/// A session plus what ORT said about where its nodes went.
pub struct Model {
    pub session: Session,
    /// options for every run
    pub run_opts: RunOptions,
    /// a run with these gives the device arena's unused chunks back (see `Model::release`)
    pub shrink_opts: RunOptions,
    pub device: Device,
    pub placement: Vec<String>,
    pub path: PathBuf,
}

impl Model {
    /// Every node on the requested device? `None` when ORT did not say.
    pub fn all_on_device(&self) -> Option<bool> {
        let want = match self.device {
            Device::Cuda(_) => "CUDAExecutionProvider",
            Device::Cpu => "CPUExecutionProvider",
        };
        self.placement
            .iter()
            .find(|l| l.contains("All nodes placed on"))
            .map(|l| l.contains(want))
            .or_else(|| (!self.placement.is_empty()).then_some(false))
    }

    /// Give the device arena's unused memory back: one tiny run with arena shrinkage on (ORT
    /// shrinks at the end of such a run). Shrinking on every run would cost ~35 ms per SAM
    /// encoder call (measured), so the service does this once after each clip.
    pub fn release(&mut self) -> Result<()> {
        self.release_at(None)
    }

    /// A zero-input run at the requested detector shape prepares its cuDNN plans
    /// and releases unused arena memory when the run completes.
    pub(crate) fn release_at(&mut self, image_shape: Option<[i64; 4]>) -> Result<()> {
        if self.device == Device::Cpu {
            return Ok(());
        }
        let mut inputs: Vec<(String, ort::value::DynValue)> = vec![];
        for o in self.session.inputs() {
            let Some(shape) = o.dtype().tensor_shape() else {
                bail!("input {} is not a tensor", o.name())
            };
            // batch-like first dim 1, other free dims 32 (enough for a conv stack)
            let shape: Vec<i64> = if let Some(last) = image_shape {
                last.to_vec()
            } else {
                shape
                    .iter()
                    .enumerate()
                    .map(|(i, &d)| {
                        if d >= 0 {
                            d
                        } else if i == 0 {
                            1
                        } else {
                            32
                        }
                    })
                    .collect()
            };
            let n = shape.iter().product::<i64>().max(0) as usize;
            let v: ort::value::DynValue = match o.dtype().tensor_type() {
                Some(ort::value::TensorElementType::Float16) => {
                    ort::value::Tensor::from_array((shape, vec![half::f16::ZERO; n]))?.into_dyn()
                }
                _ => ort::value::Tensor::from_array((shape, vec![0f32; n]))?.into_dyn(),
            };
            inputs.push((o.name().to_owned(), v));
        }
        let inputs: Vec<(
            std::borrow::Cow<'_, str>,
            ort::session::SessionInputValue<'_>,
        )> = inputs
            .iter()
            .map(|(n, v)| (std::borrow::Cow::from(n.as_str()), v.into()))
            .collect();
        self.session
            .run_with_options(inputs, &self.shrink_opts)
            .map(drop)
            .map_err(|e| anyhow!("{e}"))
            .with_context(|| format!("releasing GPU memory of {}", self.path.display()))
    }

    pub fn summary(&self) -> String {
        let lines: Vec<&str> = self
            .placement
            .iter()
            .flat_map(|l| l.lines())
            .map(str::trim)
            .filter(|l| l.contains("placed on") || l.contains("not assigned"))
            .collect();
        format!(
            "{} on {}: {}",
            self.path.display(),
            self.device,
            if lines.is_empty() {
                "ORT reported no placement".into()
            } else {
                lines.join("; ")
            }
        )
    }
}

/// Options for one session.
#[derive(Clone, Debug)]
pub struct Options {
    pub device: Device,
    /// Fail instead of letting ORT put nodes on the CPU (CUDA only).
    pub strict: bool,
    /// CUDA arena cap in bytes (0 = ORT default).
    pub gpu_mem_limit: usize,
    pub intra_threads: usize,
    /// CUDA: use_tf32 (None = ORT's default, which is on in 1.27). On by default here: the SAM
    /// encoder is ~1.6x faster and the masks barely change (spec runtime_notes.tf32).
    pub tf32: Option<bool>,
    /// CUDA: grow the device arena only as requested (kSameAsRequested) instead of in
    /// powers of two; pairs with `Model::release` between clips
    pub shrink_arena: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            device: Device::Cuda(0),
            strict: false,
            gpu_mem_limit: 0,
            intra_threads: 4,
            tf32: Some(true),
            shrink_arena: true,
        }
    }
}

// Serialise session creation so the captured placement lines belong to one session.
static CREATING: Mutex<()> = Mutex::new(());

/// Open `path` on `opts.device`. With CUDA the EP must register (no silent CPU fallback).
pub fn open(env: &Environment, path: &Path, opts: &Options) -> Result<Model> {
    open_inner(env, path, opts, None)
}

/// [`open`] with ONNX Runtime's TensorRT execution provider in front of CUDA (CUDA takes what
/// TensorRT does not). The engine is built on the first open (minutes for a large graph) and
/// cached in a directory under `cache` named after the model and keyed by the ONNX Runtime
/// library (its store path changes with ORT, TensorRT and CUDA) and the model file (path, size,
/// mtime), so any of those changing builds afresh; older directories of the same model are
/// removed. TensorRT >= 11 builds strongly typed: an FP32 graph runs in FP32/TF32, an FP16 graph
/// in FP16. Needs CUDA.
pub fn open_trt(env: &Environment, path: &Path, opts: &Options, cache: &Path) -> Result<Model> {
    ensure!(
        matches!(opts.device, Device::Cuda(_)),
        "TensorRT needs a CUDA device"
    );
    let dir = trt_cache_dir(cache, path)?;
    open_inner(env, path, opts, Some(&dir))
}

fn trt_cache_dir(root: &Path, model: &Path) -> Result<PathBuf> {
    use std::hash::{Hash, Hasher};
    let meta = std::fs::metadata(model).with_context(|| format!("reading {}", model.display()))?;
    let mut h = std::hash::DefaultHasher::new();
    LOADED.get().hash(&mut h);
    model.canonicalize().ok().hash(&mut h);
    meta.len().hash(&mut h);
    meta.modified().ok().hash(&mut h);
    let stem = model
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("model");
    let name = format!("{stem}-{:016x}", h.finish());
    let dir = root.join(&name);
    if !dir.is_dir() {
        // engines of an older library or model file: never read again
        if let Ok(entries) = std::fs::read_dir(root) {
            for e in entries.flatten() {
                let n = e.file_name();
                let n = n.to_string_lossy();
                if n.strip_prefix(stem)
                    .is_some_and(|r| r.len() == 17 && r.starts_with('-'))
                {
                    let _ = std::fs::remove_dir_all(e.path());
                }
            }
        }
        std::fs::create_dir_all(&dir)
            .with_context(|| format!("creating TensorRT cache {}", dir.display()))?;
    }
    Ok(dir)
}

fn open_inner(env: &Environment, path: &Path, opts: &Options, trt: Option<&Path>) -> Result<Model> {
    if !path.is_file() {
        bail!("model {} does not exist", path.display());
    }
    let _guard = CREATING
        .lock()
        .map_err(|_| anyhow!("session lock poisoned"))?;
    if let Ok(mut lines) = PLACEMENT.lock() {
        lines.clear();
    }
    let ctx = || format!("opening {} on {}", path.display(), opts.device);
    let mut b = Session::builder(env)
        .with_context(ctx)?
        .with_optimization_level(GraphOptimizationLevel::All)
        .map_err(|e| anyhow!("{e}"))
        .with_context(ctx)?
        .with_intra_threads(opts.intra_threads)
        .map_err(|e| anyhow!("{e}"))
        .with_context(ctx)?
        .with_log_level(LogLevel::Verbose)
        .map_err(|e| anyhow!("{e}"))
        .with_context(ctx)?;
    match opts.device {
        Device::Cuda(id) => {
            let mut cuda = ep::CUDA::default().with_device_id(id);
            if let Some(tf32) = opts.tf32 {
                cuda = cuda.with_tf32(tf32);
            }
            if opts.gpu_mem_limit > 0 {
                cuda = cuda.with_memory_limit(opts.gpu_mem_limit);
            }
            if opts.gpu_mem_limit > 0 || opts.shrink_arena {
                cuda = cuda.with_arena_extend_strategy(ep::ArenaExtendStrategy::SameAsRequested);
            }
            let mut eps = vec![];
            if let Some(dir) = trt {
                let dir = dir.to_string_lossy();
                eps.push(
                    ep::TensorRT::default()
                        .with_device_id(id)
                        .with_engine_cache(true)
                        .with_engine_cache_path(&dir)
                        .with_timing_cache(true)
                        .with_timing_cache_path(&dir)
                        .build()
                        .error_on_failure(),
                );
            }
            eps.push(cuda.build().error_on_failure());
            b = b
                .with_execution_providers(eps)
                .map_err(|e| anyhow!("{e}"))
                .with_context(|| {
                    format!(
                        "registering the {} execution provider for {}",
                        if trt.is_some() {
                            "TensorRT + CUDA"
                        } else {
                            "CUDA"
                        },
                        path.display()
                    )
                })?;
            if opts.strict {
                b = b
                    .with_disable_cpu_fallback()
                    .map_err(|e| anyhow!("{e}"))
                    .with_context(ctx)?;
            }
        }
        Device::Cpu => {}
    }
    let session = b
        .commit_from_file(path)
        .map_err(|e| anyhow!("{e}"))
        .with_context(ctx)?;
    let placement = PLACEMENT
        .lock()
        .map(|mut l| std::mem::take(&mut *l))
        .unwrap_or_default();
    let run_opts = RunOptions::new().with_context(ctx)?;
    let mut shrink_opts = RunOptions::new().with_context(ctx)?;
    if let Device::Cuda(id) = opts.device {
        shrink_opts
            .set("memory.enable_memory_arena_shrinkage", format!("gpu:{id}"))
            .with_context(ctx)?;
    }
    Ok(Model {
        session,
        run_opts,
        shrink_opts,
        device: opts.device,
        placement,
        path: path.to_owned(),
    })
}
