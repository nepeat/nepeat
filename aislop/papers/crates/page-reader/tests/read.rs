//! Reads the invented papers. It needs the files that `dev/fetch.sh` gets, and MODELS_PATH, PDFIUM_PATH and ORT_DYLIB_PATH.

use image::{DynamicImage, ImageFormat, imageops};
use page_reader::{Line, Page, Reader, Source};
use std::{
    io::Cursor,
    path::PathBuf,
    sync::{LazyLock, Mutex, MutexGuard},
};

static READER: LazyLock<Mutex<Reader>> = LazyLock::new(|| {
    let path = |name: &str| PathBuf::from(std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set")));
    Mutex::new(Reader::open(&path("MODELS_PATH"), &path("PDFIUM_PATH"), 4).unwrap())
});

fn reader() -> MutexGuard<'static, Reader> {
    READER.lock().unwrap_or_else(|e| e.into_inner())
}

fn paper(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/../papers/tests/papers/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn line<'a>(page: &'a Page, text: &str) -> &'a Line {
    page.lines.iter().find(|l| l.text.contains(text)).unwrap_or_else(|| {
        panic!(
            "{text:?} is not in {:?}",
            page.lines.iter().map(|l| &l.text).collect::<Vec<_>>()
        )
    })
}

#[test]
fn a_photo_in_each_language_is_read_with_its_places() {
    for (name, texts) in [
        ("vet-bill.jpg", ["Mossfoot Veterinary", "$286.40"]),
        ("jp-power.jpg", ["再生可能エネルギー発電促進賦課金", "2027年1月8日"]),
        ("cn-water.jpg", ["居民生活用水", "2026年11月5日"]),
    ] {
        let page = reader().read(&paper(name), 1..=1).unwrap().remove(0);
        assert_eq!(page.source, Source::Picture);
        for text in texts {
            let line = line(&page, text);
            assert_eq!(line.edges.len(), line.text.chars().count() + 1);
            assert!(line.edges.is_sorted(), "{:?}", line.edges);
            assert!(line.sure > 0.8);
        }
    }
    assert_eq!(reader().count(&paper("vet-bill.jpg")).unwrap(), 1);
    let bill = reader().read(&paper("vet-bill.jpg"), 1..=1).unwrap().remove(0);
    assert_eq!(
        line(&bill, "Pain relief").row,
        line(&bill, "$23.40").row,
        "they stand beside each other"
    );
    assert!(line(&bill, "$23.40").quad[0][0] > line(&bill, "Pain relief").quad[1][0]);
}

#[test]
fn a_page_that_lies_on_its_side_is_read_where_it_lies() {
    let upright = image::load_from_memory(&paper("vet-bill.jpg")).unwrap().into_rgb8();
    for (turned, corner) in [
        (imageops::rotate90(&upright), [1.0, 0.0]),
        (imageops::rotate180(&upright), [1.0, 1.0]),
        (imageops::rotate270(&upright), [0.0, 1.0]),
    ] {
        let mut file = Cursor::new(vec![]);
        DynamicImage::ImageRgb8(turned)
            .write_to(&mut file, ImageFormat::Jpeg)
            .unwrap();
        let page = reader().read(file.get_ref(), 1..=1).unwrap().remove(0);
        // The sender's name begins near the corner that was the top left one.
        let start = line(&page, "Cedarline Billing").quad[0];
        for (at, corner) in start.iter().zip(corner) {
            assert!((at - corner).abs() < 0.35, "{start:?} is not near {corner:?}");
        }
    }
}

/// The model that sees the direction of a page is wrong about these two, and about the bill when it is upside down.
#[test]
fn a_page_whose_direction_is_seen_wrong_is_read_the_right_way_up() {
    let open = |photo: &[u8]| image::load_from_memory(photo).unwrap().into_rgb8();
    let receipt = ["Price Each", "Sub Total", "Change Due"];
    for (name, upright, texts) in [
        ("slip", open(include_bytes!("turned/slip.jpg")), receipt),
        (
            "receipt",
            imageops::rotate180(&open(include_bytes!("turned/upside-down.jpg"))),
            receipt,
        ),
        (
            "bill",
            open(&paper("cn-water.jpg")),
            ["居民生活用水", "应缴金额", "2026年11月5日"],
        ),
    ] {
        let sideways = [imageops::rotate90(&upright), imageops::rotate270(&upright)];
        let upside_down = imageops::rotate180(&upright);
        for (way, photo) in [upright, upside_down].into_iter().chain(sideways).enumerate() {
            let mut file = Cursor::new(vec![]);
            photo.write_to(&mut file, ImageFormat::Png).unwrap();
            let page = reader().read(file.get_ref(), 1..=1).unwrap().remove(0);
            let (letters, sure) = page_reader::legibility(&page.lines);
            assert!(letters > 200 && sure > 0.95, "{name} {way}: {letters} letters, {sure}");
            let at = texts.map(|text| page.lines.iter().position(|l| l.text.contains(text)));
            assert!(at[0].is_some() && at.is_sorted(), "{name} {way}: {at:?}");
        }
    }
}

