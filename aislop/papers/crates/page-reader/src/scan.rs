//! Find the outside edges of a paper on a small proof. An edge counts when the light shows it, or when the model sees the
//! paper end there and the light does not contradict. Where the paper leaves the picture, the picture is the edge. Walk
//! each edge to follow curled paper, then sample the original just once through the resulting curved perspective grid.

use crate::{Page, picture};
use image::{GrayImage, Rgb, RgbImage, imageops};
use rayon::iter::ParallelIterator;
use std::ops::{Add, Mul, Sub};

mod straight;
pub(crate) mod strip;

#[derive(Clone, Copy, Debug, Default, serde::Serialize, serde::Deserialize)]
struct Point(f32, f32);

impl Add for Point {
    type Output = Self;
    fn add(self, p: Self) -> Self {
        Self(self.0 + p.0, self.1 + p.1)
    }
}

impl Sub for Point {
    type Output = Self;
    fn sub(self, p: Self) -> Self {
        Self(self.0 - p.0, self.1 - p.1)
    }
}

impl Mul<f32> for Point {
    type Output = Self;
    fn mul(self, t: f32) -> Self {
        Self(self.0 * t, self.1 * t)
    }
}

impl Point {
    fn dot(self, p: Self) -> f32 {
        self.0 * p.0 + self.1 * p.1
    }

    fn across(self) -> Self {
        Self(-self.1, self.0)
    }

    fn length(self) -> f32 {
        self.dot(self).sqrt()
    }

    fn mix(self, p: Self, t: f32) -> Self {
        self + (p - self) * t
    }
}

#[derive(Clone, Copy)]
struct Edge {
    inward: Point,
    distance: f32,
}

impl Edge {
    fn along(self) -> Point {
        self.inward.across() * -1.
    }

    fn corner(self, next: Self) -> Point {
        (next.inward * self.distance - self.inward * next.distance).across()
            * (1. / self.inward.dot(next.inward.across()))
    }
}

fn at(proof: &GrayImage, p: Point) -> f32 {
    let x = (p.0.round() as u32).min(proof.width() - 1);
    let y = (p.1.round() as u32).min(proof.height() - 1);
    proof.get_pixel(x, y)[0].into()
}

/// More than from corner to corner of a proof.
const FAR: usize = 1080;

/// A signed Hough vote: a stroke has a dark edge too, whereas a sheet gets lighter
/// towards the middle. Keep several lines on each side for busy backgrounds.
fn candidates(proof: &GrayImage, center: Point) -> [Vec<Edge>; 4] {
    let mut votes = vec![0u32; 360 * FAR];
    let normals: [Point; 360] = std::array::from_fn(|a| {
        let (sin, cos) = (a as f32).to_radians().sin_cos();
        Point(cos, sin)
    });
    for y in 2..proof.height() - 2 {
        for x in 2..proof.width() - 2 {
            let value = |x, y| i32::from(proof.get_pixel(x, y)[0]);
            let dx = value(x + 2, y) - value(x - 2, y);
            let dy = value(x, y + 2) - value(x, y - 2);
            let contrast = dx.abs().max(dy.abs());
            if contrast < 10 {
                continue;
            }
            let p = center - Point(x as f32, y as f32);
            let angle = (dy as f32).atan2(dx as f32).to_degrees().round() as i32;
            for a in angle - 12..=angle + 12 {
                let bin = a.rem_euclid(360) as usize;
                let distance = p.dot(normals[bin]);
                if distance > 12. {
                    let index = bin * FAR + distance.round() as usize;
                    votes[index] += contrast.clamp(36, 60) as u32;
                }
            }
        }
    }
    std::array::from_fn(|side| {
        let mut peaks = vec![];
        for angle in (side + 1) * 90 - 58..=(side + 1) * 90 + 58 {
            let start = (angle % 360) * FAR;
            let inward = normals[angle % 360];
            for (i, w) in votes[start..start + FAR].windows(9).enumerate() {
                let count = w.iter().sum::<u32>();
                if count > 1200 {
                    let d = (i + 4) as f32;
                    peaks.push(((count as f32 * (1. + d / 170.)) as u32, inward, d));
                }
            }
        }
        peaks.sort_unstable_by_key(|p| std::cmp::Reverse(p.0));
        let mut edges: Vec<Edge> = vec![];
        for (_, inward, d) in peaks {
            if edges
                .iter()
                .any(|e| (e.inward.dot(center) - e.distance - d).abs() < 12. && e.inward.dot(inward) > 0.97)
            {
                continue;
            }
            edges.push(Edge {
                inward,
                distance: center.dot(inward) - d,
            });
            if edges.len() == 8 {
                break;
            }
        }
        edges
    })
}

const STEPS: usize = 32;

fn vivid(pixel: &Rgb<u8>) -> bool {
    let [r, g, b] = pixel.0;
    r.max(g).max(b) - r.min(g).min(b) > 37
}

/// A small copy of the photo, and where a model sees a thing that lies in front of something else.
pub(crate) struct Proof {
    scale: f32,
    color: RgbImage,
    gray: GrayImage,
    mask: GrayImage,
    /// Whether the model is sure of itself: it blurs what fills the picture or leaves it.
    clear: bool,
}

/// What the light says at one place of an edge, and whether the model sees the paper end there too.
#[derive(Clone, Copy)]
struct Step {
    strength: f32,
    plain: bool,
    sure: bool,
}

