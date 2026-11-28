//! Model selection and calibration on val (train_id.balanced_bce / fit_temperature /
//! choose_threshold) and the small statistics they need (evaluate.auroc, numpy percentile).

/// numpy's float32 sigmoid of logit / T: 1 / (1 + exp(-x)), in f32.
pub fn score(logit: f32, t: f64) -> f32 {
    let x = logit / t as f32;
    1.0 / (1.0 + (-x).exp())
}

/// BCE with logits, numerically stable (torch's formula).
pub fn bce(x: f64, t: f64) -> f64 {
    x.max(0.0) - x * t + (-x.abs()).exp().ln_1p()
}

fn sigmoid(x: f64) -> f64 {
    1.0 / (1.0 + (-x).exp())
}

/// Weighted mean BCE of logit / T against the soft targets.
pub fn weighted_bce(logits: &[f32], targets: &[f64], w: &[f64], t: f64) -> f64 {
    let (mut s, mut sw) = (0.0, 0.0);
    for ((&l, &y), &wi) in logits.iter().zip(targets).zip(w) {
        s += wi * bce(l as f64 / t, y);
        sw += wi;
    }
    s / sw.max(1e-300)
}

/// The temperature T minimising the weighted BCE of logit / T (exact 1-D minimum: Newton on
/// u = 1/T, where the loss is convex), clamped to [0.25, 4] like train_id.fit_temperature.
pub fn fit_temperature(logits: &[f32], targets: &[f64], w: &[f64]) -> f64 {
    let mut u = 1.0f64;
    for _ in 0..100 {
        let (mut g, mut h) = (0.0, 0.0);
        for ((&l, &y), &wi) in logits.iter().zip(targets).zip(w) {
            let l = l as f64;
            let p = sigmoid(u * l);
            g += wi * (p - y) * l;
            h += wi * p * (1.0 - p) * l * l;
        }
        if h <= 1e-300 {
            break;
        }
        let step = (g / h).clamp(-0.5 * u.abs().max(1e-3), 0.5 * u.abs().max(1e-3));
        u -= step;
        if step.abs() < 1e-13 {
            break;
        }
    }
    if !(u.is_finite() && u > 0.0) {
        return 1.0;
    }
    (1.0 / u).clamp(0.25, 4.0)
}

/// numpy.percentile (linear method).
pub fn percentile(v: &[f64], q: f64) -> f64 {
    let mut s = v.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    if s.is_empty() {
        return f64::NAN;
    }
    let pos = (s.len() - 1) as f64 * q / 100.0;
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(s.len() - 1);
    let f = pos - lo as f64;
    s[lo] + (s[hi] - s[lo]) * f
}

pub fn median(v: &[f64]) -> f64 {
    percentile(v, 50.0)
}

/// train_id.choose_threshold: q_e = the highest t on linspace(0.30, 0.99, 691) whose
/// bucket-balanced Emma recall is >= target; q_n = the highest p99 of the not-Emma buckets
/// (n >= 5); halfway between them when q_n < q_e, else q_e; clipped to [0.5, 0.95].
/// rows: (is_emma, bucket) per score.
pub fn choose_threshold(scores: &[f32], rows: &[(bool, &str)], target_recall: f64) -> f64 {
    let (lo, hi) = (0.5, 0.95);
    let emma: Vec<(f64, &str)> = scores
        .iter()
        .zip(rows)
        .filter(|(_, r)| r.0)
        .map(|(&s, r)| (s as f64, r.1))
        .collect();
    if emma.is_empty() {
        return 0.5;
    }
    let mut cnt: std::collections::HashMap<&str, usize> = Default::default();
    for (_, b) in &emma {
        *cnt.entry(b).or_default() += 1;
    }
    let bw: Vec<f64> = emma.iter().map(|(_, b)| 1.0 / cnt[b] as f64).collect();
    let tot: f64 = bw.iter().sum();
    let mut q_e = lo;
    let step = (0.99 - 0.30) / 690.0;
    for i in 0..691 {
        let t = if i == 690 {
            0.99
        } else {
            0.30 + i as f64 * step
        };
        let rec: f64 = emma
            .iter()
            .zip(&bw)
            .filter(|((s, _), _)| *s >= t)
            .map(|(_, w)| w)
            .sum::<f64>()
            / tot;
        if rec >= target_recall {
            q_e = t;
        }
    }
    let mut nb: std::collections::BTreeMap<&str, Vec<f64>> = Default::default();
    for (&s, r) in scores.iter().zip(rows).filter(|(_, r)| !r.0) {
        nb.entry(r.1).or_default().push(s as f64);
    }
    let q_n = nb
        .values()
        .filter(|v| v.len() >= 5)
        .map(|v| percentile(v, 99.0))
        .fold(0.0, f64::max);
    let thr = if q_n < q_e { (q_e + q_n) / 2.0 } else { q_e };
    thr.clamp(lo, hi)
}

