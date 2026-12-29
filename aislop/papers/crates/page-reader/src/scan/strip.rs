use super::{Point, area, at, candidates, light};
use image::{GrayImage, RgbImage, imageops};

pub(crate) const WIDTH: u32 = 1344;
pub(crate) const MAX_HEIGHT: u32 = 24_000;

struct Side {
    middle: f32,
    slope: f32,
    offsets: [f32; 33],
}

impl Side {
    fn x(&self, t: f32) -> f32 {
        let i = (32. * t).clamp(0., 31.999);
        let d = i.fract();
        self.middle + self.slope * (t - 0.5) + (1. - d) * self.offsets[i as usize] + d * self.offsets[i as usize + 1]
    }
}

fn sides(proof: &GrayImage) -> Option<[Side; 2]> {
    let (w, h) = (proof.width() as f32, proof.height() as f32);
    let all = candidates(proof, Point(w / 2., h / 2.));
    let find = |side: usize, sign: f32| {
        all[side]
            .iter()
            .filter(|e| e.inward.0 * sign > 0.94)
            .filter_map(|e| {
                let slope = -h * e.inward.1 / e.inward.0;
                let middle = e.distance / e.inward.0 + slope / 2.;
                let mut score = 0.;
                let mut samples = [0.; 33];
                for (i, offset) in samples.iter_mut().enumerate() {
                    let t = (i as f32 / 32.).clamp(0.015, 0.985);
                    let p = Point(middle + slope * (t - 0.5), t * h);
                    let mut best = 0.;
                    for dx in -14..=14 {
                        let value = |d| at(proof, p + Point(dx as f32 + d * sign, 0.));
                        let inside = value(2.).min(value(5.));
                        let contrast = inside - value(-2.).max(value(-5.));
                        let strength = contrast.min(110.) - 1.8 * (dx as f32).abs();
                        if inside > 95. && strength > best {
                            best = strength;
                            *offset = dx as f32;
                        }
                    }
                    score += best.min(55.);
                }
                let offsets = std::array::from_fn(|i| {
                    let i = i.clamp(2, 30);
                    let mut near = [samples[i - 1], samples[i], samples[i + 1]];
                    near.sort_unstable_by(f32::total_cmp);
                    near[1]
                });
                (score > 520.).then_some((score, Side { middle, slope, offsets }))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0))
            .map(|(_, s)| s)
    };
    Some([find(3, 1.)?, find(1, -1.)?])
}

fn tilt(proof: &GrayImage, left: &Side, right: &Side) -> Vec<f32> {
    let h = proof.height() as f32;
    let slope = -(left.slope + right.slope) / (2. * h);
    let mut angles = Vec::new();
    for center in (0..proof.height() + 80).step_by(80) {
        let mut points = vec![];
        for y in center.saturating_sub(90)..(center + 90).min(proof.height()) {
            let t = y as f32 / h;
            let (a, b) = (left.x(t), right.x(t));
            let middle = (a + b) / 2.;
            for x in (a + (b - a) * 0.07).max(0.) as u32..((b - (b - a) * 0.07) as u32).min(proof.width()) {
                let value = proof.get_pixel(x, y)[0];
                if value < 155 {
                    points.push((x as f32 - middle, y as f32));
                }
            }
        }
        let best = (-16..=16)
            .max_by_key(|&i| {
                let angle = slope + i as f32 / 200.;
                let mut rows = [0u32; 1024];
                for &(x, y) in &points {
                    rows[((100. + y - angle * x).round() as usize).min(1023)] += 1;
                }
                let score: u32 = rows.windows(2).map(|r| (r[0] + r[1]).pow(2)).sum();
                score.saturating_sub(score / 1000 * (i * i) as u32)
            })
            .unwrap();
        angles.push(if points.len() < 180 {
            slope
        } else {
            slope + best as f32 / 200.
        });
    }
    angles
}

/// The strip of paper between the two long sides, with `words` as the corners of every line of words on the photo.
/// Nothing when words lie beside it, which could be a column of the page.
pub(crate) fn flatten(photo: &RgbImage, words: &[Vec<[f32; 2]>]) -> Option<RgbImage> {
    let scale = photo.width().max(photo.height()) as f32 / 720.;
    let w = (photo.width() as f32 / scale).round() as u32;
    let h = (photo.height() as f32 / scale).round() as u32;
    if w.min(h) < 128 || scale < 0.5 {
        return None;
    }
    let proof = imageops::grayscale(&imageops::thumbnail(photo, w, h));
    let [left, right] = sides(&proof)?;
    let h = h as f32;
    let span = |t| right.x(t) - left.x(t);
    let width = span(0.5);
    if width < h * 0.22 || (0..=32).any(|i| !(0.7..1.3).contains(&(span(i as f32 / 32.) / width))) {
        return None;
    }
    let edge = |bottom: bool| {
        for i in 4..(h * 0.32) as i32 {
            let y = if bottom { h - i as f32 } else { i as f32 };
            let t = y / h;
            let support = (2..19)
                .filter(|&n| {
                    let x = left.x(t) + span(t) * n as f32 / 20.;
                    let sample = |d: f32| at(&proof, Point(x, y + if bottom { -d } else { d }));
                    sample(9.).min(sample(16.)) - sample(-3.).max(sample(-9.)).max(sample(-16.)) > 30.
                })
                .count();
            if support >= 12 {
                return (i - 4) as f32;
            }
        }
        0.
    };
    let (mut inside, mut outside, mut beside) = (0., 0., 0);
    let (mut first, mut last) = (h, 0f32);
    for line in words {
        let points: Vec<_> = line.iter().map(|p| Point(p[0] / scale, p[1] / scale)).collect();
        let middle = points.iter().fold(Point(0., 0.), |a, &p| a + p) * (1. / points.len() as f32);
        let t = middle.1 / h;
        if (left.x(t)..right.x(t)).contains(&middle.0) {
            inside += area(line);
            first = points.iter().map(|p| p.1).fold(first, f32::min);
            last = points.iter().map(|p| p.1).fold(last, f32::max);
        } else {
            outside += area(line);
            beside += 1;
        }
    }
    if beside > 1 && outside > 0.05 * inside {
        return None;
    }
    // A dark bar or the end of a shadow looks like the end of the paper, but words go on behind it.
    let (top, bottom) = (edge(false), h - edge(true));
    let mut y = if first < top { 0. } else { top };
    let end = if last > bottom { h } else { bottom };
    let mut rows = vec![];
    let angles = tilt(&proof, &left, &right);
    while y < end && rows.len() < 5 * WIDTH as usize {
        let t = y / h;
        let step = span(t) * 1.035 / WIDTH as f32;
        let index = (y / 80.) as usize;
        let angle = angles[index] + (angles[index + 1] - angles[index]) * (y / 80.).fract();
        rows.push(((right.x(t) + left.x(t)) * 0.5, y, step, angle));
        y += step;
    }
    if y < end || rows.len() < WIDTH as usize / 2 {
        return None;
    }
    let mut page = RgbImage::from_par_fn(WIDTH, rows.len() as u32, |i, j| {
        let (x, y, step, tilt) = rows[j as usize];
        let dx = (i as f32 - WIDTH as f32 / 2.) * step;
        imageops::interpolate_bilinear(
            photo,
            ((x + dx) * scale).clamp(0., (photo.width() - 1) as f32),
            ((y + dx * tilt) * scale).clamp(0., (photo.height() - 1) as f32),
        )
        .unwrap()
    });
    light(&mut page);
    Some(page)
}
