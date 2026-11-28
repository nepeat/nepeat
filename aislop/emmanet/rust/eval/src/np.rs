//! The numpy / scikit-learn definitions the python evaluation uses, reproduced to the last bit
//! where that is cheap (numpy's pairwise summation, `np.percentile`'s linear method and its
//! lerp, `np.interp`'s search, `np.trapezoid`, `np.histogram` edges).

/// numpy's `pairwise_sum` for float64 (8 accumulators, blocks of 128, halves rounded to 8).
fn pairwise(a: &[f64]) -> f64 {
    let n = a.len();
    if n < 8 {
        let mut r = 0.0;
        for &v in a {
            r += v;
        }
        r
    } else if n <= 128 {
        let mut r = [0.0f64; 8];
        r.copy_from_slice(&a[..8]);
        let mut i = 8;
        while i < n - n % 8 {
            for (j, rj) in r.iter_mut().enumerate() {
                *rj += a[i + j];
            }
            i += 8;
        }
        let mut res = ((r[0] + r[1]) + (r[2] + r[3])) + ((r[4] + r[5]) + (r[6] + r[7]));
        while i < n {
            res += a[i];
            i += 1;
        }
        res
    } else {
        let mut n2 = n / 2;
        n2 -= n2 % 8;
        pairwise(&a[..n2]) + pairwise(&a[n2..])
    }
}

/// `np.sum` / `np.add.reduce` of a contiguous float64 array (identity 0 + pairwise sum).
pub fn sum(a: &[f64]) -> f64 {
    0.0 + pairwise(a)
}

/// `np.mean`; NaN for an empty slice (numpy warns and returns nan).
pub fn mean(a: &[f64]) -> f64 {
    sum(a) / a.len() as f64
}

fn sorted(a: &[f64]) -> Vec<f64> {
    let mut v = a.to_vec();
    v.sort_by(f64::total_cmp);
    v
}

/// numpy's `_lerp`: a + (b-a)t, computed from b for t >= 0.5.
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    let d = b - a;
    if t >= 0.5 {
        b - d * (1.0 - t)
    } else {
        a + d * t
    }
}

/// `np.percentile(a, q)` (method "linear": virtual index (n-1) q/100). None when empty.
pub fn percentile(a: &[f64], q: f64) -> Option<f64> {
    percentile_sorted(&sorted(a), q)
}

/// [`percentile`] of an already sorted slice.
pub fn percentile_sorted(s: &[f64], q: f64) -> Option<f64> {
    let n = s.len();
    if n == 0 {
        return None;
    }
    let virt = (n - 1) as f64 * (q / 100.0);
    if virt >= (n - 1) as f64 {
        return Some(s[n - 1]);
    }
    let prev = virt.floor();
    let i = prev as usize;
    Some(lerp(s[i], s[i + 1], virt - prev))
}

/// `np.median` (mean of the two middle values for even n).
pub fn median(a: &[f64]) -> Option<f64> {
    median_sorted(&sorted(a))
}

pub fn median_sorted(s: &[f64]) -> Option<f64> {
    let n = s.len();
    match n {
        0 => None,
        _ if n % 2 == 1 => Some(s[n / 2]),
        _ => Some((0.0 + s[n / 2 - 1] + s[n / 2]) / 2.0),
    }
}

/// `np.linspace(start, stop, num)` (endpoint included).
pub fn linspace(start: f64, stop: f64, num: usize) -> Vec<f64> {
    if num == 0 {
        return vec![];
    }
    if num == 1 {
        return vec![start];
    }
    let step = (stop - start) / (num - 1) as f64;
    let mut v: Vec<f64> = (0..num).map(|i| i as f64 * step + start).collect();
    v[num - 1] = stop;
    v
}

/// `np.histogram(a, bins=edges)` with explicit edges: [e_i, e_i+1), the last bin closed.
pub fn histogram(a: &[f64], edges: &[f64]) -> Vec<u64> {
    let nb = edges.len().saturating_sub(1);
    let mut h = vec![0u64; nb];
    if nb == 0 {
        return h;
    }
    for &x in a {
        if x < edges[0] || x > edges[nb] || x.is_nan() {
            continue;
        }
        // number of left edges <= x, minus one; x == last edge falls in the last bin
        let k = edges[..nb].partition_point(|&e| e <= x);
        h[k.saturating_sub(1).min(nb - 1)] += 1;
    }
    h
}

