//! Reads papers. A picture or a PDF goes in, lines of text with their place on the page come out.
//!
//! A PDF page that has a good text layer is not read from its picture: its own text is exact and costs nothing.

mod front;
mod long;
mod matrix;
mod picture;
mod scan;
mod text;

pub use long::sections;
pub use picture::{is_nonsense, legibility};

use anyhow::{Context, Result, bail, ensure};
use image::ImageFormat;
use oar_ocr::predictors::{DocumentOrientationPredictor, TextDetectionPredictor};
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scan: Option<String>,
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

pub const PDF_VERSION: &str = "6";

/// What a file holds, found out without reading any picture.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Look {
    #[serde(default)]
    pub pdf_version: String,
    pub pages: u32,
    /// The pages that have to be read from their picture, which takes seconds for each.
    pub pictures: Vec<u32>,
}

/// What kind of file it is, by its first bytes. Nothing for one that this reader does not take.
pub fn media_type(file: &[u8]) -> Option<&'static str> {
    if is_pdf(file) {
        return Some("application/pdf");
    }
    match image::guess_format(file).ok()? {
        format @ (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) => Some(format.to_mime_type()),
        _ => None,
    }
}

/// A file with more pages is refused.
const MOST_PAGES: i32 = 5000;
/// Very full pages are given in several answers, so that none of them gets too large.
const LETTERS_AT_ONCE: usize = 300_000;

pub struct Reader {
    pdfium: PdfPictures,
    ocr: picture::Ocr,
    turn: DocumentOrientationPredictor,
    front: front::Front,
    words: TextDetectionPredictor,
}

struct Scan {
    image: image::RgbImage,
    grid: scan::Projection,
    turn: usize,
    reading: Option<Page>,
}

#[derive(Clone, Copy)]
enum View<'a> {
    Original,
    Legacy,
    Current,
    Saved(&'a str),
}

fn rotated(image: image::RgbImage, turn: usize) -> image::RgbImage {
    match turn {
        1 => image::imageops::rotate270(&image),
        2 => image::imageops::rotate180(&image),
        3 => image::imageops::rotate90(&image),
        _ => image,
    }
}

fn no_worse(after: &Page, before: &Page) -> bool {
    let (letters, confidence) = legibility(&after.lines);
    let (old, sure) = legibility(&before.lines);
    let words: std::collections::HashSet<_> = after.lines.iter().flat_map(|l| l.text.split_whitespace()).collect();
    letters > 0
        && letters >= old
        && confidence >= sure - 0.002
        && picture::score(&after.lines) >= picture::score(&before.lines)
        && before
            .lines
            .iter()
            .filter(|l| l.sure >= 0.97)
            .all(|line| line.text.split_whitespace().all(|word| words.contains(word)))
}

#[test]
fn more_letters_do_not_pay_for_a_missing_number_or_lower_confidence() {
    let read = |text: &str, sure: f32| Page {
        scan: None,
        number: 1,
        width: 700.,
        height: 800.,
        source: Source::Picture,
        lines: vec![Line {
            text: text.into(),
            sure,
            quad: [[0.; 2]; 4],
            row: 0,
            edges: vec![],
        }],
    };
    let original = read("TOTAL 16.42", 0.99);
    assert!(!no_worse(&read("PAID TOTAL 16.43", 0.995), &original));
    assert!(!no_worse(&read("PAID TOTAL 16.42", 0.94), &original));
    assert!(no_worse(&read("PAID TOTAL 16.42", 0.995), &original));
}

fn better_reading(original: Page, plain: Page) -> Page {
    if picture::score(&plain.lines) > picture::score(&original.lines) * 1.03 {
        plain
    } else {
        original
    }
}

impl Reader {
    /// One long page from photos in any order. An error when they do not certainly show one.
    pub fn stitch(&self, photos: &[&[u8]]) -> Result<Vec<u8>> {
        let strips: Vec<_> = photos.iter().map(|photo| self.strip(photo)).collect::<Result<_>>()?;
        self.join(&strips.iter().map(Vec::as_slice).collect::<Vec<_>>())
    }

    /// The flat strip that one of the photos shows, for `join`.
    pub fn strip(&self, photo: &[u8]) -> Result<Vec<u8>> {
        let photo = picture::decode(photo)?;
        let words = self.words_on(&photo).context("Looking for words")?;
        let mut strip = scan::strip::flatten(&photo, &words).context("Missing paper edges")?;
        drop(photo);
        if self.turn_of(&strip) == 2 {
            image::imageops::rotate180_in_place(&mut strip);
        }
        long::Strip::new(&self.ocr, strip)?.write()
    }

