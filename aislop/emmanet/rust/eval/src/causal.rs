//! The causal shortcut checks of evaluate.py --causal: does the score follow the cat, or the
//! scene / bowl / collar / crop? Same samples as Python (each bucket shuffled by one
//! random.Random(0) in order of first appearance, the same choice() calls for the COCO
//! backgrounds, labels.stable_hash for the held-out Tapo background frames), the same pixel
//! operations (PIL crop / paste / convert("L") / BICUBIC resize, a per-pixel median plate) and
//! the same statistics (numpy, float32 where Python's arrays are float32), scored on the
//! identity graph through emmanet-rt.
//!
//! (a) not-Emma cats pasted over Emma's box in held-out Emma frames, (b) empty scenes cut at
//! Emma's crop rects (held-out Tapo background frames; a clean plate of the indoor camera named
//! by data/site.json's plate_camera), (c) the scene outside the box replaced (grey / COCO) and
//! the crop pad varied, (d) a 7x7 occlusion sweep on Emma crops. Python's contact sheets, plate
//! JPEGs and the occlusion figure are not produced; every scored crop is listed in the trace
//! (ids, sha1 of the 224 px input, score) instead.

use crate::{
    data::{self, Crop, EMMA_BUCKETS},
    id::bucket_stats,
    np,
    run::{frame_size, load_rgb},
};
use anyhow::{Context, Result, bail};
use emmanet_rt::{
    Models,
    identity::crop_rect,
    image::{Rgb, push_chw, resize_bicubic_pillow},
};
use rayon::prelude::*;
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
};

/// evaluate.py's grey: background fill and occluder colour
pub const GREY: [u8; 3] = [124, 116, 104];
/// crop pads (per side, fraction of the box) of the tightness check
pub const PADS: [f64; 4] = [-0.08, 0.0, 0.10, 0.30];

// ---------------------------------------------------------------- CPython's random.Random

/// CPython's random.Random (MT19937, init_by_array seeding) as far as shuffle() and choice()
/// need it.
pub struct PyRandom {
    mt: [u32; 624],
    i: usize,
}

impl PyRandom {
    /// random.Random(seed) for a small non-negative int seed
    pub fn new(seed: u32) -> PyRandom {
        let mut mt = [0u32; 624];
        mt[0] = 19650218;
        for i in 1..624 {
            mt[i] = 1812433253u32
                .wrapping_mul(mt[i - 1] ^ (mt[i - 1] >> 30))
                .wrapping_add(i as u32);
        }
        let key = [seed];
        let (mut i, mut j) = (1usize, 0usize);
        for _ in 0..624.max(key.len()) {
            mt[i] = (mt[i] ^ (mt[i - 1] ^ (mt[i - 1] >> 30)).wrapping_mul(1664525))
                .wrapping_add(key[j])
                .wrapping_add(j as u32);
            i += 1;
            j += 1;
            if i >= 624 {
                mt[0] = mt[623];
                i = 1;
            }
            if j >= key.len() {
                j = 0;
            }
        }
        for _ in 0..623 {
            mt[i] = (mt[i] ^ (mt[i - 1] ^ (mt[i - 1] >> 30)).wrapping_mul(1566083941))
                .wrapping_sub(i as u32);
            i += 1;
            if i >= 624 {
                mt[0] = mt[623];
                i = 1;
            }
        }
        mt[0] = 0x8000_0000;
        PyRandom { mt, i: 624 }
    }

    fn next_u32(&mut self) -> u32 {
        if self.i >= 624 {
            for k in 0..624 {
                let y = (self.mt[k] & 0x8000_0000) | (self.mt[(k + 1) % 624] & 0x7fff_ffff);
                self.mt[k] =
                    self.mt[(k + 397) % 624] ^ (y >> 1) ^ if y & 1 == 1 { 0x9908_b0df } else { 0 };
            }
            self.i = 0;
        }
        let mut y = self.mt[self.i];
        self.i += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c_5680;
        y ^= (y << 15) & 0xefc6_0000;
        y ^ (y >> 18)
    }

    /// random.random()
    pub fn random(&mut self) -> f64 {
        let a = (self.next_u32() >> 5) as f64;
        let b = (self.next_u32() >> 6) as f64;
        (a * 67108864.0 + b) * (1.0 / 9007199254740992.0)
    }

    /// _randbelow_with_getrandbits(n) for 0 < n < 2^32 (0 for n == 0, which Python never asks)
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            return 0;
        }
        let k = usize::BITS - n.leading_zeros();
        loop {
            let r = (self.next_u32() >> (32 - k)) as usize;
            if r < n {
                return r;
            }
        }
    }

    /// random.shuffle(x)
    pub fn shuffle<T>(&mut self, x: &mut [T]) {
        for i in (1..x.len()).rev() {
            let j = self.below(i + 1);
            x.swap(i, j);
        }
    }
}

/// labels.stable_hash: the first 8 bytes of sha1(s), big endian.
pub fn stable_hash(s: &str) -> u64 {
    let d = sha1_smol::Sha1::from(s.as_bytes()).digest().bytes();
    d.iter().take(8).fold(0u64, |h, &b| (h << 8) | u64::from(b))
}

// ---------------------------------------------------------------- PIL pixel operations

