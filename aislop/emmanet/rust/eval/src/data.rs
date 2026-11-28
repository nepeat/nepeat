//! Dataset files: the data root, crops.jsonl rows, manifests, build_dataset's uid, YOLO labels.
//! Field semantics follow emmanet/labels.py, build_dataset.py and train_id.py.

use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};
use std::{
    io::{BufRead, BufReader},
    path::{Component, Path, PathBuf},
};

pub type Row = Map<String, Value>;

/// The data root: `explicit`, else $EMMANET_DATA, else emmanet/data next to this workspace
/// (python's `labels.DATA_ROOT`, resolved like `Path.resolve()`).
pub fn data_root(explicit: Option<&Path>) -> Result<PathBuf> {
    let p = explicit
        .map(Path::to_owned)
        .or_else(|| {
            std::env::var_os("EMMANET_DATA")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
        })
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("../../data"));
    std::fs::canonicalize(&p).with_context(|| format!("data root {}", p.display()))
}

/// `labels.resolve_path`: absolute paths stay, relative ones join the data root (pathlib
/// drops "." and empty components).
pub fn resolve(root: &Path, p: &str) -> PathBuf {
    let path = Path::new(p);
    let base = if path.is_absolute() {
        PathBuf::new()
    } else {
        root.to_owned()
    };
    path.components()
        .filter(|c| !matches!(c, Component::CurDir))
        .fold(base, |acc, c| acc.join(c))
}

/// pathlib's `stem`: the final component without its last suffix.
pub fn stem(p: &str) -> &str {
    let name = p.rsplit('/').next().unwrap_or(p);
    match name.rfind('.') {
        Some(i) if i > 0 && i < name.len() - 1 => &name[..i],
        _ => name,
    }
}

/// `build_dataset.uid`: sha1(str(abspath))[:12] + "_" + the sanitised stem (40 chars).
pub fn uid(root: &Path, path: &str) -> String {
    let abs = resolve(root, path);
    let hex = sha1_smol::Sha1::from(abs.to_string_lossy().as_bytes())
        .digest()
        .to_string();
    let st: String = stem(path)
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    format!("{}_{st}", &hex[..12])
}

/// Every JSON object line of a .jsonl file (blank lines skipped).
pub fn read_jsonl(path: &Path) -> Result<Vec<Row>> {
    let f = std::fs::File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut out = vec![];
    for (n, line) in BufReader::new(f).lines().enumerate() {
        let line = line.with_context(|| format!("reading {}", path.display()))?;
        let t = line.trim();
        if t.is_empty() || t.starts_with('#') {
            continue;
        }
        match serde_json::from_str::<Value>(t)
            .with_context(|| format!("{}:{}: bad JSON", path.display(), n + 1))?
        {
            Value::Object(m) => out.push(m),
            _ => bail!("{}:{}: not a JSON object", path.display(), n + 1),
        }
    }
    Ok(out)
}

/// Python truthiness of a JSON value (missing = None = false).
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(o)) => !o.is_empty(),
    }
}

/// `str(r.get(k, default))` for the string-ish fields the bucket rules test.
pub fn py_str(v: Option<&Value>, default: &str) -> String {
    match v {
        None => default.to_owned(),
        Some(Value::Null) => "None".to_owned(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => if *b { "True" } else { "False" }.to_owned(),
        Some(other) => other.to_string(),
    }
}

pub fn get_str<'a>(r: &'a Row, k: &str) -> Option<&'a str> {
    r.get(k).and_then(Value::as_str)
}

/// `r.get(k) or default` for a number.
pub fn num_or(r: &Row, k: &str, default: f64) -> f64 {
    match r.get(k).and_then(Value::as_f64) {
        Some(v) if v != 0.0 => v,
        _ => default,
    }
}

// ---------------------------------------------------------------- identity crops

pub const EMMA_BUCKETS: [&str; 5] = [
    "emma/adult_photo",
    "emma/kitten",
    "emma/tapo",
    "emma/indoor_day",
    "emma/indoor_ir",
];
pub const OTHER_BUCKETS: [&str; 5] = [
    "other/strong",
    "other/near",
    "other/other",
    "other/different",
    "other/homecam",
];

pub fn all_buckets() -> impl Iterator<Item = &'static str> {
    EMMA_BUCKETS.iter().chain(OTHER_BUCKETS.iter()).copied()
}

