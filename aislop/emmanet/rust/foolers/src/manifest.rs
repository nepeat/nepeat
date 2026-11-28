//! Candidates -> scored boxes -> manifest (labels.py schema) + split proposal + statistics.

use crate::util::{
    Row, get_f64, get_str, hash64, quantile, read_jsonl_or_empty, write_jsonl, write_text, xyxy,
};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fmt::Write as _,
    path::{Path, PathBuf},
};

pub const THRESHOLD: f64 = 0.8195;

fn items(files: &[PathBuf]) -> Result<Vec<Row>> {
    let mut v = vec![];
    for f in files {
        v.extend(read_jsonl_or_empty(f)?);
    }
    Ok(v)
}

/// One row per detected cat box, joined with its item: the input of sheets, variants, manifest.
pub fn boxes(item_files: &[PathBuf], dets: &Path, out: &Path) -> Result<()> {
    let it: HashMap<String, Row> = items(item_files)?
        .into_iter()
        .filter_map(|r| get_str(&r, "id").map(|id| (id.to_owned(), r.clone())))
        .collect();
    let mut rows = vec![];
    for d in read_jsonl_or_empty(dets)? {
        let Some(id) = get_str(&d, "id") else {
            continue;
        };
        let Some(item) = it.get(id) else { continue };
        let ds = d
            .get("dets")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let cats: Vec<&Value> = ds
            .iter()
            .filter(|x| x.get("cls").and_then(Value::as_str) == Some("cat"))
            .collect();
        let n_animals = ds.len() - cats.len();
        for (k, c) in cats.iter().enumerate() {
            let Some(b) = xyxy(c.get("xyxy")) else {
                continue;
            };
            let mut o = Row::new();
            o.insert("key".into(), json!(format!("{id}#{k}")));
            o.insert("id".into(), json!(id));
            o.insert("frame".into(), json!(get_str(&d, "path")));
            o.insert("xyxy".into(), json!(b));
            o.insert("conf".into(), c.get("conf").cloned().unwrap_or(Value::Null));
            o.insert(
                "score".into(),
                c.get("emma_score").cloned().unwrap_or(Value::Null),
            );
            o.insert("n_cats".into(), json!(cats.len()));
            o.insert("n_animals".into(), json!(n_animals));
            o.insert(
                "short_side".into(),
                json!(((b[2] - b[0]).min(b[3] - b[1]) * 10.0).round() / 10.0),
            );
            for k in [
                "source", "group", "cat_name", "queries", "kind", "licence", "creator",
            ] {
                o.insert(k.into(), item.get(k).cloned().unwrap_or(Value::Null));
            }
            rows.push(Value::Object(o));
        }
    }
    rows.sort_by(|a, b| {
        let s = |v: &Value| v.get("score").and_then(Value::as_f64).unwrap_or(0.0);
        s(b).total_cmp(&s(a))
    });
    let n = write_jsonl(out, rows.iter())?;
    eprintln!("[foolers] {n} cat boxes -> {}", out.display());
    Ok(())
}

#[derive(Clone, Debug, Default)]
pub struct Tag {
    pub coat: String,
    pub hair: String,
    pub white: String,
    pub view: String,
    pub note: String,
}

/// Tags by eye: key TAB coat TAB hair TAB white TAB view [TAB note]; '#' lines are comments.
/// coat: DC dilute calico, DCT dilute calico with tabby patches, DT dilute tortie/torbie (little
/// white), C calico, CT calico with tabby patches, T tortie, BW cream/grey/blue bicolour with
/// white, W all/mostly white, O other coat, U unclear, X not a real cat (drop).
/// hair: L long / S short / ?; white: M mostly (>~60 %) / H about half / L little / ?;
/// view: F face to camera / S side or body / B from behind / ? .
pub fn read_tags(path: &Path) -> Result<HashMap<String, Tag>> {
    let mut m = HashMap::new();
    if !path.exists() {
        return Ok(m);
    }
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    for line in text.lines() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let f: Vec<&str> = line.split('\t').collect();
        let g = |i: usize| f.get(i).map_or_else(String::new, |s| s.trim().to_owned());
        m.insert(
            g(0),
            Tag {
                coat: g(1),
                hair: g(2),
                white: g(3),
                view: g(4),
                note: g(5),
            },
        );
    }
    Ok(m)
}

