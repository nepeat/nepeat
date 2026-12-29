use crate::{Line, picture};
use image::{GrayImage, RgbImage, imageops};
use rxing::{
    BarcodeFormat, BinaryBitmap, DecodeHints, Luma8LuminanceSource, RXingResult,
    common::GlobalHistogramBinarizer,
    datamatrix::DataMatrixReader,
    helpers::detect_multiple_in_luma,
    multi::{GenericMultipleBarcodeReader, MultipleBarcodeReader},
};

pub(crate) fn is_label(lines: &[Line]) -> bool {
    let mut chaos = false;
    for word in lines
        .iter()
        .flat_map(|line| line.text.split(|c: char| !c.is_alphanumeric()))
        .filter(|word| !word.is_empty())
    {
        if word.eq_ignore_ascii_case("chaospost")
            || word.eq_ignore_ascii_case("c3post")
            || (chaos && word.eq_ignore_ascii_case("post"))
        {
            return true;
        }
        chaos = word.eq_ignore_ascii_case("chaos");
    }
    false
}

fn tracking(payload: &str) -> Option<&str> {
    let payload = ["track/", "tracking/"]
        .iter()
        .find_map(|path| payload.strip_prefix("https://office.c3post.de/")?.strip_prefix(path))
        .unwrap_or(payload);
    ((18..=24).contains(&payload.len())
        && payload.bytes().all(|c| c.is_ascii_alphanumeric())
        && payload.bytes().any(|c| c.is_ascii_digit())
        && payload.bytes().any(|c| c.is_ascii_alphabetic()))
    .then_some(payload)
}

fn is_tracking(symbol: &RXingResult) -> bool {
    *symbol.getBarcodeFormat() == BarcodeFormat::DATA_MATRIX && tracking(symbol.getText()).is_some()
}

/// Faded print has gaps inside its squares. A blur closes them, and one threshold for the picture leaves them closed.
fn faded(luma: &GrayImage) -> Vec<RXingResult> {
    let (width, height) = luma.dimensions();
    let soft = imageops::blur(luma, width.max(height) as f32 / 1000.0).into_raw();
    let Ok(source) = Luma8LuminanceSource::new(soft, width, height) else {
        return vec![];
    };
    let hints = DecodeHints {
        TryHarder: Some(true),
        ..Default::default()
    };
    GenericMultipleBarcodeReader::new(DataMatrixReader)
        .decode_multiple_with_hints(&mut BinaryBitmap::new(GlobalHistogramBinarizer::new(source)), &hints)
        .unwrap_or_default()
}

pub(crate) fn append(lines: &mut Vec<Line>, picture: &RgbImage) {
    let (width, height) = picture.dimensions();
    let luma = imageops::grayscale(picture);
    let mut symbols = detect_multiple_in_luma(luma.as_raw().clone(), width, height).unwrap_or_default();
    symbols.retain(is_tracking);
    if symbols.is_empty() {
        symbols = faded(&luma);
        symbols.retain(is_tracking);
    }
    let mut row = lines.iter().map(|l| l.row).max().unwrap_or(0);
    for symbol in symbols {
        let Some(code) = tracking(symbol.getText()) else {
            continue;
        };
        let quad = std::array::from_fn(|i| {
            symbol.getPoints().get(i).map_or([0.0; 2], |p| {
                [picture::part(p.x / width as f32), picture::part(p.y / height as f32)]
            })
        });
        let text = format!("Data Matrix: {}", code.to_ascii_uppercase());
        row += 1;
        lines.push(Line {
            edges: picture::edges(&text, vec![]),
            text,
            sure: 1.0,
            quad,
            row,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_tracking_numbers_are_kept() {
        let code = "88MOONBEAM0000TEST99";
        assert_eq!(tracking(code), Some(code));
        for path in ["track", "tracking"] {
            assert_eq!(tracking(&format!("https://office.c3post.de/{path}/{code}")), Some(code));
        }
        for other in [
            "Mira Test",
            "https://example.org",
            "12345678901234567890",
            "88MOONBEAM\n0000TEST99",
        ] {
            assert!(tracking(other).is_none());
        }
    }
}
