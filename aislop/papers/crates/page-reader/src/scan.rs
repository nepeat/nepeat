//! Find the four outside edges on a small proof. Walk each edge to follow curled paper, then
//! sample the original just once through the resulting curved perspective grid.

use crate::{Page, picture};
use image::{GrayImage, Rgb, RgbImage, imageops};
use std::ops::{Add, Mul, Sub};

#[derive(Clone, Copy, Debug, Default)]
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

/// A signed Hough vote: a stroke has a dark edge too, whereas a sheet gets lighter
/// towards the middle. Keep several lines on each side for busy backgrounds.
fn candidates(proof: &GrayImage, center: Point) -> [Vec<Edge>; 4] {
    let mut votes = vec![0u32; 360 * 540];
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
                    let index = bin * 540 + distance.round() as usize;
                    votes[index] += contrast.clamp(36, 60) as u32;
                }
            }
        }
    }
    std::array::from_fn(|side| {
        let mut peaks = vec![];
        for angle in (side + 1) * 90 - 58..=(side + 1) * 90 + 58 {
            let start = (angle % 360) * 540;
            let inward = normals[angle % 360];
            for (i, w) in votes[start..start + 540].windows(9).enumerate() {
                let count = w.iter().sum::<u32>();
                if count > 1800 {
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

/// A full-bleed print has no white rim. Fit supporting lines to the outside
/// of its colors, ignoring isolated specks, then verify all four in luminance.
fn color_edges(small: &RgbImage) -> Option<[Vec<Edge>; 4]> {
    let points: Vec<_> = small
        .enumerate_pixels()
        .step_by(7)
        .filter(|(_, _, p)| vivid(p))
        .map(|(x, y, _)| Point(x as f32, y as f32))
        .collect();
    if points.len() * 7 * 6 < (small.width() * small.height()) as usize {
        return None;
    }
    Some(std::array::from_fn(|side| {
        let mut best = 0;
        let mut edges = vec![];
        for offset in -45..=45 {
            let (sin, cos) = (((side + 1) as i32 * 90 + offset) as f32).to_radians().sin_cos();
            let inward = Point(cos, sin);
            let mut distances: Vec<_> = points.iter().map(|p| p.dot(inward)).collect();
            let distance = *distances.select_nth_unstable_by(points.len() / 500, f32::total_cmp).1;
            let support = distances.iter().filter(|&&d| d - distance < 8.).count();
            if support > best {
                best = support;
                edges = vec![Edge { inward, distance }];
            }
        }
        edges
    }))
}

fn straight_edge(proof: &GrayImage, a: Point, b: Point) -> Option<f32> {
    let normal = (b - a).across() * (1. / (b - a).length());
    let mut strength = 0.;
    let mut weak = 0;
    for i in 0..STEPS {
        let p = a.mix(b, (i as f32 + 0.5) / STEPS as f32);
        let mut best = 0f32;
        for j in -7..=7 {
            let q = p + normal * j as f32;
            let contrast = at(proof, q + normal * 2.) - at(proof, q - normal * 2.);
            best = best.max(contrast.abs().min(70.) - (j as f32).abs() * 3.);
        }
        if best < 13. {
            weak += 1;
            if weak > 5 {
                return None;
            }
        }
        strength += best;
    }
    (strength > 950.).then_some(strength / 35.)
}

fn trace(proof: &GrayImage, a: Point, b: Point) -> Option<([Point; STEPS + 1], f32)> {
    let normal = (b - a).across() * (1. / (b - a).length());
    let mut offsets = [0.; STEPS + 1];
    let mut good = 0;
    let mut strength = 0.;
    let mut outside = 0.;
    let mut ends = [0, 0];
    for n in 0..=STEPS {
        let i = n * 13 % (STEPS + 1);
        let offset = &mut offsets[i];
        let p = a.mix(b, (i as f32 / STEPS as f32).clamp(0.024, 0.976));
        let mut best = 0.;
        for j in -15..=15 {
            let x = j as f32;
            let sample = |d| at(proof, p + normal * (x + d));
            let inside = sample(3.).min(sample(6.));
            let contrast = inside.min(sample(2.)) - sample(-2.).max(sample(-4.));
            let score = contrast.min(110.) - x.abs() * 1.6;
            if inside > 86. && score > best {
                best = score;
                *offset = x;
            }
        }
        if best > 6. {
            good += 1;
            if i < 5 {
                ends[0] += 1;
            }
            if i > STEPS - 5 {
                ends[1] += 1;
            }
        }
        if n >= 6 && good * 3 < 2 * n {
            return None;
        }
        strength += best.min(55.);
        let sample = |d| at(proof, p + normal * (*offset + d));
        outside += (sample(7.) - sample(-36.).max(sample(-20.)).max(sample(-50.))).min(25.);
    }
    if good < 25 || strength < 285. || outside < 240. || ends.contains(&0) {
        return None;
    }
    let curve = std::array::from_fn(|i| {
        let i = i.clamp(2, STEPS - 2);
        let mut near = [offsets[i - 1], offsets[i], offsets[i + 1]];
        near.sort_unstable_by(f32::total_cmp);
        normal * near[1]
    });
    Some((curve, good as f32 + strength / 55.))
}

struct Sheet {
    corners: [Point; 4],
    curves: [[Point; STEPS + 1]; 4],
}

impl Sheet {
    fn find(proof: &GrayImage, color: Option<[Vec<Edge>; 4]>) -> Option<Self> {
        let frame = Point(proof.width() as f32, proof.height() as f32);
        let full_bleed = color.is_some();
        let [top, right, bottom, left] = color.unwrap_or_else(|| candidates(proof, frame * 0.5));
        let mut best = 0.;
        let mut found = None;
        for &a in &top {
            for &c in &bottom {
                if a.inward.dot(c.inward) > -0.92 {
                    continue;
                }
                for &b in &right {
                    for &d in &left {
                        let edges = [a, b, c, d];
                        if b.inward.dot(d.inward) > -0.92
                            || (0..4).any(|i| edges[i].inward.across().dot(edges[(i + 1) % 4].inward) < 0.78)
                        {
                            continue;
                        }
                        let corners: [Point; 4] = std::array::from_fn(|i| edges[(i + 3) % 4].corner(edges[i]));
                        if corners
                            .iter()
                            .any(|p| p.0 < 5. || p.1 < 5. || p.0 > frame.0 - 5. || p.1 > frame.1 - 5.)
                        {
                            continue;
                        }
                        let [tl, tr, br, bl] = corners;
                        let area = (br - tl).across().dot(bl - tr) * 0.5 / (frame.0 * frame.1);
                        let side = |i: usize| (corners[i % 4] - corners[(i + 1) % 4]).length();
                        if area < 0.115 || (0..4).any(|i| side(i) < 56. || side(i) < 0.7 * side(i + 2)) {
                            continue;
                        }
                        let mut score = area * 110.;
                        let mut curves = [[Point::default(); STEPS + 1]; 4];
                        for i in 0..4 {
                            let (from, to) = (corners[i], corners[(i + 1) % 4]);
                            let edge = if full_bleed {
                                straight_edge(proof, from, to).map(|s| ([Point::default(); STEPS + 1], s))
                            } else {
                                trace(proof, from, to)
                            };
                            let Some((curve, value)) = edge else {
                                score = 0.;
                                break;
                            };
                            curves[i] = curve;
                            score += value;
                        }
                        if score > best {
                            best = score;
                            found = Some(Self { corners, curves });
                        }
                    }
                }
            }
        }
        found.filter(|sheet| !sheet.continues(proof) && sheet.curves.iter().flatten().all(|d| d.length() < 13.5))
    }

    /// Opposite edges that carry on past the proposed cut are usually the sides
    /// of a longer sheet crossing a fold, printed band or shadow.
    fn continues(&self, proof: &GrayImage) -> bool {
        let extended = |i: usize, end: usize| {
            let a = self.corners[i];
            let b = self.corners[(i + 1) % 4];
            let direction = (b - a) * (1. / (b - a).length());
            let normal = direction.across();
            let corner = if end == 0 { a } else { b };
            let offset = self.curves[i][end * STEPS];
            (1..=5)
                .filter(|j| {
                    let p = corner + offset + direction * ((j * 9) as f32 * if end == 0 { -1. } else { 1. });
                    at(proof, p + normal * 7.) - at(proof, p - normal * 7.) > 15.
                })
                .count()
                >= 4
        };
        (0..4).any(|i| extended(i, 0) && extended((i + 2) % 4, 1))
    }

    fn projection(self, scale: f32) -> Projection {
        let [a, b, c, d] = self.corners;
        let w = ((b - a).length() + (c - d).length()) * 0.5;
        let h = ((d - a).length() + (c - b).length()) * 0.5;
        let bend = self.curves.iter().flatten().map(|p| p.length()).fold(0., f32::max);
        let padding = (5. + w.min(h) * 0.007).max(bend);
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
        }
    }
}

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
}

impl Projection {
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
        let p = p + bend(0, u).mix(bend(2, 1. - u), v) + bend(3, 1. - v).mix(bend(1, v), u);
        (p + Point(0.5, 0.5)) * self.scale - Point(0.5, 0.5)
    }

    fn flatten(&self, photo: &RgbImage) -> RgbImage {
        RgbImage::from_fn(self.width, self.height, |x, y| {
            let p = self.source(Point(x as f32, y as f32));
            imageops::interpolate_bilinear(photo, p.0, p.1).unwrap_or(Rgb([255; 3]))
        })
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
    for (x, y, pixel) in page.enumerate_pixels_mut() {
        let point = Point(x as f32 / side as f32 - 0.5, y as f32 / side as f32 - 0.5);
        let white = imageops::interpolate_bilinear(
            &paper,
            point.0.clamp(0., (columns - 1) as f32),
            point.1.clamp(0., (rows - 1) as f32),
        )
        .unwrap()[0];
        let gain = 300. / white as f32;
        *pixel = Rgb(pixel.0.map(|c| (258. - (white as f32 - c as f32) * gain) as u8));
    }
}

pub(crate) fn scan(photo: &RgbImage) -> Option<(RgbImage, Projection)> {
    if photo.width().min(photo.height()) < 120 {
        return None;
    }
    let scale = (photo.width().max(photo.height()) as f32 / 720.).max(1.);
    let small = imageops::thumbnail(
        photo,
        (photo.width() as f32 / scale).round() as u32,
        (photo.height() as f32 / scale).round() as u32,
    );
    if small.width().min(small.height()) < 64 {
        return None;
    }
    let proof = imageops::grayscale(&small);
    let sheet = Sheet::find(&proof, None).or_else(|| Sheet::find(&proof, Some(color_edges(&small)?)))?;
    let projection = sheet.projection(scale);
    let mut page = projection.flatten(photo);
    let colored = page.pixels().step_by(29).filter(|p| vivid(p)).count();
    if colored * 29 * 8 < (page.width() * page.height()) as usize {
        light(&mut page);
    }
    Some((page, projection))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Line, Source};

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
            let (page, _) = scan(&receipt(table)).unwrap();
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
    fn no_cut_when_a_page_runs_off_the_frame_or_only_a_printed_box_is_visible() {
        let cropped = imageops::crop_imm(&receipt(50), 0, 100, 480, 620).to_image();
        assert!(scan(&cropped).is_none());
        let frame = RgbImage::from_fn(500, 650, |x, y| {
            let inside = (50..450).contains(&x) && (50..600).contains(&y);
            let border = inside && (!(58..442).contains(&x) || !(58..592).contains(&y));
            Rgb([if border { 20 } else { 230 }; 3])
        });
        assert!(scan(&frame).is_none());
        assert!(scan(&RgbImage::new(3, 4000)).is_none());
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
        let (page, _) = scan(&card).unwrap();
        assert_eq!(page.get_pixel(100, 210).0, [25, 65, 10]);
        assert_eq!(page.get_pixel(300, 210).0, [55, 160, 220]);
    }

    #[test]
    fn a_word_follows_the_same_warp_and_quarter_turn_as_the_pixels() {
        let (image, grid) = scan(&receipt(35)).unwrap();
        let quad = [[0.2, 0.3], [0.8, 0.3], [0.8, 0.4], [0.2, 0.4]];
        let source = quad.map(|[x, y]| {
            let p = grid.source(Point(x * image.width() as f32, y * image.height() as f32));
            [p.0 / 480., p.1 / 720.]
        });
        let mut page = Page {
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
}
