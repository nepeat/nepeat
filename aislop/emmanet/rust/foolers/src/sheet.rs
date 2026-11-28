//! Contact sheets drawn like the live service's debug view: each box gets the dashed rectangle
//! coloured by its emma score (green >= threshold, yellow >= unsure, red below) and its label
//! ("emma 96% (0.89)"), drawn on a context crop; tiles carry an index caption, and a .tsv
//! next to the sheets maps sheet/index to the row key (for tagging by eye).

use crate::util::{Row, get_f64, get_str, hash64, resolve, write_text, xyxy};
use anyhow::{Context, Result};
use emmanet_eval::run;
use emmanet_rt::{
    detect::Det,
    draw, hershey,
    image::{Rgb, resize_linear},
    pipeline::draw_frame,
    spec::Spec,
};
use rayon::prelude::*;
use std::path::{Path, PathBuf};

pub struct Tile {
    pub key: String,
    pub frame: PathBuf,
    pub xyxy: [f64; 4],
    pub conf: f64,
    pub score: f64,
    pub caption: String,
}

fn put_text(img: &mut Rgb, text: &str, org: (i32, i32), scale: f64, thick: i32, c: draw::Colour) {
    for s in hershey::text_strokes(text, org, scale) {
        draw::polyline(img, &s, false, f64::from(thick), c);
    }
}

fn paste(dst: &mut Rgb, src: &Rgb, x0: usize, y0: usize) {
    for y in 0..src.height {
        let dy = y0 + y;
        if dy >= dst.height {
            break;
        }
        let w = src.width.min(dst.width.saturating_sub(x0));
        let s = y * src.width * 3;
        let d = (dy * dst.width + x0) * 3;
        dst.data[d..d + w * 3].copy_from_slice(&src.data[s..s + w * 3]);
    }
}

fn tile_image(spec: &Spec, t: &Tile, size: usize) -> Result<Rgb> {
    let img = run::load_rgb(&t.frame, true)?;
    let [x1, y1, x2, y2] = t.xyxy;
    let (bw, bh) = (x2 - x1, y2 - y1);
    let m = 0.12 * bw.max(bh);
    let cx1 = (x1 - m).max(0.0).floor();
    let cy1 = (y1 - m - 0.12 * bw.max(bh)).max(0.0).floor();
    let cx2 = (x2 + m).min(img.width as f64).ceil();
    let cy2 = (y2 + m).min(img.height as f64).ceil();
    let mut crop = img.crop(cx1 as usize, cy1 as usize, cx2 as usize, cy2 as usize);
    let b = [x1 - cx1, y1 - cy1, x2 - cx1, y2 - cy1];
    let label = if t.score >= spec.id.threshold {
        "emma"
    } else {
        "cat"
    };
    let det = Det {
        raw: b,
        xyxy: b.map(|v| (v * 10.0).round() / 10.0),
        class: spec.cat_class,
        conf: t.conf,
        emma_score: Some(t.score),
        emma_score_smoothed: None,
        track_id: None,
        label: label.into(),
    };
    draw_frame(spec, &mut crop, &[det], None);
    let s = size as f64 / crop.width.max(crop.height) as f64;
    let w = ((crop.width as f64 * s).round() as usize).clamp(1, size);
    let h = ((crop.height as f64 * s).round() as usize).clamp(1, size);
    let small = resize_linear(&crop, w, h);
    let mut tile = Rgb::filled(size, size, 40);
    paste(&mut tile, &small, (size - w) / 2, (size - h) / 2);
    Ok(tile)
}

const CAP: usize = 18;
const GAP: usize = 4;
const HEAD: usize = 30;

