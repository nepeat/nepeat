use image::{ImageFormat, imageops};
use page_reader::Reader;
use std::{io::Cursor, path::PathBuf};

#[test]
fn scan_text_and_view_agree_and_a_scanner_pdf_is_unchanged() {
    let path = |name| PathBuf::from(std::env::var(name).unwrap());
    let reader = Reader::open(&path("MODELS_PATH"), &path("PDFIUM_PATH"), 3).unwrap();
    let turned = imageops::rotate90(
        &image::load_from_memory(include_bytes!("../../papers/tests/papers/vet-bill.jpg"))
            .unwrap()
            .into_rgb8(),
    );
    let mut file = Cursor::new(vec![]);
    turned.write_to(&mut file, ImageFormat::Png).unwrap();
    let file = file.into_inner();
    let original = image::load_from_memory(&reader.original_picture(&file, 1, 500).unwrap()).unwrap();
    let scan = image::load_from_memory(&reader.picture(&file, 1, 500).unwrap()).unwrap();
    assert!(original.width() > original.height());
    assert!(scan.height() > scan.width());
    let page = reader.read_scans(&file, 1..=1).unwrap().remove(0);
    assert!((page.width / page.height - scan.width() as f32 / scan.height() as f32).abs() < 0.005);
    let title = page
        .lines
        .iter()
        .find(|line| line.text.contains("Cedarline Billing"))
        .unwrap();
    assert!((0.05..0.12).contains(&title.quad[0][1]) && (0.07..0.14).contains(&title.quad[0][0]));
    let supplier = page
        .lines
        .iter()
        .find(|line| line.text.contains("Mossfoot Veterinary"))
        .unwrap();
    assert!((0.24..0.30).contains(&supplier.quad[0][1]));
    assert!(page.lines.iter().any(|line| line.text.contains("$286.40")));

    let pdf = include_bytes!("../../papers/tests/papers/long-scan.pdf");
    assert_eq!(
        reader.original_picture(pdf, 1, 500).unwrap(),
        reader.picture(pdf, 1, 500).unwrap()
    );
}
