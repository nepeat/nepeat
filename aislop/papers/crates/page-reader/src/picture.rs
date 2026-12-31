//! Reads the picture of a page with PP-OCRv6.

use crate::{Line, Page, Quad, Source, matrix};
use anyhow::{Context, Result, ensure};
use image::{
    DynamicImage, ImageDecoder, ImageReader, RgbImage,
    imageops::{self, FilterType},
};
use oar_ocr::{
    core::config::OrtSessionConfig,
    oarocr::{OAROCR, OAROCRBuilder, ReadingOrder},
    predictors::DocumentOrientationPredictor,
    processors::Point,
};
use rayon::prelude::*;
use serde_json::json;
use std::{io::Cursor, path::Path, slice};

/// 200 dots per inch.
pub(crate) const DOTS_PER_POINT: f32 = 200.0 / 72.0;
pub(crate) const LONGEST_SIDE: u32 = 4000;
/// A picture that needs more memory than this is refused before it is opened. It is enough for 200 megapixels, the most
/// that a camera has.
const MOST_BYTES: u64 = 600_000_000;
/// The side of the picture in which lines are looked for. The letters are then read from the full picture.
const SEARCH_SIDE: u32 = 2000;

/// Letters of a page that is read the right way up are nearly always surer than this, and those of one read upside down
/// never are.
const LEGIBLE: f32 = 0.87;

pub(crate) struct Ocr {
    ocr: OAROCR,
    turn: DocumentOrientationPredictor,
}

/// What stands on a picture that was turned before it was read. The places are those on the picture as it was.
struct Reading {
    lines: Vec<Line>,
    /// Most of the text runs up or down the turned picture.
    sideways: bool,
}

/// How many letters there are, each counted by how sure it is.
pub(crate) fn score(lines: &[Line]) -> f32 {
    lines.iter().map(|line| letters(&line.text) * line.sure.powi(3)).sum()
}

fn letters(text: &str) -> f32 {
    text.chars().filter(|c| c.is_alphanumeric()).count() as f32
}

/// How many letters there are, and how sure the reader is of them on average.
pub fn legibility(lines: &[Line]) -> (usize, f32) {
    let (count, sure) = lines.iter().fold((0.0, 0.0), |(count, sure), line| {
        let n = letters(&line.text);
        (count + n, sure + n * line.sure)
    });
    (count as usize, if count > 0.0 { sure / count } else { 1.0 })
}

/// Whether the text is mostly no words, as that of a page read upside down.
pub fn is_nonsense(lines: &[Line]) -> bool {
    legibility(lines).1 < LEGIBLE
}

impl Ocr {
    pub(crate) fn session(threads: usize) -> OrtSessionConfig {
        // An NVIDIA card when the program was built for one and finds it, and otherwise the processor.
        let mut session = OrtSessionConfig::auto();
        session.intra_threads = Some(threads);
        // Waiting threads would otherwise burn a processor each, which other programs on the machine need.
        session.session_config_entries = Some([("session.intra_op.allow_spinning".into(), "0".into())].into());
        session
    }

    pub(crate) fn open(models: &Path, threads: usize) -> Result<Self> {
        let model = |name: &str| models.join(name);
        // The values of PaddleOCR's own pipeline, except for the longest side.
        let search = serde_json::from_value(json!({
            "score_threshold": 0.3, "box_threshold": 0.6, "unclip_ratio": 1.5, "max_candidates": 3000,
            "limit_side_len": SEARCH_SIDE, "limit_type": "max", "max_side_len": LONGEST_SIDE,
        }))?;
        let ocr = OAROCRBuilder::new(model("det.onnx"), model("rec.onnx"), model("dict.txt"))
            .text_detection_config(search)
            .reading_order(ReadingOrder::TextColumns)
            .return_word_box(true)
            .ort_session(Self::session(threads))
            .build()
            .with_context(|| format!("loading the models from {}", models.display()))?;
        let turn = DocumentOrientationPredictor::builder()
            .with_ort_config(Self::session(threads))
            .build(model("turn.onnx"))?;
        Ok(Self { ocr, turn })
    }