/// PIL img.crop((x1, y1, x2, y2)): pixels outside the image read as black.
pub fn crop_pil(img: &Rgb, x1: i64, y1: i64, x2: i64, y2: i64) -> Rgb {
    let (w, h) = ((x2 - x1).max(1) as usize, (y2 - y1).max(1) as usize);
    let mut out = Rgb::filled(w, h, 0);
    let (a, b) = (x1.max(0), x2.min(img.width as i64));
    if a < b {
        let n = (b - a) as usize * 3;
        for y in 0..h {
            let sy = y1 + y as i64;
            if sy < 0 || sy >= img.height as i64 {
                continue;
            }
            let s = (sy as usize * img.width + a as usize) * 3;
            let d = (y * w + (a - x1) as usize) * 3;
            out.data[d..d + n].copy_from_slice(&img.data[s..s + n]);
        }
    }
    out
}

/// PIL dst.paste(src, (x, y)), clipped to dst on every side.
pub fn paste_pil(dst: &mut Rgb, src: &Rgb, x: i64, y: i64) {
    let (a, b) = (x.max(0), (x + src.width as i64).min(dst.width as i64));
    if a >= b {
        return;
    }
    let n = (b - a) as usize * 3;
    for sy in 0..src.height {
        let dy = y + sy as i64;
        if dy < 0 || dy >= dst.height as i64 {
            continue;
        }
        let s = (sy * src.width + (a - x) as usize) * 3;
        let d = (dy as usize * dst.width + a as usize) * 3;
        dst.data[d..d + n].copy_from_slice(&src.data[s..s + n]);
    }
}

/// PIL dst.paste(colour, (x1, y1, x2, y2)), clipped.
pub fn fill_pil(dst: &mut Rgb, x1: i64, y1: i64, x2: i64, y2: i64, c: [u8; 3]) {
    let (xa, xb) = (x1.max(0), x2.min(dst.width as i64));
    let (ya, yb) = (y1.max(0), y2.min(dst.height as i64));
    for y in ya..yb {
        for x in xa..xb {
            let i = (y as usize * dst.width + x as usize) * 3;
            dst.data[i..i + 3].copy_from_slice(&c);
        }
    }
}

/// ImageOps.grayscale(img).convert("RGB"): ITU-R 601-2 luma in Pillow's fixed point.
pub fn grayscale_pil(img: &mut Rgb) {
    for p in img.data.as_chunks_mut::<3>().0 {
        let l =
            ((u32::from(p[0]) * 19595 + u32::from(p[1]) * 38470 + u32::from(p[2]) * 7471 + 0x8000)
                >> 16) as u8;
        p.fill(l);
    }
}

/// build_dataset.crop_box(img, xyxy, pad, square=True)
pub fn crop_box(img: &Rgb, xyxy: [f64; 4], pad: f64) -> Rgb {
    let (x1, y1, x2, y2) = crop_rect(xyxy, img.width, img.height, pad, true);
    crop_pil(img, x1 as i64, y1 as i64, x2 as i64, y2 as i64)
}

/// Per-pixel median of equally sized frames, as np.median(stack, axis=0).astype(np.uint8)
/// (even count: the mean of the two middle values, truncated).
pub fn median_image(frames: &[Rgb]) -> Result<Rgb> {
    let first = frames.first().context("no frames for a clean plate")?;
    if frames
        .iter()
        .any(|f| (f.width, f.height) != (first.width, first.height))
    {
        bail!("clean-plate frames differ in size");
    }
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
                    ((u16::from(v[n / 2 - 1]) + u16::from(v[n / 2])) / 2) as u8
                };
            }
        });
    Rgb::new(first.width, first.height, out)
}

/// Python round() to an int (half to even), as int(round(v))
fn rnd(v: f64) -> i64 {
    v.round_ties_even() as i64
}

// ---------------------------------------------------------------- statistics

/// np.median of a float32 array: the two middle values averaged in float32.
pub fn median_f32(v: &[f32]) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(f32::total_cmp);
    let n = s.len();
    match n {
        0 => f64::NAN,
        _ if n % 2 == 1 => f64::from(s[n / 2]),
        _ => f64::from((s[n / 2 - 1] + s[n / 2]) / 2.0),
    }
}

fn med(v: &[f64]) -> f64 {
    np::median(v).unwrap_or(f64::NAN)
}

fn pct(v: &[f64], q: f64) -> f64 {
    np::percentile(v, q).unwrap_or(f64::NAN)
}

fn frac(v: &[f64], f: impl Fn(f64) -> bool) -> f64 {
    v.iter().filter(|&&x| f(x)).count() as f64 / v.len() as f64
}

fn max_f64(v: &[f64]) -> f64 {
    v.iter().copied().fold(f64::NEG_INFINITY, f64::max)
}

fn min_f64(v: &[f64]) -> f64 {
    v.iter().copied().fold(f64::INFINITY, f64::min)
}

fn stats_json(s: &[f32]) -> Value {
    let v: Vec<f64> = s.iter().map(|&x| f64::from(x)).collect();
    bucket_stats(&v).map_or(Value::Null, |b| b.to_json())
}

// ---------------------------------------------------------------- crop rows

fn src_path(r: &Crop) -> Result<&str> {
    data::get_str(&r.row, "src_path").with_context(|| format!("{}: no src_path", r.path))
}

fn xyxy(r: &Crop) -> Result<[f64; 4]> {
    let v: Vec<f64> = r
        .row
        .get("xyxy")
        .and_then(Value::as_array)
        .with_context(|| format!("{}: no xyxy", r.path))?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    match v.as_slice() {
        [a, b, c, d] => Ok([*a, *b, *c, *d]),
        _ => bail!("{}: xyxy is not 4 numbers", r.path),
    }
}

