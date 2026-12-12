//! The plain identity recipe (train_id.main as v3-plain ran it): soft targets from the frozen
//! backbone, context pool + empty-scene rows, prototype init, bucket-share sampling, AdamW with
//! two groups and a warm-up + cosine schedule, val-only model selection, T and threshold on val.

use crate::calib;
use crate::ctx::Context;
use crate::data::{self, EMMA_BUCKETS, Row};
use crate::img::{self, SIZE};
use crate::model::{Model, N_PROTO};
use anyhow::{Context as _, Result, bail, ensure};
use common::HostTensor;
use rand::{Rng, SeedableRng, rngs::SmallRng, seq::SliceRandom};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, sync_channel};
use std::time::{Duration, Instant};
use tch::{Device, Kind, Tensor, nn, nn::OptimizerConfig};

pub const BATCH: usize = 64;
const EVAL_BATCH: usize = 128;
const LR_HEAD: f64 = 1e-3;
const LR_BACKBONE: f64 = 2e-5;
const WD: f64 = 0.05;
const EMPTY_N: usize = 2000;
pub(crate) const TARGET_RECALL: f64 = 0.95;
const PIX: usize = SIZE * SIZE * 3;
pub const BACKBONE: &str = "vit_base_patch14_dinov2.lvd142m";

pub struct Opts {
    pub crops: PathBuf,
    pub out: PathBuf,
    pub pretrained: PathBuf,
    pub seed: u64,
    pub epochs: usize,
    pub samples: usize,
    pub calico_target_cap: Option<f64>,
}

/// The data root (crops.jsonl paths are relative to it).
pub fn data_root() -> PathBuf {
    common::data_dir()
}

fn ms(d: Duration) -> f64 {
    (d.as_secs_f64() * 1e4).round() / 10.0
}