/// In the channel that shows most.
fn far(a: [u8; 3], b: [u8; 3]) -> u32 {
    (0..3).map(|c| a[c].abs_diff(b[c])).max().unwrap().into()
}

impl Proof {
    fn color_at(&self, p: Point) -> [u8; 3] {
        let x = (p.0.round() as u32).min(self.color.width() - 1);
        let y = (p.1.round() as u32).min(self.color.height() - 1);
        self.color.get_pixel(x, y).0
    }

    fn has(&self, p: Point) -> bool {
        p.0 >= 0. && p.1 >= 0. && p.0 < self.gray.width() as f32 && p.1 < self.gray.height() as f32
    }

    /// From dark to light.
    fn contrast(&self, q: Point, inward: Point) -> f32 {
        let sample = |d: f32| at(&self.gray, q + inward * d);
        sample(2.).min(sample(5.)) - sample(-2.).max(sample(-5.))
    }

    /// Of any kind, also from a white table to a dark card.
    fn change(&self, q: Point, inward: Point) -> f32 {
        far(self.color_at(q + inward * 3.), self.color_at(q - inward * 3.)) as f32
    }

    fn ends(&self, q: Point, inward: Point) -> bool {
        self.clear && at(&self.mask, q + inward * 9.) > 150. && at(&self.mask, q - inward * 9.) < 100.
    }

    /// Whether it is another thing outside, and not a row of words with the same paper behind it.
    fn differs(&self, q: Point, inward: Point) -> bool {
        let band = |from: f32, to: f32| {
            let mut all: Vec<_> = (0..12)
                .map(|i| q + inward * (from + (to - from) * i as f32 / 11.))
                .filter(|&p| self.has(p))
                .map(|p| self.color_at(p))
                .collect();
            let found = all.clone();
            let middle: [u8; 3] = std::array::from_fn(|c| {
                all.sort_unstable_by_key(|p| p[c]);
                all.get(all.len() / 2).map_or(0, |p| p[c])
            });
            (middle, found)
        };
        let ((paper, _), (table, _), (_, behind)) = (band(5., 48.), band(-6., -44.), band(-8., -96.));
        let same = behind.iter().filter(|&&p| far(p, paper) * 2 < far(p, table)).count();
        far(paper, table) > 8 && same < 3
    }

    /// Whether it could be the same paper outside, in less light.
    fn is_shaded(&self, q: Point, inward: Point) -> bool {
        let part: [f32; 3] = {
            let sum = |sign: f32, c: usize| -> f32 {
                let points = [6., 12., 18., 24., 30.].map(|d| self.color_at(q + inward * (d * sign))[c]);
                points.into_iter().max().unwrap().into()
            };
            std::array::from_fn(|c| sum(-1., c) / sum(1., c).max(1.))
        };
        let (least, most) = part.iter().fold((f32::MAX, 0f32), |(a, b), &x| (a.min(x), b.max(x)));
        least > 0.6 && most - least < 0.08
    }

    /// Nothing as light as the paper follows outside, as it does behind a printed line or a row of words.
    fn is_last(&self, q: Point, inward: Point) -> bool {
        let mut paper = [4., 8., 12., 18., 24.].map(|d| at(&self.gray, q + inward * d));
        paper.sort_unstable_by(f32::total_cmp);
        let table: Vec<f32> = (1..=12)
            .map(|i| q - inward * (8 * i) as f32)
            .filter(|&p| self.has(p))
            .map(|p| at(&self.gray, p))
            .collect();
        let mut near = table[..table.len().min(5)].to_vec();
        near.sort_unstable_by(f32::total_cmp);
        let Some(&dark) = near.get(near.len() / 2) else {
            return false;
        };
        let light = dark + 0.8 * (paper[3] - dark);
        paper[3] - dark > 10. && table.iter().filter(|&&t| t > light).count() < 2
    }

    fn step(&self, p: Point, inward: Point) -> Step {
        let (mut plain, mut sure) = (0f32, 0f32);
        let mut last = p;
        for j in -10..=10 {
            let q = p + inward * j as f32;
            let far = (j as f32).abs() * 0.8;
            let contrast = self.contrast(q, inward);
            if contrast > 7. && contrast - far > plain {
                plain = contrast - far;
                last = q;
            }
            if self.ends(q, inward) {
                let change = self.change(q, inward);
                if change > 7. && self.differs(q, inward) {
                    sure = sure.max(change - far);
                }
            }
        }
        let is_plain = plain > 0. && self.is_last(last, inward);
        Step {
            strength: f32::max(if is_plain { plain } else { 0. }, sure).min(50.) / 50.,
            plain: is_plain,
            sure: sure > 0.,
        }
    }
}

const STRIDE: f32 = 6.;
const HALF: i32 = 170;

/// A line across the whole picture, with what is there at every sixth pixel.
struct Side {
    edge: Edge,
    steps: Vec<Option<Step>>,
}

impl Side {
    fn new(proof: &Proof, edge: Edge) -> Self {
        let steps = (-HALF..=HALF)
            .map(|i| {
                let p = edge.inward * edge.distance + edge.along() * (i as f32 * STRIDE);
                proof.has(p).then(|| proof.step(p, edge.inward))
            })
            .collect();
        Self { edge, steps }
    }

