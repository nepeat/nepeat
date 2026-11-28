//! Tenor public GIF search: the search page (tenor.com/search/<q>-gifs, allowed by its
//! robots.txt) embeds its first ~50 results as JSON in `<script id="store-cache">`; no API key.
//! Each post's MP4 rendition is downloaded and `frames` evenly spaced stills are extracted
//! with ffmpeg. Tenor posts carry no open licence: they are recorded as "unknown" and stay
//! local research data.
//!
//! Query syntax: "dilute calico" (any cat), or "panko=panko cat" (a named internet cat: posts
//! whose tags, title or URL mention the name form the group `tenor:cat:panko`).

use crate::{
    http::{Client, parallel},
    util::{Row, get_str, rel, safe_id, sha1_hex, slug, write_jsonl},
};
use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Command,
};

const MEDIA_LIMIT: u64 = 40 << 20;

fn store_cache(html: &str) -> Result<Value> {
    let start = html
        .find("<script id=\"store-cache\"")
        .context("no store-cache script in the page")?;
    let body_at = html[start..].find('>').context("unterminated script tag")? + start + 1;
    let end = html[body_at..].find("</script>").context("no </script>")? + body_at;
    serde_json::from_str(&html[body_at..end]).context("parsing store-cache JSON")
}

/// Every post object of the page's search results.
fn posts(cache: &Value) -> Vec<Row> {
    let mut out = vec![];
    for section in ["universal", "gifs"] {
        if let Some(s) = cache
            .get(section)
            .and_then(|v| v.get("search"))
            .and_then(Value::as_object)
        {
            for v in s.values() {
                if let Some(rs) = v.get("results").and_then(Value::as_array) {
                    out.extend(rs.iter().filter_map(Value::as_object).cloned());
                }
            }
        }
    }
    out
}

fn mentions(p: &Row, name: &str) -> bool {
    let name = name.to_lowercase();
    let mut hay = String::new();
    for k in ["long_title", "h1_title", "title", "itemurl"] {
        hay.push_str(&get_str(p, k).unwrap_or("").to_lowercase());
        hay.push(' ');
    }
    if let Some(a) = p.get("tags").and_then(Value::as_array) {
        for t in a.iter().filter_map(Value::as_str) {
            hay.push_str(&t.to_lowercase());
            hay.push(' ');
        }
    }
    hay.contains(&name)
}

fn media(p: &Row) -> Option<(String, Value)> {
    let mf = p.get("media_formats")?;
    for k in ["mp4", "tinymp4"] {
        if let Some(u) = mf.get(k).and_then(|m| m.get("url")).and_then(Value::as_str) {
            let dims = mf
                .get(k)
                .and_then(|m| m.get("dims"))
                .cloned()
                .unwrap_or(Value::Null);
            return Some((u.to_owned(), dims));
        }
    }
    None
}

fn duration(mp4: &Path) -> Result<f64> {
    let o = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
        ])
        .arg(mp4)
        .output()
        .context("running ffprobe")?;
    if !o.status.success() {
        bail!(
            "ffprobe {}: {}",
            mp4.display(),
            String::from_utf8_lossy(&o.stderr).trim()
        );
    }
    String::from_utf8_lossy(&o.stdout)
        .trim()
        .parse::<f64>()
        .with_context(|| format!("ffprobe {}: no duration", mp4.display()))
}

