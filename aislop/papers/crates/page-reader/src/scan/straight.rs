use super::{Edge, Point, Projection, Proof, STEPS, Sheet, at};
use anyhow::{Context, Result, ensure};

#[derive(serde::Serialize, serde::Deserialize)]
struct Saved {
    corners: [Point; 4],
    padding: f32,
    bow: (Point, Point),
    turn: usize,
}

impl Sheet {
    fn side(&self, i: usize) -> (Point, Point, Point) {
        let (a, b) = (self.corners[i], self.corners[(i + 1) % 4]);
        (a, b, (b - a).across() * (1. / (b - a).length()))
    }

    pub(super) fn has_rim(&self, proof: &Proof) -> bool {
        (0..4).all(|i| {
            let (a, b, inward) = self.side(i);
            let strong = (1..STEPS).filter(|&j| {
                let q = a.mix(b, j as f32 / STEPS as f32) + self.curves[i][j];
                (-4..=4).any(|d| {
                    let p = q + inward * d as f32;
                    proof.contrast(p, inward) >= 35. && proof.is_last(p, inward)
                })
            });
            strong.count() >= 26
        })
    }

    fn refit(&self, proof: &Proof, i: usize) -> Edge {
        let (a, b, inward) = self.side(i);
        let edge = Edge {
            inward,
            distance: a.dot(inward),
        };
        if self.curves[i].iter().all(|p| p.length() < 5.) {
            return edge;
        }
        let curve = &self.curves[i];
        let linear = curve
            .iter()
            .enumerate()
            .all(|(j, p)| (*p - curve[0].mix(curve[STEPS], j as f32 / STEPS as f32)).length() <= 4.);
        let mut points = Vec::new();
        for (j, offset) in curve.iter().enumerate().take(STEPS).skip(1) {
            let t = j as f32 / STEPS as f32;
            if linear {
                points.push((t, offset.dot(inward)));
                continue;
            }
            let p = a.mix(b, t);
            let strength = |d: f32| proof.contrast(p + inward * d, inward) - 0.4 * d.abs();
            let d = (-40..=40)
                .map(|d| d as f32)
                .max_by(|x, y| strength(*x).total_cmp(&strength(*y)))
                .unwrap();
            if strength(d) > 25. && proof.is_last(p + inward * d, inward) {
                points.push((t, d));
            }
        }
        let mut best = (0, 0., 0.);
        for &(t, d) in &points {
            for &(u, e) in &points {
                if u - t < 0.5 {
                    continue;
                }
                let slope = (e - d) / (u - t);
                let intercept = d - t * slope;
                let hits = points
                    .iter()
                    .filter(|&&(x, y)| (y - intercept - x * slope).abs() <= 3.)
                    .count();
                if hits > best.0 {
                    best = (hits, intercept, slope);
                }
            }
        }
        let (hits, start, slope) = best;
        let shift = start.abs().max((start + slope).abs());
        let depth = (a - self.corners[(i + 3) % 4]).length();
        if hits < 26 || slope.abs() > (b - a).length() * 0.12 || shift < 5. || shift > depth * 0.09 {
            return edge;
        }
        let line = b - a + inward * slope;
        let normal = line.across() * (1. / line.length());
        Edge {
            inward: normal,
            distance: (a + inward * start).dot(normal),
        }
    }

    fn bow(&self, i: usize) -> Point {
        let (a, b, _) = self.side(i);
        let fit = |side: usize| {
            let curve = self.curves[side];
            let mut sum = Point::default();
            let mut weight = 0.;
            for (j, p) in curve.iter().enumerate() {
                let t = j as f32 / STEPS as f32;
                let f = 4. * t * (1. - t);
                sum = sum + (*p - curve[0].mix(curve[STEPS], t)) * f;
                weight += f * f;
            }
            sum * (1. / weight)
        };
        let (first, last) = (fit(i), fit(i + 2));
        let mean = first.mix(last, 0.5);
        if mean.length() >= 2.
            && mean.length() < (b - a).length() * 0.04
            && (first - last).length() < 0.5 * mean.length()
        {
            mean
        } else {
            Point::default()
        }
    }

