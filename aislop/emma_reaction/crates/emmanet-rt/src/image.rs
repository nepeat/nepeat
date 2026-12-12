//! Pixel operations that must match what the Python pipeline does to its inputs:
//! OpenCV's `INTER_LINEAR` resize (ultralytics letterbox, SAM resize), PIL's antialiased
//! `BICUBIC` resize (torchvision `Resize` on identity crops), crops and tensor layout.

use anyhow::{Result, ensure};

/// An 8-bit RGB image, rows top to bottom, pixels interleaved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rgb {
    pub width: usize,
    pub height: usize,
    pub data: Vec<u8>,
}

impl Rgb {
    pub fn new(width: usize, height: usize, data: Vec<u8>) -> Result<Self> {
        ensure!(
            data.len() == width * height * 3,
            "{width}x{height} RGB needs {} bytes, got {}",
            width * height * 3,
            data.len()
        );
        Ok(Rgb {
            width,
            height,
            data,
        })
    }

    pub fn filled(width: usize, height: usize, value: u8) -> Self {
        Rgb {
            width,
            height,
            data: vec![value; width * height * 3],
        }
    }

    /// Copy of the rectangle [x1, x2) x [y1, y2) (clamped to the image, at least 1x1).
    pub fn crop(&self, x1: usize, y1: usize, x2: usize, y2: usize) -> Rgb {
        let x1 = x1.min(self.width.saturating_sub(1));
        let y1 = y1.min(self.height.saturating_sub(1));
        let x2 = x2.clamp(x1 + 1, self.width.max(x1 + 1));
        let y2 = y2.clamp(y1 + 1, self.height.max(y1 + 1));
        let (w, h) = (x2 - x1, y2 - y1);
        let mut data = Vec::with_capacity(w * h * 3);
        for y in y1..y2 {
            let row = (y * self.width + x1) * 3;
            data.extend_from_slice(&self.data[row..row + w * 3]);
        }
        Rgb {
            width: w,
            height: h,
            data,
        }
    }
}

// ---------------------------------------------------------------- OpenCV INTER_LINEAR

const COEF_BITS: i32 = 11;
const COEF_SCALE: f32 = (1 << COEF_BITS) as f32;

// OpenCV's saturate_cast<short>(float): round half to even, then clamp.
fn sat_short(v: f32) -> i32 {
    (v.round_ties_even() as i32).clamp(i16::MIN as i32, i16::MAX as i32)
}

// Per destination index: source index and the two fixed-point weights (cv::resize, INTER_LINEAR).
type Tap = (usize, usize, i32, i32);

fn linear_taps(src: usize, dst: usize, rows: bool) -> Vec<Tap> {
    let scale = 1.0 / (dst as f64 / src as f64);
    (0..dst)
        .map(|d| {
            let mut f = ((d as f64 + 0.5) * scale - 0.5) as f32;
            let mut s = f.floor() as i64;
            f -= s as f32;
            let last = src as i64 - 1;
            // OpenCV clamps horizontal fractions. Vertically it clamps each row index
            // and retains the weights, which affects rounding at upscaled borders.
            if !rows && (s < 0 || s >= last) {
                s = s.clamp(0, last);
                f = 0.0;
            }
            (
                s.clamp(0, last) as usize,
                (s + 1).clamp(0, last) as usize,
                sat_short((1.0 - f) * COEF_SCALE),
                sat_short(f * COEF_SCALE),
            )
        })
        .collect()
}

/// `cv2.resize(img, (width, height), interpolation=cv2.INTER_LINEAR)` on uint8: OpenCV's
/// fixed-point weights and its vectorised vertical pass. Output rows are split over threads.
pub fn resize_linear(src: &Rgb, width: usize, height: usize) -> Rgb {
    let threads = std::thread::available_parallelism()
        .map_or(4, |n| n.get())
        .min(8);
    resize_linear_with_threads(src, width, height, threads)
}

/// For callers which already distribute images across worker threads.
pub fn resize_linear_serial(src: &Rgb, width: usize, height: usize) -> Rgb {
    resize_linear_with_threads(src, width, height, 1)
}

fn resize_linear_with_threads(src: &Rgb, width: usize, height: usize, threads: usize) -> Rgb {
    if src.width == width && src.height == height {
        return src.clone();
    }
    let xs = linear_taps(src.width, width, false);
    let ys = linear_taps(src.height, height, true);
    let band = height.div_ceil(threads).max(16);
    let mut data = vec![0; width * height * 3];
    if band >= height {
        linear_rows(src, &xs, &ys, &mut data);
    } else {
        std::thread::scope(|sc| {
            for (rows, out) in ys
                .chunks(band)
                .zip(data.chunks_mut((width * 3 * band).max(1)))
            {
                let xs = &xs;
                sc.spawn(move || linear_rows(src, xs, rows, out));
            }
        });
    }
    Rgb {
        width,
        height,
        data,
    }
}

