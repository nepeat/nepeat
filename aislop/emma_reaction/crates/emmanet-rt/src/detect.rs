//! Stage 1: letterbox, raw YOLO head, NMS, boxes back to the frame (ultralytics 8.4.51 semantics).

use crate::{
    image::{Placement, Rgb, letterbox, push_chw},
    spec::Detector,
};
use anyhow::{Result, ensure};

/// Round `x` to `n` decimal places.
pub fn round_py(x: f64, n: usize) -> f64 {
    let scale = 10f64.powi(n as i32);
    (x * scale).round() / scale
}

/// One detection, in original-frame pixels.
#[derive(Clone, Debug, PartialEq)]
pub struct Det {
    /// the float box straight from the model (the identity crop uses this)
    pub raw: [f64; 4],
    /// `round(v, 1)`: what the tracker, SAM and drawing use and what JSON reports
    pub xyxy: [f64; 4],
    pub class: usize,
    /// `round(conf, 4)`
    pub conf: f64,
    pub emma_score: Option<f64>,
    pub emma_score_smoothed: Option<f64>,
    pub track_id: Option<u64>,
    pub label: String,
}

/// Letterbox a batch (all frames must letterbox to the same size, as in python's batches).
pub fn prepare(frames: &[&Rgb], d: &Detector) -> Result<(Vec<f32>, [usize; 4], Vec<Placement>)> {
    let lb = &d.letterbox;
    let mut data = vec![];
    let mut size = None;
    let mut placements = vec![];
    for f in frames {
        let (img, p) = letterbox(
            f, lb.width, lb.height, lb.stride, lb.center, lb.scaleup, lb.pad,
        );
        if size.is_none() {
            data.reserve_exact(img.data.len() * frames.len());
        }
        ensure!(
            size.is_none_or(|s| s == (img.width, img.height)),
            "frames of one detector batch letterbox to different sizes"
        );
        size = Some((img.width, img.height));
        push_chw(&mut data, &img, 255.0, [0.0; 3], [1.0; 3]);
        placements.push(p);
    }
    let (w, h) = size.unwrap_or((lb.width, lb.height));
    Ok((data, [frames.len(), 3, h, w], placements))
}

fn iou32(a: &[f32; 4], b: &[f32; 4]) -> f32 {
    let area = |r: &[f32; 4]| (r[2] - r[0]) * (r[3] - r[1]);
    let w = (a[2].min(b[2]) - a[0].max(b[0])).max(0.0);
    let h = (a[3].min(b[3]) - a[1].max(b[1])).max(0.0);
    let inter = w * h;
    inter / (area(a) + area(b) - inter)
}

/// `non_max_suppression` + `scale_boxes` for one image. `out` is the [4+nc, A] slice
/// (row-major), `input` the letterboxed (w, h), `orig` the frame (w, h).
pub fn decode(
    out: &[f32],
    nc: usize,
    input: (usize, usize),
    orig: (usize, usize),
    d: &Detector,
) -> Vec<Det> {
    let a = out.len() / (4 + nc);
    let mut cand: Vec<([f32; 4], f32, usize)> = vec![];
    for i in 0..a {
        let (mut best, mut cls) = (f32::MIN, 0);
        for c in 0..nc {
            let s = out[(4 + c) * a + i];
            if s > best {
                best = s;
                cls = c;
            }
        }
        if best > d.conf {
            let (cx, cy, w, h) = (out[i], out[a + i], out[2 * a + i], out[3 * a + i]);
            cand.push((
                [cx - w / 2.0, cy - h / 2.0, cx + w / 2.0, cy + h / 2.0],
                best,
                cls,
            ));
        }
    }
    cand.sort_by(|x, y| y.1.total_cmp(&x.1));
    cand.truncate(d.max_nms);
    // class-aware NMS by offsetting boxes, greedy in score order (torchvision.ops.nms)
    let shifted: Vec<[f32; 4]> = cand
        .iter()
        .map(|(b, _, c)| {
            let o = *c as f32 * d.max_wh;
            [b[0] + o, b[1] + o, b[2] + o, b[3] + o]
        })
        .collect();
    let mut dead = vec![false; cand.len()];
    let mut keep = vec![];
    for i in 0..cand.len() {
        if dead[i] {
            continue;
        }
        keep.push(i);
        if keep.len() >= d.max_det {
            break;
        }
        for j in i + 1..cand.len() {
            if !dead[j] && iou32(&shifted[i], &shifted[j]) > d.iou {
                dead[j] = true;
            }
        }
    }
    // scale_boxes(img1_shape, boxes, img0_shape), float32 like the torch tensors
    let (wi, hi) = (input.0 as f32, input.1 as f32);
    let (w0, h0) = (orig.0 as f32, orig.1 as f32);
    let gain = (hi / h0).min(wi / w0);
    let pad_x = ((wi - (w0 * gain).round_ties_even()) / 2.0 - 0.1).round_ties_even();
    let pad_y = ((hi - (h0 * gain).round_ties_even()) / 2.0 - 0.1).round_ties_even();
    keep.into_iter()
        .map(|i| {
            let (b, conf, cls) = cand[i];
            let raw = [
                ((b[0] - pad_x) / gain).clamp(0.0, w0) as f64,
                ((b[1] - pad_y) / gain).clamp(0.0, h0) as f64,
                ((b[2] - pad_x) / gain).clamp(0.0, w0) as f64,
                ((b[3] - pad_y) / gain).clamp(0.0, h0) as f64,
            ];
            Det {
                raw,
                xyxy: raw.map(|v| round_py(v, d.box_decimals)),
                class: cls,
                conf: round_py(conf as f64, d.conf_decimals),
                emma_score: None,
                emma_score_smoothed: None,
                track_id: None,
                label: String::new(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounding() {
        assert_eq!(round_py(2.676, 2), 2.68);
        assert_eq!(round_py(0.124, 2), 0.12);
        assert_eq!(round_py(12.25, 1), 12.3);
        assert_eq!(round_py(-0.05, 1), -0.1);
    }
}