/// `train_id.id_bucket`.
pub fn id_bucket(r: &Row) -> String {
    let src = py_str(r.get("source"), "");
    if get_str(r, "label") == Some("emma") {
        if truthy(r.get("kitten")) {
            return "emma/kitten".into();
        }
        let st = if truthy(r.get("stratum")) {
            py_str(r.get("stratum"), "")
        } else {
            String::new()
        };
        if st == "protect/tapo" || py_str(r.get("camera"), "").to_lowercase().contains("tapo") {
            return "emma/tapo".into();
        }
        if st.starts_with("protect/") || src.starts_with("protect") {
            return if truthy(r.get("ir")) {
                "emma/indoor_ir".into()
            } else {
                "emma/indoor_day".into()
            };
        }
        return "emma/adult_photo".into();
    }
    if src.starts_with("protect") {
        return "other/homecam".into();
    }
    if let Some(t @ ("strong" | "near")) = get_str(r, "lookalike_tier") {
        return format!("other/{t}");
    }
    if truthy(r.get("lookalike")) {
        return "other/near".into();
    }
    if truthy(r.get("different")) {
        "other/different".into()
    } else {
        "other/other".into()
    }
}

/// One identity crop (crops.jsonl) with `train_id.read_crops`' derived fields.
#[derive(Clone, Debug)]
pub struct Crop {
    pub row: Row,
    pub path: String,
    pub split: String,
    pub is_emma: bool,
    pub lookalike: bool,
    pub bucket: String,
}

impl Crop {
    pub fn from_row(mut row: Row) -> Result<Crop> {
        let path = get_str(&row, "path")
            .context("crop row without path")?
            .to_owned();
        let split = py_str(row.get("split"), "");
        let is_emma = get_str(&row, "label") == Some("emma");
        let lookalike = truthy(row.get("lookalike")) && !is_emma;
        row.insert("lookalike".into(), Value::Bool(lookalike));
        let bucket = id_bucket(&row);
        Ok(Crop {
            row,
            path,
            split,
            is_emma,
            lookalike,
            bucket,
        })
    }

    /// `evaluate.bucket_v1`: the bucket under the v1 look-alike tiers.
    pub fn bucket_v1(&self) -> String {
        if !self.row.contains_key("lookalike_tier_v1") || self.is_emma {
            return self.bucket.clone();
        }
        let t = self
            .row
            .get("lookalike_tier_v1")
            .cloned()
            .unwrap_or(Value::Null);
        let strong_near = matches!(t.as_str(), Some("strong" | "near"));
        let mut r = self.row.clone();
        r.insert("lookalike_tier".into(), t);
        r.insert("lookalike".into(), Value::Bool(strong_near));
        id_bucket(&r)
    }
}

pub fn read_crops(path: &Path) -> Result<Vec<Crop>> {
    read_jsonl(path)?.into_iter().map(Crop::from_row).collect()
}

/// `evaluate.load_eval_rows`: the crops of `split`; a split without Emma gets the Emma crops of
/// `emma_ref` in front. -> (rows, note)
pub fn eval_rows(all: Vec<Crop>, split: &str, emma_ref: &str) -> (Vec<Crop>, Option<String>) {
    let rows: Vec<Crop> = all.iter().filter(|r| r.split == split).cloned().collect();
    if !rows.is_empty()
        && !rows.iter().any(|r| r.is_emma)
        && !emma_ref.is_empty()
        && emma_ref != split
    {
        let refs: Vec<Crop> = all
            .into_iter()
            .filter(|r| r.split == emma_ref && r.is_emma)
            .collect();
        if !refs.is_empty() {
            let note = format!(
                "split {split} has no Emma crops: its {} not-Emma crops are compared with the {} Emma crops of split {emma_ref} (the emma/* rows below are {emma_ref} crops)",
                rows.len(),
                refs.len()
            );
            let mut out = refs;
            out.extend(rows);
            return (out, Some(note));
        }
    }
    (rows, None)
}

// ---------------------------------------------------------------- manifests

/// A ground-truth box of a manifest record.
#[derive(Clone, Debug)]
pub struct GtBox {
    pub xyxy: [f64; 4],
    pub label: String,
}

/// `labels.Record`, the fields evaluation reads; unknown top-level keys land in `meta`
/// (`Record.from_json` does `meta.setdefault(k, v)`).
#[derive(Clone, Debug)]
pub struct Record {
    pub path: String,
    pub source: String,
    pub label: String,
    pub boxes: Option<Vec<GtBox>>,
    pub review: Option<String>,
    pub group: Option<String>,
    pub meta: Row,
}

const KNOWN: [&str; 18] = [
    "path",
    "source",
    "label",
    "kind",
    "boxes",
    "box_source",
    "group",
    "width",
    "height",
    "t",
    "parent",
    "sha1",
    "split",
    "review",
    "meta",
    "lookalike",
    "breed",
    "coat",
];

