//! The training input pipeline of ultralytics 8.4.51 for det_v2's recipe, multi-threaded:
//! image lists (duplicate lines = home-camera oversampling), YOLO label files with ultralytics'
//! checks, load_image (long side to 640, OpenCV INTER_LINEAR), mosaic of 4 with partners drawn
//! from a per-worker buffer of recently loaded images, random affine (rotation 5 deg, scale 0.5,
//! translate 0.1; warpAffine reproduced in OpenCV's fixed point), box clipping and the
//! candidate filter, mixup (p 0.05, beta(32, 32)), HSV jitter through OpenCV's 8-bit HSV
//! conversions, horizontal flip, and the letterbox path once mosaic is closed.
//!
//! The augmentations are pure functions of their random draws (struct Draw), so the goldens'
//! recorded draws can be replayed. Images are RGB here (OpenCV works in BGR; the channel order
//! only matters for the HSV conversion, which reads the channels by name).

use anyhow::{Context, Result, ensure};
use emmanet_rt::image::Rgb;
use rand::{Rng, SeedableRng, rngs::SmallRng};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub const IMGSZ: usize = 640;
const PAD: u8 = 114;
const DEGREES: f64 = 5.0;
const TRANSLATE: f64 = 0.1;
const SCALE: f64 = 0.5;
const HSV_GAIN: [f64; 3] = [0.005, 0.5, 0.4];
const FLIPLR: f64 = 0.5;
const MIXUP: f64 = 0.05;
/// ultralytics BaseDataset.max_buffer_length = min(n, batch * 8, 1000)
pub const fn buffer_len(n: usize, batch: usize) -> usize {
    let b = batch * 8;
    let m = if n < b { n } else { b };
    if m < 1000 { m } else { 1000 }
}

/// One label row: class, normalised cx, cy, w, h.
pub type Row = [f32; 5];

// ------------------------------------------------------------------ lists and labels
/// The image list of a split (one path per line; repeated lines are oversampling).
pub fn read_list(p: &Path) -> Result<Vec<PathBuf>> {
    let s = std::fs::read_to_string(p).with_context(|| format!("reading {}", p.display()))?;
    Ok(s.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(PathBuf::from)
        .collect())
}

/// ultralytics img2label_paths: the last /images/ becomes /labels/, the extension .txt.
pub fn label_path(img: &Path) -> PathBuf {
    let s = img.to_string_lossy();
    let s = match s.rfind("/images/") {
        Some(i) => format!("{}/labels/{}", &s[..i], &s[i + 8..]),
        None => s.into_owned(),
    };
    Path::new(&s).with_extension("txt")
}

