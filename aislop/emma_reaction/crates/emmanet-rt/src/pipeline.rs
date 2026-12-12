//! The whole per-event path: models loaded once, frames in, annotated frames out.

use crate::{
    detect::{self, Det, round_py},
    draw::{self, Colour},
    engine::{self, Device, Model, Options},
    identity,
    image::Rgb,
    sam::Sam,
    spec::{Detector, Spec},
    track::Tracker,
    video,
};
use anyhow::{Context, Result, bail, ensure};
use half::{slice::HalfFloatSliceExt, vec::HalfFloatVecExt};
use ort::value::{Tensor, TensorElementType};
use std::{
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant},
};

/// Wall time per stage (summed over frames).
#[derive(Clone, Debug, Default)]
pub struct Timings {
    pub decode: Duration,
    pub detect: Duration,
    /// CPU input preparation, included in detect and overlapped with earlier batches.
    pub det_prepare: Duration,
    pub identify: Duration,
    pub sam: Duration,
    pub draw: Duration,
    pub encode: Duration,
    pub total: Duration,
    pub frames: usize,
    pub sampled_fps: Option<u32>,
    pub cats: usize,
    pub masks: usize,
    pub dropped_masks: usize,
    /// SAM: preprocess, encoder, decoder, mask upscale
    pub sam_stages: [Duration; 4],
}

impl std::fmt::Display for Timings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let ms = |d: Duration| d.as_secs_f64() * 1e3;
        write!(
            f,
            "{} frames, {} cat boxes, {} masks ({} dropped): decode {:.0} ms, detect {:.0} ms, identify {:.0} ms, sam {:.0} ms, draw {:.0} ms, encode {:.0} ms, total {:.0} ms",
            self.frames,
            self.cats,
            self.masks,
            self.dropped_masks,
            ms(self.decode),
            ms(self.detect),
            ms(self.identify),
            ms(self.sam),
            ms(self.draw),
            ms(self.encode),
            ms(self.total)
        )?;
        write!(f, " (detector prep {:.0} ms)", ms(self.det_prepare))?;
        if self.masks + self.dropped_masks > 0 {
            let [a, b, c, d] = self.sam_stages;
            write!(
                f,
                " (sam: prep {:.0} ms, encoder {:.0} ms, decoder {:.0} ms, upscale {:.0} ms)",
                ms(a),
                ms(b),
                ms(c),
                ms(d)
            )?;
        }
        Ok(())
    }
}

/// Current end of a video clip, measured in seconds from its start.
pub trait VideoWindow: Sync {
    fn seconds(&self) -> f64;

    /// Limit decoded frames before inference when drawing a sampled debug clip.
    fn max_fps(&self) -> Option<std::num::NonZeroU32> {
        None
    }

    /// Available once the plain encoder has settled on a duration.
    fn final_seconds(&self) -> Option<f64> {
        None
    }
}

impl<F: Fn() -> f64 + Sync + ?Sized> VideoWindow for F {
    fn seconds(&self) -> f64 {
        self()
    }
}

struct VideoDetector {
    full_shape: Option<[i64; 4]>,
    // The worker owns the tail session while it prepares the first partial batch.
    tail: Option<Model>,
    warmup: Option<std::thread::JoinHandle<Model>>,
    cold_tail: bool,
}

impl VideoDetector {
    fn prepare_tail(
        &mut self,
        end: Option<f64>,
        rate: f64,
        index: usize,
        shape: [usize; 4],
        batch: usize,
    ) {
        if !self.cold_tail || shape[0] != batch {
            return;
        }
        let Some(count) = end.and_then(|s| upcoming_tail(s, rate, index, batch)) else {
            return;
        };
        let Some(mut model) = self.tail.take() else {
            return;
        };
        self.cold_tail = false;
        let [_, channels, height, width] = shape;
        let shape = [count, channels, height, width].map(|n| n as i64);
        self.warmup = std::thread::Builder::new()
            .name("detector-tail-warmup".into())
            .spawn(move || {
                if let Err(e) = model.release_at(Some(shape)) {
                    eprintln!("short-batch detector warmup: {e:#}");
                }
                model
            })
            .map_err(|e| eprintln!("starting short-batch detector warmup: {e}"))
            .ok();
    }

    fn finish_warmup(&mut self) -> Result<()> {
        if let Some(worker) = self.warmup.take() {
            self.tail = Some(
                worker
                    .join()
                    .map_err(|_| anyhow::anyhow!("short-batch detector warmup panicked"))?,
            );
        }
        Ok(())
    }

    fn tail(&mut self) -> Result<&mut Model> {
        self.cold_tail = false;
        self.finish_warmup()?;
        self.tail
            .as_mut()
            .context("short-batch detector unavailable")
    }
}

