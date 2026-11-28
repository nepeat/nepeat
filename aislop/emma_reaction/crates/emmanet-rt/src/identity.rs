//! Stage 2 input: build_dataset.crop_box + torchvision Resize(BICUBIC) + Normalize.

use crate::{
    image::{Rgb, push_chw, resize_bicubic_pil},
    spec::Identity,
};

/// The crop rectangle of `crop_box(img, xyxy, pad, square)` (half-open, clamped).
pub fn crop_rect(
    xyxy: [f64; 4],
    width: usize,
    height: usize,
    pad: f64,
    square: bool,
) -> (usize, usize, usize, usize) {
    let [mut x1, mut y1, mut x2, mut y2] = xyxy;
    let (w, h) = (x2 - x1, y2 - y1);
    x1 -= pad * w;
    x2 += pad * w;
    y1 -= pad * h;
    y2 += pad * h;
    if square {
        let s = (x2 - x1).max(y2 - y1);
        let (cx, cy) = ((x1 + x2) / 2.0, (y1 + y2) / 2.0);
        (x1, x2, y1, y2) = (cx - s / 2.0, cx + s / 2.0, cy - s / 2.0, cy + s / 2.0);
    }
    let r = |v: f64| v.round_ties_even() as i64;
    let x1 = r(x1).max(0);
    let y1 = r(y1).max(0);
    let x2 = r(x2).min(width as i64);
    let y2 = r(y2).min(height as i64);
    // PIL crop((x1, y1, max(x2, x1+1), max(y2, y1+1)))
    (
        x1 as usize,
        y1 as usize,
        x2.max(x1 + 1) as usize,
        y2.max(y1 + 1) as usize,
    )
}

/// Append one normalised CHW crop for `xyxy` (unrounded box).
pub fn push_crop(out: &mut Vec<f32>, frame: &Rgb, xyxy: [f64; 4], s: &Identity) {
    let (x1, y1, x2, y2) = crop_rect(xyxy, frame.width, frame.height, s.pad, s.square);
    let crop = frame.crop(x1, y1, x2, y2);
    let img = resize_bicubic_pil(&crop, s.size, s.size);
    push_chw(out, &img, 255.0, s.mean, s.std);
}