    /// The model that sees which way up a page is takes some for another, also when it is asked twice. The letters know
    /// better: a page that makes no sense is read the other way up too. Letters beside each other are read from both
    /// sides, so the other two ways only matter for the order of the lines.
    fn read_upright(&self, picture: &RgbImage) -> Result<Vec<Line>> {
        let seen = self.turn.predict_refs(&[picture])?;
        let mut turn = seen
            .orientations
            .first()
            .and_then(|o| o.first())
            .map_or(0, |o| o.class_id);
        let mut best = self.read_turned(picture, turn)?;
        if is_nonsense(&best.lines)
            && let Ok(other) = self.read_turned(picture, (turn + 2) % 4)
            && score(&other.lines) > score(&best.lines)
        {
            (best, turn) = (other, (turn + 2) % 4);
        }
        if best.sideways
            && let Ok(other) = self.read_turned(picture, (turn + 1) % 4)
            && !other.sideways
            && score(&other.lines) > score(&best.lines) * 0.9
        {
            best = other;
        }
        Ok(best.lines)
    }

    /// `turn` counts the quarters that the page has been turned by, as the model does.
    fn read_turned(&self, picture: &RgbImage, turn: usize) -> Result<Reading> {
        let (width, height) = (picture.width() as f32, picture.height() as f32);
        let turned = match turn {
            1 => Some(imageops::rotate270(picture)),
            2 => Some(imageops::rotate180(picture)),
            3 => Some(imageops::rotate90(picture)),
            _ => None,
        };
        let found = self
            .ocr
            .predict_with_rows(slice::from_ref(turned.as_ref().unwrap_or(picture)))?
            .pop()
            .context("the reader gave no page")?;
        let back = |p: &Point| match turn {
            1 => [width - p.y, p.x],
            2 => [width - p.x, height - p.y],
            3 => [p.y, height - p.x],
            _ => [p.x, p.y],
        };
        let (mut all, mut tall) = (0.0, 0.0);
        let lines: Vec<_> = found
            .page
            .text_regions
            .iter()
            .zip(&found.row_ids)
            .filter_map(|(region, &row)| {
                let text = region.text.as_deref()?.trim_end();
                if text.is_empty() {
                    return None;
                }
                let corners = &region.bounding_box.points;
                let side = |of: fn(&Point) -> f32| {
                    let (least, most) = corners
                        .iter()
                        .map(of)
                        .fold((f32::MAX, f32::MIN), |(a, b), x| (a.min(x), b.max(x)));
                    most - least
                };
                all += letters(text);
                if side(|p| p.y) > 1.5 * side(|p| p.x) {
                    tall += letters(text);
                }
                let place = |p: &Point| {
                    let [x, y] = back(p);
                    [x / width, y / height]
                };
                let quad: Quad = std::array::from_fn(|i| corners.get(i).map_or([0.0; 2], |p| place(p).map(part)));
                let starts = region.word_boxes.iter().flatten().map(|b| {
                    b.points
                        .iter()
                        .map(|p| along(&quad, place(p), width / height))
                        .fold(1.0, f32::min)
                });
                let edges = edges(text, starts.collect());
                Some(Line {
                    text: text.to_owned(),
                    sure: round(region.confidence.unwrap_or(0.0)),
                    quad,
                    row: row as u32,
                    edges,
                })
            })
            .collect();
        Ok(Reading {
            sideways: tall > all / 2.0,
            lines,
        })
    }

    /// `size` is the size of the PDF page the picture was drawn from.
    pub(crate) fn read(&self, number: u32, picture: RgbImage, size: Option<(f32, f32)>) -> Result<Page> {
        self.read_ref(number, &picture, size)
    }