#[test]
fn a_chaos_post_label_keeps_the_print_and_locates_the_data_matrix() {
    let reader = reader();
    let label = include_bytes!("chaos-post.pdf");
    let pdf = reader.read(label, 1..=1).unwrap().remove(0);
    assert_eq!(pdf.source, Source::Text);
    let upright = image::load_from_memory(&reader.picture(label, 1, 1680).unwrap())
        .unwrap()
        .into_rgb8();
    let mut file = Cursor::new(vec![]);
    imageops::rotate90(&upright)
        .write_to(&mut file, ImageFormat::Png)
        .unwrap();
    let rotated = reader.read(file.get_ref(), 1..=1).unwrap().remove(0);
    assert_eq!(rotated.source, Source::Picture);
    for (page, corner) in [(pdf, [0.053, 0.08]), (rotated, [0.92, 0.053])] {
        line(&page, "Mira Test");
        let (code, print) = page.lines.split_last().unwrap();
        assert_eq!(code.text, "Data Matrix: 88MOONBEAM0000TEST99");
        assert_eq!(code.edges.len(), code.text.len() + 1);
        assert!(print.iter().any(|l| l.text == "88MOONBEAM0000TEST99"));
        assert!(print.iter().all(|l| l.row < code.row && l.text != code.text));
        for (at, expected) in code.quad[0].iter().zip(corner) {
            assert!((at - expected).abs() < 0.02, "{:?}", code.quad);
        }
    }
}

#[test]
fn a_faded_data_matrix_is_read() {
    let reader = reader();
    let jpeg = reader.picture(include_bytes!("chaos-post.pdf"), 1, 1680).unwrap();
    let mut scan = image::load_from_memory(&jpeg).unwrap().into_rgb8();
    let mut random = 1u32;
    for (x, y) in (65..410).flat_map(|x| (60..405).map(move |y| (x, y))) {
        random = random.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        if random >> 24 < 64 {
            scan.put_pixel(x, y, image::Rgb([255; 3]));
        }
    }
    let mut file = Cursor::new(vec![]);
    scan.write_to(&mut file, ImageFormat::Png).unwrap();
    let page = reader.read(file.get_ref(), 1..=1).unwrap().remove(0);
    line(&page, "Data Matrix: 88MOONBEAM0000TEST99");
}

#[test]
fn the_same_matrix_on_its_own_is_not_a_chaos_post_label() {
    let reader = reader();
    let jpeg = reader.picture(include_bytes!("chaos-post.pdf"), 1, 1680).unwrap();
    let mut scan = image::load_from_memory(&jpeg).unwrap().into_rgb8();
    let symbol = imageops::crop_imm(&scan, 65, 60, 345, 345).to_image();
    imageops::replace(&mut scan, &symbol, 1260, 60);
    let read_codes = |scan: &image::RgbImage| {
        let mut file = Cursor::new(vec![]);
        scan.write_to(&mut file, ImageFormat::Png).unwrap();
        let page = reader.read(file.get_ref(), 1..=1).unwrap().remove(0);
        page.lines
            .iter()
            .filter(|l| l.text.starts_with("Data Matrix: "))
            .count()
    };
    assert_eq!(read_codes(&scan), 2);
    assert_eq!(read_codes(&symbol), 0);
}

#[test]
fn a_manual_with_text_is_not_read_from_pictures() {
    let manual = paper("manual.pdf");
    let look = reader().look(&manual).unwrap();
    assert_eq!((look.pages, look.pictures), (40, vec![]));
    assert_eq!(reader().count(&manual).unwrap(), 40);
    let pages = reader().read(&manual, 39..=100).unwrap();
    assert_eq!(pages.iter().map(|p| p.number).collect::<Vec<_>>(), [39, 40]);
    assert_eq!(pages[1].source, Source::Text);
    let foot = line(&pages[1], "page 40");
    assert!(foot.quad[0][1] > 0.9, "{foot:?}");
}

#[test]
fn a_scan_is_read_page_by_page_and_a_broken_file_is_refused() {
    let scan = paper("long-scan.pdf");
    assert_eq!(reader().look(&scan).unwrap().pictures.len(), 14);
    let pages = reader().read(&scan, 13..=13).unwrap();
    line(&pages[0], "Mark 1443 was read aloud");
    assert!(reader().look(b"%PDF-1.7 and nothing else").is_err());
    assert!(reader().read(b"no picture at all", 1..=1).is_err());
}