/// verify_image_label for a box dataset: 5 columns, coordinates within [-0.01, 1.01], classes
/// below nc; duplicate rows removed (np.unique: the rows then come out sorted).
pub fn parse_labels(text: &str, nc: usize) -> Result<Vec<Row>> {
    let mut rows = vec![];
    for l in text.trim().lines().filter(|l| !l.is_empty()) {
        let v: Vec<f32> = l
            .split_whitespace()
            .map(|t| {
                t.parse::<f32>()
                    .with_context(|| format!("bad number {t:?}"))
            })
            .collect::<Result<_>>()?;
        ensure!(v.len() == 5, "labels require 5 columns, {} found", v.len());
        rows.push([v[0], v[1], v[2], v[3], v[4]]);
    }
    for r in &rows {
        ensure!(
            r[1..].iter().all(|&x| x <= 1.01),
            "non-normalized or out of bounds coordinates {r:?}"
        );
        ensure!(
            r.iter().all(|&x| x >= -0.01),
            "negative class label or coordinate {r:?}"
        );
        ensure!(
            (r[0] as usize) < nc,
            "label class {} exceeds {nc} classes",
            r[0]
        );
    }
    let mut u = rows.clone();
    u.sort_by(|a, b| {
        a.iter()
            .zip(b)
            .map(|(x, y)| x.total_cmp(y))
            .find(|o| o.is_ne())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    u.dedup();
    Ok(if u.len() < rows.len() { u } else { rows })
}

pub struct Dataset {
    pub files: Vec<PathBuf>,
    pub labels: Vec<Vec<Row>>,
}

impl Dataset {
    /// The list's images with their labels (a missing label file = background; an image whose
    /// label file fails the checks is dropped, as ultralytics does, and reported).
    pub fn load(list: &Path, nc: usize) -> Result<(Dataset, Vec<String>)> {
        use rayon::prelude::*;
        let files = read_list(list)?;
        let parsed: Vec<Result<Vec<Row>>> = files
            .par_iter()
            .map(|f| {
                let lp = label_path(f);
                match std::fs::read_to_string(&lp) {
                    Ok(t) => parse_labels(&t, nc).with_context(|| lp.display().to_string()),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
                    Err(e) => Err(e).with_context(|| lp.display().to_string()),
                }
            })
            .collect();
        let mut ds = Dataset {
            files: vec![],
            labels: vec![],
        };
        let mut dropped = vec![];
        for (f, r) in files.into_iter().zip(parsed) {
            match r {
                Ok(l) => {
                    ds.files.push(f);
                    ds.labels.push(l);
                }
                Err(e) => dropped.push(format!("{e:#}")),
            }
        }
        ensure!(!ds.files.is_empty(), "no images in {}", list.display());
        Ok((ds, dropped))
    }
}

// ------------------------------------------------------------------ images
/// ultralytics load_image: decode (EXIF orientation applied, like cv2.imdecode), long side to
/// imgsz with INTER_LINEAR (sides ceil'ed, capped at imgsz).
pub fn load_image(p: &Path) -> Result<Rgb> {
    let im = emmanet_eval::run::load_rgb(p, true)?;
    Ok(resize_long(&im, IMGSZ))
}

pub fn resize_long(im: &Rgb, s: usize) -> Rgb {
    let (w0, h0) = (im.width, im.height);
    let r = s as f64 / w0.max(h0) as f64;
    if r == 1.0 {
        return im.clone();
    }
    let w = ((w0 as f64 * r).ceil() as usize).min(s);
    let h = ((h0 as f64 * r).ceil() as usize).min(s);
    resize_linear(im, w, h)
}

// ------------------------------------------------------------------ cv2.resize INTER_LINEAR
/// Per destination index: the two source indices and their 11-bit weights, as cv::resize
/// computes them (scale 1 / (dst / src) in double, the fraction in float). Columns past an edge
/// are clamped with the fraction zeroed; rows are not: their indices are clipped to the image
/// and the fraction kept (which matters when upscaling).
fn linear_taps(src: usize, dst: usize, rows: bool) -> Vec<(usize, usize, i32, i32)> {
    let scale = 1.0 / (dst as f64 / src as f64);
    let q =
        |v: f32| ((v * 2048.0).round_ties_even() as i32).clamp(i16::MIN as i32, i16::MAX as i32);
    let last = src as i64 - 1;
    (0..dst)
        .map(|d| {
            let mut f = ((d as f64 + 0.5) * scale - 0.5) as f32;
            let mut s = f.floor() as i64;
            f -= s as f32;
            if !rows {
                if s < 0 {
                    s = 0;
                    f = 0.0;
                }
                if s >= last {
                    s = last;
                    f = 0.0;
                }
            }
            (
                s.clamp(0, last) as usize,
                (s + 1).clamp(0, last) as usize,
                q(1.0 - f),
                q(f),
            )
        })
        .collect()
}

/// cv2.resize(img, (width, height), interpolation=cv2.INTER_LINEAR) on uint8 (x86 builds: the
/// vectorised vertical pass, rows pre-shifted by 4, 16-bit high multiplies, + 2 >> 2).
pub fn resize_linear(src: &Rgb, width: usize, height: usize) -> Rgb {
    if (src.width, src.height) == (width, height) {
        return src.clone();
    }
    let xs = linear_taps(src.width, width, false);
    let ys = linear_taps(src.height, height, true);
    let hpass = |y: usize| -> Vec<i32> {
        let line = &src.data[y * src.width * 3..(y + 1) * src.width * 3];
        let mut out = Vec::with_capacity(width * 3);
        for &(sx, nx, a0, a1) in &xs {
            for c in 0..3 {
                out.push(line[sx * 3 + c] as i32 * a0 + line[nx * 3 + c] as i32 * a1);
            }
        }
        out
    };
    let mut data = Vec::with_capacity(width * height * 3);
    let mut cache: Option<(usize, usize, Vec<i32>, Vec<i32>)> = None;
    for &(sy, ny, b0, b1) in &ys {
        let (r0, r1) = match cache.take() {
            Some((y0, y1, r0, r1)) if (y0, y1) == (sy, ny) => (r0, r1),
            Some((_, y1, _, r1)) if y1 == sy => (r1, hpass(ny)),
            _ => (hpass(sy), hpass(ny)),
        };
        for i in 0..width * 3 {
            let a = ((r0[i] >> 4).clamp(i16::MIN as i32, i16::MAX as i32) * b0) >> 16;
            let b = ((r1[i] >> 4).clamp(i16::MIN as i32, i16::MAX as i32) * b1) >> 16;
            let v = (a + b).clamp(i16::MIN as i32, i16::MAX as i32);
            data.push(((v + 2) >> 2).clamp(0, 255) as u8);
        }
        cache = Some((sy, ny, r0, r1));
    }
    Rgb {
        width,
        height,
        data,
    }
}

/// Boxes in pixels (xyxy) with their classes.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Inst {
    pub cls: Vec<f32>,
    pub b: Vec<[f32; 4]>,
}

impl Inst {
    /// From normalised xywh rows: xyxy (numpy float32 order: xy -+ wh / 2), times (w, h), plus
    /// the padding.
    fn from_rows(rows: &[Row], w: usize, h: usize, padw: f32, padh: f32) -> Inst {
        let (w, h) = (w as f32, h as f32);
        let mut o = Inst::default();
        for r in rows {
            let (hw, hh) = (r[3] / 2.0, r[4] / 2.0);
            o.cls.push(r[0]);
            o.b.push([
                (r[1] - hw) * w + padw,
                (r[2] - hh) * h + padh,
                (r[1] + hw) * w + padw,
                (r[2] + hh) * h + padh,
            ]);
        }
        o
    }
    fn clip(&mut self, w: f32, h: f32) {
        for b in &mut self.b {
            b[0] = b[0].clamp(0.0, w);
            b[2] = b[2].clamp(0.0, w);
            b[1] = b[1].clamp(0.0, h);
            b[3] = b[3].clamp(0.0, h);
        }
    }
    fn keep(&mut self, k: &[bool]) {
        let mut i = 0;
        self.cls.retain(|_| (k[i], i += 1).0);
        let mut i = 0;
        self.b.retain(|_| (k[i], i += 1).0);
    }
    fn extend(&mut self, o: &Inst) {
        self.cls.extend_from_slice(&o.cls);
        self.b.extend_from_slice(&o.b);
    }
    /// RandomFlip's xywh form (class, cx, cy, w, h in pixels), mirrored about x when flip.
    pub fn xywh(&self, img_w: usize, flip: bool) -> Vec<Row> {
        let wf = img_w as f32;
        self.cls
            .iter()
            .zip(&self.b)
            .map(|(&c, b)| {
                let x = (b[0] + b[2]) / 2.0;
                [
                    c,
                    if flip { wf - x } else { x },
                    (b[1] + b[3]) / 2.0,
                    b[2] - b[0],
                    b[3] - b[1],
                ]
            })
            .collect()
    }
}

/// Mosaic of 4 on a 2s x 2s canvas around (xc, yc): image 0 top left of the centre, 1 top
/// right, 2 bottom left, 3 bottom right; boxes clipped to the canvas, zero-area ones dropped.
pub fn mosaic(parts: [(&Rgb, &[Row]); 4], xc: i64, yc: i64) -> (Rgb, Inst) {
    let s = IMGSZ as i64;
    let mut canvas = Rgb::filled(2 * IMGSZ, 2 * IMGSZ, PAD);
    let mut inst = Inst::default();
    for (i, (img, rows)) in parts.iter().enumerate() {
        let (w, h) = (img.width as i64, img.height as i64);
        let (x1a, y1a, x2a, y2a, x1b, y1b) = match i {
            0 => {
                let (x1a, y1a) = ((xc - w).max(0), (yc - h).max(0));
                (x1a, y1a, xc, yc, w - (xc - x1a), h - (yc - y1a))
            }
            1 => {
                let (y1a, x2a) = ((yc - h).max(0), (xc + w).min(2 * s));
                (xc, y1a, x2a, yc, 0, h - (yc - y1a))
            }
            2 => {
                let (x1a, y2a) = ((xc - w).max(0), (2 * s).min(yc + h));
                (x1a, yc, xc, y2a, w - (xc - x1a), 0)
            }
            _ => ((xc), yc, (xc + w).min(2 * s), (2 * s).min(yc + h), 0, 0),
        };
        let cw = (x2a - x1a).max(0) as usize;
        for y in 0..(y2a - y1a).max(0) {
            let d = (((y1a + y) * 2 * s + x1a) * 3) as usize;
            let src = (((y1b + y) * w + x1b) * 3) as usize;
            canvas.data[d..d + cw * 3].copy_from_slice(&img.data[src..src + cw * 3]);
        }
        let (padw, padh) = ((x1a - x1b) as f32, (y1a - y1b) as f32);
        inst.extend(&Inst::from_rows(rows, img.width, img.height, padw, padh));
    }
    inst.clip((2 * s) as f32, (2 * s) as f32);
    let keep: Vec<bool> = inst
        .b
        .iter()
        .map(|b| (b[2] - b[0]) * (b[3] - b[1]) > 0.0)
        .collect();
    inst.keep(&keep);
    (canvas, inst)
}

/// LetterBox(640, 640) of a load_image result (no resize: the long side is already 640), the
/// pre-transform of the affine once mosaic is closed.
pub fn letterbox(img: &Rgb, rows: &[Row]) -> (Rgb, Inst) {
    let (w, h) = (img.width, img.height);
    let r = (IMGSZ as f64 / h as f64).min(IMGSZ as f64 / w as f64);
    let (uw, uh) = (
        (w as f64 * r).round_ties_even() as usize,
        (h as f64 * r).round_ties_even() as usize,
    );
    let src = if (uw, uh) != (w, h) {
        resize_linear(img, uw, uh)
    } else {
        img.clone()
    };
    let (dw, dh) = ((IMGSZ - uw) as f64 / 2.0, (IMGSZ - uh) as f64 / 2.0);
    let (top, left) = (
        (dh - 0.1).round_ties_even() as usize,
        (dw - 0.1).round_ties_even() as usize,
    );
    let mut out = Rgb::filled(IMGSZ, IMGSZ, PAD);
    for y in 0..uh {
        let d = ((y + top) * IMGSZ + left) * 3;
        out.data[d..d + uw * 3].copy_from_slice(&src.data[y * uw * 3..(y + 1) * uw * 3]);
    }
    // _update_labels: xyxy, denormalise by the input size, scale by the ratio, pad
    let mut inst = Inst::from_rows(rows, w, h, 0.0, 0.0);
    let rf = r as f32;
    for b in &mut inst.b {
        *b = [
            b[0] * rf + left as f32,
            b[1] * rf + top as f32,
            b[2] * rf + left as f32,
            b[3] * rf + top as f32,
        ];
    }
    (out, inst)
}

/// RandomPerspective draws (perspective and shear are 0 in the recipe).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    /// degrees, U(-5, 5)
    pub angle: f64,
    /// U(0.5, 1.5)
    pub scale: f64,
    /// U(0.4, 0.6), times the output size
    pub tx: f64,
    pub ty: f64,
}