fn camera_has(r: &Crop, cam: &str) -> bool {
    data::py_str(r.row.get("camera"), "None").contains(cam)
}

fn short(b: &str) -> &str {
    b.split('/').nth(1).unwrap_or(b)
}

/// The rows of each bucket in order of first appearance, each list shuffled by one
/// random.Random(seed) in that order (evaluate.causal_checks' by_b).
pub struct ByBucket<'a> {
    order: Vec<String>,
    by: HashMap<String, Vec<&'a Crop>>,
}

impl<'a> ByBucket<'a> {
    pub fn new(rows: &'a [Crop]) -> Self {
        let mut order = vec![];
        let mut by: HashMap<String, Vec<&Crop>> = HashMap::new();
        for r in rows {
            if !by.contains_key(&r.bucket) {
                order.push(r.bucket.clone());
            }
            by.entry(r.bucket.clone()).or_default().push(r);
        }
        ByBucket { order, by }
    }

    pub fn shuffle(&mut self, rng: &mut PyRandom) {
        for b in &self.order {
            if let Some(v) = self.by.get_mut(b) {
                rng.shuffle(v);
            }
        }
    }

    /// the first n rows of a bucket (all when n is None)
    pub fn take(&self, b: &str, n: Option<usize>) -> Vec<&'a Crop> {
        self.by.get(b).map_or_else(Vec::new, |v| {
            v.iter().take(n.unwrap_or(usize::MAX)).copied().collect()
        })
    }

    pub fn orders(&self) -> Value {
        Value::Object(
            self.order
                .iter()
                .map(|b| {
                    let v: Vec<&str> = self.take(b, None).iter().map(|r| r.path.as_str()).collect();
                    (b.clone(), json!(v))
                })
                .collect(),
        )
    }
}

// ---------------------------------------------------------------- scoring + trace

/// One crop to score: what it is made of, and the image the eval transform resizes.
pub struct Item {
    pub ids: Value,
    pub img: Rgb,
}

/// Scores crops like train_id.score_pils (Resize((S, S), BICUBIC) + Normalize, batch 64) and
/// keeps a trace of every call.
pub struct Scorer<'m> {
    pub m: &'m mut Models,
    pub batch: usize,
    pub calls: Vec<Value>,
}

impl Scorer<'_> {
    /// evaluate's score(pils): nothing is run (and nothing traced) for an empty list
    pub fn score(&mut self, label: &str, items: Vec<Item>) -> Result<Vec<f32>> {
        if items.is_empty() {
            return Ok(vec![]);
        }
        let spec = self.m.spec.id.clone();
        let prepared: Vec<(Vec<f32>, String)> = items
            .par_iter()
            .map(|it| {
                let img = resize_bicubic_pillow(&it.img, spec.size, spec.size);
                let h = sha1_smol::Sha1::from(&img.data).digest().to_string();
                let mut x = Vec::with_capacity(3 * spec.size * spec.size);
                push_chw(&mut x, &img, 255.0, spec.mean, spec.std);
                (x, h[..16].to_owned())
            })
            .collect();
        let mut out = Vec::with_capacity(items.len());
        for chunk in prepared.chunks(self.batch.max(1)) {
            let x: Vec<f32> = chunk.iter().flat_map(|(x, _)| x.iter().copied()).collect();
            out.extend(
                self.m
                    .score_tensor(x, chunk.len())
                    .with_context(|| format!("scoring {label}"))?,
            );
        }
        let trace: Vec<Value> = items
            .iter()
            .zip(&prepared)
            .zip(&out)
            .map(|((it, (_, h)), s)| json!({"ids": it.ids, "sha1": h, "score": s}))
            .collect();
        self.calls
            .push(json!({"label": label, "n": items.len(), "items": trace}));
        Ok(out)
    }
}

/// Where the images are and which camera makes the clean plate.
pub struct Ctx<'a> {
    pub root: &'a Path,
    pub dataset: &'a Path,
    /// data/site.json plate_camera (None: plate checks skipped, as Python's "\0")
    pub plate_camera: Option<String>,
}

impl Ctx<'_> {
    fn src(&self, p: &str) -> Result<Rgb> {
        load_rgb(&data::resolve(self.root, p), true)
    }

    fn size(&self, p: &str) -> Result<(usize, usize)> {
        frame_size(&data::resolve(self.root, p))
    }

    fn manifest_lines(&self, f: impl Fn(&str) -> bool) -> Result<Vec<String>> {
        let man = self.dataset.join("manifests/train.jsonl");
        if !man.exists() {
            return Ok(vec![]);
        }
        let file =
            std::fs::File::open(&man).with_context(|| format!("opening {}", man.display()))?;
        let mut out = vec![];
        for line in BufReader::new(file).lines() {
            let line = line.with_context(|| format!("reading {}", man.display()))?;
            if f(&line) {
                let v: Value = serde_json::from_str(&line)
                    .with_context(|| format!("{}: bad JSON line", man.display()))?;
                out.push(
                    v.get("path")
                        .and_then(Value::as_str)
                        .context("manifest line without path")?
                        .to_owned(),
                );
            }
        }
        Ok(out)
    }

    /// The Tapo background frames train_id never sees (the odd stable_hash half), selected by
    /// evaluate's substring test on the raw manifest lines.
    pub fn empty_frames(&self) -> Result<Vec<String>> {
        Ok(self
            .manifest_lines(|l| {
                l.contains("\"background\"") && l.contains("\"source\": \"protect\"")
            })?
            .into_iter()
            .filter(|p| stable_hash(p) % 2 == 1)
            .collect())
    }

    /// The first 400 COCO background images of the train manifest.
    pub fn coco(&self) -> Result<Vec<String>> {
        let mut v =
            self.manifest_lines(|l| l.contains("\"public/coco\"") && l.contains("\"background\""))?;
        v.truncate(400);
        Ok(v)
    }
}