    pub(crate) fn read_ref(&self, number: u32, picture: &RgbImage, size: Option<(f32, f32)>) -> Result<Page> {
        let (width, height) = (picture.width() as f32, picture.height() as f32);
        let mut lines = self.read_upright(picture)?;
        if matrix::is_label(&lines) {
            matrix::append(&mut lines, picture);
        }
        let (width, height) = size.unwrap_or((width, height));
        Ok(Page {
            scan: None,
            number,
            width,
            height,
            source: Source::Picture,
            lines,
        })
    }
}

/// How far along the line a point is.
fn along(quad: &Quad, point: [f32; 2], ratio: f32) -> f32 {
    let vector = |to: [f32; 2]| [(to[0] - quad[0][0]) * ratio, to[1] - quad[0][1]];
    let (line, point) = (vector(quad[1]), vector(point));
    let length = line[0] * line[0] + line[1] * line[1];
    if length > 0.0 {
        (line[0] * point[0] + line[1] * point[1]) / length
    } else {
        0.0
    }
}

/// The reader's starts of the letters when it has one for each, and otherwise letters of about the usual widths.
pub(crate) fn edges(text: &str, starts: Vec<f32>) -> Vec<f32> {
    let count = text.chars().count();
    if starts.len() >= count {
        let mut last = 0.0;
        let mut edges: Vec<f32> = starts[..count]
            .iter()
            .map(|&x| {
                last = round(x.clamp(last, 1.0));
                last
            })
            .collect();
        edges.push(1.0);
        return edges;
    }
    let width = |c: char| match c {
        ' ' | '.' | ',' | ':' | ';' | '\'' | '|' | '!' | 'i' | 'j' | 'l' | 'I' => 0.5,
        c if c as u32 >= 0x2e80 => 2.0,
        _ => 1.0,
    };
    let total: f32 = text.chars().map(width).sum();
    let mut at = 0.0;
    let mut edges = vec![0.0];
    edges.extend(text.chars().map(|c| {
        at += width(c);
        round(at / total)
    }));
    edges
}

pub(crate) fn part(x: f32) -> f32 {
    (x.clamp(0.0, 1.0) * 100_000.0).round() / 100_000.0
}

pub(crate) fn round(x: f32) -> f32 {
    (x * 1000.0).round() / 1000.0
}

/// To the point what `resize` of the image crate gives with a triangle, which places that were read before rely on. That
/// one goes through a large photo column by column and holds it as numbers of 16 bytes a point.
fn shrink(picture: &RgbImage, longest: u32) -> RgbImage {
    let (width, height) = picture.dimensions();
    let ratio = f64::from(longest) / f64::from(width.max(height));
    let size = |side: u32| ((f64::from(side) * ratio).round() as u32).max(1);
    let (to_width, to_height) = (size(width), size(height));
    // The first point that counts, and how much it and those after it do.
    let weights = |from: u32, to: u32| -> Vec<(usize, Vec<f32>)> {
        let ratio = from as f32 / to as f32;
        let reach = ratio.max(1.0);
        let weigh = |i: u32| {
            let middle = (i as f32 + 0.5) * ratio;
            let start = ((middle - reach).floor() as i64).clamp(0, i64::from(from) - 1);
            let end = ((middle + reach).ceil() as i64).clamp(start + 1, i64::from(from));
            let mut weights: Vec<f32> = (start..end)
                .map(|x| (1.0 - ((x as f32 - (middle - 0.5)) / reach).abs()).max(0.0))
                .collect();
            let sum: f32 = weights.iter().sum();
            weights.iter_mut().for_each(|weight| *weight /= sum);
            (start as usize, weights)
        };
        (0..to).map(weigh).collect()
    };
    let (columns, rows) = (weights(width, to_width), weights(height, to_height));
    let line = width as usize * 3;
    let mut out = RgbImage::new(to_width, to_height);
    out.par_chunks_exact_mut(to_width as usize * 3)
        .zip(&rows)
        .for_each_init(
            || vec![0.0f32; line],
            |sums, (out, (start, weights))| {
                sums.fill(0.0);
                for (points, weight) in picture.as_raw()[start * line..].chunks_exact(line).zip(weights) {
                    for (sum, &point) in sums.iter_mut().zip(points) {
                        *sum += f32::from(point) * weight;
                    }
                }
                for (out, (start, weights)) in out.as_chunks_mut::<3>().0.iter_mut().zip(&columns) {
                    let mut point = [0.0; 3];
                    for (sums, weight) in sums[start * 3..].as_chunks::<3>().0.iter().zip(weights) {
                        for (point, sum) in point.iter_mut().zip(sums) {
                            *point += sum * weight;
                        }
                    }
                    for (out, point) in out.iter_mut().zip(point) {
                        *out = point.clamp(0.0, 255.0).round() as u8;
                    }
                }
            },
        );
    out
}

