//! SAM 2.1 (base) box prompts: image encoder once per frame, mask decoder for every cat box.
//! Tensor names come from spec.json when it lists them, else from the graphs: decoder inputs
//! named like encoder outputs get those tensors; the prompt inputs are the ones whose names
//! contain "coord" / "label"; optional "mask_input" / "has_mask_input" get zeros.

use crate::{
    engine::{Device, Model},
    image::{Rgb, letterbox, push_chw},
    spec::Sam as Params,
};
use anyhow::{Context, Result, bail, ensure};
use ort::{
    memory::{AllocationDevice, AllocatorType, MemoryInfo, MemoryType},
    session::SessionInputValue,
    value::Tensor,
};
use std::borrow::Cow;

pub struct Sam {
    pub encoder: Model,
    pub decoder: Model,
    enc_in: String,
    enc_out: Vec<String>,
    coords: String,
    labels: String,
    zeros: Vec<(String, Vec<i64>)>,
    masks_out: String,
    scores_out: String,
    /// time in preprocessing, encoder, decoder, mask upscaling (summed)
    pub stages: [std::time::Duration; 4],
}

fn name_like<'a>(names: &'a [String], keys: &[&str]) -> Option<&'a String> {
    names
        .iter()
        .find(|n| keys.iter().any(|k| n.to_lowercase().contains(k)))
}

impl Sam {
    pub fn new(encoder: Model, decoder: Model) -> Result<Self> {
        let enc_in = encoder
            .session
            .inputs()
            .first()
            .context("SAM encoder has no input")?
            .name()
            .to_owned();
        let enc_out: Vec<String> = encoder
            .session
            .outputs()
            .iter()
            .map(|o| o.name().to_owned())
            .collect();
        let dec_in: Vec<String> = decoder
            .session
            .inputs()
            .iter()
            .map(|o| o.name().to_owned())
            .collect();
        let dec_out: Vec<String> = decoder
            .session
            .outputs()
            .iter()
            .map(|o| o.name().to_owned())
            .collect();
        for e in &enc_out {
            ensure!(
                dec_in.contains(e),
                "SAM decoder has no input named like encoder output {e} (inputs {dec_in:?})"
            );
        }
        let coords = name_like(&dec_in, &["coord"])
            .context("SAM decoder: no point-coords input")?
            .clone();
        let labels = name_like(&dec_in, &["label"])
            .context("SAM decoder: no point-labels input")?
            .clone();
        let mut zeros = vec![];
        for o in decoder.session.inputs() {
            let n = o.name().to_owned();
            if enc_out.contains(&n) || n == coords || n == labels {
                continue;
            }
            let Some(shape) = o.dtype().tensor_shape() else {
                bail!("SAM decoder input {n} is not a tensor")
            };
            let shape: Vec<i64> = shape.iter().map(|&d| if d < 0 { 1 } else { d }).collect();
            zeros.push((n, shape));
        }
        let masks_out = name_like(&dec_out, &["mask"])
            .context("SAM decoder: no mask output")?
            .clone();
        let scores_out = name_like(&dec_out, &["iou", "score"])
            .context("SAM decoder: no score output")?
            .clone();
        Ok(Sam {
            encoder,
            decoder,
            enc_in,
            enc_out,
            coords,
            labels,
            zeros,
            masks_out,
            scores_out,
            stages: Default::default(),
        })
    }

