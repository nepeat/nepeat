use image::{RgbImage, codecs::jpeg::JpegEncoder, imageops};
use page_reader::Reader;
use std::{
    path::PathBuf,
    sync::{LazyLock, Mutex, MutexGuard, PoisonError},
};

const TOP: &[u8] = include_bytes!("receipt/top.jpg");
const MIDDLE: &[u8] = include_bytes!("receipt/middle.jpg");
const BOTTOM: &[u8] = include_bytes!("receipt/bottom.jpg");

static READER: LazyLock<Mutex<Reader>> = LazyLock::new(|| {
    let path = |name| PathBuf::from(std::env::var(name).unwrap());
    Mutex::new(Reader::open(&path("MODELS_PATH"), &path("PDFIUM_PATH"), 3).unwrap())
});

fn open() -> MutexGuard<'static, Reader> {
    READER.lock().unwrap_or_else(PoisonError::into_inner)
}

fn changed(photo: &[u8], change: impl FnOnce(RgbImage) -> RgbImage) -> Vec<u8> {
    let photo = change(image::load_from_memory(photo).unwrap().into_rgb8());
    let mut jpeg = vec![];
    JpegEncoder::new_with_quality(&mut jpeg, 95)
        .encode_image(&photo)
        .unwrap();
    jpeg
}

#[test]
fn a_photo_of_another_receipt_with_the_same_items_is_not_joined() {
    // Each price stands beside the item before.
    let other = changed(MIDDLE, |photo| {
        let mut other = photo.clone();
        let prices = imageops::crop_imm(&photo, 455, 32, 95, photo.height() - 32).to_image();
        imageops::replace(&mut other, &prices, 455, 0);
        other
    });
    let reader = open();
    assert!(reader.stitch(&[TOP, MIDDLE]).is_ok());
    assert!(reader.stitch(&[TOP, &other]).is_err());
}

#[test]
fn rows_behind_a_dark_bar_stay_where_the_photo_cuts_the_paper_off() {
    let bottom = changed(BOTTOM, |photo| {
        let mut photo = imageops::crop_imm(&photo, 0, 0, photo.width(), 672).to_image();
        let bar = RgbImage::from_pixel(460, 36, image::Rgb([30, 28, 33]));
        imageops::replace(&mut photo, &bar, 125, 545);
        photo
    });
    let reader = open();
    let file = reader.stitch(&[MIDDLE, &bottom]).unwrap();
    let page = reader.read_scans(&file, 1..=1).unwrap().remove(0);
    for text in ["5312", "231.45", "68.55"] {
        assert_eq!(page.lines.iter().filter(|l| l.text.contains(text)).count(), 1, "{text}");
    }
}

#[test]
fn photos_that_are_upside_down_make_an_upright_page() {
    let turn = |photo| changed(photo, |photo| imageops::rotate180(&photo));
    let reader = open();
    let file = reader.stitch(&[&turn(MIDDLE), &turn(TOP), BOTTOM]).unwrap();
    let page = reader.read_scans(&file, 1..=1).unwrap().remove(0);
    let place = |text: &str| page.lines.iter().find(|l| l.text.contains(text)).unwrap().quad[0][1];
    assert!(place("NORTH") < place("3103") && place("3103") < place("4231") && place("4231") < place("231.45"));
}

#[test]
fn shuffled_receipt_has_each_item_once_at_its_position_and_no_join_over_a_gap() {
    let reader = open();
    let (top, middle, bottom) = (TOP, MIDDLE, BOTTOM);
    assert!(reader.stitch(&[bottom, top]).is_err());
    assert!(reader.stitch(&[top, top]).is_err());
    let file = reader.stitch(&[middle, bottom, top]).unwrap();
    assert_eq!(reader.look(&file).unwrap().pages, 1);
    let page = reader.read_scans(&file, 1..=1).unwrap().remove(0);
    assert!(page.height > 5400.);
    let jpeg = reader.picture(&file, 1, 1800).unwrap();
    let view = image::load_from_memory(&jpeg).unwrap();
    assert_eq!((view.width() as f32, view.height() as f32), (page.width, page.height));
    let mut y = 0.;
    let mut row = None;
    for i in 0..48 {
        let code = (3103 + 47 * i).to_string();
        let items: Vec<_> = page.lines.iter().filter(|l| l.text.contains(&code)).collect();
        assert_eq!(items.len(), 1, "{code}");
        let line = items[0];
        assert!(line.quad[0][1] > y && row.is_none_or(|r| r < line.row));
        y = line.quad[0][1];
        row = Some(line.row);
    }
    assert_eq!(
        page.lines
            .iter()
            .filter(|l| l.text.contains("231.45") && l.quad[0][1] > y)
            .count(),
        1
    );
}