    pub fn join(&self, strips: &[&[u8]]) -> Result<Vec<u8>> {
        ensure!((2..=10).contains(&strips.len()), "Expected two to ten photos");
        let strips: Vec<_> = strips.iter().map(|s| long::Strip::parse(s)).collect::<Result<_>>()?;
        long::write(&long::join(&strips).context("No clear overlap")?)
    }

    /// `models` holds `det.onnx`, `rec.onnx`, `dict.txt` and `turn.onnx`. ONNX Runtime comes from `ORT_DYLIB_PATH`.
    pub fn open(models: &Path, pdfium: &Path, threads: usize) -> Result<Self> {
        Ok(Self {
            pdfium: PdfPictures::open(pdfium)?,
            ocr: picture::Ocr::open(models, threads)?,
            turn: DocumentOrientationPredictor::builder()
                .with_ort_config(picture::Ocr::session(threads))
                .score_threshold(0.6)
                .build(models.join("turn.onnx"))?,
            front: front::Front::open(&models.join("front.onnx"), threads)?,
            words: TextDetectionPredictor::builder()
                .with_ort_config(picture::Ocr::session(threads))
                .build(models.join("det.onnx"))?,
        })
    }

    /// How many pages a file has, without looking at any of them.
    pub fn count(&self, file: &[u8]) -> Result<u32> {
        if is_pdf(file) {
            Ok(self.pdf(file)?.pages().len() as u32)
        } else {
            Ok(1)
        }
    }

    pub fn look(&self, file: &[u8]) -> Result<Look> {
        self.inspect(file, |layer| layer != text::Layer::Text)
    }

    pub fn tiled_pages(&self, file: &[u8]) -> Result<Vec<u32>> {
        ensure!(is_pdf(file), "Expected a PDF");
        Ok(self.inspect(file, |layer| layer == text::Layer::Tiles)?.pictures)
    }

    fn inspect(&self, file: &[u8], include: impl Fn(text::Layer) -> bool) -> Result<Look> {
        if !is_pdf(file) {
            return Ok(Look {
                pdf_version: PDF_VERSION.into(),
                pages: 1,
                pictures: vec![1],
            });
        }
        let pdf = self.pdf(file)?;
        let pages = pdf.pages().len() as u32;
        let pictures = (1..=pages)
            .map(|n| Ok((n, text::layer(&page(&pdf, n)?, pages)?)))
            .filter_map(|x: Result<(u32, text::Layer)>| x.map(|(n, layer)| include(layer).then_some(n)).transpose())
            .collect::<Result<_>>()?;
        Ok(Look {
            pdf_version: PDF_VERSION.into(),
            pages,
            pictures,
        })
    }

    /// Reads these pages. It gives only the first of them when they hold very much text.
    pub fn read(&self, file: &[u8], numbers: RangeInclusive<u32>) -> Result<Vec<Page>> {
        self.read_pages(file, numbers, View::Original)
    }

    /// Read in the coordinates of `picture`, rather than those of the source file.
    pub fn read_scans(&self, file: &[u8], numbers: RangeInclusive<u32>) -> Result<Vec<Page>> {
        self.read_pages(file, numbers, View::Current)
    }

    pub fn read_legacy(&self, file: &[u8], numbers: RangeInclusive<u32>) -> Result<Vec<Page>> {
        self.read_pages(file, numbers, View::Legacy)
    }

    fn scan(&self, photo: &image::RgbImage, number: u32, legacy: bool) -> Option<Scan> {
        let see = |proof: &image::RgbImage| self.front.see(proof).ok();
        let proof = scan::Proof::new(photo, see)?;
        let (grid, candidate) = if let Some(plan) = proof.plan(legacy) {
            if !self.has_all_words(photo, &plan.0)? {
                return None;
            }
            plan
        } else if !legacy {
            let grid = proof.retry(see)?;
            if !grid.contains_print(&self.words_on(photo)?) {
                return None;
            }
            (grid, None)
        } else {
            return None;
        };
        let image = grid.render(photo);
        let turn = self.turn_of(&image);
        let mut scan = Scan {
            image: rotated(image, turn),
            grid,
            turn,
            reading: None,
        };
        if let Some(bent) = candidate
            && let Ok(mut original) = self.ocr.read_ref(number, photo, None)
            && let Ok(plain) = self.ocr.read_ref(number, &scan.image, None)
        {
            let image = rotated(bent.render(photo), turn);
            if let Ok(page) = self.ocr.read_ref(number, &image, None)
                && no_worse(&page, &plain)
                && no_worse(&page, &original)
            {
                return Some(Scan {
                    image,
                    grid: bent,
                    turn,
                    reading: Some(page),
                });
            }
            scan.grid.locate(&mut original, turn);
            scan.reading = Some(better_reading(original, plain));
        }
        Some(scan)
    }

