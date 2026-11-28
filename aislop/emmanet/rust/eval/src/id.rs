//! Identity evaluation: evaluate.py's `bucket_stats`, `bucket_report` (owner criteria),
//! `bucket_markdown`, `tag_markdown`, `identity_eval`'s report and the older `identity_report`.

use crate::{
    data::{Crop, EMMA_BUCKETS, OTHER_BUCKETS, all_buckets, num_or, truthy},
    np,
    pyfmt::{f3, list_repr, repr},
};
use serde_json::{Map, Value, json};

/// `bucket_stats` (+ `above_thr` when bucket_report adds it).
#[derive(Clone, Debug, PartialEq)]
pub struct Stats {
    pub n: usize,
    pub min: f64,
    pub p5: f64,
    pub median: f64,
    pub mean: f64,
    pub p95: f64,
    pub max: f64,
    pub hist: Vec<u64>,
    pub above_thr: Option<f64>,
}

pub fn bucket_stats(x: &[f64]) -> Option<Stats> {
    if x.is_empty() {
        return None;
    }
    let mut s = x.to_vec();
    s.sort_by(f64::total_cmp);
    let clipped: Vec<f64> = x.iter().map(|v| v.clamp(0.0, 1.0)).collect();
    Some(Stats {
        n: x.len(),
        min: s[0],
        p5: np::percentile_sorted(&s, 5.0)?,
        median: np::median_sorted(&s)?,
        mean: np::mean(x),
        p95: np::percentile_sorted(&s, 95.0)?,
        max: s[s.len() - 1],
        hist: np::histogram(&clipped, &np::linspace(0.0, 1.0, 11)),
        above_thr: None,
    })
}

impl Stats {
    pub fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("n".into(), json!(self.n));
        m.insert("min".into(), json!(self.min));
        m.insert("p5".into(), json!(self.p5));
        m.insert("median".into(), json!(self.median));
        m.insert("mean".into(), json!(self.mean));
        m.insert("p95".into(), json!(self.p95));
        m.insert("max".into(), json!(self.max));
        m.insert("hist_0.1".into(), json!(self.hist));
        if let Some(a) = self.above_thr {
            m.insert("above_thr".into(), json!(a));
        }
        Value::Object(m)
    }
}

fn opt_stats(s: &Option<Stats>) -> Value {
    s.as_ref().map_or(Value::Null, Stats::to_json)
}

fn ordered<T: Clone>(pairs: &[(String, T)], f: impl Fn(&T) -> Value) -> Value {
    Value::Object(pairs.iter().map(|(k, v)| (k.clone(), f(v))).collect())
}

fn frac_at_least(x: &[f64], thr: f64) -> Option<f64> {
    (!x.is_empty()).then(|| x.iter().filter(|&&v| v >= thr).count() as f64 / x.len() as f64)
}

fn short(b: &str) -> &str {
    b.split('/').nth(1).unwrap_or(b)
}

/// The owner's criteria (`bucket_report`'s `c`).
#[derive(Clone, Debug)]
pub struct Criteria {
    pub emma_p5: f64,
    pub emma_median: f64,
    pub emma_recall: f64,
    pub strong_lo: f64,
    pub strong_hi: f64,
    pub strong_gap: f64,
    pub strong_auroc: f64,
    pub strong_far: f64,
    pub diff_p95: f64,
    pub diff_median: f64,
    pub min_n: usize,
}

impl Default for Criteria {
    fn default() -> Self {
        Criteria {
            emma_p5: 0.80,
            emma_median: 0.90,
            emma_recall: 0.95,
            strong_lo: 0.35,
            strong_hi: 0.85,
            strong_gap: 0.15,
            strong_auroc: 0.95,
            strong_far: 0.10,
            diff_p95: 0.20,
            diff_median: 0.10,
            min_n: 10,
        }
    }
}