impl Drop for VideoDetector {
    fn drop(&mut self) {
        // Also finishes any in-flight GPU work before the single-session fallback retries.
        let _ = self.finish_warmup();
    }
}

// Use the same exclusive time bound as the frame loop, including at fractional frame rates.
fn upcoming_tail(seconds: f64, rate: f64, index: usize, batch: usize) -> Option<usize> {
    if !seconds.is_finite() || seconds <= 0.0 || !rate.is_finite() || rate <= 0.0 {
        return None;
    }
    let last = (seconds * rate) as usize;
    let total = last.saturating_add(usize::from((last as f64 / rate) < seconds));
    let tail = total % batch;
    (tail > 0 && total.saturating_sub(index) > batch).then_some(tail)
}

pub struct Models {
    pub spec: Spec,
    pub det: Model,
    video_detector: Option<VideoDetector>,
    pub id: Model,
    pub sam: Option<Sam>,
    /// detector batch for video (python: 8)
    pub batch: usize,
}

/// Which graphs and engines [`Models::load_choice`] opens.
#[derive(Clone, Debug, Default)]
pub struct Choice {
    /// also load the SAM pair (needed for highlight)
    pub sam: bool,
    /// the spec's FP16 detector graph when it lists one (as infer.py runs it)
    pub det_fp16: bool,
    /// the spec's FP16 SAM encoder (`sam.onnx.encoder_fp16`); an error when it lists none
    pub sam_fp16: bool,
    /// the spec's FP16 identity graph (`identity.onnx_fp16_alternative`); an error when it lists none
    pub id_fp16: bool,
    /// run the SAM encoder on TensorRT, engines cached under this directory
    /// ([`engine::open_trt`]: the first load builds the engine)
    pub trt_cache: Option<PathBuf>,
}

impl Models {
    /// Load spec + sessions from `dir`. `sam`: also load the SAM pair (needed for highlight).
    pub fn load(dir: &Path, ort_lib: Option<&Path>, opts: &Options, sam: bool) -> Result<Models> {
        Self::load_with(dir, ort_lib, opts, sam, true)
    }

    /// `det_fp16`: use the spec's FP16 detector graph when it lists one (as infer.py runs it).
    pub fn load_with(
        dir: &Path,
        ort_lib: Option<&Path>,
        opts: &Options,
        sam: bool,
        det_fp16: bool,
    ) -> Result<Models> {
        let choice = Choice {
            sam,
            det_fp16,
            ..Choice::default()
        };
        Self::load_choice(dir, ort_lib, opts, &choice)
    }

    /// Load spec + sessions from `dir` as `choice` says.
    pub fn load_choice(
        dir: &Path,
        ort_lib: Option<&Path>,
        opts: &Options,
        choice: &Choice,
    ) -> Result<Models> {
        Self::load_models(dir, ort_lib, opts, choice, None)
    }

    /// Load models for repeated camera clips. The default warmup geometry is widescreen HD.
    pub fn load_for_video(
        dir: &Path,
        ort_lib: Option<&Path>,
        opts: &Options,
        choice: &Choice,
    ) -> Result<Self> {
        Self::load_for_camera(dir, ort_lib, opts, choice, None)
    }

    /// Prepare the full CUDA batch while loading the identity and SAM graphs. With an empty
    /// recorder buffer, use a widescreen hint until the first batch supplies the actual shape.
    pub fn load_for_camera(
        dir: &Path,
        ort_lib: Option<&Path>,
        opts: &Options,
        choice: &Choice,
        size: Option<(usize, usize)>,
    ) -> Result<Self> {
        let dir = dir
            .canonicalize()
            .with_context(|| format!("opening {}", dir.display()))?;
        Self::load_models(
            &dir,
            ort_lib,
            opts,
            choice,
            Some(size.unwrap_or((1920, 1080))),
        )
    }

