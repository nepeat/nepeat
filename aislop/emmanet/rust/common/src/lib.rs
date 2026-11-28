#![forbid(unsafe_code)]
//! Shared spike plumbing: identity fixtures (crops + reference scores), PyTorch checkpoint
//! reading (zip + pickle, no Python), safetensors in and out.

use anyhow::{Context, Result, bail};
use candle_core::pickle::{Object, Stack, TensorInfo};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

pub const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
pub const STD: [f32; 3] = [0.229, 0.224, 0.225];

pub fn emmanet_dir() -> PathBuf {
    std::env::var_os("EMMANET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../..")
                .canonicalize()
                .expect("emmanet dir")
        })
}
pub fn data_dir() -> PathBuf {
    emmanet_dir().join("data")
}
pub fn scratch_dir() -> PathBuf {
    let d = data_dir().join("tmp/rust-train");
    std::fs::create_dir_all(&d).ok();
    d
}

/// One identity fixture crop: the 224x224 RGB crop (after PIL bicubic) normalised to CHW f32, and
/// the python numbers from data/onnx/verify_report.json.
#[derive(Clone, Debug)]
pub struct Crop {
    pub frame: String,
    pub i: usize,
    pub chw: Vec<f32>,
    pub torch_fp32: f32,
    pub torch_bf16: f32,
    pub python_live: f32,
    pub ort_cuda: f32,
}

pub fn read_png_rgb(path: &Path) -> Result<(usize, usize, Vec<u8>)> {
    let f = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut dec = png::Decoder::new(std::io::BufReader::new(f));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut rd = dec.read_info()?;
    let mut buf = vec![0; rd.output_buffer_size().context("png too large")?];
    let info = rd.next_frame(&mut buf)?;
    buf.truncate(info.buffer_size());
    let ch = info.color_type.samples();
    let rgb: Vec<u8> = match ch {
        3 => buf,
        4 => buf
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect(),
        1 => buf.iter().flat_map(|&v| [v, v, v]).collect(),
        _ => bail!("{}: {ch} channels", path.display()),
    };
    Ok((info.width as usize, info.height as usize, rgb))
}

/// (rgb/255 - mean)/std, CHW
pub fn normalise_chw(w: usize, h: usize, rgb: &[u8]) -> Vec<f32> {
    let mut out = vec![0f32; 3 * w * h];
    for y in 0..h {
        for x in 0..w {
            for c in 0..3 {
                let v = rgb[(y * w + x) * 3 + c] as f32 / 255.0;
                out[c * w * h + y * w + x] = (v - MEAN[c]) / STD[c];
            }
        }
    }
    out
}

pub fn load_crops() -> Result<Vec<Crop>> {
    let onnx = data_dir().join("onnx");
    let rep: serde_json::Value =
        serde_json::from_reader(std::fs::File::open(onnx.join("verify_report.json"))?)?;
    let rows = rep["id"]["per_crop"].as_array().context("id.per_crop")?;
    let mut out = vec![];
    for r in rows {
        let frame = r["frame"].as_str().context("frame")?.to_string();
        let i = r["i"].as_u64().context("i")? as usize;
        let (w, h, rgb) = read_png_rgb(
            &onnx
                .join("fixtures/frames")
                .join(&frame)
                .join(format!("crop_{i}.png")),
        )?;
        if (w, h) != (224, 224) {
            bail!("{frame} crop {i} is {w}x{h}");
        }
        let f = |k: &str| r[k].as_f64().unwrap_or(f64::NAN) as f32;
        out.push(Crop {
            frame,
            i,
            chw: normalise_chw(w, h, &rgb),
            torch_fp32: f("torch_fp32"),
            torch_bf16: f("torch_bf16"),
            python_live: f("python_live"),
            ort_cuda: f("ort_cuda"),
        });
    }
    Ok(out)
}

