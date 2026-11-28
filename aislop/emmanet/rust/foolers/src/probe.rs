//! Dark-input probe: held-out v2 test crops (Emma, not-Emma cats), empty Tapo scenes cut at
//! Emma's test rects (the empty-scene check's "all" pairs) and synthetic dark / noise crops,
//! each darkened (brightness x f, gamma 3), blurred and noised to several levels down to
//! near-black. Writes the crops and a probe.jsonl (score it with foolers v2-scores).

use crate::util::{Row, get_str, hash64, write_jsonl};
use anyhow::{Context, Result};
use emmanet_eval::{causal, data, run};
use emmanet_rt::image::Rgb;
use rayon::prelude::*;
use serde_json::{Value, json};
use std::path::Path;

/// (name, brightness factor, gamma, blur, noise sigma)
const LEVELS: [(&str, f64, f64, bool, f64); 11] = [
    ("orig", 1.0, 1.0, false, 0.0),
    ("b0.50", 0.5, 1.0, false, 0.0),
    ("b0.25", 0.25, 1.0, false, 0.0),
    ("b0.12", 0.12, 1.0, false, 0.0),
    ("b0.06", 0.06, 1.0, false, 0.0),
    ("b0.03", 0.03, 1.0, false, 0.0),
    ("gamma3", 1.0, 3.0, false, 0.0),
    ("blur", 1.0, 1.0, true, 0.0),
    ("b0.12+blur", 0.12, 1.0, true, 0.0),
    ("b0.06+blur", 0.06, 1.0, true, 0.0),
    ("b0.06+noise", 0.06, 1.0, false, 4.0),
];
const PER_BUCKET: usize = 60;
const N_SYNTH: usize = 40;
const SYNTH_SIZE: usize = 224;