    /// In quarters. The model sometimes takes a page for one that is upside down. It has to say the same of the page
    /// turned over.
    fn turn_of(&self, page: &image::RgbImage) -> usize {
        let direction = |image: &image::RgbImage| {
            let prediction = self.turn.predict_refs(&[image]).ok()?;
            Some(prediction.orientations.first()?.first()?.class_id)
        };
        let scale = (page.width().max(page.height()) as f32 / 1000.).max(1.);
        let small = image::imageops::thumbnail(
            page,
            ((page.width() as f32 / scale) as u32).max(1),
            ((page.height() as f32 / scale) as u32).max(1),
        );
        direction(&small)
            .filter(|&turn| turn > 0 && direction(&image::imageops::rotate180(&small)) == Some((turn + 2) % 4))
            .unwrap_or(0)
    }

    /// The corners of every line of words.
    fn words_on(&self, photo: &image::RgbImage) -> Option<Vec<Vec<[f32; 2]>>> {
        let scale = (photo.width().max(photo.height()) as f32 / 960.).max(1.);
        let size = |side: u32| (side as f32 / scale).round() as u32;
        let small = image::imageops::thumbnail(photo, size(photo.width()), size(photo.height()));
        let found = self.words.predict_refs(&[&small]).ok()?.detections.pop()?;
        let corners =
            |points: &[oar_ocr::processors::Point]| points.iter().map(|p| [p.x * scale, p.y * scale]).collect();
        Some(found.iter().map(|words| corners(&words.bbox.points)).collect())
    }

    /// Whether no words lie outside, apart from a few such as a name on the table.
    fn has_all_words(&self, photo: &image::RgbImage, projection: &scan::Projection) -> Option<bool> {
        let (mut inside, mut outside, mut lines) = (0., 0., 0);
        for points in self.words_on(photo)? {
            let count = points.len() as f32;
            let sum = points.iter().fold([0., 0.], |sum, p| [sum[0] + p[0], sum[1] + p[1]]);
            let area = scan::area(&points);
            if projection.encloses(sum[0] / count, sum[1] / count) {
                inside += area;
            } else {
                outside += area;
                lines += 1;
            }
        }
        Some(lines < 2 || outside < 0.05 * inside)
    }

    fn read_photo(&self, number: u32, photo: image::RgbImage, legacy: bool) -> Result<Page> {
        let Some(Scan {
            image: scan,
            grid: projection,
            turn,
            reading,
        }) = self.scan(&photo, number, legacy)
        else {
            let mut page = self.ocr.read(number, photo, None)?;
            if !legacy {
                page.scan = Some("5:photo".into());
            }
            return Ok(page);
        };
        let mut page = if let Some(page) = reading {
            page
        } else if let Ok(mut original) = self.ocr.read(number, photo, None) {
            projection.locate(&mut original, turn);
            match self.ocr.read(number, scan, None) {
                Ok(page) => better_reading(original, page),
                Err(_) => original,
            }
        } else {
            self.ocr.read(number, scan, None)?
        };
        if !legacy {
            page.scan = Some(projection.save(turn)?);
        }
        Ok(page)
    }

    /// Where places on the photo are on its scan, if they are there.
    pub fn on_scan(&self, file: &[u8], number: u32, quads: Vec<Quad>) -> Result<Vec<Option<Quad>>> {
        self.map_places(file, number, quads, false, View::Current)
    }

    pub fn on_legacy(&self, file: &[u8], number: u32, quads: Vec<Quad>) -> Result<Vec<Option<Quad>>> {
        self.map_places(file, number, quads, false, View::Legacy)
    }

    pub fn remap_scan(
        &self,
        file: &[u8],
        number: u32,
        quads: Vec<Quad>,
        from_scan: bool,
        saved: &str,
    ) -> Result<Vec<Option<Quad>>> {
        self.map_places(file, number, quads, from_scan, View::Saved(saved))
    }

