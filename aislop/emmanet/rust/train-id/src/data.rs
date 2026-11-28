//! The crop list, evaluation buckets, graded soft targets and the bucket-share sampler
//! (train_id.py: read_crops, id_bucket, assign_targets, sampler_weights, bucket_weights).

use anyhow::{Context, Result, bail};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

pub const EMMA_BUCKETS: [&str; 5] = [
    "emma/adult_photo",
    "emma/kitten",
    "emma/tapo",
    "emma/indoor_day",
    "emma/indoor_ir",
];
/// pseudo rows: an empty home scene cut at an Emma crop rect (no cat at all)
pub const EMPTY_BUCKET: &str = "other/empty";

/// The plain recipe's targets and shares (train_id.py defaults, as v3-plain ran them).
pub const EMMA_TARGET: f64 = 0.97;
pub const STRONG_TARGET: f64 = 0.65;
pub const NEAR_TARGET: f64 = 0.40;
pub const DIFFERENT_TARGET: f64 = 0.03;
pub const NEG_FLOOR: f64 = 0.03;
pub const OTHER_CEIL: f64 = 0.25;
pub const NEG_GAMMA: f64 = 2.0;
pub const EMPTY_TARGET: f64 = 0.02;
pub const SHARES: [(&str, f64); 11] = [
    ("emma/adult_photo", 0.33),
    ("emma/kitten", 0.08),
    ("emma/tapo", 0.17),
    ("emma/indoor_day", 0.26),
    ("emma/indoor_ir", 0.16),
    ("other/strong", 0.12),
    ("other/near", 0.22),
    ("other/other", 0.28),
    ("other/different", 0.28),
    ("other/homecam", 0.10),
    ("other/empty", 0.06),
];
/// other/strong keeps dataset v2's draws per unit of group mass (the sum of sqrt(group size)
/// over its train groups; dataset v2: 176.974691..., rounded up): a crop list with more strong
/// look-alikes than v2 (dataset v3's public foolers) widens the bucket's share in proportion
/// instead of the new crops diluting the old ones inside 0.12. Factor 1 on v2 (and below).
pub const STRONG_MASS_V2: f64 = 176.974692;

/// One row of crops.jsonl (or an empty-scene pseudo row).
#[derive(Clone, Debug)]
pub struct Row {
    /// crop file, relative to the data root ("" for empty rows)
    pub path: String,
    pub split: String,
    pub group: String,
    pub bucket: &'static str,
    pub is_emma: bool,
    pub lookalike: bool,
    pub different: bool,
    pub src_path: String,
    pub xyxy: [f64; 4],
    pub camera: Option<String>,
    pub ir: bool,
    /// source starts with "protect" (a home-camera frame)
    pub protect: bool,
    pub empty: bool,
    pub target: f64,
    pub teacher_cos: f64,
    /// crop_rect of xyxy in the source frame and the frame size (for the context swap)
    pub rect: Option<[usize; 4]>,
    pub src_wh: Option<(usize, usize)>,
}

/// Python truthiness of a JSON value (None, False, 0, "", [], {} are false).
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

/// str(v) the way the Python side sees a missing / null field ("" / "None").
fn py_str(v: Option<&Value>) -> String {
    match v {
        None => String::new(),
        Some(Value::Null) => "None".into(),
        Some(Value::String(s)) => s.clone(),
        Some(x) => x.to_string(),
    }
}

/// train_id.id_bucket: the evaluation bucket of a crops.jsonl row.
pub fn id_bucket(r: &Value) -> &'static str {
    let src = py_str(r.get("source"));
    if r.get("label").and_then(Value::as_str) == Some("emma") {
        if truthy(r.get("kitten")) {
            return "emma/kitten";
        }
        let st = r.get("stratum").and_then(Value::as_str).unwrap_or("");
        if st == "protect/tapo" || py_str(r.get("camera")).to_lowercase().contains("tapo") {
            return "emma/tapo";
        }
        if st.starts_with("protect/") || src.starts_with("protect") {
            return if truthy(r.get("ir")) {
                "emma/indoor_ir"
            } else {
                "emma/indoor_day"
            };
        }
        return "emma/adult_photo";
    }
    if src.starts_with("protect") {
        return "other/homecam";
    }
    match r.get("lookalike_tier").and_then(Value::as_str) {
        Some("strong") => return "other/strong",
        Some("near") => return "other/near",
        _ => {}
    }
    if truthy(r.get("lookalike")) {
        return "other/near";
    }
    if truthy(r.get("different")) {
        "other/different"
    } else {
        "other/other"
    }
}

