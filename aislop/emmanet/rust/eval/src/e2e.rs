//! End to end (detector + identity over the test images): evaluate.py's `match`, `end_to_end`
//! and the end-to-end part of `to_markdown`.

use crate::data::Record;
use serde_json::{Map, Value, json};

pub const TIERS: [&str; 3] = ["animal", "cat", "emma"];

/// `labels.is_a`: emma is_a cat is_a animal.
pub fn is_a(label: &str, tier: &str) -> bool {
    let mut l = Some(label);
    while let Some(x) = l {
        if x == tier {
            return true;
        }
        l = match x {
            "emma" => Some("cat"),
            "cat" => Some("animal"),
            _ => None,
        };
    }
    false
}

/// evaluate.iou (no epsilon)
pub fn iou(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    let w = a[2].min(b[2]) - a[0].max(b[0]);
    let h = a[3].min(b[3]) - a[1].max(b[1]);
    let inter = w.max(0.0) * h.max(0.0);
    let u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    if u > 0.0 { inter / u } else { 0.0 }
}

/// One prediction of the pipeline (rounded box, rounded conf, final label).
#[derive(Clone, Debug)]
pub struct E2eDet {
    pub xyxy: [f64; 4],
    pub det_conf: f64,
    pub emma_score: Option<f64>,
    pub label: String,
}

/// evaluate.match: greedy, class-agnostic, by prediction confidence; a later GT with an equal
/// IoU wins (`v >= best`).
pub fn match_greedy(
    preds: &[E2eDet],
    gts: &[[f64; 4]],
    thr: f64,
) -> Vec<(Option<usize>, Option<usize>)> {
    let mut order: Vec<usize> = (0..preds.len()).collect();
    order.sort_by(|&a, &b| preds[b].det_conf.total_cmp(&preds[a].det_conf));
    let mut used = vec![false; gts.len()];
    let mut pairs = vec![];
    for pi in order {
        let (mut best, mut bi) = (thr, None);
        for (gi, g) in gts.iter().enumerate() {
            if used[gi] {
                continue;
            }
            let v = iou(&preds[pi].xyxy, g);
            if v >= best {
                best = v;
                bi = Some(gi);
            }
        }
        if let Some(b) = bi {
            used[b] = true;
        }
        pairs.push((Some(pi), bi));
    }
    pairs.extend(
        (0..gts.len())
            .filter(|&g| !used[g])
            .map(|g| (None, Some(g))),
    );
    pairs
}

fn inc(c: &mut Vec<(String, Vec<(String, u64)>)>, g: &str, p: &str) {
    let row = match c.iter().position(|(k, _)| k == g) {
        Some(i) => &mut c[i].1,
        None => {
            c.push((g.to_owned(), vec![]));
            let last = c.len() - 1;
            &mut c[last].1
        }
    };
    match row.iter_mut().find(|(k, _)| k == p) {
        Some((_, v)) => *v += 1,
        None => row.push((p.to_owned(), 1)),
    }
}

fn get(c: &[(String, Vec<(String, u64)>)], g: &str, p: &str) -> u64 {
    c.iter()
        .find(|(k, _)| k == g)
        .and_then(|(_, r)| r.iter().find(|(k, _)| k == p))
        .map_or(0, |(_, v)| *v)
}

/// evaluate.end_to_end on precomputed predictions (one list per record).
pub fn end_to_end(recs: &[Record], preds: &[Vec<E2eDet>], iou_thr: f64, threshold: f64) -> Value {
    let mut conf: Vec<(String, Vec<(String, u64)>)> = vec![];
    let (mut tp, mut fp, mut fn_) = ([0u64; 3], [0u64; 3], [0u64; 3]);
    let mut per_img = vec![];
    for (r, dets) in recs.iter().zip(preds) {
        let gts: Vec<&crate::data::GtBox> = r.boxes.iter().flatten().collect();
        let gxy: Vec<[f64; 4]> = gts.iter().map(|g| g.xyxy).collect();
        for (pi, gi) in match_greedy(dets, &gxy, iou_thr) {
            let p = pi.map(|i| dets[i].label.as_str());
            let g = gi.map(|i| gts[i].label.as_str());
            inc(&mut conf, g.unwrap_or("none"), p.unwrap_or("missed"));
            for (t, tier) in TIERS.iter().enumerate() {
                let pt = p.is_some_and(|p| is_a(p, tier));
                let gt = g.is_some_and(|g| is_a(g, tier));
                if pt && gt {
                    tp[t] += 1;
                } else if pt {
                    fp[t] += 1;
                } else if gt {
                    fn_[t] += 1;
                }
            }
        }
        per_img.push(
            json!({"path": r.path, "gt": gts.iter().map(|g| g.label.clone()).collect::<Vec<_>>(),
                            "pred": dets.iter().map(|d| d.label.clone()).collect::<Vec<_>>()}),
        );
    }
    let mut tiers = Map::new();
    for (t, tier) in TIERS.iter().enumerate() {
        let p = (tp[t] + fp[t] > 0).then(|| tp[t] as f64 / (tp[t] + fp[t]) as f64);
        let rc = (tp[t] + fn_[t] > 0).then(|| tp[t] as f64 / (tp[t] + fn_[t]) as f64);
        // python: 2 p r / (p + r) if p and rc else None (0.0 is falsy)
        let f1 = match (p, rc) {
            (Some(p), Some(r)) if p != 0.0 && r != 0.0 => Some(2.0 * p * r / (p + r)),
            _ => None,
        };
        tiers.insert(
            (*tier).into(),
            json!({"tp": tp[t], "fp": fp[t], "fn": fn_[t], "precision": p, "recall": rc, "f1": f1}),
        );
    }
    let cj: Map<String, Value> = conf
        .iter()
        .map(|(g, row)| {
            (
                g.clone(),
                Value::Object(row.iter().map(|(p, v)| (p.clone(), json!(v))).collect()),
            )
        })
        .collect();
    json!({
        "images": recs.len(), "iou": iou_thr, "tiers": tiers, "confusion_gt_by_pred": cj,
        "emma_vs_cat": {"emma_called_cat": get(&conf, "emma", "cat"), "emma_called_emma": get(&conf, "emma", "emma"),
                        "cat_called_emma": get(&conf, "cat", "emma"), "cat_called_cat": get(&conf, "cat", "cat")},
        "per_image": per_img,
        "emma_threshold": threshold,
    })
}

