//! Identity dataset v3: dataset v2's crops unchanged (same lines, same splits) plus crops cut
//! from the public fooler manifest, as look-alike negatives (train / val) and a held-out
//! "fooler_test" split; and the fooler_test report of scored candidates.
//!
//! Splits of the fooler crops: the manifest's split proposal by group (fooler_test groups ->
//! "fooler_test"; train groups -> "train", about 15 % of them -> "val", picked by hash inside
//! the proposal's strata). Panko stays in fooler_test in crops.jsonl; crops_b.jsonl is the same
//! file with half of her posts (by post, hash-ordered inside "has a frame >= the threshold or
//! not") moved to train. Every Panko row carries "panko_half" ("train" or "test").
//!
//! Tiers by rule (per box): eye-tagged dilute calico (DC, DCT), eye-tagged cream/grey bicolour
//! with about half white (BW/H), or an id_v2b score >= 0.6 -> strong; other eye-tagged calicos
//! and pale coats (C, CT, DT, other BW) -> near; the rest (other coats, white, unclear,
//! untagged) -> other, whose soft target is graded by the trainer.

use crate::manifest::THRESHOLD;
use crate::util::{Row, get_f64, get_str, hash64, write_jsonl, write_text, xyxy};
use anyhow::{Context, Result, bail};
use emmanet_eval::{data, run};
use emmanet_rt::{
    identity,
    image::{Rgb, resize_bicubic_pillow},
    spec::Identity,
};
use rayon::prelude::*;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fmt::Write as _,
    path::{Path, PathBuf},
};

/// build_dataset: boxes with a side below this are not cut; crops are saved with this long side
/// at most, as JPEG quality 92 (libjpeg-turbo, 4:2:0, like Pillow's save).
const MIN_CROP: f64 = 48.0;
const CROP_SAVE: usize = 336;
const JPEG_Q: i32 = 92;
/// share of the proposal's train groups held out as val (per stratum)
const VAL_FRAC: f64 = 0.15;
const STRONG_SCORE: f64 = 0.6;
pub const PANKO: &str = "tenor:cat:panko";

pub struct BuildOpts<'a> {
    pub root: &'a Path,
    pub v2: &'a Path,
    pub manifest: &'a Path,
    pub splits: &'a Path,
    /// the dataset directory (datasets/v3)
    pub out: &'a Path,
    pub id: &'a Identity,
}

fn tag_str<'a>(tag: Option<&'a Value>, k: &str) -> &'a str {
    tag.and_then(|t| t.get(k))
        .and_then(Value::as_str)
        .unwrap_or("")
}

/// The tier rule (module doc).
pub fn tier(tag: Option<&Value>, score: f64) -> &'static str {
    let (coat, white) = (tag_str(tag, "coat"), tag_str(tag, "white"));
    if score >= STRONG_SCORE || matches!(coat, "DC" | "DCT") || (coat == "BW" && white == "H") {
        "strong"
    } else if matches!(coat, "C" | "CT" | "DT" | "BW") {
        "near"
    } else {
        "other"
    }
}

/// Position i of a hash-ordered list is held out when the running count of frac * (i + 1)
/// steps up: round-down(frac * n) held out per stratum, spread over the order.
fn held_out(i: usize, frac: f64) -> bool {
    ((i + 1) as f64 * frac).floor() > (i as f64 * frac).floor()
}

fn thumbnail(img: Rgb, max: usize) -> Rgb {
    let m = img.width.max(img.height);
    if m <= max {
        return img;
    }
    let s = max as f64 / m as f64;
    let w = ((img.width as f64 * s).round() as usize).clamp(1, max);
    let h = ((img.height as f64 * s).round() as usize).clamp(1, max);
    resize_bicubic_pillow(&img, w, h)
}

fn encode_jpeg(img: &Rgb) -> Result<Vec<u8>> {
    let im = turbojpeg::Image {
        pixels: img.data.as_slice(),
        width: img.width,
        pitch: img.width * 3,
        height: img.height,
        format: turbojpeg::PixelFormat::RGB,
    };
    Ok(turbojpeg::compress(im, JPEG_Q, turbojpeg::Subsamp::Sub2x2)?.to_vec())
}