/// M = T @ S @ R @ P @ C in float32 as numpy computes it (S = P = I here): rows of the 2x3 affine.
pub fn affine_matrix(in_w: usize, in_h: usize, out: usize, a: &Affine) -> [[f32; 3]; 2] {
    let rad = a.angle * std::f64::consts::PI / 180.0;
    let (al, be) = ((rad.cos() * a.scale) as f32, (rad.sin() * a.scale) as f32);
    let (cx, cy) = (-(in_w as f32) / 2.0, -(in_h as f32) / 2.0);
    let (tx, ty) = ((a.tx * out as f64) as f32, (a.ty * out as f64) as f32);
    // numpy's float32 matmul (OpenBLAS) accumulates the second product with an FMA; the product
    // is exact in f64, so the f64 sum rounded once reproduces it
    let fma = |a: f32, b: f32, c: f32| (a as f64 * b as f64 + c as f64) as f32;
    [
        [al, be, fma(be, cy, al * cx) + tx],
        [-be, al, fma(al, cy, -be * cx) + ty],
    ]
}

/// cv2.warpAffine(img, M, (out, out), INTER_LINEAR, BORDER_CONSTANT 114) on 8-bit pixels:
/// OpenCV inverts M in double, steps the source coordinates in 1/1024 px fixed point, rounds
/// them to 1/32 px and blends the 4 neighbours with 15-bit weights; neighbours outside the
/// image read the border value.
pub fn warp_affine(img: &Rgb, m: &[[f32; 3]; 2], out: usize) -> Rgb {
    let (m0, m1, m2) = (m[0][0] as f64, m[0][1] as f64, m[0][2] as f64);
    let (m3, m4, m5) = (m[1][0] as f64, m[1][1] as f64, m[1][2] as f64);
    let d = m0 * m4 - m1 * m3;
    let d = if d != 0.0 { 1.0 / d } else { 0.0 };
    let (a11, a22) = (m4 * d, m0 * d);
    let (a12, a21) = (m1 * -d, m3 * -d);
    let b1 = -a11 * m2 - a12 * m5;
    let b2 = -a21 * m2 - a22 * m5;
    let rnd = |v: f64| v.round_ties_even() as i64;
    let adelta: Vec<i64> = (0..out).map(|x| rnd(a11 * x as f64 * 1024.0)).collect();
    let bdelta: Vec<i64> = (0..out).map(|x| rnd(a21 * x as f64 * 1024.0)).collect();
    let (w, h) = (img.width as i64, img.height as i64);
    let mut dst = vec![0u8; out * out * 3];
    let px = |x: i64, y: i64, c: usize| -> i64 {
        if x < 0 || y < 0 || x >= w || y >= h {
            PAD as i64
        } else {
            img.data[((y * w + x) * 3) as usize + c] as i64
        }
    };
    for y in 0..out {
        let x0 = rnd((a12 * y as f64 + b1) * 1024.0) + 16;
        let y0 = rnd((a22 * y as f64 + b2) * 1024.0) + 16;
        for x in 0..out {
            let xx = (x0 + adelta[x]) >> 5;
            let yy = (y0 + bdelta[x]) >> 5;
            let (sx, sy) = (xx >> 5, yy >> 5);
            let (fx, fy) = (xx & 31, yy & 31);
            let o = (y * out + x) * 3;
            if sx >= w || sx + 1 < 0 || sy >= h || sy + 1 < 0 {
                dst[o..o + 3].fill(PAD);
                continue;
            }
            let w00 = (32 - fy) * (32 - fx) * 32;
            let w01 = (32 - fy) * fx * 32;
            let w10 = fy * (32 - fx) * 32;
            let w11 = fy * fx * 32;
            let inside = sx >= 0 && sy >= 0 && sx + 1 < w && sy + 1 < h;
            for c in 0..3 {
                let v = if inside {
                    let i = ((sy * w + sx) * 3) as usize + c;
                    let j = i + (w * 3) as usize;
                    img.data[i] as i64 * w00
                        + img.data[i + 3] as i64 * w01
                        + img.data[j] as i64 * w10
                        + img.data[j + 3] as i64 * w11
                } else {
                    px(sx, sy, c) * w00
                        + px(sx + 1, sy, c) * w01
                        + px(sx, sy + 1, c) * w10
                        + px(sx + 1, sy + 1, c) * w11
                };
                dst[o + c] = ((v + (1 << 14)) >> 15).clamp(0, 255) as u8;
            }
        }
    }
    Rgb {
        width: out,
        height: out,
        data: dst,
    }
}