impl Criteria {
    fn to_json(&self) -> Value {
        json!({"emma_p5": self.emma_p5, "emma_median": self.emma_median, "emma_recall": self.emma_recall,
               "strong_lo": self.strong_lo, "strong_hi": self.strong_hi, "strong_gap": self.strong_gap,
               "strong_auroc": self.strong_auroc, "strong_far": self.strong_far, "diff_p95": self.diff_p95,
               "diff_median": self.diff_median, "min_n": self.min_n})
    }
}

/// `bucket_report`
#[derive(Clone, Debug)]
pub struct BucketReport {
    pub threshold: f64,
    pub buckets: Vec<(String, Option<Stats>)>,
    pub auroc: Vec<(String, Option<f64>)>,
    pub emma_recall: Vec<(String, Option<f64>)>,
    pub false_accept: Vec<(String, Option<f64>)>,
    pub checks: Vec<(String, Option<bool>)>,
    pub why: Vec<(String, String)>,
    pub criteria: Criteria,
}

fn lookup<'a, T>(pairs: &'a [(String, T)], k: &str) -> Option<&'a T> {
    pairs.iter().find(|(kk, _)| kk == k).map(|(_, v)| v)
}

pub fn bucket_report(
    scores: &[f64],
    buckets: &[String],
    threshold: f64,
    c: &Criteria,
) -> BucketReport {
    let of = |k: &str| -> Vec<f64> {
        scores
            .iter()
            .zip(buckets)
            .filter(|(_, b)| b.as_str() == k)
            .map(|(&s, _)| s)
            .collect()
    };
    let is_e = |b: &String| EMMA_BUCKETS.contains(&b.as_str());
    let e: Vec<f64> = scores
        .iter()
        .zip(buckets)
        .filter(|(_, b)| is_e(b))
        .map(|(&s, _)| s)
        .collect();
    let ne: Vec<f64> = scores
        .iter()
        .zip(buckets)
        .filter(|(_, b)| !is_e(b))
        .map(|(&s, _)| s)
        .collect();
    let st: Vec<(String, Option<Stats>)> = all_buckets()
        .map(|k| {
            let v = of(k);
            let s = bucket_stats(&v).map(|mut s| {
                s.above_thr = frac_at_least(&v, threshold);
                s
            });
            (k.to_owned(), s)
        })
        .collect();
    let stat = |k: &str| lookup(&st, k).and_then(Option::as_ref);
    let strong = of("other/strong");
    let mut au: Vec<(String, Option<f64>)> = OTHER_BUCKETS
        .iter()
        .map(|k| (k.to_string(), np::auroc(&e, &of(k))))
        .collect();
    au.push(("all_not_emma".into(), np::auroc(&e, &ne)));
    for k in EMMA_BUCKETS {
        au.push((format!("{k}_vs_strong"), np::auroc(&of(k), &strong)));
    }
    let mut rec: Vec<(String, Option<f64>)> = EMMA_BUCKETS
        .iter()
        .map(|k| (k.to_string(), frac_at_least(&of(k), threshold)))
        .collect();
    let pooled = frac_at_least(&e, threshold);
    rec.push(("pooled".into(), pooled));
    let present: Vec<&str> = EMMA_BUCKETS
        .iter()
        .copied()
        .filter(|k| stat(k).is_some())
        .collect();
    let pr: Vec<f64> = present
        .iter()
        .filter_map(|k| lookup(&rec, k).copied().flatten())
        .collect();
    rec.push((
        "bucket_balanced".into(),
        (!present.is_empty()).then(|| np::mean(&pr)),
    ));
    let far: Vec<(String, Option<f64>)> = OTHER_BUCKETS
        .iter()
        .map(|k| (k.to_string(), frac_at_least(&of(k), threshold)))
        .collect();

    let mut checks = vec![];
    let mut why = vec![];
    // (1) every real Emma picture scores emma with high confidence
    let big: Vec<&str> = present
        .iter()
        .copied()
        .filter(|k| stat(k).is_some_and(|s| s.n >= c.min_n))
        .collect();
    let bad: Vec<String> = big
        .iter()
        .filter(|k| stat(k).is_some_and(|s| s.p5 < c.emma_p5 || s.median < c.emma_median))
        .map(|k| k.to_string())
        .collect();
    let ok1 = bad.is_empty() && pooled.unwrap_or(0.0) >= c.emma_recall;
    checks.push((
        "1_emma_high".to_owned(),
        (!present.is_empty()).then_some(ok1),
    ));
    why.push((
        "1_emma_high".to_owned(),
        if present.is_empty() {
            "no Emma crops".to_owned()
        } else {
            let parts: Vec<String> = present
                .iter()
                .filter_map(|k| {
                    stat(k).map(|s| {
                        format!(
                            "{} p5={:.3} med={:.3} min={:.3} n={}",
                            short(k),
                            s.p5,
                            s.median,
                            s.min,
                            s.n
                        )
                    })
                })
                .collect();
            format!(
                "per Emma bucket (n>={}) need p5>={} and median>={}, pooled recall@thr>={}: {}; pooled recall={}{}",
                c.min_n,
                repr(c.emma_p5),
                repr(c.emma_median),
                repr(c.emma_recall),
                parts.join("; "),
                f3(pooled),
                if bad.is_empty() {
                    String::new()
                } else {
                    format!("; failing: {}", list_repr(&bad))
                }
            )
        },
    ));
    // (2) look-alikes high-ish but clearly below Emma
    match (stat("other/strong"), big.is_empty()) {
        (Some(sg), false) => {
            let emin = big
                .iter()
                .filter_map(|k| stat(k).map(|s| s.median))
                .fold(f64::INFINITY, f64::min);
            let gap = emin - sg.median;
            let a = lookup(&au, "other/strong").copied().flatten();
            let fa = lookup(&far, "other/strong")
                .copied()
                .flatten()
                .unwrap_or(f64::NAN);
            let ok2 = c.strong_lo <= sg.median
                && sg.median <= c.strong_hi
                && gap >= c.strong_gap
                && a.unwrap_or(0.0) >= c.strong_auroc
                && fa <= c.strong_far;
            checks.push(("2_lookalike_between".into(), Some(ok2)));
            why.push((
                "2_lookalike_between".into(),
                format!(
                    "strong median {:.3} in [{}, {}]; gap (lowest Emma-bucket median {:.3} - strong median) = {:.3} >= {}; AUROC emma vs strong {:.4} >= {}; strong accepted as emma {:.3} <= {} (n={})",
                    sg.median,
                    repr(c.strong_lo),
                    repr(c.strong_hi),
                    emin,
                    gap,
                    repr(c.strong_gap),
                    a.unwrap_or(f64::NAN),
                    repr(c.strong_auroc),
                    fa,
                    repr(c.strong_far),
                    sg.n
                ),
            ));
        }
        _ => {
            checks.push(("2_lookalike_between".into(), None));
            why.push((
                "2_lookalike_between".into(),
                "no strong look-alikes in this split".into(),
            ));
        }
    }
    // (3) entirely different-looking cats score low
    let (mut parts, mut ok3) = (vec![], true);
    for k in ["other/different", "other/homecam"] {
        if let Some(s) = stat(k) {
            let ok = s.p95 <= c.diff_p95 && s.median <= c.diff_median;
            ok3 &= ok;
            parts.push(format!(
                "{} median={:.3} p95={:.3} max={:.3} (n={}) {}",
                short(k),
                s.median,
                s.p95,
                s.max,
                s.n,
                if ok { "ok" } else { "FAIL" }
            ));
        }
    }
    checks.push(("3_different_low".into(), (!parts.is_empty()).then_some(ok3)));
    why.push((
        "3_different_low".into(),
        format!(
            "need median<={} and p95<={}: {}",
            repr(c.diff_median),
            repr(c.diff_p95),
            parts.join("; ")
        ),
    ));
    BucketReport {
        threshold,
        buckets: st,
        auroc: au,
        emma_recall: rec,
        false_accept: far,
        checks,
        why,
        criteria: c.clone(),
    }
}