struct Job<'a> {
    rec: &'a Row,
    split: &'static str,
    panko_half: Option<&'static str>,
}

/// The split proposal's strata: (named cat, eye-tagged dilute calico/tortie, has a fooler box).
fn strata_key(rec: &Row) -> (bool, bool, bool) {
    let g = get_str(rec, "group").unwrap_or("");
    let meta = rec.get("meta").and_then(Value::as_object);
    let dil = meta
        .and_then(|m| m.get("box_tags"))
        .and_then(Value::as_array)
        .is_some_and(|a| {
            a.iter()
                .any(|t| matches!(tag_str(Some(t), "coat"), "DC" | "DCT" | "DT"))
        });
    let fool = meta
        .and_then(|m| m.get("fooler"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (g.starts_with("tenor:cat:"), dil, fool)
}

fn post_id(r: &Row) -> Option<&str> {
    r.get("meta")
        .and_then(|m| m.get("post_id"))
        .and_then(Value::as_str)
}

pub fn build(o: &BuildOpts) -> Result<()> {
    let v2_text =
        std::fs::read_to_string(o.v2).with_context(|| format!("reading {}", o.v2.display()))?;
    let v2_lines: Vec<&str> = v2_text.lines().filter(|l| !l.trim().is_empty()).collect();
    let v2_rows: Vec<Value> = v2_lines
        .iter()
        .enumerate()
        .map(|(i, l)| {
            serde_json::from_str(l).with_context(|| format!("{}:{}", o.v2.display(), i + 1))
        })
        .collect::<Result<_>>()?;
    let recs = data::read_jsonl(o.manifest)?;
    let sj: Value = serde_json::from_str(
        &std::fs::read_to_string(o.splits)
            .with_context(|| format!("reading {}", o.splits.display()))?,
    )
    .context("split json")?;
    let proposal: HashMap<String, String> = sj
        .get("groups")
        .and_then(Value::as_object)
        .context("split json: no groups")?
        .iter()
        .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_owned())))
        .collect();

    // val groups: ~15 % of the proposal's train groups, hash order inside each stratum
    let mut gkey: BTreeMap<String, (bool, bool, bool)> = BTreeMap::new();
    for r in &recs {
        let g = get_str(r, "group").unwrap_or("").to_owned();
        let k = strata_key(r);
        let e = gkey.entry(g).or_insert(k);
        *e = (e.0 || k.0, e.1 || k.1, e.2 || k.2);
    }
    let mut strata: BTreeMap<(bool, bool, bool), Vec<&String>> = BTreeMap::new();
    for (g, k) in &gkey {
        if g != PANKO && proposal.get(g).map(String::as_str) == Some("train") {
            strata.entry(*k).or_default().push(g);
        }
    }
    let mut val: BTreeSet<String> = BTreeSet::new();
    for gs in strata.values_mut() {
        gs.sort_by_key(|g| hash64(&format!("foolers-v3-val:{g}")));
        for (i, g) in gs.iter().enumerate() {
            if held_out(i, VAL_FRAC) {
                val.insert((*g).clone());
            }
        }
    }
    // Panko's posts: half to train in crops_b.jsonl (hash order inside "has a fooler frame")
    let mut posts: BTreeMap<String, bool> = BTreeMap::new();
    for r in recs.iter().filter(|r| get_str(r, "group") == Some(PANKO)) {
        let p = post_id(r).context("a Panko record without meta.post_id")?;
        *posts.entry(p.to_owned()).or_default() |= strata_key(r).2;
    }
    let mut panko_half: HashMap<String, &'static str> = HashMap::new();
    for fool in [true, false] {
        let mut v: Vec<&String> = posts
            .iter()
            .filter(|(_, f)| **f == fool)
            .map(|(p, _)| p)
            .collect();
        v.sort_by_key(|p| hash64(&format!("foolers-v3-panko:{p}")));
        for (i, p) in v.iter().enumerate() {
            panko_half.insert((*p).clone(), if i % 2 == 0 { "test" } else { "train" });
        }
    }

    let mut jobs = vec![];
    for r in &recs {
        let g = get_str(r, "group").unwrap_or("");
        let split = if g == PANKO {
            "fooler_test"
        } else {
            match proposal.get(g).map(String::as_str) {
                Some("fooler_test") => "fooler_test",
                Some("train") if val.contains(g) => "val",
                Some("train") => "train",
                other => bail!("group {g:?}: no usable split in the proposal ({other:?})"),
            }
        };
        let half = if g == PANKO {
            post_id(r).and_then(|p| panko_half.get(p).copied())
        } else {
            None
        };
        jobs.push(Job {
            rec: r,
            split,
            panko_half: half,
        });
    }

    let crop_dir = o.out.join("id/crops/foolers");
    std::fs::create_dir_all(&crop_dir)
        .with_context(|| format!("creating {}", crop_dir.display()))?;
    let rel_dir = crop_dir
        .strip_prefix(o.root)
        .context("the dataset is not under the data root")?
        .to_string_lossy()
        .into_owned();
    // (rows, small boxes skipped) per record
    let done: Vec<(Vec<Value>, usize)> = jobs
        .par_iter()
        .map(|j| cut(o, j, &rel_dir, &crop_dir))
        .collect::<Result<_>>()?;
    let small: usize = done.iter().map(|d| d.1).sum();
    let rows_a: Vec<Value> = done.into_iter().flat_map(|d| d.0).collect();
    let rows_b: Vec<Value> = rows_a
        .iter()
        .map(|r| {
            let mut r = r.clone();
            if r.get("panko_half").and_then(Value::as_str) == Some("train")
                && let Some(m) = r.as_object_mut()
            {
                m.insert("split".into(), json!("train"));
            }
            r
        })
        .collect();

    let write_crops = |name: &str, rows: &[Value]| -> Result<usize> {
        let p = o.out.join("id").join(name);
        let mut s = String::with_capacity(v2_text.len() + rows.len() * 600);
        for l in &v2_lines {
            s.push_str(l);
            s.push('\n');
        }
        for r in rows {
            s.push_str(&serde_json::to_string(r).context("serialising a row")?);
            s.push('\n');
        }
        write_text(&p, &s)?;
        Ok(v2_lines.len() + rows.len())
    };
    let na = write_crops("crops.jsonl", &rows_a)?;
    let nb = write_crops("crops_b.jsonl", &rows_b)?;
    // the trainer reads <dataset>/manifests/train.jsonl (frame sizes, backgrounds): v2's
    let man = o.out.join("manifests");
    if std::fs::symlink_metadata(&man).is_err() {
        std::os::unix::fs::symlink("../v2/manifests", &man)
            .with_context(|| format!("linking {}", man.display()))?;
    }
    // Emma test boxes, the input of the degradation check (foolers variants)
    let emma_boxes: Vec<Value> = v2_rows
        .iter()
        .filter(|r| {
            r.get("label").and_then(Value::as_str) == Some("emma")
                && r.get("split").and_then(Value::as_str) == Some("test")
        })
        .map(|r| {
            json!({"key": r.get("path"), "frame": r.get("src_path"), "xyxy": r.get("xyxy"),
                   "conf": r.get("conf"), "set": "emma test"})
        })
        .collect();
    write_jsonl(&o.out.join("id/emma_test_boxes.jsonl"), emma_boxes.iter())?;

    let md = summary(&v2_rows, &rows_a, &rows_b, small, val.len());
    write_text(&o.out.join("id/summary.md"), &md)?;
    println!("{md}");
    eprintln!(
        "[foolers] v3: {na} rows -> crops.jsonl, {nb} rows -> crops_b.jsonl ({} fooler crops, {small} boxes under {MIN_CROP} px)",
        rows_a.len()
    );
    Ok(())
}