    fn load_models(
        dir: &Path,
        ort_lib: Option<&Path>,
        opts: &Options,
        choice: &Choice,
        camera: Option<(usize, usize)>,
    ) -> Result<Self> {
        const VIDEO_BATCH: usize = 8;
        let spec = Spec::load(dir)?;
        let env = engine::environment(ort_lib)?;
        let det_path = match (&spec.det.onnx_fp16, choice.det_fp16) {
            (Some(p), true) => p.clone(),
            _ => spec.det.onnx.clone(),
        };
        let mut det = engine::open(&env, &det_path, opts)?;
        let camera = camera.filter(|_| matches!(opts.device, Device::Cuda(_)));
        let (id, sam, video_detector) = std::thread::scope(|sc| -> Result<_> {
            let warm = camera.filter(|&(w, h)| w > 0 && h > 0).and_then(|(w, h)| {
                let lb = &spec.det.letterbox;
                let (scaled, top, bottom, left, right) = crate::image::letterbox_geometry(
                    w, h, lb.width, lb.height, lb.stride, lb.center, lb.scaleup,
                );
                let shape = [
                    VIDEO_BATCH as i64,
                    3,
                    (scaled.height + top + bottom) as i64,
                    (scaled.width + left + right) as i64,
                ];
                let detector = &mut det;
                std::thread::Builder::new()
                    .name("detector-full-warmup".into())
                    .spawn_scoped(sc, move || detector.release_at(Some(shape)).map(|()| shape))
                    .map_err(|e| eprintln!("starting full-batch detector warmup: {e}"))
                    .ok()
            });
            let aux = Self::open_identity_and_sam(&env, &spec, opts, choice);
            let retry_aux = aux.is_err() && warm.as_ref().is_some_and(|w| !w.is_finished());
            let full_shape = warm.and_then(|job| match job.join() {
                Ok(Ok(shape)) => Some(shape),
                Ok(Err(e)) => {
                    eprintln!("full-batch detector warmup: {e:#}");
                    None
                }
                Err(_) => {
                    eprintln!("full-batch detector warmup panicked");
                    None
                }
            });
            // Opening the graphs may have overlapped the warmup's temporary VRAM allocations.
            let (id, sam) = if retry_aux {
                Self::open_identity_and_sam(&env, &spec, opts, choice)?
            } else {
                aux?
            };
            let tail = if camera.is_some() {
                match engine::open(&env, &det_path, opts) {
                    Ok(model) => Some(model),
                    Err(e) => {
                        eprintln!(
                            "short-batch detector unavailable ({e:#}), using primary session"
                        );
                        None
                    }
                }
            } else {
                None
            };
            Ok((
                id,
                sam,
                tail.map(|tail| VideoDetector {
                    full_shape,
                    tail: Some(tail),
                    warmup: None,
                    cold_tail: true,
                }),
            ))
        })?;
        Ok(Models {
            spec,
            det,
            video_detector,
            id,
            sam,
            batch: VIDEO_BATCH,
        })
    }

    fn open_identity_and_sam(
        env: &ort::environment::Environment,
        spec: &Spec,
        opts: &Options,
        choice: &Choice,
    ) -> Result<(Model, Option<Sam>)> {
        let id_path = match (&spec.id.onnx_fp16, choice.id_fp16) {
            (Some(p), true) => p.clone(),
            (None, true) => {
                bail!("spec.json lists no FP16 identity graph (identity.onnx_fp16_alternative)")
            }
            (_, false) => spec.id.onnx.clone(),
        };
        let id = engine::open(env, &id_path, opts)?;
        let sam = if choice.sam {
            let enc = match (&spec.sam.encoder_fp16, choice.sam_fp16) {
                (Some(p), true) => p.clone(),
                (None, true) => {
                    bail!("spec.json lists no FP16 SAM encoder (sam.onnx.encoder_fp16)")
                }
                (_, false) => spec.sam.encoder.clone(),
            };
            let e = match &choice.trt_cache {
                Some(cache) => engine::open_trt(env, &enc, opts, cache)?,
                None => engine::open(env, &enc, opts)?,
            };
            let d = engine::open(env, &spec.sam.decoder, opts)?;
            Some(Sam::new(e, d)?)
        } else {
            None
        };
        Ok((id, sam))
    }

    /// Hand unused GPU arena memory back after a clip (the sessions stay loaded).
    pub fn release(&mut self) -> Result<()> {
        if let Some(cache) = &mut self.video_detector {
            cache.finish_warmup()?;
        }
        let shape = self.video_detector.as_ref().and_then(|v| v.full_shape);
        self.det.release_at(shape)?;
        self.id.release()?;
        if let Some(s) = self.sam.as_mut() {
            s.encoder.release()?;
            s.decoder.release()?;
        }
        Ok(())
    }

    /// One line per model: where ORT put its nodes.
    pub fn placement(&self) -> Vec<String> {
        let mut v = vec![self.det.summary(), self.id.summary()];
        if let Some(s) = &self.sam {
            v.push(s.encoder.summary());
            v.push(s.decoder.summary());
        }
        v
    }

    pub fn device(&self) -> Device {
        self.det.device
    }

