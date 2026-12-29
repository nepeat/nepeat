//! Makes searchable PDFs and has PDFium find the text again. It needs PDFIUM_PATH.

use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use pdfium_render::prelude::*;
use std::{
    collections::BTreeMap,
    io::Cursor,
    sync::{LazyLock, Mutex},
};
use text_layer::{Line, searchable};

/// PDFium can be loaded once in a process.
static PDFIUM: LazyLock<Mutex<Pdfium>> = LazyLock::new(|| {
    let path = std::env::var("PDFIUM_PATH").expect("PDFIUM_PATH is set");
    Mutex::new(Pdfium::new(Pdfium::bind_to_library(path).unwrap()))
});

fn picture(format: ImageFormat, width: u32, height: u32) -> Vec<u8> {
    let mut file = Cursor::new(vec![]);
    let picture = DynamicImage::ImageRgb8(RgbImage::from_pixel(width, height, Rgb([240, 230, 200])));
    picture.write_to(&mut file, format).unwrap();
    file.into_inner()
}

/// The letters of a page with the middle of each, as parts of the upright page.
fn letters(pdf: &[u8]) -> Vec<(char, f32, f32)> {
    let pdfium = PDFIUM.lock().unwrap_or_else(|e| e.into_inner());
    let pdf = pdfium.load_pdf_from_byte_slice(pdf, None).unwrap();
    let page = pdf.pages().get(0).unwrap();
    let config = PdfRenderConfig::new().set_target_size(10_000, 10_000);
    let text = page.text().unwrap();
    let letters = text.chars();
    let letters = letters.iter().filter_map(|c| {
        let b = c.loose_bounds().ok()?;
        let (x, y) = page
            .points_to_pixels((b.left() + b.right()) / 2.0, (b.top() + b.bottom()) / 2.0, &config)
            .ok()?;
        Some((c.unicode_value() as u16, x as f32 / 10_000.0, y as f32 / 10_000.0))
    });
    // PDFium tells the letters in UTF-16, so a rare one takes two places.
    let letters: Vec<_> = letters.collect();
    let mut at = 0;
    let mut out = vec![];
    for c in char::decode_utf16(letters.iter().map(|l| l.0)).map(Result::unwrap) {
        out.push((c, letters[at].1, letters[at].2));
        at += c.len_utf16();
    }
    out.retain(|c| !c.0.is_whitespace());
    out
}

#[test]
fn text_in_any_script_is_found_where_it_stands() {
    let lines = || {
        vec![
            Line {
                text: "Total $286.40",
                quad: [[0.1, 0.2], [0.9, 0.2], [0.9, 0.25], [0.1, 0.25]],
                edges: &[],
            },
            Line {
                text: "電気料金𠮷",
                quad: [[0.1, 0.8], [0.5, 0.8], [0.5, 0.9], [0.1, 0.9]],
                edges: &[0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
            },
        ]
    };
    for (format, width, height) in [
        (ImageFormat::Jpeg, 600, 800),
        (ImageFormat::Png, 800, 600),
        (ImageFormat::WebP, 300, 900),
    ] {
        let pdf = searchable(&picture(format, width, height), &BTreeMap::from([(1, lines())])).unwrap();
        let found = letters(&pdf);
        assert_eq!(found.iter().map(|l| l.0).collect::<String>(), "Total$286.40電気料金𠮷");
        for (at, x, y) in [(0, 0.13, 0.225), (12, 0.14, 0.85), (15, 0.38, 0.85), (16, 0.46, 0.85)] {
            let (letter, left, top) = found[at];
            assert!(
                (left - x).abs() < 0.03 && (top - y).abs() < 0.03,
                "{letter} is at {left} {top} in a {format:?}"
            );
        }
    }
}

#[test]
fn a_pdf_keeps_its_own_page_and_a_broken_one_is_refused() {
    let scan = std::fs::read(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../papers/tests/papers/long-scan.pdf"
    ))
    .unwrap();
    let line = Line {
        text: "Minutes",
        quad: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.2], [0.1, 0.2]],
        edges: &[],
    };
    let pdf = searchable(&scan, &BTreeMap::from([(1, vec![line])])).unwrap();
    assert_eq!(letters(&pdf).iter().map(|l| l.0).collect::<String>(), "Minutes");
    assert!(pdf.len() < scan.len() + 20_000, "the pictures are not written again");
    assert!(searchable(b"%PDF-1.7 and nothing else", &BTreeMap::new()).is_err());
}