fn linear_rows(src: &Rgb, xs: &[Tap], ys: &[Tap], out: &mut [u8]) {
    let stride = xs.len() * 3;
    // Adjacent source rows occupy different slots. Keep only the two horizontal
    // sums needed by the vertical pass and reuse their allocations across the band.
    let mut rows = [vec![0i32; stride], vec![0i32; stride]];
    let mut cached = [None; 2];
    for (&(sy, ny, b0, b1), dest) in ys.iter().zip(out.chunks_exact_mut(stride)) {
        for y in [sy, ny] {
            let slot = y % 2;
            if cached[slot] == Some(y) {
                continue;
            }
            let line = &src.data[y * src.width * 3..(y + 1) * src.width * 3];
            for (&(sx, nx, a0, a1), pixel) in xs.iter().zip(rows[slot].as_chunks_mut::<3>().0) {
                for c in 0..3 {
                    pixel[c] = line[sx * 3 + c] as i32 * a0 + line[nx * 3 + c] as i32 * a1;
                }
            }
            cached[slot] = Some(y);
        }
        // OpenCV's vectorised VResizeLinear: rows pre-shifted by 4,
        // 16-bit high multiplies, +2 >> 2.
        for ((d, &upper), &lower) in dest.iter_mut().zip(&rows[sy % 2]).zip(&rows[ny % 2]) {
            let a = ((upper >> 4).clamp(i16::MIN as i32, i16::MAX as i32) * b0) >> 16;
            let b = ((lower >> 4).clamp(i16::MIN as i32, i16::MAX as i32) * b1) >> 16;
            let v = (a + b).clamp(i16::MIN as i32, i16::MAX as i32);
            *d = ((v + 2) >> 2).clamp(0, 255) as u8;
        }
    }
}

// ---------------------------------------------------------------- PIL BICUBIC (antialiased)

const PRECISION_BITS: u32 = 32 - 8 - 2;

fn bicubic(x: f64) -> f64 {
    let a = -0.5;
    let x = x.abs();
    if x < 1.0 {
        ((a + 2.0) * x - (a + 3.0)) * x * x + 1.0
    } else if x < 2.0 {
        (((x - 5.0) * x + 8.0) * x - 4.0) * a
    } else {
        0.0
    }
}

// PIL's precompute_coeffs + normalize_coeffs_8bpc: (first source index, fixed-point weights).
fn pil_coeffs(in_size: usize, out_size: usize) -> Vec<(usize, Vec<i32>)> {
    let scale = in_size as f64 / out_size as f64;
    let filterscale = scale.max(1.0);
    let support = 2.0 * filterscale;
    (0..out_size)
        .map(|xx| {
            let center = (xx as f64 + 0.5) * scale;
            let ss = 1.0 / filterscale;
            let xmin = ((center - support + 0.5) as i64).max(0) as usize;
            let xmax = ((center + support + 0.5) as i64).min(in_size as i64) as usize;
            let n = xmax.saturating_sub(xmin);
            let w: Vec<f64> = (0..n)
                .map(|x| bicubic((x as f64 + xmin as f64 - center + 0.5) * ss))
                .collect();
            let ww: f64 = w.iter().sum();
            let k = w
                .iter()
                .map(|&v| {
                    let v = if ww != 0.0 { v / ww } else { v };
                    let f = v * (1u32 << PRECISION_BITS) as f64;
                    if v < 0.0 {
                        (-0.5 + f) as i32
                    } else {
                        (0.5 + f) as i32
                    }
                })
                .collect();
            (xmin, k)
        })
        .collect()
}

// Pillow accumulates in INT32
fn clip8(v: i32) -> u8 {
    if v >= (1i32 << PRECISION_BITS << 8) {
        255
    } else if v <= 0 {
        0
    } else {
        (v >> PRECISION_BITS) as u8
    }
}

/// Pillow 13's pass order (Resample.c, ImagingResampleInner): vertical first only when the
/// height shrinks by more than twice what the width shrinks by.
pub fn pillow_vertical_first(src_w: usize, src_h: usize, width: usize, height: usize) -> bool {
    let dh = src_h as i64 - height as i64;
    dh > 0 && dh > (src_w as i64 - width as i64) * 2
}

/// `Image.resize((width, height), BICUBIC)` with Pillow 13's pass-order rule.
pub fn resize_bicubic_pillow(src: &Rgb, width: usize, height: usize) -> Rgb {
    let vf = pillow_vertical_first(src.width, src.height, width, height);
    resize_bicubic_pil_passes(src, width, height, vf)
}