/// One sheet of `tiles` (index numbers start at `first`).
pub fn render(
    spec: &Spec,
    tiles: &[Tile],
    first: usize,
    cols: usize,
    size: usize,
    title: &str,
    out: &Path,
) -> Result<()> {
    let cols = cols.max(1);
    let rows = tiles.len().div_ceil(cols).max(1);
    let (cw, ch) = (size + GAP, size + CAP + GAP);
    let mut canvas = Rgb::filled(cols * cw + GAP, HEAD + rows * ch + GAP, 255);
    put_text(&mut canvas, title, (GAP as i32 + 2, 21), 0.6, 1, [0, 0, 0]);
    let imgs: Vec<Rgb> = tiles
        .par_iter()
        .map(|t| {
            tile_image(spec, t, size).unwrap_or_else(|e| {
                eprintln!("[sheet] {}: {e:#}", t.frame.display());
                Rgb::filled(size, size, 200)
            })
        })
        .collect();
    for (i, (t, img)) in tiles.iter().zip(&imgs).enumerate() {
        let (x0, y0) = (GAP + (i % cols) * cw, HEAD + (i / cols) * ch);
        paste(&mut canvas, img, x0, y0);
        let text = format!("{} {:.3} {}", first + i, t.score, t.caption);
        let text: String = text.chars().take(size / 7).collect();
        put_text(
            &mut canvas,
            &text,
            (x0 as i32 + 2, (y0 + size + CAP - 5) as i32),
            0.4,
            1,
            [0, 0, 0],
        );
    }
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).with_context(|| format!("creating {}", d.display()))?;
    }
    let f = std::fs::File::create(out).with_context(|| format!("creating {}", out.display()))?;
    image::codecs::jpeg::JpegEncoder::new_with_quality(std::io::BufWriter::new(f), 88)
        .encode(
            &canvas.data,
            canvas.width as u32,
            canvas.height as u32,
            image::ExtendedColorType::Rgb8,
        )
        .with_context(|| format!("writing {}", out.display()))
}

pub struct Select {
    pub skip: usize,
    pub take: usize,
    /// random sample (deterministic by key hash + seed) instead of the top
    pub sample: bool,
    pub seed: String,
    pub per: usize,
    pub cols: usize,
    pub size: usize,
    pub caption_keys: Vec<String>,
    pub title: String,
}

/// Sheets from scored rows (key, frame, xyxy, conf, score): highest score first, or a
/// deterministic random sample. Writes PREFIX_NN.jpg and PREFIX.tsv (sheet, index, key, score, frame).
pub fn sheets(
    root: &Path,
    spec: &Spec,
    rows: &[Row],
    sel: &Select,
    prefix: &Path,
) -> Result<usize> {
    let mut v: Vec<&Row> = rows
        .iter()
        .filter(|r| xyxy(r.get("xyxy")).is_some())
        .collect();
    if sel.sample {
        v.sort_by_key(|r| hash64(&format!("{}{}", sel.seed, get_str(r, "key").unwrap_or(""))));
    } else {
        v.sort_by(|a, b| {
            get_f64(b, "score")
                .unwrap_or(0.0)
                .total_cmp(&get_f64(a, "score").unwrap_or(0.0))
        });
    }
    let v: Vec<&Row> = v.into_iter().skip(sel.skip).take(sel.take).collect();
    let tiles: Vec<Tile> = v
        .iter()
        .map(|r| {
            let cap: Vec<String> = sel
                .caption_keys
                .iter()
                .filter_map(|k| {
                    r.get(k)
                        .map(|x| x.as_str().map_or_else(|| x.to_string(), str::to_owned))
                })
                .collect();
            Tile {
                key: get_str(r, "key").unwrap_or("").to_owned(),
                frame: resolve(root, get_str(r, "frame").unwrap_or("")),
                xyxy: xyxy(r.get("xyxy")).unwrap_or_default(),
                conf: get_f64(r, "conf").unwrap_or(0.0),
                score: get_f64(r, "score").unwrap_or(0.0),
                caption: cap.join(" "),
            }
        })
        .collect();
    let mut tsv = String::from("sheet\tidx\tkey\tscore\tframe\n");
    let stem = prefix
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    for (si, chunk) in tiles.chunks(sel.per.max(1)).enumerate() {
        let first = si * sel.per.max(1);
        let name = format!("{stem}_{:02}.jpg", si + 1);
        let out = prefix.with_file_name(&name);
        let title = format!("{} [{}..{}]", sel.title, first, first + chunk.len() - 1);
        render(spec, chunk, first, sel.cols, sel.size, &title, &out)?;
        for (i, t) in chunk.iter().enumerate() {
            tsv.push_str(&format!(
                "{name}\t{}\t{}\t{:.4}\t{}\n",
                first + i,
                t.key,
                t.score,
                t.frame.display()
            ));
        }
    }
    write_text(&prefix.with_extension("tsv"), &tsv)?;
    Ok(tiles.len())
}
