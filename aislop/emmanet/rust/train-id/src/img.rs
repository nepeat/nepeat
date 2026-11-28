//! Image I/O and the training augmentations, on emmanet-rt's 8-bit RGB image.
//!
//! The eval transform (PIL bicubic resize + normalise) is pixel-exact with the Python side; the
//! random augmentations follow torchvision / PIL semantics but are not bit-exact (they are random).

use anyhow::{Context, Result, ensure};
pub use emmanet_rt::image::Rgb;
use emmanet_rt::image::resize_bicubic_pillow;
use rand::{Rng, rngs::SmallRng};
use std::path::Path;

pub const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
pub const STD: [f32; 3] = [0.229, 0.224, 0.225];
pub const SIZE: usize = 224;

/// Decode a JPEG with libjpeg-turbo (what Pillow uses here: identical pixels).
pub fn load_jpeg(path: &Path) -> Result<Rgb> {
    let bytes = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
    decode_jpeg(&bytes).with_context(|| format!("decoding {}", path.display()))
}

pub fn decode_jpeg(bytes: &[u8]) -> Result<Rgb> {
    let t = turbojpeg::decompress(bytes, turbojpeg::PixelFormat::RGB)?;
    let (w, h) = (t.width, t.height);
    let px = if t.pitch == w * 3 {
        t.pixels
    } else {
        t.pixels
            .chunks(t.pitch)
            .flat_map(|r| r[..w * 3].to_vec())
            .collect()
    };
    Rgb::new(w, h, px)
}

/// PIL's JPEG save (4:2:0 chroma subsampling) at the given quality.
pub fn encode_jpeg(img: &Rgb, quality: i32) -> Result<Vec<u8>> {
    let im = turbojpeg::Image {
        pixels: img.data.as_slice(),
        width: img.width,
        pitch: img.width * 3,
        height: img.height,
        format: turbojpeg::PixelFormat::RGB,
    };
    Ok(turbojpeg::compress(im, quality, turbojpeg::Subsamp::Sub2x2)?.to_vec())
}

/// PIL Image.resize(.., BICUBIC): pixel-exact (emmanet-rt).
pub fn resize_bicubic(img: &Rgb, w: usize, h: usize) -> Rgb {
    resize_bicubic_pillow(img, w.max(1), h.max(1))
}

/// PIL-style antialiased BILINEAR resize (triangle filter scaled by the downscale factor),
/// separable, rounded to 8 bits after each pass. Close to Pillow, not bit-exact.
pub fn resize_bilinear(img: &Rgb, w: usize, h: usize) -> Rgb {
    let (w, h) = (w.max(1), h.max(1));
    let mut out = img.clone();
    if w != out.width {
        out = pass(&out, w, true);
    }
    if h != out.height {
        out = pass(&out, h, false);
    }
    out
}

fn tri_coeffs(n_in: usize, n_out: usize) -> Vec<(usize, Vec<f32>)> {
    let scale = n_in as f64 / n_out as f64;
    let fs = scale.max(1.0);
    let support = fs;
    (0..n_out)
        .map(|o| {
            let c = (o as f64 + 0.5) * scale;
            let lo = ((c - support + 0.5).floor().max(0.0)) as usize;
            let hi = ((c + support + 0.5) as usize).min(n_in).max(lo + 1);
            let w: Vec<f64> = (lo..hi)
                .map(|i| (1.0 - ((i as f64 + 0.5 - c) / fs).abs()).max(0.0))
                .collect();
            let s: f64 = w.iter().sum::<f64>().max(1e-12);
            (lo, w.iter().map(|v| (v / s) as f32).collect())
        })
        .collect()
}

