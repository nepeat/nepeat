//! Context swap (train_id.ContextSwap / build_context_pool): everything outside the cat box is
//! replaced by a patch of a home-camera clean plate, an empty Tapo background frame (both cut at
//! a real crop rect of that camera) or a COCO background. Symmetric for both classes, so the
//! scene carries no label. Camera names stay in the data (crops.jsonl / manifests): the code
//! only groups by them.

use crate::data::{Row, crop_rect, read_manifest, stable_hash};
use crate::img::{self, Rgb};
use anyhow::{Context as _, Result, bail};
use rand::{Rng, rngs::SmallRng, seq::IndexedRandom};
use rayon::prelude::*;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

const P_SWAP: f64 = 0.5;
const P_HOME: f64 = 0.6;
const PLATE_FRAMES: usize = 48;
const PLATE_MIN_FRAMES: usize = 12;
const MAX_SIDE: usize = 1280;

struct Plate {
    img: Rgb,
    /// crop rects of that camera's train crops, as fractions of the frame
    rects: Vec<[f64; 4]>,
}

pub struct Context {
    plates: Vec<Plate>,
    /// cumulative plate weights (Tapo 3, busy cameras 2, others 1)
    plate_cum: Vec<f64>,
    tapo_bg: Vec<Rgb>,
    tapo_rects: Vec<[f64; 4]>,
    coco: Vec<PathBuf>,
}

pub struct PoolInfo {
    pub plates: usize,
    pub tapo_bg: usize,
    pub coco: usize,
    pub built_plates: usize,
}

fn downscale(img: Rgb) -> Rgb {
    let m = img.width.max(img.height);
    if m <= MAX_SIDE {
        return img;
    }
    let s = MAX_SIDE as f64 / m as f64;
    img::resize_bicubic(
        &img,
        (img.width as f64 * s) as usize,
        (img.height as f64 * s) as usize,
    )
}

/// Per-pixel median of same-size frames (np.median then astype(uint8): the mean of the two
/// middle values, truncated, for an even count).
pub fn median_image(frames: &[Rgb]) -> Result<Rgb> {
    let first = frames.first().context("no frames for a clean plate")?;
    let n = frames.len();
    let mut out = vec![0u8; first.data.len()];
    out.par_chunks_mut(4096)
        .enumerate()
        .for_each(|(ci, chunk)| {
            let mut v = vec![0u8; n];
            for (k, o) in chunk.iter_mut().enumerate() {
                let i = ci * 4096 + k;
                for (f, x) in frames.iter().zip(v.iter_mut()) {
                    *x = f.data[i];
                }
                v.sort_unstable();
                *o = if n % 2 == 1 {
                    v[n / 2]
                } else {
                    ((v[n / 2 - 1] as u16 + v[n / 2] as u16) / 2) as u8
                };
            }
        });
    Rgb::new(first.width, first.height, out)
}

fn plate_key(camera: &str, ir: bool) -> String {
    let s: String = format!("{camera}_{}", if ir { "ir" } else { "day" })
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect();
    s
}

