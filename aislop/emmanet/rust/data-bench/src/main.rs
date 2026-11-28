//! data-bench: CPU throughput of the two training input pipelines, in Rust.
//!   data-bench id  N THREADS   identity crops: JPEG decode, context swap onto a scene patch, IR look
//!                              (gray+gamma+noise) / degrade (low-res + JPEG re-encode), random resized
//!                              crop to 224 (bicubic), flip, brightness/contrast, normalise to CHW f32
//!   data-bench det N THREADS   detector: 4 JPEG decodes -> 640x640 mosaic (resize + place), HSV jitter,
//!                              flip, normalise
use anyhow::Result;
use fast_image_resize::{self as fr, images::Image as FImg};
use image::{RgbImage, codecs::jpeg::JpegEncoder};
use rand::{Rng, SeedableRng, rngs::SmallRng};
use rayon::prelude::*;
use std::path::PathBuf;
use std::time::Instant;

fn list(dir: &str, n: usize) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = walk(PathBuf::from(dir)).into_iter().filter(|p| p.extension().is_some_and(|e| e == "jpg")).collect();
    v.sort();
    let step = (v.len() / n.max(1)).max(1);
    v.into_iter().step_by(step).take(n).collect()
}
fn walk(d: PathBuf) -> Vec<PathBuf> {
    let mut out = vec![];
    if let Ok(rd) = std::fs::read_dir(&d) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() { out.extend(walk(p)) } else { out.push(p) }
        }
    }
    out
}

fn resize(img: &RgbImage, w: u32, h: u32, alg: fr::ResizeAlg) -> RgbImage {
    let src = FImg::from_vec_u8(img.width(), img.height(), img.as_raw().clone(), fr::PixelType::U8x3).unwrap();
    let mut dst = FImg::new(w, h, fr::PixelType::U8x3);
    let mut r = fr::Resizer::new();
    r.resize(&src, &mut dst, &fr::ResizeOptions::new().resize_alg(alg)).unwrap();
    RgbImage::from_raw(w, h, dst.into_vec()).unwrap()
}

fn id_item(p: &PathBuf, bg: &RgbImage, rng: &mut SmallRng) -> Vec<f32> {
    let mut img = image::open(p).unwrap().to_rgb8();
    let (w, h) = img.dimensions();
    // context swap (p 0.5): everything outside an inner box replaced by a resized scene patch
    if rng.random::<f32>() < 0.5 {
        let mut scene = resize(bg, w, h, fr::ResizeAlg::Convolution(fr::FilterType::Bilinear));
        let (bx, by) = (w / 10, h / 10);
        for y in by..h - by { for x in bx..w - bx { scene.put_pixel(x, y, *img.get_pixel(x, y)); } }
        img = scene;
    }
    // IR look (p 0.3): grayscale, gamma, noise
    if rng.random::<f32>() < 0.3 {
        let g = rng.random_range(0.7..1.4f32);
        for px in img.pixels_mut() {
            let l = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) / 255.0;
            let v = (l.powf(g) + rng.random_range(-0.02..0.02f32)).clamp(0.0, 1.0) * 255.0;
            *px = image::Rgb([v as u8; 3]);
        }
    }
    // degrade: low-res (p 0.3), JPEG re-encode (p 0.3)
    if rng.random::<f32>() < 0.3 {
        let s = rng.random_range(28..112) as f32 / w.min(h).max(1) as f32;
        if s < 1.0 {
            let small = resize(&img, ((w as f32 * s) as u32).max(8), ((h as f32 * s) as u32).max(8), fr::ResizeAlg::Convolution(fr::FilterType::Bilinear));
            img = resize(&small, w, h, fr::ResizeAlg::Convolution(fr::FilterType::Bilinear));
        }
    }
    if rng.random::<f32>() < 0.3 {
        let mut buf = vec![];
        JpegEncoder::new_with_quality(&mut buf, rng.random_range(20..85)).encode_image(&img).unwrap();
        img = image::load_from_memory(&buf).unwrap().to_rgb8();
    }
    // random resized crop (scale 0.45-1) -> 224 bicubic, flip, brightness/contrast, normalise
    let sc = rng.random_range(0.45..1.0f32).sqrt();
    let (cw, ch) = (((w as f32 * sc) as u32).max(1), ((h as f32 * sc) as u32).max(1));
    let (x0, y0) = (rng.random_range(0..=w - cw), rng.random_range(0..=h - ch));
    let crop = image::imageops::crop_imm(&img, x0, y0, cw, ch).to_image();
    let out = resize(&crop, 224, 224, fr::ResizeAlg::Convolution(fr::FilterType::CatmullRom));
    let flip = rng.random::<bool>();
    let (b, c) = (rng.random_range(0.7..1.3f32), rng.random_range(0.7..1.3f32));
    let mut chw = vec![0f32; 3 * 224 * 224];
    for y in 0..224 { for x in 0..224 {
        let px = out.get_pixel(if flip { 223 - x } else { x }, y);
        for k in 0..3 {
            let v = (((px[k] as f32 / 255.0) * b - 0.5) * c + 0.5).clamp(0.0, 1.0);
            chw[k * 224 * 224 + (y * 224 + x) as usize] = (v - common::MEAN[k]) / common::STD[k];
        }
    }}
    chw
}