/// `n` stills at (k + 0.5) / n of the clip; existing frames are kept.
fn extract(mp4: &Path, frames_dir: &Path, stem: &str, n: usize) -> Result<Vec<(PathBuf, f64)>> {
    let d = duration(mp4).unwrap_or(1.0).max(0.0);
    // still images posted as one-frame clips: one frame, no seek
    let n = if d < 0.2 { 1 } else { n };
    std::fs::create_dir_all(frames_dir)
        .with_context(|| format!("creating {}", frames_dir.display()))?;
    let mut out = vec![];
    for k in 0..n {
        let t = if n == 1 && d < 0.2 {
            0.0
        } else {
            d * (k as f64 + 0.5) / n as f64
        };
        let dst = frames_dir.join(format!("{stem}_{k}.jpg"));
        if !dst.exists() {
            // the container can claim more time than the stream has frames: a seek past the
            // last frame writes nothing; then keep the frames so far (or take frame 0)
            let mut ok = ffmpeg_frame(mp4, t, &dst)?;
            if !ok && k == 0 {
                ok = ffmpeg_frame(mp4, 0.0, &dst)?;
            }
            if !ok {
                if out.is_empty() {
                    bail!("ffmpeg {}: no frame could be extracted", mp4.display());
                }
                break;
            }
        }
        out.push((dst, (t * 1000.0).round() / 1000.0));
    }
    Ok(out)
}

pub struct Opts<'a> {
    pub root: &'a Path,
    pub out: &'a Path,
    pub queries: &'a [String],
    pub frames: usize,
    pub workers: usize,
}

struct Post {
    row: Row,
    queries: Vec<String>,
    group: String,
    name: Option<String>,
}

