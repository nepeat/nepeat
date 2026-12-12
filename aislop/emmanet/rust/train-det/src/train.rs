//! The training loop of ultralytics' DetectionTrainer for det_v2's recipe: SGD (nesterov,
//! momentum 0.937, three groups, weight decay 5e-4 on conv weights), the iteration schedule of
//! schedule.rs, fp16 autocast with a dynamic loss scale (GradScaler: 2^16, x0.5 on inf/nan,
//! x2 after 2000 clean steps), gradient clipping at norm 10 after unscaling, ModelEMA over
//! parameters and BatchNorm statistics after every optimizer step. The EMA weights are written
//! after each epoch, rounded to fp16 as ultralytics saves them.

use crate::data::{self, Dataset};
use crate::loss;
use crate::model::{self, Yolo};
use crate::schedule::{self, Schedule};
use anyhow::{Context, Result, bail};
use rand::{SeedableRng, rngs::SmallRng};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tch::{Device, Kind, Tensor, nn, nn::OptimizerConfig};

pub const BATCH: usize = 16;
pub const EPOCHS: usize = 5;
const CLIP: f64 = 10.0;
const SCALE_INIT: f64 = 65536.0;
const SCALE_GROWTH_INTERVAL: u32 = 2000;

pub struct Opts {
    pub weights: PathBuf,
    pub train_list: PathBuf,
    pub out: PathBuf,
    pub epochs: usize,
    pub batch: usize,
    pub workers: usize,
    pub seed: u64,
    /// stop after this many iterations (smoke runs)
    pub max_iters: Option<usize>,
    pub amp: bool,
    pub channels_last: bool,
}

/// The torch.amp.GradScaler state.
pub struct Scaler {
    pub scale: f64,
    good: u32,
    pub skipped: u64,
}

impl Scaler {
    pub fn new(enabled: bool) -> Scaler {
        Scaler {
            scale: if enabled { SCALE_INIT } else { 1.0 },
            good: 0,
            skipped: 0,
        }
    }
    fn update(&mut self, finite: bool, enabled: bool) {
        if !enabled {
            return;
        }
        if finite {
            self.good += 1;
            if self.good == SCALE_GROWTH_INTERVAL {
                self.scale *= 2.0;
                self.good = 0;
            }
        } else {
            self.scale *= 0.5;
            self.good = 0;
            self.skipped += 1;
        }
    }
}

/// ModelEMA: fp32 copies of every floating state entry (parameters, BatchNorm mean / var).
pub struct Ema {
    pub t: BTreeMap<String, Tensor>,
    pub updates: u64,
}

impl Ema {
    pub fn new(m: &Yolo) -> Result<Ema> {
        let _g = tch::no_grad_guard();
        let mut t = BTreeMap::new();
        for (k, v) in &m.w {
            if !k.ends_with("num_batches_tracked") {
                t.insert(k.clone(), v.f_detach()?.f_zeros_like()?.f_add(v)?);
            }
        }
        Ok(Ema { t, updates: 0 })
    }
    pub fn update(&mut self, m: &Yolo) -> Result<f64> {
        let _g = tch::no_grad_guard();
        self.updates += 1;
        let d = schedule::ema_decay(self.updates);
        for (k, v) in self.t.iter_mut() {
            let mv = m.w.get(k).with_context(|| format!("model has no {k}"))?;
            let _ = v.f_mul_scalar_(d)?;
            let _ = v.f_add_(&mv.f_detach()?.f_mul_scalar(1.0 - d)?)?;
        }
        Ok(d)
    }
}

