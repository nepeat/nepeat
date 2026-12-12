//! Model execution for the evaluations, through emmanet-rt: a bounded CPU pipeline (decode +
//! preprocess on many threads) feeding batched ONNX Runtime calls, with timings and GPU samples.

use anyhow::{Context, Result, anyhow, bail};
use emmanet_rt::{
    Models,
    detect::{self, Det},
    engine::{Device, Options},
    identity,
    image::Rgb,
};
use image::ImageDecoder;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    path::Path,
    process::Command,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

/// Decode an image file to 8-bit RGB. `orient`: apply the EXIF orientation (what cv2.imread and
/// `labels.open_image` do; the det/e2e frames); without it, like PIL `Image.open().convert("RGB")`
/// (the identity crops). JPEGs go through libjpeg-turbo (islow IDCT, fancy upsampling: what Pillow
/// and OpenCV run, so the pixels are bit-identical); other formats, and JPEGs libjpeg-turbo cannot
/// turn into RGB (CMYK), through the `image` crate.
pub fn load_rgb(path: &Path, orient: bool) -> Result<Rgb> {
    let ctx = || format!("decoding {}", path.display());
    let bytes = std::fs::read(path).with_context(ctx)?;
    let reader = || {
        image::ImageReader::new(std::io::Cursor::new(&bytes[..]))
            .with_guessed_format()
            .with_context(ctx)
    };
    let orientation = if orient {
        reader()?
            .into_decoder()
            .ok()
            .and_then(|mut d| d.orientation().ok())
    } else {
        None
    };
    let mut img = match bytes
        .starts_with(&[0xFF, 0xD8])
        .then(|| turbojpeg::decompress(&bytes, turbojpeg::PixelFormat::RGB))
    {
        Some(Ok(t)) => {
            let (w, h) = (t.width, t.height);
            let mut px = t.pixels;
            if t.pitch != w * 3 {
                px = px
                    .chunks(t.pitch)
                    .flat_map(|r| r[..w * 3].to_vec())
                    .collect();
            }
            let buf = image::RgbImage::from_raw(w as u32, h as u32, px).with_context(|| {
                format!("{}: libjpeg-turbo returned a short buffer", path.display())
            })?;
            image::DynamicImage::ImageRgb8(buf)
        }
        Some(Err(_)) if orient => cmyk_like_opencv(&bytes).with_context(ctx)?,
        _ => {
            let dec = reader()?.into_decoder().with_context(ctx)?;
            image::DynamicImage::from_decoder(dec).with_context(ctx)?
        }
    };
    if let Some(o) = orientation {
        img.apply_orientation(o);
    }
    let rgb = img.to_rgb8();
    let (w, h) = (rgb.width() as usize, rgb.height() as usize);
    Rgb::new(w, h, rgb.into_raw()).with_context(ctx)
}

/// (width, height) of the frame cv2.imread returns (EXIF orientations 5-8 swap the sides),
/// from the header only.
pub fn frame_size(path: &Path) -> Result<(usize, usize)> {
    let ctx = || format!("reading the header of {}", path.display());
    let mut dec = image::ImageReader::open(path)
        .with_context(ctx)?
        .with_guessed_format()
        .with_context(ctx)?
        .into_decoder()
        .with_context(ctx)?;
    let (w, h) = dec.dimensions();
    let swap = matches!(
        dec.orientation(),
        Ok(image::metadata::Orientation::Rotate90
            | image::metadata::Orientation::Rotate270
            | image::metadata::Orientation::Rotate90FlipH
            | image::metadata::Orientation::Rotate270FlipH)
    );
    Ok(if swap {
        (h as usize, w as usize)
    } else {
        (w as usize, h as usize)
    })
}

/// eval_det.predict's letterbox per image: it hands ultralytics `chunk` paths per call, which
/// become ONE batch, and a batch of mixed original shapes is letterboxed to the full square
/// (LetterBox auto=False) instead of the minimal rectangle. -> true = square for that image.
pub fn eval_det_square(paths: &[std::path::PathBuf], chunk: usize) -> Result<Vec<bool>> {
    use rayon::prelude::*;
    let sizes = paths
        .par_iter()
        .map(|p| frame_size(p))
        .collect::<Result<Vec<_>>>()?;
    Ok(sizes
        .chunks(chunk.max(1))
        .flat_map(|c| {
            let mixed = c.iter().any(|s| *s != c[0]);
            vec![mixed; c.len()]
        })
        .collect())
}