/// RandomPerspective.apply_instances: corners through M, their bounding box, clipped to the
/// output; kept when wider and taller than 2 px, with more than 10 % of the (scaled) original
/// area and an aspect ratio under 100.
pub fn affine_boxes(inst: &Inst, m: &[[f32; 3]; 2], scale: f64, out: usize) -> Inst {
    let mut n = Inst::default();
    let mut keep = vec![];
    let o = out as f32;
    for (c, b) in inst.cls.iter().zip(&inst.b) {
        let pts = [(b[0], b[1]), (b[2], b[3]), (b[0], b[3]), (b[2], b[1])];
        let (mut x1, mut y1, mut x2, mut y2) = (
            f32::INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NEG_INFINITY,
        );
        // numpy's float32 (n, 3) @ M.T: the second product fused into the first (as in
        // affine_matrix), then the translation added
        let fma = |a: f32, b: f32, c: f32| (a as f64 * b as f64 + c as f64) as f32;
        for (x, y) in pts {
            let tx = fma(y, m[0][1], x * m[0][0]) + m[0][2];
            let ty = fma(y, m[1][1], x * m[1][0]) + m[1][2];
            x1 = x1.min(tx);
            x2 = x2.max(tx);
            y1 = y1.min(ty);
            y2 = y2.max(ty);
        }
        let nb = [
            x1.clamp(0.0, o),
            y1.clamp(0.0, o),
            x2.clamp(0.0, o),
            y2.clamp(0.0, o),
        ];
        let s = scale as f32;
        let (w1, h1) = (b[2] * s - b[0] * s, b[3] * s - b[1] * s);
        let (w2, h2) = (nb[2] - nb[0], nb[3] - nb[1]);
        let eps = 1e-16f32;
        let ar = (w2 / (h2 + eps)).max(h2 / (w2 + eps));
        keep.push(w2 > 2.0 && h2 > 2.0 && w2 * h2 / (w1 * h1 + eps) > 0.1 && ar < 100.0);
        n.cls.push(*c);
        n.b.push(nb);
    }
    n.keep(&keep);
    n
}