fn cut(o: &BuildOpts, j: &Job, rel_dir: &str, crop_dir: &Path) -> Result<(Vec<Value>, usize)> {
    let r = j.rec;
    let path = get_str(r, "path").context("record without path")?;
    let meta = r.get("meta").and_then(Value::as_object);
    let m = |k: &str| meta.and_then(|m| m.get(k)).cloned().unwrap_or(Value::Null);
    let box_tags = m("box_tags");
    let box_scores = m("box_scores");
    let boxes = r
        .get("boxes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut img: Option<Rgb> = None;
    let mut out = vec![];
    let mut small = 0;
    let kind = get_str(r, "kind").unwrap_or("image");
    let uid = data::uid(o.root, path);
    for (i, b) in boxes.iter().enumerate() {
        let Some(bb) = xyxy(b.get("xyxy")) else {
            continue;
        };
        let short = (bb[2] - bb[0]).min(bb[3] - bb[1]);
        if short < MIN_CROP {
            small += 1;
            continue;
        }
        if img.is_none() {
            img = Some(run::load_rgb(&data::resolve(o.root, path), true)?);
        }
        let im = img.as_ref().context("frame")?;
        let (x1, y1, x2, y2) = identity::crop_rect(bb, im.width, im.height, o.id.pad, o.id.square);
        let crop = thumbnail(im.crop(x1, y1, x2, y2), CROP_SAVE);
        let name = format!("{uid}_{i}.jpg");
        let fp = crop_dir.join(&name);
        std::fs::write(&fp, encode_jpeg(&crop)?)
            .with_context(|| format!("writing {}", fp.display()))?;
        let tag = box_tags.get(i).filter(|t| !t.is_null());
        let score = box_scores.get(i).and_then(Value::as_f64).unwrap_or(0.0);
        let t = tier(tag, score);
        let mut row = Row::new();
        row.insert("path".into(), json!(format!("{rel_dir}/{name}")));
        row.insert("label".into(), json!("other_cat"));
        row.insert("split".into(), json!(j.split));
        row.insert(
            "group".into(),
            r.get("group").cloned().unwrap_or(Value::Null),
        );
        row.insert(
            "source".into(),
            r.get("source").cloned().unwrap_or(Value::Null),
        );
        row.insert("src_path".into(), json!(path));
        row.insert("xyxy".into(), json!(bb));
        row.insert("conf".into(), b.get("conf").cloned().unwrap_or(Value::Null));
        row.insert("lookalike".into(), json!(t != "other"));
        row.insert(
            "lookalike_tier".into(),
            if t == "other" { Value::Null } else { json!(t) },
        );
        row.insert("different".into(), json!(false));
        row.insert("kind".into(), json!(kind));
        row.insert("stratum".into(), json!(format!("foolers/{t}")));
        row.insert("short_side".into(), json!((short * 10.0).round() / 10.0));
        row.insert(
            "origin".into(),
            json!(if kind == "frame" {
                "gif_frame"
            } else {
                "photo"
            }),
        );
        row.insert("fooler_score".into(), json!(score));
        for (k, tk) in [
            ("coat_tag", "coat"),
            ("white_tag", "white"),
            ("hair_tag", "hair"),
        ] {
            let v = tag_str(tag, tk);
            row.insert(k.into(), if v.is_empty() { Value::Null } else { json!(v) });
        }
        for k in ["cat_name", "post_id"] {
            let v = m(k);
            if !v.is_null() {
                row.insert(k.into(), v);
            }
        }
        if let Some(h) = j.panko_half {
            row.insert("panko_half".into(), json!(h));
        }
        out.push(Value::Object(row));
    }
    Ok((out, small))
}

fn vstr<'a>(r: &'a Value, k: &str) -> &'a str {
    r.get(k).and_then(Value::as_str).unwrap_or("?")
}