/// data/site.json's plate_camera ("" or missing: None)
pub fn plate_camera(root: &Path) -> Option<String> {
    let v: Value = serde_json::from_slice(&std::fs::read(root.join("site.json")).ok()?).ok()?;
    v.get("plate_camera")
        .and_then(Value::as_str)
        .filter(|c| !c.is_empty())
        .map(str::to_owned)
}

/// A box of frame (w0, h0) in an image of another size.
fn scaled(b: [f64; 4], im: &Rgb, wh: (usize, usize)) -> [f64; 4] {
    let (sx, sy) = (
        im.width as f64 / wh.0 as f64,
        im.height as f64 / wh.1 as f64,
    );
    [b[0] * sx, b[1] * sy, b[2] * sx, b[3] * sy]
}

// ---------------------------------------------------------------- (b) empty scenes

/// evaluate.causal_checks (b): empty scenes cut at the rects of the given Emma scene rows.
/// `full` gives a bucket's whole row list (the plate is the median of the split's Emma frames
/// from the plate camera). Keys as Python's; trace entries in `sc`.
pub fn empty_scene<'a>(
    sc: &mut Scorer,
    ctx: &Ctx,
    tapo: &[&'a Crop],
    day: &[&'a Crop],
    ir: &[&'a Crop],
    full: &dyn Fn(&str) -> Vec<&'a Crop>,
    meta: &mut Map<String, Value>,
) -> Result<Map<String, Value>> {
    let mut empt = Map::new();
    let bg = ctx.empty_frames()?;
    meta.insert("empty_frames".into(), json!(bg.len()));
    if !bg.is_empty() {
        let items: Vec<Item> = tapo
            .par_iter()
            .enumerate()
            .map(|(i, e)| {
                let f = &bg[i % bg.len()];
                let im = ctx.src(f)?;
                let b = scaled(xyxy(e)?, &im, ctx.size(src_path(e)?)?);
                Ok(Item {
                    ids: json!({"scene": e.path, "frame": f}),
                    img: crop_box(&im, b, 0.10),
                })
            })
            .collect::<Result<_>>()?;
        let ps = sc.score("empty tapo", items)?;
        empt.insert("tapo_empty_frames_at_emma_rects".into(), stats_json(&ps));
    }
    let Some(cam) = ctx.plate_camera.as_deref() else {
        meta.insert(
            "plate_note".into(),
            json!("data/site.json has no plate_camera: plate checks skipped"),
        );
        return Ok(empt);
    };
    for (bucket, scenes, key) in [
        ("emma/indoor_day", day, "indoor_plate_day"),
        ("emma/indoor_ir", ir, "indoor_plate_ir"),
    ] {
        let fr: Vec<&str> = full(bucket)
            .iter()
            .filter(|r| camera_has(r, cam))
            .map(|r| src_path(r))
            .collect::<Result<BTreeSet<_>>>()?
            .into_iter()
            .collect();
        if fr.len() < 12 || scenes.is_empty() {
            continue;
        }
        let k = fr.len().min(48);
        let pick: Vec<&str> = (0..k)
            .map(|i| fr[((i * fr.len()) as f64 / k as f64) as usize])
            .collect();
        let arr: Vec<Rgb> = pick
            .par_iter()
            .map(|p| Ok(resize_bicubic_pillow(&ctx.src(p)?, 960, 540)))
            .collect::<Result<_>>()?;
        let plate = median_image(&arr)?;
        meta.insert(format!("{key}_frames"), json!(pick));
        let items: Vec<Item> = scenes
            .iter()
            .filter(|e| camera_has(e, cam))
            .map(|e| {
                let b = scaled(xyxy(e)?, &plate, ctx.size(src_path(e)?)?);
                Ok(Item {
                    ids: json!({"scene": e.path, "plate": key}),
                    img: crop_box(&plate, b, 0.10),
                })
            })
            .collect::<Result<_>>()?;
        if !items.is_empty() {
            let ps = sc.score(&format!("empty {key}"), items)?;
            empt.insert(format!("{key}_split_plate_at_emma_rects"), stats_json(&ps));
        }
    }
    Ok(empt)
}

// ---------------------------------------------------------------- all checks

pub struct CausalInput<'a> {
    pub ctx: Ctx<'a>,
    pub rows: &'a [Crop],
    /// the plain score of every row (same order)
    pub scores: &'a [f64],
    pub threshold: f64,
    pub seed: u32,
}

/// The result of [`causal_checks`]: evaluate's dict and the trace of every scored crop.
pub struct Causal {
    pub json: Value,
    pub trace: Value,
}

/// evaluate.causal_checks.
pub fn causal_checks(m: &mut Models, a: &CausalInput) -> Result<Causal> {
    let ctx = &a.ctx;
    let mut rng = PyRandom::new(a.seed);
    let sc_of: HashMap<&str, f64> = a
        .rows
        .iter()
        .zip(a.scores)
        .map(|(r, &s)| (r.path.as_str(), s))
        .collect();
    let orig_of = |r: &Crop| -> Result<f64> {
        sc_of
            .get(r.path.as_str())
            .copied()
            .with_context(|| format!("no score for {}", r.path))
    };
    let mut by = ByBucket::new(a.rows);
    by.shuffle(&mut rng);
    let mut sc = Scorer {
        m,
        batch: 64,
        calls: vec![],
    };
    let mut meta = Map::new();
    let mut res = Map::new();

    // (a) not-Emma cats pasted over Emma in held-out Emma frames
    let scenes = [
        ("tapo", by.take("emma/tapo", Some(60))),
        ("indoor_day", by.take("emma/indoor_day", Some(60))),
        ("indoor_ir", by.take("emma/indoor_ir", Some(60))),
    ];
    let donors = [
        ("other/homecam", by.take("other/homecam", Some(69))),
        ("other/strong", by.take("other/strong", None)),
        ("other/near", by.take("other/near", Some(40))),
        ("other/other", by.take("other/other", Some(40))),
        ("other/different", by.take("other/different", Some(40))),
    ];
    let mut paste = Map::new();
    for (sname, srows) in &scenes {
        if srows.is_empty() {
            continue;
        }
        for (dname, drows) in &donors {
            if drows.is_empty() {
                continue;
            }
            let items: Vec<Item> = drows
                .par_iter()
                .enumerate()
                .map(|(i, d)| {
                    let e = srows[i % srows.len()];
                    let frame = ctx.src(src_path(e)?)?;
                    let eb = xyxy(e)?;
                    let [ex1, ey1, ex2, ey2] = eb.map(rnd);
                    let [dx1, dy1, dx2, dy2] = xyxy(d)?.map(rnd);
                    let donor = ctx.src(src_path(d)?)?;
                    let mut cat = resize_bicubic_pillow(
                        &crop_pil(&donor, dx1, dy1, dx2, dy2),
                        (ex2 - ex1).max(1) as usize,
                        (ey2 - ey1).max(1) as usize,
                    );
                    if *sname == "indoor_ir" {
                        grayscale_pil(&mut cat);
                    }
                    // paste into the frame, then crop_box == crop first, paste at the offset
                    let (rx1, ry1, rx2, ry2) = crop_rect(eb, frame.width, frame.height, 0.10, true);
                    let mut img = crop_pil(&frame, rx1 as i64, ry1 as i64, rx2 as i64, ry2 as i64);
                    paste_pil(&mut img, &cat, ex1 - rx1 as i64, ey1 - ry1 as i64);
                    Ok(Item {
                        ids: json!({"scene": e.path, "donor": d.path}),
                        img,
                    })
                })
                .collect::<Result<_>>()?;
            let orig: Vec<f64> = drows.iter().map(|d| orig_of(d)).collect::<Result<_>>()?;
            let key = format!("{} -> {sname} scene", short(dname));
            let ps = sc.score(&format!("paste {key}"), items)?;
            let p64: Vec<f64> = ps.iter().map(|&v| f64::from(v)).collect();
            let delta: Vec<f64> = p64.iter().zip(&orig).map(|(p, o)| p - o).collect();
            paste.insert(
                key,
                json!({"n": ps.len(), "orig_median": med(&orig), "pasted_median": median_f32(&ps),
                       "delta_median": med(&delta), "delta_p95": pct(&delta, 95.0),
                       "pasted_max": max_f64(&p64), "frac_delta_gt_0.1": frac(&delta, |x| x > 0.1),
                       "pasted_above_thr": frac(&p64, |x| x >= a.threshold)}),
            );
        }
    }
    res.insert("paste_into_emma_scenes".into(), Value::Object(paste));

    // (b) empty scenes at Emma's crop rects
    let full = |b: &str| by.take(b, None);
    let empt = empty_scene(
        &mut sc,
        ctx,
        &scenes[0].1,
        &scenes[1].1,
        &scenes[2].1,
        &full,
        &mut meta,
    )?;
    res.insert("empty_scene".into(), Value::Object(empt));

    // (c) the scene outside the box replaced (grey / COCO), and the crop pad
    let coco = ctx.coco()?;
    meta.insert("coco_backgrounds".into(), json!(coco.len()));
    let mut choices: Vec<String> = vec![];
    let (mut ctxm, mut crops) = (Map::new(), Map::new());
    let buckets: Vec<&str> = EMMA_BUCKETS
        .iter()
        .copied()
        .chain([
            "other/strong",
            "other/near",
            "other/different",
            "other/homecam",
        ])
        .collect();
    for bname in buckets {
        let rs = by.take(bname, Some(60));
        if rs.is_empty() {
            continue;
        }
        // the COCO picks, in row order (the rng is sequential)
        let pick: Vec<Option<&str>> = rs
            .iter()
            .map(|_| (!coco.is_empty()).then(|| coco[rng.below(coco.len())].as_str()))
            .collect();
        choices.extend(pick.iter().flatten().map(|s| (*s).to_owned()));
        type Parts = (Item, Option<Item>, Vec<Item>);
        let parts: Vec<Parts> = rs
            .par_iter()
            .zip(&pick)
            .map(|(r, c)| -> Result<Parts> {
                let im = ctx.src(src_path(r)?)?;
                let b = xyxy(r)?;
                let (rx1, ry1, rx2, ry2) = crop_rect(b, im.width, im.height, 0.10, true);
                let (bw, bh) = (rx2 - rx1, ry2 - ry1);
                let [x1, y1, x2, y2] = b.map(rnd);
                let inner = crop_pil(&im, x1, y1, x2, y2);
                let (ox, oy) = (x1 - rx1 as i64, y1 - ry1 as i64);
                let mut g = Rgb::filled(bw, bh, 0);
                fill_pil(&mut g, 0, 0, bw as i64, bh as i64, GREY);
                paste_pil(&mut g, &inner, ox, oy);
                let grey = Item {
                    ids: json!({"row": r.path}),
                    img: g,
                };
                let coco_item = match c {
                    Some(cp) => {
                        let mut ci = resize_bicubic_pillow(&ctx.src(cp)?, bw, bh);
                        paste_pil(&mut ci, &inner, ox, oy);
                        Some(Item {
                            ids: json!({"row": r.path, "coco": cp}),
                            img: ci,
                        })
                    }
                    None => None,
                };
                let pads = PADS
                    .iter()
                    .map(|&p| Item {
                        ids: json!({"row": r.path, "pad": p}),
                        img: crop_box(&im, b, p),
                    })
                    .collect();
                Ok((grey, coco_item, pads))
            })
            .collect::<Result<_>>()?;
        let orig: Vec<f64> = rs.iter().map(|r| orig_of(r)).collect::<Result<_>>()?;
        let (mut gp, mut cp) = (vec![], vec![]);
        let mut var: Vec<Vec<Item>> = PADS.iter().map(|_| Vec::new()).collect();
        for (g, c, ps) in parts {
            gp.push(g);
            cp.extend(c);
            for (v, p) in var.iter_mut().zip(ps) {
                v.push(p);
            }
        }
        let g_s = sc.score(&format!("grey {bname}"), gp)?;
        let c_s = sc.score(&format!("coco {bname}"), cp)?;
        let dg: Vec<f64> = g_s
            .iter()
            .zip(&orig)
            .map(|(&s, o)| f64::from(s) - o)
            .collect();
        let mut e = Map::new();
        e.insert("n".into(), json!(rs.len()));
        e.insert("orig_median".into(), json!(med(&orig)));
        e.insert("grey_bg_median".into(), json!(median_f32(&g_s)));
        e.insert("grey_delta_median".into(), json!(med(&dg)));
        e.insert("grey_delta_min".into(), json!(min_f64(&dg)));
        e.insert("grey_delta_max".into(), json!(max_f64(&dg)));
        if !c_s.is_empty() {
            let dc: Vec<f64> = c_s
                .iter()
                .zip(&orig)
                .map(|(&s, o)| f64::from(s) - o)
                .collect();
            e.insert("coco_bg_median".into(), json!(median_f32(&c_s)));
            e.insert("coco_delta_median".into(), json!(med(&dc)));
            e.insert("coco_delta_min".into(), json!(min_f64(&dc)));
            e.insert("coco_delta_max".into(), json!(max_f64(&dc)));
        }
        ctxm.insert(bname.into(), Value::Object(e));
        let mut cpm = Map::new();
        for (p, items) in PADS.iter().zip(var) {
            let k = format!("pad{p:+.2}");
            let s = sc.score(&format!("{k} {bname}"), items)?;
            cpm.insert(k, json!(median_f32(&s)));
        }
        cpm.insert("n".into(), json!(rs.len()));
        crops.insert(bname.into(), Value::Object(cpm));
    }
    res.insert("scene_removed".into(), Value::Object(ctxm));
    res.insert("crop_pad_median".into(), Value::Object(crops));

    // (d) occlusion sweep on Emma: a 25 % grey square on a 7x7 grid
    let size = sc.m.spec.id.size;
    let k = (size / 4) as i64;
    let mut occ = Map::new();
    for bname in EMMA_BUCKETS {
        let rs = by.take(bname, Some(30));
        let sets: Vec<Vec<Item>> = rs
            .par_iter()
            .map(|r| -> Result<Vec<Item>> {
                let im = resize_bicubic_pillow(
                    &load_rgb(&data::resolve(ctx.root, &r.path), false)?,
                    size,
                    size,
                );
                let mut v = Vec::with_capacity(50);
                for gy in 0..7usize {
                    for gx in 0..7usize {
                        let (x0, y0) = ((gx * size / 8) as i64, (gy * size / 8) as i64);
                        let mut o = im.clone();
                        fill_pil(&mut o, x0, y0, x0 + k, y0 + k, GREY);
                        v.push(Item {
                            ids: json!({"row": r.path, "cell": [gx, gy]}),
                            img: o,
                        });
                    }
                }
                v.insert(
                    0,
                    Item {
                        ids: json!({"row": r.path, "cell": null}),
                        img: im,
                    },
                );
                Ok(v)
            })
            .collect::<Result<_>>()?;
        let mut drops = vec![];
        for (i, items) in sets.into_iter().enumerate() {
            let v = sc.score(&format!("occlusion {bname} #{i}"), items)?;
            let d = v[1..]
                .iter()
                .map(|&x| v[0] - x)
                .fold(f32::NEG_INFINITY, f32::max);
            drops.push(f64::from(d));
        }
        if !drops.is_empty() {
            occ.insert(
                bname.into(),
                json!({"n": drops.len(), "max_drop_median": med(&drops), "max_drop_p95": pct(&drops, 95.0),
                       "max_drop_max": max_f64(&drops), "frac_drop_gt_0.1": frac(&drops, |x| x > 0.1),
                       "frac_drop_gt_0.3": frac(&drops, |x| x > 0.3)}),
            );
        }
    }
    res.insert("occlusion".into(), Value::Object(occ));
    let trace = json!({"seed": a.seed, "orders": by.orders(), "coco_choices": choices,
                       "meta": meta, "calls": sc.calls});
    Ok(Causal {
        json: Value::Object(res),
        trace,
    })
}

// ---------------------------------------------------------------- the empty-scene gate

/// The empty-scene check alone on two scene sets: "python_sample" (evaluate's: shuffled by
/// random.Random(0), the first 60) and "all" (every Emma crop of the bucket: the max of a
/// superset). The identity training gate: every max < 0.15.
pub fn empty_gate(m: &mut Models, ctx: &Ctx, rows: &[Crop]) -> Result<Value> {
    let mut sc = Scorer {
        m,
        batch: 64,
        calls: vec![],
    };
    let mut meta = Map::new();
    let plain = ByBucket::new(rows);
    let mut by = ByBucket::new(rows);
    by.shuffle(&mut PyRandom::new(0));
    let full = |b: &str| plain.take(b, None);
    let t = |b| by.take(b, Some(60));
    let a = empty_scene(
        &mut sc,
        ctx,
        &t("emma/tapo"),
        &t("emma/indoor_day"),
        &t("emma/indoor_ir"),
        &full,
        &mut meta,
    )?;
    let b = empty_scene(
        &mut sc,
        ctx,
        &full("emma/tapo"),
        &full("emma/indoor_day"),
        &full("emma/indoor_ir"),
        &full,
        &mut meta,
    )?;
    let mx = |m: &Map<String, Value>| {
        m.values()
            .filter_map(|x| x.get("max").and_then(Value::as_f64))
            .fold(0.0, f64::max)
    };
    let (ma, mb) = (mx(&a), mx(&b));
    Ok(
        json!({"python_sample": a, "all": b, "max_python_sample": ma, "max_all": mb,
              "gate_max_below_0.15": ma < 0.15, "all_max_below_0.15": mb < 0.15, "meta": meta}),
    )
}

// ---------------------------------------------------------------- markdown

/// Python's f"{x:.Nf}" / f"{x:+.Nf}" (nan for a missing value).
fn ff(v: Option<&Value>, prec: usize, plus: bool) -> String {
    match v.and_then(Value::as_f64) {
        Some(x) if plus => format!("{x:+.prec$}"),
        Some(x) => format!("{x:.prec$}"),
        None if plus => "+nan".into(),
        None => "nan".into(),
    }
}

/// evaluate.causal_markdown
pub fn causal_markdown(c: &Value, split: &str) -> Vec<String> {
    let mut out = vec![
        format!("## Causal shortcut checks ({split}; scenes from held-out frames)"),
        String::new(),
    ];
    let obj = |k: &str| {
        c.get(k)
            .and_then(Value::as_object)
            .filter(|m| !m.is_empty())
    };
    let f = |v: &Value, k: &str, p: usize| ff(v.get(k), p, false);
    let fp = |v: &Value, k: &str, p: usize| ff(v.get(k), p, true);
    let n = |v: &Value| v.get("n").map_or_else(String::new, Value::to_string);
    if let Some(p) = obj("paste_into_emma_scenes") {
        out.extend([
            "(a) not-Emma cat pasted over Emma's box in a held-out Emma frame, then cropped like build_dataset (the context is the real test scene: bowl, floor, IR look):".to_owned(),
            String::new(),
            "| donor -> scene | n | median before | median after | median delta | p95 delta | max after | delta>0.1 | >= thr after |".to_owned(),
            "|---|---|---|---|---|---|---|---|---|".to_owned(),
        ]);
        for (k, v) in p {
            out.push(format!(
                "| {k} | {} | {} | {} | {} | {} | {} | {} | {} |",
                n(v),
                f(v, "orig_median", 3),
                f(v, "pasted_median", 3),
                fp(v, "delta_median", 3),
                fp(v, "delta_p95", 3),
                f(v, "pasted_max", 3),
                f(v, "frac_delta_gt_0.1", 2),
                f(v, "pasted_above_thr", 2)
            ));
        }
        out.push(String::new());
    }
    if let Some(e) = obj("empty_scene") {
        out.extend([
            "(b) empty scenes (no cat) cropped at Emma's test-crop rects:".to_owned(),
            String::new(),
        ]);
        for (k, v) in e {
            if v.is_object() {
                out.push(format!(
                    "- {k}: n={} median={} p95={} max={}",
                    n(v),
                    f(v, "median", 3),
                    f(v, "p95", 3),
                    f(v, "max", 3)
                ));
            }
        }
        out.push(String::new());
    }
    if let Some(s) = obj("scene_removed") {
        out.extend([
            "(c) the box kept, everything outside it replaced (grey / random COCO background):".to_owned(),
            String::new(),
            "| bucket | n | median orig | median grey bg | grey delta med [min, max] | median COCO bg | COCO delta med [min, max] |".to_owned(),
            "|---|---|---|---|---|---|---|".to_owned(),
        ]);
        for (k, v) in s {
            out.push(format!(
                "| {k} | {} | {} | {} | {} [{}, {}] | {} | {} [{}, {}] |",
                n(v),
                f(v, "orig_median", 3),
                f(v, "grey_bg_median", 3),
                fp(v, "grey_delta_median", 3),
                fp(v, "grey_delta_min", 2),
                fp(v, "grey_delta_max", 2),
                f(v, "coco_bg_median", 3),
                fp(v, "coco_delta_median", 3),
                fp(v, "coco_delta_min", 2),
                fp(v, "coco_delta_max", 2)
            ));
        }
        out.push(String::new());
    }
    if let Some(cp) = obj("crop_pad_median") {
        let keys: Vec<String> = cp
            .values()
            .next()
            .and_then(Value::as_object)
            .map(|m| m.keys().filter(|k| k.starts_with("pad")).cloned().collect())
            .unwrap_or_default();
        out.extend([
            "(d) crop tightness (pad per side as a fraction of the box; training used +0.10), median score:".to_owned(),
            String::new(),
            format!("| bucket | n | {} |", keys.join(" | ")),
            format!("|---|---|{}", "---|".repeat(keys.len())),
        ]);
        for (k, v) in cp {
            let cells: Vec<String> = keys.iter().map(|x| f(v, x, 3)).collect();
            out.push(format!("| {k} | {} | {} |", n(v), cells.join(" | ")));
        }
        out.push(String::new());
    }
    if let Some(o) = obj("occlusion") {
        out.extend([
            "(e) occlusion sweep on Emma crops (one 25% grey square on a 7x7 grid; the largest drop per crop; a collar-tag or bowl shortcut shows up as one small patch with a big drop; per-crop scores in causal_trace.json):".to_owned(),
            String::new(),
            "| bucket | n | median max-drop | p95 | max | share > 0.1 | share > 0.3 |".to_owned(),
            "|---|---|---|---|---|---|---|".to_owned(),
        ]);
        for (k, v) in o {
            out.push(format!(
                "| {k} | {} | {} | {} | {} | {} | {} |",
                n(v),
                f(v, "max_drop_median", 3),
                f(v, "max_drop_p95", 3),
                f(v, "max_drop_max", 3),
                f(v, "frac_drop_gt_0.1", 2),
                f(v, "frac_drop_gt_0.3", 2)
            ));
        }
        out.push(String::new());
    }
    out
}

/// The default output path of the trace next to a report.
pub fn trace_path(out: &Path) -> PathBuf {
    out.join("causal_trace.json")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mersenne_twister_like_cpython() {
        // python3 -c "import random; r = random.Random(0); print(r.random(), r.random())"
        let mut r = PyRandom::new(0);
        assert_eq!(r.random(), 0.8444218515250481);
        assert_eq!(r.random(), 0.7579544029403025);
        // r = random.Random(0); x = list(range(10)); r.shuffle(x)
        let mut r = PyRandom::new(0);
        let mut x: Vec<u32> = (0..10).collect();
        r.shuffle(&mut x);
        assert_eq!(x, [7, 8, 1, 5, 3, 4, 2, 0, 9, 6]);
    }

    #[test]
    fn stable_hash_is_sha1_prefix() {
        // int.from_bytes(hashlib.sha1(b"abc").digest()[:8], "big")
        assert_eq!(stable_hash("abc"), 0xa999_3e36_4706_816a);
    }

    #[test]
    fn pil_crop_pads_black_and_paste_clips() {
        let img =
            Rgb::new(2, 2, (0..12).map(|v| v as u8 + 1).collect()).unwrap_or(Rgb::filled(2, 2, 0));
        let c = crop_pil(&img, -1, 0, 2, 1);
        assert_eq!(c.data, [0, 0, 0, 1, 2, 3, 4, 5, 6]);
        let mut d = Rgb::filled(3, 2, 9);
        paste_pil(&mut d, &img, 2, -1);
        assert_eq!(
            d.data,
            [9, 9, 9, 9, 9, 9, 7, 8, 9, 9, 9, 9, 9, 9, 9, 9, 9, 9]
        );
        let mut f = Rgb::filled(2, 2, 0);
        fill_pil(&mut f, 1, 1, 5, 5, GREY);
        assert_eq!(&f.data[9..], &GREY);
        assert!(f.data[..9].iter().all(|&v| v == 0));
    }

    #[test]
    fn pil_luma() {
        let mut im = Rgb::new(2, 1, vec![255, 0, 0, 10, 200, 30]).unwrap_or(Rgb::filled(2, 1, 0));
        grayscale_pil(&mut im);
        // PIL: Image.new("RGB", (1,1), c).convert("L").getpixel((0,0)) -> 76, 124
        assert_eq!(im.data, [76, 76, 76, 124, 124, 124]);
    }

    #[test]
    fn median_even_truncates_and_f32_median() {
        let a = Rgb::filled(1, 1, 10);
        let b = Rgb::filled(1, 1, 13);
        let m = median_image(&[a, b]).unwrap_or(Rgb::filled(1, 1, 0));
        assert_eq!(m.data, [11, 11, 11]);
        assert_eq!(median_f32(&[0.25, 0.75, 0.5]), 0.5);
        assert_eq!(median_f32(&[0.1, 0.2]), f64::from((0.1f32 + 0.2f32) / 2.0));
    }

    #[test]
    fn choice_below_like_cpython() {
        // r = random.Random(0); [r.choice(range(400)) for _ in range(5)]
        let mut r = PyRandom::new(0);
        let v: Vec<usize> = (0..5).map(|_| r.below(400)).collect();
        assert_eq!(v, [197, 388, 215, 20, 132]);
    }
}