/// MixUp: (a * r + b * (1 - r)) truncated to uint8; labels concatenated.
pub fn mixup(a: &mut Rgb, ai: &mut Inst, b: &Rgb, bi: &Inst, r: f64) {
    for (x, &y) in a.data.iter_mut().zip(&b.data) {
        *x = (*x as f64 * r + y as f64 * (1.0 - r)) as u8;
    }
    ai.extend(bi);
}

/// OpenCV's 8-bit RGB -> HSV (H in [0, 180)), integer tables with a 12-bit shift.
pub(crate) fn rgb2hsv(
    r: i32,
    g: i32,
    b: i32,
    sdiv: &[i32; 256],
    hdiv: &[i32; 256],
) -> (u8, u8, u8) {
    const SHIFT: i32 = 12;
    let v = b.max(g).max(r);
    let vmin = b.min(g).min(r);
    let diff = v - vmin;
    let vr = if v == r { -1 } else { 0 };
    let vg = if v == g { -1 } else { 0 };
    let s = (diff * sdiv[v as usize] + (1 << (SHIFT - 1))) >> SHIFT;
    let h = (vr & (g - b)) + (!vr & ((vg & (b - r + 2 * diff)) + ((!vg) & (r - g + 4 * diff))));
    let mut h = (h * hdiv[diff as usize] + (1 << (SHIFT - 1))) >> SHIFT;
    if h < 0 {
        h += 180;
    }
    (h.clamp(0, 255) as u8, s.clamp(0, 255) as u8, v as u8)
}

/// OpenCV's 8-bit HSV -> RGB (4.13): float math (h * 6/180, s and v times 1/255), each channel
/// times 255 truncated (checked against cv2.cvtColor on all 2^24 inputs).
pub(crate) fn hsv2rgb(h: u8, s: u8, v: u8) -> [u8; 3] {
    let sf = s as f32 * (1.0f32 / 255.0);
    let vf = v as f32 * (1.0f32 / 255.0);
    let (b, g, r) = if s == 0 {
        (vf, vf, vf)
    } else {
        const SECTOR: [[usize; 3]; 6] = [
            [1, 3, 0],
            [1, 0, 2],
            [3, 0, 1],
            [0, 2, 1],
            [0, 1, 3],
            [2, 1, 0],
        ];
        let mut hf = h as f32 * (6.0f32 / 180.0);
        let mut sec = hf.trunc();
        hf -= sec;
        sec -= (sec * (1.0 / 6.0)).trunc() * 6.0;
        // the vector code fuses s * h into the subtraction from 1 (an FMA; done in f64 here, where
        // the product is exact, which the exhaustive check confirms gives the same floats)
        let fnma = |a: f32, b: f32| (1.0 - a as f64 * b as f64) as f32;
        let tab = [
            vf,
            vf * (1.0 - sf),
            vf * fnma(sf, hf),
            vf * fnma(sf, 1.0 - hf),
        ];
        let t = SECTOR[(sec as usize).min(5)];
        (tab[t[0]], tab[t[1]], tab[t[2]])
    };
    let q = |x: f32| (x * 255.0).clamp(0.0, 255.0) as u8;
    [q(r), q(g), q(b)]
}

pub struct HsvTables {
    pub(crate) sdiv: [i32; 256],
    pub(crate) hdiv: [i32; 256],
}

impl HsvTables {
    pub fn new() -> Self {
        let mut sdiv = [0i32; 256];
        let mut hdiv = [0i32; 256];
        for i in 1..256 {
            sdiv[i] = ((255 << 12) as f64 / i as f64).round_ties_even() as i32;
            hdiv[i] = ((180 << 12) as f64 / (6.0 * i as f64)).round_ties_even() as i32;
        }
        HsvTables { sdiv, hdiv }
    }
}