fn tier_of(r: &Value) -> &str {
    if r.get("label").and_then(Value::as_str) == Some("emma") {
        return "emma";
    }
    r.get("lookalike_tier")
        .and_then(Value::as_str)
        .unwrap_or("other")
}

fn split_tier_table(md: &mut String, title: &str, rows: &[Value]) {
    let mut c: BTreeMap<(&str, &str), (usize, BTreeSet<&str>)> = BTreeMap::new();
    for r in rows {
        let e = c.entry((vstr(r, "split"), tier_of(r))).or_default();
        e.0 += 1;
        e.1.insert(vstr(r, "group"));
    }
    let _ = writeln!(
        md,
        "## {title}\n\n| split | tier | crops | groups |\n|---|---|---|---|"
    );
    for ((sp, t), (n, g)) in &c {
        let _ = writeln!(md, "| {sp} | {t} | {n} | {} |", g.len());
    }
    md.push('\n');
}

fn summary(v2: &[Value], a: &[Value], b: &[Value], small: usize, n_val: usize) -> String {
    let mut md = String::from("# Identity dataset v3\n\n");
    let _ = writeln!(
        md,
        "Dataset v2's crops unchanged + {} fooler crops ({small} fooler boxes under {MIN_CROP} px not cut; {n_val} fooler train groups held out as val).\n",
        a.len()
    );
    split_tier_table(&mut md, "dataset v2 part (unchanged)", v2);
    split_tier_table(
        &mut md,
        "fooler crops, crops.jsonl (arm A: no Panko in training)",
        a,
    );
    split_tier_table(
        &mut md,
        "fooler crops, crops_b.jsonl (arm B: half of Panko's posts in train)",
        b,
    );
    let mut c: BTreeMap<(&str, String, &str), usize> = BTreeMap::new();
    for r in a {
        let who = if vstr(r, "group") == PANKO {
            "Panko"
        } else {
            "other cats"
        };
        *c.entry((
            vstr(r, "split"),
            format!("{who}, {}", vstr(r, "origin")),
            tier_of(r),
        ))
        .or_default() += 1;
    }
    let _ = writeln!(
        md,
        "## fooler crops by origin (crops.jsonl)\n\n| split | origin | tier | crops |\n|---|---|---|---|"
    );
    for ((sp, o, t), n) in &c {
        let _ = writeln!(md, "| {sp} | {o} | {t} | {n} |");
    }
    let mut ph: BTreeMap<(&str, bool), (usize, BTreeSet<&str>)> = BTreeMap::new();
    for r in a.iter().filter(|r| vstr(r, "group") == PANKO) {
        let fool = r.get("fooler_score").and_then(Value::as_f64).unwrap_or(0.0) >= THRESHOLD;
        let e = ph.entry((vstr(r, "panko_half"), fool)).or_default();
        e.0 += 1;
        e.1.insert(vstr(r, "post_id"));
    }
    let _ = writeln!(
        md,
        "\n## Panko halves (by post)\n\n| half | id_v2b score >= {THRESHOLD} | crops | posts |\n|---|---|---|---|"
    );
    for ((h, f), (n, p)) in &ph {
        let _ = writeln!(md, "| {h} | {f} | {n} | {} |", p.len());
    }
    md
}