    /// Detector on a batch of same-size frames; boxes without identity yet.
    pub fn detect(&mut self, frames: &[&Rgb]) -> Result<Vec<Vec<Det>>> {
        if frames.is_empty() {
            return Ok(vec![]);
        }
        let (x, shape, _) = detect::prepare(frames, &self.spec.det)?;
        let origs: Vec<(usize, usize)> = frames.iter().map(|f| (f.width, f.height)).collect();
        self.detect_tensor(x, shape, &origs)
    }

    /// The raw detector head for an already letterboxed NCHW batch (`detect::prepare`'s
    /// output): (output shape, values as f32). The FP16 graph is fed and read in f16.
    pub fn detect_raw(&mut self, x: Vec<f32>, shape: [usize; 4]) -> Result<(Vec<i64>, Vec<f32>)> {
        let input = self.detector_input(x, shape)?;
        Self::detector_output(&mut self.det, &self.spec.det, &input, false)
    }

    fn detector_input(&self, x: Vec<f32>, shape: [usize; 4]) -> Result<ort::value::DynValue> {
        let shape_i: Vec<i64> = shape.iter().map(|&v| v as i64).collect();
        let fp16 = self
            .det
            .session
            .inputs()
            .first()
            .and_then(|i| i.dtype().tensor_type())
            == Some(TensorElementType::Float16);
        let input: ort::value::DynValue = if fp16 {
            let h = Vec::<half::f16>::from_f32_slice(&x);
            Tensor::from_array((shape_i, h))?.into_dyn()
        } else {
            Tensor::from_array((shape_i, x))?.into_dyn()
        };
        Ok(input)
    }

    fn detector_output(
        model: &mut Model,
        d: &Detector,
        input: &ort::value::DynValue,
        shrink: bool,
    ) -> Result<(Vec<i64>, Vec<f32>)> {
        let opts = if shrink {
            &model.shrink_opts
        } else {
            &model.run_opts
        };
        let out = model
            .session
            .run_with_options(ort::inputs![d.input.as_str() => input], opts)
            .context("detector")?;
        Ok(
            if input.dtype().tensor_type() == Some(TensorElementType::Float16) {
                let (s, v) = out[d.output.as_str()]
                    .try_extract_tensor::<half::f16>()
                    .context("detector output")?;
                (s.to_vec(), v.to_f32_vec())
            } else {
                let (s, v) = out[d.output.as_str()]
                    .try_extract_tensor::<f32>()
                    .context("detector output")?;
                (s.to_vec(), v.to_vec())
            },
        )
    }

    /// Detector on an already letterboxed NCHW batch; `origs` = (width, height) of each
    /// source frame. Same result as [`Models::detect`] on those frames.
    pub fn detect_tensor(
        &mut self,
        x: Vec<f32>,
        shape: [usize; 4],
        origs: &[(usize, usize)],
    ) -> Result<Vec<Vec<Det>>> {
        self.detect_batch(x, shape, origs, None)
    }

    fn detect_batch(
        &mut self,
        x: Vec<f32>,
        shape: [usize; 4],
        origs: &[(usize, usize)],
        video_batch: Option<usize>,
    ) -> Result<Vec<Vec<Det>>> {
        ensure!(
            shape[0] == origs.len(),
            "detector batch of {} with {} frame sizes",
            shape[0],
            origs.len()
        );
        let input = self.detector_input(x, shape)?;
        let result = match (&mut self.video_detector, video_batch) {
            (Some(cache), Some(batch)) if shape[0] < batch => cache
                .tail()
                .and_then(|tail| Self::detector_output(tail, &self.spec.det, &input, true)),
            (cache, batch) => {
                if let (Some(cache), Some(_)) = (cache, batch) {
                    cache.full_shape = Some(shape.map(|n| n as i64));
                }
                Self::detector_output(&mut self.det, &self.spec.det, &input, false)
            }
        };
        let (oshape, data) = match result {
            Ok(output) => output,
            Err(e) if self.video_detector.is_some() => {
                // A second CUDA session can exceed available VRAM. Drop it before retrying.
                self.video_detector = None;
                eprintln!("video detector batch failed ({e:#}), retrying with the primary session");
                Self::detector_output(&mut self.det, &self.spec.det, &input, false)?
            }
            Err(e) => return Err(e),
        };
        ensure!(
            oshape.len() == 3 && oshape[0] as usize == origs.len(),
            "detector output shape {:?}",
            oshape.to_vec()
        );
        let rows = oshape[1] as usize;
        let nc = rows
            .checked_sub(4)
            .context("detector output has fewer than 4 rows")?;
        ensure!(
            nc == self.spec.classes.len(),
            "detector has {nc} classes, spec lists {}",
            self.spec.classes.len()
        );
        let per = rows * oshape[2] as usize;
        let d = &self.spec.det;
        Ok(origs
            .iter()
            .enumerate()
            .map(|(i, &o)| {
                detect::decode(
                    &data[i * per..(i + 1) * per],
                    nc,
                    (shape[3], shape[2]),
                    o,
                    d,
                )
            })
            .collect())
    }