fn det_item(ps: &[PathBuf], rng: &mut SmallRng) -> Vec<f32> {
    let s = 640u32;
    let mut canvas = RgbImage::from_pixel(2 * s, 2 * s, image::Rgb([114, 114, 114]));
    let (xc, yc) = (rng.random_range(s / 2..3 * s / 2), rng.random_range(s / 2..3 * s / 2));
    for (k, p) in ps.iter().enumerate() {
        let img = image::open(p).unwrap().to_rgb8();
        let r = s as f32 / img.width().max(img.height()) as f32;
        let (w, h) = (((img.width() as f32 * r) as u32).max(1), ((img.height() as f32 * r) as u32).max(1));
        let im = resize(&img, w, h, fr::ResizeAlg::Convolution(fr::FilterType::Bilinear));
        let (ox, oy) = match k { 0 => (xc as i64 - w as i64, yc as i64 - h as i64), 1 => (xc as i64, yc as i64 - h as i64),
                                 2 => (xc as i64 - w as i64, yc as i64), _ => (xc as i64, yc as i64) };
        image::imageops::replace(&mut canvas, &im, ox, oy);
    }
    // random scale/translate is an affine warp in ultralytics; here: crop the centre 640 after a resize
    let sc = rng.random_range(0.5..1.5f32);
    let side = ((2 * s) as f32 / sc).min((2 * s) as f32) as u32;
    let x0 = rng.random_range(0..=2 * s - side);
    let y0 = rng.random_range(0..=2 * s - side);
    let crop = image::imageops::crop_imm(&canvas, x0, y0, side, side).to_image();
    let out = resize(&crop, s, s, fr::ResizeAlg::Convolution(fr::FilterType::Bilinear));
    // HSV jitter via a per-image LUT on V and S (ultralytics does the same with LUTs)
    let (gs, gv) = (rng.random_range(0.5..1.5f32), rng.random_range(0.6..1.4f32));
    let flip = rng.random::<bool>();
    let mut chw = vec![0f32; 3 * (s * s) as usize];
    for y in 0..s { for x in 0..s {
        let p = out.get_pixel(if flip { s - 1 - x } else { x }, y);
        let m = p[0].max(p[1]).max(p[2]) as f32;
        for k in 0..3 {
            let v = (m + (p[k] as f32 - m) * gs) * gv;
            chw[k * (s * s) as usize + (y * s + x) as usize] = v.clamp(0.0, 255.0) / 255.0;
        }
    }}
    chw
}

fn main() -> Result<()> {
    let a: Vec<String> = std::env::args().collect();
    let n: usize = a[2].parse()?;
    let threads: usize = a[3].parse()?;
    rayon::ThreadPoolBuilder::new().num_threads(threads).build_global()?;
    let d = common::data_dir();
    let t0 = Instant::now();
    let (items, what) = if a[1] == "id" {
        let ps = list(d.join("datasets/v2/id/crops/train").to_str().unwrap(), n);
        let bg = image::open(&list(d.join("datasets/v2/det/images/train").to_str().unwrap(), 1)[0])?.to_rgb8();
        let listed = t0.elapsed().as_secs_f64();
        let t1 = Instant::now();
        let k: usize = ps.par_iter().enumerate().map(|(i, p)| { let mut r = SmallRng::seed_from_u64(i as u64); id_item(p, &bg, &mut r).len() }).count();
        (serde_json::json!({"items": k, "list_s": listed, "s": t1.elapsed().as_secs_f64(), "per_s": k as f64 / t1.elapsed().as_secs_f64()}), "id crops")
    } else {
        let ps = list(d.join("datasets/v2/det/images/train").to_str().unwrap(), 4 * n);
        let listed = t0.elapsed().as_secs_f64();
        let t1 = Instant::now();
        let k = ps.par_chunks(4).enumerate().map(|(i, c)| { let mut r = SmallRng::seed_from_u64(i as u64); det_item(c, &mut r).len() }).count();
        (serde_json::json!({"mosaics": k, "list_s": listed, "s": t1.elapsed().as_secs_f64(), "per_s": k as f64 / t1.elapsed().as_secs_f64()}), "det mosaics")
    };
    println!("{}", serde_json::json!({"what": what, "threads": threads, "result": items}));
    Ok(())
}