// ------------------------------------------------------------------ fooler_test report

pub struct Arm {
    pub name: String,
    pub models: PathBuf,
    pub scores: PathBuf,
    pub gif_dets: Option<PathBuf>,
}

/// arms file: name TAB models-dir TAB id_scores.jsonl [TAB detect output of the 17 GIFs, or -]
pub fn read_arms(root: &Path, path: &Path) -> Result<Vec<Arm>> {
    let t = std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut v = vec![];
    for l in t
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
    {
        let f: Vec<&str> = l.split('\t').map(str::trim).collect();
        if f.len() < 3 {
            bail!("{}: need name, models, scores: {l:?}", path.display());
        }
        v.push(Arm {
            name: f[0].to_owned(),
            models: data::resolve(root, f[1]),
            scores: data::resolve(root, f[2]),
            gif_dets: f
                .get(3)
                .filter(|s| !s.is_empty() && **s != "-")
                .map(|s| data::resolve(root, s)),
        });
    }
    Ok(v)
}

fn med(v: &[f64]) -> f64 {
    crate::util::quantile(v, 0.5).unwrap_or(f64::NAN)
}

fn frac(v: &[f64], t: f64) -> String {
    format!("{} / {}", v.iter().filter(|&&s| s >= t).count(), v.len())
}