    /// Emma scores for every cat box (rounded like python), in place.
    pub fn identify(&mut self, frames: &[&Rgb], dets: &mut [Vec<Det>]) -> Result<usize> {
        let s = &self.spec.id;
        let mut at = vec![];
        for (fi, ds) in dets.iter().enumerate() {
            for (di, d) in ds.iter().enumerate() {
                if d.class == self.spec.cat_class {
                    at.push((fi, di));
                }
            }
        }
        if at.is_empty() {
            return Ok(0);
        }
        let jobs_in: Vec<(usize, [f64; 4])> =
            at.iter().map(|&(fi, di)| (fi, dets[fi][di].raw)).collect();
        // crops resized in parallel (Pillow's bicubic on big crops is the costly part)
        let threads = std::thread::available_parallelism()
            .map_or(4, |n| n.get())
            .min(8);
        let per = at.len().div_ceil(threads);
        let mut x = Vec::with_capacity(at.len() * 3 * s.size * s.size);
        let parts: Vec<Vec<f32>> = std::thread::scope(|sc| {
            let jobs: Vec<_> = jobs_in
                .chunks(per.max(1))
                .map(|chunk| {
                    sc.spawn(move || {
                        let mut v = vec![];
                        for &(fi, raw) in chunk {
                            identity::push_crop(&mut v, frames[fi], raw, s);
                        }
                        v
                    })
                })
                .collect();
            jobs.into_iter()
                .map(|j| j.join().unwrap_or_default())
                .collect()
        });
        for p in parts {
            x.extend(p);
        }
        ensure!(
            x.len() == at.len() * 3 * s.size * s.size,
            "identity crop preparation failed"
        );
        let decimals = s.score_decimals;
        let scores = self.score_tensor(x, at.len())?;
        for (&(fi, di), &v) in at.iter().zip(&scores) {
            dets[fi][di].emma_score = Some(round_py(v as f64, decimals));
        }
        Ok(at.len())
    }

    /// Raw (unrounded) emma scores of images that already are crops (evaluation of
    /// crops.jsonl): each image is resized whole ([`identity::push_image`]), one session run.
    pub fn score_images(&mut self, imgs: &[&Rgb]) -> Result<Vec<f32>> {
        if imgs.is_empty() {
            return Ok(vec![]);
        }
        let s = &self.spec.id;
        let threads = std::thread::available_parallelism()
            .map_or(4, |n| n.get())
            .min(8);
        let per = imgs.len().div_ceil(threads).max(1);
        let parts: Vec<Vec<f32>> = std::thread::scope(|sc| {
            let jobs: Vec<_> = imgs
                .chunks(per)
                .map(|chunk| {
                    sc.spawn(move || {
                        let mut v = vec![];
                        for img in chunk {
                            identity::push_image(&mut v, img, s);
                        }
                        v
                    })
                })
                .collect();
            jobs.into_iter()
                .map(|j| j.join().unwrap_or_default())
                .collect()
        });
        let x: Vec<f32> = parts.concat();
        ensure!(
            x.len() == imgs.len() * 3 * s.size * s.size,
            "identity input preparation failed"
        );
        self.score_tensor(x, imgs.len())
    }

    /// Raw emma scores for `n` already normalised CHW crops (`identity::push_crop` /
    /// `identity::push_image` output, concatenated).
    pub fn score_tensor(&mut self, x: Vec<f32>, n: usize) -> Result<Vec<f32>> {
        let s = &self.spec.id;
        ensure!(
            x.len() == n * 3 * s.size * s.size,
            "identity input has {} values for {n} crops of {}x{}",
            x.len(),
            s.size,
            s.size
        );
        if n == 0 {
            return Ok(vec![]);
        }
        let size = s.size;
        let threshold = s.threshold;
        let margin = s.mirror_margin;
        let mut scores = self.identity_forward(&x, n)?;
        if let Some(margin) = margin {
            let uncertain: Vec<_> = scores
                .iter()
                .enumerate()
                .filter(|(_, score)| (f64::from(**score) - threshold).abs() <= margin)
                .map(|(i, _)| i)
                .collect();
            if !uncertain.is_empty() {
                let stride = 3 * size * size;
                let mut mirrored = Vec::with_capacity(uncertain.len() * stride);
                for &i in &uncertain {
                    for row in x[i * stride..(i + 1) * stride].chunks_exact(size) {
                        mirrored.extend(row.iter().rev().copied());
                    }
                }
                let second = self.identity_forward(&mirrored, uncertain.len())?;
                for (i, other) in uncertain.into_iter().zip(second) {
                    scores[i] = (scores[i] + other) * 0.5;
                }
            }
        }
        Ok(scores)
    }

