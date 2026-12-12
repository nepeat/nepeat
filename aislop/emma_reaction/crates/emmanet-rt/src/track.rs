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

// Persistence uses individual crop observations. Feeding the rolling mean back into
// this state would count one convincing frame many times.
#[derive(Default)]
enum EmmaEvidence {
    #[default]
    Unknown,
    Acquiring {
        first: i64,
        clear_run: u8,
    },
    Confirmed {
        last_positive: i64,
    },
}

impl EmmaEvidence {
    fn observe(&mut self, frame: i64, d: &Det, cutoff: f64, unsure: f64, fps: f64) -> bool {
        let strong = d.emma_score.is_some_and(|v| v >= cutoff);
        let history_agrees = d.emma_score_smoothed.is_some_and(|v| v >= cutoff);
        let acquisition_frames = if history_agrees { 0.5 * fps } else { fps };
        let clear = d
            .emma_score
            .is_some_and(|v| v >= cutoff + (1.0 - cutoff) / 2.0)
            && history_agrees;
        *self = match *self {
            Self::Confirmed { .. } if strong => Self::Confirmed {
                last_positive: frame,
            },
            Self::Confirmed { last_positive }
                if d.emma_score.is_some_and(|v| v >= unsure)
                    && (frame - last_positive) as f64 <= 8.0 * fps =>
            {
                Self::Confirmed { last_positive }
            }
            Self::Acquiring { first, .. }
                if strong && frame - first >= 2 && (frame - first) as f64 >= acquisition_frames =>
            {
                Self::Confirmed {
                    last_positive: frame,
                }
            }
            Self::Acquiring { first, clear_run } if strong => Self::Acquiring {
                first,
                clear_run: if clear { (clear_run + 1).min(3) } else { 0 },
            },
            _ if strong => Self::Acquiring {
                first: frame,
                clear_run: u8::from(clear),
            },
            _ => Self::Unknown,
        };
        // Three very clear consecutive views may show the name immediately. At high
        // frame rates they still need half a second of evidence to hold a weaker view.
        matches!(
            self,
            Self::Confirmed { .. } | Self::Acquiring { clear_run: 3, .. }
        )
    }
}

// Identity may cross an association only if both ends prefer it over the runner-up.
#[derive(Default, Clone, Copy)]
struct Overlaps {
    best: f64,
    second: f64,
}

impl Overlaps {
    fn add(&mut self, value: f64) {
        if value >= self.best {
            self.second = self.best;
            self.best = value;
        } else {
            self.second = self.second.max(value);
        }
    }

    fn clear_winner(&self, value: f64) -> bool {
        value == self.best && value >= 0.5 && value - self.second >= 0.1
    }
}

struct Track {
    class: usize,
    xyxy: [f64; 4],
    seen: i64,
    scores: VecDeque<f64>,
    last_emma: Option<i64>,
    evidence: EmmaEvidence,
}