    fn between(&self, a: Point, b: Point) -> &[Option<Step>] {
        let at = |p: Point| ((p.dot(self.edge.along()) / STRIDE).round() as i32 + HALF).clamp(0, 2 * HALF) as usize;
        let (a, b) = (at(a), at(b));
        &self.steps[a.min(b)..=a.max(b)]
    }

    /// How much of an edge there still is behind `corner`, unless the picture ends there.
    fn goes_on(&self, from: Point, corner: Point) -> Option<f32> {
        let on = (corner - from) * (1. / (corner - from).length());
        let seen: Vec<_> = self
            .between(corner + on * 9., corner + on * 63.)
            .iter()
            .flatten()
            .collect();
        (seen.len() > 2).then(|| seen.iter().filter(|s| s.plain).count() as f32 / seen.len() as f32)
    }
}

/// Where the part of the picture between two edges ends, seen against `inward`.
fn border(left: Edge, right: Edge, inward: Point, frame: Point) -> Option<f32> {
    let ends = [Point(0., 0.), Point(frame.0, 0.), frame, Point(0., frame.1)];
    let crossings = [left, right].into_iter().flat_map(|e| {
        (0..4).filter_map(move |i| {
            let (p, q) = (ends[i], ends[(i + 1) % 4]);
            let (x, y) = (p.dot(e.inward) - e.distance, q.dot(e.inward) - e.distance);
            (x * y < 0.).then(|| p.mix(q, x / (x - y)))
        })
    });
    ends.into_iter()
        .chain(crossings)
        .filter(|p| [left, right].iter().all(|e| p.dot(e.inward) >= e.distance - 1.))
        .map(|p| p.dot(inward))
        .min_by(f32::total_cmp)
}

/// The smoothest way along the edge from `a` to `b`: what is known on both sides of a finger or a tear joins them.
fn follow(proof: &Proof, a: Point, b: Point) -> Option<[Point; STEPS + 1]> {
    const REACH: f32 = 24.;
    const WIDTH: usize = 2 * REACH as usize + 1;
    let inward = (b - a).across() * (1. / (b - a).length());
    let point = |i: usize| a.mix(b, (i as f32 / STEPS as f32).clamp(0.024, 0.976));
    let mut cost = [0f32; WIDTH];
    let mut from = [[0u8; WIDTH]; STEPS + 1];
    for (i, from) in from.iter_mut().enumerate() {
        let before = cost;
        for j in 0..WIDTH {
            let q = point(i) + inward * (j as f32 - REACH);
            let mut gain = proof.contrast(q, inward);
            if proof.ends(q, inward) {
                gain = gain.max(proof.change(q, inward)) + 10.;
            }
            let (k, least) = (0..WIDTH)
                .map(|k| (k, before[k] + 5. * (k as f32 - j as f32).abs()))
                .min_by(|a, b| a.1.total_cmp(&b.1))?;
            from[j] = k as u8;
            cost[j] = least - if gain > 6. { gain.min(50.) } else { 0. } + (j as f32 - REACH).abs() * 0.4;
        }
    }
    let mut j = (0..WIDTH).min_by(|&a, &b| cost[a].total_cmp(&cost[b]))?;
    let mut curve = [Point::default(); STEPS + 1];
    for i in (0..=STEPS).rev() {
        curve[i] = inward * (j as f32 - REACH);
        j = from[i][j].into();
    }
    // Paper that goes on outside would be cut off.
    let lost = (0..=STEPS).filter(|&i| {
        let q = point(i) + curve[i];
        !proof.is_last(q, inward) && at(&proof.mask, q - inward * 12.) + 100. > at(&proof.mask, q + inward * 12.)
    });
    (lost.count() <= 12).then_some(curve)
}

fn encloses(outline: &[Point], p: Point) -> bool {
    let next = outline.iter().cycle().skip(1);
    let crosses =
        |(a, b): &(&Point, &Point)| (a.1 > p.1) != (b.1 > p.1) && p.0 < a.0 + (b.0 - a.0) * (p.1 - a.1) / (b.1 - a.1);
    outline.iter().zip(next).filter(crosses).count() % 2 == 1
}

/// Of what lies between these corners.
pub(crate) fn area(corners: &[[f32; 2]]) -> f32 {
    let next = corners.iter().cycle().skip(1);
    let twice = corners.iter().zip(next).map(|(a, b)| a[0] * b[1] - b[0] * a[1]);
    twice.sum::<f32>().abs() / 2.
}

#[derive(Clone)]
struct Sheet {
    corners: [Point; 4],
    curves: [[Point; STEPS + 1]; 4],
}