impl Context {
    /// Attach crop rects to the train rows (frame sizes from the train manifest) and build the
    /// scene pool. Clean plates are cached as JPEG (q 92) under cache_dir.
    pub fn build(
        train: &mut [Row],
        root: &Path,
        dataset: &Path,
        cache_dir: &Path,
    ) -> Result<(Context, PoolInfo)> {
        let man = read_manifest(&dataset.join("manifests/train.jsonl"))?;
        let sizes: HashMap<&str, (usize, usize)> = man
            .iter()
            .filter_map(|m| Some((m.path.as_str(), m.wh?)))
            .collect();
        for r in train.iter_mut().filter(|r| !r.empty) {
            let (w, h) = match sizes.get(r.src_path.as_str()) {
                Some(&wh) => wh,
                None => {
                    let p = root.join(&r.src_path);
                    let bytes =
                        std::fs::read(&p).with_context(|| format!("reading {}", p.display()))?;
                    let hd = turbojpeg::read_header(&bytes)
                        .with_context(|| format!("header of {}", p.display()))?;
                    (hd.width, hd.height)
                }
            };
            r.src_wh = Some((w, h));
            r.rect = Some(crop_rect(r.xyxy, w, h));
        }
        // clean plates: per (camera, ir) of the home-camera train crops
        let mut by_cam: BTreeMap<(String, bool), Vec<&Row>> = BTreeMap::new();
        for r in train.iter().filter(|r| r.protect) {
            if let Some(c) = &r.camera {
                by_cam.entry((c.clone(), r.ir)).or_default().push(r);
            }
        }
        std::fs::create_dir_all(cache_dir)
            .with_context(|| format!("creating {}", cache_dir.display()))?;
        let (mut plates, mut weights, mut tapo_rects, mut built) = (vec![], vec![], vec![], 0);
        for ((cam, ir), rs) in &by_cam {
            let srcs: Vec<&str> = rs
                .iter()
                .map(|r| r.src_path.as_str())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect();
            if srcs.len() < PLATE_MIN_FRAMES {
                continue;
            }
            let rects: Vec<[f64; 4]> = rs
                .iter()
                .filter_map(|r| {
                    let ([x1, y1, x2, y2], (w, h)) = (r.rect?, r.src_wh?);
                    Some([
                        x1 as f64 / w as f64,
                        y1 as f64 / h as f64,
                        x2 as f64 / w as f64,
                        y2 as f64 / h as f64,
                    ])
                })
                .collect();
            let pf = cache_dir.join(format!("{}.jpg", plate_key(cam, *ir)));
            if !pf.exists() {
                let k = PLATE_FRAMES.min(srcs.len());
                let pick: Vec<&str> = (0..k).map(|i| srcs[i * srcs.len() / k]).collect();
                let frames: Vec<Rgb> = pick
                    .par_iter()
                    .map(|p| {
                        let im = img::load_jpeg(&root.join(p))?;
                        let h = (960.0 * im.height as f64 / im.width as f64) as usize;
                        Ok(img::resize_bilinear(&im, 960, h))
                    })
                    .collect::<Result<_>>()?;
                let (w0, h0) = (frames[0].width, frames[0].height);
                let same: Vec<Rgb> = frames
                    .into_iter()
                    .filter(|f| (f.width, f.height) == (w0, h0))
                    .collect();
                let med = median_image(&same)?;
                std::fs::write(&pf, img::encode_jpeg(&med, 92)?)
                    .with_context(|| format!("writing {}", pf.display()))?;
                built += 1;
            }
            let is_tapo = cam.to_lowercase().contains("tapo");
            if is_tapo {
                tapo_rects.extend(rects.iter().copied());
            }
            weights.push(if is_tapo {
                3.0
            } else if rs.len() > 100 {
                2.0
            } else {
                1.0
            });
            plates.push(Plate {
                img: downscale(img::load_jpeg(&pf)?),
                rects,
            });
        }
        let mut tapo_paths = vec![];
        let mut coco = vec![];
        for m in man.iter().filter(|m| m.label == "background") {
            if m.source == "protect" {
                // the odd half is kept for evaluate's empty-scene check
                if stable_hash(&m.path).is_multiple_of(2) {
                    tapo_paths.push(root.join(&m.path));
                }
            } else if m.source.starts_with("public/coco") {
                coco.push(root.join(&m.path));
            }
        }
        let tapo_bg: Vec<Rgb> = tapo_paths
            .par_iter()
            .map(|p| Ok(downscale(img::load_jpeg(p)?)))
            .collect::<Result<_>>()?;
        if coco.is_empty() || plates.is_empty() {
            bail!(
                "context pool: {} plates, {} COCO backgrounds (need both)",
                plates.len(),
                coco.len()
            );
        }
        let tot: f64 = weights.iter().sum();
        let mut acc = 0.0;
        let plate_cum = weights
            .iter()
            .map(|w| {
                acc += w / tot;
                acc
            })
            .collect();
        let info = PoolInfo {
            plates: plates.len(),
            tapo_bg: tapo_bg.len(),
            coco: coco.len(),
            built_plates: built,
        };
        Ok((
            Context {
                plates,
                plate_cum,
                tapo_bg,
                tapo_rects,
                coco,
            },
            info,
        ))
    }

