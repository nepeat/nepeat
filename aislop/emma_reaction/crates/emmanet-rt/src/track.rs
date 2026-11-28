//! infer.IoUTracker: greedy IoU matching per class, last-N identity scores per track.

use crate::{
    detect::{Det, round_py},
    spec::Tracker as Params,
};
use std::collections::{BTreeMap, VecDeque};

/// evaluate.iou (float64, as python).
pub fn iou(a: &[f64; 4], b: &[f64; 4]) -> f64 {
    let w = a[2].min(b[2]) - a[0].max(b[0]);
    let h = a[3].min(b[3]) - a[1].max(b[1]);
    let inter = w.max(0.0) * h.max(0.0);
    let u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
    if u > 0.0 { inter / u } else { 0.0 }
}

/// numpy's float64 mean of a short sequence: add.reduce = first + pairwise_sum(rest), / n.
pub fn np_mean(xs: &[f64]) -> f64 {
    fn pairwise(a: &[f64]) -> f64 {
        let n = a.len();
        if n < 8 {
            let mut res = 0.0;
            for v in a {
                res += v;
            }
            res
        } else if n <= 128 {
            let mut r = [0.0; 8];
            r.copy_from_slice(&a[..8]);
            let mut i = 8;
            while i < n - n % 8 {
                for k in 0..8 {
                    r[k] += a[i + k];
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
    match xs.split_first() {
        None => f64::NAN,
        Some((first, rest)) => (first + pairwise(rest)) / xs.len() as f64,
    }
}

struct Track {
    class: usize,
    xyxy: [f64; 4],
    seen: i64,
    scores: VecDeque<f64>,
}

pub struct Tracker {
    tracks: BTreeMap<u64, Track>,
    next_id: u64,
    iou_thr: f64,
    max_age: i64,
    smooth: usize,
    decimals: usize,
}

impl Tracker {
    /// `fps` of the container (stride 1).
    pub fn new(p: &Params, fps: f64) -> Self {
        let max_age = (p.max_age_min as i64).max((fps * p.max_age_fps_factor) as i64);
        Tracker {
            tracks: BTreeMap::new(),
            next_id: 1,
            iou_thr: p.iou_thr,
            max_age,
            smooth: p.smooth,
            decimals: p.decimals,
        }
    }

    pub fn update(&mut self, dets: &mut [Det], frame: i64) {
        let mut cand: Vec<(f64, u64, usize)> = vec![];
        for (&tid, t) in &self.tracks {
            for (di, d) in dets.iter().enumerate() {
                if t.class == d.class {
                    cand.push((iou(&t.xyxy, &d.xyxy), tid, di));
                }
            }
        }
        // python: sorted(tuples, reverse=True)
        cand.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)).then(b.2.cmp(&a.2)));
        let mut used_t = vec![];
        let mut used_d = vec![false; dets.len()];
        for (v, tid, di) in cand {
            if v < self.iou_thr {
                break;
            }
            if used_t.contains(&tid) || used_d[di] {
                continue;
            }
            used_t.push(tid);
            used_d[di] = true;
            self.assign(tid, &mut dets[di], frame);
        }
        for (di, d) in dets.iter_mut().enumerate() {
            if !used_d[di] {
                let tid = self.next_id;
                self.next_id += 1;
                self.tracks.insert(
                    tid,
                    Track {
                        class: d.class,
                        xyxy: d.xyxy,
                        seen: frame,
                        scores: VecDeque::new(),
                    },
                );
                self.assign(tid, d, frame);
            }
        }
        let max_age = self.max_age;
        self.tracks.retain(|_, t| frame - t.seen <= max_age);
    }

    fn assign(&mut self, tid: u64, d: &mut Det, frame: i64) {
        let (smooth, decimals) = (self.smooth, self.decimals);
        let Some(t) = self.tracks.get_mut(&tid) else {
            return;
        };
        t.xyxy = d.xyxy;
        t.seen = frame;
        if let Some(s) = d.emma_score {
            if t.scores.len() == smooth {
                t.scores.pop_front();
            }
            if smooth > 0 {
                t.scores.push_back(s);
            }
        }
        d.track_id = Some(tid);
        if !t.scores.is_empty() {
            let v: Vec<f64> = t.scores.iter().copied().collect();
            d.emma_score_smoothed = Some(round_py(np_mean(&v), decimals));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mean_order() {
        let xs = [0.1, 0.2, 0.3];
        assert_eq!(np_mean(&xs), (0.1 + (0.0 + 0.2 + 0.3)) / 3.0);
        assert!((np_mean(&[1.0; 15]) - 1.0).abs() < 1e-15);
    }
}