impl Sheet {
    fn find(proof: &Proof, legacy: bool) -> Option<Self> {
        let frame = Point(proof.gray.width() as f32, proof.gray.height() as f32);
        let mut center = Point::default();
        let mut seen = 0.;
        for (x, y, p) in proof.mask.enumerate_pixels() {
            if p[0] > 150 {
                center = center + Point(x as f32, y as f32);
                seen += 1.;
            }
        }
        let center = if seen > 0. { center * (1. / seen) } else { frame * 0.5 };
        let light = candidates(&proof.gray, center);
        let mask = candidates(&proof.mask, center);
        let sides: [Vec<Option<Side>>; 4] = std::array::from_fn(|i| {
            let edges = mask[i].iter().take(4).chain(&light[i]);
            edges.map(|&e| Some(Side::new(proof, e))).chain([None]).collect()
        });
        let mut found = vec![];
        for a in &sides[0] {
            for b in &sides[1] {
                for c in &sides[2] {
                    for d in &sides[3] {
                        let sides = [a, b, c, d].map(Option::as_ref);
                        if let Some((score, corners)) = Self::judge(sides, frame) {
                            found.push((score, corners, sides));
                        }
                    }
                }
            }
        }
        found.sort_unstable_by(|a, b| b.0.total_cmp(&a.0));
        found.into_iter().take(30).find_map(|(_, corners, sides)| {
            let mut curves = [[Point::default(); STEPS + 1]; 4];
            for i in 0..4 {
                if sides[i].is_some() {
                    curves[i] = follow(proof, corners[i], corners[(i + 1) % 4])?;
                }
            }
            let known = sides.map(|s| s.is_some());
            Some(Self { corners, curves }).filter(|sheet| {
                sheet.holds(proof, !legacy && known.iter().all(|v| *v)) && !sheet.bends_on(proof, known)
            })
        })
    }

    fn judge(sides: [Option<&Side>; 4], frame: Point) -> Option<(f32, [Point; 4])> {
        let known = |i: usize| sides[i % 4].map(|s| s.edge);
        // Two opposite edges say how the paper lies. Where it leaves the picture, the picture ends the scan.
        if !(0..2).any(|i| known(i).is_some() && known(i + 2).is_some()) {
            return None;
        }
        let edge = |i: usize| {
            if let Some(edge) = known(i) {
                return Some(edge);
            }
            let (before, after) = (known(i + 3)?, known(i + 1)?);
            let inward = known(i + 2).map_or(before.inward.across() - after.inward.across(), |e| e.inward * -1.);
            let inward = inward * (1. / inward.length());
            let distance = border(before, after, inward, frame)?;
            Some(Edge { inward, distance })
        };
        let edges = [edge(0)?, edge(1)?, edge(2)?, edge(3)?];
        if (0..2).any(|i| edges[i].inward.dot(edges[i + 2].inward) > -0.92)
            || (0..4).any(|i| edges[i].inward.across().dot(edges[(i + 1) % 4].inward) < 0.78)
        {
            return None;
        }
        let corners: [Point; 4] = std::array::from_fn(|i| edges[(i + 3) % 4].corner(edges[i]));
        let [tl, tr, br, bl] = corners;
        let area = (br - tl).across().dot(bl - tr) * 0.5 / (frame.0 * frame.1);
        let long = |i: usize| (corners[i % 4] - corners[(i + 1) % 4]).length();
        if area < 0.06 || (0..4).any(|i| long(i) < 56. || long(i) < 0.65 * long(i + 2)) {
            return None;
        }
        let mut score = area * 2.;
        for i in 0..4 {
            let Some(side) = sides[i] else {
                score += 0.45;
                continue;
            };
            let (from, to) = (corners[i], corners[(i + 1) % 4]);
            let steps = side.between(from, to);
            let part = |f: fn(&Step) -> f32| steps.iter().flatten().map(f).sum::<f32>() / steps.len() as f32;
            let (plain, sure) = (part(|s| s.plain.into()), part(|s| s.sure.into()));
            if sure < 0.6 && plain < 0.72 {
                return None;
            }
            // Neighbors that go on past this edge belong to a longer paper with a fold, a shadow or a band.
            let on: Vec<f32> = [(i + 3, i + 3, from), (i + 1, i + 2, to)]
                .into_iter()
                .filter_map(|(n, end, corner)| Some((sides[n % 4]?, corners[end % 4], corner)))
                .map(|(side, end, corner)| side.goes_on(end, corner).unwrap_or(if sure < 0.6 { 1. } else { 0. }))
                .collect();
            if on.iter().any(|&x| x > 0.85) || (on.len() == 2 && on.iter().all(|&x| x > 0.6)) {
                return None;
            }
            score += plain.max(sure) + sure + part(|s| s.strength) * 0.6;
        }
        Some((score, corners))
    }

    /// Whether one of the edges may be a fold: the same white in less light behind it, and the edges beside it go on there,
    /// if at another angle.
    fn bends_on(&self, proof: &Proof, known: [bool; 4]) -> bool {
        let goes_on = |side: usize, corner: Point, on: Point, inward: Point| {
            known[side]
                && (-2..=2).any(|turn| {
                    let (sin, cos) = (turn as f32 * 0.1).sin_cos();
                    let turned = |p: Point| p * cos + p.across() * sin;
                    let seen = (1..=10).map(|i| corner + turned(on) * (i * 6 + 3) as f32);
                    let seen: Vec<_> = seen.filter(|&p| proof.has(p)).collect();
                    let edge = seen.iter().filter(|&&p| proof.step(p, turned(inward)).plain).count();
                    seen.len() > 2 && edge * 20 > seen.len() * 17
                })
        };
        (0..4).any(|i| {
            let (from, to) = (self.corners[i], self.corners[(i + 1) % 4]);
            let on = (to - from) * (1. / (to - from).length());
            let inward = on.across();
            let shaded = (1..STEPS)
                .filter(|&j| proof.is_shaded(from.mix(to, j as f32 / STEPS as f32) + self.curves[i][j], inward));
            if !known[i] || shaded.count() * 2 < STEPS {
                return false;
            }
            (known[(i + 3) % 4] && goes_on(i, from + self.curves[i][0], on * -1., inward))
                || (known[(i + 1) % 4] && goes_on(i, to + self.curves[i][STEPS], on, inward))
        })
    }