pub fn row_from_json(r: &Value) -> Result<Row> {
    let s = |k: &str| r.get(k).and_then(Value::as_str).map(str::to_owned);
    let is_emma = r.get("label").and_then(Value::as_str) == Some("emma");
    let xyxy: Vec<f64> = r
        .get("xyxy")
        .and_then(Value::as_array)
        .context("xyxy")?
        .iter()
        .filter_map(Value::as_f64)
        .collect();
    let xyxy: [f64; 4] = xyxy
        .try_into()
        .map_err(|_| anyhow::anyhow!("xyxy needs 4 numbers"))?;
    Ok(Row {
        path: s("path").context("path")?,
        split: s("split").context("split")?,
        group: s("group").context("group")?,
        bucket: id_bucket(r),
        is_emma,
        lookalike: truthy(r.get("lookalike")) && !is_emma,
        different: truthy(r.get("different")),
        src_path: s("src_path").unwrap_or_default(),
        xyxy,
        camera: s("camera").filter(|c| !c.is_empty()),
        ir: truthy(r.get("ir")),
        protect: py_str(r.get("source")).starts_with("protect"),
        empty: false,
        target: if is_emma { 1.0 } else { 0.0 },
        teacher_cos: f64::NAN,
        rect: None,
        src_wh: None,
    })
}

pub fn read_crops(path: &Path) -> Result<Vec<Row>> {
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut out = vec![];
    for (i, line) in text
        .lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
    {
        let v: Value =
            serde_json::from_str(line).with_context(|| format!("{}:{}", path.display(), i + 1))?;
        out.push(row_from_json(&v).with_context(|| format!("{}:{}", path.display(), i + 1))?);
    }
    Ok(out)
}

pub fn empty_row(i: usize) -> Row {
    Row {
        path: String::new(),
        split: "train".into(),
        group: format!("empty:{i}"),
        bucket: EMPTY_BUCKET,
        is_emma: false,
        lookalike: false,
        different: false,
        src_path: String::new(),
        xyxy: [0.0; 4],
        camera: None,
        ir: false,
        protect: false,
        empty: true,
        target: EMPTY_TARGET,
        teacher_cos: f64::NAN,
        rect: None,
        src_wh: None,
    }
}

/// Number of sorted values strictly below x (np.searchsorted, side='left').
pub fn searchsorted_left(sorted: &[f32], x: f32) -> usize {
    sorted.partition_point(|&v| v < x)
}

/// train_id.assign_targets: graded soft target per row. cos = frozen-backbone cosine to the
/// Emma-photo mean; ref_sorted = the cosines of the train other/other + other/homecam cats that
/// are not 'different', sorted.
pub fn assign_targets(rows: &mut [Row], cos: &[f32], ref_sorted: &[f32]) {
    for (r, &c) in rows.iter_mut().zip(cos) {
        r.target = if r.is_emma {
            EMMA_TARGET
        } else if r.bucket == "other/strong" {
            STRONG_TARGET
        } else if r.bucket == "other/near" {
            NEAR_TARGET
        } else if r.different {
            DIFFERENT_TARGET
        } else {
            let pct = searchsorted_left(ref_sorted, c) as f64 / ref_sorted.len().max(1) as f64;
            NEG_FLOOR + (OTHER_CEIL - NEG_FLOOR) * pct.powf(NEG_GAMMA)
        };
        r.teacher_cos = c as f64;
    }
}

/// train_id.sampler_weights: each Emma bucket / not-Emma bucket gets its share of its half of
/// the draws; inside a bucket each group is down-weighted by 1/sqrt(size).
pub fn sampler_weights(rows: &[Row]) -> Vec<f64> {
    let sh: HashMap<&str, f64> = SHARES.iter().copied().collect();
    let mut gsize: HashMap<(&str, &str), usize> = HashMap::new();
    for r in rows {
        *gsize.entry((r.bucket, r.group.as_str())).or_default() += 1;
    }
    let mut w: Vec<f64> = rows
        .iter()
        .map(|r| 1.0 / (gsize[&(r.bucket, r.group.as_str())] as f64).sqrt())
        .collect();
    let mut strong_mass = 0.0;
    for (r, &x) in rows.iter().zip(&w) {
        if r.bucket == "other/strong" {
            strong_mass += x;
        }
    }
    let mut sh = sh;
    if let Some(s) = sh.get_mut("other/strong") {
        *s *= (strong_mass / STRONG_MASS_V2).max(1.0);
    }
    let present: std::collections::BTreeSet<&str> = rows.iter().map(|r| r.bucket).collect();
    let mut keys: std::collections::BTreeSet<&str> = sh.keys().copied().collect();
    keys.extend(present.iter().copied());
    for emma_half in [true, false] {
        let half: Vec<&str> = keys
            .iter()
            .copied()
            .filter(|k| k.starts_with("emma/") == emma_half)
            .collect();
        let tot: f64 = half
            .iter()
            .filter(|k| present.contains(*k))
            .map(|k| sh.get(k).copied().unwrap_or(0.0))
            .sum();
        if tot <= 0.0 {
            continue;
        }
        for k in half {
            let idx: Vec<usize> = (0..rows.len()).filter(|&i| rows[i].bucket == k).collect();
            let sum: f64 = idx.iter().map(|&i| w[i]).sum();
            if idx.is_empty() || sum <= 0.0 {
                continue;
            }
            let f = 0.5 * sh.get(k).copied().unwrap_or(0.0) / tot / sum;
            for i in idx {
                w[i] *= f;
            }
        }
    }
    w
}