    pub(super) fn straighten(self, proof: &Proof, scale: f32) -> (Projection, Option<Projection>) {
        let edges = [0, 1, 2, 3].map(|i| self.refit(proof, i));
        let corners = std::array::from_fn(|i| edges[(i + 3) % 4].corner(edges[i]));
        let mut plain = Self {
            corners,
            curves: [[Point::default(); STEPS + 1]; 4],
        };
        let adjusted = (0..4).any(|i| (corners[i] - self.corners[i]).length() > 1.);
        if adjusted && !plain.holds(proof, true) {
            plain.corners = self.corners;
        }
        let mut grid = plain.projection(scale);
        for (i, curve) in self.curves.iter().enumerate() {
            let (a, b, _) = self.side(i);
            let (start, _, inward) = grid.sheet.side(i);
            let moved = (a - start).dot(inward).abs().max((b - start).dot(inward).abs());
            if moved < 1. && curve.windows(2).all(|p| (p[1] - p[0]).length() <= 4.) {
                let outside = curve.iter().map(|p| -p.dot(inward)).fold(0., f32::max);
                if outside >= 4. {
                    grid.pad(outside + 9.);
                }
            }
        }
        grid.bow = Some((Point::default(), Point::default()));
        let (x, y) = (self.bow(0), self.bow(1));
        if adjusted || (x.length() == 0. && y.length() == 0.) {
            return (grid, None);
        }
        let vertical = y.length() > x.length();
        let candidate = grid
            .straighter(proof, if vertical { y } else { x }, vertical)
            .map(|bow| {
                let mut bent = grid.clone();
                bent.pad(bow.length() + 2.);
                bent.bow = Some(if vertical {
                    (Point::default(), bow)
                } else {
                    (bow, Point::default())
                });
                bent
            });
        (grid, candidate)
    }
}

impl Projection {
    pub(crate) fn save(&self, turn: usize) -> Result<String> {
        let saved = Saved {
            corners: self.sheet.corners,
            padding: self.padding,
            bow: self.bow.context("Missing scan geometry")?,
            turn,
        };
        Ok(format!("5:{}", serde_json::to_string(&saved)?))
    }

    pub(crate) fn restore(saved: &str, (w, h): (u32, u32)) -> Result<Option<(Self, usize)>> {
        if saved == "5:photo" {
            return Ok(None);
        }
        let Saved {
            corners,
            padding,
            bow,
            turn,
        } = serde_json::from_str(saved.strip_prefix("5:").context("Missing scan")?)?;
        ensure!(
            turn < 4
                && (0.0..=64.).contains(&padding)
                && corners.iter().all(|p| p.length() <= 1500.)
                && bow.0.length() <= 48.
                && bow.1.length() <= 48.,
            "Invalid scan geometry"
        );
        let sheet = Sheet {
            corners,
            curves: [[Point::default(); STEPS + 1]; 4],
        };
        let mut grid = sheet.projection((w.max(h) as f32 / 720.).max(1.));
        grid.pad(padding);
        grid.bow = Some(bow);
        ensure!(
            grid.g.is_finite()
                && grid.k.is_finite()
                && grid.width > 0
                && grid.height > 0
                && u64::from(grid.width) * u64::from(grid.height) <= 4 * u64::from(w) * u64::from(h),
            "Invalid scan size"
        );
        Ok(Some((grid, turn)))
    }

    fn pad(&mut self, margin: f32) {
        self.padding = self.padding.max(margin);
        self.width = ((self.w + 2. * self.padding) * self.scale).round() as u32;
        self.height = ((self.h + 2. * self.padding) * self.scale).round() as u32;
    }

