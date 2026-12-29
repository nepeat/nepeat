use page_reader::Reader;
use std::path::PathBuf;

#[test]
fn shuffled_receipt_has_each_item_once_at_its_position_and_no_join_over_a_gap() {
    let path = |name| PathBuf::from(std::env::var(name).unwrap());
    let reader = Reader::open(&path("MODELS_PATH"), &path("PDFIUM_PATH"), 3).unwrap();
    let top = include_bytes!("receipt/top.jpg").as_slice();
    let middle = include_bytes!("receipt/middle.jpg").as_slice();
    let bottom = include_bytes!("receipt/bottom.jpg").as_slice();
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