/// Total sampler weight per bucket (the draw share of each bucket).
pub fn bucket_shares(rows: &[Row], w: &[f64]) -> BTreeMap<&'static str, f64> {
    let tot: f64 = w.iter().sum();
    let mut out = BTreeMap::new();
    for (r, &x) in rows.iter().zip(w) {
        *out.entry(r.bucket).or_insert(0.0) += x / tot;
    }
    out
}

/// train_id.bucket_weights: every bucket gets the same total weight.
pub fn bucket_weights(rows: &[Row]) -> Vec<f64> {
    let mut c: HashMap<&str, usize> = HashMap::new();
    for r in rows {
        *c.entry(r.bucket).or_default() += 1;
    }
    rows.iter().map(|r| 1.0 / c[r.bucket] as f64).collect()
}

/// L.stable_hash: the first 8 bytes of sha1(s), big endian.
pub fn stable_hash(s: &str) -> u64 {
    let d = sha1_smol::Sha1::from(s).digest().bytes();
    u64::from_be_bytes([d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]])
}

/// train_id.crop_rect (= build_dataset.crop_box's rect), pad 0.10, square.
pub fn crop_rect(xyxy: [f64; 4], w: usize, h: usize) -> [usize; 4] {
    let (x1, y1, x2, y2) = emmanet_rt::identity::crop_rect(xyxy, w, h, 0.10, true);
    [x1, y1, x2, y2]
}

/// One line of a dataset manifest (only what the trainer reads).
pub struct ManifestRow {
    pub path: String,
    pub source: String,
    pub label: String,
    pub wh: Option<(usize, usize)>,
}