#[test]
fn only_the_visible_union_of_scanner_strips_counts() {
    let pdf = |pictures: &str, text: &str| {
        let content = format!("{pictures} BT /F 3 Tf 20 770 Td ({text}) Tj ET");
        one_page([
            "<</Type/Catalog /Pages 2 0 R>>".to_owned(),
            "<</Type/Pages /Count 1 /Kids [3 0 R]>>".to_owned(),
            "<</Type/Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources <</Font <</F 4 0 R>> /XObject <</I 6 0 R>>>> /Contents 5 0 R>>".to_owned(),
            "<</Type/Font /Subtype/Type1 /BaseFont/Courier>>".to_owned(),
            format!("<</Length {}>>\nstream\n{content}\nendstream", content.len()),
            "<</Type/XObject /Subtype/Image /Width 1 /Height 1 /ColorSpace/DeviceGray /BitsPerComponent 8 /Length 1>>\nstream\nx\nendstream".to_owned(),
        ])
    };
    let header = "Scanner station north tray 42";
    let halves = "q 600 0 0 400 0 0 cm /I Do Q q 600 0 0 400 0 400 cm /I Do Q";
    let reader = reader();
    let strips = pdf(halves, header);
    assert_eq!(reader.look(&strips).unwrap().pictures, [1]);
    assert_eq!(reader.tiled_pages(&strips).unwrap(), [1]);
    assert_eq!(reader.read(&strips, 1..=1).unwrap()[0].source, Source::Picture);
    let single = pdf("q 600 0 0 800 0 0 cm /I Do Q", header);
    assert_eq!(reader.look(&single).unwrap().pictures, [1]);
    assert!(reader.tiled_pages(&single).unwrap().is_empty());
    for page in [
        pdf("q 600 0 0 400 0 0 cm /I Do Q q 600 0 0 400 0 120 cm /I Do Q", header),
        pdf("q 600 0 0 400 0 0 cm /I Do Q q 600 0 0 400 0 700 cm /I Do Q", header),
        pdf("q 600 0 0 520 0 0 cm /I Do Q q 240 0 0 200 0 600 cm /I Do Q", header),
        pdf("q 600 0 0 320 0 0 cm /I Do Q q 600 0 0 320 0 480 cm /I Do Q", header),
        pdf("q 0 0 200 800 re W n 600 0 0 800 0 0 cm /I Do Q", header),
        pdf("q 600 0 0 280 0 0 cm /I Do Q q 600 0 0 280 0 400 cm /I Do Q", header),
        pdf(halves, &"Manual".repeat(50)),
    ] {
        assert!(
            reader.look(&page).unwrap().pictures.is_empty(),
            "{}",
            String::from_utf8_lossy(&page)
        );
        assert_eq!(reader.read(&page, 1..=1).unwrap()[0].source, Source::Text);
    }
}

/// A PDF with one page of so many lines of 1,000 letters.
fn full_page(lines: usize) -> Vec<u8> {
    let line = format!("({}) Tj T*\n", "ABCDEFGHIJKLMNOPQRST".repeat(50));
    let text = format!("BT /F 8 Tf 36 12000 Td 12 TL\n{}ET", line.repeat(lines));
    one_page([
        "<</Type/Catalog /Pages 2 0 R>>".to_owned(),
        "<</Type/Pages /Count 1 /Kids [3 0 R]>>".to_owned(),
        "<</Type/Page /Parent 2 0 R /MediaBox [0 0 7000 12100] /Resources <</Font <</F 4 0 R>>>> /Contents 5 0 R>>"
            .to_owned(),
        "<</Type/Font /Subtype/Type1 /BaseFont/Courier>>".to_owned(),
        format!("<</Length {}>>\nstream\n{text}\nendstream", text.len()),
    ])
}

fn one_page<const N: usize>(objects: [String; N]) -> Vec<u8> {
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut table = String::new();
    for (i, object) in objects.iter().enumerate() {
        table += &format!("{:010} 00000 n \n", pdf.len());
        pdf += &format!("{} 0 obj\n{object}\nendobj\n", i + 1);
    }
    let start = pdf.len();
    let size = N + 1;
    pdf += &format!(
        "xref\n0 {size}\n0000000000 65535 f \n{table}trailer\n<</Size {size} /Root 1 0 R>>\nstartxref\n{start}\n%%EOF\n"
    );
    pdf.into_bytes()
}

#[test]
fn what_would_need_too_much_memory_is_refused_or_seen_from_afar() {
    assert!(reader().look(&full_page(10)).unwrap().pictures.is_empty());
    assert_eq!(reader().look(&full_page(110)).unwrap().pictures, [1]);
    // The head of a WebP picture with 16384 by 16384 points, and nothing behind it.
    let mut picture = b"RIFF\x1a\0\0\0WEBPVP8L\x05\0\0\0\x2f".to_vec();
    picture.extend((16_383_u32 | 16_383 << 14).to_le_bytes());
    picture.extend([0; 5]);
    let why = reader().read(&picture, 1..=1).unwrap_err();
    assert!(format!("{why:#}").contains("too large"), "{why:#}");
}

#[test]
fn a_file_is_known_by_its_first_bytes() {
    for (name, kind) in [("manual.pdf", "application/pdf"), ("vet-bill.jpg", "image/jpeg")] {
        assert_eq!(page_reader::media_type(&paper(name)), Some(kind));
    }
    assert_eq!(page_reader::media_type(b"Dear Robin,"), None);
}