    fn identity_forward(&mut self, x: &[f32], n: usize) -> Result<Vec<f32>> {
        let s = &self.spec.id;
        let input = ort::value::TensorRef::from_array_view(([n, 3, s.size, s.size], x))?;
        let out = self
            .id
            .session
            .run_with_options(ort::inputs![s.input.as_str() => input], &self.id.run_opts)
            .context("identity")?;
        let (_, scores) = out[s.output.as_str()]
            .try_extract_tensor::<f32>()
            .context("identity output")?;
        ensure!(
            scores.len() == n,
            "identity returned {} scores for {n} crops",
            scores.len()
        );
        Ok(scores.to_vec())
    }

    /// final_tier
    pub fn label(&self, d: &Det, score: Option<f64>) -> String {
        if d.class == self.spec.cat_class {
            if score.is_some_and(|s| s >= self.spec.id.threshold) {
                "emma".into()
            } else {
                self.spec.classes[d.class].clone()
            }
        } else {
            self.spec
                .classes
                .get(d.class)
                .cloned()
                .unwrap_or_else(|| "animal".into())
        }
    }

    /// Detect + identify + label one still image (no tracker).
    pub fn predict(&mut self, frame: &Rgb) -> Result<Vec<Det>> {
        let mut dets = self.detect(&[frame])?;
        self.identify(&[frame], &mut dets)?;
        let mut ds = dets.pop().unwrap_or_default();
        for d in &mut ds {
            d.label = self.label(d, d.emma_score);
        }
        Ok(ds)
    }

    pub fn colour(&self, d: &Det) -> Colour {
        colour(&self.spec, d)
    }

    /// Masks for the scored cats of a frame (index-aligned with `dets`; None = no mask).
    pub fn masks(&mut self, frame: &Rgb, dets: &[Det]) -> Result<Vec<Option<Vec<bool>>>> {
        let Some(sam) = self.sam.as_mut() else {
            bail!("SAM models are not loaded")
        };
        let idx: Vec<usize> = (0..dets.len())
            .filter(|&i| dets[i].emma_score.is_some())
            .collect();
        let boxes: Vec<[f64; 4]> = idx.iter().map(|&i| dets[i].xyxy).collect();
        let got = sam.segment(frame, &boxes, &self.spec.sam)?;
        let mut out = vec![None; dets.len()];
        for (i, m) in idx.into_iter().zip(got) {
            out[i] = m;
        }
        Ok(out)
    }

    /// infer.draw (+ Highlighter.paint first when `masks` is given).
    pub fn draw(&self, frame: &mut Rgb, dets: &[Det], masks: Option<&[Option<Vec<bool>>]>) {
        draw_frame(&self.spec, frame, dets, masks)
    }

    /// The debug clip: every frame of `src` through the pipeline into `dst` (H.264, one output
    /// frame per source frame, like infer.py, at the measured frame rate). `on_frame` sees each result (and the masks).
    pub fn annotate(
        &mut self,
        src: &Path,
        dst: &Path,
        highlight: bool,
        on_frame: impl FnMut(usize, &[Det], Option<&[Option<Vec<bool>>]>),
    ) -> Result<Timings> {
        self.annotate_window(src, dst, highlight, 0.0, &|| f64::INFINITY, on_frame)
    }

