//! The whole per-event path: models loaded once, frames in, annotated frames out.

use crate::{
    detect::{self, Det, round_py},
    draw::{self, Colour},
    engine::{self, Device, Model, Options},
    identity,
    image::Rgb,
    sam::Sam,
    spec::Spec,
    track::Tracker,
    video,
};
use anyhow::{Context, Result, bail, ensure};
use ort::value::{Tensor, TensorElementType};
use std::{
    path::Path,
    sync::mpsc,
    time::{Duration, Instant},
};

/// Wall time per stage (summed over frames).
#[derive(Clone, Debug, Default)]
pub struct Timings {
    pub decode: Duration,
    pub detect: Duration,
    pub identify: Duration,
    pub sam: Duration,
    pub draw: Duration,
    pub encode: Duration,
    pub total: Duration,
    pub frames: usize,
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

pub struct Models {
    pub spec: Spec,
    pub det: Model,
    pub id: Model,
    pub sam: Option<Sam>,
    /// detector batch for video (python: 8)
    pub batch: usize,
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
        let spec = Spec::load(dir)?;
        let env = engine::environment(ort_lib)?;
        let det_path = match (&spec.det.onnx_fp16, det_fp16) {
            (Some(p), true) => p.clone(),
            _ => spec.det.onnx.clone(),
        };
        let det = engine::open(&env, &det_path, opts)?;
        let id = engine::open(&env, &spec.id.onnx, opts)?;
        let sam = if sam {
            let e = engine::open(&env, &spec.sam.encoder, opts)?;
            let d = engine::open(&env, &spec.sam.decoder, opts)?;
            Some(Sam::new(e, d)?)
        } else {
            None
        };
        Ok(Models {
            spec,
            det,
            id,
            sam,
            batch: 8,
        })
    }

    /// Hand unused GPU arena memory back after a clip (the sessions stay loaded).
    pub fn release(&mut self) -> Result<()> {
        self.det.release()?;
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
        let d = &self.spec.det;
        let (x, shape, _) = detect::prepare(frames, d)?;
        let shape_i: Vec<i64> = shape.iter().map(|&v| v as i64).collect();
        let fp16 = self
            .det
            .session
            .inputs()
            .first()
            .and_then(|i| i.dtype().tensor_type())
            == Some(TensorElementType::Float16);
        let input: ort::value::DynValue = if fp16 {
            let h: Vec<half::f16> = x.iter().map(|&v| half::f16::from_f32(v)).collect();
            Tensor::from_array((shape_i, h))?.into_dyn()
        } else {
            Tensor::from_array((shape_i, x))?.into_dyn()
        };
        let out = self
            .det
            .session
            .run_with_options(ort::inputs![d.input.as_str() => input], &self.det.run_opts)
            .context("detector")?;
        let (oshape, data): (Vec<i64>, Vec<f32>) = if fp16 {
            let (s, v) = out[d.output.as_str()]
                .try_extract_tensor::<half::f16>()
                .context("detector output")?;
            (s.to_vec(), v.iter().map(|h| h.to_f32()).collect())
        } else {
            let (s, v) = out[d.output.as_str()]
                .try_extract_tensor::<f32>()
                .context("detector output")?;
            (s.to_vec(), v.to_vec())
        };
        ensure!(
            oshape.len() == 3 && oshape[0] as usize == frames.len(),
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
        Ok(frames
            .iter()
            .enumerate()
            .map(|(i, f)| {
                detect::decode(
                    &data[i * per..(i + 1) * per],
                    nc,
                    (shape[3], shape[2]),
                    (f.width, f.height),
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
        let input =
            Tensor::from_array((vec![at.len() as i64, 3, s.size as i64, s.size as i64], x))?;
        let out = self
            .id
            .session
            .run_with_options(ort::inputs![s.input.as_str() => input], &self.id.run_opts)
            .context("identity")?;
        let (_, scores) = out[s.output.as_str()]
            .try_extract_tensor::<f32>()
            .context("identity output")?;
        ensure!(
            scores.len() == at.len(),
            "identity returned {} scores for {} crops",
            scores.len(),
            at.len()
        );
        for (&(fi, di), &v) in at.iter().zip(scores) {
            dets[fi][di].emma_score = Some(round_py(v as f64, s.score_decimals));
        }
        Ok(at.len())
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
    /// frame per source frame at the container rate, like infer.py). `on_frame` sees each result (and the masks).
    pub fn annotate(
        &mut self,
        src: &Path,
        dst: &Path,
        highlight: bool,
        mut on_frame: impl FnMut(usize, &[Det], Option<&[Option<Vec<bool>>]>),
    ) -> Result<Timings> {
        let t0 = Instant::now();
        let mut t = Timings::default();
        let mut dec =
            video::Decoder::open(src).with_context(|| format!("decoding {}", src.display()))?;
        let info = dec.info;
        let enc = video::Encoder::create(dst, info.width, info.height, info.fps)?;
        let mut tracker = Tracker::new(&self.spec.tracker, info.fps);
        let sam_before = self.sam.as_ref().map(|s| s.stages).unwrap_or_default();
        let spec = self.spec.clone();
        let batch = self.batch.max(1);
        type Drawn = (Rgb, Vec<Det>, Option<Vec<Option<Vec<bool>>>>);
        // decode -> [models] -> draw + encode: the CPU ends run beside the GPU stages
        let (frames_tx, frames_rx) = mpsc::sync_channel::<Result<Rgb>>(batch * 2);
        let (draw_tx, draw_rx) = mpsc::sync_channel::<Drawn>(batch);
        let (index, side) =
            std::thread::scope(|sc| -> Result<(usize, (Duration, Duration, Duration))> {
                let reader = sc.spawn(move || {
                    let mut busy = Duration::ZERO;
                    loop {
                        let s = Instant::now();
                        let f = dec.next_frame();
                        busy += s.elapsed();
                        let end = !matches!(f, Ok(Some(_)));
                        let msg = match f {
                            Ok(Some(f)) => Ok(f),
                            Ok(None) => break,
                            Err(e) => Err(e),
                        };
                        if frames_tx.send(msg).is_err() || end {
                            break;
                        }
                    }
                    busy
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
                    let mut done = false;
                    while !done {
                        let mut buf = vec![];
                        while buf.len() < batch {
                            match frames_rx.recv() {
                                Ok(f) => buf.push(f?),
                                Err(_) => {
                                    done = true;
                                    break;
                                }
                            }
                        }
                        if buf.is_empty() {
                            break;
                        }
                        let refs: Vec<&Rgb> = buf.iter().collect();
                        let s = Instant::now();
                        let mut dets = self.detect(&refs)?;
                        t.detect += s.elapsed();
                        let s = Instant::now();
                        t.cats += self.identify(&refs, &mut dets)?;
                        t.identify += s.elapsed();
                        for (frame, mut ds) in buf.into_iter().zip(dets) {
                            tracker.update(&mut ds, index as i64);
                            for d in &mut ds {
                                let score = if d.class == self.spec.cat_class
                                    && d.emma_score_smoothed.is_some()
                                {
                                    d.emma_score_smoothed
                                } else {
                                    d.emma_score
                                };
                                d.label = self.label(d, score);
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
                let decode = reader
                    .join()
                    .map_err(|_| anyhow::anyhow!("decoding thread panicked"))?;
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