pub struct Tracker {
    tracks: BTreeMap<u64, Track>,
    next_id: u64,
    fps: f64,
    persist_emma: bool,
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
            fps,
            persist_emma: p.persist_emma,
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
        let continuity = self.persist_emma.then(|| {
            let mut tracks = BTreeMap::<u64, Overlaps>::new();
            let mut boxes = vec![Overlaps::default(); dets.len()];
            for &(overlap, tid, di) in &cand {
                tracks.entry(tid).or_default().add(overlap);
                boxes[di].add(overlap);
            }
            (tracks, boxes)
        });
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
            if let Some((tracks, boxes)) = &continuity {
                let t = self.tracks.get_mut(&tid).expect("candidate has a track");
                let gap = frame - t.seen;
                // A brief occlusion can bridge an established identity, but acquisition
                // needs adjacent frames. Never emit a label for an unobserved box.
                if !tracks[&tid].clear_winner(v)
                    || !boxes[di].clear_winner(v)
                    || (gap > 1
                        && (!matches!(t.evidence, EmmaEvidence::Confirmed { .. })
                            || (gap as f64) > self.fps * 0.5))
                {
                    t.evidence = EmmaEvidence::Unknown;
                }
            }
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
                        last_emma: None,
                        evidence: EmmaEvidence::Unknown,
                    },
                );
                self.assign(tid, d, frame);
            }
        }
        let max_age = self.max_age;
        self.tracks.retain(|_, t| frame - t.seen <= max_age);
    }

    /// Called only when a track's smoothed score crosses or stays above the Emma threshold.
    /// A missed frame, a new track, or an intervening negative starts confirmation again.
    pub fn confirmed_emma(&mut self, id: Option<u64>, frame: i64) -> bool {
        let Some(track) = id.and_then(|tid| self.tracks.get_mut(&tid)) else {
            return false;
        };
        track
            .last_emma
            .replace(frame)
            .is_some_and(|prev| prev + 1 == frame)
    }

    pub fn persistent_emma(&mut self, d: &Det, frame: i64, cutoff: f64, unsure: f64) -> bool {
        let Some(track) = d.track_id.and_then(|id| self.tracks.get_mut(&id)) else {
            return false;
        };
        track.evidence.observe(frame, d, cutoff, unsure, self.fps)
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
            let mean = t.scores.iter().sum::<f64>() / t.scores.len() as f64;
            d.emma_score_smoothed = Some(round_py(mean, decimals));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tracker(fps: f64) -> Tracker {
        Tracker::new(
            &Params {
                iou_thr: 0.5,
                smooth: 2,
                max_age_min: 3,
                max_age_fps_factor: 1.0,
                decimals: 4,
                confirm_emma: true,
                persist_emma: false,
            },
            fps,
        )
    }

    fn cat(x: f64, score: f64) -> Det {
        Det {
            raw: [x, 0.0, x + 2.0, 2.0],
            xyxy: [x, 0.0, x + 2.0, 2.0],
            class: 0,
            conf: 0.95,
            emma_score: Some(score),
            emma_score_smoothed: None,
            track_id: None,
            label: String::new(),
        }
    }

    #[test]
    fn identity_metadata_follows_the_cat_when_detections_reorder() {
        let mut tracker = tracker(4.0);
        let mut first = [cat(0.0, 0.94), cat(10.0, 0.08)];
        tracker.update(&mut first, 0);
        let emma = first[0].track_id.unwrap();
        let other = first[1].track_id.unwrap();
        assert_ne!(emma, other);

        let mut next = [cat(9.8, 0.12), cat(0.2, 0.98)];
        tracker.update(&mut next, 1);
        assert_eq!(
            (next[0].track_id, next[0].emma_score_smoothed),
            (Some(other), Some(0.10))
        );
        assert_eq!(
            (next[1].track_id, next[1].emma_score_smoothed),
            (Some(emma), Some(0.96))
        );
    }

    fn observe(t: &mut Tracker, frame: i64, cats: &mut [Det]) -> Vec<bool> {
        t.update(cats, frame);
        cats.iter()
            .map(|d| t.persistent_emma(d, frame, 0.8, 0.35))
            .collect()
    }

    #[test]
    fn sustained_evidence_earns_a_bounded_hold() {
        let mut t = tracker(4.0);
        t.persist_emma = true;
        let mut see = |frame, score| observe(&mut t, frame, &mut [cat(0., score)])[0];
        assert!(!see(0, 0.84));
        assert!(!see(1, 0.84));
        assert!(see(2, 0.84));
        assert!(see(3, 0.45));
        assert!(see(4, 0.82)); // fresh positive renews the hold
        for frame in 5..=36 {
            assert!(see(frame, 0.45));
        }
        assert!(!see(37, 0.45));
        assert!(!see(38, 0.84)); // must acquire again
    }

    #[test]
    fn fast_display_does_not_latch_or_reuse_a_smoothed_spike() {
        let mut t = tracker(20.0);
        t.persist_emma = true;
        let mut see = |frame, score| observe(&mut t, frame, &mut [cat(0., score)])[0];
        assert!(!see(0, 0.98));
        assert!(!see(1, 0.98));
        assert!(see(2, 0.98));
        assert!(!see(3, 0.65));
        for frame in 4..14 {
            assert!(!see(frame, 0.85));
        }
        assert!(see(14, 0.85));
        assert!(see(15, 0.60));
        assert!(!see(16, 0.12));
        assert!(!see(17, 0.60));
    }

    #[test]
    fn a_conflicting_track_average_requires_longer_fresh_evidence() {
        let mut state = EmmaEvidence::Unknown;
        let mut d = cat(0., 0.88);
        d.emma_score_smoothed = Some(0.67);
        for i in 0..4 {
            assert!(!state.observe(i, &d, 0.8, 0.35, 4.0));
        }
        assert!(state.observe(4, &d, 0.8, 0.35, 4.0));
    }

    #[test]
    fn only_confirmed_identity_bridges_a_short_unambiguous_gap() {
        let mut t = tracker(4.0);
        t.persist_emma = true;
        let mut see = |frame, score| observe(&mut t, frame, &mut [cat(0., score)])[0];
        assert!(!see(0, 0.86));
        assert!(!see(2, 0.86));
        assert!(!see(3, 0.86));
        assert!(see(4, 0.86));
        assert!(observe(&mut t, 5, &mut []).is_empty());
        assert_eq!(
            observe(&mut t, 6, &mut [cat(0., 0.5), cat(10., 0.6)]),
            [true, false]
        );
        assert!(observe(&mut t, 7, &mut []).is_empty());
        assert!(observe(&mut t, 8, &mut []).is_empty());
        assert_eq!(observe(&mut t, 9, &mut [cat(0., 0.6)]), [false]);
    }

    #[test]
    fn ambiguous_crossing_cannot_pass_a_held_name_to_another_cat() {
        let mut t = tracker(4.0);
        t.persist_emma = true;
        for frame in 0..3 {
            let result = observe(&mut t, frame, &mut [cat(0., 0.86), cat(1., 0.2)]);
            assert_eq!(result, [frame == 2, false]);
        }
        // Two boxes are equally plausible successors to the confirmed track.
        assert_eq!(
            observe(&mut t, 3, &mut [cat(0.3, 0.6), cat(0.32, 0.6)]),
            [false, false]
        );
        assert_eq!(observe(&mut t, 4, &mut [cat(0.3, 0.6)]), [false]);
    }

    #[test]
    fn confirmation_requires_the_same_track_on_adjacent_frames() {
        let mut tracker = tracker(20.0);
        let mut cats = [cat(0.0, 0.95), cat(10.0, 0.95)];
        tracker.update(&mut cats, 0);
        assert!(!tracker.confirmed_emma(cats[0].track_id, 0));
        tracker.update(&mut cats, 1);
        assert!(!tracker.confirmed_emma(cats[1].track_id, 1));
        assert!(tracker.confirmed_emma(cats[0].track_id, 1));
        tracker.update(&mut [], 2);
        tracker.update(&mut cats, 3);
        assert!(!tracker.confirmed_emma(cats[0].track_id, 3));
        assert!(!tracker.confirmed_emma(None, 3));
    }
}
