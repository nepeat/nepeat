//! Reads papers. A picture or a PDF goes in, lines of text with their place on the page come out.
//!
//! A PDF page that has a good text layer is not read from its picture: its own text is exact and costs nothing.

mod picture;
mod text;

use anyhow::{Context, Result, bail};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};
use std::{io::Cursor, ops::RangeInclusive, path::Path};

/// Four corners in reading direction (top left, top right, bottom right, bottom left), as parts of the page's width and height.
pub type Quad = [[f32; 2]; 4];

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// The page's own text layer.
    Text,
    /// Read from the picture of the page.
    Picture,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Page {
    /// Counts from 1.
    pub number: u32,
    /// In points for a PDF, in pixels for a picture. The page is upright.
    pub width: f32,
    pub height: f32,
    pub source: Source,
    pub lines: Vec<Line>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Line {
    pub text: String,
    /// How sure the reader is of the letters, from 0 to 1. A text layer is always 1.
    pub sure: f32,
    pub quad: Quad,
    /// Lines with the same number stand beside each other, such as the cells of a table row.
    pub row: u32,
    /// Where each letter begins along the line, from 0 to 1, and where the last one ends.
    pub edges: Vec<f32>,
}

/// What a file holds, found out without reading any picture.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Look {
    pub pages: u32,
    /// The pages that have to be read from their picture, which takes seconds for each.
    pub pictures: Vec<u32>,
}

/// The files this reader takes.
pub const MEDIA_TYPES: [&str; 4] = ["application/pdf", "image/jpeg", "image/png", "image/webp"];

pub struct Reader {
    pdfium: Pdfium,
    ocr: picture::Ocr,
}

impl Reader {
    /// `models` holds `det.onnx`, `rec.onnx`, `dict.txt` and `turn.onnx`. ONNX Runtime comes from `ORT_DYLIB_PATH`.
    pub fn open(models: &Path, pdfium: &Path, threads: usize) -> Result<Self> {
        let bindings =
            Pdfium::bind_to_library(pdfium).with_context(|| format!("loading PDFium from {}", pdfium.display()))?;
        Ok(Self {
            pdfium: Pdfium::new(bindings),
            ocr: picture::Ocr::open(models, threads)?,
        })
    }

    pub fn look(&self, file: &[u8]) -> Result<Look> {
        if !is_pdf(file) {
            return Ok(Look {
                pages: 1,
                pictures: vec![1],
            });
        }
        let pdf = self.pdf(file)?;
        let pages = pdf.pages().len() as u32;
        let pictures = (1..=pages)
            .map(|n| Ok((n, text::has_good_text(&page(&pdf, n)?, pages)?)))
            .filter_map(|x: Result<(u32, bool)>| x.map(|(n, good)| (!good).then_some(n)).transpose())
            .collect::<Result<_>>()?;
        Ok(Look { pages, pictures })
    }

    pub fn read(&self, file: &[u8], numbers: RangeInclusive<u32>) -> Result<Vec<Page>> {
        if !is_pdf(file) {
            let picture = picture::decode(file)?;
            return Ok(vec![self.ocr.read(1, picture, None)?]);
        }
        let pdf = self.pdf(file)?;
        let pages = pdf.pages().len() as u32;
        let last = pages.min(*numbers.end());
        (*numbers.start()..=last)
            .map(|n| {
                let page = page(&pdf, n)?;
                if text::has_good_text(&page, pages)? {
                    return text::read(n, &page);
                }
                let size = (page.width().value, page.height().value);
                self.ocr.read(
                    n,
                    render(&page, picture::DOTS_PER_POINT, picture::LONGEST_SIDE)?,
                    Some(size),
                )
            })
            .collect()
    }

    /// The first page as a small JPEG.
    pub fn thumbnail(&self, file: &[u8], width: u32) -> Result<Vec<u8>> {
        let picture = if is_pdf(file) {
            let pdf = self.pdf(file)?;
            let page = page(&pdf, 1)?;
            render(&page, width as f32 / page.width().value, width * 3)?
        } else {
            let picture = picture::decode(file)?;
            let height = (u64::from(picture.height()) * u64::from(width)).div_ceil(u64::from(picture.width().max(1)));
            image::imageops::thumbnail(&picture, width, height.clamp(1, u64::from(width) * 3) as u32)
        };
        let mut out = Cursor::new(Vec::new());
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&picture)?;
        Ok(out.into_inner())
    }

    fn pdf<'a>(&'a self, file: &'a [u8]) -> Result<PdfDocument<'a>> {
        let pdf = self
            .pdfium
            .load_pdf_from_byte_slice(file, None)
            .context("opening the PDF")?;
        if pdf.pages().is_empty() {
            bail!("the PDF has no pages");
        }
        Ok(pdf)
    }
}

fn is_pdf(file: &[u8]) -> bool {
    file.iter()
        .take(1024)
        .copied()
        .collect::<Vec<_>>()
        .windows(5)
        .any(|x| x == b"%PDF-")
}

fn page<'a>(pdf: &PdfDocument<'a>, number: u32) -> Result<PdfPage<'a>> {
    pdf.pages()
        .get(number as i32 - 1)
        .with_context(|| format!("opening page {number}"))
}

fn render(page: &PdfPage<'_>, scale: f32, longest: u32) -> Result<image::RgbImage> {
    let (width, height) = (page.width().value, page.height().value);
    let scale = scale.min(longest as f32 / width.max(height));
    let config = PdfRenderConfig::new()
        .set_target_size(((width * scale) as i32).max(1), ((height * scale) as i32).max(1))
        .render_form_data(true);
    Ok(page
        .render_with_config(&config)
        .context("drawing the page")?
        .as_image()?
        .into_rgb8())
}