// The checkpoint reader widens F16 to F32 when it loads a model. Store the
// rounded values directly, with the same epoch metadata as older checkpoints.
fn save_epoch<'a>(
    out: &Path,
    epoch: usize,
    updates: u64,
    state: impl Iterator<Item = (&'a str, &'a Tensor)>,
) -> Result<()> {
    let mut tensors = Vec::new();
    for (name, tensor) in state {
        let t = tensor
            .f_to_kind(Kind::Half)?
            .f_to_device(Device::Cpu)?
            .f_contiguous()?;
        let shape: Vec<usize> = t.size().into_iter().map(|d| d as usize).collect();
        let mut data = vec![0; 2 * t.numel()];
        t.f_copy_data_u8(&mut data, t.numel())?;
        #[cfg(target_endian = "big")]
        for sample in data.chunks_exact_mut(2) {
            sample.swap(0, 1);
        }
        tensors.push((name, shape, data));
    }
    let views = tensors
        .iter()
        .map(|(name, shape, data)| {
            let view =
                safetensors::tensor::TensorView::new(safetensors::Dtype::F16, shape.clone(), data)?;
            Ok((*name, view))
        })
        .collect::<Result<Vec<_>>>()?;
    let meta = [
        ("epoch".into(), epoch.to_string()),
        ("ema_updates".into(), updates.to_string()),
    ];
    let path = out.join(format!("ema_e{epoch}.safetensors"));
    safetensors::serialize_to_file(views, Some(meta.into()), &path)?;

    // Publish latest by rename. Readers can keep the previous inode open.
    let staging = tempfile::tempdir_in(out)?;
    let latest = staging.path().join("latest");
    if std::fs::hard_link(&path, &latest).is_err() {
        std::fs::copy(&path, &latest)
            .context("publishing latest checkpoint on a separate inode")?;
    }
    std::fs::rename(latest, out.join("ema.safetensors"))?;
    Ok(())
}

pub fn optimizer(m: &Yolo, batch: usize) -> Result<nn::Optimizer> {
    let mut opt = nn::Sgd {
        momentum: schedule::MOMENTUM,
        dampening: 0.0,
        wd: 0.0,
        nesterov: true,
    }
    .build(&m.vs, schedule::LR0)?;
    opt.set_weight_decay_group(0, schedule::weight_decay(batch));
    opt.set_weight_decay_group(1, 0.0);
    opt.set_weight_decay_group(2, 0.0);
    Ok(opt)
}

/// The images of a batch on the device as float / 255 (DetectionTrainer.preprocess_batch).
fn to_input(px: &[u8], n: usize, dev: Device, channels_last: bool) -> Result<Tensor> {
    let s = data::IMGSZ as i64;
    let x = Tensor::f_from_slice(px)?
        .f_reshape([n as i64, 3, s, s])?
        .f_to_device(dev)?;
    // Materialize interleaved bytes, then view them with logical NCHW axes.
    // cuDNN chooses its channels-last kernels from the resulting strides.
    let x = if channels_last {
        x.f_permute([0, 2, 3, 1])?
            .f_contiguous()?
            .f_permute([0, 3, 1, 2])?
    } else {
        x
    };
    Ok(x.f_to_kind(Kind::Float)?.f_div_scalar(255.0)?)
}

/// clip_grad_norm_ over the gradients (after unscaling): the total norm before clipping.
fn unscale_and_clip(params: &[(String, Tensor)], inv_scale: f64) -> Result<f64> {
    let _g = tch::no_grad_guard();
    let mut grads = vec![];
    for (_, p) in params {
        let g = p.f_grad()?;
        if g.defined() {
            grads.push(g);
        }
    }
    if grads.is_empty() {
        return Ok(0.0);
    }
    let mut norms = vec![];
    for g in grads.iter_mut() {
        if inv_scale != 1.0 {
            let _ = g.f_mul_scalar_(inv_scale)?;
        }
        norms.push(g.f_norm()?);
    }
    let total = Tensor::f_stack(&norms, 0)?.f_norm()?;
    let tn = total.f_double_value(&[])?;
    if tn.is_finite() {
        let coef = (CLIP / (tn + 1e-6)).min(1.0);
        if coef < 1.0 {
            for g in grads.iter_mut() {
                let _ = g.f_mul_scalar_(coef)?;
            }
        }
    }
    Ok(tn)
}

/// One optimizer step with the iteration's group settings: unscale, clip, step unless the
/// gradients are not finite, scaler update, zero the gradients, EMA update.
pub fn optimizer_step(
    m: &Yolo,
    opt: &mut nn::Optimizer,
    params: &[(String, Tensor)],
    sc: &mut Scaler,
    ema: &mut Ema,
    amp: bool,
) -> Result<(f64, f64)> {
    let norm = unscale_and_clip(params, 1.0 / sc.scale)?;
    let finite = norm.is_finite();
    if finite {
        opt.step();
    }
    sc.update(finite, amp);
    opt.zero_grad();
    let d = ema.update(m)?;
    Ok((norm, d))
}

pub fn set_groups(opt: &mut nn::Optimizer, it: &schedule::Iter) {
    for g in 0..3 {
        opt.set_lr_group(g, it.lr[g]);
        opt.set_momentum_group(g, it.momentum);
    }
}

