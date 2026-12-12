//! Read and combine FFmpeg's animated WebP outputs.
use anyhow::{Context, Result, ensure};

/// Visit every frame, checking all chunk lengths (including RIFF's even-byte padding).
fn visit_frames(bytes: &[u8], mut visit: impl FnMut(usize)) -> Result<()> {
    ensure!(
        bytes.get(..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "invalid WebP"
    );
    let size = u32::from_le_bytes(bytes[4..8].try_into()?) as usize;
    ensure!(size == bytes.len() - 8, "invalid WebP length");
    let mut offset = 12;
    while offset < bytes.len() {
        let chunk = &bytes[offset..];
        ensure!(chunk.len() >= 8, "truncated WebP chunk header");
        let size = u32::from_le_bytes(chunk[4..8].try_into()?) as usize;
        let padded = (size as u64 + 1) & !1;
        ensure!(padded <= (chunk.len() - 8) as u64, "truncated WebP chunk");
        if &chunk[..4] == b"ANMF" {
            ensure!(size >= 16, "truncated frame");
            visit(offset);
        }
        offset += 8 + padded as usize;
    }
    Ok(())
}

// FFmpeg estimates the last frame delay on variable-rate streams.
pub(super) fn finish_animation(bytes: &mut [u8], duration_ms: i64) -> Result<()> {
    let mut total = 0i64;
    let mut last = None;
    visit_frames(bytes, |offset| {
        let pos = offset + 20;
        let delay = u32::from_le_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], 0]) as i64;
        last = Some((pos, delay));
        total += delay;
    })?;
    let (pos, delay) = last.context("missing animation frames")?;
    let correction = duration_ms - total;
    ensure!(
        correction.abs() <= 250 && (1..=0xff_ffff).contains(&(delay + correction)),
        "incomplete animation ({total} ms)"
    );
    bytes[pos..pos + 3].copy_from_slice(&((delay + correction) as u32).to_le_bytes()[..3]);
    Ok(())
}

/// One second of animation: the chunks before its frames, and its frames.
pub(super) struct Piece {
    header: Vec<u8>,
    frames: Vec<u8>,
}

// Every piece starts on a full opaque frame, so pieces can follow one another.
pub(super) fn split(bytes: &[u8]) -> Result<Piece> {
    let mut first = None;
    visit_frames(bytes, |offset| {
        first.get_or_insert(offset);
    })?;
    let start = first.context("piece is not an animation")?;
    Ok(Piece {
        header: bytes[12..start].to_vec(),
        frames: bytes[start..].to_vec(),
    })
}

pub(super) fn joined_len(pieces: &[Piece]) -> u64 {
    let frames: usize = pieces.iter().map(|p| p.frames.len()).sum();
    (12 + pieces.first().map_or(0, |p| p.header.len()) + frames) as u64
}

pub(super) fn join(pieces: &[Piece]) -> Vec<u8> {
    let len = joined_len(pieces) as usize;
    let mut out = Vec::with_capacity(len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((len - 8) as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&pieces[0].header);
    for piece in pieces {
        out.extend_from_slice(&piece.frames);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pieces_join_into_one_animation() {
        let chunk = |tag: &[u8; 4], body: &[u8]| {
            let mut c = tag.to_vec();
            c.extend_from_slice(&(body.len() as u32).to_le_bytes());
            c.extend_from_slice(body);
            c.extend(std::iter::repeat_n(0, body.len() % 2));
            c
        };
        let file = |frames: &[&[u8]]| {
            let mut body = b"WEBP".to_vec();
            body.extend(chunk(b"VP8X", &[0x02; 10]));
            body.extend(chunk(b"ANIM", &[0; 6]));
            for f in frames {
                body.extend(chunk(b"ANMF", f));
            }
            let mut out = b"RIFF".to_vec();
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend(body);
            out
        };
        let (a, b) = (file(&[&[1; 17], &[2; 20]]), file(&[&[3; 19]]));
        let parts = [split(&a).unwrap(), split(&b).unwrap()];
        let joined = join(&parts);
        assert_eq!(joined, file(&[&[1; 17], &[2; 20], &[3; 19]]));
        assert_eq!(joined_len(&parts), joined.len() as u64);
        assert!(split(&file(&[])).is_err());
        let mut truncated = a.clone();
        truncated.pop();
        assert!(split(&truncated).is_err());
        assert!(finish_animation(&mut truncated, 1000).is_err());
        let mut animation = file(&[&[0; 16]]);
        finish_animation(&mut animation, 100).unwrap();
        finish_animation(&mut animation, 110).unwrap();
    }
}