/// Bicubic resize with the pass order given (`vertical_first`).
pub fn resize_bicubic_pil_passes(
    src: &Rgb,
    width: usize,
    height: usize,
    vertical_first: bool,
) -> Rgb {
    let mut img = src.clone();
    if vertical_first && height != src.height {
        img = vertical(&img, height);
    }
    if width != img.width {
        img = horizontal(&img, width);
    }
    if height != img.height {
        img = vertical(&img, height);
    }
    img
}

fn horizontal(src: &Rgb, width: usize) -> Rgb {
    let k = pil_coeffs(src.width, width);
    let mut data = Vec::with_capacity(width * src.height * 3);
    for line in src.data.chunks_exact(src.width * 3) {
        for (xmin, w) in &k {
            let taps = &line[xmin * 3..(xmin + w.len()) * 3];
            let mut ss = [1i32 << (PRECISION_BITS - 1); 3];
            for (p, &wi) in taps.as_chunks::<3>().0.iter().zip(w) {
                ss[0] = ss[0].wrapping_add(p[0] as i32 * wi);
                ss[1] = ss[1].wrapping_add(p[1] as i32 * wi);
                ss[2] = ss[2].wrapping_add(p[2] as i32 * wi);
            }
            data.extend(ss.map(clip8));
        }
    }
    Rgb {
        width,
        height: src.height,
        data,
    }
}

fn vertical(img: &Rgb, height: usize) -> Rgb {
    let k = pil_coeffs(img.height, height);
    let w3 = img.width * 3;
    let mut data = Vec::with_capacity(w3 * height);
    let mut acc = vec![0i32; w3];
    for (ymin, w) in &k {
        acc.fill(1 << (PRECISION_BITS - 1));
        for (i, &wi) in w.iter().enumerate() {
            let row = &img.data[(ymin + i) * w3..(ymin + i + 1) * w3];
            for (a, &p) in acc.iter_mut().zip(row) {
                *a = a.wrapping_add(p as i32 * wi);
            }
        }
        data.extend(acc.iter().map(|&v| clip8(v)));
    }
    Rgb {
        width: img.width,
        height,
        data,
    }
}

// ---------- letterbox + tensors

/// Where the letterbox put the image: scale and the left/top padding.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placement {
    pub gain: f64,
    pub left: usize,
    pub top: usize,
    pub width: usize,
    pub height: usize,
}

/// Size of a letterboxed image for a `(h, w)` target: ultralytics' LetterBox geometry.
/// `stride`: Some(s) = minimal rectangle (auto); None = the full target.
pub fn letterbox_geometry(
    src_w: usize,
    src_h: usize,
    target_w: usize,
    target_h: usize,
    stride: Option<usize>,
    center: bool,
    scaleup: bool,
) -> (Placement, usize, usize, usize, usize) {
    let mut r = (target_h as f64 / src_h as f64).min(target_w as f64 / src_w as f64);
    if !scaleup {
        r = r.min(1.0);
    }
    let uw = (src_w as f64 * r).round_ties_even() as usize;
    let uh = (src_h as f64 * r).round_ties_even() as usize;
    let (mut dw, mut dh) = (target_w as f64 - uw as f64, target_h as f64 - uh as f64);
    if let Some(s) = stride {
        dw = dw.rem_euclid(s as f64);
        dh = dh.rem_euclid(s as f64);
    }
    if center {
        dw /= 2.0;
        dh /= 2.0;
    }
    let pyround = |v: f64| v.round_ties_even().max(0.0) as usize;
    let (top, bottom) = (
        if center { pyround(dh - 0.1) } else { 0 },
        pyround(dh + 0.1),
    );
    let (left, right) = (
        if center { pyround(dw - 0.1) } else { 0 },
        pyround(dw + 0.1),
    );
    (
        Placement {
            gain: r,
            left,
            top,
            width: uw,
            height: uh,
        },
        top,
        bottom,
        left,
        right,
    )
}

/// Resize (INTER_LINEAR) and pad with `pad`, like ultralytics' LetterBox.
pub fn letterbox(
    src: &Rgb,
    target_w: usize,
    target_h: usize,
    stride: Option<usize>,
    center: bool,
    scaleup: bool,
    pad: u8,
) -> (Rgb, Placement) {
    let (p, top, bottom, left, right) = letterbox_geometry(
        src.width, src.height, target_w, target_h, stride, center, scaleup,
    );
    let resized = resize_linear(src, p.width, p.height);
    let (w, h) = (p.width + left + right, p.height + top + bottom);
    if (w, h) == (p.width, p.height) {
        return (resized, p);
    }
    let mut out = Rgb::filled(w, h, pad);
    for y in 0..p.height {
        let dst = ((y + top) * w + left) * 3;
        let srcr = y * p.width * 3;
        out.data[dst..dst + p.width * 3].copy_from_slice(&resized.data[srcr..srcr + p.width * 3]);
    }
    (out, p)
}