pub fn coat_text(code: &str) -> &'static str {
    match code {
        "DC" => "dilute calico",
        "DCT" => "dilute calico (tabby patches)",
        "DT" => "dilute tortie",
        "C" => "calico",
        "CT" => "calico (tabby patches)",
        "T" => "tortie",
        "BW" => "cream/grey bicolour and white",
        "W" => "white",
        "O" => "other",
        "X" => "not a real cat",
        _ => "unclear",
    }
}

/// Coat family used in the tables.
pub fn family(code: &str) -> &'static str {
    match code {
        "DC" | "DCT" | "DT" => "dilute calico/tortie",
        "C" | "CT" | "T" => "calico/tortie",
        "BW" | "W" => "light bicolour/white",
        "O" => "other",
        "X" => "not a cat",
        _ => "unclear",
    }
}

pub struct Opts<'a> {
    pub item_files: &'a [PathBuf],
    pub boxes: &'a Path,
    pub tags: &'a Path,
    pub out: &'a Path,
    pub splits: &'a Path,
    pub stats: &'a Path,
    pub v2: Option<&'a Path>,
    pub variants: Option<&'a Path>,
}

/// Tenor group corrections from the tags by eye, per post (all frames of a post move together):
/// a note "same:<name>" on any frame puts the post into `tenor:cat:<name>`; a named post whose
/// frames were all tagged and none is a dilute calico/tortie is another cat (`tenor:post:<id>`).
fn post_groups(
    items: &[Row],
    by_img: &BTreeMap<String, Vec<&Row>>,
    tags: &HashMap<String, Tag>,
) -> HashMap<String, String> {
    let mut frames: BTreeMap<String, Vec<&Row>> = BTreeMap::new();
    for it in items {
        if let Some(p) = get_str(it, "post_id") {
            frames.entry(p.to_owned()).or_default().push(it);
        }
    }
    let mut out = HashMap::new();
    for (post, its) in &frames {
        let group = its.first().and_then(|i| get_str(i, "group")).unwrap_or("");
        let ts: Vec<&Tag> = its
            .iter()
            .filter_map(|i| get_str(i, "id"))
            .flat_map(|id| by_img.get(id).cloned().unwrap_or_default())
            .filter_map(|b| tags.get(get_str(b, "key").unwrap_or("")))
            .collect();
        if let Some(name) = ts.iter().find_map(|t| {
            t.note
                .split_whitespace()
                .find_map(|w| w.strip_prefix("same:"))
        }) {
            out.insert(post.clone(), format!("tenor:cat:{name}"));
        } else if group.starts_with("tenor:cat:")
            && !ts.is_empty()
            && !ts
                .iter()
                .any(|t| matches!(t.coat.as_str(), "DC" | "DCT" | "DT"))
        {
            out.insert(post.clone(), format!("tenor:post:{post}"));
        }
    }
    out
}

fn group_source(item: &Row) -> String {
    let src = get_str(item, "source").unwrap_or("?");
    let g = get_str(item, "group").unwrap_or("");
    if let Some(n) = g.strip_prefix("tenor:cat:") {
        format!("tenor: {n}")
    } else if src == "public/tenor" {
        "tenor: other posts".into()
    } else {
        src.trim_start_matches("public/").to_owned()
    }
}