    /// ContextSwap.patch(size, p_home): a scene patch of w x h (day scenes; the IR looks are
    /// not part of the plain recipe).
    pub fn patch(&self, w: usize, h: usize, p_home: f64, rng: &mut SmallRng) -> Result<Rgb> {
        let cut = |im: &Rgb, r: &[f64; 4]| {
            let (fw, fh) = (im.width as f64, im.height as f64);
            let (x1, y1) = ((r[0] * fw) as i64, (r[1] * fh) as i64);
            img::crop(
                im,
                x1,
                y1,
                ((r[2] * fw) as i64).max(x1 + 4),
                ((r[3] * fh) as i64).max(y1 + 4),
            )
        };
        let c = if rng.random::<f64>() < p_home {
            if !self.tapo_bg.is_empty() && !self.tapo_rects.is_empty() && rng.random::<f64>() < 0.3
            {
                let im = self.tapo_bg.choose(rng).context("tapo bg")?;
                cut(im, self.tapo_rects.choose(rng).context("tapo rects")?)
            } else {
                let u: f64 = rng.random();
                let k = self
                    .plate_cum
                    .partition_point(|&c| c <= u)
                    .min(self.plates.len() - 1);
                let p = &self.plates[k];
                cut(&p.img, p.rects.choose(rng).context("plate rects")?)
            }
        } else {
            let path = self.coco.choose(rng).context("coco")?;
            let im = downscale(img::load_jpeg(path)?);
            let s = ((im.width.min(im.height) as f64) * rng.random_range(0.3..1.0)) as usize;
            let s = s.max(1);
            let x0 = rng.random_range(0..=im.width - s) as i64;
            let y0 = rng.random_range(0..=im.height - s) as i64;
            img::crop(&im, x0, y0, x0 + s as i64, y0 + s as i64)
        };
        Ok(img::resize_bicubic(&c, w, h))
    }

    /// ContextSwap.__call__ (p 0.5): keep the cat box (plus up to 4 % of its border), replace
    /// the rest of the crop with a scene patch.
    pub fn swap(&self, im: Rgb, row: &Row, rng: &mut SmallRng) -> Result<Rgb> {
        if rng.random::<f64>() >= P_SWAP {
            return Ok(im);
        }
        let Some([rx1, ry1, rx2, _]) = row.rect else {
            return Ok(im);
        };
        let ry1 = ry1 as f64;
        let rx1f = rx1 as f64;
        let s = im.width as f64 / (rx2.saturating_sub(rx1)).max(1) as f64;
        let [bx1, by1, bx2, by2] = row.xyxy;
        let m = rng.random_range(0.0..0.04);
        let (bw, bh) = (bx2 - bx1, by2 - by1);
        let (w, h) = (im.width as i64, im.height as i64);
        let b = [
            (((bx1 - m * bw - rx1f) * s) as i64).max(0),
            (((by1 - m * bh - ry1) * s) as i64).max(0),
            (((bx2 + m * bw - rx1f) * s) as i64).min(w),
            (((by2 + m * bh - ry1) * s) as i64).min(h),
        ];
        if b[2] - b[0] < 4
            || b[3] - b[1] < 4
            || ((b[2] - b[0]) * (b[3] - b[1])) as f64 > 0.97 * (w * h) as f64
        {
            return Ok(im);
        }
        let mut bg = self.patch(im.width, im.height, P_HOME, rng)?;
        let cat = img::crop(&im, b[0], b[1], b[2], b[3]);
        img::paste(&mut bg, &cat, b[0] as usize, b[1] as usize);
        Ok(bg)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn median_of_even_count_truncates_the_mean() {
        let f = |v: u8| Rgb::filled(2, 1, v);
        let m = median_image(&[f(1), f(4), f(10), f(200)]).expect("median");
        assert!(m.data.iter().all(|&v| v == 7)); // (4 + 10) / 2
        let m = median_image(&[f(3), f(9), f(5)]).expect("median");
        assert!(m.data.iter().all(|&v| v == 5));
    }

    #[test]
    fn plate_keys_are_file_safe() {
        assert_eq!(plate_key("a b-c", true), "a_b_c_ir");
    }
}
