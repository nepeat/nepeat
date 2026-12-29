use crate::{Line, picture};
use image::RgbImage;
use rxing::{BarcodeFormat, helpers::detect_multiple_in_luma};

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
    let payload = payload
        .strip_prefix("https://office.c3post.de/tracking/")
        .unwrap_or(payload);
    ((18..=24).contains(&payload.len())
        && payload.bytes().all(|c| c.is_ascii_alphanumeric())
        && payload.bytes().any(|c| c.is_ascii_digit())
        && payload.bytes().any(|c| c.is_ascii_alphabetic()))
    .then_some(payload)
}

pub(crate) fn append(lines: &mut Vec<Line>, picture: &RgbImage) {
    let (width, height) = picture.dimensions();
    let luma = image::imageops::grayscale(picture).into_raw();
    let Ok(symbols) = detect_multiple_in_luma(luma, width, height) else {
        return;
    };
    let mut row = lines.iter().map(|l| l.row).max().unwrap_or(0);
    for symbol in symbols {
        if *symbol.getBarcodeFormat() != BarcodeFormat::DATA_MATRIX {
            continue;
        }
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
        assert_eq!(
            tracking(&format!("https://office.c3post.de/tracking/{code}")),
            Some(code)
        );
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