/// A CMYK JPEG the way cv2.imread reads it: libjpeg-turbo's CMYK samples, then OpenCV's
/// icvCvt_CMYK2BGR_8u_C4C3R (Adobe-inverted CMYK: v = k - ((255 - v) * k >> 8)).
fn cmyk_like_opencv(bytes: &[u8]) -> Result<image::DynamicImage> {
    let t =
        turbojpeg::decompress(bytes, turbojpeg::PixelFormat::CMYK).context("libjpeg-turbo CMYK")?;
    let (w, h) = (t.width, t.height);
    let mut px = Vec::with_capacity(w * h * 3);
    for row in t.pixels.chunks(t.pitch).take(h) {
        for p in row[..w * 4].as_chunks::<4>().0 {
            let k = i32::from(p[3]);
            for &v in &p[..3] {
                px.push((k - (((255 - i32::from(v)) * k) >> 8)) as u8);
            }
        }
    }
    let buf = image::RgbImage::from_raw(w as u32, h as u32, px).context("CMYK buffer")?;
    Ok(image::DynamicImage::ImageRgb8(buf))
}

/// Session options for evaluation: CUDA (or CPU), an arena cap, TF32 off unless asked.
pub fn options(cpu: bool, tf32: bool, gpu_mem_mib: usize) -> Options {
    Options {
        device: if cpu { Device::Cpu } else { Device::Cuda(0) },
        strict: false,
        gpu_mem_limit: gpu_mem_mib << 20,
        intra_threads: 4,
        tf32: Some(tf32),
        shrink_arena: true,
    }
}

pub fn load_models(dir: &Path, opts: &Options, det_fp16: bool, id_fp16: bool) -> Result<Models> {
    let m = Models::load_choice(
        dir,
        None,
        opts,
        &emmanet_rt::pipeline::Choice {
            det_fp16,
            id_fp16,
            ..Default::default()
        },
    )
    .with_context(|| format!("loading models from {}", dir.display()))?;
    for d in &m.spec.defaulted {
        eprintln!("[emmanet-eval] spec fallback: {d}");
    }
    for p in m.placement() {
        eprintln!("[emmanet-eval] {p}");
    }
    Ok(m)
}

// ---------------------------------------------------------------- timings + GPU samples

/// Where the time went. CPU stages are summed over worker threads (thread-seconds); model and
/// postprocess are wall time on the GPU-feeding thread.
#[derive(Clone, Debug, Default)]
pub struct Timing {
    pub items: usize,
    pub batches: usize,
    pub batch: usize,
    pub threads: usize,
    pub decode: Duration,
    pub preprocess: Duration,
    pub model: Duration,
    pub postprocess: Duration,
    /// time the GPU thread waited for the CPU workers
    pub starved: Duration,
    pub wall: Duration,
    pub metrics: Duration,
}

impl Timing {
    pub fn to_json(&self) -> Value {
        let s = |d: Duration| (d.as_secs_f64() * 1e3).round() / 1e3;
        json!({
            "items": self.items, "batches": self.batches, "batch": self.batch, "threads": self.threads,
            "items_per_s": self.items as f64 / self.wall.as_secs_f64().max(1e-9),
            "wall_s": s(self.wall), "decode_thread_s": s(self.decode), "preprocess_thread_s": s(self.preprocess),
            "model_s": s(self.model), "postprocess_s": s(self.postprocess), "gpu_thread_waiting_s": s(self.starved),
            "metrics_s": s(self.metrics),
        })
    }
}

/// nvidia-smi samples (whole GPU, and this process's memory) every `period`.
pub struct GpuSampler {
    stop: Arc<AtomicBool>,
    samples: Arc<Mutex<Vec<(f64, f64, f64)>>>,
    handle: Option<std::thread::JoinHandle<()>>,
    pub baseline: Value,
}

