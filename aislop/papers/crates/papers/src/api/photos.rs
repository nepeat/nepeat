use anyhow::{Result, bail, ensure};
use image::{ExtendedColorType, ImageDecoder, ImageFormat, metadata::Orientation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use std::io::Cursor;

const LONG_SIDE: f32 = 842.0;

pub fn from_pictures(files: &[&[u8]]) -> Result<Vec<u8>> {
    let mut out = vec![];
    pictures(files)?.save_to(&mut out)?;
    Ok(out)
}

fn pictures(files: &[&[u8]]) -> Result<Document> {
    ensure!(!files.is_empty(), "no pictures");
    let mut pdf = Document::with_version("1.7");
    let pages = pdf.new_object_id();
    let mut kids: Vec<Object> = vec![];
    let mut size = 0;
    for file in files {
        kids.push(add_picture(&mut pdf, pages, file, image::guess_format(file)?, &mut size)?.into());
    }
    pdf.set_object(
        pages,
        dictionary! { "Type" => "Pages", "Count" => kids.len() as i64, "Kids" => kids },
    );
    let catalog = pdf.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    pdf.trailer.set("Root", catalog);
    Ok(pdf)
}

fn add_picture(
    pdf: &mut Document,
    pages: ObjectId,
    file: &[u8],
    format: ImageFormat,
    size: &mut usize,
) -> Result<ObjectId> {
    let mut decoder = image::ImageReader::with_format(Cursor::new(file), format).into_decoder()?;
    let turn = decoder.orientation()?;
    let (width, height) = decoder.dimensions();
    let kept = match (format, decoder.original_color_type()) {
        (ImageFormat::Jpeg, ExtendedColorType::L8) => Some("DeviceGray"),
        (ImageFormat::Jpeg, ExtendedColorType::Rgb8) => Some("DeviceRGB"),
        (ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP, _) => None,
        _ => bail!("cannot make a PDF of a picture of this kind"),
    };
    // The most that a camera has, as in the reader. A picture that is opened here takes four bytes for each point.
    let most = if kept.is_some() { 200_000_000 } else { 40_000_000 };
    ensure!(u64::from(width) * u64::from(height) <= most, "Picture too large");
    let mut picture = match kept {
        Some(colors) => Stream::new(
            dictionary! { "ColorSpace" => colors, "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
            file.to_vec(),
        ),
        None => {
            let pixels = image::DynamicImage::from_decoder(decoder)?.into_rgba8();
            let on_paper = |x: u8, alpha: u8| (u16::from(x) * u16::from(alpha) / 255 + 255 - u16::from(alpha)) as u8;
            let pixels = pixels
                .pixels()
                .flat_map(|p| [0, 1, 2].map(|i| on_paper(p[i], p[3])))
                .collect();
            let mut stream = Stream::new(
                dictionary! { "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 },
                pixels,
            );
            stream.compress()?;
            stream
        }
    };
    *size += picture.content.len();
    ensure!(*size <= 128 << 20, "Assembled document too large");
    picture.allows_compression = false;
    for (name, value) in [
        ("Type", "XObject".into()),
        ("Subtype", "Image".into()),
        ("Width", width.into()),
        ("Height", height.into()),
    ] {
        picture.dict.set::<_, Object>(name, value);
    }
    let on_side = matches!(
        turn,
        Orientation::Rotate90 | Orientation::Rotate270 | Orientation::Rotate90FlipH | Orientation::Rotate270FlipH
    );
    let (width, height) = if on_side { (height, width) } else { (width, height) };
    let scale = LONG_SIDE / width.max(height) as f32;
    let (w, h) = (width as f32 * scale, height as f32 * scale);
    let place = match turn {
        Orientation::NoTransforms => [w, 0.0, 0.0, h, 0.0, 0.0],
        Orientation::FlipHorizontal => [-w, 0.0, 0.0, h, w, 0.0],
        Orientation::Rotate180 => [-w, 0.0, 0.0, -h, w, h],
        Orientation::FlipVertical => [w, 0.0, 0.0, -h, 0.0, h],
        Orientation::Rotate90 => [0.0, -h, w, 0.0, 0.0, h],
        Orientation::Rotate270 => [0.0, h, -w, 0.0, w, 0.0],
        Orientation::Rotate90FlipH => [0.0, -h, -w, 0.0, w, h],
        Orientation::Rotate270FlipH => [0.0, h, w, 0.0, 0.0, 0.0],
    };
    let picture = pdf.add_object(picture);
    let draw = format!("q {} cm /Picture Do Q\n", place.map(|x| format!("{x:.3}")).join(" "));
    let contents = pdf.add_object(Stream::new(Dictionary::new(), draw.into_bytes()));
    let page = pdf.add_object(dictionary! {
        "Type" => "Page",
        "Parent" => pages,
        "MediaBox" => vec![0.into(), 0.into(), w.into(), h.into()],
        "Resources" => dictionary! { "XObject" => dictionary! { "Picture" => picture } },
        "Contents" => contents,
    });
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_photo_of_50_megapixels_is_a_page_like_any_other() {
        let mut photo = vec![];
        let picture = image::GrayImage::from_pixel(8160, 6120, image::Luma([200]));
        image::codecs::jpeg::JpegEncoder::new(&mut photo)
            .encode_image(&picture)
            .unwrap();
        let pdf = pictures(&[&photo, &photo]).unwrap();
        assert_eq!(pdf.get_pages().len(), 2);
    }
}