    fn outline(&self, out: f32) -> Vec<Point> {
        let side = |i: usize| {
            let (a, b) = (self.corners[i], self.corners[(i + 1) % 4]);
            let out = (b - a).across() * (-out / (b - a).length());
            let bend = self.curves[i].iter().enumerate();
            bend.map(move |(j, &d)| a.mix(b, j as f32 / STEPS as f32) + d + out)
        };
        (0..4).flat_map(side).collect()
    }

    fn coverage(&self, mask: &GrayImage, color: &RgbImage) -> Coverage {
        let (edge, margin) = (self.outline(0.), self.outline(7.));
        let mut counts = Coverage::default();
        for y in (0..mask.height()).step_by(3) {
            for x in (0..mask.width()).step_by(3) {
                let p = Point(x as f32, y as f32);
                let is_seen = mask.get_pixel(x, y)[0] > 150;
                if is_seen {
                    counts.seen += 1;
                    if !encloses(&margin, p) {
                        counts.out += 1;
                        let pixel = color.get_pixel(x, y);
                        counts.not_dark += u32::from(vivid(pixel) || pixel.0.into_iter().any(|v| v >= 120));
                    }
                }
                if encloses(&edge, p) {
                    counts.sheet += 1;
                    counts.filled += u32::from(is_seen);
                }
            }
        }
        counts
    }

    /// Whether everything that the model sees as the paper is inside.
    fn holds(&self, proof: &Proof, check_rim: bool) -> bool {
        let Coverage {
            seen,
            out,
            sheet,
            filled,
            ..
        } = self.coverage(&proof.mask, &proof.color);
        // A gap in what the model sees says that it sees a part of the paper only, and that its edges are not to be trusted.
        (out * 100 <= seen * 3 && (!proof.clear || filled * 100 >= sheet * 96))
            || (check_rim && proof.clear && out * 100 <= seen * 5 && filled * 100 >= sheet * 98 && self.has_rim(proof))
    }

