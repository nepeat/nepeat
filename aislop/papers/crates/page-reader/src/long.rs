use crate::{
    Page, Source, picture,
    scan::strip::{self, Strip},
};
use anyhow::{Context, Result, ensure};
use image::{RgbImage, imageops};

const COMMENT: &[u8] = b"\xff\xfe\x00\x0dpapers-long";

pub(crate) fn marked(file: &[u8]) -> bool {
    file.strip_prefix(b"\xff\xd8")
        .is_some_and(|rest| rest.starts_with(COMMENT))
}

pub(crate) fn stitch(photos: &[&[u8]]) -> Result<Vec<u8>> {
    ensure!((2..=10).contains(&photos.len()), "Expected two to ten photos");
    let mut strips = vec![];
    for bytes in photos {
        strips.push(Strip::new(&picture::decode(bytes)?).context("Missing paper edges")?);
    }
    strips.sort_by(|a, b| a.fingerprint().cmp(b.fingerprint()));
    let page = strip::join(&strips).context("No clear overlap")?;
    let mut jpeg = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 93).encode_image(&page)?;
    jpeg.splice(2..2, COMMENT.iter().copied());
    Ok(jpeg)
}

pub fn sections(image: &RgbImage, count: u32) -> Vec<std::ops::Range<u32>> {
    let mut bands = vec![];
    let mut start = 0;
    let margin = image.width() / 24;
    let count = count.clamp(1, (image.height() / 16).max(1));
    let radius = image.height() / count / 14;
    for i in 1..count {
        let target = (u64::from(image.height()) * u64::from(i) / u64::from(count)) as u32;
        let end = (target - radius..=target + radius)
            .min_by_key(|&y| {
                let ink = (y - 3..y + 3)
                    .flat_map(|j| {
                        (margin..image.width() - margin)
                            .step_by(3)
                            .map(move |x| image.get_pixel(x, j)[1])
                    })
                    .map(|g| 205u32.saturating_sub(g as u32))
                    .sum::<u32>();
                ink + y.abs_diff(target)
            })
            .unwrap();
        bands.push(start..end);
        start = end;
    }
    bands.push(start..image.height());
    bands
}

pub(crate) fn read(ocr: &picture::Ocr, image: RgbImage) -> Result<Page> {
    let mut page = Page {
        number: 1,
        width: image.width() as f32,
        height: image.height() as f32,
        source: Source::Picture,
        lines: vec![],
    };
    let mut row = 0;
    for band in sections(&image, image.height().div_ceil(1750)) {
        let tile = imageops::crop_imm(&image, 0, band.start, image.width(), band.len() as u32).to_image();
        let part = ocr.read(1, tile, None)?;
        let base = row;
        for mut line in part.lines {
            for corner in &mut line.quad {
                corner[1] = (band.start as f32 + corner[1] * part.height) / page.height;
            }
            line.row += base;
            row = row.max(line.row + 1);
            page.lines.push(line);
        }
    }
    Ok(page)
}