/// RandomHSV with the gains already drawn (r = U(-1, 1)^3 * (0.005, 0.5, 0.4)): LUTs on H, S, V.
pub fn hsv(img: &mut Rgb, r: [f64; 3], t: &HsvTables) {
    let mut lh = [0u8; 256];
    let mut ls = [0u8; 256];
    let mut lv = [0u8; 256];
    for x in 0..256 {
        let xf = x as f64;
        lh[x] = (xf + r[0] * 180.0).rem_euclid(180.0) as u8;
        ls[x] = (xf * (r[1] + 1.0)).clamp(0.0, 255.0) as u8;
        lv[x] = (xf * (r[2] + 1.0)).clamp(0.0, 255.0) as u8;
    }
    ls[0] = 0;
    for p in img.data.as_chunks_mut::<3>().0 {
        let (h, s, v) = rgb2hsv(p[0] as i32, p[1] as i32, p[2] as i32, &t.sdiv, &t.hdiv);
        p.copy_from_slice(&hsv2rgb(lh[h as usize], ls[s as usize], lv[v as usize]));
    }
}

/// The image half of RandomFlip (horizontal); the boxes are mirrored by Inst::xywh.
pub fn fliplr(img: &mut Rgb) {
    let w = img.width;
    for row in img.data.chunks_exact_mut(w * 3) {
        for x in 0..w / 2 {
            for c in 0..3 {
                row.swap(x * 3 + c, (w - 1 - x) * 3 + c);
            }
        }
    }
}

/// Format: xywh rows in pixels -> normalised by the image size.
pub fn normalise(rows: &mut [Row], w: usize, h: usize) {
    let (w, h) = (w as f32, h as f32);
    for r in rows {
        r[1] /= w;
        r[3] /= w;
        r[2] /= h;
        r[4] /= h;
    }
}

// ------------------------------------------------------------------ draws
/// Mosaic draws: the 3 partners (dataset indices) and the centre (xc, yc).
pub type MosaicDraw = ([usize; 3], i64, i64);

/// Every random choice of one training sample.
#[derive(Clone, Debug)]
pub struct Draw {
    /// mosaic: the 3 partners (dataset indices) and the centre (xc, yc)
    pub mosaic: Option<MosaicDraw>,
    pub affine: Affine,
    /// mixup: the second sample (index + its own mosaic / affine) and r
    pub mixup: Option<(usize, Box<Draw>, f64)>,
    pub hsv: [f64; 3],
    pub flip: bool,
}

/// beta(a, a) for an integer a: X / (X + Y) with X, Y ~ Gamma(a) as sums of exponentials.
fn beta_int(rng: &mut SmallRng, a: usize) -> f64 {
    let mut g = || {
        (0..a)
            .map(|_| -(1.0 - rng.random::<f64>()).ln())
            .sum::<f64>()
    };
    let x = g();
    let y = g();
    x / (x + y)
}

fn draw_pre(rng: &mut SmallRng, buf: &[usize], mosaic: bool) -> (Option<MosaicDraw>, Affine) {
    let m = if mosaic && !buf.is_empty() {
        let p = [0, 1, 2].map(|_| buf[rng.random_range(0..buf.len())]);
        let s = IMGSZ as f64;
        let yc = rng.random_range(s / 2.0..1.5 * s) as i64;
        let xc = rng.random_range(s / 2.0..1.5 * s) as i64;
        Some((p, xc, yc))
    } else {
        None
    };
    let a = Affine {
        angle: rng.random_range(-DEGREES..DEGREES),
        scale: rng.random_range(1.0 - SCALE..1.0 + SCALE),
        tx: rng.random_range(0.5 - TRANSLATE..0.5 + TRANSLATE),
        ty: rng.random_range(0.5 - TRANSLATE..0.5 + TRANSLATE),
    };
    (m, a)
}

// ------------------------------------------------------------------ samples
/// A worker's buffer of recently loaded images (BaseDataset.buffer + its image cache).
pub struct Buffer {
    order: VecDeque<usize>,
    imgs: HashMap<usize, Arc<Rgb>>,
    max: usize,
}

impl Buffer {
    pub fn new(max: usize) -> Buffer {
        Buffer {
            order: VecDeque::new(),
            imgs: HashMap::new(),
            max,
        }
    }
    pub fn get(&mut self, ds: &Dataset, i: usize) -> Result<Arc<Rgb>> {
        if let Some(im) = self.imgs.get(&i) {
            return Ok(im.clone());
        }
        let p = ds.files.get(i).context("index out of range")?;
        let im = Arc::new(load_image(p)?);
        self.imgs.insert(i, im.clone());
        self.order.push_back(i);
        if self.order.len() > 1
            && self.order.len() >= self.max
            && let Some(j) = self.order.pop_front()
        {
            self.imgs.remove(&j);
        }
        Ok(im)
    }
    pub fn indices(&self) -> Vec<usize> {
        self.order.iter().copied().collect()
    }
}