impl Record {
    pub fn from_row(d: &Row) -> Result<Record> {
        let s = |k: &str| get_str(d, k).map(str::to_owned);
        let mut meta = match d.get("meta") {
            Some(Value::Object(m)) => m.clone(),
            _ => Map::new(),
        };
        for (k, v) in d {
            if !KNOWN.contains(&k.as_str()) && !meta.contains_key(k) {
                meta.insert(k.clone(), v.clone());
            }
        }
        let boxes = match d.get("boxes") {
            None | Some(Value::Null) => None,
            Some(Value::Array(a)) => Some(
                a.iter()
                    .map(|b| {
                        let xy: Vec<f64> = b
                            .get("xyxy")
                            .and_then(Value::as_array)
                            .map(|v| v.iter().filter_map(Value::as_f64).collect())
                            .unwrap_or_default();
                        let label = b.get("label").and_then(Value::as_str).unwrap_or_default();
                        match xy.as_slice() {
                            [a, b, c, d] => Ok(GtBox {
                                xyxy: [*a, *b, *c, *d],
                                label: label.to_owned(),
                            }),
                            _ => bail!("box without 4 coordinates"),
                        }
                    })
                    .collect::<Result<Vec<_>>>()?,
            ),
            Some(_) => bail!("boxes is not a list"),
        };
        Ok(Record {
            path: s("path").context("record without path")?,
            source: s("source").context("record without source")?,
            label: s("label").context("record without label")?,
            boxes,
            review: s("review"),
            group: d
                .get("group")
                .filter(|v| !v.is_null())
                .map(|v| py_str(Some(v), "")),
            meta,
        })
    }
}

pub fn read_manifest(path: &Path) -> Result<Vec<Record>> {
    read_jsonl(path)?
        .iter()
        .enumerate()
        .map(|(i, r)| Record::from_row(r).with_context(|| format!("{}:{}", path.display(), i + 1)))
        .collect()
}

/// YOLO label file of a det image: (classes, normalised cx cy w h).
pub fn read_gt(img: &str) -> Result<(Vec<usize>, Vec<[f64; 4]>)> {
    let lab = img.replace("/images/", "/labels/");
    let lab = Path::new(&lab).with_extension("txt");
    if !lab.exists() {
        return Ok((vec![], vec![]));
    }
    let text =
        std::fs::read_to_string(&lab).with_context(|| format!("reading {}", lab.display()))?;
    let (mut c, mut b) = (vec![], vec![]);
    for line in text.lines().filter(|l| !l.trim().is_empty()) {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() < 5 {
            bail!("{}: short line {line:?}", lab.display());
        }
        c.push(
            f[0].parse()
                .with_context(|| format!("{}: class", lab.display()))?,
        );
        let mut v = [0.0; 4];
        for (o, s) in v.iter_mut().zip(&f[1..5]) {
            *o = s
                .parse()
                .with_context(|| format!("{}: {line:?}", lab.display()))?;
        }
        b.push(v);
    }
    Ok((c, b))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(v: Value) -> Row {
        match v {
            Value::Object(m) => m,
            _ => Map::new(),
        }
    }

    #[test]
    fn uid_like_build_dataset() {
        // python: hashlib.sha1("/d/raw/x/IMG 1.jpg".encode()).hexdigest()[:12] == "626f74115039"
        assert_eq!(
            uid(Path::new("/d"), "raw/x/IMG 1.jpg"),
            "626f74115039_IMG_1"
        );
        assert_eq!(stem("a/b.tar.gz"), "b.tar");
        assert_eq!(stem("a/.hidden"), ".hidden");
        assert_eq!(
            resolve(Path::new("/d"), "./a//b.jpg"),
            PathBuf::from("/d/a/b.jpg")
        );
        assert_eq!(
            resolve(Path::new("/d"), "/abs/b.jpg"),
            PathBuf::from("/abs/b.jpg")
        );
    }

    #[test]
    fn buckets_like_train_id() {
        let b = |v| id_bucket(&row(v));
        assert_eq!(b(json!({"label": "emma", "kitten": true})), "emma/kitten");
        assert_eq!(
            b(json!({"label": "emma", "stratum": "protect/tapo"})),
            "emma/tapo"
        );
        assert_eq!(
            b(json!({"label": "emma", "camera": "Some TAPO cam"})),
            "emma/tapo"
        );
        assert_eq!(
            b(json!({"label": "emma", "source": "protect", "ir": true})),
            "emma/indoor_ir"
        );
        assert_eq!(
            b(json!({"label": "emma", "stratum": "protect/indoor_day"})),
            "emma/indoor_day"
        );
        assert_eq!(
            b(json!({"label": "emma", "source": "emma_pet"})),
            "emma/adult_photo"
        );
        assert_eq!(
            b(json!({"label": "cat", "source": "protect"})),
            "other/homecam"
        );
        assert_eq!(
            b(json!({"label": "cat", "lookalike_tier": "strong"})),
            "other/strong"
        );
        assert_eq!(b(json!({"label": "cat", "lookalike": true})), "other/near");
        assert_eq!(
            b(json!({"label": "cat", "different": true})),
            "other/different"
        );
        assert_eq!(
            b(json!({"label": "cat", "lookalike_tier": "other"})),
            "other/other"
        );
        let c = Crop::from_row(row(json!({"path": "p", "label": "cat", "split": "test",
            "lookalike_tier": "near", "lookalike": true, "lookalike_tier_v1": null, "different": true})))
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(c.bucket, "other/near");
        assert_eq!(c.bucket_v1(), "other/different");
    }
}