/// A named f32 tensor on the host.
#[derive(Clone, Debug)]
pub struct HostTensor {
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

fn tensor_from_info(
    zip: &mut zip::ZipArchive<std::io::BufReader<std::fs::File>>,
    ti: &TensorInfo,
) -> Result<HostTensor> {
    let mut rd = zip
        .by_name(&ti.path)
        .with_context(|| format!("zip entry {}", ti.path))?;
    // read the whole storage, then gather by the layout's strides (handles views/transposes)
    let shape = ti.layout.shape().dims().to_vec();
    use candle_core::DType as D;
    let mut b = vec![];
    rd.read_to_end(&mut b)?;
    let b = {
        let es = ti.dtype.size_in_bytes();
        let strides = ti.layout.stride();
        let n: usize = shape.iter().product();
        let mut out = Vec::with_capacity(n * es);
        let mut idx = vec![0usize; shape.len()];
        for _ in 0..n {
            let off = ti.layout.start_offset()
                + idx.iter().zip(strides).map(|(i, s)| i * s).sum::<usize>();
            out.extend_from_slice(
                b.get(off * es..(off + 1) * es)
                    .with_context(|| format!("{}: storage too short", ti.name))?,
            );
            for d in (0..shape.len()).rev() {
                idx[d] += 1;
                if idx[d] < shape[d] {
                    break;
                }
                idx[d] = 0;
            }
        }
        out
    };
    let data: Vec<f32> = match ti.dtype {
        D::F32 => b
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| f32::from_le_bytes(*c))
            .collect(),
        D::F16 => b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| half::f16::from_le_bytes(*c).to_f32())
            .collect(),
        D::BF16 => b
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| half::bf16::from_le_bytes(*c).to_f32())
            .collect(),
        D::F64 => b
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| f64::from_le_bytes(*c) as f32)
            .collect(),
        D::I64 => b
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| i64::from_le_bytes(*c) as f32)
            .collect(),
        D::U8 => b.iter().map(|&v| v as f32).collect(),
        d => bail!("{}: dtype {d:?}", ti.name),
    };
    Ok(HostTensor { shape, data })
}

fn unpickle(
    path: &Path,
) -> Result<(
    Object,
    PathBuf,
    zip::ZipArchive<std::io::BufReader<std::fs::File>>,
)> {
    let f = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(f))?;
    let pkl = zip
        .file_names()
        .filter_map(|f| f.ok().map(|f| f.into_owned()))
        .find(|n| n.ends_with("data.pkl"))
        .context("no data.pkl in the zip")?;
    let dir = PathBuf::from(pkl.strip_suffix(".pkl").unwrap());
    let obj = {
        let rd = zip.by_name(&pkl)?;
        let mut rd = std::io::BufReader::new(rd);
        let mut st = Stack::empty();
        st.read_loop(&mut rd)
            .map_err(|e| anyhow::anyhow!("pickle: {e}"))?;
        st.finalize().map_err(|e| anyhow::anyhow!("pickle: {e}"))?
    };
    Ok((obj, dir, zip))
}

/// Walk a whole unpickled checkpoint and collect every tensor with a dotted name. nn.Module
/// objects (pickled as Build{Reduce(class), state dict}) are entered through their _parameters /
/// _buffers / _modules entries, whose names are dropped, so an ultralytics checkpoint's
/// 'model' DetectionModel yields the usual state_dict keys under 'model.'.
fn walk(obj: Object, prefix: &str, dir: &Path, out: &mut Vec<TensorInfo>, depth: usize) {
    if depth > 64 {
        return;
    }
    let join = |k: &str| {
        if prefix.is_empty() {
            k.to_string()
        } else if k.is_empty() {
            prefix.to_string()
        } else {
            format!("{prefix}.{k}")
        }
    };
    match obj {
        Object::Dict(kv) => {
            for (k, v) in kv {
                let key = match &k {
                    Object::Unicode(s) => s.clone(),
                    Object::Int(i) => i.to_string(),
                    _ => continue,
                };
                let is_tensor = matches!(&v, Object::Reduce { .. });
                if is_tensor
                    && let Ok(Some(ti)) =
                        v.clone().into_tensor_info(Object::Unicode(join(&key)), dir)
                {
                    out.push(ti);
                    continue;
                }
                let sub = if matches!(key.as_str(), "_parameters" | "_buffers" | "_modules") {
                    prefix.to_string()
                } else {
                    join(&key)
                };
                walk(v, &sub, dir, out, depth + 1);
            }
        }
        Object::Build { args, .. } => walk(*args, prefix, dir, out, depth + 1),
        Object::Reduce { args, .. } => walk(*args, prefix, dir, out, depth + 1),
        Object::Tuple(v) | Object::List(v) => {
            for (i, x) in v.into_iter().enumerate() {
                // OrderedDict reduce args are lists of (key, value) pairs
                if let Object::Tuple(kv) = &x
                    && kv.len() == 2
                    && let Object::Unicode(_) = &kv[0]
                {
                    walk(
                        Object::Dict(vec![(kv[0].clone(), kv[1].clone())]),
                        prefix,
                        dir,
                        out,
                        depth + 1,
                    );
                    continue;
                }
                walk(x, &join(&i.to_string()), dir, out, depth + 1);
            }
        }
        _ => {}
    }
}