    fn straighter(&self, proof: &Proof, bow: Point, vertical: bool) -> Option<Point> {
        let (a, b, n) = self.sheet.side(usize::from(vertical));
        let length = (b - a).length();
        let depth = if vertical { self.w } else { self.h };
        let mut ink = [vec![], vec![]];
        for i in 0..length as usize {
            let t = i as f32 / length;
            if !(0.06..0.94).contains(&t) {
                continue;
            }
            for j in 10..(depth as usize).saturating_sub(10) {
                let r = j as f32 / depth;
                let (u, v) = if vertical { (1. - r, t) } else { (t, r) };
                let p = Point(
                    (self.padding + u * self.w) * self.scale,
                    (self.padding + v * self.h) * self.scale,
                );
                let q = self.source(p) * (1. / self.scale);
                let gray = |d| at(&proof.gray, q + n * d);
                if gray(0.) + 30. < gray(3.).max(gray(-3.)) {
                    ink[0].push(Point(-(q - a).dot(n.across()), (q - a).dot(n)));
                    ink[1].push(Point(i as f32, j as f32));
                }
            }
        }
        if ink[0].len() < 150 {
            return None;
        }
        let alignment = |points: &[Point]| {
            let mut best = 0.;
            for step in -12..=12 {
                let mut rows = [0u32; 1400];
                for &Point(x, y) in points {
                    let index = (180. + y - x * step as f32 * 0.005).round() as usize;
                    rows[index.min(1399)] += 1;
                }
                let score = rows.windows(2).map(|r| ((r[0] + r[1]) as f32).powi(2)).sum::<f32>();
                best = f32::max(score, best);
            }
            best
        };
        let mut best = alignment(&ink[0]).max(alignment(&ink[1])) * 1.12;
        let mut result = None;
        let mut bent = Vec::with_capacity(ink[1].len());
        for gain in [0.75, 1., 1.25, 1.5, 1.75, 2., 2.25] {
            let offset = bow.dot(n) * gain;
            if offset.abs() > length * 0.04 {
                break;
            }
            bent.clear();
            bent.extend(ink[1].iter().map(|&Point(x, y)| {
                let t = x / length;
                Point(x, y - offset * 4. * t * (1. - t))
            }));
            let score = alignment(&bent);
            if score > best {
                best = score;
                result = Some(n * offset);
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use crate::scan::{Proof, plan, scan};
    use image::{GrayImage, Luma, Rgb, RgbImage};

    fn table(bow: f32) -> RgbImage {
        RgbImage::from_fn(540, 720, |x, y| {
            let t = (x as f32 - 50.) / 440.;
            let v = y as i32 - (4. * bow * t * (1. - t)).round() as i32;
            let clip = (76..103).contains(&x) && (66..90).contains(&v);
            let box_edge = (85..270).contains(&x)
                && (152..174).contains(&v)
                && (!(87..268).contains(&x) || !(154..172).contains(&v));
            let rule = (80..460).contains(&x) && (260..520).contains(&v) && v % 60 < 3;
            let print =
                (215..450).contains(&x) && (260..520).contains(&v) && (12..21).contains(&(v % 60)) && x % 11 < 6;
            let wrinkle = (x as i32 - v / 3 - 207).abs();
            let value = if clip {
                110
            } else if !(50..490).contains(&x) || !(80..640).contains(&v) {
                if bow == 0. && x < 190 && (640..659).contains(&v) {
                    214
                } else {
                    70
                }
            } else if box_edge || rule || print {
                18
            } else {
                221 - (12 - wrinkle).max(0) as u8
            };
            Rgb([value; 3])
        })
    }

    fn mask(image: &RgbImage) -> Option<GrayImage> {
        Some(GrayImage::from_fn(image.width(), image.height(), |x, y| {
            Luma([
                if (50..490).contains(&x) && (80..if x < 190 { 659 } else { 640 }).contains(&y) {
                    255
                } else {
                    0
                },
            ])
        }))
    }

    fn deviation(page: &RgbImage) -> f32 {
        let points: Vec<_> = (50..page.width() - 50)
            .map(|x| {
                let y = (page.height() / 2 - 30..page.height() / 2 + 30)
                    .find(|&y| page.get_pixel(x, y)[0] < 70)
                    .unwrap();
                y as f32
            })
            .collect();
        let last = points.len() - 1;
        points
            .iter()
            .enumerate()
            .map(|(i, y)| (y - points[0] - (points[last] - points[0]) * i as f32 / last as f32).abs())
            .fold(0., f32::max)
    }

    #[test]
    fn a_ridge_behind_a_clipped_sheet_does_not_bend_its_boxes_or_rows() {
        let photo = table(0.);
        let (old, _) = plan(&photo, mask, true).unwrap();
        let (plain, bend) = plan(&photo, mask, false).unwrap();
        let old = old.render(&photo);
        let new = plain.render(&photo);
        let (before, after) = (deviation(&old), deviation(&new));
        assert!(before > 4. && after <= 1., "{before} → {after}");
        assert!(bend.is_none());
        assert!(new.width() < 470 && new.height() < 590);
    }

    #[test]
    fn a_small_mask_spill_needs_four_real_edges() {
        let spill = |_: &RgbImage| {
            Some(GrayImage::from_fn(540, 720, |x, y| {
                Luma([if (50..490).contains(&x) && (49..640).contains(&y) {
                    255
                } else {
                    0
                }])
            }))
        };
        let mut photo = table(0.);
        for y in 640..660 {
            for x in 0..540 {
                photo.put_pixel(x, y, Rgb([70; 3]));
            }
        }
        assert!(plan(&photo, spill, true).is_none());
        let (page, _) = scan(&photo, spill).unwrap();
        assert!(page.width() < 470 && page.height() < 590);
        let blank = RgbImage::from_pixel(540, 720, Rgb([190; 3]));
        assert!(scan(&blank, spill).is_none());
    }

    #[test]
    fn a_dark_tray_may_belong_to_the_foreground_but_not_to_the_sheet() {
        let tray = |_: &RgbImage| {
            Some(GrayImage::from_fn(540, 720, |x, y| {
                Luma([if (40..500).contains(&x) && (35..685).contains(&y) {
                    255
                } else {
                    0
                }])
            }))
        };
        let paper = |image: &RgbImage| {
            assert_eq!(image.get_pixel(75, 45)[0], 0);
            assert!(image.get_pixel(135, 100)[0] > 200);
            Some(GrayImage::from_fn(540, 720, |x, y| {
                Luma([if (50..490).contains(&x) && (80..640).contains(&y) {
                    255
                } else {
                    0
                }])
            }))
        };
        let mut photo = table(0.);
        for y in 640..660 {
            for x in 0..540 {
                photo.put_pixel(x, y, Rgb([70; 3]));
            }
        }
        let proof = Proof::new(&photo, tray).unwrap();
        assert!(proof.plan(true).is_none());
        assert!(proof.plan(false).is_none());
        let grid = proof.retry(paper).unwrap();
        let page = grid.render(&photo);
        assert!((440..470).contains(&page.width()) && (560..590).contains(&page.height()));
        assert!(deviation(&page) <= 1.);
        for x in [51., 488.] {
            for y in [81., 638.] {
                assert!(grid.encloses(x, y));
            }
        }
        let mut line = vec![[75., 150.], [185., 150.], [185., 168.], [75., 168.]];
        assert!(!grid.contains_print(&[]));
        assert!(grid.contains_print(std::slice::from_ref(&line)));
        line[0][0] = 30.;
        assert!(!grid.contains_print(&[line]));
        for ink in [[30, 80, 220], [28, 75, 110], [195; 3]] {
            for y in 640..680 {
                for x in 50..490 {
                    photo.put_pixel(x, y, Rgb(ink));
                }
            }
            assert!(Proof::new(&photo, tray).unwrap().retry(paper).is_none());
        }
        let blank = RgbImage::from_pixel(540, 720, Rgb([70; 3]));
        assert!(Proof::new(&blank, tray).unwrap().retry(mask).is_none());
    }

    #[test]
    fn matching_curves_need_evidence_in_the_print() {
        let photo = table(10.);
        let (plain, bend) = plan(&photo, mask, false).unwrap();
        let bend = bend.expect("the bowed rows corroborate both edges");
        let (before, after) = (deviation(&plain.render(&photo)), deviation(&bend.render(&photo)));
        assert!(before > 4. && after < 2., "{before} → {after}");
        let mut flat = photo;
        let straight = table(0.);
        for y in 100..610 {
            for x in 50..490 {
                flat.put_pixel(x, y, *straight.get_pixel(x, y));
            }
        }
        assert!(plan(&flat, mask, false).unwrap().1.is_none());
    }

    #[test]
    fn saved_places_travel_through_the_photo_in_every_orientation() {
        use crate::{Line, Page, Source};
        let photo = table(0.);
        let (old, _) = plan(&photo, mask, true).unwrap();
        let (new, _) = plan(&photo, mask, false).unwrap();
        let quad = [[0.2, 0.3], [0.78, 0.3], [0.78, 0.4], [0.2, 0.4]];
        let page = Page {
            scan: None,
            number: 1,
            width: 540.,
            height: 720.,
            source: Source::Picture,
            lines: vec![Line {
                text: String::new(),
                sure: 1.,
                row: 0,
                quad,
                edges: vec![],
            }],
        };
        for turn in 0..4 {
            let mut mapped = page.clone();
            old.locate(&mut mapped, turn);
            old.to_photo(&mut mapped.lines[0].quad, turn, photo.dimensions());
            (mapped.width, mapped.height) = (page.width, page.height);
            new.locate(&mut mapped, turn);
            let mut direct = page.clone();
            new.locate(&mut direct, turn);
            for (a, b) in mapped.lines[0]
                .quad
                .iter()
                .flatten()
                .zip(direct.lines[0].quad.iter().flatten())
            {
                assert!((a - b).abs() < 0.002);
            }
        }
    }

    #[test]
    fn saved_bend_needs_neither_models_nor_a_second_ocr_decision() {
        let photo = table(10.);
        let (_, candidate) = plan(&photo, mask, false).unwrap();
        let bent = candidate.unwrap();
        let saved = bent.save(3).unwrap();
        let (grid, turn) = super::Projection::restore(&saved, photo.dimensions()).unwrap().unwrap();
        assert_eq!(turn, 3);
        assert_eq!(bent.render(&photo), grid.render(&photo));
        assert!(super::Projection::restore("5:missing", photo.dimensions()).is_err());
    }

    #[test]
    fn a_curl_at_one_end_keeps_the_print_at_the_edge() {
        for height in [18., 22.] {
            let edge = |x: u32| 610 + (height * (-((x as f32 - 272.) / 72.).powi(2)).exp()).round() as u32;
            let photo = RgbImage::from_fn(540, 720, |x, y| {
                if !(65..475).contains(&x) || !(70..edge(x)).contains(&y) {
                    Rgb([50; 3])
                } else if (70..470).contains(&x) && y >= edge(x) - 5 {
                    Rgb([210, 25, 25])
                } else {
                    Rgb([220; 3])
                }
            });
            let (plain, _) = plan(
                &photo,
                |_| {
                    Some(GrayImage::from_fn(540, 720, |x, y| {
                        Luma([if (65..475).contains(&x) && (70..edge(x)).contains(&y) {
                            255
                        } else {
                            0
                        }])
                    }))
                },
                false,
            )
            .unwrap();
            let page = plain.render(&photo);
            let marked = (0..page.width())
                .filter(|&x| {
                    (0..page.height()).any(|y| {
                        let p = page.get_pixel(x, y);
                        p[0] > 160 && p[1] < 80
                    })
                })
                .count();
            assert!(marked >= 398, "only {marked} columns retain the mark");
        }
    }
}