/// `np.interp(x, xp, fp)` for one x (xp non-decreasing; duplicates resolved like numpy: the
/// segment starts at the last xp <= x, an exact hit returns that fp).
pub fn interp(x: f64, xp: &[f64], fp: &[f64]) -> f64 {
    let n = xp.len();
    if n == 0 {
        return f64::NAN;
    }
    if x > xp[n - 1] {
        return fp[n - 1];
    }
    if x < xp[0] {
        return fp[0];
    }
    let j = xp.partition_point(|&v| v <= x) - 1;
    if j == n - 1 || xp[j] == x {
        return fp[j];
    }
    let slope = (fp[j + 1] - fp[j]) / (xp[j + 1] - xp[j]);
    let r = slope * (x - xp[j]) + fp[j];
    if r.is_nan() {
        let r2 = slope * (x - xp[j + 1]) + fp[j + 1];
        if r2.is_nan() && fp[j] == fp[j + 1] {
            return fp[j];
        }
        return r2;
    }
    r
}

/// `np.trapezoid(y, x)`.
pub fn trapezoid(y: &[f64], x: &[f64]) -> f64 {
    let t: Vec<f64> = (1..y.len().min(x.len()))
        .map(|i| (x[i] - x[i - 1]) * (y[i] + y[i - 1]) / 2.0)
        .collect();
    sum(&t)
}

/// Mann-Whitney U / (n_pos n_neg) with ties counted 1/2 (evaluate.auroc). None if a side is empty.
pub fn auroc(pos: &[f64], neg: &[f64]) -> Option<f64> {
    if pos.is_empty() || neg.is_empty() {
        return None;
    }
    let all: Vec<f64> = pos.iter().chain(neg).copied().collect();
    let mut order: Vec<usize> = (0..all.len()).collect();
    order.sort_by(|&a, &b| all[a].total_cmp(&all[b]));
    let mut ranks = vec![0.0; all.len()];
    let mut i = 0;
    while i < order.len() {
        let mut j = i;
        while j + 1 < order.len() && all[order[j + 1]] == all[order[i]] {
            j += 1;
        }
        let r = (i + j) as f64 / 2.0 + 1.0;
        for &k in &order[i..=j] {
            ranks[k] = r;
        }
        i = j + 1;
    }
    let (np_, nn) = (pos.len() as f64, neg.len() as f64);
    let u = sum(&ranks[..pos.len()]) - np_ * (np_ + 1.0) / 2.0;
    Some(u / (np_ * nn))
}

/// sklearn `average_precision_score` for binary labels: sum over distinct thresholds
/// (descending) of (R_k - R_{k-1}) P_k. None without positives.
pub fn average_precision(pos: &[f64], neg: &[f64]) -> Option<f64> {
    if pos.is_empty() {
        return None;
    }
    let mut v: Vec<(f64, f64)> = pos
        .iter()
        .map(|&s| (s, 1.0))
        .chain(neg.iter().map(|&s| (s, 0.0)))
        .collect();
    // sklearn: argsort(score, mergesort)[::-1]; only the run boundaries matter
    v.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (mut tp, mut fp) = (0.0, 0.0);
    let total = pos.len() as f64;
    let mut prev_r = 0.0;
    let mut terms = vec![];
    for i in 0..v.len() {
        if v[i].1 > 0.0 {
            tp += 1.0;
        } else {
            fp += 1.0;
        }
        if i + 1 == v.len() || v[i + 1].0 != v[i].0 {
            let r = tp / total;
            let p = tp / (tp + fp);
            terms.push((r - prev_r) * p);
            prev_r = r;
        }
    }
    Some(sum(&terms))
}

