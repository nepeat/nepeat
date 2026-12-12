//! Model passes, all through emmanet-eval's runners on emmanet-rt (ONNX Runtime): identity
//! scores of the dataset's crop files, detector + identity over candidate images, and the
//! resolution / compression variants of chosen boxes.

use crate::util::{
    Row, get_f64, get_str, read_jsonl_or_empty, resolve, write_jsonl, write_text, xyxy,
};
use anyhow::{Context, Result};
use emmanet_eval::{data, run};
use emmanet_rt::{
    Models, identity,
    image::{Rgb, resize_bicubic_pillow},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
};

pub fn load(models: &Path, gpu_mem_mib: usize, id_fp16: bool) -> Result<Models> {
    run::load_models(
        models,
        &run::options(false, false, gpu_mem_mib),
        false,
        id_fp16,
    )
}

fn r4(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

/// Every not-Emma crop of a dataset's crops.jsonl, scored; plus a split x tier summary.
pub fn v2(
    root: &Path,
    m: &mut Models,
    crops: &Path,
    out: &Path,
    batch: usize,
    threads: usize,
) -> Result<()> {
    let rows: Vec<Row> = data::read_jsonl(crops)?
        .into_iter()
        .filter(|r| get_str(r, "label") != Some("emma"))
        .collect();
    let paths: Vec<PathBuf> = rows
        .iter()
        .map(|r| resolve(root, get_str(r, "path").unwrap_or("")))
        .collect();
    eprintln!("[foolers] scoring {} not-Emma crops", paths.len());
    let (scores, t) = run::score_crops(m, &paths, batch, threads)?;
    eprintln!("[foolers] scored in {:.1} s", t.wall.as_secs_f64());
    let keep = [
        "split",
        "source",
        "group",
        "stratum",
        "lookalike_tier",
        "lookalike_tier_v1",
        "clip_coat",
        "fluffy_light",
        "different",
        "short_side",
        "mono_p",
        "camera",
        "ir",
        "conf",
    ];
    let mut outrows = vec![];
    for (r, &s) in rows.iter().zip(&scores) {
        let mut o = Row::new();
        o.insert("key".into(), json!(get_str(r, "path")));
        o.insert("frame".into(), json!(get_str(r, "src_path")));
        o.insert("xyxy".into(), r.get("xyxy").cloned().unwrap_or(Value::Null));
        o.insert("score".into(), json!(r4(f64::from(s))));
        for k in keep {
            if let Some(v) = r.get(k) {
                o.insert(k.into(), v.clone());
            }
        }
        o.insert(
            "tier".into(),
            json!(get_str(r, "lookalike_tier").unwrap_or("other")),
        );
        outrows.push(Value::Object(o));
    }
    outrows.sort_by(|a, b| {
        let s = |v: &Value| v.get("score").and_then(Value::as_f64).unwrap_or(0.0);
        s(b).total_cmp(&s(a))
    });
    write_jsonl(out, outrows.iter())?;
    // summary
    let mut by: BTreeMap<(String, String), Vec<f64>> = BTreeMap::new();
    for r in outrows.iter().filter_map(Value::as_object) {
        let k = (
            get_str(r, "split").unwrap_or("?").to_owned(),
            get_str(r, "tier").unwrap_or("?").to_owned(),
        );
        by.entry(k)
            .or_default()
            .push(get_f64(r, "score").unwrap_or(0.0));
    }
    let mut md = String::from(
        "| split | tier | crops | >= 0.6 | >= 0.82 | median | p95 | max |\n|---|---|---|---|---|---|---|---|\n",
    );
    for ((sp, tier), v) in &by {
        let q = |p| crate::util::quantile(v, p).unwrap_or(f64::NAN);
        md.push_str(&format!(
            "| {sp} | {tier} | {} | {} | {} | {:.3} | {:.3} | {:.3} |\n",
            v.len(),
            v.iter().filter(|&&s| s >= 0.6).count(),
            v.iter().filter(|&&s| s >= 0.8195).count(),
            q(0.5),
            q(0.95),
            q(1.0)
        ));
    }
    write_text(&out.with_extension("md"), &md)?;
    println!("{md}");
    Ok(())
}

/// Detector + identity over candidate images (items.jsonl rows with status "ok"). Appends to
/// `out`, skipping ids already there (resumable); undecodable files are logged and skipped.
pub fn detect(
    root: &Path,
    m: &mut Models,
    items: &[PathBuf],
    out: &Path,
    batch: usize,
    threads: usize,
) -> Result<()> {
    let done: HashSet<String> = read_jsonl_or_empty(out)?
        .iter()
        .filter_map(|r| get_str(r, "id").map(str::to_owned))
        .collect();
    let mut todo: Vec<(String, String)> = vec![];
    let mut seen = HashSet::new();
    for f in items {
        for r in data::read_jsonl(f)? {
            let (Some(id), Some(p)) = (get_str(&r, "id"), get_str(&r, "path")) else {
                continue;
            };
            if get_str(&r, "status") != Some("ok")
                || p.is_empty()
                || done.contains(id)
                || !seen.insert(id.to_owned())
            {
                continue;
            }
            todo.push((id.to_owned(), p.to_owned()));
        }
    }
    // header check first: one bad file would stop a whole detector batch
    use rayon::prelude::*;
    let ok: Vec<bool> = todo
        .par_iter()
        .map(|(_, p)| run::frame_size(&resolve(root, p)).is_ok())
        .collect();
    let mut bad = vec![];
    let todo: Vec<(String, String)> = todo
        .into_iter()
        .zip(ok)
        .filter_map(|(t, ok)| {
            if ok {
                Some(t)
            } else {
                bad.push(json!({"id": t.0, "path": t.1, "error": "undecodable"}));
                None
            }
        })
        .collect();
    eprintln!(
        "[foolers] detect: {} images ({} done before, {} undecodable)",
        todo.len(),
        done.len(),
        bad.len()
    );
    if let Some(d) = out.parent() {
        std::fs::create_dir_all(d).with_context(|| format!("creating {}", d.display()))?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(out)
        .with_context(|| format!("opening {}", out.display()))?;
    for b in &bad {
        writeln!(f, "{b}").with_context(|| format!("writing {}", out.display()))?;
    }
    let cls = m.spec.classes.clone();
    for chunk in todo.chunks(1000) {
        let paths: Vec<PathBuf> = chunk.iter().map(|(_, p)| resolve(root, p)).collect();
        let decoded: Vec<bool> = paths
            .par_iter()
            .map(|p| run::load_rgb(p, true).is_ok())
            .collect();
        let (good, paths): (Vec<_>, Vec<_>) = chunk
            .iter()
            .zip(paths)
            .zip(decoded)
            .filter_map(|(x, ok)| ok.then_some(x))
            .unzip();
        // detector only: Models::identify scores every cat box of a detector batch in one call,
        // which can be dozens of crops on a busy GIF frame (an ORT arena overflow); the crops are
        // scored below in bounded batches instead
        let (mut res, _) =
            run::detect_files(m, &paths, batch, threads, false, &vec![false; paths.len()])?;
        identify_bounded(m, &paths, &mut res, 32)?;
        for ((id, p), (w, h, ds)) in good.iter().zip(res) {
            let dets: Vec<Value> = ds
                .iter()
                .map(|d| {
                    json!({
                        "xyxy": d.xyxy, "raw": d.raw, "cls": cls.get(d.class).cloned().unwrap_or_default(),
                        "conf": d.conf, "emma_score": d.emma_score,
                    })
                })
                .collect();
            let row = json!({"id": id, "path": p, "width": w, "height": h, "dets": dets});
            writeln!(f, "{row}").with_context(|| format!("writing {}", out.display()))?;
        }
        eprintln!("[foolers] detect: chunk of {} done", good.len());
    }
    Ok(())
}

/// Emma scores of every cat box (Models::identify's crop rule with Pillow's exact resize, as
/// the evaluation runs it), at most `chunk` crops per identity call.
fn identify_bounded(
    m: &mut Models,
    paths: &[PathBuf],
    res: &mut [run::FrameDets],
    chunk: usize,
) -> Result<()> {
    use rayon::prelude::*;
    let spec = m.spec.id.clone();
    let cat = m.spec.cat_class;
    let at: Vec<(usize, usize)> = res
        .iter()
        .enumerate()
        .flat_map(|(fi, (_, _, ds))| {
            ds.iter()
                .enumerate()
                .filter(|(_, d)| d.class == cat)
                .map(move |(di, _)| (fi, di))
        })
        .collect();
    let per = 3 * spec.size * spec.size;
    for part in at.chunks(chunk.max(1)) {
        let frames: Vec<usize> = {
            let mut v: Vec<usize> = part.iter().map(|p| p.0).collect();
            v.dedup();
            v
        };
        let decoded: Vec<(usize, Rgb)> = frames
            .par_iter()
            .map(|&fi| run::load_rgb(&paths[fi], true).map(|img| (fi, img)))
            .collect::<Result<_>>()?;
        let mut x = Vec::with_capacity(part.len() * per);
        for &(fi, di) in part {
            let img = decoded
                .iter()
                .find(|(f, _)| *f == fi)
                .map(|(_, i)| i)
                .context("frame not decoded")?;
            identity::push_crop(&mut x, img, res[fi].2[di].raw, &spec);
        }
        let s = m.score_tensor(x, part.len())?;
        for (&(fi, di), v) in part.iter().zip(s) {
            let d = &mut res[fi].2[di];
            d.emma_score = Some(emmanet_rt::detect::round_py(
                f64::from(v),
                spec.score_decimals,
            ));
            d.label = m.label(d, d.emma_score);
        }
    }
    Ok(())
}

fn resize_long(img: &Rgb, long: usize) -> Rgb {
    let s = long as f64 / img.width.max(img.height) as f64;
    let w = ((img.width as f64 * s).round() as usize).max(1);
    let h = ((img.height as f64 * s).round() as usize).max(1);
    resize_bicubic_pillow(img, w, h)
}

fn jpeg_roundtrip(img: &Rgb, q: u8) -> Result<Rgb> {
    let mut buf = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, q)
        .encode(
            &img.data,
            img.width as u32,
            img.height as u32,
            image::ExtendedColorType::Rgb8,
        )
        .context("jpeg encode")?;
    let d = image::load_from_memory(&buf)
        .context("jpeg decode")?
        .to_rgb8();
    Rgb::new(d.width() as usize, d.height() as usize, d.into_raw())
}

pub const VARIANTS: [&str; 6] = ["orig", "down96", "down64", "up2x", "jpeg30", "jpeg10"];

/// Scores of each box's identity crop (spec crop rule) as is, shrunk so its long side is 96 /
/// 64 px, enlarged 2x (bicubic), and re-encoded as JPEG quality 30 / 10.
pub fn variants(root: &Path, m: &mut Models, input: &Path, out: &Path) -> Result<()> {
    let rows = data::read_jsonl(input)?;
    let spec = m.spec.id.clone();
    let mut outrows = vec![];
    for r in &rows {
        let (Some(key), Some(frame), Some(b)) =
            (get_str(r, "key"), get_str(r, "frame"), xyxy(r.get("xyxy")))
        else {
            continue;
        };
        let img = run::load_rgb(&resolve(root, frame), true)?;
        let (x1, y1, x2, y2) = identity::crop_rect(b, img.width, img.height, spec.pad, spec.square);
        let crop = img.crop(x1, y1, x2, y2);
        let vs = [
            crop.clone(),
            resize_long(&crop, 96),
            resize_long(&crop, 64),
            resize_bicubic_pillow(&crop, crop.width * 2, crop.height * 2),
            jpeg_roundtrip(&crop, 30)?,
            jpeg_roundtrip(&crop, 10)?,
        ];
        let mut x = vec![];
        for v in &vs {
            identity::push_image(&mut x, v, &spec);
        }
        let s = m.score_tensor(x, vs.len())?;
        let mut o = Row::new();
        o.insert("key".into(), json!(key));
        o.insert("crop_w".into(), json!(crop.width));
        o.insert("crop_h".into(), json!(crop.height));
        for (name, v) in VARIANTS.iter().zip(&s) {
            o.insert((*name).into(), json!(r4(f64::from(*v))));
        }
        for k in ["score", "set"] {
            if let Some(v) = r.get(k) {
                o.insert(k.into(), v.clone());
            }
        }
        outrows.push(Value::Object(o));
    }
    write_jsonl(out, outrows.iter())?;
    eprintln!(
        "[foolers] variants: {} boxes -> {}",
        outrows.len(),
        out.display()
    );
    Ok(())
}
