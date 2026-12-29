use super::{Point, at, candidates, light};
use image::{GrayImage, RgbImage, imageops};

pub(crate) const WIDTH: u32 = 1344;
pub(crate) const MAX_HEIGHT: u32 = 24_000;
const SCALE: usize = 7;
const BAND: usize = 24;
const LANES: usize = 3;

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

fn flatten(photo: &RgbImage) -> Option<RgbImage> {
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
    let mut y = edge(false);
    let end = h - edge(true);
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
    let mut page = RgbImage::from_fn(WIDTH, rows.len() as u32, |i, j| {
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

pub(crate) struct Strip {
    image: RgbImage,
    ink: Vec<[u64; LANES]>,
}

impl Strip {
    pub(crate) fn fingerprint(&self) -> &[[u64; LANES]] {
        &self.ink
    }
    pub(crate) fn new(photo: &RgbImage) -> Option<Self> {
        let image = flatten(photo)?;
        let small = imageops::grayscale(&imageops::thumbnail(&image, 192, image.height() / SCALE as u32));
        let ink = small
            .rows()
            .map(|row| {
                let mut lanes = [0; LANES];
                for (x, p) in row.enumerate() {
                    if p[0] < 211 {
                        lanes[x / 64] |= 1 << (x % 64);
                    }
                }
                lanes
            })
            .collect();
        Some(Self { image, ink })
    }
}

#[derive(Clone, Copy)]
struct Match {
    delta: i32,
    start: usize,
    end: usize,
}

fn overlap(a: &Strip, b: &Strip) -> Option<Match> {
    let mut votes = Vec::new();
    let mask = (1u64 << 48) - 1;
    for i in (0..=a.ink.len() - BAND).step_by(BAND / 2) {
        for lane in 0..LANES {
            let patch: [u64; BAND] = std::array::from_fn(|k| (a.ink[i + k][lane] >> 8) & mask);
            let count = patch.iter().map(|p| p.count_ones()).sum::<u32>();
            if !(65..600).contains(&count) {
                continue;
            }
            let mut scores = vec![0.; b.ink.len() - BAND + 1];
            for (j, score) in scores.iter_mut().enumerate() {
                for shift in 2..=14 {
                    let mut hits = 0;
                    let mut total = count;
                    for (k, row) in patch.iter().enumerate() {
                        let bits = (b.ink[j + k][lane] >> shift) & mask;
                        hits += (bits & row).count_ones();
                        total += bits.count_ones();
                    }
                    *score = f32::max(*score, 2. * hits as f32 / total as f32);
                }
            }
            let (j, &best) = scores.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1))?;
            if best > 0.64
                && !scores
                    .iter()
                    .enumerate()
                    .any(|(k, &s)| k.abs_diff(j) > 5 && s > best - 0.045)
            {
                votes.push((i as i32 - j as i32, i, lane));
            }
        }
    }
    let support = |offset: i32| votes.iter().filter(move |&&(v, _, _)| v.abs_diff(offset) <= 4);
    let &(offset, _, _) = votes.iter().max_by_key(|v| support(v.0).count())?;
    let matches: Vec<_> = support(offset).collect();
    let (first, last) = (matches.first()?, matches.last()?);
    let span = (a.ink.len() - offset.max(0) as usize).min(b.ink.len() - (-offset).max(0) as usize);
    let rival = votes
        .iter()
        .filter(|v| v.0.abs_diff(offset) > 8)
        .map(|v| support(v.0).count())
        .max()
        .unwrap_or(0);
    if matches.len() < 5
        || matches.len() <= 2 * rival
        || last.1 - first.1 < 36.max(span / 2)
        || matches.iter().all(|m| m.2 == first.2)
    {
        return None;
    }
    let mut shifts: Vec<_> = matches.iter().map(|m| m.0).collect();
    shifts.sort_unstable();
    let delta = shifts[shifts.len() / 2];
    let origin = delta.max(0) as usize;
    Some(Match {
        delta,
        start: (first.1 + BAND / 2).saturating_sub(origin),
        end: (last.1 + BAND / 2).saturating_sub(origin),
    })
}

fn cut(a: &Strip, b: &Strip, found: Match) -> Option<(u32, u32)> {
    let offset = found.delta.unsigned_abs() as usize;
    let length = (a.ink.len() - offset).min(b.ink.len());
    let density = |s: &Strip, i: usize| {
        s.ink[i - 1..=i + 1]
            .iter()
            .map(|[a, b, c]| (a >> 7).count_ones() + b.count_ones() + (c << 7).count_ones())
            .sum::<u32>()
    };
    let mut best = None;
    for j in 18.max(found.start)..found.end.min(length.saturating_sub(18)) {
        for i in offset + j - 2..=offset + j + 2 {
            let ink = density(a, i) + density(b, j);
            let score = ink * 4 + i.abs_diff(offset + j) as u32 * 3 + j.abs_diff(length / 2) as u32 / 5;
            if ink < 18 && best.is_none_or(|(s, _, _)| score < s) {
                best = Some((score, i, j));
            }
        }
    }
    let (_, i, j) = best?;
    Some(((i * SCALE + 3) as u32, (j * SCALE + 3) as u32))
}

pub(crate) fn join(strips: &[Strip]) -> Option<RgbImage> {
    let n = strips.len();
    let mut after = vec![vec![None; n]; n];
    for i in 0..n {
        for j in i + 1..n {
            if let Some(found) = overlap(&strips[i], &strips[j]) {
                let delta = found.delta;
                let (a, b) = if delta > 0 { (i, j) } else { (j, i) };
                let offset = delta.unsigned_abs() as usize;
                if offset < 18 || offset + strips[b].ink.len() < strips[a].ink.len() + 18 {
                    return None;
                }
                after[a][b] = Some(found);
            }
        }
    }
    let mut left: Vec<_> = (0..n).collect();
    let mut pieces = vec![];
    let mut start = 0;
    let mut height = 0;
    while !left.is_empty() {
        let mut heads = left
            .iter()
            .copied()
            .filter(|&i| left.iter().all(|&j| after[j][i].is_none()));
        let i = heads.next()?;
        if heads.next().is_some() {
            return None;
        }
        left.retain(|&j| j != i);
        let a = &strips[i];
        let (end, next) = if left.is_empty() {
            (a.image.height(), 0)
        } else {
            let &j = left.iter().find(|&&j| left.iter().all(|&k| after[k][j].is_none()))?;
            cut(a, &strips[j], after[i][j]?)?
        };
        if end <= start {
            return None;
        }
        pieces.push((&a.image, start, end));
        height += end - start;
        start = next;
    }
    if height > MAX_HEIGHT {
        return None;
    }
    let mut page = RgbImage::new(WIDTH, height);
    let mut y = 0;
    for (image, start, end) in pieces {
        imageops::replace(
            &mut page,
            &imageops::crop_imm(image, 0, start, WIDTH, end - start).to_image(),
            0,
            y,
        );
        y += i64::from(end - start);
    }
    Some(page)
}
