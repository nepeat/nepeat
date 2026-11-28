//! Stage 2 input: build_dataset.crop_box + torchvision Resize(BICUBIC) + Normalize.

use crate::{
    image::{Rgb, push_chw, resize_bicubic_pil, resize_bicubic_pillow},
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

/// Append one normalised CHW tensor for an image that already is a crop (the files of
/// build_dataset's crops.jsonl): the whole image resized, as `train_id.score_pils` does
/// (eval_transform = Resize((size, size), BICUBIC) + Normalize, no pad, no square).
/// The resize is Pillow 13's exactly ([`resize_bicubic_pillow`]).
pub fn push_image(out: &mut Vec<f32>, img: &Rgb, s: &Identity) {
    let img = resize_bicubic_pillow(img, s.size, s.size);
    push_chw(out, &img, 255.0, s.mean, s.std);
}

/// [`push_crop`] with Pillow 13's exact pass order ([`resize_bicubic_pillow`]).
pub fn push_crop_pillow(out: &mut Vec<f32>, frame: &Rgb, xyxy: [f64; 4], s: &Identity) {
    let (x1, y1, x2, y2) = crop_rect(xyxy, frame.width, frame.height, s.pad, s.square);
    let crop = frame.crop(x1, y1, x2, y2);
    let img = resize_bicubic_pillow(&crop, s.size, s.size);
    push_chw(out, &img, 255.0, s.mean, s.std);
}

/// Append one normalised CHW crop for `xyxy` (unrounded box).
pub fn push_crop(out: &mut Vec<f32>, frame: &Rgb, xyxy: [f64; 4], s: &Identity) {
    let (x1, y1, x2, y2) = crop_rect(xyxy, frame.width, frame.height, s.pad, s.square);
    let crop = frame.crop(x1, y1, x2, y2);
    let img = resize_bicubic_pil(&crop, s.size, s.size);
    push_chw(out, &img, 255.0, s.mean, s.std);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_image_is_the_unpadded_full_frame_crop() {
        let data: Vec<u8> = (0..23 * 37 * 3).map(|i| (i * 13 % 253) as u8).collect();
        // portrait and mildly shrunk: the case where the two pass-order rules disagree
        let img = Rgb::new(23, 37, data).expect("23x37 RGB");
        let s = Identity {
            onnx: "id.onnx".into(),
            onnx_fp16: None,
            input: "crops".into(),
            output: "emma_score".into(),
            size: 16,
            pad: 0.0,
            square: false,
            mean: [0.485, 0.456, 0.406],
            std: [0.229, 0.224, 0.225],
            threshold: 0.5,
            unsure: 0.35,
            score_decimals: 4,
        };
        let (mut a, mut b) = (vec![], vec![]);
        push_image(&mut a, &img, &s);
        push_crop_pillow(&mut b, &img, [0.0, 0.0, 23.0, 37.0], &s);
        assert_eq!(a.len(), 3 * 16 * 16);
        assert_eq!(a, b);
    }
}