fn opt_num(v: &Option<f64>) -> Value {
    v.map_or(Value::Null, |x| json!(x))
}

impl BucketReport {
    pub fn to_json(&self) -> Value {
        json!({
            "threshold": self.threshold,
            "buckets": ordered(&self.buckets, opt_stats),
            "auroc_emma_vs": ordered(&self.auroc, opt_num),
            "emma_recall": ordered(&self.emma_recall, opt_num),
            "false_accept": ordered(&self.false_accept, opt_num),
            "checks": ordered(&self.checks, |v| v.map_or(Value::Null, Value::Bool)),
            "why": ordered(&self.why, |v| Value::String(v.clone())),
            "criteria": self.criteria.to_json(),
        })
    }

    /// PASS / FAIL / n/a per owner criterion.
    pub fn verdicts(&self) -> Vec<(String, &'static str)> {
        self.checks
            .iter()
            .map(|(k, v)| (k.clone(), verdict(*v)))
            .collect()
    }
}

fn verdict(v: Option<bool>) -> &'static str {
    match v {
        Some(true) => "PASS",
        None => "n/a",
        Some(false) => "FAIL",
    }
}

/// `bucket_markdown`
pub fn bucket_markdown(br: &BucketReport, title: &str) -> Vec<String> {
    let mut out = vec![
        format!("### {title} (threshold {:.3})", br.threshold),
        String::new(),
        "| bucket | n | min | p5 | median | p95 | max | >= thr | AUROC emma vs bucket |".into(),
        "|---|---|---|---|---|---|---|---|---|".into(),
    ];
    for (k, v) in &br.buckets {
        let a = lookup(&br.auroc, k).copied().flatten();
        match v {
            Some(v) => out.push(format!(
                "| {k} | {} | {:.3} | {:.3} | {:.3} | {:.3} | {:.3} | {:.3} | {} |",
                v.n,
                v.min,
                v.p5,
                v.median,
                v.p95,
                v.max,
                v.above_thr.unwrap_or(f64::NAN),
                a.map_or_else(|| "-".to_owned(), |a| format!("{a:.4}"))
            )),
            None => out.push(format!("| {k} | 0 | | | | | | | |")),
        }
    }
    let r = &br.emma_recall;
    let per: Vec<String> = r
        .iter()
        .filter(|(k, v)| k.starts_with("emma/") && v.is_some())
        .map(|(k, v)| format!("{} {:.3}", short(k), v.unwrap_or(f64::NAN)))
        .collect();
    let fa: Vec<String> = br
        .false_accept
        .iter()
        .filter_map(|(k, v)| v.map(|v| format!("{} {v:.3}", short(k))))
        .collect();
    out.extend([
        String::new(),
        format!(
            "Emma recall at threshold: pooled {}, bucket-balanced {}; {}",
            f3(lookup(r, "pooled").copied().flatten()),
            f3(lookup(r, "bucket_balanced").copied().flatten()),
            per.join(", ")
        ),
        String::new(),
        format!(
            "False-accept rate (not-Emma scored >= threshold): {}",
            fa.join(", ")
        ),
        format!(
            "; AUROC Emma vs all not-Emma {}",
            lookup(&br.auroc, "all_not_emma")
                .copied()
                .flatten()
                .map_or_else(|| "-".to_owned(), |a| format!("{a:.4}"))
        ),
        String::new(),
    ]);
    let names = [
        (
            "1_emma_high",
            "(1) every real Emma picture scores emma with high confidence",
        ),
        (
            "2_lookalike_between",
            "(2) look-alikes score high-ish but clearly below Emma",
        ),
        (
            "3_different_low",
            "(3) entirely different-looking cats score low",
        ),
    ];
    for (k, v) in &br.checks {
        let name = names
            .iter()
            .find(|(n, _)| n == k)
            .map_or(k.as_str(), |(_, t)| t);
        let w = lookup(&br.why, k).map_or("", String::as_str);
        out.push(format!("- **{}** {name}: {w}", verdict(*v)));
    }
    out.push(String::new());
    out
}