fn pass(img: &Rgb, n_out: usize, horizontal: bool) -> Rgb {
    let (w, h) = (img.width, img.height);
    let k = tri_coeffs(if horizontal { w } else { h }, n_out);
    let (ow, oh) = if horizontal { (n_out, h) } else { (w, n_out) };
    let mut data = vec![0u8; ow * oh * 3];
    for y in 0..oh {
        for x in 0..ow {
            let (lo, wt) = &k[if horizontal { x } else { y }];
            let mut acc = [0f32; 3];
            for (j, &c) in wt.iter().enumerate() {
                let (sx, sy) = if horizontal { (lo + j, y) } else { (x, lo + j) };
                let p = (sy * w + sx) * 3;
                for (a, &v) in acc.iter_mut().zip(&img.data[p..p + 3]) {
                    *a += c * v as f32;
                }
            }
            let o = (y * ow + x) * 3;
            for (d, a) in data[o..o + 3].iter_mut().zip(acc) {
                *d = a.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    Rgb {
        width: ow,
        height: oh,
        data,
    }
}

/// PIL Image.crop((x1, y1, x2, y2)): regions outside the image are black.
pub fn crop(img: &Rgb, x1: i64, y1: i64, x2: i64, y2: i64) -> Rgb {
    let (w, h) = ((x2 - x1).max(1) as usize, (y2 - y1).max(1) as usize);
    let mut out = Rgb::filled(w, h, 0);
    for y in 0..h {
        let sy = y1 + y as i64;
        if sy < 0 || sy >= img.height as i64 {
            continue;
        }
        let (a, b) = (x1.max(0), x2.min(img.width as i64));
        if a >= b {
            continue;
        }
        let src = (sy as usize * img.width + a as usize) * 3;
        let dst = (y * w + (a - x1) as usize) * 3;
        let n = (b - a) as usize * 3;
        out.data[dst..dst + n].copy_from_slice(&img.data[src..src + n]);
    }
    out
}

/// dst.paste(src, (x, y)) (clipped to dst).
pub fn paste(dst: &mut Rgb, src: &Rgb, x: usize, y: usize) {
    for sy in 0..src.height {
        let dy = y + sy;
        if dy >= dst.height || x >= dst.width {
            break;
        }
        let n = src.width.min(dst.width - x) * 3;
        let d = (dy * dst.width + x) * 3;
        let s = sy * src.width * 3;
        dst.data[d..d + n].copy_from_slice(&src.data[s..s + n]);
    }
}

/// PIL convert("L"): ITU-R 601-2 luma in Pillow's fixed point.
fn luma(p: &[u8]) -> u8 {
    ((p[0] as u32 * 19595 + p[1] as u32 * 38470 + p[2] as u32 * 7471 + 0x8000) >> 16) as u8
}

pub fn grayscale(img: &mut Rgb) {
    for p in img.data.as_chunks_mut::<3>().0 {
        let l = luma(p);
        p.fill(l);
    }
}

/// Image.blend(degenerate, img, f) as ImageEnhance does it (truncating, clipped).
fn blend_into(img: &mut Rgb, f: f32, degenerate: impl Fn(&[u8]) -> [u8; 3]) {
    for p in img.data.as_chunks_mut::<3>().0 {
        let d = degenerate(p);
        for c in 0..3 {
            let v = d[c] as f32 + f * (p[c] as f32 - d[c] as f32);
            p[c] = v.clamp(0.0, 255.0) as u8;
        }
    }
}

/// torchvision ColorJitter(brightness 0.3, contrast 0.3, saturation 0.15, hue 0) on a PIL
/// image: the enhancers in a random order.
pub fn color_jitter(img: &mut Rgb, rng: &mut SmallRng) {
    let mut order = [0usize, 1, 2, 3];
    for i in (1..4).rev() {
        order.swap(i, rng.random_range(0..=i));
    }
    let b = rng.random_range(0.7..1.3f32);
    let c = rng.random_range(0.7..1.3f32);
    let s = rng.random_range(0.85..1.15f32);
    for k in order {
        match k {
            0 => blend_into(img, b, |_| [0, 0, 0]),
            1 => {
                let n = (img.width * img.height).max(1) as f64;
                let sum: f64 = img
                    .data
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .map(|p| luma(p) as f64)
                    .sum();
                let m = (sum / n + 0.5) as u8;
                blend_into(img, c, |_| [m; 3]);
            }
            2 => blend_into(img, s, |p| [luma(p); 3]),
            _ => {} // hue: 0 (coat colour is identity)
        }
    }
}

/// torchvision GaussianBlur(5, sigma) on a PIL image: reflect padding, float conv, rounded.
pub fn gaussian_blur5(img: &mut Rgb, sigma: f32) {
    let k: Vec<f32> = (-2..=2)
        .map(|x| (-0.5 * (x as f32 / sigma).powi(2)).exp())
        .collect();
    let s: f32 = k.iter().sum();
    let k: Vec<f32> = k.iter().map(|v| v / s).collect();
    let (w, h) = (img.width as i64, img.height as i64);
    let refl = |i: i64, n: i64| -> usize {
        if n == 1 {
            return 0;
        }
        let mut i = i;
        while i < 0 || i >= n {
            i = if i < 0 { -i } else { 2 * (n - 1) - i };
        }
        i as usize
    };
    let src: Vec<f32> = img.data.iter().map(|&v| v as f32).collect();
    let mut tmp = vec![0f32; src.len()];
    for y in 0..h {
        for x in 0..w {
            for c in 0..3 {
                let mut a = 0.0;
                for (j, kv) in k.iter().enumerate() {
                    a += kv * src[(y as usize * w as usize + refl(x + j as i64 - 2, w)) * 3 + c];
                }
                tmp[(y * w + x) as usize * 3 + c] = a;
            }
        }
    }
    for y in 0..h {
        for x in 0..w {
            for c in 0..3 {
                let mut a = 0.0;
                for (j, kv) in k.iter().enumerate() {
                    a += kv * tmp[(refl(y + j as i64 - 2, h) * w as usize + x as usize) * 3 + c];
                }
                img.data[(y * w + x) as usize * 3 + c] = a.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
}

/// PIL Image.rotate(angle, BILINEAR, expand=False, fillcolor=0): counter-clockwise about the
/// centre, black outside.
pub fn rotate_bilinear(img: &Rgb, angle_deg: f32) -> Rgb {
    let (w, h) = (img.width, img.height);
    let (s, c) = angle_deg.to_radians().sin_cos();
    let (cx, cy) = (w as f32 * 0.5, h as f32 * 0.5);
    let mut out = Rgb::filled(w, h, 0);
    for y in 0..h {
        for x in 0..w {
            // inverse map of the output pixel centre
            let (dx, dy) = (x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
            let sx = c * dx - s * dy + cx - 0.5;
            let sy = s * dx + c * dy + cy - 0.5;
            if sx < -0.5 || sy < -0.5 || sx > w as f32 - 0.5 || sy > h as f32 - 0.5 {
                continue;
            }
            let (x0, y0) = (sx.floor(), sy.floor());
            let (fx, fy) = (sx - x0, sy - y0);
            let px = |xi: f32, yi: f32, ch: usize| -> f32 {
                let xi = xi.clamp(0.0, w as f32 - 1.0) as usize;
                let yi = yi.clamp(0.0, h as f32 - 1.0) as usize;
                img.data[(yi * w + xi) * 3 + ch] as f32
            };
            for ch in 0..3 {
                let v = px(x0, y0, ch) * (1.0 - fx) * (1.0 - fy)
                    + px(x0 + 1.0, y0, ch) * fx * (1.0 - fy)
                    + px(x0, y0 + 1.0, ch) * (1.0 - fx) * fy
                    + px(x0 + 1.0, y0 + 1.0, ch) * fx * fy;
                out.data[(y * w + x) * 3 + ch] = (v + 0.5).clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

pub fn flip_h(img: &mut Rgb) {
    let w = img.width;
    for row in img.data.chunks_exact_mut(w * 3) {
        for x in 0..w / 2 {
            for c in 0..3 {
                row.swap(x * 3 + c, (w - 1 - x) * 3 + c);
            }
        }
    }
}

/// ToTensor + Normalize: (v/255 - mean)/std, CHW, f32 ops in torch's order.
pub fn normalise(img: &Rgb, out: &mut Vec<f32>) {
    let n = img.width * img.height;
    let start = out.len();
    out.resize(start + 3 * n, 0.0);
    for (i, p) in img.data.as_chunks::<3>().0.iter().enumerate() {
        for c in 0..3 {
            out[start + c * n + i] = (p[c] as f32 / 255.0 - MEAN[c]) / STD[c];
        }
    }
}

/// The eval transform's pixels: Resize((224, 224), BICUBIC) of the whole crop.
pub fn eval_pixels(img: &Rgb) -> Rgb {
    resize_bicubic(img, SIZE, SIZE)
}

/// Round half to even (Python's round).
pub fn round_even(x: f64) -> i64 {
    x.round_ties_even() as i64
}

/// torchvision RandomResizedCrop.get_params(scale (0.45, 1), ratio (0.8, 1.25)) -> (i, j, h, w).
pub fn rrc_params(width: usize, height: usize, rng: &mut SmallRng) -> (usize, usize, usize, usize) {
    let area = (width * height) as f64;
    let (lr0, lr1) = (0.8f64.ln(), 1.25f64.ln());
    for _ in 0..10 {
        let ta = area * rng.random_range(0.45..1.0);
        let ar = rng.random_range(lr0..lr1).exp();
        let w = round_even((ta * ar).sqrt());
        let h = round_even((ta / ar).sqrt());
        if 0 < w && w as usize <= width && 0 < h && h as usize <= height {
            let i = rng.random_range(0..=height - h as usize);
            let j = rng.random_range(0..=width - w as usize);
            return (i, j, h as usize, w as usize);
        }
    }
    let r = width as f64 / height as f64;
    let (w, h) = if r < 0.8 {
        (width, round_even(width as f64 / 0.8).max(1) as usize)
    } else if r > 1.25 {
        (round_even(height as f64 * 1.25).max(1) as usize, height)
    } else {
        (width, height)
    };
    (
        (height.saturating_sub(h)) / 2,
        (width.saturating_sub(w)) / 2,
        h.min(height),
        w.min(width),
    )
}

/// torchvision RandomErasing(scale (0.02, 0.12), ratio (0.3, 3.3), value='random') on a
/// normalised CHW 224x224 tensor (the caller draws p).
pub fn random_erase(x: &mut [f32], rng: &mut SmallRng) {
    let (hh, ww) = (SIZE, SIZE);
    let area = (hh * ww) as f64;
    let (lr0, lr1) = (0.3f64.ln(), 3.3f64.ln());
    for _ in 0..10 {
        let ea = area * rng.random_range(0.02..0.12);
        let ar = rng.random_range(lr0..lr1).exp();
        let h = round_even((ea * ar).sqrt());
        let w = round_even((ea / ar).sqrt());
        if !(h < hh as i64 && w < ww as i64) || h <= 0 || w <= 0 {
            continue;
        }
        let (h, w) = (h as usize, w as usize);
        let i = rng.random_range(0..=hh - h);
        let j = rng.random_range(0..=ww - w);
        for c in 0..3 {
            for y in i..i + h {
                for xx in j..j + w {
                    x[c * hh * ww + y * ww + xx] = normal(rng);
                }
            }
        }
        return;
    }
}

/// A standard normal sample (Box-Muller).
pub fn normal(rng: &mut SmallRng) -> f32 {
    let u1: f64 = rng.random_range(f64::EPSILON..1.0);
    let u2: f64 = rng.random();
    ((-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()) as f32
}

/// train_id.Degrade: low-res resample (p 0.3, short side 28..112) and JPEG (p 0.3, q 20..85).
pub fn degrade(img: Rgb, rng: &mut SmallRng) -> Result<Rgb> {
    let mut img = img;
    if rng.random::<f64>() < 0.3 {
        let (w, h) = (img.width, img.height);
        let s = rng.random_range(28..=112) as f64 / w.min(h).max(1) as f64;
        if s < 1.0 {
            let small = resize_bilinear(
                &img,
                ((w as f64 * s) as usize).max(8),
                ((h as f64 * s) as usize).max(8),
            );
            img = resize_bilinear(&small, w, h);
        }
    }
    if rng.random::<f64>() < 0.3 {
        let q = rng.random_range(20..=85);
        img = decode_jpeg(&encode_jpeg(&img, q)?)?;
    }
    Ok(img)
}

/// train_id.train_transform after the context swap: Degrade, RandomResizedCrop(224, bicubic),
/// flip, ColorJitter (p 0.8), RandomGrayscale (0.2), GaussianBlur(5) (p 0.2), RandomRotation(10),
/// ToTensor + Normalize, RandomErasing (p 0.3). Appends the CHW tensor to out.
pub fn train_transform(img: Rgb, rng: &mut SmallRng, out: &mut Vec<f32>) -> Result<()> {
    let img = degrade(img, rng)?;
    let (i, j, h, w) = rrc_params(img.width, img.height, rng);
    let c = crop(&img, j as i64, i as i64, (j + w) as i64, (i + h) as i64);
    let mut img = resize_bicubic(&c, SIZE, SIZE);
    if rng.random::<f64>() < 0.5 {
        flip_h(&mut img);
    }
    if rng.random::<f64>() < 0.8 {
        color_jitter(&mut img, rng);
    }
    if rng.random::<f64>() < 0.2 {
        grayscale(&mut img);
    }
    if rng.random::<f64>() < 0.2 {
        let sigma = rng.random_range(0.1..1.5f32);
        gaussian_blur5(&mut img, sigma);
    }
    let angle = rng.random_range(-10.0..10.0f32);
    let img = rotate_bilinear(&img, angle);
    ensure!(
        img.width == SIZE && img.height == SIZE,
        "augmented crop is {}x{}",
        img.width,
        img.height
    );
    let start = out.len();
    normalise(&img, out);
    if rng.random::<f64>() < 0.3 {
        random_erase(&mut out[start..], rng);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::SeedableRng;

    fn ramp(w: usize, h: usize) -> Rgb {
        let data = (0..w * h * 3).map(|i| (i * 7 % 251) as u8).collect();
        Rgb {
            width: w,
            height: h,
            data,
        }
    }

    #[test]
    fn crop_pads_black_outside() {
        let img = Rgb::filled(4, 4, 9);
        let c = crop(&img, -1, -1, 2, 2);
        assert_eq!((c.width, c.height), (3, 3));
        assert_eq!(&c.data[0..3], &[0, 0, 0]);
        assert_eq!(&c.data[4 * 3..4 * 3 + 3], &[9, 9, 9]);
    }

    #[test]
    fn rotate_zero_and_flip_twice_are_identity() {
        let img = ramp(17, 11);
        assert_eq!(rotate_bilinear(&img, 0.0), img);
        let mut f = img.clone();
        flip_h(&mut f);
        assert_ne!(f, img);
        flip_h(&mut f);
        assert_eq!(f, img);
    }

    #[test]
    fn bilinear_keeps_constants_and_identity() {
        let img = Rgb::filled(40, 30, 77);
        let s = resize_bilinear(&img, 13, 9);
        assert!(s.data.iter().all(|&v| v == 77));
        let r = ramp(10, 6);
        assert_eq!(resize_bilinear(&r, 10, 6), r);
    }

    #[test]
    fn blur_keeps_constants() {
        let mut img = Rgb::filled(9, 7, 120);
        gaussian_blur5(&mut img, 1.3);
        assert!(img.data.iter().all(|&v| v == 120));
    }

    #[test]
    fn rrc_within_bounds() {
        let mut rng = SmallRng::seed_from_u64(3);
        for (w, h) in [(300, 200), (50, 400), (224, 224), (9, 9)] {
            for _ in 0..200 {
                let (i, j, ch, cw) = rrc_params(w, h, &mut rng);
                assert!(ch > 0 && cw > 0 && i + ch <= h && j + cw <= w);
            }
        }
    }

    #[test]
    fn transform_outputs_one_tensor() {
        let mut rng = SmallRng::seed_from_u64(1);
        let mut out = vec![];
        for _ in 0..5 {
            train_transform(ramp(97, 61), &mut rng, &mut out).expect("transform");
        }
        assert_eq!(out.len(), 5 * 3 * SIZE * SIZE);
        assert!(out.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn jpeg_round_trip() {
        let img = ramp(32, 24);
        let back = decode_jpeg(&encode_jpeg(&img, 90).expect("encode")).expect("decode");
        assert_eq!((back.width, back.height), (32, 24));
    }
}