/// Every tensor of a PyTorch checkpoint (torch.save zip format), f32 on the host, by dotted name.
/// key: only names under this top-level key (e.g. "state_dict", "model", "ema"), key prefix stripped.
pub fn read_pt(path: &Path, key: Option<&str>) -> Result<BTreeMap<String, HostTensor>> {
    let (obj, dir, mut zip) = unpickle(path)?;
    let mut infos = vec![];
    walk(obj, "", &dir, &mut infos, 0);
    let mut out = BTreeMap::new();
    for ti in infos {
        let name = match key {
            Some(k) => match ti.name.strip_prefix(&format!("{k}.")) {
                Some(n) => n.to_string(),
                None => continue,
            },
            None => ti.name.clone(),
        };
        let t = tensor_from_info(&mut zip, &ti).with_context(|| ti.name.clone())?;
        out.insert(name, t);
    }
    Ok(out)
}

/// The non-tensor scalars of a checkpoint's top level dict (e.g. "T", "threshold").
pub fn read_pt_scalars(path: &Path) -> Result<BTreeMap<String, f64>> {
    let (obj, _, _) = unpickle(path)?;
    let mut out = BTreeMap::new();
    if let Object::Dict(kv) = obj {
        for (k, v) in kv {
            if let Object::Unicode(k) = k {
                match v {
                    Object::Float(f) => {
                        out.insert(k, f);
                    }
                    Object::Int(i) => {
                        out.insert(k, i as f64);
                    }
                    _ => {}
                }
            }
        }
    }
    Ok(out)
}

pub fn write_safetensors(
    path: &Path,
    ts: &BTreeMap<String, HostTensor>,
    meta: BTreeMap<String, String>,
) -> Result<()> {
    let bytes: Vec<(String, Vec<u8>, Vec<usize>)> = ts
        .iter()
        .map(|(k, t)| {
            (
                k.clone(),
                t.data.iter().flat_map(|v| v.to_le_bytes()).collect(),
                t.shape.clone(),
            )
        })
        .collect();
    let views: Vec<(String, safetensors::tensor::TensorView)> = bytes
        .iter()
        .map(|(k, b, s)| {
            Ok((
                k.clone(),
                safetensors::tensor::TensorView::new(safetensors::Dtype::F32, s.clone(), b)?,
            ))
        })
        .collect::<Result<_>>()?;
    let meta = if meta.is_empty() {
        None
    } else {
        Some(meta.into_iter().collect())
    };
    safetensors::serialize_to_file(views, meta, path)?;
    Ok(())
}

