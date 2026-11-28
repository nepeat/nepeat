//! Small shared helpers: JSONL files, URL encoding, slugs, hashing.

use anyhow::{Context, Result};
use serde_json::{Map, Value};
use std::{
    io::Write,
    path::{Path, PathBuf},
};

pub type Row = Map<String, Value>;

/// Write JSON values one per line, atomically (temp file + rename).
pub fn write_jsonl<'a>(path: &Path, rows: impl IntoIterator<Item = &'a Value>) -> Result<usize> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let tmp = path.with_extension("jsonl.tmp");
    let mut n = 0;
    {
        let f =
            std::fs::File::create(&tmp).with_context(|| format!("creating {}", tmp.display()))?;
        let mut w = std::io::BufWriter::new(f);
        for r in rows {
            serde_json::to_writer(&mut w, r).context("serialising a row")?;
            w.write_all(b"\n")
                .with_context(|| format!("writing {}", tmp.display()))?;
            n += 1;
        }
        w.flush()
            .with_context(|| format!("writing {}", tmp.display()))?;
    }
    std::fs::rename(&tmp, path)
        .with_context(|| format!("renaming {} -> {}", tmp.display(), path.display()))?;
    Ok(n)
}

/// Write a text file atomically.
pub fn write_text(path: &Path, text: &str) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).with_context(|| format!("writing {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("renaming {}", tmp.display()))
}

/// JSONL rows, or an empty list when the file does not exist yet.
pub fn read_jsonl_or_empty(path: &Path) -> Result<Vec<Row>> {
    if path.exists() {
        emmanet_eval::data::read_jsonl(path)
    } else {
        Ok(vec![])
    }
}

/// RFC 3986 percent-encoding of a query value (unreserved characters stay).
pub fn pct(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Lower-case ASCII slug ("dilute calico cat" -> "dilute-calico-cat").
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_owned()
}

/// A file-name-safe id (anything else becomes '_'), at most 80 characters.
pub fn safe_id(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(80)
        .collect()
}

pub fn sha1_hex(bytes: &[u8]) -> String {
    sha1_smol::Sha1::from(bytes).digest().to_string()
}

/// `path` relative to the data root when it is inside it, else absolute.
pub fn rel(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).map_or_else(
        |_| path.to_string_lossy().into_owned(),
        |p| p.to_string_lossy().into_owned(),
    )
}

pub fn resolve(root: &Path, p: &str) -> PathBuf {
    emmanet_eval::data::resolve(root, p)
}

pub fn get_str<'a>(r: &'a Row, k: &str) -> Option<&'a str> {
    r.get(k).and_then(Value::as_str)
}

pub fn get_f64(r: &Row, k: &str) -> Option<f64> {
    r.get(k).and_then(Value::as_f64)
}

/// `[x1, y1, x2, y2]` from a JSON array.
pub fn xyxy(v: Option<&Value>) -> Option<[f64; 4]> {
    let a = v?.as_array()?;
    if a.len() != 4 {
        return None;
    }
    let mut o = [0.0; 4];
    for (d, s) in o.iter_mut().zip(a) {
        *d = s.as_f64()?;
    }
    Some(o)
}

/// Deterministic pseudo-random u64 from a string (sha1 prefix), for stable sampling and splits.
pub fn hash64(s: &str) -> u64 {
    let d = sha1_smol::Sha1::from(s.as_bytes()).digest().bytes();
    u64::from_be_bytes([d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]])
}

/// Quantile (linear interpolation, numpy's default) of an unsorted slice.
pub fn quantile(x: &[f64], q: f64) -> Option<f64> {
    if x.is_empty() {
        return None;
    }
    let mut v = x.to_vec();
    v.sort_by(f64::total_cmp);
    let pos = q.clamp(0.0, 1.0) * (v.len() - 1) as f64;
    let (lo, hi) = (pos.floor() as usize, pos.ceil() as usize);
    Some(v[lo] + (v[hi] - v[lo]) * (pos - lo as f64))
}