/// mosaic (or letterbox) + affine of one dataset image.
fn pre(
    ds: &Dataset,
    buf: &mut Buffer,
    i: usize,
    m: &Option<MosaicDraw>,
    a: &Affine,
) -> Result<(Rgb, Inst)> {
    let im = buf.get(ds, i)?;
    let (img, inst) = match m {
        Some((p, xc, yc)) => {
            let ims = [buf.get(ds, p[0])?, buf.get(ds, p[1])?, buf.get(ds, p[2])?];
            mosaic(
                [
                    (&im, &ds.labels[i]),
                    (&ims[0], &ds.labels[p[0]]),
                    (&ims[1], &ds.labels[p[1]]),
                    (&ims[2], &ds.labels[p[2]]),
                ],
                *xc,
                *yc,
            )
        }
        None => letterbox(&im, &ds.labels[i]),
    };
    // mosaic: border (-320, -320) -> output 640 from the 1280 canvas; letterbox: 640 -> 640
    let m = affine_matrix(img.width, img.height, IMGSZ, a);
    Ok((
        warp_affine(&img, &m, IMGSZ),
        affine_boxes(&inst, &m, a.scale, IMGSZ),
    ))
}

/// The whole transform of one training sample for given draws: (RGB 640x640, normalised rows).
pub fn sample(
    ds: &Dataset,
    buf: &mut Buffer,
    i: usize,
    d: &Draw,
    t: &HsvTables,
) -> Result<(Rgb, Vec<Row>)> {
    let (mut img, mut inst) = pre(ds, buf, i, &d.mosaic, &d.affine)?;
    if let Some((j, dj, r)) = &d.mixup {
        let (b, bi) = pre(ds, buf, *j, &dj.mosaic, &dj.affine)?;
        mixup(&mut img, &mut inst, &b, &bi, *r);
    }
    hsv(&mut img, d.hsv, t);
    let mut rows = inst.xywh(img.width, d.flip);
    if d.flip {
        fliplr(&mut img);
    }
    normalise(&mut rows, img.width, img.height);
    Ok((img, rows))
}

/// Draw everything for sample i (its image enters the buffer first, as load_image does).
pub fn draw(
    rng: &mut SmallRng,
    ds: &Dataset,
    buf: &mut Buffer,
    i: usize,
    mosaic: bool,
) -> Result<Draw> {
    buf.get(ds, i)?;
    let (m, a) = draw_pre(rng, &buf.indices(), mosaic);
    let mixup = if mosaic && rng.random::<f64>() <= MIXUP {
        let j = rng.random_range(0..ds.files.len());
        buf.get(ds, j)?;
        let (mj, aj) = draw_pre(rng, &buf.indices(), true);
        let r = beta_int(rng, 32);
        Some((
            j,
            Box::new(Draw {
                mosaic: mj,
                affine: aj,
                mixup: None,
                hsv: [0.0; 3],
                flip: false,
            }),
            r,
        ))
    } else {
        None
    };
    let hsv = [0, 1, 2].map(|k| rng.random_range(-1.0..1.0) * HSV_GAIN[k]);
    Ok(Draw {
        mosaic: m,
        affine: a,
        mixup,
        hsv,
        flip: rng.random::<f64>() < FLIPLR,
    })
}

/// One collated batch: N x 3 x 640 x 640 uint8 RGB (CHW per image) and the label rows.
pub struct Batch {
    pub n: usize,
    pub px: Vec<u8>,
    pub labels: Vec<Vec<Row>>,
}

pub fn push_chw(px: &mut Vec<u8>, img: &Rgb) {
    let n = img.width * img.height;
    let s = px.len();
    px.resize(s + 3 * n, 0);
    for (k, p) in img.data.as_chunks::<3>().0.iter().enumerate() {
        px[s + k] = p[0];
        px[s + n + k] = p[1];
        px[s + 2 * n + k] = p[2];
    }
}