fn dist_row(label: &str, v: &[f64]) -> String {
    let q = |p| quantile(v, p).map_or_else(|| "-".into(), |x| format!("{x:.3}"));
    let c = |t: f64| v.iter().filter(|&&s| s >= t).count();
    format!(
        "| {label} | {} | {} | {} | {} | {} ({:.0} %) | {} ({:.0} %) |\n",
        v.len(),
        q(0.5),
        q(0.9),
        q(1.0),
        c(0.6),
        100.0 * c(0.6) as f64 / v.len().max(1) as f64,
        c(THRESHOLD),
        100.0 * c(THRESHOLD) as f64 / v.len().max(1) as f64
    )
}

const DIST_HEAD: &str =
    "| group | boxes | median | p90 | max | >= 0.6 | >= 0.82 |\n|---|---|---|---|---|---|---|\n";

pub fn run(o: &Opts) -> Result<()> {
    let all_items = items(o.item_files)?;
    let boxes = read_jsonl_or_empty(o.boxes)?;
    let tags = read_tags(o.tags)?;
    let mut by_img: BTreeMap<String, Vec<&Row>> = BTreeMap::new();
    for b in &boxes {
        if let Some(id) = get_str(b, "id") {
            by_img.entry(id.to_owned()).or_default().push(b);
        }
    }
    let item_by_id: HashMap<&str, &Row> = all_items
        .iter()
        .filter_map(|r| get_str(r, "id").map(|i| (i, r)))
        .collect();
    let post_group = post_groups(&all_items, &by_img, &tags);

    // ---- records
    let mut recs: Vec<(String, Row)> = vec![]; // (group, record)
    let mut seen_sha: HashSet<String> = HashSet::new();
    let (mut dup, mut dropped_x) = (0, 0);
    for (id, bs) in &by_img {
        let Some(item) = item_by_id.get(id.as_str()) else {
            continue;
        };
        if let Some(s) = get_str(item, "sha1")
            && !seen_sha.insert(s.to_owned())
        {
            dup += 1;
            continue;
        }
        let kept: Vec<&&Row> = bs
            .iter()
            .filter(|b| {
                tags.get(get_str(b, "key").unwrap_or(""))
                    .is_none_or(|t| t.coat != "X")
            })
            .collect();
        if kept.is_empty() {
            dropped_x += 1;
            continue;
        }
        let scores: Vec<f64> = kept
            .iter()
            .map(|b| get_f64(b, "score").unwrap_or(0.0))
            .collect();
        let max = scores.iter().copied().fold(0.0, f64::max);
        let btags: Vec<Value> = kept
            .iter()
            .map(|b| {
                tags.get(get_str(b, "key").unwrap_or("")).map_or(Value::Null, |t| {
                    json!({"coat": t.coat, "coat_text": coat_text(&t.coat), "hair": t.hair, "white": t.white, "view": t.view, "note": t.note})
                })
            })
            .collect();
        let top = kept
            .iter()
            .zip(&scores)
            .max_by(|a, b| a.1.total_cmp(b.1))
            .and_then(|(b, _)| tags.get(get_str(b, "key").unwrap_or("")));
        let group = get_str(item, "post_id")
            .and_then(|p| post_group.get(p).cloned())
            .unwrap_or_else(|| get_str(item, "group").unwrap_or(id).to_owned());
        let mut meta = Row::new();
        for k in [
            "licence",
            "licence_version",
            "licence_url",
            "licence_note",
            "creator",
            "creator_url",
            "source_url",
            "media_url",
            "attribution",
            "title",
            "queries",
            "cat_name",
            "post_id",
            "tags",
            "provider",
        ] {
            if let Some(v) = item.get(k).filter(|v| !v.is_null()) {
                meta.insert(k.into(), v.clone());
            }
        }
        meta.insert("emma_score".into(), json!(max));
        meta.insert("box_scores".into(), json!(scores));
        meta.insert("fooler".into(), json!(max >= THRESHOLD));
        meta.insert("coat_tag".into(), json!(top.map(|t| t.coat.clone())));
        meta.insert("hair_tag".into(), json!(top.map(|t| t.hair.clone())));
        meta.insert("box_tags".into(), Value::Array(btags));
        meta.insert(
            "tag_source".into(),
            json!(if top.is_some() {
                "eye"
            } else {
                "none (score only)"
            }),
        );
        meta.insert("n_cats".into(), json!(kept.len()));
        meta.insert(
            "one_cat".into(),
            json!(kept.len() == 1 && get_f64(bs[0], "n_animals").unwrap_or(0.0) == 0.0),
        );
        meta.insert(
            "models".into(),
            json!({"det": "det_v2.onnx", "id": "id_v2b.onnx", "threshold": THRESHOLD}),
        );
        let mut r = Row::new();
        r.insert("path".into(), json!(get_str(bs[0], "frame")));
        r.insert("source".into(), json!(get_str(item, "source")));
        r.insert("label".into(), json!("cat"));
        r.insert(
            "kind".into(),
            json!(get_str(item, "kind").unwrap_or("image")),
        );
        if let Some(p) = item.get("parent") {
            r.insert("parent".into(), p.clone());
            r.insert("t".into(), item.get("t").cloned().unwrap_or(Value::Null));
        }
        // every cat box the detector found (animal-class boxes are not kept: the cat boxes are
        // what this set is for; box_source auto says they come from det_v2 at conf 0.35)
        let bx: Vec<Value> = kept
            .iter()
            .map(|b| json!({"xyxy": b.get("xyxy"), "label": "cat", "conf": b.get("conf")}))
            .collect();
        r.insert("boxes".into(), Value::Array(bx));
        r.insert("box_source".into(), json!("auto"));
        r.insert("group".into(), json!(group));
        if let Some(s) = item.get("sha1").filter(|v| !v.is_null()) {
            r.insert("sha1".into(), s.clone());
        }
        if let Some(t) = top.filter(|t| !t.coat.is_empty() && t.coat != "U") {
            r.insert("coat".into(), json!(coat_text(&t.coat)));
        }
        r.insert("lookalike".into(), json!(true));
        r.insert("meta".into(), Value::Object(meta));
        recs.push((group, r));
    }

    // ---- split proposal by group: Panko -> fooler_test; the rest alternate inside strata
    let mut groups: BTreeMap<String, (bool, bool, bool)> = BTreeMap::new(); // named, eye-dilute, fooler
    for (g, r) in &recs {
        let meta = r.get("meta").and_then(Value::as_object);
        let fool = meta
            .and_then(|m| m.get("fooler"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let dil = meta
            .and_then(|m| m.get("box_tags"))
            .and_then(Value::as_array)
            .is_some_and(|a| {
                a.iter().any(|t| {
                    matches!(
                        t.get("coat").and_then(Value::as_str),
                        Some("DC" | "DCT" | "DT")
                    )
                })
            });
        let e = groups.entry(g.clone()).or_default();
        e.0 = g.starts_with("tenor:cat:");
        e.1 |= dil;
        e.2 |= fool;
    }
    let mut strata: BTreeMap<(bool, bool, bool), Vec<&String>> = BTreeMap::new();
    for (g, k) in &groups {
        if g != "tenor:cat:panko" {
            strata.entry(*k).or_default().push(g);
        }
    }
    let mut split: BTreeMap<String, &'static str> = BTreeMap::new();
    split.insert("tenor:cat:panko".into(), "fooler_test");
    for gs in strata.values_mut() {
        gs.sort_by_key(|g| hash64(&format!("foolers-split-v1:{g}")));
        for (i, g) in gs.iter().enumerate() {
            split.insert(
                (*g).clone(),
                if i % 2 == 0 { "fooler_test" } else { "train" },
            );
        }
    }
    for (g, r) in &mut recs {
        if let Some(Value::Object(m)) = r.get_mut("meta") {
            m.insert(
                "proposed_split".into(),
                json!(split.get(g.as_str()).copied().unwrap_or("train")),
            );
        }
    }
    let rows: Vec<Value> = recs.iter().map(|(_, r)| Value::Object(r.clone())).collect();
    let n = write_jsonl(o.out, rows.iter())?;
    let split_json = json!({
        "rule": "by group (never by image): Panko (tenor:cat:panko) -> fooler_test; every other group is sorted by sha1('foolers-split-v1:'+group) inside its stratum (named cat?, eye-tagged dilute calico/tortie?, has a box >= 0.8195?) and assigned alternately fooler_test / train, starting with fooler_test",
        "groups": split,
    });
    write_text(
        o.splits,
        &serde_json::to_string_pretty(&split_json).context("split json")?,
    )?;
    eprintln!(
        "[foolers] manifest: {n} records ({dup} duplicate files, {dropped_x} images whose boxes were all tagged not-a-cat) -> {}",
        o.out.display()
    );

    // ---- statistics
    let mut md = String::new();
    let _ = writeln!(md, "## Per source\n");
    let _ = writeln!(
        md,
        "| source | fetched | downloaded | images with a cat | one-cat images | cat boxes | images >= 0.6 | images >= 0.82 | boxes >= 0.6 | boxes >= 0.82 |\n|---|---|---|---|---|---|---|---|---|---|"
    );
    #[derive(Default)]
    struct S {
        fetched: usize,
        ok: usize,
        cat: usize,
        one: usize,
        boxes: usize,
        i6: usize,
        i8: usize,
        b6: usize,
        b8: usize,
    }
    let mut per: BTreeMap<String, S> = BTreeMap::new();
    let mut perq: BTreeMap<String, (usize, usize, usize, usize, usize)> = BTreeMap::new();
    for it in &all_items {
        let mut it2 = (*it).clone();
        if let Some(g) = get_str(it, "post_id").and_then(|p| post_group.get(p)) {
            it2.insert("group".into(), json!(g));
        }
        let src = group_source(&it2);
        let s = per.entry(src).or_default();
        s.fetched += 1;
        let ok = get_str(it, "status") == Some("ok");
        s.ok += usize::from(ok);
        let id = get_str(it, "id").unwrap_or("");
        let bs = by_img.get(id).cloned().unwrap_or_default();
        let bs: Vec<&Row> = bs
            .into_iter()
            .filter(|b| {
                tags.get(get_str(b, "key").unwrap_or(""))
                    .is_none_or(|t| t.coat != "X")
            })
            .collect();
        let sc: Vec<f64> = bs
            .iter()
            .map(|b| get_f64(b, "score").unwrap_or(0.0))
            .collect();
        let max = sc.iter().copied().fold(0.0, f64::max);
        let has = !bs.is_empty();
        s.cat += usize::from(has);
        s.one += usize::from(bs.len() == 1);
        s.boxes += bs.len();
        s.i6 += usize::from(has && max >= 0.6);
        s.i8 += usize::from(has && max >= THRESHOLD);
        s.b6 += sc.iter().filter(|&&x| x >= 0.6).count();
        s.b8 += sc.iter().filter(|&&x| x >= THRESHOLD).count();
        let dil = bs.iter().any(|b| {
            tags.get(get_str(b, "key").unwrap_or(""))
                .is_some_and(|t| matches!(t.coat.as_str(), "DC" | "DCT" | "DT"))
        });
        let prov = if get_str(it, "source") == Some("public/tenor") {
            "tenor"
        } else {
            "openverse"
        };
        for q in it
            .get("queries")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
        {
            let e = perq.entry(format!("{prov}: {q}")).or_default();
            e.0 += usize::from(ok);
            e.1 += usize::from(has);
            e.2 += usize::from(has && max >= 0.6);
            e.3 += usize::from(has && max >= THRESHOLD);
            e.4 += usize::from(dil);
        }
    }
    for (k, s) in &per {
        let _ = writeln!(
            md,
            "| {k} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
            s.fetched, s.ok, s.cat, s.one, s.boxes, s.i6, s.i8, s.b6, s.b8
        );
    }
    let _ = writeln!(
        md,
        "\nTenor rows are frames (4 per post). \"fetched\" counts every search result kept as an item (Openverse: including skipped Wikimedia/illustration results).\n"
    );
    let _ = writeln!(
        md,
        "## Per query (an image counts under every query that returned it)\n\n| query | images | with a cat | >= 0.6 | >= 0.82 | eye-tagged dilute calico/tortie |\n|---|---|---|---|---|---|"
    );
    for (q, e) in &perq {
        let _ = writeln!(
            md,
            "| {q} | {} | {} | {} | {} | {} |",
            e.0, e.1, e.2, e.3, e.4
        );
    }

    // tagged boxes: candidates and (optionally) v2 crops
    struct T<'a> {
        score: f64,
        tag: &'a Tag,
        origin: &'static str,
        short: f64,
    }
    let mut tagged: Vec<T> = vec![];
    for b in &boxes {
        if let Some(t) = tags.get(get_str(b, "key").unwrap_or("")) {
            let item = get_str(b, "id").and_then(|i| item_by_id.get(i));
            let group = item
                .and_then(|it| get_str(it, "post_id"))
                .and_then(|p| post_group.get(p).map(String::as_str))
                .or_else(|| item.and_then(|it| get_str(it, "group")))
                .unwrap_or("");
            let origin = if group == "tenor:cat:panko" {
                "tenor GIF frame: Panko"
            } else if get_str(b, "source") == Some("public/tenor") {
                "tenor GIF frame: other cats"
            } else {
                "openverse photo"
            };
            tagged.push(T {
                score: get_f64(b, "score").unwrap_or(0.0),
                tag: t,
                origin,
                short: get_f64(b, "short_side").unwrap_or(0.0),
            });
        }
    }
    let v2rows = match o.v2 {
        Some(p) => read_jsonl_or_empty(p)?,
        None => vec![],
    };
    for r in &v2rows {
        if let Some(t) = tags.get(get_str(r, "key").unwrap_or("")) {
            tagged.push(T {
                score: get_f64(r, "score").unwrap_or(0.0),
                tag: t,
                origin: "dataset v2 crop",
                short: get_f64(r, "short_side").unwrap_or(0.0),
            });
        }
    }
    let _ = writeln!(
        md,
        "\n## Score by eye-tagged coat ({} boxes tagged by eye)\n",
        tagged.len()
    );
    for origin in [
        "openverse photo",
        "tenor GIF frame: Panko",
        "tenor GIF frame: other cats",
        "dataset v2 crop",
    ] {
        let sub: Vec<&T> = tagged.iter().filter(|t| t.origin == origin).collect();
        if sub.is_empty() {
            continue;
        }
        let _ = write!(md, "### {origin} ({} tagged)\n\n{DIST_HEAD}", sub.len());
        let mut fam: BTreeMap<&str, Vec<f64>> = BTreeMap::new();
        let mut code: BTreeMap<String, Vec<f64>> = BTreeMap::new();
        for t in &sub {
            fam.entry(family(&t.tag.coat)).or_default().push(t.score);
            code.entry(format!("{} ({})", coat_text(&t.tag.coat), t.tag.coat))
                .or_default()
                .push(t.score);
        }
        for (k, v) in &fam {
            md.push_str(&dist_row(&format!("**{k}**"), v));
        }
        for (k, v) in &code {
            md.push_str(&dist_row(k, v));
        }
        md.push('\n');
    }
    // factor table
    let real: Vec<&T> = tagged
        .iter()
        .filter(|t| !matches!(t.tag.coat.as_str(), "X" | "U" | ""))
        .collect();
    let _ = writeln!(
        md,
        "## Factors (real cats tagged by eye; all origins pooled, then per origin)\n"
    );
    let factor = |name: &str, t: &T| -> String {
        match name {
            "coat family" => family(&t.tag.coat).to_owned(),
            "tabby patches (DCT/CT)" => {
                if matches!(t.tag.coat.as_str(), "DCT" | "CT") {
                    "yes".into()
                } else {
                    "no".into()
                }
            }
            "hair" => t.tag.hair.clone(),
            "white" => t.tag.white.clone(),
            "view" => t.tag.view.clone(),
            "origin" => t.origin.to_owned(),
            _ => (if t.short < 128.0 {
                "< 128 px"
            } else if t.short < 256.0 {
                "128-255 px"
            } else {
                ">= 256 px"
            })
            .to_owned(),
        }
    };
    let factors = [
        "coat family",
        "tabby patches (DCT/CT)",
        "hair",
        "white",
        "view",
        "origin",
        "box short side",
    ];
    for subset in [
        "all tagged real cats",
        "dilute calico/tortie only",
        "dilute calico/tortie, Panko excluded",
    ] {
        let _ = writeln!(md, "### {subset}\n");
        for name in factors {
            let mut m: BTreeMap<String, Vec<f64>> = BTreeMap::new();
            let keep = |t: &&&T| match subset {
                "all tagged real cats" => true,
                "dilute calico/tortie only" => family(&t.tag.coat) == "dilute calico/tortie",
                _ => {
                    family(&t.tag.coat) == "dilute calico/tortie"
                        && t.origin != "tenor GIF frame: Panko"
                }
            };
            for t in real.iter().filter(keep) {
                m.entry(factor(name, t)).or_default().push(t.score);
            }
            md.push_str(&DIST_HEAD.replace("group", name));
            for (k, v) in &m {
                md.push_str(&dist_row(k, v));
            }
            md.push('\n');
        }
    }
    if let Some(vp) = o.variants {
        let vr = read_jsonl_or_empty(vp)?;
        let _ = writeln!(
            md,
            "## Resolution / compression variants ({} boxes)\n\nSame identity crop, scored as is (orig), shrunk to a 96 / 64 px long side, enlarged 2x (bicubic), or re-encoded as JPEG quality 30 / 10.\n",
            vr.len()
        );
        let mut sets: Vec<String> = vr
            .iter()
            .filter_map(|r| get_str(r, "set").map(str::to_owned))
            .collect();
        sets.sort();
        sets.dedup();
        for set in sets {
            let rows: Vec<&Row> = vr
                .iter()
                .filter(|r| get_str(r, "set") == Some(set.as_str()))
                .collect();
            let _ = writeln!(
                md,
                "### {set} ({} boxes)\n\n| variant | mean score | mean change vs orig | boxes >= 0.82 | crossed up | crossed down |\n|---|---|---|---|---|---|",
                rows.len()
            );
            for v in crate::score::VARIANTS {
                let pairs: Vec<(f64, f64)> = rows
                    .iter()
                    .filter_map(|r| Some((get_f64(r, "orig")?, get_f64(r, v)?)))
                    .collect();
                let n = pairs.len().max(1) as f64;
                let mean = pairs.iter().map(|p| p.1).sum::<f64>() / n;
                let delta = pairs.iter().map(|p| p.1 - p.0).sum::<f64>() / n;
                let hi = pairs.iter().filter(|p| p.1 >= THRESHOLD).count();
                let up = pairs
                    .iter()
                    .filter(|p| p.0 < THRESHOLD && p.1 >= THRESHOLD)
                    .count();
                let down = pairs
                    .iter()
                    .filter(|p| p.0 >= THRESHOLD && p.1 < THRESHOLD)
                    .count();
                let _ = writeln!(
                    md,
                    "| {v} | {mean:.3} | {delta:+.3} | {hi} | {up} | {down} |"
                );
            }
            md.push('\n');
        }
    }
    write_text(o.stats, &md)?;
    println!("{md}");
    Ok(())
}