/// The picture, upright as the camera meant it.
pub(crate) fn decode(file: &[u8]) -> Result<RgbImage> {
    let mut decoder = ImageReader::new(Cursor::new(file))
        .with_guessed_format()?
        .into_decoder()
        .context("opening the picture")?;
    let (width, height) = decoder.dimensions();
    let long = crate::long::marked(file);
    if long {
        use crate::scan::strip::{MAX_HEIGHT, WIDTH};
        ensure!(width == WIDTH && height <= MAX_HEIGHT, "Invalid long scan size");
    }
    ensure!(
        decoder.total_bytes() <= MOST_BYTES,
        "the picture is too large, with {width} by {height} points"
    );
    let turn = decoder.orientation()?;
    let mut picture = DynamicImage::from_decoder(decoder).context("opening the picture")?;
    picture.apply_orientation(turn);
    let longest = picture.width().max(picture.height());
    if !long && longest > LONGEST_SIDE {
        picture = match picture {
            DynamicImage::ImageRgb8(picture) => shrink(&picture, LONGEST_SIDE).into(),
            other => other.resize(LONGEST_SIDE, LONGEST_SIDE, FilterType::Triangle),
        };
    }
    // Letters on a transparent ground are meant for white paper.
    if picture.color().has_alpha() {
        let mut paper = image::RgbaImage::from_pixel(picture.width(), picture.height(), image::Rgba([255; 4]));
        image::imageops::overlay(&mut paper, &picture, 0, 0);
        return Ok(DynamicImage::ImageRgba8(paper).into_rgb8());
    }
    Ok(picture.into_rgb8())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_photo_is_shrunk_to_the_same_points_as_before() {
        for (width, height, longest) in [(613, 817, 400), (817, 613, 400), (401, 7, 400), (999, 2, 100)] {
            let photo = RgbImage::from_fn(width, height, |x, y| {
                image::Rgb([x * x + 3 * y, (x * 31) ^ (y * 17), (x + y) % 5 * 60].map(|c| c as u8))
            });
            let before = DynamicImage::from(photo.clone()).resize(longest, longest, FilterType::Triangle);
            assert!(shrink(&photo, longest) == before.into_rgb8(), "{width} × {height}");
        }
    }

    #[test]
    fn edges_have_a_start_for_each_letter_and_an_end() {
        assert_eq!(edges("ab", vec![0.0, 0.48]), [0.0, 0.48, 1.0]);
        assert_eq!(edges("ab", vec![]), [0.0, 0.5, 1.0]);
        assert_eq!(edges("a金", vec![]), [0.0, 0.333, 1.0]);
    }

    #[test]
    fn a_letter_is_found_along_a_turned_line() {
        let down: Quad = [[0.5, 0.1], [0.5, 0.9], [0.4, 0.9], [0.4, 0.1]];
        assert!((along(&down, [0.45, 0.5], 0.7) - 0.5).abs() < 0.001);
    }

    #[test]
    fn oversized_png_is_refused_before_decoding_its_pixels() {
        let file = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x4e, 0x20, 0,
            0, 0x4e, 0x20, 8, 2, 0, 0, 0, 0x6c, 0x12, 0xd1, 0x6e, 0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54, 0x35, 0xaf, 0x06,
            0x1e, 0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ];
        assert!(decode(&file).unwrap_err().to_string().contains("too large"));
    }
}