/// `tag_markdown`: confuser tags (fluffy_light, mono_p) and Emma looks by size.
pub fn tag_markdown(rows: &[Crop], scores: &[f64], thr: f64) -> Vec<String> {
    let ne: Vec<usize> = (0..rows.len()).filter(|&i| !rows[i].is_emma).collect();
    let em: Vec<usize> = (0..rows.len()).filter(|&i| rows[i].is_emma).collect();
    let fl = |i: usize| truthy(rows[i].row.get("fluffy_light"));
    let mono = |i: usize| num_or(&rows[i].row, "mono_p", 0.0) >= 0.7;
    let side = |i: usize| num_or(&rows[i].row, "short_side", 1e9);
    let near = |i: usize| rows[i].bucket == "other/near";
    let sel = |ix: &[usize], f: &dyn Fn(usize) -> bool| -> Vec<usize> {
        ix.iter().copied().filter(|&i| f(i)).collect()
    };
    let groups: Vec<(&str, Vec<usize>)> = vec![
        ("not-Emma fluffy_light", sel(&ne, &fl)),
        ("not-Emma mono_p>=0.7 (greyscale/IR look)", sel(&ne, &mono)),
        (
            "not-Emma fluffy_light & mono",
            sel(&ne, &|i| fl(i) && mono(i)),
        ),
        (
            "not-Emma near & fluffy_light",
            sel(&ne, &|i| near(i) && fl(i)),
        ),
        (
            "not-Emma near & not fluffy_light",
            sel(&ne, &|i| near(i) && !fl(i)),
        ),
        (
            "not-Emma other (all tiers) short_side<64",
            sel(&ne, &|i| side(i) < 64.0),
        ),
        ("Emma short_side<64", sel(&em, &|i| side(i) < 64.0)),
        (
            "Emma short_side 64-128",
            sel(&em, &|i| (64.0..128.0).contains(&side(i))),
        ),
    ];
    let mut out = vec![
        "### Confuser tags and Emma looks".to_owned(),
        String::new(),
        "| group | n | min | median | p95 | max | >= thr |".into(),
        "|---|---|---|---|---|---|---|".into(),
    ];
    for (k, ix) in groups {
        let v: Vec<f64> = ix.iter().map(|&i| scores[i]).collect();
        match bucket_stats(&v) {
            None => out.push(format!("| {k} | 0 | | | | | |")),
            Some(s) => out.push(format!(
                "| {k} | {} | {:.3} | {:.3} | {:.3} | {:.3} | {:.3} |",
                s.n,
                s.min,
                s.median,
                s.p95,
                s.max,
                frac_at_least(&v, thr).unwrap_or(f64::NAN)
            )),
        }
    }
    out.push(String::new());
    out
}