/// Append `img` as CHW float32: `(v / div - mean[c]) / std[c]` (float32 ops, as torch does).
pub fn push_chw(out: &mut Vec<f32>, img: &Rgb, div: f32, mean: [f32; 3], std: [f32; 3]) {
    let n = img.width * img.height;
    let start = out.len();
    out.resize(start + n * 3, 0.0);
    let (r, rest) = out[start..].split_at_mut(n);
    let (g, b) = rest.split_at_mut(n);
    // Identity crops are already prepared in parallel. A byte lookup avoids spawning
    // three more threads per crop while preserving the original float32 arithmetic.
    if n <= 256 * 256 {
        let tables = std::array::from_fn::<_, 3, _>(|c| {
            std::array::from_fn::<_, 256, _>(|v| (v as f32 / div - mean[c]) / std[c])
        });
        for (((r, g), b), p) in r.iter_mut().zip(g).zip(b).zip(img.data.as_chunks::<3>().0) {
            *r = tables[0][p[0] as usize];
            *g = tables[1][p[1] as usize];
            *b = tables[2][p[2] as usize];
        }
        return;
    }
    std::thread::scope(|sc| {
        for (c, plane) in [r, g, b].into_iter().enumerate() {
            sc.spawn(move || {
                for (o, p) in plane.iter_mut().zip(img.data.as_chunks::<3>().0) {
                    *o = (p[c] as f32 / div - mean[c]) / std[c];
                }
            });
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pillow13_pass_order() {
        // measured with Pillow 13.0.0 on random images resized to 224x224 (h = horizontal first)
        for (w, h, v) in [
            (333, 336, false),
            (336, 333, false),
            (304, 336, false),
            (171, 172, false),
            (100, 150, false),
            (500, 200, false),
            (200, 500, true),
            (1000, 999, false),
        ] {
            assert_eq!(pillow_vertical_first(w, h, 224, 224), v, "{w}x{h}");
        }
    }

    #[test]
    fn upscale_matches_opencv_at_clamped_borders() {
        let src = Rgb::new(3, 2, (0..18).map(|i| (i * 57) as u8).collect()).unwrap();
        // cv2 4.13.0: resize(src, (5, 3), interpolation=INTER_LINEAR)
        let expected = [
            0, 57, 114, 68, 125, 80, 171, 228, 29, 120, 177, 131, 86, 143, 200, 1, 58, 115, 69,
            126, 81, 172, 229, 30, 120, 177, 132, 87, 144, 201, 1, 58, 115, 69, 126, 81, 172, 229,
            30, 121, 178, 133, 87, 144, 201,
        ];
        assert_eq!(resize_linear(&src, 5, 3).data, expected);
        assert_eq!(resize_linear_serial(&src, 5, 3).data, expected);
    }

    #[test]
    fn integer_downscale_samples_pixels() {
        // 3x downscale with INTER_LINEAR samples source pixel 3d+1 exactly
        let data: Vec<u8> = (0..9 * 6 * 3).map(|i| (i * 7 % 251) as u8).collect();
        let src = Rgb::new(9, 6, data).unwrap();
        let out = resize_linear(&src, 3, 2);
        for y in 0..2 {
            for x in 0..3 {
                for c in 0..3 {
                    assert_eq!(
                        out.data[(y * 3 + x) * 3 + c],
                        src.data[((3 * y + 1) * 9 + 3 * x + 1) * 3 + c]
                    );
                }
            }
        }
    }

    #[test]
    fn letterbox_1080p_rect_and_square() {
        let (p, t, b, l, r) = letterbox_geometry(1920, 1080, 640, 640, Some(32), true, true);
        assert_eq!((p.width, p.height, t, b, l, r), (640, 360, 12, 12, 0, 0));
        let (p, t, b, ..) = letterbox_geometry(1920, 1080, 640, 640, None, true, true);
        assert_eq!((p.height, t, b), (360, 140, 140));
        let (p, t, b, l, r) = letterbox_geometry(1920, 1080, 1024, 1024, None, false, true);
        assert_eq!((p.width, p.height, t, b, l, r), (1024, 576, 0, 448, 0, 0));
    }

    #[test]
    fn bicubic_identity_and_constant() {
        let src = Rgb::filled(37, 23, 200);
        let out = resize_bicubic_pillow(&src, 224, 224);
        assert!(out.data.iter().all(|&v| v == 200));
        assert_eq!(resize_bicubic_pillow(&src, 37, 23), src);
    }
}