/// The batches of one epoch, built by worker threads (each with its own buffer and random
/// stream, batches dealt round-robin like torch's DataLoader) and delivered in order.
pub fn epoch_loader(
    ds: Arc<Dataset>,
    order: Vec<usize>,
    batch: usize,
    workers: usize,
    mosaic: bool,
    seed: u64,
) -> std::sync::mpsc::Receiver<Result<Batch>> {
    use std::sync::mpsc::sync_channel;
    let (tx, rx) = sync_channel::<Result<Batch>>(workers * 2);
    let nb = order.len().div_ceil(batch);
    let order = Arc::new(order);
    let mut chans = vec![];
    for w in 0..workers {
        let (wtx, wrx) = sync_channel::<Result<Batch>>(2);
        chans.push(wrx);
        let (ds, order) = (ds.clone(), order.clone());
        std::thread::spawn(move || {
            let mut rng =
                SmallRng::seed_from_u64(seed ^ (w as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
            let mut buf = Buffer::new(buffer_len(ds.files.len(), batch));
            let t = HsvTables::new();
            for b in (w..nb).step_by(workers) {
                let r = (|| -> Result<Batch> {
                    let idx = &order[b * batch..((b + 1) * batch).min(order.len())];
                    let mut px = Vec::with_capacity(idx.len() * 3 * IMGSZ * IMGSZ);
                    let mut labels = vec![];
                    for &i in idx {
                        let d = draw(&mut rng, &ds, &mut buf, i, mosaic)?;
                        let (img, rows) = sample(&ds, &mut buf, i, &d, &t)
                            .with_context(|| ds.files[i].display().to_string())?;
                        push_chw(&mut px, &img);
                        labels.push(rows);
                    }
                    Ok(Batch {
                        n: idx.len(),
                        px,
                        labels,
                    })
                })();
                if wtx.send(r).is_err() {
                    return;
                }
            }
        });
    }
    std::thread::spawn(move || {
        for b in 0..nb {
            let r = match chans[b % workers].recv() {
                Ok(r) => r,
                Err(_) => Err(anyhow::anyhow!("loader worker {} stopped", b % workers)),
            };
            if tx.send(r).is_err() {
                return;
            }
        }
    });
    rx
}

pub fn shuffled(n: usize, rng: &mut SmallRng) -> Vec<usize> {
    use rand::seq::SliceRandom;
    let mut v: Vec<usize> = (0..n).collect();
    v.shuffle(rng);
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_paths() {
        assert_eq!(
            label_path(Path::new("/d/images/train/a.b.jpg")),
            PathBuf::from("/d/labels/train/a.b.txt")
        );
    }

    #[test]
    fn labels_dedup_sorted_like_np_unique() -> Result<()> {
        let r = parse_labels(
            "1 0.5 0.5 0.2 0.2\n0 0.1 0.1 0.1 0.1\n1 0.5 0.5 0.2 0.2\n",
            2,
        )?;
        assert_eq!(
            r,
            vec![[0.0, 0.1, 0.1, 0.1, 0.1], [1.0, 0.5, 0.5, 0.2, 0.2]]
        );
        let r = parse_labels("1 0.5 0.5 0.2 0.2\n0 0.1 0.1 0.1 0.1\n", 2)?;
        assert_eq!(r[0][0], 1.0, "order kept without duplicates");
        assert!(parse_labels("2 0.5 0.5 0.2 0.2", 2).is_err());
        assert!(parse_labels("0 0.5 1.2 0.2 0.2", 2).is_err());
        assert!(parse_labels("", 2)?.is_empty());
        Ok(())
    }

    #[test]
    fn hsv_roundtrip_is_identity_with_zero_gains() {
        let t = HsvTables::new();
        let mut img = Rgb {
            width: 4,
            height: 1,
            data: vec![10, 200, 30, 255, 255, 255, 0, 0, 0, 120, 60, 240],
        };
        let orig = img.clone();
        hsv(&mut img, [0.0, 0.0, 0.0], &t);
        for (a, b) in img.data.iter().zip(&orig.data) {
            assert!(
                (*a as i32 - *b as i32).abs() <= 2,
                "{:?} vs {:?}",
                img.data,
                orig.data
            );
        }
    }

    #[test]
    fn identity_warp_copies() {
        let img = Rgb {
            width: 3,
            height: 2,
            data: (0..18).map(|v| v as u8 * 10).collect(),
        };
        let m = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
        let o = warp_affine(&img, &m, 3);
        assert_eq!(&o.data[..9], &img.data[..9]);
        assert_eq!(&o.data[9..18], &img.data[9..18]);
        assert!(o.data[18..].iter().all(|&v| v == PAD));
    }

    #[test]
    fn candidates_drop_slivers() {
        let inst = Inst {
            cls: vec![0.0, 1.0],
            b: vec![[10.0, 10.0, 100.0, 100.0], [630.0, 10.0, 700.0, 100.0]],
        };
        let m = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
        let o = affine_boxes(&inst, &m, 1.0, 640);
        assert_eq!(o.cls, vec![0.0, 1.0]);
        assert_eq!(o.b[1], [630.0, 10.0, 640.0, 100.0]);
        let m = [[1.0, 0.0, 635.0], [0.0, 1.0, 0.0]];
        let o = affine_boxes(&inst, &m, 1.0, 640);
        assert!(
            o.cls.is_empty(),
            "5 px wide remains of a 90 px box: < 10 % of the area"
        );
    }

    #[test]
    fn flip_mirrors_boxes() {
        let mut img = Rgb {
            width: 4,
            height: 1,
            data: (0..12).collect(),
        };
        let inst = Inst {
            cls: vec![0.0],
            b: vec![[0.0, 0.0, 1.0, 1.0]],
        };
        fliplr(&mut img);
        assert_eq!(img.data, vec![9, 10, 11, 6, 7, 8, 3, 4, 5, 0, 1, 2]);
        let mut r = inst.xywh(4, true);
        assert_eq!(r[0], [0.0, 3.5, 0.5, 1.0, 1.0]);
        normalise(&mut r, 4, 1);
        assert_eq!(r[0], [0.0, 0.875, 0.5, 0.25, 1.0]);
    }

    #[test]
    fn beta_32_is_centred() {
        let mut rng = SmallRng::seed_from_u64(0);
        let v: Vec<f64> = (0..4000).map(|_| beta_int(&mut rng, 32)).collect();
        let m = v.iter().sum::<f64>() / v.len() as f64;
        let sd = (v.iter().map(|x| (x - m).powi(2)).sum::<f64>() / v.len() as f64).sqrt();
        // beta(32, 32): mean 0.5, sd 1 / (2 sqrt(65)) = 0.062
        assert!(
            (m - 0.5).abs() < 0.005 && (sd - 0.062).abs() < 0.005,
            "{m} {sd}"
        );
    }
}
