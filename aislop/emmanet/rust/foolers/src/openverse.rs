//! Openverse (api.openverse.org) image search: anonymous, 20 results a page, at most 240
//! results per query (12 pages), 100 requests/min and 1000/day. Search pages are cached under
//! `<out>/search/`, so a rerun costs no API calls. Images come from their source host (Flickr's
//! static CDN etc.); Wikimedia-hosted files are skipped (no bulk Commons downloads without a
//! contact address).

use crate::{
    http::{Client, host, parallel},
    util::{Row, get_str, pct, rel, safe_id, sha1_hex, slug, write_jsonl},
};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

const API: &str = "https://api.openverse.org/v1/images/";
const MAX_PAGES: usize = 12;
const IMAGE_LIMIT: u64 = 30 << 20;

/// "q:dilute calico" (full-text) or "tags:dilutecalico" (tag-only search); bare text = q.
fn parse_query(s: &str) -> (&'static str, String) {
    if let Some(t) = s.strip_prefix("tags:") {
        ("tags", t.trim().to_owned())
    } else {
        ("q", s.strip_prefix("q:").unwrap_or(s).trim().to_owned())
    }
}

fn search_page(c: &Client, dir: &Path, field: &str, text: &str, page: usize) -> Result<Value> {
    let cache = dir.join(format!("p{page:02}.json"));
    if let Ok(b) = std::fs::read(&cache) {
        return serde_json::from_slice(&b).with_context(|| format!("parsing {}", cache.display()));
    }
    let url = format!(
        "{API}?{field}={}&page_size=20&page={page}&mature=false",
        pct(text)
    );
    let body = c.get(&url, 8 << 20)?;
    let v: Value =
        serde_json::from_slice(&body).with_context(|| format!("parsing the response of {url}"))?;
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    std::fs::write(&cache, &body).with_context(|| format!("writing {}", cache.display()))?;
    Ok(v)
}

fn ext_of(url: &str) -> &'static str {
    let path = url
        .split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase();
    match path.rsplit('.').next() {
        Some("png") => "png",
        Some("webp") => "webp",
        Some("gif") => "gif",
        _ => "jpg",
    }
}

/// Why a result is not downloaded (None = download it).
fn skip_reason(r: &Row) -> Option<String> {
    let url = get_str(r, "url").unwrap_or("");
    let source = get_str(r, "source").unwrap_or("");
    if url.is_empty() {
        return Some("no url".into());
    }
    if source.contains("wikimedia") || host(url).ends_with("wikimedia.org") {
        return Some("wikimedia (no bulk Commons downloads)".into());
    }
    if r.get("mature").and_then(Value::as_bool) == Some(true) {
        return Some("mature".into());
    }
    match get_str(r, "category") {
        Some(c @ ("illustration" | "digitized_artwork")) => Some(format!("category {c}")),
        _ => None,
    }
}

pub struct Opts<'a> {
    pub root: &'a Path,
    pub out: &'a Path,
    pub queries: &'a [String],
    pub workers: usize,
    pub search_only: bool,
}

pub fn run(c: &Client, o: &Opts) -> Result<()> {
    let mut items: Vec<Row> = vec![];
    let mut by_id: HashMap<String, usize> = HashMap::new();
    let mut qstats = vec![];
    for q in o.queries {
        let (field, text) = parse_query(q);
        let dir = o
            .out
            .join("search")
            .join(format!("{field}-{}", slug(&text)));
        let (mut pages, mut results, mut new, mut dry) = (0, 0, 0, 0);
        let mut total = Value::Null;
        for page in 1..=MAX_PAGES {
            let v = match search_page(c, &dir, field, &text, page) {
                Ok(v) => v,
                Err(e) => {
                    eprintln!("[openverse] {q:?} page {page}: {e:#}");
                    break;
                }
            };
            pages += 1;
            total = v.get("result_count").cloned().unwrap_or(Value::Null);
            let rs = v
                .get("results")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut fresh = 0;
            for r in rs.iter().filter_map(Value::as_object) {
                results += 1;
                let Some(id) = get_str(r, "id") else { continue };
                if let Some(&i) = by_id.get(id) {
                    if let Some(Value::Array(qs)) = items[i].get_mut("queries")
                        && !qs.iter().any(|x| x.as_str() == Some(q))
                    {
                        qs.push(json!(q));
                    }
                    continue;
                }
                fresh += 1;
                by_id.insert(id.to_owned(), items.len());
                items.push(item(o.root, o.out, r, q));
            }
            new += fresh;
            // stop a query when it stops yielding new images
            dry = if fresh == 0 { dry + 1 } else { 0 };
            let page_count = v.get("page_count").and_then(Value::as_u64).unwrap_or(0) as usize;
            if rs.is_empty() || page >= page_count || dry >= 2 {
                break;
            }
        }
        eprintln!(
            "[openverse] {q:?}: {pages} pages, {results} results ({total} indexed), {new} new"
        );
        qstats.push(json!({"query": q, "pages": pages, "results": results, "result_count": total, "new": new}));
    }
    write_jsonl(&o.out.join("search_stats.jsonl"), qstats.iter())?;
    if !o.search_only {
        download(c, o, &mut items)?;
    }
    let rows: Vec<Value> = items.into_iter().map(Value::Object).collect();
    let n = write_jsonl(&o.out.join("items.jsonl"), rows.iter())?;
    eprintln!(
        "[openverse] {n} items -> {}",
        o.out.join("items.jsonl").display()
    );
    Ok(())
}