pub fn read_safetensors(
    path: &Path,
) -> Result<(BTreeMap<String, HostTensor>, BTreeMap<String, String>)> {
    let buf = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    let (_, md) = safetensors::SafeTensors::read_metadata(&buf)?;
    let meta: BTreeMap<String, String> = md
        .metadata()
        .clone()
        .map(|m| m.into_iter().collect())
        .unwrap_or_default();
    let st = safetensors::SafeTensors::deserialize(&buf)?;
    let mut out = BTreeMap::new();
    for (k, v) in st.tensors() {
        let data: Vec<f32> = match v.dtype() {
            safetensors::Dtype::F32 => v
                .data()
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| f32::from_le_bytes(*b))
                .collect(),
            safetensors::Dtype::F16 => v
                .data()
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| half::f16::from_le_bytes(*b).to_f32())
                .collect(),
            safetensors::Dtype::BF16 => v
                .data()
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| half::bf16::from_le_bytes(*b).to_f32())
                .collect(),
            d => bail!("{k}: dtype {d:?}"),
        };
        out.insert(
            k.to_string(),
            HostTensor {
                shape: v.shape().to_vec(),
                data,
            },
        );
    }
    Ok((out, meta))
}

/// Identity checkpoint as converted by pt2st: weights + T (+ threshold) in the metadata.
pub struct IdWeights {
    pub t: BTreeMap<String, HostTensor>,
    pub temperature: f32,
    pub threshold: f32,
}

pub fn load_id_weights(path: &Path) -> Result<IdWeights> {
    let (t, meta) = read_safetensors(path)?;
    let temperature = meta.get("T").context("T in metadata")?.parse()?;
    let threshold = meta
        .get("threshold")
        .map(|s| s.parse())
        .transpose()?
        .unwrap_or(0.5);
    Ok(IdWeights {
        t,
        temperature,
        threshold,
    })
}

/// The fixed training batch every framework (and the PyTorch reference) uses: the first n
/// fixture crops, target 0.97 for crops python calls emma (>= threshold), else 0.03.
pub fn train_batch(crops: &[Crop], n: usize, thr: f32) -> (Vec<f32>, Vec<f32>) {
    let mut x = Vec::with_capacity(n * 3 * 224 * 224);
    let mut y = Vec::with_capacity(n);
    for k in 0..n {
        let c = &crops[k % crops.len()];
        x.extend_from_slice(&c.chw);
        y.push(if c.python_live >= thr { 0.97 } else { 0.03 });
    }
    (x, y)
}

pub fn stats(a: &[f32], b: &[f32]) -> serde_json::Value {
    let d: Vec<f64> = a
        .iter()
        .zip(b)
        .map(|(x, y)| (*x as f64 - *y as f64).abs())
        .collect();
    let max = d.iter().cloned().fold(0.0, f64::max);
    let mean = d.iter().sum::<f64>() / d.len().max(1) as f64;
    serde_json::json!({"n": d.len(), "max_abs": max, "mean_abs": mean})
}

/// Samples this process's VRAM (nvidia-smi, every 150 ms) on a thread; peak() = max seen (MiB).
pub struct VramSampler {
    peak: std::sync::Arc<std::sync::atomic::AtomicI64>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
}
impl VramSampler {
    pub fn start() -> Self {
        use std::sync::{Arc, atomic::*};
        let peak = Arc::new(AtomicI64::new(-1));
        let stop = Arc::new(AtomicBool::new(false));
        let (p, s) = (peak.clone(), stop.clone());
        std::thread::spawn(move || {
            while !s.load(Ordering::Relaxed) {
                p.fetch_max(vram_mib(), Ordering::Relaxed);
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        });
        VramSampler { peak, stop }
    }
    pub fn peak(&self) -> i64 {
        self.peak
            .load(std::sync::atomic::Ordering::Relaxed)
            .max(vram_mib())
    }
}
impl Drop for VramSampler {
    fn drop(&mut self) {
        self.stop.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Used VRAM of this process (MiB) as nvidia-smi reports it, or -1.
pub fn vram_mib() -> i64 {
    let pid = std::process::id().to_string();
    let out = std::process::Command::new("nvidia-smi")
        .args([
            "--query-compute-apps=pid,used_memory",
            "--format=csv,noheader,nounits",
        ])
        .output();
    if let Ok(o) = out {
        for l in String::from_utf8_lossy(&o.stdout).lines() {
            let mut it = l.split(',').map(|s| s.trim());
            if it.next() == Some(pid.as_str()) {
                return it.next().and_then(|v| v.parse().ok()).unwrap_or(-1);
            }
        }
    }
    -1
}