/// The end-to-end section of evaluate.to_markdown.
pub fn markdown(e: &Value) -> String {
    let f = |v: Option<&Value>| {
        v.and_then(Value::as_f64)
            .map_or_else(|| "-".to_owned(), |x| format!("{x:.3}"))
    };
    let mut out = vec![
        "# emmanet evaluation (test split)".to_owned(),
        String::new(),
        format!(
            "## End-to-end ({} images, IoU {})",
            e.get("images").map_or(String::new(), Value::to_string),
            e.get("iou")
                .and_then(Value::as_f64)
                .map_or(String::new(), crate::pyfmt::repr)
        ),
        String::new(),
        "| tier | TP | FP | FN | precision | recall |".into(),
        "|---|---|---|---|---|---|".into(),
    ];
    if let Some(Value::Object(t)) = e.get("tiers") {
        for (k, v) in t {
            let n = |x: &str| v.get(x).map_or(String::new(), Value::to_string);
            out.push(format!(
                "| {k} | {} | {} | {} | {} | {} |",
                n("tp"),
                n("fp"),
                n("fn"),
                f(v.get("precision")),
                f(v.get("recall"))
            ));
        }
    }
    let cols = ["emma", "cat", "animal", "missed"];
    out.extend([
        String::new(),
        "Confusion (rows = ground truth, cols = prediction):".into(),
        String::new(),
        format!("| gt \\ pred | {} |", cols.join(" | ")),
        format!("{}|", "|---".repeat(cols.len() + 1)),
    ]);
    for g in ["emma", "cat", "animal", "none"] {
        let row = e.get("confusion_gt_by_pred").and_then(|c| c.get(g));
        let cells: Vec<String> = cols
            .iter()
            .map(|c| {
                row.and_then(|r| r.get(*c))
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
                    .to_string()
            })
            .collect();
        out.push(format!("| {g} | {} |", cells.join(" | ")));
    }
    out.push(String::new());
    out.join("\n") + "\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(xyxy: [f64; 4], c: f64, l: &str) -> E2eDet {
        E2eDet {
            xyxy,
            det_conf: c,
            emma_score: None,
            label: l.into(),
        }
    }

    #[test]
    fn greedy_match_and_tiers() {
        let gts = [[0.0, 0.0, 10.0, 10.0], [0.0, 0.0, 10.0, 10.0]];
        // equal IoU with both GTs: the later GT wins (v >= best)
        let p = [d([0.0, 0.0, 10.0, 10.0], 0.9, "emma")];
        let m = match_greedy(&p, &gts, 0.5);
        assert_eq!(m, vec![(Some(0), Some(1)), (None, Some(0))]);
        assert!(is_a("emma", "animal") && is_a("cat", "cat") && !is_a("cat", "emma"));
        let rec = Record {
            path: "x.jpg".into(),
            source: "s".into(),
            label: "emma".into(),
            boxes: Some(vec![crate::data::GtBox {
                xyxy: [0.0, 0.0, 10.0, 10.0],
                label: "emma".into(),
            }]),
            review: None,
            group: None,
            meta: Map::new(),
        };
        // a cat call on an emma box: TP for animal and cat, FN for emma; plus one false animal
        let preds = vec![vec![
            d([0.0, 0.0, 10.0, 10.0], 0.9, "cat"),
            d([50.0, 50.0, 60.0, 60.0], 0.5, "animal"),
        ]];
        let r = end_to_end(&[rec], &preds, 0.5, 0.82);
        let t = |tier: &str, k: &str| r["tiers"][tier][k].as_u64().unwrap_or(99);
        assert_eq!(
            (t("animal", "tp"), t("animal", "fp"), t("animal", "fn")),
            (1, 1, 0)
        );
        assert_eq!((t("cat", "tp"), t("cat", "fp"), t("cat", "fn")), (1, 0, 0));
        assert_eq!(
            (t("emma", "tp"), t("emma", "fp"), t("emma", "fn")),
            (0, 0, 1)
        );
        assert_eq!(r["confusion_gt_by_pred"]["emma"]["cat"], 1);
        assert_eq!(r["confusion_gt_by_pred"]["none"]["animal"], 1);
        assert!(r["tiers"]["emma"]["f1"].is_null());
    }
}