fn mix(seed: u64, k: u64) -> u64 {
    // splitmix64 of (seed, k): an independent stream per sample
    let mut z = seed
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(k.wrapping_add(1).wrapping_mul(0xBF58_476D_1CE4_E5B9));
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

/// u8 HWC 224x224 crops -> the normalised NCHW f32 input on the GPU (ToTensor + Normalize, the
/// same f32 ops).
pub fn to_input(px: &[u8], n: usize, dev: Device) -> Result<Tensor> {
    let mean = Tensor::f_from_slice(&img::MEAN)?
        .f_reshape([1, 3, 1, 1])?
        .f_to_device(dev)?;
    let std = Tensor::f_from_slice(&img::STD)?
        .f_reshape([1, 3, 1, 1])?
        .f_to_device(dev)?;
    let x = Tensor::f_from_slice(px)?
        .f_reshape([n as i64, SIZE as i64, SIZE as i64, 3])?
        .f_to_device(dev)?;
    let x = x
        .f_permute([0, 3, 1, 2])?
        .f_to_kind(Kind::Float)?
        .f_div_scalar(255.0)?;
    Ok(x.f_sub(&mean)?.f_div(&std)?)
}

/// The eval-transform pixels of every path, produced on the rayon pool in batches (in order).
fn eval_loader(paths: Vec<PathBuf>, bs: usize) -> Receiver<Result<Vec<u8>>> {
    let (tx, rx) = sync_channel(4);
    std::thread::spawn(move || {
        for chunk in paths.chunks(bs) {
            let r: Result<Vec<u8>> = chunk
                .par_iter()
                .map(|p| Ok(img::eval_pixels(&img::load_jpeg(p)?).data))
                .collect::<Result<Vec<Vec<u8>>>>()
                .map(|v| v.concat());
            if tx.send(r).is_err() {
                return;
            }
        }
    });
    rx
}

/// Forward-only pass over rows: (teacher features [N*768] or logits [N]); keeps the pixels of
/// rows[keep_from..] when asked (the val cache).
pub(crate) fn eval_pass(
    model: &Model,
    root: &Path,
    rows: &[&Row],
    teacher: bool,
    keep_from: Option<usize>,
) -> Result<(Vec<f32>, Vec<u8>)> {
    let paths: Vec<PathBuf> = rows.iter().map(|r| root.join(&r.path)).collect();
    let rx = eval_loader(paths, EVAL_BATCH);
    let _g = tch::no_grad_guard();
    let (mut out, mut keep) = (vec![], vec![]);
    let mut done = 0;
    for px in rx {
        let px = px?;
        let n = px.len() / PIX;
        let x = to_input(&px, n, model.dev)?;
        let y = if teacher {
            model.teacher(&x, true)?
        } else {
            model.forward(&x, true)?
        };
        out.extend(Vec::<f32>::try_from(&y.f_reshape([-1])?)?);
        if let Some(k) = keep_from {
            for i in 0..n {
                if done + i >= k {
                    keep.extend_from_slice(&px[i * PIX..(i + 1) * PIX]);
                }
            }
        }
        done += n;
    }
    ensure!(
        done == rows.len(),
        "eval pass stopped after {done} of {} crops",
        rows.len()
    );
    Ok((out, keep))
}

/// Logits of cached eval pixels.
fn cached_logits(model: &Model, px: &[u8]) -> Result<Vec<f32>> {
    let _g = tch::no_grad_guard();
    let mut out = vec![];
    for c in px.chunks(EVAL_BATCH * PIX) {
        let x = to_input(c, c.len() / PIX, model.dev)?;
        out.extend(Vec::<f32>::try_from(&model.forward(&x, true)?)?);
    }
    Ok(out)
}

pub struct Prepared {
    pub model: Model,
    pub tr: Vec<Row>,
    pub va: Vec<Row>,
    pub va_px: Vec<u8>,
    pub info: Value,
}

fn teacher_cosines(
    model: &Model,
    root: &Path,
    all: &[&Row],
    tr: &[Row],
) -> Result<(Vec<f32>, Vec<u8>)> {
    let (feats, va_px) = eval_pass(model, root, all, true, Some(tr.len()))?;
    let n_all = all.len();
    let d = feats.len() / n_all;
    let photo: Vec<usize> = (0..tr.len())
        .filter(|&i| tr[i].bucket == "emma/adult_photo")
        .collect();
    ensure!(!photo.is_empty(), "no emma/adult_photo crops in train");
    let mut proto = vec![0f64; d];
    for &i in &photo {
        for (p, &f) in proto.iter_mut().zip(&feats[i * d..(i + 1) * d]) {
            *p += f as f64;
        }
    }
    let nrm = proto
        .iter()
        .map(|v| (v / photo.len() as f64).powi(2))
        .sum::<f64>()
        .sqrt()
        + 1e-8;
    let proto: Vec<f32> = proto
        .iter()
        .map(|v| (v / photo.len() as f64 / nrm) as f32)
        .collect();
    let cos: Vec<f32> = (0..n_all)
        .map(|i| {
            feats[i * d..(i + 1) * d]
                .iter()
                .zip(&proto)
                .map(|(a, b)| a * b)
                .sum()
        })
        .collect();
    Ok((cos, va_px))
}

/// Rows, the pretrained model and the graded soft targets (train_id: "soft targets from the
/// frozen backbone, Emma-photo mean as the reference").
pub fn prepare(o: &Opts) -> Result<Prepared> {
    let root = data_root();
    let rows = data::read_crops(&o.crops)?;
    let (mut tr, mut va): (Vec<Row>, Vec<Row>) = (vec![], vec![]);
    for r in rows {
        match r.split.as_str() {
            "train" => tr.push(r),
            "val" => va.push(r),
            _ => {}
        }
    }
    if !tr.iter().any(|r| r.is_emma) || tr.iter().all(|r| r.is_emma) || va.is_empty() {
        bail!("need Emma and other-cat crops in train, and a val split");
    }
    tch::manual_seed(o.seed as i64);
    let dev = Device::Cuda(0);
    let model = Model::pretrained(&o.pretrained, dev)?;
    let t0 = Instant::now();
    let all: Vec<&Row> = tr.iter().chain(va.iter()).collect();
    let n_all = all.len();
    let cache = crate::teacher_cache::path(&root, o, &all)
        .map_err(|e| {
            eprintln!("[train-id] teacher cache unavailable: {e:#}");
        })
        .ok();
    let cached = cache
        .as_deref()
        .and_then(|path| crate::teacher_cache::load(path, n_all));
    let cache_hit = cached.is_some();
    let (cos, va_px) = if let Some(cos) = cached {
        let mut pixels = Vec::with_capacity(va.len() * PIX);
        let paths = va.iter().map(|r| root.join(&r.path)).collect();
        for batch in eval_loader(paths, EVAL_BATCH) {
            pixels.extend(batch?);
        }
        ensure!(
            pixels.len() == va.len() * PIX,
            "incomplete validation pixel cache"
        );
        (cos, pixels)
    } else {
        let (cos, pixels) = teacher_cosines(&model, &root, &all, &tr)?;
        if let Some(path) = cache
            && let Err(e) = crate::teacher_cache::store(&path, &cos)
        {
            eprintln!("[train-id] could not save teacher cache: {e:#}");
        }
        (cos, pixels)
    };
    let mut reference: Vec<f32> = (0..tr.len())
        .filter(|&i| matches!(tr[i].bucket, "other/other" | "other/homecam") && !tr[i].different)
        .map(|i| cos[i])
        .collect();
    reference.sort_by(|a, b| a.total_cmp(b));
    let ntr = tr.len();
    data::assign_targets(&mut tr, &cos[..ntr], &reference);
    data::assign_targets(&mut va, &cos[ntr..], &reference);
    let mut capped = 0;
    if let Some(cap) = o.calico_target_cap {
        for row in &mut tr {
            if row.other_calico && row.target > cap {
                row.target = cap;
                capped += 1;
            }
        }
    }
    let info = json!({"teacher_cache_hit": cache_hit, "calico_target_cap": o.calico_target_cap, "train_targets_capped": capped, "train": tr.len(), "val": va.len(), "teacher_s": t0.elapsed().as_secs_f64(),
        "teacher_crops_per_s": n_all as f64 / t0.elapsed().as_secs_f64(), "reference_cats": reference.len()});
    Ok(Prepared {
        model,
        tr,
        va,
        va_px,
        info,
    })
}

/// train_id: protos = the normalised mean head embedding of up to 128 crops of each of the
/// first four Emma buckets (seeded shuffle).
pub fn init_protos(model: &mut Model, tr: &[Row], seed: u64) -> Result<()> {
    let root = data_root();
    let mut rng = SmallRng::seed_from_u64(seed);
    let mut pick: Vec<&Row> = vec![];
    for b in EMMA_BUCKETS {
        let mut xs: Vec<&Row> = tr.iter().filter(|r| r.bucket == b).collect();
        xs.shuffle(&mut rng);
        pick.extend(xs.into_iter().take(128));
    }
    let paths: Vec<PathBuf> = pick.iter().map(|r| root.join(&r.path)).collect();
    let _g = tch::no_grad_guard();
    let mut embs = vec![];
    for px in eval_loader(paths, EVAL_BATCH) {
        let px = px?;
        embs.push(model.embed(&to_input(&px, px.len() / PIX, model.dev)?, true)?);
    }
    let e = Tensor::f_cat(&embs, 0)?;
    let mut init = vec![];
    for b in EMMA_BUCKETS.iter().take(N_PROTO as usize) {
        let idx: Vec<i64> = pick
            .iter()
            .enumerate()
            .filter(|(_, r)| r.bucket == *b)
            .map(|(i, _)| i as i64)
            .collect();
        if idx.is_empty() {
            continue;
        }
        let m = e
            .f_index_select(0, &Tensor::f_from_slice(&idx)?.f_to_device(model.dev)?)?
            .f_mean_dim([0i64].as_slice(), false, Kind::Float)?;
        init.push(m.f_div(&m.f_norm()?.f_clamp_min(1e-12)?)?);
    }
    while init.len() < N_PROTO as usize {
        init.push(e.f_select(0, rng.random_range(0..e.size()[0]))?);
    }
    model.set_protos(&Tensor::f_stack(&init, 0)?)
}

/// warm-up (half an epoch) times a cosine to zero (train_id's LambdaLR)
pub fn lr_factor(step: usize, steps: usize, warm: usize) -> f64 {
    let w = ((step + 1) as f64 / warm.max(1) as f64).min(1.0);
    w * 0.5 * (1.0 + (std::f64::consts::PI * (step as f64 / steps.max(1) as f64).min(1.0)).cos())
}

/// torch.multinomial(weights, n, replacement=True)
pub fn draw(w: &[f64], n: usize, rng: &mut SmallRng) -> Vec<usize> {
    let mut acc = 0.0;
    let cum: Vec<f64> = w
        .iter()
        .map(|x| {
            acc += x;
            acc
        })
        .collect();
    (0..n)
        .map(|_| {
            let u = rng.random::<f64>() * acc;
            cum.partition_point(|&c| c <= u).min(w.len() - 1)
        })
        .collect()
}

/// clip_grad_norm_(params, 1.0) without a host sync
fn clip_grad_norm(vars: &[Tensor], max: f64) -> Result<()> {
    let grads: Vec<Tensor> = vars
        .iter()
        .filter_map(|v| v.f_grad().ok())
        .filter(|g| g.defined())
        .collect();
    if grads.is_empty() {
        return Ok(());
    }
    let norms: Vec<Tensor> = grads
        .iter()
        .map(|g| g.f_norm())
        .collect::<std::result::Result<_, _>>()?;
    let total = Tensor::f_stack(&norms, 0)?.f_norm()?;
    let coef = total
        .f_add_scalar(1e-6)?
        .f_reciprocal()?
        .f_mul_scalar(max)?
        .f_clamp_max(1.0)?;
    for mut g in grads {
        let _ = g.f_mul_(&coef)?;
    }
    Ok(())
}

#[derive(Default)]
struct LoaderTime {
    decode_ns: AtomicU64,
    augment_ns: AtomicU64,
}

/// Training batches (x [64*3*224*224], y [64]) for the given draws, built on the rayon pool.
fn train_loader(
    rows: Arc<Vec<Row>>,
    ctx: Arc<Context>,
    draws: Vec<usize>,
    seed: u64,
    time: Arc<LoaderTime>,
) -> Receiver<Result<(Vec<f32>, Vec<f32>)>> {
    let (tx, rx) = sync_channel(4);
    let root = data_root();
    std::thread::spawn(move || {
        for (bi, chunk) in draws.chunks(BATCH).enumerate() {
            let mut x = vec![0f32; chunk.len() * 3 * SIZE * SIZE];
            let r = x
                .par_chunks_mut(3 * SIZE * SIZE)
                .zip(chunk.par_iter().enumerate())
                .try_for_each(|(dst, (j, &i))| -> Result<()> {
                    let mut rng = SmallRng::seed_from_u64(mix(seed, (bi * BATCH + j) as u64));
                    let r = &rows[i];
                    let t0 = Instant::now();
                    let im = if r.empty {
                        None
                    } else {
                        Some(img::load_jpeg(&root.join(&r.path))?)
                    };
                    let t1 = Instant::now();
                    let im = match im {
                        None => ctx.patch(336, 336, 0.9, &mut rng)?,
                        Some(im) => ctx.swap(im, r, &mut rng)?,
                    };
                    let mut v = Vec::with_capacity(dst.len());
                    img::train_transform(im, &mut rng, &mut v)?;
                    dst.copy_from_slice(&v);
                    time.decode_ns
                        .fetch_add((t1 - t0).as_nanos() as u64, Ordering::Relaxed);
                    time.augment_ns
                        .fetch_add(t1.elapsed().as_nanos() as u64, Ordering::Relaxed);
                    Ok(())
                });
            let y: Vec<f32> = chunk.iter().map(|&i| rows[i].target as f32).collect();
            if tx.send(r.map(|_| (x, y))).is_err() {
                return;
            }
        }
    });
    rx
}

fn bucket_medians(s: &[f32], rows: &[Row]) -> BTreeMap<String, f64> {
    let mut d: BTreeMap<String, Vec<f64>> = BTreeMap::new();
    for (&v, r) in s.iter().zip(rows) {
        d.entry(r.bucket.to_string()).or_default().push(v as f64);
    }
    d.into_iter()
        .map(|(k, v)| (k, (calib::median(&v) * 1000.0).round() / 1000.0))
        .collect()
}

fn aurocs(s: &[f32], rows: &[Row]) -> Value {
    let pick = |f: &dyn Fn(&Row) -> bool| -> Vec<f64> {
        s.iter()
            .zip(rows)
            .filter(|(_, r)| f(r))
            .map(|(&v, _)| v as f64)
            .collect()
    };
    let e = pick(&|r| r.is_emma);
    json!({"emma_vs_lookalike": calib::auroc(&e, &pick(&|r| !r.is_emma && r.lookalike)),
           "emma_vs_other": calib::auroc(&e, &pick(&|r| !r.is_emma && !r.lookalike)),
           "emma_vs_all": calib::auroc(&e, &pick(&|r| !r.is_emma))})
}

fn round4(x: f64) -> f64 {
    (x * 1e4).round() / 1e4
}

pub fn optimizer(model: &Model) -> Result<nn::Optimizer> {
    let mut opt = nn::AdamW {
        beta1: 0.9,
        beta2: 0.999,
        wd: WD,
        eps: 1e-8,
        amsgrad: false,
    }
    .build(&model.vs, LR_HEAD)?;
    opt.set_lr_group(0, LR_BACKBONE);
    opt.set_lr_group(1, LR_HEAD);
    Ok(opt)
}

pub fn set_lr(opt: &mut nn::Optimizer, f: f64) {
    opt.set_lr_group(0, LR_BACKBONE * f);
    opt.set_lr_group(1, LR_HEAD * f);
}

/// One optimiser step; -> the loss (a device tensor, not synced).
pub fn step(
    model: &Model,
    opt: &mut nn::Optimizer,
    vars: &[Tensor],
    x: &Tensor,
    y: &Tensor,
    mixed: bool,
) -> Result<Tensor> {
    let logit = model.forward(x, mixed)?;
    let loss =
        logit.f_binary_cross_entropy_with_logits::<Tensor>(y, None, None, tch::Reduction::Mean)?;
    opt.zero_grad();
    loss.f_backward()?;
    clip_grad_norm(vars, 1.0)?;
    opt.step();
    Ok(loss.f_detach()?)
}

fn write_jsonl(path: &Path, rows: impl Iterator<Item = Value>) -> Result<()> {
    let mut f = std::io::BufWriter::new(
        std::fs::File::create(path).with_context(|| format!("creating {}", path.display()))?,
    );
    for r in rows {
        writeln!(f, "{r}")?;
    }
    Ok(())
}

pub fn write_targets(path: &Path, tr: &[Row], va: &[Row]) -> Result<()> {
    write_jsonl(path, tr.iter().chain(va).map(|r| json!({"path": r.path, "split": r.split, "bucket": r.bucket, "target": r.target, "teacher_cos": r.teacher_cos})))
}

/// Distribution summary of augmented training tensors (compared with the Python pipeline by
/// rust/reference/ref_train_id.py augstats): per-channel mean / std, the mean per-sample std
/// (contrast) and the mean absolute horizontal gradient (sharpness).
#[derive(Default)]
struct AugStats {
    n: f64,
    sum: [f64; 3],
    sq: [f64; 3],
    sample_std: f64,
    grad: f64,
}

impl AugStats {
    fn add(&mut self, x: &[f32]) {
        let plane = SIZE * SIZE;
        for s in x.chunks_exact(3 * plane) {
            let mut all = (0.0, 0.0);
            for c in 0..3 {
                let p = &s[c * plane..(c + 1) * plane];
                let (a, b) = p.iter().fold((0.0, 0.0), |(a, b), &v| {
                    (a + v as f64, b + (v as f64).powi(2))
                });
                self.sum[c] += a / plane as f64;
                self.sq[c] += b / plane as f64;
                all = (all.0 + a, all.1 + b);
                let g: f64 = p
                    .as_chunks::<SIZE>()
                    .0
                    .iter()
                    .map(|r| {
                        r.windows(2)
                            .map(|w| (w[1] - w[0]).abs() as f64)
                            .sum::<f64>()
                    })
                    .sum();
                self.grad += g / (SIZE * (SIZE - 1)) as f64 / 3.0;
            }
            let m = all.0 / (3 * plane) as f64;
            self.sample_std += (all.1 / (3 * plane) as f64 - m * m).max(0.0).sqrt();
            self.n += 1.0;
        }
    }

    fn json(&self) -> Value {
        let n = self.n.max(1.0);
        let mean: Vec<f64> = self.sum.iter().map(|s| s / n).collect();
        let std: Vec<f64> = (0..3)
            .map(|c| (self.sq[c] / n - mean[c] * mean[c]).max(0.0).sqrt())
            .collect();
        json!({"n": self.n, "mean": mean, "std": std, "mean_sample_std": self.sample_std / n, "mean_abs_dx": self.grad / n})
    }
}

/// Where the time goes: the eval and the training input pipelines alone (CPU threads), then the
/// GPU alone (synthetic batches: teacher forward at 128, a mixed training step at 64).
pub fn bench(o: &Opts, n: usize) -> Result<Value> {
    let root = data_root();
    let rows = data::read_crops(&o.crops)?;
    let mut tr: Vec<Row> = rows.into_iter().filter(|r| r.split == "train").collect();
    let every = (tr.len() / n.max(1)).max(1);
    let paths: Vec<PathBuf> = tr
        .iter()
        .step_by(every)
        .take(n)
        .map(|r| root.join(&r.path))
        .collect();
    let t0 = Instant::now();
    let mut k = 0;
    for b in eval_loader(paths, EVAL_BATCH) {
        k += b?.len() / PIX;
    }
    let eval_rate = k as f64 / t0.elapsed().as_secs_f64();
    let dataset = o
        .crops
        .parent()
        .and_then(Path::parent)
        .context("crops.jsonl is not under <dataset>/id/")?;
    let (ctx, _) = Context::build(
        &mut tr,
        &root,
        dataset,
        &root.join("cache/id_ctx_rs/plates"),
    )?;
    tr.extend((0..EMPTY_N).map(data::empty_row));
    let w = data::sampler_weights(&tr);
    let draws = draw(&w, n / BATCH * BATCH, &mut SmallRng::seed_from_u64(1));
    let lt = Arc::new(LoaderTime::default());
    let t0 = Instant::now();
    let mut k = 0;
    let mut st = AugStats::default();
    for b in train_loader(Arc::new(tr), Arc::new(ctx), draws, o.seed, lt.clone()) {
        let (x, y) = b?;
        st.add(&x);
        k += y.len();
    }
    let train_rate = k as f64 / t0.elapsed().as_secs_f64();
    let (dec, aug) = (
        lt.decode_ns.load(Ordering::Relaxed) as f64 / 1e9,
        lt.augment_ns.load(Ordering::Relaxed) as f64 / 1e9,
    );
    let vram = common::VramSampler::start();
    tch::manual_seed(0);
    let model = Model::pretrained(&o.pretrained, Device::Cuda(0))?;
    let x = Tensor::f_randn(
        [EVAL_BATCH as i64, 3, SIZE as i64, SIZE as i64],
        (Kind::Float, model.dev),
    )?;
    let teach = |iters: usize| -> Result<f64> {
        let _g = tch::no_grad_guard();
        let t = Instant::now();
        for _ in 0..iters {
            model
                .teacher(&x, true)?
                .f_sum(Kind::Float)?
                .f_double_value(&[])?;
        }
        Ok((iters * EVAL_BATCH) as f64 / t.elapsed().as_secs_f64())
    };
    teach(2)?;
    let teacher_rate = teach(10)?;
    let mut opt = optimizer(&model)?;
    let vars = opt.trainable_variables();
    let xb = x.f_narrow(0, 0, BATCH as i64)?;
    let yb = Tensor::f_rand([BATCH as i64], (Kind::Float, model.dev))?;
    for _ in 0..3 {
        step(&model, &mut opt, &vars, &xb, &yb, true)?.f_double_value(&[])?;
    }
    let t = Instant::now();
    for _ in 0..20 {
        step(&model, &mut opt, &vars, &xb, &yb, true)?.f_double_value(&[])?;
    }
    let step_ms = t.elapsed().as_secs_f64() * 1e3 / 20.0;
    Ok(json!({"threads": rayon::current_num_threads(), "items": n,
        "eval_pipeline_crops_per_s": eval_rate, "train_pipeline_samples_per_s": train_rate,
        "train_pipeline_thread_ms_per_sample": {"decode": 1e3 * dec / k as f64, "context_swap_and_augment": 1e3 * aug / k as f64},
        "train_pipeline_stats": st.json(),
        "gpu_teacher_forward_img_per_s_b128": teacher_rate, "gpu_train_step_ms_b64": step_ms,
        "gpu_train_img_per_s": BATCH as f64 * 1e3 / step_ms, "vram_peak_mib": vram.peak()}))
}

/// (-val balanced BCE, epoch, trainable tensors)
type Best = (f64, usize, Vec<(String, Tensor)>);

pub fn train(o: &Opts) -> Result<Value> {
    let t_all = Instant::now();
    std::fs::create_dir_all(&o.out).with_context(|| format!("creating {}", o.out.display()))?;
    let vram = common::VramSampler::start();
    let Prepared {
        mut model,
        mut tr,
        va,
        va_px,
        info,
    } = prepare(o)?;
    println!("[train-id] {}", json!({"prepare": info}));
    write_targets(&o.out.join("targets.jsonl"), &tr, &va)?;
    let root = data_root();
    let dataset = o
        .crops
        .parent()
        .and_then(Path::parent)
        .context("crops.jsonl is not under <dataset>/id/")?;
    let t0 = Instant::now();
    let (ctx, pool) = Context::build(
        &mut tr,
        &root,
        dataset,
        &root.join("cache/id_ctx_rs/plates"),
    )?;
    println!(
        "[train-id] context pool in {:.1}s: {} plates ({} built), {} Tapo bg frames, {} COCO backgrounds",
        t0.elapsed().as_secs_f64(),
        pool.plates,
        pool.built_plates,
        pool.tapo_bg,
        pool.coco
    );
    tr.extend((0..EMPTY_N).map(data::empty_row));
    init_protos(&mut model, &tr, o.seed)?;
    let w = data::sampler_weights(&tr);
    let mut rng = SmallRng::seed_from_u64(mix(o.seed, u64::MAX));
    let steps_per_epoch = o.samples / BATCH;
    let draws = draw(&w, o.epochs * steps_per_epoch * BATCH, &mut rng);
    let ltime = Arc::new(LoaderTime::default());
    let rows = Arc::new(tr);
    let rx = train_loader(rows.clone(), Arc::new(ctx), draws, o.seed, ltime.clone());
    let mut opt = optimizer(&model)?;
    let vars = opt.trainable_variables();
    let (steps, warm) = (o.epochs * steps_per_epoch, (steps_per_epoch / 2).max(1));
    let va_rows: Vec<(bool, &str)> = va.iter().map(|r| (r.is_emma, r.bucket)).collect();
    let va_t: Vec<f64> = va.iter().map(|r| r.target).collect();
    let va_w = data::bucket_weights(&va);
    let mut best: Option<Best> = None;
    let mut history = vec![];
    let mut s = 0;
    let (mut wait_all, mut step_all, mut val_all) =
        (Duration::ZERO, Duration::ZERO, Duration::ZERO);
    let t_train = Instant::now();
    for ep in 0..o.epochs {
        let (mut tl, mut n, te) = (0.0, 0usize, Instant::now());
        let (mut wait, mut gpu) = (Duration::ZERO, Duration::ZERO);
        let d0 = (
            ltime.decode_ns.load(Ordering::Relaxed),
            ltime.augment_ns.load(Ordering::Relaxed),
        );
        for _ in 0..steps_per_epoch {
            let tw = Instant::now();
            let (xs, ys) = rx.recv().context("the data loader stopped")??;
            let tg = Instant::now();
            wait += tg - tw;
            set_lr(&mut opt, lr_factor(s, steps, warm));
            let x = Tensor::f_from_slice(&xs)?
                .f_reshape([BATCH as i64, 3, SIZE as i64, SIZE as i64])?
                .f_to_device(model.dev)?;
            let y = Tensor::f_from_slice(&ys)?.f_to_device(model.dev)?;
            let loss = step(&model, &mut opt, &vars, &x, &y, true)?;
            tl += loss.f_double_value(&[])? * BATCH as f64;
            n += BATCH;
            gpu += tg.elapsed();
            s += 1;
        }
        let sec = te.elapsed();
        let tv = Instant::now();
        let lg = cached_logits(&model, &va_px)?;
        let bal = calib::weighted_bce(&lg, &va_t, &va_w, 1.0);
        let sv: Vec<f32> = lg.iter().map(|&l| calib::score(l, 1.0)).collect();
        let au = aurocs(&sv, &va);
        val_all += tv.elapsed();
        wait_all += wait;
        step_all += gpu;
        let d1 = (
            ltime.decode_ns.load(Ordering::Relaxed),
            ltime.augment_ns.load(Ordering::Relaxed),
        );
        let rec = json!({"epoch": ep, "train_loss": round4(tl / n.max(1) as f64), "scale": round4(model.scalar("scale")?),
            "bias": round4(model.scalar("bias")?), "sec": (sec.as_secs_f64() * 10.0).round() / 10.0,
            "img_per_s": (n as f64 / sec.as_secs_f64()).round(), "step_ms": ms(gpu / steps_per_epoch.max(1) as u32),
            "loader_wait_s": ms(wait) / 1e3, "decode_thread_s": (d1.0 - d0.0) as f64 / 1e9, "augment_thread_s": (d1.1 - d0.1) as f64 / 1e9,
            "val_s": ms(tv.elapsed()) / 1e3, "val_bal_bce": round4(bal),
            "val_auroc_emma_vs_all": au["emma_vs_all"], "val_auroc_emma_vs_lookalike": au["emma_vs_lookalike"],
            "val_medians": bucket_medians(&sv, &va), "vram_peak_mib": vram.peak()});
        println!("[train-id] {rec}");
        history.push(rec);
        if best.as_ref().is_none_or(|b| -bal > b.0) {
            best = Some((-bal, ep, model.snapshot()?));
        }
    }
    let train_s = t_train.elapsed().as_secs_f64();
    let (_, best_ep, snap) = best.context("no epochs")?;
    model.restore(&snap)?;
    let lg = cached_logits(&model, &va_px)?;
    let t = calib::fit_temperature(&lg, &va_t, &va_w);
    let sv: Vec<f32> = lg.iter().map(|&l| calib::score(l, t)).collect();
    let thr = calib::choose_threshold(&sv, &va_rows, TARGET_RECALL);
    write_jsonl(&o.out.join("val_scores.jsonl"), va.iter().zip(&lg).zip(&sv).map(|((r, &l), &s)| {
        json!({"path": r.path, "bucket": r.bucket, "target": round4(r.target), "logit": round4(l as f64), "score": round4(s as f64)})
    }))?;
    let ck = o.out.join("model.safetensors");
    let mut meta = BTreeMap::new();
    meta.insert("T".to_string(), format!("{t}"));
    meta.insert("threshold".to_string(), format!("{thr}"));
    meta.insert("best_epoch".to_string(), format!("{best_ep}"));
    meta.insert("seed".to_string(), format!("{}", o.seed));
    meta.insert("backbone".to_string(), BACKBONE.to_string());
    meta.insert(
        "recipe".to_string(),
        "train_id plain (v2b recipe)".to_string(),
    );
    if let Some(cap) = o.calico_target_cap {
        meta.insert("calico_target_cap".into(), cap.to_string());
        meta.insert(
            "recipe".into(),
            "v2b with capped other-calico training targets".into(),
        );
    }
    let state: BTreeMap<String, HostTensor> = model.state(t)?;
    common::write_safetensors(&ck, &state, meta)?;
    let cal = json!({"T": t, "threshold": thr, "img_size": SIZE, "backbone": BACKBONE, "checkpoint": ck, "selected_on": "val"});
    std::fs::write(
        o.out.join("calibration.json"),
        serde_json::to_string_pretty(&cal)?,
    )?;
    let dt = (
        ltime.decode_ns.load(Ordering::Relaxed) as f64 / 1e9,
        ltime.augment_ns.load(Ordering::Relaxed) as f64 / 1e9,
    );
    let n_img = (steps * BATCH) as f64;
    let summary = json!({"T": t, "threshold": thr, "best_epoch": best_ep, "weights": ck,
        "val_bucket_medians": bucket_medians(&sv, &va), "val_auroc": aurocs(&sv, &va),
        "timing": {"total_s": t_all.elapsed().as_secs_f64(), "prepare": info, "train_loop_s": train_s,
                   "train_img_per_s": n_img / (train_s - val_all.as_secs_f64()), "step_ms": 1e3 * step_all.as_secs_f64() / steps as f64,
                   "loader_wait_s": wait_all.as_secs_f64(), "val_s": val_all.as_secs_f64(),
                   "decode_thread_s": dt.0, "augment_thread_s": dt.1,
                   "cpu_ms_per_img": 1e3 * (dt.0 + dt.1) / n_img, "threads": rayon::current_num_threads()},
        "vram_peak_mib": vram.peak(), "trainable_params": model.n_trainable(), "seed": o.seed,
        "epochs": o.epochs, "samples_per_epoch": steps_per_epoch * BATCH});
    let mut m = summary.clone();
    m["history"] = json!(history);
    std::fs::write(
        o.out.join("metrics.json"),
        serde_json::to_string_pretty(&m)?,
    )?;
    drop(rows);
    Ok(summary)
}