pub fn report(crops: &Path, arms: &[Arm], out: &Path) -> Result<()> {
    let rows: Vec<Row> = data::read_jsonl(crops)?
        .into_iter()
        .filter(|r| get_str(r, "split") == Some("fooler_test"))
        .collect();
    let is_panko = |r: &Row| get_str(r, "group") == Some(PANKO);
    let mut md = format!(
        "# fooler_test ({} crops, {} of them Panko)\n\n\"called emma\" = score >= the model's own threshold (its spec.json). Panko held-out half = her posts that stay in fooler_test in both arms. Dilute calico photos = eye-tagged DC/DCT Openverse photos (all splits of the fooler_test groups). 17 GIFs = the frames of runs/infer/panko, detector + identity.\n\n",
        rows.len(),
        rows.iter().filter(|r| is_panko(r)).count()
    );
    md.push_str("| model | thr | Panko held-out half (median) | Panko all | other cats, photos | other cats, GIF frames | strong median | near median | other median | dilute calico photos: median, called | 17 GIFs: boxes called emma |\n|---|---|---|---|---|---|---|---|---|---|---|\n");
    let mut calico_md = String::from(
        "\n## Other calicos (coat tags C, CT, DC, DCT; Panko excluded)\n\n| model | origin | crops called Emma | source groups with a call |\n|---|---|---|---|\n",
    );
    let mut worst_md = String::new();
    for arm in arms {
        let spec = emmanet_rt::spec::Spec::load(&arm.models)?;
        let thr = spec.id.threshold;
        let sc: HashMap<String, f64> = data::read_jsonl(&arm.scores)?
            .iter()
            .filter_map(|r| Some((get_str(r, "path")?.to_owned(), get_f64(r, "score")?)))
            .collect();
        let mut scored: Vec<(&Row, f64)> = vec![];
        for r in &rows {
            let p = get_str(r, "path").unwrap_or("");
            let s = *sc
                .get(p)
                .with_context(|| format!("{}: no score for {p}", arm.scores.display()))?;
            scored.push((r, s));
        }
        let pick = |f: &dyn Fn(&Row) -> bool| -> Vec<f64> {
            scored.iter().filter(|(r, _)| f(r)).map(|x| x.1).collect()
        };
        let p_test = pick(&|r| is_panko(r) && get_str(r, "panko_half") == Some("test"));
        let p_all = pick(&|r| is_panko(r));
        let o_photo = pick(&|r| !is_panko(r) && get_str(r, "origin") == Some("photo"));
        let o_frame = pick(&|r| !is_panko(r) && get_str(r, "origin") == Some("gif_frame"));
        let tier_m = |t: &str| {
            med(&pick(&|r| {
                !is_panko(r) && get_str(r, "lookalike_tier").unwrap_or("other") == t
            }))
        };
        let dil = pick(&|r| {
            get_str(r, "origin") == Some("photo")
                && matches!(get_str(r, "coat_tag"), Some("DC" | "DCT"))
        });
        let gif = match &arm.gif_dets {
            None => "-".to_owned(),
            Some(p) => {
                let v: Vec<f64> = data::read_jsonl(p)?
                    .iter()
                    .flat_map(|r| {
                        r.get("dets")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default()
                    })
                    .filter(|d| d.get("cls").and_then(Value::as_str) == Some("cat"))
                    .filter_map(|d| d.get("emma_score").and_then(Value::as_f64))
                    .collect();
                frac(&v, thr)
            }
        };
        let _ = writeln!(
            md,
            "| {} | {thr:.3} | {} ({:.3}) | {} | {} | {} | {:.3} | {:.3} | {:.3} | {:.3}, {} | {gif} |",
            arm.name,
            frac(&p_test, thr),
            med(&p_test),
            frac(&p_all, thr),
            frac(&o_photo, thr),
            frac(&o_frame, thr),
            tier_m("strong"),
            tier_m("near"),
            tier_m("other"),
            med(&dil),
            frac(&dil, thr),
        );
        for origin in ["photo", "gif_frame"] {
            let mut groups = BTreeSet::new();
            let mut false_groups = BTreeSet::new();
            let mut crops = 0;
            let mut false_calls = 0;
            for &(r, score) in &scored {
                if is_panko(r)
                    || get_str(r, "origin") != Some(origin)
                    || !matches!(get_str(r, "coat_tag"), Some("C" | "CT" | "DC" | "DCT"))
                {
                    continue;
                }
                let group = get_str(r, "group").context("missing calico source group")?;
                groups.insert(group);
                crops += 1;
                if score >= thr {
                    false_groups.insert(group);
                    false_calls += 1;
                }
            }
            let _ = writeln!(
                calico_md,
                "| {} | {origin} | {false_calls} / {crops} | {} / {} |",
                arm.name,
                false_groups.len(),
                groups.len()
            );
        }
        // every fooler_test crop >= 0.6, highest first (the input of contact sheets)
        let mut w: Vec<&(&Row, f64)> = scored.iter().filter(|x| x.1 >= 0.6).collect();
        w.sort_by(|a, b| b.1.total_cmp(&a.1));
        let off: Vec<Value> = w
            .iter()
            .map(|(r, s)| {
                json!({"key": get_str(r, "path"), "frame": get_str(r, "src_path"), "xyxy": r.get("xyxy"),
                       "conf": r.get("conf"), "score": s, "group": get_str(r, "group"),
                       "origin": get_str(r, "origin"), "coat": get_str(r, "coat_tag"),
                       "panko": is_panko(r), "panko_half": get_str(r, "panko_half"),
                       "id_v2b": get_f64(r, "fooler_score")})
            })
            .collect();
        let op = out.with_file_name(format!("offenders_{}.jsonl", arm.name));
        write_jsonl(&op, off.iter())?;
        let _ = writeln!(
            worst_md,
            "\n### {} (thr {thr:.3}): the 10 highest non-Panko fooler_test crops\n\n| score | id_v2b | origin | coat tag | group |\n|---|---|---|---|---|",
            arm.name
        );
        for (r, s) in w.iter().filter(|x| !is_panko(x.0)).take(10) {
            let _ = writeln!(
                worst_md,
                "| {s:.3} | {:.3} | {} | {} | {} |",
                get_f64(r, "fooler_score").unwrap_or(f64::NAN),
                get_str(r, "origin").unwrap_or("?"),
                get_str(r, "coat_tag").unwrap_or("-"),
                get_str(r, "group").unwrap_or("?")
            );
        }
    }
    md.push_str(&calico_md);
    md.push_str(&worst_md);
    write_text(out, &md)?;
    println!("{md}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiers_by_rule() {
        let t = |c: &str, w: &str| json!({"coat": c, "white": w});
        assert_eq!(tier(Some(&t("DC", "H")), 0.1), "strong");
        assert_eq!(tier(Some(&t("DCT", "?")), 0.1), "strong");
        assert_eq!(tier(Some(&t("BW", "H")), 0.1), "strong");
        assert_eq!(tier(Some(&t("BW", "M")), 0.1), "near");
        assert_eq!(tier(Some(&t("C", "H")), 0.1), "near");
        assert_eq!(tier(Some(&t("DT", "L")), 0.1), "near");
        assert_eq!(tier(Some(&t("O", "L")), 0.1), "other");
        assert_eq!(tier(Some(&t("O", "L")), 0.6), "strong");
        assert_eq!(tier(None, 0.59), "other");
        assert_eq!(tier(None, 0.61), "strong");
    }

    #[test]
    fn held_out_fraction() {
        assert_eq!((0..100).filter(|&i| held_out(i, 0.15)).count(), 15);
        assert!(!held_out(0, 0.15));
        assert_eq!((0..7).filter(|&i| held_out(i, 0.15)).count(), 1);
    }
}