/// What `identity_eval` writes (minus the pictures).
pub struct IdEval {
    pub json: Value,
    pub markdown: String,
    pub report: BucketReport,
    pub report_v1: Option<BucketReport>,
}

pub struct IdEvalInput<'a> {
    pub rows: &'a [Crop],
    pub scores: &'a [f64],
    pub split: &'a str,
    pub note: Option<&'a str>,
    pub weights: &'a str,
    pub t: Option<f64>,
    pub threshold: f64,
    pub threshold_given: bool,
    pub criteria: &'a Criteria,
    /// `--extra-pool`: scores of train strong look-alikes from cross-validation folds (oof_strong.jsonl)
    pub extra_pool: &'a [f64],
    /// `--causal`: the causal shortcut checks ([`crate::causal::causal_checks`]'s dict)
    pub causal: Option<&'a Value>,
}

pub fn identity_eval(a: &IdEvalInput) -> IdEval {
    let b: Vec<String> = a.rows.iter().map(|r| r.bucket.clone()).collect();
    let br = bucket_report(a.scores, &b, a.threshold, a.criteria);
    let mut neg: Vec<(f64, &Crop)> = a
        .scores
        .iter()
        .copied()
        .zip(a.rows)
        .filter(|(_, r)| !r.is_emma)
        .collect();
    neg.sort_by(|x, y| y.0.total_cmp(&x.0));
    let mut pos: Vec<(f64, &Crop)> = a
        .scores
        .iter()
        .copied()
        .zip(a.rows)
        .filter(|(_, r)| r.is_emma)
        .collect();
    pos.sort_by(|x, y| x.0.total_cmp(&y.0));
    let ext = |v: &[(f64, &Crop)]| -> Value {
        Value::Array(
            v.iter()
                .take(30)
                .map(|(s, r)| json!({"path": r.path, "bucket": r.bucket, "score": np::round_py(*s, 4)}))
                .collect(),
        )
    };
    let mut rep = Map::new();
    rep.insert("weights".into(), json!(a.weights));
    rep.insert("split".into(), json!(a.split));
    rep.insert("T".into(), opt_num(&a.t));
    rep.insert("threshold".into(), json!(a.threshold));
    rep.insert("report".into(), br.to_json());
    rep.insert("top_not_emma".into(), ext(&neg));
    rep.insert("lowest_emma".into(), ext(&pos));
    let mut md = vec![
        format!("# Emma identity on {} crops", a.split),
        String::new(),
        format!(
            "weights: {}  (T={:.3}, threshold={:.3}{}",
            a.weights,
            a.t.unwrap_or(1.0),
            a.threshold,
            if a.threshold_given {
                ", threshold given on the command line)"
            } else {
                ", both chosen on val)"
            }
        ),
        String::new(),
    ];
    if let Some(n) = a.note {
        md.extend([format!("Note: {n}."), String::new()]);
        rep.insert("note".into(), json!(n));
    }
    md.extend(bucket_markdown(&br, &format!("{} split", a.split)));
    let mut report_v1 = None;
    if a.rows
        .iter()
        .any(|r| !r.is_emma && r.row.contains_key("lookalike_tier_v1"))
    {
        let bv1: Vec<String> = a.rows.iter().map(Crop::bucket_v1).collect();
        if bv1 != b {
            let br1 = bucket_report(a.scores, &bv1, a.threshold, a.criteria);
            rep.insert("report_v1_tiers".into(), br1.to_json());
            md.extend(bucket_markdown(
                &br1,
                &format!(
                    "{} split, buckets by the v1 look-alike tiers (lookalike_tier_v1)",
                    a.split
                ),
            ));
            report_v1 = Some(br1);
        }
    }
    md.extend(tag_markdown(a.rows, a.scores, a.threshold));
    if !a.extra_pool.is_empty() {
        let pv = a.extra_pool;
        let es: Vec<f64> = a
            .scores
            .iter()
            .zip(&b)
            .filter(|(_, b)| b.starts_with("emma/"))
            .map(|(&s, _)| s)
            .collect();
        let mut allv = pv.to_vec();
        allv.extend(
            a.scores
                .iter()
                .zip(&b)
                .filter(|(_, b)| b.as_str() == "other/strong")
                .map(|(&s, _)| s),
        );
        let (oof, sp) = (bucket_stats(pv), bucket_stats(&allv));
        let au = np::auroc(&es, &allv);
        let above = frac_at_least(&allv, a.threshold);
        rep.insert(
            "strong_pool".into(),
            json!({"oof": opt_stats(&oof), "oof_plus_test": opt_stats(&sp), "auroc_test_emma_vs_pool": au, "above_thr": above}),
        );
        if let (Some(o), Some(sp)) = (oof, sp) {
            md.extend([
                "### Strong look-alikes, larger pool (LABELLED: train strong crops scored out-of-fold by cross-validation models that never saw them, plus the test strong crops)".to_owned(),
                String::new(),
                format!(
                    "- out-of-fold train strong crops: n={} median={:.3} p5={:.3} p95={:.3} max={:.3}",
                    o.n, o.median, o.p5, o.p95, o.max
                ),
                format!(
                    "- pool (OOF + test strong): n={} min={:.3} p5={:.3} median={:.3} p95={:.3} max={:.3}; >= threshold {:.3}; AUROC test Emma vs pool {:.4}",
                    sp.n,
                    sp.min,
                    sp.p5,
                    sp.median,
                    sp.p95,
                    sp.max,
                    above.unwrap_or(f64::NAN),
                    au.unwrap_or(f64::NAN)
                ),
                "- caveat: OOF scores come from fold models (same recipe, different weights), not from the final checkpoint.".to_owned(),
                String::new(),
            ]);
        }
    }
    if let Some(c) = a.causal {
        rep.insert("causal".into(), c.clone());
        let title = if a.note.is_some() {
            format!("{} donors; Emma scenes and Emma crops from test", a.split)
        } else {
            a.split.to_owned()
        };
        md.extend(crate::causal::causal_markdown(c, &title));
    }
    md.extend([
        "Files: report_id.json, report_id.md, id_scores.jsonl, causal_trace.json with --causal (written by \
         emmanet-eval; evaluate.py's contact sheets, histograms, clean-plate JPEGs and occlusion figure are not \
         ported)"
            .to_owned(),
        String::new(),
    ]);
    IdEval {
        json: Value::Object(rep),
        markdown: md.join("\n"),
        report: br,
        report_v1,
    }
}