/// Python's `round(x, n)` (correctly rounded decimal, ties to even on the binary value).
pub fn round_py(x: f64, n: usize) -> f64 {
    format!("{x:.n$}").parse().unwrap_or(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn y_20() -> Vec<f64> {
        (0..20).map(f64::from).collect()
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-12
    }

    #[test]
    fn percentile_linear_like_numpy() {
        // np.percentile([1,2,3,4], 5) = 1.15, 95 -> 3.85, median 2.5
        let x = [4.0, 1.0, 3.0, 2.0];
        assert!(close(percentile(&x, 5.0).unwrap_or(0.0), 1.15));
        assert!(close(percentile(&x, 95.0).unwrap_or(0.0), 3.85));
        assert_eq!(median(&x), Some(2.5));
        assert_eq!(median(&[3.0, 1.0, 2.0]), Some(2.0));
        assert_eq!(percentile(&[0.7], 5.0), Some(0.7));
        assert_eq!(percentile(&[], 5.0), None);
        // 20 values 0..19: p95 virtual index 18.05 -> 18.05
        let y: Vec<f64> = (0..20).map(f64::from).collect();
        assert!(close(percentile(&y, 95.0).unwrap_or(0.0), 18.05));
        assert!(close(percentile(&y, 5.0).unwrap_or(0.0), 0.95));
    }

    #[test]
    fn percentile_dumped_from_numpy() {
        // python3 -c "import numpy as np; x=np.array([0.9648,0.9688,0.183,0.9609,0.9727,0.5078,0.9688]);
        //   print(repr(np.percentile(x,5)), repr(np.percentile(x,95)))"
        let x = [0.9648, 0.9688, 0.183, 0.9609, 0.9727, 0.5078, 0.9688];
        //   -> 0.28044 0.97153 (numpy 2.5.4)
        assert_eq!(percentile(&x, 5.0), Some(0.28044));
        assert_eq!(percentile(&x, 95.0), Some(0.97153));
        // np.percentile(np.arange(20.), 5) = 0.9500000000000001; np.percentile([1,2,3,4.], 95) = 3.8499999999999996
        assert_eq!(percentile(&y_20(), 5.0), Some(0.9500000000000001));
        assert_eq!(
            percentile(&[1.0, 2.0, 3.0, 4.0], 95.0),
            Some(3.8499999999999996)
        );
    }

    #[test]
    fn auroc_with_ties() {
        // pos {0.9, 0.5}, neg {0.5, 0.1}: pairs (0.9>0.5) (0.9>0.1) (0.5=0.5 -> 1/2) (0.5>0.1) = 3.5/4
        assert_eq!(auroc(&[0.9, 0.5], &[0.5, 0.1]), Some(0.875));
        assert_eq!(auroc(&[0.5], &[0.5]), Some(0.5));
        assert_eq!(auroc(&[0.1], &[0.9]), Some(0.0));
        assert_eq!(auroc(&[], &[0.9]), None);
        // all tied: 0.5
        assert_eq!(auroc(&[0.3, 0.3, 0.3], &[0.3, 0.3]), Some(0.5));
    }

    #[test]
    fn average_precision_like_sklearn() {
        // sklearn.metrics.average_precision_score([1,0,1,0],[0.9,0.8,0.7,0.1]) = 0.8333...
        let ap = average_precision(&[0.9, 0.7], &[0.8, 0.1]).unwrap_or(0.0);
        assert!(close(ap, (1.0 + 2.0 / 3.0) / 2.0));
        // ties: y=[1,0], s=[0.5,0.5] -> one threshold, P=0.5, R=1 -> 0.5
        assert_eq!(average_precision(&[0.5], &[0.5]), Some(0.5));
    }

    #[test]
    fn histogram_edges_like_numpy() {
        let e = linspace(0.0, 1.0, 11);
        assert_eq!(e[3], 0.30000000000000004);
        // np.histogram([0, 0.1, 0.3, 0.30000000000000004, 0.99, 1.0], bins=linspace(0,1,11))
        //   -> [1, 1, 1, 1, 0, 0, 0, 0, 0, 2]   (0.3 < edge 3 = 0.30000000000000004)
        let h = histogram(&[0.0, 0.1, 0.3, 0.30000000000000004, 0.99, 1.0], &e);
        assert_eq!(h, vec![1, 1, 1, 1, 0, 0, 0, 0, 0, 2]);
    }

    #[test]
    fn interp_duplicates_and_trapezoid() {
        // np.interp(0.5, [0, 0.5, 0.5, 1], [1, 0.8, 0.6, 0]) = 0.6 (exact hit: last duplicate)
        let xp = [0.0, 0.5, 0.5, 1.0];
        let fp = [1.0, 0.8, 0.6, 0.0];
        assert_eq!(interp(0.5, &xp, &fp), 0.6);
        assert!(close(interp(0.25, &xp, &fp), 0.9));
        assert!(close(interp(0.75, &xp, &fp), 0.3));
        assert_eq!(interp(2.0, &xp, &fp), 0.0);
        assert!(close(trapezoid(&[0.0, 1.0, 1.0], &[0.0, 1.0, 3.0]), 2.5));
    }

    #[test]
    fn pairwise_sum_matches_naive_on_exact_values() {
        let v: Vec<f64> = (0..1000).map(|i| f64::from(i) * 0.5).collect();
        assert_eq!(sum(&v), 249750.0);
        assert_eq!(mean(&[1.0, 2.0]), 1.5);
    }

    #[test]
    fn python_round() {
        assert_eq!(round_py(0.81996, 4), 0.82);
        assert_eq!(round_py(2.675, 2), 2.67);
    }
}
