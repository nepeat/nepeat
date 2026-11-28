//! PNG in and out (fixtures, masks, debug frames).

use crate::image::Rgb;
use anyhow::{Context, Result, bail};
use std::{fs::File, io::BufWriter, path::Path};

/// Decode an 8-bit PNG as RGB (grey and alpha are converted).
pub fn read_rgb(path: &Path) -> Result<Rgb> {
    let (w, h, ch, data) = read_raw(path)?;
    let data = match ch {
        3 => data,
        4 => data
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect(),
        1 => data.iter().flat_map(|&v| [v, v, v]).collect(),
        2 => data
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[0], p[0]])
            .collect(),
        _ => bail!("{}: unsupported channel count {ch}", path.display()),
    };
    Rgb::new(w, h, data)
}

/// Decode an 8-bit PNG as one channel (the first one): masks.
pub fn read_gray(path: &Path) -> Result<(usize, usize, Vec<u8>)> {
    let (w, h, ch, data) = read_raw(path)?;
    Ok((w, h, data.chunks_exact(ch).map(|p| p[0]).collect()))
}

fn read_raw(path: &Path) -> Result<(usize, usize, usize, Vec<u8>)> {
    let f = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let mut dec = png::Decoder::new(std::io::BufReader::new(f));
    dec.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = dec
        .read_info()
        .with_context(|| format!("reading {}", path.display()))?;
    let mut buf = vec![0; reader.output_buffer_size().context("png too large")?];
    let info = reader
        .next_frame(&mut buf)
        .with_context(|| format!("decoding {}", path.display()))?;
    let ch = info.color_type.samples();
    buf.truncate(info.buffer_size());
    Ok((info.width as usize, info.height as usize, ch, buf))
}

pub fn write_rgb(path: &Path, img: &Rgb) -> Result<()> {
    write(path, img.width, img.height, png::ColorType::Rgb, &img.data)
}

pub fn write_gray(path: &Path, w: usize, h: usize, data: &[u8]) -> Result<()> {
    write(path, w, h, png::ColorType::Grayscale, data)
}

fn write(path: &Path, w: usize, h: usize, ct: png::ColorType, data: &[u8]) -> Result<()> {
    let f = File::create(path).with_context(|| format!("creating {}", path.display()))?;
    let mut enc = png::Encoder::new(BufWriter::new(f), w as u32, h as u32);
    enc.set_color(ct);
    enc.set_depth(png::BitDepth::Eight);
    let mut wr = enc
        .write_header()
        .with_context(|| format!("writing {}", path.display()))?;
    wr.write_image_data(data)
        .with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}
