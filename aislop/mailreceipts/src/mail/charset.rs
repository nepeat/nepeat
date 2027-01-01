//! Bytes to text. [`python`] gives exactly what the Python version got, for keys. [`decode`] and [`guess`] give what the
//! sender most likely meant.

use encoding_rs::{Encoding, ISO_2022_JP, UTF_8, WINDOWS_874, WINDOWS_1252, WINDOWS_1254};
use regex::bytes::Regex;
use std::{borrow::Cow, sync::LazyLock};

/// Labels browsers know and Python does not.
const FOREIGN: &str = " mac koi koi8 ucs-2 x-gbk visual x-sjis gb_2312 dos-874 cn-big5 unicode logical koi8-ru x-cp1250 \
ksc_5601 x-cp1251 iso88591 csgb2312 x-cp1252 iso88592 x-cp1253 iso88593 x-cp1254 iso88594 x-cp1255 iso88595 x-x-big5 \
x-cp1256 iso88596 x-cp1257 iso88597 x-cp1258 iso88598 iso88599 x-euc-jp iso885910 iso885911 iso885913 iso885914 iso885915 \
csunicode gb_2312-80 iso-ir-149 windows-949 csisolatin9 csiso88596e csiso88598e unicodefffe unicodefeff csmacintosh \
csiso88596i csiso88598i x-mac-roman iso-2022-cn replacement iso-8859-6-e iso-8859-6-i sun_eu_greek csksc56011987 \
unicode20utf8 unicode11utf8 ks_c_5601-1989 x-mac-cyrillic x-user-defined iso-10646-ucs-2 x-unicode20utf8 x-mac-ukrainian \
iso-2022-cn-ext unicode-1-1-utf-8 cseucpkdfmtjapanese ";

/// As Python's `bytes.decode(charset, "replace")`, or nothing for a charset Python does not know.
pub fn python(bytes: &[u8], charset: &str) -> Option<String> {
    let label = charset.trim().to_lowercase().replace('_', "-");
    let known = Encoding::for_label(label.as_bytes()).or_else(|| Encoding::for_label(charset.trim().as_bytes()));
    Some(match label.as_str() {
        "utf8" | "utf-8" | "u8" | "utf" | "cp65001" => String::from_utf8_lossy(bytes).into_owned(),
        "ascii" | "us-ascii" | "646" | "ansi-x3.4-1968" | "iso646-us" | "us" | "iso-ir-6" => {
            super::header::ascii(bytes)
        }
        "latin-1" | "latin1" | "latin" | "l1" | "iso-8859-1" | "iso8859-1" | "8859" | "cp819" | "iso-ir-100" => {
            bytes.iter().map(|&byte| byte as char).collect()
        }
        "utf-7" | "utf7" | "u7" | "unicode-1-1-utf-7" => utf7(bytes),
        "utf-16" | "utf16" | "u16" => match bytes {
            [0xfe, 0xff, rest @ ..] => encoding_rs::UTF_16BE.decode_without_bom_handling(rest).0.into_owned(),
            [0xff, 0xfe, rest @ ..] | rest => encoding_rs::UTF_16LE.decode_without_bom_handling(rest).0.into_owned(),
        },
        _ if FOREIGN.contains(&format!(" {} ", charset.trim().to_lowercase())) => return None,
        _ => {
            let encoding = known?;
            let latin = encoding == WINDOWS_1254 && !label.contains("1254")
                || encoding == WINDOWS_874 && !label.contains("874")
                || encoding == WINDOWS_1252 && !label.contains("1252");
            if latin {
                // Python keeps the control characters that browsers read as punctuation.
                let mut text = String::new();
                for part in bytes.chunk_by(|a, b| (0x80..0xa0).contains(a) == (0x80..0xa0).contains(b)) {
                    if (0x80..0xa0).contains(&part[0]) {
                        text.extend(part.iter().map(|&byte| byte as char));
                    } else {
                        text += &encoding.decode_without_bom_handling(part).0;
                    }
                }
                text
            } else {
                let bytes = shifts(bytes, encoding);
                let text = encoding.decode_without_bom_handling(&bytes).0;
                if matches!(
                    label.as_str(),
                    "gb2312" | "csiso58gb231280" | "iso-ir-58" | "gb2312-1980" | "gb2312-80"
                ) {
                    // The older standard names two other characters.
                    text.replace('\u{2014}', "\u{2015}").replace('\u{b7}', "\u{30fb}")
                } else if label.contains("125") || label.contains("874") {
                    text.replace(|c| ('\u{80}'..='\u{9f}').contains(&c), "\u{fffd}")
                } else {
                    text.into_owned()
                }
            }
        }
    })
}

