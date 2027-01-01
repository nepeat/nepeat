//! The transfer encodings of message bodies, tolerant of what mail programs get wrong.

use std::borrow::Cow;

pub fn hex(bytes: &[u8]) -> Option<u8> {
    let digit = |byte: &u8| (*byte as char).to_digit(16);
    Some((digit(bytes.first()?)? * 16 + digit(bytes.get(1)?)?) as u8)
}

pub fn decode<'a>(body: &'a [u8], encoding: &str) -> Cow<'a, [u8]> {
    // Some senders add a comment or a parameter to the name.
    let encoding = encoding
        .split([';', '(', ' ', '\t'])
        .find(|name| !name.is_empty())
        .unwrap_or("")
        .trim_matches('"');
    match encoding {
        "quoted-printable" => quoted_printable(body).into(),
        "base64" => base64(body.iter().copied(), false).0.into(),
        "x-uuencode" | "uuencode" | "uue" | "x-uue" => uu(body).map_or(body.into(), Cow::from),
        _ => body.into(),
    }
}

pub fn quoted_printable(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(body.len());
    let mut rest = body;
    while let Some(at) = memchr::memchr(b'=', rest) {
        out.extend_from_slice(&rest[..at]);
        rest = &rest[at + 1..];
        match rest.first() {
            Some(b'\n' | b'\r') => {
                let end = memchr::memchr(b'\n', rest).map_or(rest.len(), |end| end + 1);
                rest = &rest[end..];
            }
            Some(b'=') => {
                out.push(b'=');
                rest = &rest[1..];
            }
            // Mail servers sometimes add white space after a soft line break.
            Some(b' ' | b'\t') if soft_break(rest).is_some() => rest = &rest[soft_break(rest).unwrap()..],
            _ => match hex(rest) {
                Some(byte) => {
                    out.push(byte);
                    rest = &rest[2..];
                }
                None if rest.is_empty() => {}
                None => out.push(b'='),
            },
        }
    }
    out.extend_from_slice(rest);
    out
}

fn soft_break(rest: &[u8]) -> Option<usize> {
    let blank = rest.iter().take_while(|byte| matches!(byte, b' ' | b'\t')).count();
    match &rest[blank..] {
        [b'\n', ..] => Some(blank + 1),
        [b'\r', b'\n', ..] => Some(blank + 2),
        _ => None,
    }
}

/// Skips what is not in the alphabet. Padding ends a strict text, while a body may be several texts in a row. Says whether
/// the text was whole.
pub fn base64(text: impl Iterator<Item = u8>, strict: bool) -> (Vec<u8>, bool) {
    let mut out = Vec::with_capacity(text.size_hint().0 / 4 * 3);
    let (mut bits, mut count, mut padding) = (0u32, 0, 0);
    for byte in text {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => {
                padding += 1;
                if count >= 2 && count + padding >= 4 {
                    (bits, count, padding) = (0, 0, 0);
                    if strict {
                        return (out, true);
                    }
                }
                continue;
            }
            _ => continue,
        };
        padding = 0;
        bits = bits << 6 | value as u32;
        count += 1;
        if count > 1 {
            out.push((bits >> (2 * (4 - count))) as u8);
        }
        if count == 4 {
            (bits, count) = (0, 0);
        }
    }
    (out, count == 0)
}

fn uu(body: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut lines = body
        .split(|&byte| byte == b'\n')
        .map(|line| line.strip_suffix(b"\r").unwrap_or(line))
        .skip_while(|line| !line.starts_with(b"begin "));
    lines.next()?;
    for line in lines {
        if line == b"end" {
            return Some(out);
        }
        let Some((&length, data)) = line.split_first() else {
            continue;
        };
        let length = (length.wrapping_sub(32) & 63) as usize;
        let mut made = Vec::with_capacity(length + 2);
        for group in data.chunks(4) {
            let bits = (0..4).fold(0u32, |bits, n| {
                bits << 6 | (group.get(n).copied().unwrap_or(32).wrapping_sub(32) & 63) as u32
            });
            made.extend_from_slice(&bits.to_be_bytes()[1..]);
        }
        made.resize(length, 0);
        out.extend(made);
    }
    None
}