    /// Masks (frame-sized, row-major) for `boxes` (rounded xyxy); None = dropped by the score filter.
    pub fn segment(
        &mut self,
        frame: &Rgb,
        boxes: &[[f64; 4]],
        p: &Params,
    ) -> Result<Vec<Option<Vec<bool>>>> {
        if boxes.is_empty() {
            return Ok(vec![]);
        }
        let t = std::time::Instant::now();
        let lb = &p.letterbox;
        let (img, place) = letterbox(
            frame, lb.width, lb.height, lb.stride, lb.center, lb.scaleup, lb.pad,
        );
        let mut x = Vec::new();
        push_chw(&mut x, &img, 1.0, p.mean, p.std);
        let input = Tensor::from_array((vec![1i64, 3, img.height as i64, img.width as i64], x))?;
        self.stages[0] += t.elapsed();
        let t = std::time::Instant::now();
        // On CUDA the encoder's outputs stay in device memory (an IO binding) and go to the
        // decoder from there: ~17 MB less to copy down and up again per frame.
        let bind = match self.encoder.device {
            Device::Cuda(id) => {
                let mut b = self.encoder.session.create_binding()?;
                b.bind_input(self.enc_in.as_str(), &input)?;
                let mem = MemoryInfo::new(
                    AllocationDevice::CUDA,
                    id,
                    AllocatorType::Device,
                    MemoryType::Default,
                )?;
                for name in &self.enc_out {
                    b.bind_output_to_device(name.as_str(), &mem)?;
                }
                Some(b)
            }
            Device::Cpu => None,
        };
        let mut enc = match &bind {
            Some(b) => self
                .encoder
                .session
                .run_binding_with_options(b, &self.encoder.run_opts),
            None => self.encoder.session.run_with_options(
                ort::inputs![self.enc_in.as_str() => input],
                &self.encoder.run_opts,
            ),
        }
        .context("SAM encoder")?;
        // the encoder's outputs go straight into the decoder (no copy through Vec)
        let mut feats = vec![];
        for name in &self.enc_out {
            feats.push((
                name.clone(),
                enc.remove(name.as_str())
                    .with_context(|| format!("SAM encoder output {name}"))?,
            ));
        }
        drop(enc);
        self.stages[1] += t.elapsed();
        let t = std::time::Instant::now();
        let r = place.gain;
        let n = boxes.len() as i64;
        let coords: Vec<f32> = boxes
            .iter()
            .flat_map(|b| [b[0] * r, b[1] * r, b[2] * r, b[3] * r])
            .map(|v| v as f32)
            .collect();
        let labels: Vec<f32> = boxes.iter().flat_map(|_| p.point_labels).collect();
        let mut inputs: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = vec![];
        for (name, value) in &feats {
            inputs.push((Cow::from(name.as_str()), value.into()));
        }
        inputs.push((
            Cow::from(self.coords.as_str()),
            Tensor::from_array((vec![n, 2, 2], coords))?.into(),
        ));
        inputs.push((
            Cow::from(self.labels.as_str()),
            Tensor::from_array((vec![n, 2], labels))?.into(),
        ));
        for (name, shape) in &self.zeros {
            let k: i64 = shape.iter().product();
            inputs.push((
                Cow::from(name.as_str()),
                Tensor::from_array((shape.clone(), vec![0f32; k.max(0) as usize]))?.into(),
            ));
        }
        let dec = self
            .decoder
            .session
            .run_with_options(inputs, &self.decoder.run_opts)
            .context("SAM decoder")?;
        let (_, scores) = dec[self.scores_out.as_str()]
            .try_extract_tensor::<f32>()
            .context("SAM scores")?;
        let (mshape, logits) = dec[self.masks_out.as_str()]
            .try_extract_tensor::<f32>()
            .context("SAM masks")?;
        let d = mshape.len();
        ensure!(
            d >= 3 && mshape[0] == n,
            "SAM mask output has shape {:?} for {n} boxes",
            mshape.to_vec()
        );
        let (mh, mw) = (mshape[d - 2] as usize, mshape[d - 1] as usize);
        let per = logits.len() / boxes.len();
        let per_score = scores.len() / boxes.len();
        ensure!(
            per >= mh * mw && per_score >= 1,
            "SAM decoder outputs too small"
        );
        self.stages[2] += t.elapsed();
        let t = std::time::Instant::now();
        let mut out = vec![];
        for i in 0..boxes.len() {
            // multimask_output=False: the first mask of each box
            if scores[i * per_score] <= p.score_min_exclusive {
                out.push(None);
                continue;
            }
            let m = &logits[i * per..i * per + mh * mw];
            let mask = upscale_mask(m, mw, mh, frame.width, frame.height, p.mask_threshold);
            out.push(Some(mask));
        }
        self.stages[3] += t.elapsed();
        Ok(out)
    }
}