    /// [`Models::annotate`] on the part of `src` from `start` seconds: `dst` starts there (its
    /// frame k at k / the measured frame rate, [`video::measured_rate`]) and ends before the first
    /// frame at or past the window's exclusive end. A closure can supply this end in seconds.
    /// The end is checked on every frame and can shrink as the encoder selects the clip length.
    pub fn annotate_window(
        &mut self,
        src: &Path,
        dst: &Path,
        highlight: bool,
        start: f64,
        until: &(impl VideoWindow + ?Sized),
        mut on_frame: impl FnMut(usize, &[Det], Option<&[Option<Vec<bool>>]>),
    ) -> Result<Timings> {
        let t0 = Instant::now();
        let mut t = Timings::default();
        let info = video::probe(src)?;
        let measured = video::measured_rate(src, start)?.unwrap_or(info.fps);
        let sample = until
            .max_fps()
            .map(|n| n.get())
            .filter(|&n| f64::from(n) < measured);
        let mut dec = video::Decoder::open_window(src, start, info, sample)
            .with_context(|| format!("decoding {}", src.display()))?;
        let rate = sample.map_or(measured, f64::from);
        t.sampled_fps = sample;
        let enc = video::Encoder::for_window(dst, info.width, info.height, rate, sample.is_some())?;
        let mut tracker = Tracker::new(&self.spec.tracker, sample.map_or(info.fps, f64::from));
        let sam_before = self.sam.as_ref().map(|s| s.stages).unwrap_or_default();
        let spec = self.spec.clone();
        let batch = self.batch.max(1);
        type Drawn = (Rgb, Vec<Det>, Option<Vec<Option<Vec<bool>>>>);
        // Stage one batch of letterboxed inputs while the GPU works on the previous batch.
        // A rendezvous leaves at most one full RGB/tensor batch waiting ahead of inference.
        let (frames_tx, frames_rx) = mpsc::sync_channel(0);
        let detector = self.spec.det.clone();
        let (draw_tx, draw_rx) = mpsc::sync_channel::<Drawn>(batch);
        let (index, side) =
            std::thread::scope(|sc| -> Result<(usize, (Duration, Duration, Duration))> {
                let reader = sc.spawn(move || -> Result<(Duration, Duration)> {
                    let (mut decode, mut prep) = (Duration::ZERO, Duration::ZERO);
                    let mut next = 0usize;
                    loop {
                        let mut frames = Vec::with_capacity(batch);
                        while frames.len() < batch && (next as f64 / rate) < until.seconds() {
                            let s = Instant::now();
                            let frame = dec.next_frame()?;
                            decode += s.elapsed();
                            let Some(frame) = frame else { break };
                            frames.push(frame);
                            next += 1;
                        }
                        if frames.is_empty() {
                            break;
                        }
                        let last = frames.len() < batch;
                        let s = Instant::now();
                        let refs = frames.iter().collect::<Vec<_>>();
                        let (input, shape, _) = detect::prepare(&refs, &detector)?;
                        prep += s.elapsed();
                        if frames_tx.send((frames, input, shape)).is_err() || last {
                            break;
                        }
                    }
                    Ok((decode, prep))
                });
                let writer = sc.spawn(move || -> Result<(Duration, Duration)> {
                    let mut enc = enc;
                    let (mut d, mut e) = (Duration::ZERO, Duration::ZERO);
                    for (mut frame, dets, masks) in draw_rx {
                        let s = Instant::now();
                        draw_frame(&spec, &mut frame, &dets, masks.as_deref());
                        d += s.elapsed();
                        let s = Instant::now();
                        enc.write(&frame)?;
                        e += s.elapsed();
                    }
                    let s = Instant::now();
                    enc.finish()?;
                    e += s.elapsed();
                    Ok((d, e))
                });
                let mut index = 0usize;
                let run = (|| -> Result<()> {
                    'batches: for (mut buf, mut input, mut shape) in frames_rx.iter() {
                        // The reaction may have shortened the window while this batch was queued.
                        let end = until.seconds();
                        let keep = (0..buf.len())
                            .take_while(|i| (index + i) as f64 / rate < end)
                            .count();
                        buf.truncate(keep);
                        if buf.is_empty() {
                            break;
                        }
                        let refs: Vec<&Rgb> = buf.iter().collect();
                        let s = Instant::now();
                        shape[0] = keep;
                        input.truncate(shape.iter().product());
                        let mut origs =
                            refs.iter().map(|f| (f.width, f.height)).collect::<Vec<_>>();
                        // The sampled listener typically needs only a few batches. Reuse the
                        // warmed full CUDA shape for its tail and discard padding predictions.
                        if sample.is_some() && self.video_detector.is_some() && keep < batch {
                            shape[0] = batch;
                            input.resize(shape.iter().product(), 0.0);
                            origs.resize(batch, origs[0]);
                        } else if sample.is_none()
                            && let Some(cache) = &mut self.video_detector
                        {
                            cache.prepare_tail(until.final_seconds(), rate, index, shape, batch);
                        }
                        let mut dets = self.detect_batch(input, shape, &origs, Some(batch))?;
                        dets.truncate(keep);
                        t.detect += s.elapsed();
                        let s = Instant::now();
                        t.cats += self.identify(&refs, &mut dets)?;
                        t.identify += s.elapsed();
                        for (frame, mut ds) in buf.into_iter().zip(dets) {
                            if index as f64 / rate >= until.seconds() {
                                break 'batches;
                            }
                            tracker.update(&mut ds, index as i64);
                            for d in &mut ds {
                                let frame = index as i64;
                                let emma = if d.class != self.spec.cat_class {
                                    false
                                } else if self.spec.tracker.persist_emma {
                                    tracker.persistent_emma(
                                        d,
                                        frame,
                                        self.spec.id.threshold,
                                        self.spec.id.unsure,
                                    )
                                } else {
                                    let score = d.emma_score_smoothed.or(d.emma_score);
                                    score.is_some_and(|s| s >= self.spec.id.threshold)
                                        && (!self.spec.tracker.confirm_emma
                                            || tracker.confirmed_emma(d.track_id, frame))
                                };
                                d.label = if emma {
                                    "emma".into()
                                } else {
                                    self.label(d, None)
                                };
                            }
                            let masks = if highlight && ds.iter().any(|d| d.emma_score.is_some()) {
                                let s = Instant::now();
                                let m = self.masks(&frame, &ds)?;
                                t.sam += s.elapsed();
                                t.masks += m.iter().filter(|m| m.is_some()).count();
                                t.dropped_masks += ds
                                    .iter()
                                    .zip(&m)
                                    .filter(|(d, m)| d.emma_score.is_some() && m.is_none())
                                    .count();
                                Some(m)
                            } else {
                                None
                            };
                            on_frame(index, &ds, masks.as_deref());
                            if draw_tx.send((frame, ds, masks)).is_err() {
                                bail!("the drawing thread stopped");
                            }
                            index += 1;
                        }
                    }
                    Ok(())
                })();
                drop(draw_tx);
                drop(frames_rx);
                let written = writer
                    .join()
                    .map_err(|_| anyhow::anyhow!("drawing thread panicked"))?;
                let (decode, prep) = reader
                    .join()
                    .map_err(|_| anyhow::anyhow!("decoding thread panicked"))??;
                t.det_prepare = prep;
                t.detect += prep;
                run?;
                let (draw, encode) = written?;
                Ok((index, (decode, draw, encode)))
            })?;
        (t.decode, t.draw, t.encode) = side;
        t.frames = index;
        if let Some(s) = &self.sam {
            for ((out, now), before) in t.sam_stages.iter_mut().zip(s.stages).zip(sam_before) {
                *out = now.saturating_sub(before);
            }
        }
        t.total = t0.elapsed();
        ensure!(index > 0, "{} has no video frames", src.display());
        Ok(t)
    }
}