pub fn run(c: &Client, o: &Opts) -> Result<()> {
    let mut list: Vec<Post> = vec![];
    let mut by_id: HashMap<String, usize> = HashMap::new();
    let mut qstats = vec![];
    for q in o.queries {
        let (name, text) = match q.split_once('=') {
            Some((n, t)) => (Some(n.trim().to_lowercase()), t.trim().to_owned()),
            None => (None, q.trim().to_owned()),
        };
        let s = slug(&text);
        let cache = o.out.join("search").join(format!("{s}.html"));
        let html = match std::fs::read_to_string(&cache) {
            Ok(h) => h,
            Err(_) => {
                let url = format!("https://tenor.com/search/{s}-gifs");
                let b = match c.get(&url, 16 << 20) {
                    Ok(b) => b,
                    Err(e) => {
                        eprintln!("[tenor] {q:?}: {e:#}");
                        continue;
                    }
                };
                if let Some(d) = cache.parent() {
                    std::fs::create_dir_all(d)
                        .with_context(|| format!("creating {}", d.display()))?;
                }
                std::fs::write(&cache, &b)
                    .with_context(|| format!("writing {}", cache.display()))?;
                String::from_utf8_lossy(&b).into_owned()
            }
        };
        let ps = match store_cache(&html) {
            Ok(v) => posts(&v),
            Err(e) => {
                eprintln!("[tenor] {q:?}: {e:#}");
                continue;
            }
        };
        let (mut new, mut named) = (0, 0);
        for p in &ps {
            let Some(id) = get_str(p, "id").map(str::to_owned) else {
                continue;
            };
            let is_named = name.as_deref().is_some_and(|n| mentions(p, n));
            named += usize::from(is_named);
            let named_group = name
                .as_ref()
                .filter(|_| is_named)
                .map(|n| format!("tenor:cat:{n}"));
            if let Some(&i) = by_id.get(&id) {
                let e = &mut list[i];
                if !e.queries.contains(q) {
                    e.queries.push(q.clone());
                }
                if let Some(g) = named_group
                    && e.name.is_none()
                {
                    e.group = g;
                    e.name.clone_from(&name);
                }
                continue;
            }
            new += 1;
            let user = p
                .get("user")
                .and_then(|u| u.get("username"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let group = named_group.unwrap_or_else(|| {
                if user.is_empty() {
                    format!("tenor:post:{id}")
                } else {
                    format!("tenor:user:{user}")
                }
            });
            by_id.insert(id, list.len());
            list.push(Post {
                row: p.clone(),
                queries: vec![q.clone()],
                group,
                name: name.clone().filter(|_| is_named),
            });
        }
        eprintln!(
            "[tenor] {q:?}: {} posts, {new} new, {named} mention the name",
            ps.len()
        );
        qstats.push(json!({"query": q, "posts": ps.len(), "new": new, "named": named}));
    }
    write_jsonl(&o.out.join("search_stats.jsonl"), qstats.iter())?;

    let media_dir = o.out.join("media");
    let frames_dir = o.out.join("frames");
    let res = parallel(&list, o.workers, |p| -> Result<Vec<(PathBuf, f64)>> {
        let id = safe_id(get_str(&p.row, "id").unwrap_or(""));
        let (url, _) = media(&p.row).context("no mp4 rendition")?;
        let mp4 = media_dir.join(format!("{id}.mp4"));
        c.download(&url, &mp4, MEDIA_LIMIT)?;
        extract(&mp4, &frames_dir, &id, o.frames)
    });
    let mut rows = vec![];
    let (mut ok, mut bad) = (0, 0);
    for (p, r) in list.iter().zip(res) {
        let id = safe_id(get_str(&p.row, "id").unwrap_or(""));
        let (url, dims) = media(&p.row).unwrap_or_default();
        let user = p.row.get("user");
        let base = |k: usize, path: String, t: Value, status: String| {
            json!({
                "id": format!("tn_{id}_{k}"),
                "path": path,
                "source": "public/tenor",
                "kind": "frame",
                "parent": rel(o.root, &media_dir.join(format!("{id}.mp4"))),
                "t": t,
                "group": p.group,
                "cat_name": p.name,
                "post_id": id,
                "queries": p.queries,
                "title": p.row.get("long_title").cloned().unwrap_or(Value::Null),
                "content_description": p.row.get("content_description").cloned().unwrap_or(Value::Null),
                "tags": p.row.get("tags").cloned().unwrap_or(Value::Null),
                "creator": user.and_then(|u| u.get("username")).cloned().unwrap_or(Value::Null),
                "creator_url": user.and_then(|u| u.get("url")).cloned().unwrap_or(Value::Null),
                "source_url": p.row.get("itemurl").cloned().unwrap_or(Value::Null),
                "media_url": url,
                "media_dims": dims,
                "licence": "unknown",
                "licence_note": "Tenor post: no open licence; rights stay with the uploader; local research use only",
                "status": status,
            })
        };
        match r {
            Some(Ok(frames)) => {
                ok += 1;
                for (k, (f, t)) in frames.into_iter().enumerate() {
                    let sha = std::fs::read(&f).map(|b| sha1_hex(&b)).ok();
                    let mut v = base(k, rel(o.root, &f), json!(t), "ok".into());
                    if let Some(m) = v.as_object_mut() {
                        m.insert("sha1".into(), json!(sha));
                    }
                    rows.push(v);
                }
            }
            Some(Err(e)) => {
                bad += 1;
                rows.push(base(
                    0,
                    String::new(),
                    Value::Null,
                    format!("failed: {e:#}"),
                ));
            }
            None => bad += 1,
        }
    }
    eprintln!(
        "[tenor] {} posts: {ok} ok, {bad} failed; {} rows",
        list.len(),
        rows.len()
    );
    write_jsonl(&o.out.join("items.jsonl"), rows.iter())?;
    Ok(())
}

/// One still at `t` seconds; false when ffmpeg wrote nothing.
fn ffmpeg_frame(mp4: &Path, t: f64, dst: &Path) -> Result<bool> {
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-nostdin", "-v", "error", "-y"]);
    if t > 0.0 {
        cmd.args(["-ss", &format!("{t:.3}")]);
    }
    let o = cmd
        .arg("-i")
        .arg(mp4)
        // full-range 4:2:0: the MJPEG encoder refuses limited-range input from some clips
        .args(["-frames:v", "1", "-vf", "format=yuvj420p", "-q:v", "2"])
        .arg(dst)
        .output()
        .context("running ffmpeg")?;
    if !o.status.success() {
        bail!(
            "ffmpeg {} @ {t:.2}s: {}",
            mp4.display(),
            String::from_utf8_lossy(&o.stderr).trim()
        );
    }
    Ok(dst.exists())
}
