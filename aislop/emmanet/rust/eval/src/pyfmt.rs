//! Python's text formatting where the reports print it (`str(float)`, dict/list reprs, JSON
//! with `indent=1`).

use anyhow::{Context, Result};
use serde_json::Value;
use std::path::Path;

/// `str(x)` / `repr(x)` of a Python float.
pub fn repr(x: f64) -> String {
    if x.is_nan() {
        return "nan".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "inf" } else { "-inf" }.into();
    }
    let a = x.abs();
    if a != 0.0 && !(1e-4..1e16).contains(&a) {
        // python switches to exponent notation: 1e-05, 1e+16
        let s = format!("{x:e}");
        let (m, e) = s.split_once('e').unwrap_or((&s, "0"));
        let e: i32 = e.parse().unwrap_or(0);
        return format!("{m}e{}{:02}", if e < 0 { '-' } else { '+' }, e.abs());
    }
    if x.fract() == 0.0 {
        format!("{x:.1}")
    } else {
        format!("{x}")
    }
}

/// `"-" if x is None else f"{x:.3f}"`
pub fn f3(x: Option<f64>) -> String {
    x.map_or_else(|| "-".into(), |v| format!("{v:.3}"))
}

/// `repr(dict)` of a str -> int mapping (Counter order = insertion order).
pub fn dict_repr(pairs: &[(String, u64)]) -> String {
    let inner: Vec<String> = pairs.iter().map(|(k, v)| format!("'{k}': {v}")).collect();
    format!("{{{}}}", inner.join(", "))
}

/// `repr(list)` of strings.
pub fn list_repr(items: &[String]) -> String {
    let inner: Vec<String> = items.iter().map(|k| format!("'{k}'")).collect();
    format!("[{}]", inner.join(", "))
}

/// `json.dumps(v, indent=1)`
pub fn to_json(v: &Value) -> Result<String> {
    let mut buf = Vec::new();
    let fmt = serde_json::ser::PrettyFormatter::with_indent(b" ");
    let mut ser = serde_json::Serializer::with_formatter(&mut buf, fmt);
    serde::Serialize::serialize(v, &mut ser).context("serialising JSON")?;
    String::from_utf8(buf).context("JSON is not UTF-8")
}

pub fn write_json(path: &Path, v: &Value) -> Result<()> {
    std::fs::write(path, to_json(v)?).with_context(|| format!("writing {}", path.display()))
}

pub fn write_text(path: &Path, s: &str) -> Result<()> {
    std::fs::write(path, s).with_context(|| format!("writing {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn python_reprs() {
        assert_eq!(repr(0.8), "0.8");
        assert_eq!(repr(1.0), "1.0");
        assert_eq!(repr(10.0), "10.0");
        assert_eq!(repr(1e-5), "1e-05");
        assert_eq!(repr(0.0001), "0.0001");
        assert_eq!(
            dict_repr(&[("cat".into(), 352), ("missed".into(), 1)]),
            "{'cat': 352, 'missed': 1}"
        );
        assert_eq!(dict_repr(&[]), "{}");
        assert_eq!(list_repr(&["emma/tapo".into()]), "['emma/tapo']");
        // f-string .3f rounds the binary value half-to-even like Rust
        assert_eq!(format!("{:.3}", 0.0625), "0.062");
        assert_eq!(format!("{:.2}", 0.125), "0.12");
        assert_eq!(format!("{:+.3}", 0.0), "+0.000");
    }
}
