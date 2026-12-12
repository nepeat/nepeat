//! Shared on-disk row format and identity classification for training and evaluation.
use anyhow::{Context, Result, bail};
use serde_json::{Map, Value};
use std::{
    io::{BufRead, BufReader},
    path::Path,
};

pub type Row = Map<String, Value>;

/// Project each object row while its original filename and line number are available.
pub fn read_rows<T>(path: &Path, mut project: impl FnMut(Row) -> Result<T>) -> Result<Vec<T>> {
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
            Value::Object(m) => {
                out.push(project(m).with_context(|| format!("{}:{}", path.display(), n + 1))?)
            }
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
pub fn id_bucket(r: &Row) -> &'static str {
    let src = py_str(r.get("source"), "");
    if get_str(r, "label") == Some("emma") {
        if truthy(r.get("kitten")) {
            return "emma/kitten";
        }
        let st = if truthy(r.get("stratum")) {
            py_str(r.get("stratum"), "")
        } else {
            String::new()
        };
        if st == "protect/tapo" || py_str(r.get("camera"), "").to_lowercase().contains("tapo") {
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
    match get_str(r, "lookalike_tier") {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn buckets_like_train_id() {
        let b = |v: Value| id_bucket(v.as_object().unwrap());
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
}