fn smi_once() -> Option<(f64, f64, f64)> {
    let out = Command::new("nvidia-smi")
        .args([
            "--query-gpu=utilization.gpu,memory.used",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .ok()?;
    let line = String::from_utf8_lossy(&out.stdout);
    let mut f = line
        .lines()
        .next()?
        .split(',')
        .map(|v| v.trim().parse::<f64>().ok());
    let (u, m) = (f.next()??, f.next()??);
    let apps = Command::new("nvidia-smi")
        .args([
            "--query-compute-apps=pid,used_memory",
            "--format=csv,noheader,nounits",
        ])
        .output()
        .ok()?;
    let me = std::process::id().to_string();
    let own = String::from_utf8_lossy(&apps.stdout)
        .lines()
        .filter_map(|l| l.split_once(','))
        .filter(|(p, _)| p.trim() == me)
        .filter_map(|(_, v)| v.trim().parse::<f64>().ok())
        .sum();
    Some((u, m, own))
}

impl GpuSampler {
    /// A 2 s baseline (the load of the other jobs) first, then samples until `finish`.
    pub fn start(period: Duration) -> GpuSampler {
        let base: Vec<(f64, f64, f64)> = (0..4)
            .filter_map(|_| {
                std::thread::sleep(Duration::from_millis(500));
                smi_once()
            })
            .collect();
        let others = Command::new("nvidia-smi")
            .args([
                "--query-compute-apps=used_memory",
                "--format=csv,noheader,nounits",
            ])
            .output()
            .map(|o| {
                String::from_utf8_lossy(&o.stdout)
                    .lines()
                    .filter(|l| !l.trim().is_empty())
                    .count()
            })
            .unwrap_or(0);
        let baseline = json!({
            "samples": base.len(),
            "util_mean": base.iter().map(|s| s.0).sum::<f64>() / (base.len().max(1) as f64),
            "mem_used_mib": base.iter().map(|s| s.1).fold(0.0, f64::max),
            "other_compute_processes": others,
        });
        let stop = Arc::new(AtomicBool::new(false));
        let samples = Arc::new(Mutex::new(vec![]));
        let (st, sa) = (stop.clone(), samples.clone());
        let handle = std::thread::spawn(move || {
            while !st.load(Ordering::Relaxed) {
                if let Some(s) = smi_once()
                    && let Ok(mut v) = sa.lock()
                {
                    v.push(s);
                }
                std::thread::sleep(period);
            }
        });
        GpuSampler {
            stop,
            samples,
            handle: Some(handle),
            baseline,
        }
    }

    pub fn finish(mut self) -> Value {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
        let v = self.samples.lock().map(|v| v.clone()).unwrap_or_default();
        let n = v.len().max(1) as f64;
        json!({
            "baseline_before_load": self.baseline,
            "samples": v.len(),
            "util_mean": v.iter().map(|s| s.0).sum::<f64>() / n,
            "util_max": v.iter().map(|s| s.0).fold(0.0, f64::max),
            "mem_used_max_mib": v.iter().map(|s| s.1).fold(0.0, f64::max),
            "own_mem_max_mib": v.iter().map(|s| s.2).fold(0.0, f64::max),
        })
    }
}

// ---------------------------------------------------------------- the bounded pipeline

/// `prep(i)` for i in 0..n on `threads` workers; results reach `consume` on this thread through
/// a channel of `cap` slots (in completion order). The first error stops everything.
pub fn pipeline<T: Send>(
    n: usize,
    threads: usize,
    cap: usize,
    prep: impl Fn(usize) -> Result<T> + Sync,
    mut consume: impl FnMut(usize, T) -> Result<()>,
) -> Result<Duration> {
    let next = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let (tx, rx) = mpsc::sync_channel::<(usize, Result<T>)>(cap.max(1));
    let mut waited = Duration::ZERO;
    std::thread::scope(|sc| -> Result<()> {
        for _ in 0..threads.max(1) {
            let tx = tx.clone();
            let (next, stop, prep) = (&next, &stop, &prep);
            sc.spawn(move || {
                while !stop.load(Ordering::Relaxed) {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= n {
                        break;
                    }
                    if tx.send((i, prep(i))).is_err() {
                        break;
                    }
                }
            });
        }
        drop(tx);
        let res = (|| -> Result<()> {
            for _ in 0..n {
                let t = Instant::now();
                let (i, r) = rx.recv().map_err(|_| anyhow!("a worker thread stopped"))?;
                waited += t.elapsed();
                consume(i, r?)?;
            }
            Ok(())
        })();
        stop.store(true, Ordering::Relaxed);
        drop(rx);
        res
    })?;
    Ok(waited)
}

// ---------------------------------------------------------------- identity crops

/// Raw ONNX emma scores of whole-image crops (`score_pils` on crops.jsonl files).
pub fn score_crops(
    m: &mut Models,
    paths: &[std::path::PathBuf],
    batch: usize,
    threads: usize,
) -> Result<(Vec<f32>, Timing)> {
    let t0 = Instant::now();
    let spec = m.spec.id.clone();
    let n = paths.len();
    let mut scores = vec![f32::NAN; n];
    let mut t = Timing {
        items: n,
        batch,
        threads,
        ..Timing::default()
    };
    let per = 3 * spec.size * spec.size;
    let (mut buf, mut idx): (Vec<f32>, Vec<usize>) = (Vec::with_capacity(batch * per), vec![]);
    let mut flush = |buf: &mut Vec<f32>, idx: &mut Vec<usize>, t: &mut Timing| -> Result<()> {
        if idx.is_empty() {
            return Ok(());
        }
        let s = Instant::now();
        let out = m.score_tensor(std::mem::take(buf), idx.len())?;
        t.model += s.elapsed();
        t.batches += 1;
        for (&i, v) in idx.iter().zip(out) {
            scores[i] = v;
        }
        idx.clear();
        Ok(())
    };
    t.starved = pipeline(
        n,
        threads,
        2 * batch + threads,
        |i| {
            let s = Instant::now();
            let img = load_rgb(&paths[i], false)?;
            let d = s.elapsed();
            let s = Instant::now();
            let mut x = Vec::with_capacity(per);
            identity::push_image(&mut x, &img, &spec);
            Ok((x, d, s.elapsed()))
        },
        |i, (x, d, p)| {
            t.decode += d;
            t.preprocess += p;
            buf.extend_from_slice(&x);
            idx.push(i);
            if idx.len() >= batch {
                flush(&mut buf, &mut idx, &mut t)?;
            }
            Ok(())
        },
    )?;
    flush(&mut buf, &mut idx, &mut t)?;
    t.wall = t0.elapsed();
    if scores.iter().any(|v| v.is_nan()) {
        bail!("some crops were not scored");
    }
    Ok((scores, t))
}

// ---------------------------------------------------------------- detector frames

/// (width, height, detections) of one image.
pub type FrameDets = (usize, usize, Vec<Det>);

/// One decoded + letterboxed frame waiting for its batch.
struct Ready {
    idx: usize,
    x: Vec<f32>,
    shape: [usize; 4],
    orig: (usize, usize),
    frame: Option<Rgb>,
}

/// Frames grouped by letterboxed shape (the graph takes any N, H, W; one shape per call), so a
/// batch gives each frame exactly the input it gets alone.
struct Buckets {
    by_shape: BTreeMap<(usize, usize), Vec<Ready>>,
    pending: usize,
}

impl Buckets {
    fn take(&mut self, key: (usize, usize)) -> Vec<Ready> {
        let v = self.by_shape.remove(&key).unwrap_or_default();
        self.pending -= v.len();
        v
    }
    fn largest(&self) -> Option<(usize, usize)> {
        self.by_shape
            .iter()
            .max_by_key(|(_, v)| v.len())
            .map(|(k, _)| *k)
    }
}

/// `Models::detect_tensor`'s decode half: raw head output -> detections per frame.
fn decode_batch(
    m: &Models,
    oshape: &[i64],
    raw: &[f32],
    shape: [usize; 4],
    origs: &[(usize, usize)],
) -> Result<Vec<Vec<Det>>> {
    if oshape.len() != 3 || oshape[0] as usize != origs.len() {
        bail!("detector output shape {oshape:?}");
    }
    let rows = oshape[1] as usize;
    let nc = rows
        .checked_sub(4)
        .context("detector output has fewer than 4 rows")?;
    let per = rows * oshape[2] as usize;
    Ok(origs
        .iter()
        .enumerate()
        .map(|(i, &o)| {
            detect::decode(
                &raw[i * per..(i + 1) * per],
                nc,
                (shape[3], shape[2]),
                o,
                &m.spec.det,
            )
        })
        .collect())
}

/// Run detector (+ identity when `identify`) over image files. Returns per image
/// (width, height, detections). `keep_frames` is implied by `identify`.
pub fn detect_files(
    m: &mut Models,
    paths: &[std::path::PathBuf],
    batch: usize,
    threads: usize,
    identify: bool,
    square: &[bool],
) -> Result<(Vec<FrameDets>, Timing)> {
    let t0 = Instant::now();
    let n = paths.len();
    let dspec = m.spec.det.clone();
    let mut dspec_sq = dspec.clone();
    dspec_sq.letterbox.stride = None;
    let mut out: Vec<Option<FrameDets>> = vec![None; n];
    let mut t = Timing {
        items: n,
        batch,
        threads,
        ..Timing::default()
    };
    let mut b = Buckets {
        by_shape: BTreeMap::new(),
        pending: 0,
    };
    // frames waiting for a full batch of their letterbox shape: a tensor is ~5 MB; with
    // `identify` the decoded frame is kept too (up to ~25 MB for 4K), so fewer
    let max_pending = if identify {
        6 * batch.max(1)
    } else {
        40 * batch.max(1)
    };
    let mut seen = 0usize;
    let mut run = |group: Vec<Ready>, t: &mut Timing, m: &mut Models| -> Result<()> {
        if group.is_empty() {
            return Ok(());
        }
        // every call has exactly `batch` frames (a short group is padded with copies of its first
        // frame, whose results are dropped): ORT's CUDA EP benchmarks cuDNN algorithms for each
        // new input shape (~0.5 s), so a varying N would pay that on almost every call
        let n_real = group.len();
        let n_call = batch.max(n_real);
        let shape = [
            n_call,
            group[0].shape[1],
            group[0].shape[2],
            group[0].shape[3],
        ];
        let mut x = Vec::with_capacity(n_call * group[0].x.len());
        let mut group = group;
        let first = group[0].x.clone();
        for g in &mut group {
            x.append(&mut g.x);
        }
        for _ in n_real..n_call {
            x.extend_from_slice(&first);
        }
        let mut origs: Vec<(usize, usize)> = group.iter().map(|g| g.orig).collect();
        origs.resize(n_call, group[0].orig);
        let s = Instant::now();
        let (oshape, raw) = m.detect_raw(x, shape)?;
        let dm = s.elapsed();
        t.model += dm;
        let s = Instant::now();
        let mut dets = decode_batch(m, &oshape, &raw, shape, &origs)?;
        dets.truncate(n_real);
        let dp = s.elapsed();
        t.postprocess += dp;
        t.batches += 1;
        if std::env::var_os("EMMANET_EVAL_TRACE").is_some() {
            eprintln!(
                "[trace] batch {}x{}x{}: model {:.1} ms, nms {:.1} ms",
                shape[0],
                shape[2],
                shape[3],
                dm.as_secs_f64() * 1e3,
                dp.as_secs_f64() * 1e3
            );
        }
        if identify {
            let s = Instant::now();
            let frames: Vec<&Rgb> = group.iter().filter_map(|g| g.frame.as_ref()).collect();
            if frames.len() != group.len() {
                bail!("frames missing for identity");
            }
            m.identify(&frames, &mut dets)?;
            for ds in &mut dets {
                for d in ds.iter_mut() {
                    d.label = m.label(d, d.emma_score);
                }
            }
            t.postprocess += s.elapsed();
        }
        for (g, ds) in group.iter().zip(dets) {
            out[g.idx] = Some((g.orig.0, g.orig.1, ds));
        }
        Ok(())
    };
    t.starved = pipeline(
        n,
        threads,
        batch + threads,
        |i| {
            let s = Instant::now();
            let img = load_rgb(&paths[i], true)?;
            let d = s.elapsed();
            let s = Instant::now();
            let sq = square.get(i).copied().unwrap_or(false);
            let (x, shape, _) = detect::prepare(&[&img], if sq { &dspec_sq } else { &dspec })?;
            let orig = (img.width, img.height);
            Ok((
                Ready {
                    idx: i,
                    x,
                    shape,
                    orig,
                    frame: identify.then_some(img),
                },
                d,
                s.elapsed(),
            ))
        },
        |_, (r, d, p)| {
            t.decode += d;
            t.preprocess += p;
            seen += 1;
            if seen.is_multiple_of(1000) {
                eprintln!(
                    "[emmanet-eval] {seen}/{n} frames, {:.1} frames/s, model {:.1} s",
                    seen as f64 / t0.elapsed().as_secs_f64(),
                    t.model.as_secs_f64()
                );
            }
            let key = (r.shape[2], r.shape[3]);
            b.by_shape.entry(key).or_default().push(r);
            b.pending += 1;
            if b.by_shape.get(&key).is_some_and(|v| v.len() >= batch) {
                let g = b.take(key);
                run(g, &mut t, m)?;
            } else if b.pending > max_pending
                && let Some(k) = b.largest()
            {
                let g = b.take(k);
                run(g, &mut t, m)?;
            }
            Ok(())
        },
    )?;
    let keys: Vec<(usize, usize)> = b.by_shape.keys().copied().collect();
    for k in keys {
        let g = b.take(k);
        run(g, &mut t, m)?;
    }
    t.wall = t0.elapsed();
    let out: Option<Vec<_>> = out.into_iter().collect();
    Ok((out.context("some images were not processed")?, t))
}

// ---------------------------------------------------------------- batched == batch 1 check

/// Max |batched - batch 1| of the raw identity scores and detector head outputs on a sample.
pub fn batch_check(
    m: &mut Models,
    crops: &[std::path::PathBuf],
    frames: &[std::path::PathBuf],
    batch: usize,
) -> Result<Value> {
    let spec = m.spec.id.clone();
    let mut x = vec![];
    for p in crops.iter().take(batch) {
        identity::push_image(&mut x, &load_rgb(p, false)?, &spec);
    }
    let nc = crops.len().min(batch);
    let per = 3 * spec.size * spec.size;
    let batched = m.score_tensor(x.clone(), nc)?;
    let mut id_diff = 0f64;
    for i in 0..nc {
        let one = m.score_tensor(x[i * per..(i + 1) * per].to_vec(), 1)?;
        id_diff = id_diff.max((one[0] as f64 - batched[i] as f64).abs());
    }
    // detector: the most common letterbox shape in the sample
    let dspec = m.spec.det.clone();
    let mut by: BTreeMap<(usize, usize), Vec<Vec<f32>>> = BTreeMap::new();
    for p in frames {
        let img = load_rgb(p, true)?;
        let (x, shape, _) = detect::prepare(&[&img], &dspec)?;
        by.entry((shape[2], shape[3])).or_default().push(x);
    }
    let (key, xs) = by
        .into_iter()
        .max_by_key(|(_, v)| v.len())
        .context("no frames for the batch check")?;
    let xs: Vec<Vec<f32>> = xs.into_iter().take(batch).collect();
    let nd = xs.len();
    let (_, all) = m.detect_raw(xs.concat(), [nd, 3, key.0, key.1])?;
    let per_d = all.len() / nd.max(1);
    let (mut det_diff, mut det_conf_diff) = (0f64, 0f64);
    for (i, xi) in xs.iter().enumerate() {
        let (s, one) = m.detect_raw(xi.clone(), [1, 3, key.0, key.1])?;
        let a = s.get(2).copied().unwrap_or(0) as usize;
        for (k, (&u, &v)) in one.iter().zip(&all[i * per_d..(i + 1) * per_d]).enumerate() {
            let d = (u as f64 - v as f64).abs();
            if k >= 4 * a {
                det_conf_diff = det_conf_diff.max(d);
            } else {
                det_diff = det_diff.max(d);
            }
        }
    }
    Ok(json!({
        "identity": {"crops": nc, "batch": nc, "max_abs_diff_score": id_diff},
        "detector": {"frames": nd, "letterbox_hw": [key.0, key.1], "max_abs_diff_box_px": det_diff,
                     "max_abs_diff_class_score": det_conf_diff},
    }))
}
