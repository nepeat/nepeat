use crate::files::Files;
use anyhow::{Context, Result, bail, ensure};
use image::{ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat, metadata::Orientation};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use sqlx::PgPool;
use std::io::Cursor;

const LONG_SIDE: f32 = 842.0;
const MAX_PDF: usize = 128 << 20;

#[derive(Debug)]
pub(super) struct TooLarge;

impl std::fmt::Display for TooLarge {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Assembled document too large")
    }
}

impl std::error::Error for TooLarge {}

pub(crate) async fn backfill(pool: &PgPool, files: &dyn Files) -> Result<Vec<i64>> {
    let candidates: Vec<(i64, String, bool)> = sqlx::query_as(
        "SELECT p.id,p.sha256,r.version IN ('1','2') AND r.started_at>=p.read_after
         FROM papers p JOIN source_readings s ON s.paper_id=p.id JOIN readings r ON r.id=s.id
         WHERE (p.look IS NULL OR jsonb_array_length(p.look->'pictures')=r.total)
           AND ((r.version IN ('1','2') AND r.started_at>=p.read_after) OR EXISTS (
             SELECT FROM home_papers h WHERE h.paper_id=p.id AND h.name='scan.pdf'
             AND NOT EXISTS (SELECT FROM photo_files f WHERE f.filing_id=h.id)
           )) ORDER BY p.id",
    )
    .fetch_all(pool)
    .await?;
    let mut read = vec![];
    for (id, hash, stale) in candidates {
        let file = files.original(&hash).await?.context("Missing original")?;
        match page_reader::media_type(&file) {
            Some("application/pdf") if page_reader::photo_group(&file) => {
                recover(pool, files, id, &file)
                    .await
                    .with_context(|| format!("Recovering photos of paper {id}"))?;
            }
            Some("image/jpeg" | "image/png" | "image/webp") => {}
            _ => continue,
        }
        if stale {
            read.push(id);
        }
    }
    Ok(read)
}

async fn recover(pool: &PgPool, files: &dyn Files, id: i64, file: &[u8]) -> Result<()> {
    let pdf = Document::load_mem_with_options(file, lopdf::LoadOptions::with_max_decompressed_size(8 << 20))?;
    let mut photos = vec![];
    for (number, page) in pdf.get_pages() {
        let picture = pdf
            .get_dictionary(page)?
            .get(b"Resources")?
            .as_dict()?
            .get(b"XObject")?
            .as_dict()?
            .get(b"Picture")?
            .as_reference()?;
        let stream = pdf.get_object(picture)?.as_stream()?;
        let (content, extension, media) =
            if stream.dict.get(b"Filter").and_then(Object::as_name).ok() == Some(b"DCTDecode") {
                ensure!(
                    page_reader::media_type(&stream.content) == Some("image/jpeg"),
                    "Invalid JPEG"
                );
                (stream.content.clone(), "jpg", "image/jpeg")
            } else {
                let dimension = |key| u32::try_from(stream.dict.get(key)?.as_i64()?).context("Invalid image size");
                let (w, h) = (dimension(b"Width")?, dimension(b"Height")?);
                ensure!(u64::from(w) * u64::from(h) <= 40_000_000, "Picture too large");
                let size = (w * h * 3) as usize;
                let rgb = stream.get_plain_content_with_limit(size)?;
                ensure!(rgb.len() == size, "Invalid RGB picture");
                let mut png = vec![];
                image::codecs::png::PngEncoder::new(&mut png).write_image(&rgb, w, h, ExtendedColorType::Rgb8)?;
                (png, "png", "image/png")
            };
        photos.push((number as i32, content, format!("recovered-{number}.{extension}"), media));
    }
    photos.sort_by_cached_key(|(_, content, _, _)| crate::files::sha256(content));
    let mut tx = pool.begin().await?;
    for (number, content, name, media) in photos {
        let hash = files.put_in(&mut tx, content.into()).await?;
        sqlx::query(
            "INSERT INTO photo_files(filing_id,number,sha256,name,media_type,recovered)
             SELECT id,$2,$3,$4,$5,true FROM home_papers WHERE paper_id=$1 ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .bind(number)
        .bind(hash)
        .bind(name)
        .bind(media)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
pub fn from_pictures(files: &[&[u8]]) -> Result<Vec<u8>> {
    document(files, None)
}

/// `identity` makes another file of the same pictures.
pub(super) fn document(files: &[impl AsRef<[u8]>], identity: Option<String>) -> Result<Vec<u8>> {
    let mut out = vec![];
    let mut pdf = pictures(files)?;
    if let Some(identity) = identity {
        pdf.trailer.set("PapersOriginals", Object::string_literal(identity));
    }
    pdf.save_to(&mut out)?;
    ensure!(out.len() <= MAX_PDF, TooLarge);
    Ok(out)
}

fn pictures(files: &[impl AsRef<[u8]>]) -> Result<Document> {
    ensure!(!files.is_empty(), "no pictures");
    let mut pdf = Document::with_version("1.7");
    let pages = pdf.new_object_id();
    let mut kids: Vec<Object> = vec![];
    let mut size = 0;
    for file in files {
        let file = file.as_ref();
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
    ensure!(*size <= MAX_PDF, TooLarge);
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