    fn map_places(
        &self,
        file: &[u8],
        number: u32,
        mut quads: Vec<Quad>,
        from_scan: bool,
        view: View<'_>,
    ) -> Result<Vec<Option<Quad>>> {
        let photo = if long::marked(file) {
            return Ok(quads.into_iter().map(Some).collect());
        } else if !is_pdf(file) {
            picture::decode(file)?
        } else if photo_group(file) {
            photo_page(&page(&self.pdf(file)?, number)?)?
        } else {
            return Ok(quads.into_iter().map(Some).collect());
        };
        if from_scan && let Some(old) = self.scan(&photo, number, true) {
            for quad in &mut quads {
                old.grid.to_photo(quad, old.turn, photo.dimensions());
            }
        }
        let destination = match view {
            View::Saved(saved) => scan::Projection::restore(saved, photo.dimensions())?,
            _ => self
                .scan(&photo, number, matches!(view, View::Legacy))
                .map(|s| (s.grid, s.turn)),
        };
        let Some((projection, turn)) = destination else {
            return Ok(quads
                .into_iter()
                .map(|quad| quad.iter().flatten().all(|p| (0.0..=1.0).contains(p)).then_some(quad))
                .collect());
        };
        let mut moved = vec![None; quads.len()];
        let lines = quads.into_iter().zip(0..).map(|(quad, row)| Line {
            text: String::new(),
            sure: 1.,
            quad,
            row,
            edges: vec![],
        });
        let mut page = Page {
            scan: None,
            number,
            width: photo.width() as f32,
            height: photo.height() as f32,
            source: Source::Picture,
            lines: lines.collect(),
        };
        projection.locate(&mut page, turn);
        for line in page.lines {
            moved[line.row as usize] = Some(line.quad);
        }
        Ok(moved)
    }

    fn read_pages(&self, file: &[u8], numbers: RangeInclusive<u32>, view: View<'_>) -> Result<Vec<Page>> {
        let scans = !matches!(view, View::Original);
        let legacy = matches!(view, View::Legacy);
        if long::marked(file) {
            return Ok(vec![long::read(&self.ocr, picture::decode(file)?)?]);
        }
        if !is_pdf(file) {
            let picture = picture::decode(file)?;
            if scans {
                return Ok(vec![self.read_photo(1, picture, legacy)?]);
            }
            return Ok(vec![self.ocr.read(1, picture, None)?]);
        }
        let pdf = self.pdf(file)?;
        let photos = scans && photo_group(file);
        let pages = pdf.pages().len() as u32;
        let last = pages.min(*numbers.end());
        let mut read = vec![];
        let mut letters = 0;
        for n in *numbers.start()..=last {
            let page = page(&pdf, n)?;
            let page = if photos {
                self.read_photo(n, photo_page(&page)?, legacy)?
            } else if text::layer(&page, pages)? == text::Layer::Text {
                let mut read = text::read(n, &page)?;
                if matrix::is_label(&read.lines)
                    && let Ok(picture) = render(&page, picture::DOTS_PER_POINT, picture::LONGEST_SIDE)
                {
                    matrix::append(&mut read.lines, &picture);
                }
                read
            } else {
                let size = (page.width().value, page.height().value);
                let picture = render(&page, picture::DOTS_PER_POINT, picture::LONGEST_SIDE)?;
                self.ocr.read(n, picture, Some(size))?
            };
            letters += page.lines.iter().map(|line| line.edges.len()).sum::<usize>();
            read.push(page);
            if letters > LETTERS_AT_ONCE {
                break;
            }
        }
        Ok(read)
    }

    pub fn plain(&self, file: &[u8]) -> Result<bool> {
        if !is_pdf(file) {
            return Ok(false);
        }
        let pdf = self.pdf(file)?;
        let first = page(&pdf, 1)?;
        Ok(first.text()?.all().chars().any(char::is_alphanumeric)
            && !first.objects().iter().any(|o| {
                matches!(
                    o.object_type(),
                    PdfPageObjectType::Image | PdfPageObjectType::XObjectForm
                )
            }))
    }

    pub fn picture(&self, file: &[u8], number: u32, width: u32) -> Result<Vec<u8>> {
        self.pictures(file, number, &[width], true)?.pop().context("a picture")
    }

    pub fn original_picture(&self, file: &[u8], number: u32, width: u32) -> Result<Vec<u8>> {
        self.pictures(file, number, &[width], false)?.pop().context("a picture")
    }