    fn projection(self, scale: f32) -> Projection {
        let [a, b, c, d] = self.corners;
        let w = ((b - a).length() + (c - d).length()) * 0.5;
        let h = ((d - a).length() + (c - b).length()) * 0.5;
        let bend = self.curves.iter().flatten().map(|p| p.length()).fold(0., f32::max);
        let padding = 5. + w.min(h) * 0.007 + bend * 0.25;
        let width = ((w + 2. * padding) * scale).round() as u32;
        let height = ((h + 2. * padding) * scale).round() as u32;
        let error = a - b + c - d;
        let g = error.dot((d - c).across()) / (b - c).dot((d - c).across());
        let k = error.dot((b - c).across()) / (d - c).dot((b - c).across());
        Projection {
            sheet: self,
            width,
            height,
            scale,
            w,
            h,
            padding,
            g,
            k,
            bow: None,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Projection {
    sheet: Sheet,
    width: u32,
    height: u32,
    scale: f32,
    w: f32,
    h: f32,
    padding: f32,
    g: f32,
    k: f32,
    bow: Option<(Point, Point)>,
}

impl Projection {
    pub(crate) fn contains_print(&self, words: &[Vec<[f32; 2]>]) -> bool {
        !words.is_empty()
            && words
                .iter()
                .all(|line| line.len() >= 4 && line.iter().all(|p| self.encloses(p[0], p[1])))
    }

    /// Whether this point of the photo is on the paper.
    pub(crate) fn encloses(&self, x: f32, y: f32) -> bool {
        encloses(&self.sheet.outline(4.), Point(x, y) * (1. / self.scale))
    }

    fn source(&self, Point(x, y): Point) -> Point {
        let [a, b, _, d] = self.sheet.corners;
        let (g, k) = (self.g, self.k);
        let bend = |i: usize, t: f32| {
            let n = t.clamp(0., 1.) * STEPS as f32;
            let j = (n as usize).min(STEPS - 1);
            self.sheet.curves[i][j].mix(self.sheet.curves[i][j + 1], n - j as f32)
        };
        let u = (x / self.scale - self.padding) / self.w;
        let v = (y / self.scale - self.padding) / self.h;
        let p = (a + (b * (1. + g) - a) * u + (d * (1. + k) - a) * v) * (1. / (1. + g * u + k * v));
        let p = match self.bow {
            Some((horizontal, vertical)) => p + horizontal * (4. * u * (1. - u)) + vertical * (4. * v * (1. - v)),
            None => p + bend(0, u).mix(bend(2, 1. - u), v) + bend(3, 1. - v).mix(bend(1, v), u),
        };
        (p + Point(0.5, 0.5)) * self.scale - Point(0.5, 0.5)
    }

    fn flatten(&self, photo: &RgbImage) -> RgbImage {
        RgbImage::from_par_fn(self.width, self.height, |x, y| {
            let p = self.source(Point(x as f32, y as f32));
            imageops::interpolate_bilinear(photo, p.0, p.1).unwrap_or(Rgb([255; 3]))
        })
    }

    pub(crate) fn render(&self, photo: &RgbImage) -> RgbImage {
        let mut page = self.flatten(photo);
        if is_paper(&page) {
            light(&mut page);
        }
        page
    }

    pub(crate) fn to_photo(&self, quad: &mut crate::Quad, turn: usize, size: (u32, u32)) {
        for corner in quad {
            let [mut x, mut y] = *corner;
            for _ in 0..turn {
                (x, y) = (1. - y, x);
            }
            let p = self.source(Point(x * self.width as f32, y * self.height as f32));
            *corner = [p.0 / size.0 as f32, p.1 / size.1 as f32];
        }
    }

    /// Invert the same curved grid for OCR locations. A line outside the grid
    /// (for instance words on the table) doesn't belong to this page.
    pub(crate) fn locate(&self, page: &mut Page, turn: usize) {
        let (w, h) = (self.width as f32, self.height as f32);
        page.lines.retain_mut(|line| {
            for corner in &mut line.quad {
                let target = Point(corner[0] * page.width, corner[1] * page.height);
                let mut p = Point(w * 0.5, h * 0.5);
                for _ in 0..8 {
                    let origin = self.source(p);
                    let delta = target - origin;
                    if delta.length() < 0.25 {
                        break;
                    }
                    let dx = self.source(p + Point(1., 0.)) - origin;
                    let dy = self.source(p + Point(0., 1.)) - origin;
                    let det = dx.dot(dy.across());
                    if det.abs() < 0.01 {
                        return false;
                    }
                    p = p + Point(delta.dot(dy.across()), dx.dot(delta.across())) * (1. / det);
                }
                if (self.source(p) - target).length() > 2.
                    || !(-2. ..=w + 2.).contains(&p.0)
                    || !(-2. ..=h + 2.).contains(&p.1)
                {
                    return false;
                }
                let (mut x, mut y) = (p.0 / w, p.1 / h);
                for _ in 0..turn {
                    (x, y) = (y, 1. - x);
                }
                *corner = [picture::part(x), picture::part(y)];
            }
            true
        });
        (page.width, page.height) = if turn % 2 == 1 { (h, w) } else { (w, h) };
    }
}

/// Mostly white, in whatever light. A color print, a dark card or a photograph keeps its own tones.
fn is_paper(page: &RgbImage) -> bool {
    let mut colored = 0;
    let mut levels: Vec<u8> = page
        .pixels()
        .step_by(29)
        .map(|p| {
            colored += usize::from(vivid(p));
            p[1]
        })
        .collect();
    levels.sort_unstable();
    let level = |part: usize| u32::from(levels[levels.len() * part / 100]);
    colored * 8 < levels.len() && level(50) * 100 > level(95) * 42
}

/// Estimate the paper with a local upper percentile rather than a maximum (glare)
/// or mean (ink). Use the same gain for every channel so colored marks stay colored.
fn light(page: &mut RgbImage) {
    let side = (page.width().min(page.height()) / 21).max(16);
    let columns = page.width().div_ceil(side);
    let rows = page.height().div_ceil(side);
    let paper = GrayImage::from_fn(columns, rows, |x, y| {
        let mut levels = [0; 256];
        let mut count = 0;
        for j in (y * side..((y + 1) * side).min(page.height())).step_by(2) {
            for i in (x * side..((x + 1) * side).min(page.width())).step_by(2) {
                let [r, g, b] = page.get_pixel(i, j).0;
                levels[(r as usize + 2 * g as usize + b as usize) / 4] += 1;
                count += 1;
            }
        }
        let mut target = count * 15 / 100;
        let p = (0..256)
            .rev()
            .find(|&v| {
                target -= levels[v];
                target < 0
            })
            .unwrap_or(255);
        image::Luma([p.max(100) as u8])
    });
    page.par_enumerate_pixels_mut().for_each(|(x, y, pixel)| {
        let point = Point(x as f32 / side as f32 - 0.5, y as f32 / side as f32 - 0.5);
        let white = imageops::interpolate_bilinear(
            &paper,
            point.0.clamp(0., (columns - 1) as f32),
            point.1.clamp(0., (rows - 1) as f32),
        )
        .unwrap()[0];
        let gain = 300. / white as f32;
        *pixel = Rgb(pixel.0.map(|c| (258. - (white as f32 - c as f32) * gain) as u8));
    });
}

#[derive(Default)]
struct Coverage {
    seen: u32,
    out: u32,
    not_dark: u32,
    sheet: u32,
    filled: u32,
}

impl Proof {
    fn clear(mask: &GrayImage) -> bool {
        let count = |from: u8, to: u8| mask.pixels().filter(|p| (from..=to).contains(&p[0])).count();
        count(40, 214) * 10 < count(151, 255)
    }

    pub(crate) fn new(photo: &RgbImage, see: impl FnOnce(&RgbImage) -> Option<GrayImage>) -> Option<Self> {
        if photo.width().min(photo.height()) < 120 {
            return None;
        }
        let scale = (photo.width().max(photo.height()) as f32 / 720.).max(1.);
        let color = imageops::thumbnail(
            photo,
            (photo.width() as f32 / scale).round() as u32,
            (photo.height() as f32 / scale).round() as u32,
        );
        let (w, h) = color.dimensions();
        if w.min(h) < 64 {
            return None;
        }
        let mask = imageops::resize(&see(&color)?, w, h, imageops::FilterType::Triangle);
        let gray = imageops::grayscale(&color);
        Some(Self {
            clear: Self::clear(&mask),
            scale,
            color,
            gray,
            mask,
        })
    }

    pub(crate) fn plan(&self, legacy: bool) -> Option<(Projection, Option<Projection>)> {
        let sheet = Sheet::find(self, legacy)?;
        if legacy {
            return Some((sheet.projection(self.scale), None));
        }
        Some(sheet.straighten(self, self.scale))
    }

    pub(crate) fn retry(mut self, see: impl FnOnce(&RgbImage) -> Option<GrayImage>) -> Option<Projection> {
        let (w, h) = self.color.dimensions();
        let contrast = RgbImage::from_fn(w, h, |x, y| {
            Rgb(self
                .color
                .get_pixel(x, y)
                .0
                .map(|v| v.saturating_sub(100).saturating_mul(2)))
        });
        let mask = imageops::resize(&see(&contrast)?, w, h, imageops::FilterType::Triangle);
        if !Self::clear(&mask) {
            return None;
        }
        let original = std::mem::replace(&mut self.mask, mask);
        self.clear = true;
        let sheet = Sheet::find(&self, false)?;
        let four_edges = |sheet: &Sheet| sheet.corners.iter().all(|&p| self.has(p)) && sheet.has_rim(&self);
        if !four_edges(&sheet) {
            return None;
        }
        let (grid, _) = sheet.straighten(&self, self.scale);
        let first = grid.sheet.coverage(&original, &self.color);
        (four_edges(&grid.sheet)
            && first.filled * 100 >= first.sheet * 98
            && first.out * 100 > first.seen * 3
            && first.out * 5 <= first.seen
            && first.not_dark * 20 <= first.out
            && grid.sheet.holds(&self, false))
        .then_some(grid)
    }
}

#[cfg(test)]
fn plan(
    photo: &RgbImage,
    see: impl FnOnce(&RgbImage) -> Option<GrayImage>,
    legacy: bool,
) -> Option<(Projection, Option<Projection>)> {
    Proof::new(photo, see)?.plan(legacy)
}

#[cfg(test)]
fn scan(photo: &RgbImage, see: impl FnOnce(&RgbImage) -> Option<GrayImage>) -> Option<(RgbImage, Projection)> {
    let (plain, _) = plan(photo, see, false)?;
    Some((plain.render(photo), plain))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Line, Source};
    use std::ops::Range;

    /// The model has nothing to say.
    fn blind(proof: &RgbImage) -> Option<GrayImage> {
        Some(GrayImage::new(proof.width(), proof.height()))
    }

    /// The model sees this part of the picture, given in parts of its sides.
    fn seen(x: Range<f32>, y: Range<f32>) -> impl FnOnce(&RgbImage) -> Option<GrayImage> {
        move |proof| {
            Some(GrayImage::from_fn(320, 320, |i, j| {
                let (i, j) = (i as f32 / 320., j as f32 / 320.);
                assert!(proof.width() <= 720 && proof.height() <= 720);
                image::Luma([if x.contains(&i) && y.contains(&j) { 255 } else { 0 }])
            }))
        }
    }

    fn receipt(table: u8) -> RgbImage {
        RgbImage::from_fn(480, 720, |x, y| {
            let bend = (6. * (y as f32 * 0.01).sin()) as i32;
            let u = x as i32 - bend - y as i32 / 19;
            let v = y as i32 + u / 16;
            if !(128..=312).contains(&u) || !(68..=676).contains(&v) {
                return Rgb([table; 3]);
            }
            match (u, v) {
                (130..=139 | 301..=310, 70..=79 | 665..=674) => Rgb([200, 20, 20]),
                (157..=179, 137..=142) => Rgb([225; 3]),
                (150..=290, 125..=155) => Rgb([20; 3]),
                (150..=285, 200..=470) if v % 33 < 4 => Rgb([70; 3]),
                _ => Rgb([235 - (v / 9) as u8; 3]),
            }
        })
    }

    #[test]
    fn keeps_corner_marks_and_white_on_black_across_the_shadow() {
        for table in [35, 75] {
            let (page, _) = scan(&receipt(table), blind).unwrap();
            let (w, h) = page.dimensions();
            assert!((180..220).contains(&w) && (600..650).contains(&h));
            for x in [0, w - 35] {
                for y in [0, h - 35] {
                    let corner = imageops::crop_imm(&page, x, y, 35, 35).to_image();
                    assert!(corner.pixels().filter(|p| p[0] > 170 && p[1] < 55).count() > 40);
                }
            }
            assert!(page.get_pixel(w / 2, h - 75)[0] > 240);
            assert!(page.get_pixel(w / 2, 80)[0] < 45);
            assert!((65..85).any(|y| page.get_pixel(50, y)[0] > 220));
        }
    }

    #[test]
    fn a_page_that_runs_off_the_frame_is_cut_along_the_edges_that_are_there() {
        let whole = receipt(50);
        let cropped = imageops::crop_imm(&whole, 0, 100, 480, 620).to_image();
        let (page, _) = scan(&cropped, blind).unwrap();
        assert!((180..230).contains(&page.width()) && (565..625).contains(&page.height()));
        let dark = |image: &RgbImage| image.pixels().filter(|p| p[0] < 90 && p[1] < 90).count() as f32;
        let print = imageops::crop_imm(&cropped, 150, 80, 170, 310).to_image();
        assert!(dark(&page) > 0.9 * dark(&print));
    }

    #[test]
    fn no_cut_when_only_a_printed_box_is_visible() {
        let frame = RgbImage::from_fn(500, 650, |x, y| {
            let inside = (50..450).contains(&x) && (50..600).contains(&y);
            let border = inside && (!(58..442).contains(&x) || !(58..592).contains(&y));
            Rgb([if border { 20 } else { 230 }; 3])
        });
        assert!(scan(&frame, blind).is_none());
        assert!(scan(&RgbImage::new(3, 4000), blind).is_none());
    }

    #[test]
    fn a_color_print_does_not_get_white_balance_or_contrast_changes() {
        let card = RgbImage::from_fn(500, 680, |x, y| {
            if (65..435).contains(&x) && (90..590).contains(&y) {
                if x < 250 {
                    Rgb([25, 65, 10])
                } else {
                    Rgb([55, 160, 220])
                }
            } else {
                Rgb([105; 3])
            }
        });
        let (page, _) = scan(&card, seen(0.13..0.87, 90. / 680. ..590. / 680.)).unwrap();
        assert_eq!(page.get_pixel(100, 210).0, [25, 65, 10]);
        assert_eq!(page.get_pixel(300, 210).0, [55, 160, 220]);
    }

    #[test]
    fn a_dark_card_on_a_white_table_keeps_its_tones() {
        let card = RgbImage::from_fn(500, 680, |x, y| match (x, y) {
            (180..220, 180..220) => Rgb([200; 3]),
            (65..435, 90..590) => Rgb([40 + (y / 20) as u8; 3]),
            _ => Rgb([225; 3]),
        });
        let (page, _) = scan(&card, seen(0.13..0.87, 90. / 680. ..590. / 680.)).unwrap();
        assert_eq!(page.get_pixel(50, 250)[0], page.get_pixel(300, 250)[0]);
        assert!((45..65).contains(&page.get_pixel(300, 250)[0]));
    }

    #[test]
    fn an_edge_can_be_as_far_away_as_the_other_corner() {
        let photo = RgbImage::from_fn(720, 720, |x, y| Rgb([if x + y / 40 > 30 { 220 } else { 60 }; 3]));
        assert!(scan(&photo, seen(0.97..1., 0.4..0.6)).is_none());
    }

    #[test]
    fn a_fold_is_not_the_end_of_a_page() {
        let folded = RgbImage::from_fn(500, 700, |x, y| {
            let bend = if y < 280 { (280 - y) / 9 } else { 0 };
            let inside = (90 + bend..410 + bend).contains(&x) && y > 30;
            Rgb([if !inside {
                45
            } else if y < 280 {
                165
            } else {
                215
            }; 3])
        });
        assert!(scan(&folded, seen(0.18..0.82, 0.4..1.)).is_none_or(|(page, _)| page.height() > 640));
    }

    #[test]
    fn a_word_follows_the_same_warp_and_quarter_turn_as_the_pixels() {
        let (image, grid) = scan(&receipt(35), blind).unwrap();
        let quad = [[0.2, 0.3], [0.8, 0.3], [0.8, 0.4], [0.2, 0.4]];
        let source = quad.map(|[x, y]| {
            let p = grid.source(Point(x * image.width() as f32, y * image.height() as f32));
            [p.0 / 480., p.1 / 720.]
        });
        let mut page = Page {
            scan: None,
            number: 1,
            source: Source::Picture,
            width: 480.,
            height: 720.,
            lines: vec![Line {
                text: "A".into(),
                row: 0,
                sure: 1.,
                edges: vec![0., 1.],
                quad: source,
            }],
        };
        grid.locate(&mut page, 1);
        for ([x, y], [u, v]) in quad.into_iter().zip(page.lines[0].quad) {
            assert!((u - y).abs() < 0.002 && (v + x - 1.).abs() < 0.002);
        }
    }

    #[test]
    fn a_light_panel_on_a_dark_page_is_not_the_page() {
        let flyer = RgbImage::from_fn(500, 700, |x, y| {
            if !(40..460).contains(&x) || !(40..660).contains(&y) {
                Rgb([150; 3])
            } else if (90..410).contains(&x) && (250..560).contains(&y) {
                Rgb([240; 3])
            } else if y % 40 < 6 && (80..420).contains(&x) {
                Rgb([75; 3])
            } else {
                Rgb([40; 3])
            }
        });
        assert!(scan(&flyer, blind).is_some_and(|(page, _)| page.height() < 400));
        let (page, _) = scan(&flyer, seen(0.08..0.92, 40. / 700. ..660. / 700.)).unwrap();
        assert!(page.width() > 420 && page.height() > 620);
    }

    #[test]
    fn a_page_of_which_the_model_sees_a_part_stays_whole() {
        let faint = RgbImage::from_fn(500, 700, |x, y| {
            let inside = (80..420).contains(&x) && (60..640).contains(&y);
            let ink = inside && (110..390).contains(&x) && y % 30 < 14;
            Rgb([if ink {
                90
            } else if inside {
                205
            } else {
                200
            }; 3])
        });
        assert!(scan(&faint, seen(0.16..0.84, 0.4..640. / 700.)).is_none());
    }
}
