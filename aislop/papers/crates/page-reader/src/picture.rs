//! Reads the picture of a page with PP-OCRv6.

use crate::{Line, Page, Quad, Source, matrix};
use anyhow::{Context, Result, ensure};
use image::{DynamicImage, ImageDecoder, ImageReader, RgbImage};
use oar_ocr::{
    core::config::OrtSessionConfig,
    oarocr::{OAROCR, OAROCRBuilder, PageOrientation, ReadingOrder},
};
use serde_json::json;
use std::{io::Cursor, path::Path};

/// 200 dots per inch.
pub(crate) const DOTS_PER_POINT: f32 = 200.0 / 72.0;
pub(crate) const LONGEST_SIDE: u32 = 4000;
/// A picture that needs more memory than this is refused before it is opened. It is enough for 200 megapixels, the most
/// that a camera has.
const MOST_BYTES: u64 = 600_000_000;
/// The side of the picture in which lines are looked for. The letters are then read from the full picture.
const SEARCH_SIDE: u32 = 2000;

pub(crate) struct Ocr(OAROCR);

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
            .with_document_image_orientation_classification(model("turn.onnx"))
            .page_orientation(PageOrientation::Standard)
            .reading_order(ReadingOrder::TextColumns)
            .return_word_box(true)
            .ort_session(Self::session(threads))
            .build()
            .with_context(|| format!("loading the models from {}", models.display()))?;
        Ok(Self(ocr))
    }

    /// `size` is the size of the PDF page the picture was drawn from.
    pub(crate) fn read(&self, number: u32, picture: RgbImage, size: Option<(f32, f32)>) -> Result<Page> {
        let (width, height) = (picture.width() as f32, picture.height() as f32);
        let found = self
            .0
            .predict_with_rows(&[picture])?
            .pop()
            .context("the reader gave no page")?;
        let mut lines: Vec<_> = found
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
                let quad: Quad = std::array::from_fn(|i| {
                    corners
                        .get(i)
                        .map_or([0.0; 2], |p| [part(p.x / width), part(p.y / height)])
                });
                let starts = region.word_boxes.iter().flatten().map(|b| {
                    b.points
                        .iter()
                        .map(|p| along(&quad, [p.x / width, p.y / height], width / height))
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
        if matrix::is_label(&lines) {
            matrix::append(&mut lines, &found.page.input_img);
        }
        let (width, height) = size.unwrap_or((width, height));
        Ok(Page {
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

/// The picture, upright as the camera meant it.
pub(crate) fn decode(file: &[u8]) -> Result<RgbImage> {
    let mut decoder = ImageReader::new(Cursor::new(file))
        .with_guessed_format()?
        .into_decoder()
        .context("opening the picture")?;
    let (width, height) = decoder.dimensions();
    ensure!(
        decoder.total_bytes() <= MOST_BYTES,
        "the picture is too large, with {width} by {height} points"
    );
    let turn = decoder.orientation()?;
    let mut picture = DynamicImage::from_decoder(decoder).context("opening the picture")?;
    picture.apply_orientation(turn);
    let longest = picture.width().max(picture.height());
    if longest > LONGEST_SIDE {
        picture = picture.resize(LONGEST_SIDE, LONGEST_SIDE, image::imageops::FilterType::Triangle);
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