pub fn read_manifest(path: &Path) -> Result<Vec<ManifestRow>> {
    let text =
        std::fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut out = vec![];
    for (i, line) in text
        .lines()
        .enumerate()
        .filter(|(_, l)| !l.trim().is_empty())
    {
        let v: Value =
            serde_json::from_str(line).with_context(|| format!("{}:{}", path.display(), i + 1))?;
        let g = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_owned();
        let n = |k: &str| v.get(k).and_then(Value::as_u64).map(|x| x as usize);
        out.push(ManifestRow {
            path: g("path"),
            source: g("source"),
            label: g("label"),
            wh: n("width").zip(n("height")),
        });
    }
    if out.is_empty() {
        bail!("{}: empty manifest", path.display());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(bucket: &'static str, group: &str) -> Row {
        let mut r = empty_row(0);
        r.bucket = bucket;
        r.group = group.into();
        r.empty = false;
        r.is_emma = bucket.starts_with("emma/");
        r
    }

    #[test]
    fn buckets_like_train_id() {
        let b = |v: Value| id_bucket(&v);
        assert_eq!(
            b(json!({"label": "emma", "kitten": true, "source": "protect"})),
            "emma/kitten"
        );
        assert_eq!(
            b(json!({"label": "emma", "stratum": "protect/tapo"})),
            "emma/tapo"
        );
        assert_eq!(
            b(json!({"label": "emma", "camera": "x Tapo y", "source": "protect"})),
            "emma/tapo"
        );
        assert_eq!(
            b(json!({"label": "emma", "source": "protect", "ir": true})),
            "emma/indoor_ir"
        );
        assert_eq!(
            b(json!({"label": "emma", "stratum": "protect/x", "ir": false})),
            "emma/indoor_day"
        );
        assert_eq!(
            b(json!({"label": "emma", "source": "emma_pet", "camera": null})),
            "emma/adult_photo"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "source": "protect", "lookalike_tier": "strong"})),
            "other/homecam"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "source": "x", "lookalike_tier": "strong"})),
            "other/strong"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "lookalike_tier": "near"})),
            "other/near"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "lookalike": true, "lookalike_tier": null})),
            "other/near"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "different": true})),
            "other/different"
        );
        assert_eq!(
            b(json!({"label": "other_cat", "different": false})),
            "other/other"
        );
    }

    #[test]
    fn targets_graded_by_rank() {
        let mut rows = vec![
            row("emma/tapo", "a"),
            row("other/strong", "b"),
            row("other/near", "c"),
            row("other/other", "d"),
            row("other/other", "e"),
        ];
        rows[3].different = true;
        let reference = [0.1f32, 0.2, 0.3, 0.4];
        assign_targets(&mut rows, &[0.0, 0.0, 0.0, 0.9, 0.3], &reference);
        assert_eq!(rows[0].target, EMMA_TARGET);
        assert_eq!(rows[1].target, STRONG_TARGET);
        assert_eq!(rows[2].target, NEAR_TARGET);
        assert_eq!(rows[3].target, DIFFERENT_TARGET);
        // 0.3: two reference values strictly below -> pct 0.5 -> 0.03 + 0.22 * 0.25
        assert!((rows[4].target - (0.03 + 0.22 * 0.25)).abs() < 1e-12);
        assert_eq!(searchsorted_left(&reference, 0.05), 0);
        assert_eq!(searchsorted_left(&reference, 0.5), 4);
    }

    #[test]
    fn sampler_shares_and_group_weights() {
        let mut rows = vec![];
        for i in 0..4 {
            rows.push(row("emma/tapo", "big")); // one group of 4
            rows.push(row("emma/adult_photo", &format!("p{i}")));
        }
        rows.push(row("other/strong", "s"));
        rows.push(row("other/different", "d"));
        let w = sampler_weights(&rows);
        let sh = bucket_shares(&rows, &w);
        // emma half: only adult_photo (0.33) and tapo (0.17) present
        assert!((sh["emma/adult_photo"] - 0.5 * 0.33 / 0.50).abs() < 1e-12);
        assert!((sh["emma/tapo"] - 0.5 * 0.17 / 0.50).abs() < 1e-12);
        assert!((sh["other/strong"] - 0.5 * 0.12 / 0.40).abs() < 1e-12);
        assert!((sh["other/different"] - 0.5 * 0.28 / 0.40).abs() < 1e-12);
        assert!((w.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        // equal weights inside the one-group bucket, 1/sqrt(size) does not change ratios there
        assert!((w[0] - w[2]).abs() < 1e-15);
    }

    #[test]
    fn strong_share_grows_with_its_mass() {
        let mut rows = vec![row("emma/tapo", "e"), row("other/other", "o")];
        // 2 * 177 singleton strong groups: mass 354 = 2.0003 * STRONG_MASS_V2
        for i in 0..354 {
            rows.push(row("other/strong", &format!("s{i}")));
        }
        let sh = bucket_shares(&rows, &sampler_weights(&rows));
        let f = 354.0 / STRONG_MASS_V2;
        let tot = 0.28 + 0.12 * f;
        assert!((sh["other/strong"] - 0.5 * 0.12 * f / tot).abs() < 1e-12);
        assert!((sh["other/other"] - 0.5 * 0.28 / tot).abs() < 1e-12);
        // at v2's mass or below: the plain shares
        rows.truncate(2 + 176);
        let sh = bucket_shares(&rows, &sampler_weights(&rows));
        assert!((sh["other/strong"] - 0.5 * 0.12 / 0.40).abs() < 1e-12);
    }

    #[test]
    fn group_size_downweights() {
        let mut rows = vec![
            row("emma/tapo", "g1"),
            row("emma/tapo", "g1"),
            row("emma/tapo", "g1"),
            row("emma/tapo", "g1"),
            row("emma/tapo", "g2"),
        ];
        rows.push(row("other/other", "o"));
        let w = sampler_weights(&rows);
        // a member of the 4-group weighs 1/2 of the singleton
        assert!((w[0] / w[4] - 0.5).abs() < 1e-12);
    }

    #[test]
    fn bucket_weights_balance() {
        let rows = vec![
            row("emma/tapo", "a"),
            row("emma/tapo", "b"),
            row("other/other", "c"),
        ];
        assert_eq!(bucket_weights(&rows), vec![0.5, 0.5, 1.0]);
    }

    #[test]
    fn stable_hash_is_sha1_prefix() {
        // sha1("abc") = a9993e364706816aba3e25717850c26c9cd0d89d
        assert_eq!(stable_hash("abc"), 0xa9993e364706816a);
    }
}