/// ultralytics scale_masks(padding=False) + F.interpolate(bilinear, align_corners=False) + > thr.
pub fn upscale_mask(
    logits: &[f32],
    mw: usize,
    mh: usize,
    w0: usize,
    h0: usize,
    thr: f32,
) -> Vec<bool> {
    let gain = (mh as f64 / h0 as f64).min(mw as f64 / w0 as f64);
    let pad_w = mw as f64 - (w0 as f64 * gain).round_ties_even();
    let pad_h = mh as f64 - (h0 as f64 * gain).round_ties_even();
    let bottom = (mh as f64 - (pad_h + 0.1).round_ties_even()).max(1.0) as usize;
    let right = (mw as f64 - (pad_w + 0.1).round_ties_even()).max(1.0) as usize;
    let (ih, iw) = (bottom.min(mh), right.min(mw));
    let taps = |inn: usize, out: usize| -> Vec<(usize, usize, f32)> {
        let scale = inn as f32 / out as f32;
        (0..out)
            .map(|d| {
                let src = ((d as f32 + 0.5) * scale - 0.5).max(0.0);
                let i0 = (src.floor() as usize).min(inn - 1);
                let i1 = (i0 + 1).min(inn - 1);
                (i0, i1, src - i0 as f32)
            })
            .collect()
    };
    let xs = taps(iw, w0);
    let ys = taps(ih, h0);
    let mut out = vec![false; w0 * h0];
    // An output pixel can only pass the threshold when one of its four low-res taps does
    // (a convex combination of values <= thr stays <= thr): skip everything else.
    let hot = |x: usize, y: usize| logits[y * mw + x] > thr;
    let (mut lx0, mut lx1, mut ly0, mut ly1) = (usize::MAX, 0, usize::MAX, 0);
    for y in 0..ih {
        for x in 0..iw {
            if hot(x, y) {
                (lx0, lx1, ly0, ly1) = (lx0.min(x), lx1.max(x), ly0.min(y), ly1.max(y));
            }
        }
    }
    if lx0 == usize::MAX {
        return out;
    }
    let x_start = xs.partition_point(|&(_, x1, _)| x1 < lx0);
    let x_end = xs.partition_point(|&(x0, _, _)| x0 <= lx1);
    let xs = &xs[x_start..x_end];

    // Adjacent output rows reuse the same two source rows when upsampling.
    // Cache their horizontal blends, then the vertical pass is contiguous.
    let mut horizontal = [vec![0f32; xs.len()], vec![0f32; xs.len()]];
    let mut cached = [None; 2];
    for (y, &(y0, y1, ly)) in ys.iter().enumerate() {
        if y1 < ly0 || y0 > ly1 {
            continue;
        }
        for row in [y0, y1] {
            let slot = row % 2;
            if cached[slot] != Some(row) {
                let src = &logits[row * mw..row * mw + iw];
                for (dst, &(x0, x1, lx)) in horizontal[slot].iter_mut().zip(xs) {
                    *dst = src[x0] * (1.0 - lx) + src[x1] * lx;
                }
                cached[slot] = Some(row);
            }
        }
        let dst = &mut out[y * w0 + x_start..y * w0 + x_end];
        for ((pixel, &top), &bottom) in dst
            .iter_mut()
            .zip(&horizontal[y0 % 2])
            .zip(&horizontal[y1 % 2])
        {
            *pixel = top * (1.0 - ly) + bottom * ly > thr;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cached_rows_match_scalar_interpolation() {
        let logits: Vec<f32> = (0..35).map(|i| ((i * 13) % 17) as f32 - 8.0).collect();
        // A 7x5 mask, with the unpadded source width/height for each target.
        for (w, h, iw, ih) in [
            (21, 15, 7, 5),
            (25, 5, 7, 1),
            (3, 19, 1, 5),
            (4, 3, 7, 5),
            (1, 1, 5, 5),
        ] {
            for thr in [-8.0, 0.0, 2.5, 7.0, 8.0] {
                let actual = upscale_mask(&logits, 7, 5, w, h, thr);
                let tap = |p: usize, src: usize, dst: usize| {
                    let pos = ((p as f32 + 0.5) * (src as f32 / dst as f32) - 0.5).max(0.0);
                    let lo = (pos as usize).min(src - 1);
                    (lo, (lo + 1).min(src - 1), pos - lo as f32)
                };
                for y in 0..h {
                    let (a, b, dy) = tap(y, ih, h);
                    for x in 0..w {
                        let (l, r, dx) = tap(x, iw, w);
                        let row =
                            |j: usize| logits[j * 7 + l] * (1.0 - dx) + logits[j * 7 + r] * dx;
                        let expected = row(a) * (1.0 - dy) + row(b) * dy > thr;
                        assert_eq!(
                            actual[y * w + x],
                            expected,
                            "{w}x{h} at ({x},{y}), threshold {thr}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn upscale_block() {
        let mut l = vec![-5.0f32; 256 * 256];
        for y in 20..100 {
            for x in 40..200 {
                l[y * 256 + x] = 8.0;
            }
        }
        let m = upscale_mask(&l, 256, 256, 2560, 1440, 0.0);
        let on = m.iter().filter(|&&b| b).count();
        assert!(on > 1_000_000, "{on}");
        assert!(m[600 * 2560 + 1200]);
        assert!(!m[100 * 2560 + 100]);
    }
}