fn item(root: &Path, out: &Path, r: &Row, q: &str) -> Row {
    let id = get_str(r, "id").unwrap_or("");
    let source = get_str(r, "source").unwrap_or("unknown");
    let url = get_str(r, "url").unwrap_or("");
    let path: PathBuf =
        out.join("img")
            .join(safe_id(source))
            .join(format!("{}.{}", safe_id(id), ext_of(url)));
    let creator = get_str(r, "creator_url")
        .or_else(|| get_str(r, "creator"))
        .unwrap_or("unknown");
    let tags: Vec<Value> = r
        .get("tags")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|t| t.get("name").cloned()).collect())
        .unwrap_or_default();
    let mut m = Row::new();
    let mut put = |k: &str, v: Value| {
        m.insert(k.to_owned(), v);
    };
    put("id", json!(format!("ov_{id}")));
    put("path", json!(rel(root, &path)));
    put("source", json!(format!("public/openverse/{source}")));
    put("kind", json!("image"));
    // one photographer's uploads usually show the same few cats: they share a split group
    put("group", json!(format!("openverse:{source}:{creator}")));
    put("queries", json!([q]));
    for (k, from) in [
        ("title", "title"),
        ("creator", "creator"),
        ("creator_url", "creator_url"),
        ("licence", "license"),
        ("licence_version", "license_version"),
        ("licence_url", "license_url"),
        ("source_url", "foreign_landing_url"),
        ("media_url", "url"),
        ("attribution", "attribution"),
        ("provider", "provider"),
        ("category", "category"),
        ("width", "width"),
        ("height", "height"),
    ] {
        put(k, r.get(from).cloned().unwrap_or(Value::Null));
    }
    put("tags", Value::Array(tags));
    put(
        "status",
        json!(skip_reason(r).map_or_else(|| "pending".to_owned(), |s| format!("skipped: {s}"))),
    );
    m
}

fn download(c: &Client, o: &Opts, items: &mut [Row]) -> Result<()> {
    let todo: Vec<usize> = (0..items.len())
        .filter(|&i| get_str(&items[i], "status").is_some_and(|s| !s.starts_with("skipped")))
        .collect();
    eprintln!(
        "[openverse] downloading {} images ({} workers)",
        todo.len(),
        o.workers
    );
    let jobs: Vec<(String, PathBuf)> = todo
        .iter()
        .map(|&i| {
            (
                get_str(&items[i], "media_url").unwrap_or("").to_owned(),
                o.root.join(get_str(&items[i], "path").unwrap_or("")),
            )
        })
        .collect();
    let res = parallel(&jobs, o.workers, |(url, dest)| -> Result<String> {
        c.download(url, dest, IMAGE_LIMIT)?;
        let b = std::fs::read(dest).with_context(|| format!("reading {}", dest.display()))?;
        Ok(sha1_hex(&b))
    });
    let (mut ok, mut bad) = (0, 0);
    for (&i, r) in todo.iter().zip(res) {
        let (status, sha) = match r {
            Some(Ok(h)) => {
                ok += 1;
                ("ok".to_owned(), json!(h))
            }
            Some(Err(e)) => {
                bad += 1;
                (format!("failed: {e:#}"), Value::Null)
            }
            None => ("failed: worker panicked".to_owned(), Value::Null),
        };
        items[i].insert("status".into(), json!(status));
        items[i].insert("sha1".into(), sha);
    }
    eprintln!("[openverse] {ok} images ok, {bad} failed");
    Ok(())
}
