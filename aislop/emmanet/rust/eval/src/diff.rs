//! Numeric comparison of two JSON reports (the parity gates): every number leaf present in
//! both, its absolute difference, and what is only on one side or differs in kind.

use serde_json::Value;

#[derive(Clone, Debug, Default)]
pub struct Diff {
    /// (path, a, b, |a-b|) for every number in both
    pub numbers: Vec<(String, f64, f64, f64)>,
    /// paths with a different non-number value (bool, string, null vs number, ...)
    pub other: Vec<(String, String, String)>,
    pub only_a: Vec<String>,
    pub only_b: Vec<String>,
}

fn walk(a: &Value, b: &Value, path: &str, skip: &[String], d: &mut Diff) {
    let last = path.rsplit('.').next().unwrap_or(path);
    let key = last.split('[').next().unwrap_or(last);
    if skip.iter().any(|s| s == key || s == path) {
        return;
    }
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            let (x, y) = (
                x.as_f64().unwrap_or(f64::NAN),
                y.as_f64().unwrap_or(f64::NAN),
            );
            d.numbers.push((path.to_owned(), x, y, (x - y).abs()));
        }
        (Value::Object(x), Value::Object(y)) => {
            for (k, v) in x {
                let p = if path.is_empty() {
                    k.clone()
                } else {
                    format!("{path}.{k}")
                };
                match y.get(k) {
                    Some(w) => walk(v, w, &p, skip, d),
                    None => d.only_a.push(p),
                }
            }
            for k in y.keys().filter(|k| !x.contains_key(*k)) {
                d.only_b.push(if path.is_empty() {
                    k.clone()
                } else {
                    format!("{path}.{k}")
                });
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            for (i, (v, w)) in x.iter().zip(y).enumerate() {
                walk(v, w, &format!("{path}[{i}]"), skip, d);
            }
            if x.len() != y.len() {
                d.other.push((
                    format!("{path}.len"),
                    x.len().to_string(),
                    y.len().to_string(),
                ));
            }
        }
        (x, y) if x == y => {}
        (x, y) => d
            .other
            .push((path.to_owned(), x.to_string(), y.to_string())),
    }
}

pub fn diff(a: &Value, b: &Value, skip: &[String]) -> Diff {
    let mut d = Diff::default();
    walk(a, b, "", skip, &mut d);
    d
}

impl Diff {
    pub fn max_abs(&self) -> f64 {
        self.numbers.iter().map(|x| x.3).fold(0.0, f64::max)
    }

    /// Markdown summary: counts, max difference, every number above `tol`, every other mismatch.
    pub fn markdown(&self, tol: f64, limit: usize) -> String {
        let over: Vec<&(String, f64, f64, f64)> =
            self.numbers.iter().filter(|x| x.3 > tol).collect();
        let mut o = vec![format!(
            "{} numbers compared, max |a-b| = {:.3e}, {} above {tol:e}; {} other mismatches; {} only in A, {} only in B",
            self.numbers.len(),
            self.max_abs(),
            over.len(),
            self.other.len(),
            self.only_a.len(),
            self.only_b.len()
        )];
        if !over.is_empty() {
            o.extend([
                "".into(),
                "| path | A | B | abs diff |".into(),
                "|---|---|---|---|".into(),
            ]);
            let mut v = over.clone();
            v.sort_by(|x, y| y.3.total_cmp(&x.3));
            for (p, a, b, d) in v.iter().take(limit) {
                o.push(format!("| {p} | {a} | {b} | {d:.3e} |"));
            }
            if v.len() > limit {
                o.push(format!("| ... {} more | | | |", v.len() - limit));
            }
        }
        if !self.other.is_empty() {
            o.extend(["".into(), "| path | A | B |".into(), "|---|---|---|".into()]);
            for (p, a, b) in self.other.iter().take(limit) {
                let cut = |s: &str| s.chars().take(160).collect::<String>();
                o.push(format!("| {p} | {} | {} |", cut(a), cut(b)));
            }
        }
        for (name, v) in [("only in A", &self.only_a), ("only in B", &self.only_b)] {
            if !v.is_empty() {
                o.push(format!(
                    "\n{name}: {}",
                    v.iter().take(limit).cloned().collect::<Vec<_>>().join(", ")
                ));
            }
        }
        o.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_numbers_kinds_and_keys() {
        let a = json!({"x": 1.0, "y": {"z": [1, 2], "w": true}, "a": 1, "s": "p"});
        let b = json!({"x": 1.00005, "y": {"z": [1, 3], "w": false}, "b": 2, "s": "q"});
        let d = diff(&a, &b, &["s".into()]);
        assert_eq!(d.numbers.len(), 3);
        assert!((d.max_abs() - 1.0).abs() < 1e-12);
        assert_eq!(d.other.len(), 1);
        assert_eq!(d.only_a, vec!["a".to_owned()]);
        assert_eq!(d.only_b, vec!["b".to_owned()]);
    }
}