/// evaluate.py's older `identity_report` (emma / look-alike / other, AP, the spec checks), as
/// `evaluate --skip idb` puts it into report.json.
pub fn identity_report(
    scores: &[f64],
    is_emma: &[bool],
    is_lookalike: &[bool],
    threshold: f64,
    sources: Option<&[String]>,
) -> Value {
    let (min_recall, emma_high, other_low, lookalike_gap) = (0.95, 0.8, 0.3, 0.1);
    let n = scores.len();
    let e: Vec<bool> = is_emma.to_vec();
    let lk: Vec<bool> = (0..n).map(|i| is_lookalike[i] && !e[i]).collect();
    let ot: Vec<bool> = (0..n).map(|i| !e[i] && !lk[i]).collect();
    let pick = |m: &[bool]| -> Vec<f64> { (0..n).filter(|&i| m[i]).map(|i| scores[i]).collect() };
    let (se, sl, so) = (pick(&e), pick(&lk), pick(&ot));
    let not_e: Vec<bool> = e.iter().map(|v| !v).collect();
    let sne = pick(&not_e);
    let (be, bl, bo) = (bucket_stats(&se), bucket_stats(&sl), bucket_stats(&so));
    let med = |b: &Option<Stats>| b.as_ref().map(|s| s.median);
    let (me, ml, mo) = (med(&be), med(&bl), med(&bo));
    let rec = frac_at_least(&se, threshold);
    let called: Vec<bool> = scores.iter().map(|&s| s >= threshold).collect();
    let n_called = called.iter().filter(|&&c| c).count();
    let prec = (n_called > 0)
        .then(|| (0..n).filter(|&i| called[i] && e[i]).count() as f64 / n_called as f64);
    let order = match (me, mo) {
        (Some(a), Some(c)) => Some(a > c && ml.is_none_or(|b| a > b && b > c)),
        _ => None,
    };
    let mut checks = Map::new();
    checks.insert(
        format!("emma_recall>={}", repr(min_recall)),
        json!(rec.map(|r| r >= min_recall)),
    );
    checks.insert(
        format!("emma_p5>={}", repr(emma_high)),
        json!(be.as_ref().map(|s| s.p5 >= emma_high)),
    );
    checks.insert("median_order_emma>lookalike>other".into(), json!(order));
    checks.insert(
        format!("median_gap_emma-lookalike>={}", repr(lookalike_gap)),
        json!(me.zip(ml).map(|(a, b)| a - b >= lookalike_gap)),
    );
    checks.insert(
        format!("other_p95<={}", repr(other_low)),
        json!(bo.as_ref().map(|s| s.p95 <= other_low)),
    );
    let mut rep = Map::new();
    rep.insert("threshold".into(), json!(threshold));
    rep.insert(
        "buckets".into(),
        json!({"emma": opt_stats(&be), "lookalike": opt_stats(&bl), "other": opt_stats(&bo)}),
    );
    rep.insert(
        "at_threshold".into(),
        json!({"emma_recall": rec, "lookalike_called_emma": frac_at_least(&sl, threshold),
               "other_called_emma": frac_at_least(&so, threshold), "precision_vs_all": prec}),
    );
    rep.insert(
        "auroc".into(),
        json!({"emma_vs_lookalike": np::auroc(&se, &sl), "emma_vs_other": np::auroc(&se, &so),
               "emma_vs_all": np::auroc(&se, &sne)}),
    );
    rep.insert(
        "ap_emma_vs_all".into(),
        json!(np::average_precision(&se, &sne)),
    );
    rep.insert("checks".into(), Value::Object(checks));
    if ml.is_none() {
        rep.insert(
            "checks_note".into(),
            json!("no look-alike samples in this split: look-alike checks not evaluated"),
        );
    }
    if let Some(src) = sources {
        let mut ks: Vec<&String> = (0..n).filter(|&i| e[i]).map(|i| &src[i]).collect();
        ks.sort();
        ks.dedup();
        let of = |k: &String| -> Vec<f64> {
            (0..n)
                .filter(|&i| e[i] && &src[i] == k)
                .map(|i| scores[i])
                .collect()
        };
        rep.insert(
            "emma_by_source".into(),
            Value::Object(
                ks.iter()
                    .map(|k| ((*k).clone(), opt_stats(&bucket_stats(&of(k)))))
                    .collect(),
            ),
        );
        rep.insert(
            "recall_by_source".into(),
            Value::Object(
                ks.iter()
                    .map(|k| ((*k).clone(), opt_num(&frac_at_least(&of(k), threshold))))
                    .collect(),
            ),
        );
    }
    Value::Object(rep)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stats_and_report_small_case() {
        // two Emma buckets of 10, a strong bucket of 3, different of 4
        let mut s = vec![];
        let mut b = vec![];
        for i in 0..10 {
            s.push(0.95 + f64::from(i) * 0.001);
            b.push("emma/tapo".to_owned());
            s.push(0.9 + f64::from(i) * 0.002);
            b.push("emma/adult_photo".to_owned());
        }
        for v in [0.5, 0.6, 0.7] {
            s.push(v);
            b.push("other/strong".to_owned());
        }
        for v in [0.01, 0.02, 0.03, 0.9] {
            s.push(v);
            b.push("other/different".to_owned());
        }
        let r = bucket_report(&s, &b, 0.82, &Criteria::default());
        let st = |k: &str| lookup(&r.buckets, k).cloned().flatten();
        let d = st("other/different").unwrap_or_else(|| panic!("different"));
        assert_eq!(d.n, 4);
        assert_eq!(d.median, 0.025);
        assert_eq!(d.hist, vec![3, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
        assert_eq!(d.above_thr, Some(0.25));
        // emma vs different: 60 wins over the three low ones; vs 0.9: 10 tapo wins, 9 adult wins
        // and one tie (the adult photo at exactly 0.9) -> 79.5 / 80
        let a = lookup(&r.auroc, "other/different").copied().flatten();
        assert_eq!(a, Some(79.5 / 80.0));
        assert_eq!(
            lookup(&r.emma_recall, "pooled").copied().flatten(),
            Some(1.0)
        );
        // (3) fails: different p95 = 0.9 - (1 - 0.85)*(0.9-0.03) ...
        assert_eq!(
            lookup(&r.checks, "3_different_low").copied().flatten(),
            Some(false)
        );
        assert_eq!(
            lookup(&r.checks, "1_emma_high").copied().flatten(),
            Some(true)
        );
        // strong median 0.6 in [0.35, 0.85], gap = 0.909 - 0.6 >= 0.15, AUROC 1, FAR 0
        assert_eq!(
            lookup(&r.checks, "2_lookalike_between").copied().flatten(),
            Some(true)
        );
        let md = bucket_markdown(&r, "t");
        assert!(md.iter().any(|l| l.starts_with("| other/homecam | 0 |")));
    }
}