    /// The same page in several widths, `scans` as in `picture`. Opening and flattening a photo takes nearly all the time,
    /// so another width of it costs next to nothing.
    pub fn pictures(&self, file: &[u8], number: u32, widths: &[u32], scans: bool) -> Result<Vec<Vec<u8>>> {
        self.draw(file, number, widths, if scans { View::Current } else { View::Original })
    }

    pub fn legacy_pictures(&self, file: &[u8], number: u32, widths: &[u32]) -> Result<Vec<Vec<u8>>> {
        self.draw(file, number, widths, View::Legacy)
    }

    pub fn saved_pictures(&self, file: &[u8], number: u32, widths: &[u32], saved: &str) -> Result<Vec<Vec<u8>>> {
        self.draw(file, number, widths, View::Saved(saved))
    }

    fn draw(&self, file: &[u8], number: u32, widths: &[u32], view: View<'_>) -> Result<Vec<Vec<u8>>> {
        let scans = !matches!(view, View::Original);
        if is_pdf(file) && !(scans && photo_group(file)) {
            return self.pdfium.pictures(file, number, widths);
        }
        let picture = if is_pdf(file) {
            let pdf = self.pdf(file)?;
            photo_page(&page(&pdf, number)?)?
        } else {
            picture::decode(file)?
        };
        let picture = if scans && !long::marked(file) {
            match view {
                View::Saved(saved) => match scan::Projection::restore(saved, picture.dimensions())? {
                    Some((grid, turn)) => rotated(grid.render(&picture), turn),
                    None => picture,
                },
                _ => self
                    .scan(&picture, number, matches!(view, View::Legacy))
                    .map_or(picture, |scan| scan.image),
            }
        } else {
            picture
        };
        let draw = |&width: &u32| {
            let mut scale = (width as f32 / picture.width() as f32).min(1.);
            if !long::marked(file) || width <= 500 {
                scale = scale.min(3. * width as f32 / picture.height() as f32);
            }
            jpeg(image::imageops::thumbnail(
                &picture,
                ((picture.width() as f32 * scale) as u32).max(1),
                ((picture.height() as f32 * scale) as u32).max(1),
            ))
        };
        widths.iter().map(draw).collect()
    }

    fn pdf<'a>(&'a self, file: &'a [u8]) -> Result<PdfDocument<'a>> {
        self.pdfium.pdf(file)
    }
}

fn jpeg(picture: image::RgbImage) -> Result<Vec<u8>> {
    let mut out = Cursor::new(Vec::new());
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&picture)?;
    Ok(out.into_inner())
}

pub struct PdfPictures(Pdfium);

impl PdfPictures {
    pub fn open(path: &Path) -> Result<Self> {
        let bindings =
            Pdfium::bind_to_library(path).with_context(|| format!("loading PDFium from {}", path.display()))?;
        Ok(Self(Pdfium::new(bindings)))
    }

    pub fn pictures(&self, file: &[u8], number: u32, widths: &[u32]) -> Result<Vec<Vec<u8>>> {
        let pdf = self.pdf(file)?;
        let page = page(&pdf, number)?;
        let draw = |&width: &u32| jpeg(render(&page, width as f32 / page.width().value, width * 3)?);
        widths.iter().map(draw).collect()
    }

    fn pdf<'a>(&'a self, file: &'a [u8]) -> Result<PdfDocument<'a>> {
        let pdf = self.0.load_pdf_from_byte_slice(file, None).context("opening the PDF")?;
        match pdf.pages().len() {
            ..=0 => bail!("the PDF has no pages"),
            1..=MOST_PAGES => (),
            pages => bail!("the PDF has {pages} pages, and more than {MOST_PAGES} are not read"),
        }
        Ok(pdf)
    }
}

/// The draw command of the app's multi-photo PDFs, including those made before scans.
pub fn photo_group(file: &[u8]) -> bool {
    const DRAW: &[u8] = b" cm /Picture Do Q\n\nendstream";
    file.starts_with(b"%PDF-1.7\n%\xbb\xad\xc0\xde\n")
        && file.windows(DRAW.len()).filter(|s| *s == DRAW).nth(1).is_some()
}

fn photo_page(page: &PdfPage<'_>) -> Result<image::RgbImage> {
    render(page, picture::DOTS_PER_POINT, picture::LONGEST_SIDE)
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