/// Japanese mail switches between character sets. Two switches in a row, as between two words of a header, are harmless,
/// but a browser takes them for an attack.
fn shifts<'a>(bytes: &'a [u8], encoding: &'static Encoding) -> Cow<'a, [u8]> {
    static TWICE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?-u)(?:\x1b[($][@BJI])+(\x1b[($][@BJI])").unwrap());
    if encoding == ISO_2022_JP {
        TWICE.replace_all(bytes, &b"$1"[..])
    } else {
        bytes.into()
    }
}

/// Text in a charset that may be missing, unknown or wrong.
pub fn decode(bytes: &[u8], charset: Option<&str>) -> String {
    let label = charset.unwrap_or("").trim().trim_matches(['"', '\'']).to_lowercase();
    if matches!(label.as_str(), "utf-7" | "unicode-1-1-utf-7") {
        return utf7(bytes);
    }
    match Encoding::for_label(label.as_bytes()).or_else(|| Encoding::for_label(label.replace('_', "-").as_bytes())) {
        // A message that says ASCII or Latin 1 is often UTF-8, and hardly ever the other way round by accident.
        Some(encoding) if encoding == UTF_8 || encoding == WINDOWS_1252 => guess_with(bytes, encoding),
        Some(encoding) if encoding != encoding_rs::REPLACEMENT => {
            encoding.decode(&shifts(bytes, encoding)).0.into_owned()
        }
        _ => guess(bytes),
    }
}

pub fn guess(bytes: &[u8]) -> String {
    guess_with(bytes, WINDOWS_1252)
}

fn guess_with(bytes: &[u8], otherwise: &'static Encoding) -> String {
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) if otherwise == UTF_8 => {
            // A body cut in the middle of a character stays UTF-8. One where little fits is Windows text.
            let text = String::from_utf8_lossy(bytes);
            let broken = text.matches('\u{fffd}').count();
            let fitting = text.chars().filter(|c| !c.is_ascii() && *c != '\u{fffd}').count();
            if broken > fitting {
                WINDOWS_1252.decode_without_bom_handling(bytes).0.into_owned()
            } else {
                text.into_owned()
            }
        }
        Err(_) => otherwise.decode_without_bom_handling(bytes).0.into_owned(),
    }
}

fn utf7(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut rest = bytes;
    while let Some((&byte, after)) = rest.split_first() {
        rest = after;
        if byte != b'+' {
            out.push(if byte.is_ascii() { byte as char } else { '\u{fffd}' });
            continue;
        }
        let end = rest
            .iter()
            .position(|byte| !byte.is_ascii_alphanumeric() && !matches!(byte, b'+' | b'/'))
            .unwrap_or(rest.len());
        if end == 0 {
            out.push('+');
        } else {
            let (data, _) = super::transfer::base64(rest[..end].iter().copied(), false);
            out += &encoding_rs::UTF_16BE
                .decode_without_bom_handling(&data[..data.len() / 2 * 2])
                .0;
        }
        rest = rest[end..].strip_prefix(b"-").unwrap_or(&rest[end..]);
    }
    out
}