/// score_color
pub fn colour(spec: &Spec, d: &Det) -> Colour {
    let p = &spec.draw;
    match d.emma_score_smoothed.or(d.emma_score) {
        None => p.grey,
        Some(_) if d.label == "emma" => p.green,
        Some(s) if s >= spec.id.unsure => p.yellow,
        Some(_) => p.red,
    }
}

/// infer.draw, after Highlighter.paint when `masks` is given.
pub fn draw_frame(spec: &Spec, frame: &mut Rgb, dets: &[Det], masks: Option<&[Option<Vec<bool>>]>) {
    if let Some(masks) = masks {
        let painted: Vec<(&[bool], Colour)> = dets
            .iter()
            .zip(masks)
            .filter_map(|(d, m)| m.as_deref().map(|m| (m, colour(spec, d))))
            .collect();
        draw::paint_masks(frame, &painted, &spec.draw);
    }
    for d in dets {
        let s = d.emma_score_smoothed.or(d.emma_score);
        let mut text = d.label.clone();
        if spec.tracker.persist_emma
            && d.track_id.is_some()
            && d.label == "emma"
            && d.emma_score.is_some_and(|s| s < spec.id.threshold)
        {
            text.push_str(" (held)");
        }
        if let Some(s) = s {
            text += &format!(" {:.0}%", 100.0 * s);
        }
        text += &format!(" ({:.2})", d.conf);
        if let Some(t) = d.track_id {
            text += &format!(" #{t}");
        }
        draw::labelled_box(frame, d.xyxy, colour(spec, d), &text, &spec.draw);
    }
}

/// Default session options for a device.
pub fn options(device: Device) -> Options {
    Options {
        device,
        ..Options::default()
    }
}

#[cfg(test)]
mod window_tests {
    use super::upcoming_tail;
    #[test]
    fn predicted_tail_matches_frame_loop() {
        for rate in [
            20.0,
            20.014441589281827,
            29.99450130215834,
            30000.0 / 1001.0,
        ] {
            for end in [0.1, 7.0, 9.0, 16.0 / rate, 37.0 / rate] {
                let n = (0..).take_while(|&i| (i as f64 / rate) < end).count();
                for index in (0..=n).step_by(8) {
                    let left = n - index;
                    let expected = (left > 8 && n % 8 != 0).then_some(n % 8);
                    assert_eq!(upcoming_tail(end, rate, index, 8), expected);
                }
            }
        }
    }
}