/// Forward + loss (under fp16 autocast when amp) and the backward of the scaled loss. The
/// loss items (box, cls, dfl) are returned detached, on the device.
pub fn forward_backward(
    m: &Yolo,
    x: &Tensor,
    gt: &Tensor,
    scale: f64,
    amp: bool,
) -> Result<Tensor> {
    let run = || -> Result<loss::LossOut> {
        let h = m.forward(x, true)?;
        loss::detection_loss(&h, gt)
    };
    // torch's own CUDA autocast (fp16 by default), as torch.autocast("cuda") in ultralytics
    let o = if amp {
        tch::autocast(true, run)?
    } else {
        run()?
    };
    let total = if scale != 1.0 {
        o.total.f_mul_scalar(scale)?
    } else {
        o.total.shallow_clone()
    };
    total.f_backward()?;
    Ok(o.items)
}

fn write_jsonl(f: &mut std::fs::File, v: &Value) -> Result<()> {
    writeln!(f, "{v}")?;
    f.flush()?;
    Ok(())
}

fn secs(d: Duration) -> f64 {
    (d.as_secs_f64() * 1000.0).round() / 1000.0
}

pub fn train(o: &Opts) -> Result<Value> {
    let dev = if tch::Cuda::is_available() {
        Device::Cuda(0)
    } else {
        bail!("training needs CUDA")
    };
    tch::Cuda::cudnn_set_benchmark(true);
    std::fs::create_dir_all(&o.out).with_context(|| format!("creating {}", o.out.display()))?;
    let t0 = Instant::now();
    let (ds, dropped) = Dataset::load(&o.train_list, model::NC as usize)?;
    let n = ds.files.len();
    let n_bg = ds.labels.iter().filter(|l| l.is_empty()).count();
    eprintln!(
        "[train-det] {n} train images ({n_bg} backgrounds, {} dropped) in {:.1} s",
        dropped.len(),
        t0.elapsed().as_secs_f64()
    );
    let ds = Arc::new(ds);
    let state = crate::load_state(&o.weights)?;
    let m = Yolo::from_state(&state, dev)?;
    let params = m.params();
    let mut opt = optimizer(&m, o.batch)?;
    let mut ema = Ema::new(&m)?;
    let mut sc = Scaler::new(o.amp);
    let mut sched = Schedule::new(n, o.batch, o.epochs);
    let mut log = std::fs::File::create(o.out.join("log.jsonl"))?;
    let info = json!({"weights": o.weights, "train_list": o.train_list, "images": n, "backgrounds": n_bg, "dropped": dropped,
        "batch": o.batch, "epochs": o.epochs, "nb": sched.nb, "nw": sched.nw, "workers": o.workers, "seed": o.seed, "amp": o.amp, "channels_last": o.channels_last,
        "weight_decay": schedule::weight_decay(o.batch)});
    write_jsonl(&mut log, &json!({"info": info}))?;
    let mut rng = SmallRng::seed_from_u64(o.seed);
    let mut epochs = vec![];
    let mut iters = 0usize;
    let mut stop = false;
    for epoch in 0..o.epochs {
        let te = Instant::now();
        let order = data::shuffled(n, &mut rng);
        let first = sched.at(epoch, 0);
        let rx = data::epoch_loader(
            ds.clone(),
            order,
            o.batch,
            o.workers,
            first.mosaic,
            o.seed.wrapping_add(1000 * epoch as u64 + 1),
        );
        let mut tsum = Tensor::f_zeros([3], (Kind::Float, dev))?;
        let (mut wait, mut gpu) = (Duration::ZERO, Duration::ZERO);
        let mut seen = 0usize;
        for i in 0..sched.nb {
            let it = if i == 0 {
                first.clone()
            } else {
                sched.at(epoch, i)
            };
            let tw = Instant::now();
            let b = rx.recv().context("loader stopped")??;
            wait += tw.elapsed();
            let tg = Instant::now();
            let x = to_input(&b.px, b.n, dev, o.channels_last)?;
            let gt = loss::pad_labels(&b.labels)?.f_to_device(dev)?;
            set_groups(&mut opt, &it);
            let items = forward_backward(&m, &x, &gt, sc.scale, o.amp)?;
            tsum = tsum.f_add(&items)?;
            seen += 1;
            let mut rec = None;
            if it.step {
                let (norm, d) = optimizer_step(&m, &mut opt, &params, &mut sc, &mut ema, o.amp)?;
                rec = Some((norm, d));
            }
            gpu += tg.elapsed();
            iters += 1;
            if i % 50 == 0 || i + 1 == sched.nb || o.max_iters.is_some_and(|k| iters >= k) {
                let it_items = Vec::<f32>::try_from(&items)?;
                let mean =
                    Vec::<f64>::try_from(tsum.f_div_scalar(seen as f64)?.f_to_kind(Kind::Double)?)?;
                let el = te.elapsed().as_secs_f64();
                let v = json!({"epoch": epoch, "i": i, "ni": it.ni, "loss": it_items, "tloss": mean, "lr": it.lr, "momentum": it.momentum,
                    "accumulate": it.accumulate, "scale": sc.scale, "grad_norm": rec.map(|r| r.0), "ema_updates": ema.updates,
                    "it_s": (i + 1) as f64 / el, "data_wait_s": secs(wait), "gpu_s": secs(gpu), "mosaic": it.mosaic,
                    "vram_mib": common::vram_mib()});
                eprintln!("[train-det] {v}");
                write_jsonl(&mut log, &v)?;
            }
            if o.max_iters.is_some_and(|k| iters >= k) {
                stop = true;
                break;
            }
        }
        let mean = Vec::<f64>::try_from(
            tsum.f_div_scalar(seen.max(1) as f64)?
                .f_to_kind(Kind::Double)?,
        )?;
        let state =
            m.w.iter()
                .map(|(k, v)| (k.as_str(), ema.t.get(k).unwrap_or(v)));
        save_epoch(&o.out, epoch + 1, ema.updates, state)?;
        let e = json!({"epoch": epoch + 1, "iters": seen, "train/box_loss": mean[0], "train/cls_loss": mean[1], "train/dfl_loss": mean[2],
            "lr": [opt_lr(&sched, epoch)], "s": secs(te.elapsed()), "data_wait_s": secs(wait), "gpu_s": secs(gpu),
            "ema_updates": ema.updates, "loss_scale": sc.scale, "skipped_steps": sc.skipped});
        eprintln!("[train-det] epoch {e}");
        write_jsonl(&mut log, &json!({"epoch_end": e}))?;
        epochs.push(e);
        if stop {
            break;
        }
    }
    let out = json!({"info": info, "epochs": epochs, "seconds": secs(t0.elapsed()), "checkpoint": o.out.join("ema.safetensors")});
    std::fs::write(
        o.out.join("metrics.json"),
        serde_json::to_string_pretty(&out)?,
    )?;
    Ok(out)
}

