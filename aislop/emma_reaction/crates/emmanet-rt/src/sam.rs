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
    let near = |t: &(usize, usize, f32), lo: usize, hi: usize| t.1 >= lo && t.0 <= hi;
    let xr: Vec<usize> = (0..w0).filter(|&x| near(&xs[x], lx0, lx1)).collect();
    for (y, &(y0, y1, ly)) in ys.iter().enumerate() {
        if !near(&(y0, y1, ly), ly0, ly1) {
            continue;
        }
        let (r0, r1) = (
            &logits[y0 * mw..y0 * mw + iw],
            &logits[y1 * mw..y1 * mw + iw],
        );
        for &x in &xr {
            let (x0, x1, lx) = xs[x];
            let top = r0[x0] * (1.0 - lx) + r0[x1] * lx;
            let bot = r1[x0] * (1.0 - lx) + r1[x1] * lx;
            out[y * w0 + x] = top * (1.0 - ly) + bot * ly > thr;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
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