/// splitmix64: a small deterministic stream (no rand dependency here)
struct Mix(u64);
impl Mix {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    fn gauss(&mut self) -> f64 {
        let (u, v) = (self.unit().max(1e-12), self.unit());
        (-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()
    }
}

/// three box blurs of radius max(1, side / 40) (close to a Gaussian)
fn blur(img: &Rgb) -> Result<Rgb> {
    let r = (img.width.min(img.height) / 40).max(1);
    let (w, h) = (img.width, img.height);
    let mut a: Vec<f64> = img.data.iter().map(|&v| f64::from(v)).collect();
    let mut b = vec![0.0; a.len()];
    for _ in 0..3 {
        for horizontal in [true, false] {
            for y in 0..h {
                for x in 0..w {
                    for c in 0..3 {
                        let (mut s, mut n) = (0.0, 0.0);
                        let (lo, hi, at) = if horizontal {
                            (x.saturating_sub(r), (x + r).min(w - 1), y)
                        } else {
                            (y.saturating_sub(r), (y + r).min(h - 1), x)
                        };
                        for k in lo..=hi {
                            let i = if horizontal {
                                (at * w + k) * 3 + c
                            } else {
                                (k * w + at) * 3 + c
                            };
                            s += a[i];
                            n += 1.0;
                        }
                        b[(y * w + x) * 3 + c] = s / n;
                    }
                }
            }
            std::mem::swap(&mut a, &mut b);
        }
    }
    Rgb::new(
        w,
        h,
        a.iter()
            .map(|&v| v.round().clamp(0.0, 255.0) as u8)
            .collect(),
    )
}

fn level(img: &Rgb, l: (&str, f64, f64, bool, f64), seed: u64) -> Result<Rgb> {
    let (_, f, g, bl, sigma) = l;
    let mut rng = Mix(seed);
    let px: Vec<u8> = img
        .data
        .iter()
        .map(|&v| {
            let x = 255.0 * (f64::from(v) / 255.0).powf(g) * f;
            let x = if sigma > 0.0 {
                x + sigma * rng.gauss()
            } else {
                x
            };
            x.round().clamp(0.0, 255.0) as u8
        })
        .collect();
    let out = Rgb::new(img.width, img.height, px)?;
    if bl { blur(&out) } else { Ok(out) }
}

fn synth(kind: &str, i: usize) -> Result<Rgb> {
    let s = SYNTH_SIZE;
    let mut rng = Mix(hash64(&format!("probe-synth:{kind}:{i}")));
    let flat = |v: u8| Rgb::new(s, s, vec![v; s * s * 3]);
    match kind {
        "black" => flat(0),
        "grey4" => flat(4),
        "grey8" => flat(8),
        "grey16" => flat(16),
        "grey32" => flat(32),
        "grey64" => flat(64),
        "noise_m10_s6" => Rgb::new(
            s,
            s,
            (0..s * s * 3)
                .map(|_| (10.0 + 6.0 * rng.gauss()).round().clamp(0.0, 255.0) as u8)
                .collect(),
        ),
        _ => {
            // dark blobs: an 8x8 random field (mean ~15) upsampled, one bright-ish blob or not
            let small: Vec<u8> = (0..8 * 8 * 3)
                .map(|_| (15.0 + 12.0 * rng.gauss()).round().clamp(0.0, 255.0) as u8)
                .collect();
            let im = Rgb::new(8, 8, small)?;
            Ok(emmanet_rt::image::resize_bicubic_pillow(&im, s, s))
        }
    }
}

const SYNTH: [&str; 8] = [
    "black",
    "grey4",
    "grey8",
    "grey16",
    "grey32",
    "grey64",
    "noise_m10_s6",
    "dark_blobs",
];

fn save(root: &Path, dir: &Path, name: &str, img: &Rgb) -> Result<String> {
    let im = turbojpeg::Image {
        pixels: img.data.as_slice(),
        width: img.width,
        pitch: img.width * 3,
        height: img.height,
        format: turbojpeg::PixelFormat::RGB,
    };
    let b = turbojpeg::compress(im, 95, turbojpeg::Subsamp::None)?;
    let p = dir.join(name);
    std::fs::write(&p, &*b).with_context(|| format!("writing {}", p.display()))?;
    Ok(p.strip_prefix(root)
        .context("probe dir is not under the data root")?
        .to_string_lossy()
        .into_owned())
}

struct Src {
    kind: &'static str,
    bucket: String,
    origin: String,
    img: Rgb,
}

pub fn build(root: &Path, dataset: &Path, out: &Path) -> Result<()> {
    let dir = out.join("crops");
    std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
    let rows: Vec<Row> = data::read_jsonl(&dataset.join("id/crops.jsonl"))?
        .into_iter()
        .filter(|r| get_str(r, "split") == Some("test"))
        .collect();
    let mut srcs: Vec<(String, &'static str, String)> = vec![]; // path, kind, bucket
    for (bucket, kind, n) in [
        ("emma/adult_photo", "emma", PER_BUCKET),
        ("emma/kitten", "emma", PER_BUCKET),
        ("emma/tapo", "emma", PER_BUCKET),
        ("emma/indoor_day", "emma", PER_BUCKET),
        ("emma/indoor_ir", "emma", PER_BUCKET),
        ("other/different", "not_emma", 80),
        ("other/other", "not_emma", 80),
        ("other/homecam", "not_emma", 80),
    ] {
        let mut v: Vec<&Row> = rows
            .iter()
            .filter(|r| data::id_bucket(r) == bucket)
            .collect();
        v.sort_by_key(|r| hash64(&format!("probe:{}", get_str(r, "path").unwrap_or(""))));
        for r in v.into_iter().take(n) {
            srcs.push((
                get_str(r, "path").unwrap_or("").to_owned(),
                kind,
                bucket.to_owned(),
            ));
        }
    }
    let mut items: Vec<Src> = srcs
        .par_iter()
        .map(|(p, kind, b)| {
            Ok(Src {
                kind,
                bucket: b.clone(),
                origin: p.clone(),
                img: run::load_rgb(&data::resolve(root, p), true)?,
            })
        })
        .collect::<Result<_>>()?;
    // empty Tapo frames at every emma/tapo test rect, paired as the empty-scene check's "all"
    let ctx = causal::Ctx {
        root,
        dataset,
        plate_camera: None,
    };
    let bg = ctx.empty_frames()?;
    let tapo: Vec<&Row> = rows
        .iter()
        .filter(|r| data::id_bucket(r) == "emma/tapo")
        .collect();
    if !bg.is_empty() {
        let empt: Vec<Src> = tapo
            .par_iter()
            .enumerate()
            .map(|(i, e)| {
                let f = &bg[i % bg.len()];
                let im = run::load_rgb(&data::resolve(root, f), true)?;
                let sp = get_str(e, "src_path").context("src_path")?;
                let (w0, h0) = run::frame_size(&data::resolve(root, sp))?;
                let b = crate::util::xyxy(e.get("xyxy")).context("xyxy")?;
                let (sx, sy) = (im.width as f64 / w0 as f64, im.height as f64 / h0 as f64);
                let b = [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy];
                Ok(Src {
                    kind: "empty_tapo",
                    bucket: "empty".into(),
                    origin: format!("{f} @ {}", get_str(e, "path").unwrap_or("")),
                    img: causal::crop_box(&im, b, 0.10),
                })
            })
            .collect::<Result<_>>()?;
        items.extend(empt);
    }
    let mut out_rows: Vec<Value> = vec![];
    let made: Vec<Vec<Value>> = items
        .par_iter()
        .enumerate()
        .map(|(i, s)| {
            let mut v = vec![];
            for l in LEVELS {
                let im = level(&s.img, l, hash64(&format!("probe-noise:{i}")))?;
                let p = save(root, &dir, &format!("{i:05}_{}.jpg", l.0), &im)?;
                v.push(
                    json!({"path": p, "label": "probe", "split": s.kind, "stratum": l.0,
                    "group": s.bucket, "source": "probe", "src_path": s.origin,
                    "xyxy": [0, 0, im.width, im.height]}),
                );
            }
            Ok(v)
        })
        .collect::<Result<_>>()?;
    for v in made {
        out_rows.extend(v);
    }
    for kind in SYNTH {
        for i in 0..N_SYNTH {
            let im = synth(kind, i)?;
            let p = save(root, &dir, &format!("synth_{kind}_{i:02}.jpg"), &im)?;
            out_rows.push(json!({"path": p, "label": "probe", "split": "synthetic", "stratum": kind,
                "group": "synthetic", "source": "probe", "src_path": "", "xyxy": [0, 0, SYNTH_SIZE, SYNTH_SIZE]}));
        }
    }
    let n = write_jsonl(&out.join("probe.jsonl"), out_rows.iter())?;
    eprintln!(
        "[foolers] dark-probe: {} sources x {} levels + {} synthetic = {n} crops -> {}",
        items.len(),
        LEVELS.len(),
        SYNTH.len() * N_SYNTH,
        out.display()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_darken_and_blur_keeps_flat() {
        let im = Rgb::new(8, 8, vec![200; 8 * 8 * 3]).expect("img");
        let d = level(&im, ("b", 0.06, 1.0, false, 0.0), 1).expect("level");
        assert!(d.data.iter().all(|&v| v == 12));
        let b = level(&im, ("b", 1.0, 1.0, true, 0.0), 1).expect("blur");
        assert!(b.data.iter().all(|&v| v == 200));
        let g = level(&im, ("g", 1.0, 3.0, false, 0.0), 1).expect("gamma");
        assert!(g.data.iter().all(|&v| v == 123)); // 255 * (200/255)^3
    }
}