fn opt_lr(s: &Schedule, epoch: usize) -> f64 {
    schedule::LR0 * schedule::lf(epoch, s.epochs)
}

/// Loader throughput alone (images/s), mosaic on.
pub fn bench_data(list: &Path, n_batches: usize, workers: usize, batch: usize) -> Result<Value> {
    let (ds, _) = Dataset::load(list, model::NC as usize)?;
    let n = ds.files.len();
    let ds = Arc::new(ds);
    let mut rng = SmallRng::seed_from_u64(0);
    let mut order = data::shuffled(n, &mut rng);
    order.truncate(n_batches * batch);
    let mut res = serde_json::Map::new();
    for mosaic in [true, false] {
        let t = Instant::now();
        let rx = data::epoch_loader(ds.clone(), order.clone(), batch, workers, mosaic, 1);
        let mut k = 0;
        for b in rx.iter() {
            k += b?.n;
        }
        let s = t.elapsed().as_secs_f64();
        res.insert(
            if mosaic { "mosaic" } else { "letterbox" }.into(),
            json!({"images": k, "s": s, "images_per_s": k as f64 / s}),
        );
    }
    Ok(json!({"workers": workers, "batch": batch, "results": res}))
}

/// Speed of a training step alone (one fixed batch, fp16 autocast), it/s at the given batch.
pub fn bench_step(
    weights: &Path,
    list: &Path,
    batch: usize,
    iters: usize,
    channels_last: bool,
) -> Result<Value> {
    let dev = Device::Cuda(0);
    tch::Cuda::cudnn_set_benchmark(true);
    let (ds, _) = Dataset::load(list, model::NC as usize)?;
    let ds = Arc::new(ds);
    let rx = data::epoch_loader(ds, (0..batch).collect(), batch, 1, true, 0);
    let b = rx.recv().context("loader")??;
    let m = Yolo::from_state(&crate::load_state(weights)?, dev)?;
    let params = m.params();
    let mut opt = optimizer(&m, batch)?;
    let mut ema = Ema::new(&m)?;
    let mut sc = Scaler::new(true);
    let x = to_input(&b.px, b.n, dev, channels_last)?;
    let gt = loss::pad_labels(&b.labels)?.f_to_device(dev)?;
    let vram = common::VramSampler::start();
    let sync = || tch::Cuda::synchronize(0);
    // (forward, loss, backward, optimizer step) per iteration, synchronised; the optimizer
    // steps every 4th iteration (accumulate 4 at batch 16)
    let mut phases: Vec<[f64; 4]> = vec![];
    for k in 0..iters + 5 {
        sync();
        let t0 = Instant::now();
        let h = tch::autocast(true, || m.forward(&x, true))?;
        sync();
        let t1 = Instant::now();
        let o = tch::autocast(true, || loss::detection_loss(&h, &gt))?;
        sync();
        let t2 = Instant::now();
        o.total.f_mul_scalar(sc.scale)?.f_backward()?;
        sync();
        let t3 = Instant::now();
        if k % 4 == 3 {
            optimizer_step(&m, &mut opt, &params, &mut sc, &mut ema, true)?;
        }
        sync();
        let t4 = Instant::now();
        if k >= 5 {
            let d = |a: Instant, b: Instant| (b - a).as_secs_f64();
            phases.push([d(t0, t1), d(t1, t2), d(t2, t3), d(t3, t4)]);
        }
    }
    let mean = |j: usize| phases.iter().map(|p| p[j]).sum::<f64>() / phases.len().max(1) as f64;
    let total: f64 = (0..4).map(mean).sum();
    Ok(
        json!({"batch": batch, "iters": iters, "channels_last": channels_last, "input_stride": x.stride(), "mean_s": total, "it_s": 1.0 / total, "images_s": batch as f64 / total,
        "phases_mean_s": {"forward": mean(0), "loss": mean(1), "backward": mean(2), "optimizer_and_ema_per_iter": mean(3)},
        "peak_vram_mib": vram.peak()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn channels_last_changes_strides_and_preserves_pixels() -> Result<()> {
        let side = data::IMGSZ;
        let px: Vec<u8> = (0..3 * side * side).map(|i| (i % 251) as u8).collect();
        let plain = to_input(&px, 1, Device::Cpu, false)?;
        let interleaved = to_input(&px, 1, Device::Cpu, true)?;
        assert_eq!(interleaved.stride()[1..], [1, side as i64 * 3, 3]);
        assert!(plain.f_equal(&interleaved)?);
        Ok(())
    }

    #[test]
    fn compact_epochs_keep_values_and_latest_checkpoint() -> Result<()> {
        use std::os::unix::fs::MetadataExt;

        let dir = tempfile::tempdir()?;
        let out = dir.path();
        let name = "weight";
        let latest = out.join("ema.safetensors");
        std::fs::write(&latest, b"older standalone checkpoint")?;
        for epoch in 1..=2 {
            let t = Tensor::f_from_slice(&[epoch as f32, 0.3333])?;
            save_epoch(out, epoch, 11, std::iter::once((name, &t)))?;
            let numbered = out.join(format!("ema_e{epoch}.safetensors"));
            assert_eq!(numbered.metadata()?.ino(), latest.metadata()?.ino());
            let (state, meta) = common::read_safetensors(&latest)?;
            assert_eq!(state[name].data, [epoch as f32, 0.33325195]);
            assert_eq!(meta["epoch"], epoch.to_string());
            assert_eq!(meta["ema_updates"], "11");
            let bytes = std::fs::read(&latest)?;
            let saved = safetensors::SafeTensors::deserialize(&bytes)?;
            assert_eq!(saved.tensor(name)?.dtype(), safetensors::Dtype::F16);
        }
        let (first, _) = common::read_safetensors(&out.join("ema_e1.safetensors"))?;
        assert_eq!(first[name].data[0], 1.0);
        Ok(())
    }

    #[test]
    fn scaler_backs_off_and_grows() {
        let mut s = Scaler::new(true);
        assert_eq!(s.scale, 65536.0);
        s.update(false, true);
        assert_eq!((s.scale, s.skipped), (32768.0, 1));
        for _ in 0..SCALE_GROWTH_INTERVAL - 1 {
            s.update(true, true);
        }
        assert_eq!(s.scale, 32768.0);
        s.update(true, true);
        assert_eq!(s.scale, 65536.0);
        let mut off = Scaler::new(false);
        off.update(false, false);
        assert_eq!((off.scale, off.skipped), (1.0, 0));
    }
}