/// evaluate.auroc: Mann-Whitney U with ties counted as 1/2.
pub fn auroc(pos: &[f64], neg: &[f64]) -> Option<f64> {
    if pos.is_empty() || neg.is_empty() {
        return None;
    }
    let mut all: Vec<(f64, bool)> = pos
        .iter()
        .map(|&v| (v, true))
        .chain(neg.iter().map(|&v| (v, false)))
        .collect();
    all.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut rank_pos = 0.0;
    let mut i = 0;
    while i < all.len() {
        let mut j = i;
        while j + 1 < all.len() && all[j + 1].0 == all[i].0 {
            j += 1;
        }
        let r = (i + j) as f64 / 2.0 + 1.0;
        rank_pos += r * all[i..=j].iter().filter(|x| x.1).count() as f64;
        i = j + 1;
    }
    let (np, nn) = (pos.len() as f64, neg.len() as f64);
    Some((rank_pos - np * (np + 1.0) / 2.0) / (np * nn))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bce_matches_the_naive_formula() {
        for &(x, t) in &[(0.3f64, 0.97), (-4.0, 0.03), (12.0, 0.5)] {
            let p: f64 = 1.0 / (1.0 + (-x).exp());
            let naive = -(t * p.ln() + (1.0 - t) * (1.0 - p).ln());
            assert!((bce(x, t) - naive).abs() < 1e-9);
        }
    }

    #[test]
    fn temperature_is_the_minimum() {
        // logits twice too confident for their targets -> T about 2
        let logits: Vec<f32> = (0..200).map(|i| (i as f32 - 100.0) / 10.0).collect();
        let targets: Vec<f64> = logits.iter().map(|&l| sigmoid(l as f64 / 2.0)).collect();
        let w = vec![1.0; logits.len()];
        let t = fit_temperature(&logits, &targets, &w);
        assert!((t - 2.0).abs() < 1e-6, "{t}");
        // and it beats its neighbours
        let l = |t| weighted_bce(&logits, &targets, &w, t);
        assert!(l(t) <= l(t * 1.01) && l(t) <= l(t / 1.01));
        // clamped
        let flat = vec![0.5; logits.len()];
        assert_eq!(fit_temperature(&logits, &flat, &w), 4.0);
    }

    #[test]
    fn percentile_like_numpy() {
        let v = [1.0, 2.0, 3.0, 4.0];
        assert_eq!(percentile(&v, 50.0), 2.5);
        assert!((percentile(&v, 99.0) - 3.97).abs() < 1e-12);
        assert_eq!(median(&[5.0, 1.0, 3.0]), 3.0);
    }

    #[test]
    fn auroc_with_ties() {
        assert_eq!(auroc(&[1.0, 2.0], &[0.0]), Some(1.0));
        assert_eq!(auroc(&[1.0], &[1.0]), Some(0.5));
        assert_eq!(auroc(&[0.0], &[1.0]), Some(0.0));
        assert_eq!(auroc(&[], &[1.0]), None);
    }

    #[test]
    fn threshold_between_recall_and_not_emma_p99() {
        // Emma all at 0.9 (one bucket), not-Emma all at 0.4: q_e = 0.9, q_n = 0.4 -> 0.65
        let mut s = vec![0.9f32; 20];
        s.extend(vec![0.4f32; 10]);
        let rows: Vec<(bool, &str)> = (0..30)
            .map(|i| {
                if i < 20 {
                    (true, "emma/tapo")
                } else {
                    (false, "other/near")
                }
            })
            .collect();
        let t = choose_threshold(&s, &rows, 0.95);
        assert!((t - 0.65).abs() < 2e-3, "{t}");
        // not-Emma above Emma: the recall threshold alone, clipped up to 0.5
        let s2: Vec<f32> = (0..30).map(|i| if i < 20 { 0.45 } else { 0.99 }).collect();
        assert_eq!(choose_threshold(&s2, &rows, 0.95), 0.5);
    }
}
