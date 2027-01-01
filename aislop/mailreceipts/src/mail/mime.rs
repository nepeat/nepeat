//! The parts of a message in the order of Python's `walk`, because the ledger names an attachment by its place there.

use super::{charset, header, transfer};
use std::borrow::Cow;

/// Messages inside messages. What lies deeper is read as text.
const DEEPEST: usize = 60;

#[derive(Default)]
pub struct Part<'a> {
    headers: Vec<(&'a [u8], Cow<'a, [u8]>)>,
    default: &'static str,
    /// A multipart or an attached message that has parts of its own.
    pub holds_parts: bool,
    body: &'a [u8],
}

#[derive(Clone)]
enum End {
    Boundary(Vec<u8>),
    Blank,
}

struct Reader<'a> {
    data: &'a [u8],
    at: usize,
    ends: Vec<End>,
    parts: Vec<Part<'a>>,
    /// The part that owns the line break before the next boundary.
    last: usize,
}

pub fn parts(data: &[u8]) -> Vec<Part<'_>> {
    let mut reader = Reader {
        data,
        at: 0,
        ends: Vec::new(),
        parts: Vec::new(),
        last: 0,
    };
    reader.message("text/plain", 0);
    reader.parts
}

fn line_end(data: &[u8]) -> usize {
    match memchr::memchr2(b'\n', b'\r', data) {
        None => data.len(),
        Some(at) if data[at] == b'\r' && data.get(at + 1) == Some(&b'\n') => at + 2,
        Some(at) => at + 1,
    }
}

fn is_break(text: &[u8]) -> bool {
    matches!(text, b"\n" | b"\r\n" | b"\r")
}

/// Whether a line is this boundary, and whether it is the closing one.
fn boundary(line: &[u8], separator: &[u8]) -> Option<bool> {
    let rest = line.strip_prefix(separator)?;
    let (rest, closing) = rest.strip_prefix(b"--").map_or((rest, false), |rest| (rest, true));
    let rest = unblank(rest);
    (rest.is_empty() || is_break(rest)).then_some(closing)
}

fn unblank(text: &[u8]) -> &[u8] {
    let blank = text.iter().take_while(|byte| matches!(byte, b' ' | b'\t')).count();
    &text[blank..]
}

fn is_header(line: &[u8]) -> bool {
    line.starts_with(b"From ")
        || matches!(line.first(), Some(b' ' | b'\t'))
        || line
            .iter()
            .find(|&&byte| byte == b':' || !(33..127).contains(&byte))
            .is_some_and(|&byte| byte == b':')
}

impl<'a> Reader<'a> {
    fn peek(&self) -> Option<&'a [u8]> {
        let rest = &self.data[self.at..];
        if rest.is_empty() {
            return None;
        }
        let line = &rest[..line_end(rest)];
        let ends = self.ends.iter().any(|end| match end {
            End::Boundary(separator) => boundary(line, separator).is_some(),
            End::Blank => is_break(line),
        });
        (!ends).then_some(line)
    }

    fn next(&mut self) -> Option<&'a [u8]> {
        let line = self.peek()?;
        self.at += line.len();
        Some(line)
    }

    /// Everything up to the next end, without looking at lines that cannot be one.
    fn rest(&mut self) -> &'a [u8] {
        let start = self.at;
        if self.ends.is_empty() {
            self.at = self.data.len();
        } else if self.ends.iter().any(|end| matches!(end, End::Blank)) {
            while self.next().is_some() {}
        } else if self.peek().is_some() {
            let rest = &self.data[start..];
            self.at = memchr::memmem::find_iter(rest, b"--")
                .map(|at| start + at)
                .filter(|&at| at == start || matches!(self.data[at - 1], b'\n' | b'\r'))
                .find(|&at| {
                    self.at = at;
                    self.peek().is_none()
                })
                .unwrap_or(self.data.len());
        }
        &self.data[start..self.at]
    }

    fn message(&mut self, default: &'static str, depth: usize) -> usize {
        let index = self.parts.len();
        self.parts.push(Part {
            default,
            ..Part::default()
        });
        self.last = index;
        self.headers(index);
        let kind = self.parts[index].kind();
        let main = kind.split('/').next().unwrap_or("");
        if depth < DEEPEST && kind == "message/delivery-status" {
            self.parts[index].holds_parts = true;
            loop {
                self.ends.push(End::Blank);
                self.message("text/plain", depth + 1);
                self.ends.pop();
                self.next();
                if self.peek().is_none() {
                    break;
                }
            }
        } else if depth < DEEPEST && main == "message" {
            self.parts[index].holds_parts = true;
            self.message("text/plain", depth + 1);
        } else if depth < DEEPEST && main == "multipart" {
            self.multipart(index, &kind, depth);
        } else {
            self.parts[index].body = self.rest();
        }
        index
    }

    fn headers(&mut self, index: usize) {
        let mut headers: Vec<(&'a [u8], Cow<'a, [u8]>)> = Vec::new();
        let mut open = false;
        let mut first = true;
        while let Some(line) = self.peek() {
            if !is_header(line) {
                if is_break(line) {
                    self.at += line.len();
                }
                break;
            }
            self.at += line.len();
            if matches!(line[0], b' ' | b'\t') {
                if open && let Some((_, value)) = headers.last_mut() {
                    value.to_mut().extend_from_slice(line);
                }
            } else if line.starts_with(b"From ") {
                open = false;
                if !first && self.peek().is_none_or(|next| !is_header(next)) {
                    // The first line of a body that came without its blank line.
                    self.at -= line.len();
                    break;
                }
            } else {
                let colon = memchr::memchr(b':', line).unwrap_or(0);
                open = colon > 0;
                if open {
                    headers.push((&line[..colon], line[colon + 1..].into()));
                }
            }
            first = false;
        }
        self.parts[index].headers = headers;
    }

    /// A multipart that forgot to name its boundary still has one: the first line with two dashes that comes back closed.
    fn guess_boundary(&self) -> Option<String> {
        let rest = &self.data[self.at..];
        let lines = rest.split(|&byte| byte == b'\n').map(<[u8]>::trim_ascii_end);
        let mut dashed = lines.filter(|line| line.len() > 2 && line.starts_with(b"--"));
        let first = dashed.next()?;
        let closing = [first, b"--"].concat();
        dashed
            .any(|line| line == closing)
            .then(|| super::charset::guess(&first[2..]))
    }

    fn multipart(&mut self, index: usize, kind: &str, depth: usize) {
        let start = self.at;
        let named = self.parts[index].parameter("content-type", "boundary");
        let Some(name) = named.or_else(|| self.guess_boundary()) else {
            self.parts[index].body = self.rest();
            return;
        };
        let separator = format!("--{}", name.trim_end()).into_bytes();
        let inner = if kind == "multipart/digest" {
            "message/rfc822"
        } else {
            "text/plain"
        };
        let mut started = false;
        while let Some(line) = self.next() {
            let Some(closing) = boundary(line, &separator) else {
                continue;
            };
            if closing {
                if started {
                    self.rest();
                    return;
                }
                break;
            }
            started = true;
            self.parts[index].holds_parts = true;
            while self.peek().is_some_and(|line| boundary(line, &separator).is_some()) {
                self.next();
            }
            self.ends.push(End::Boundary(separator.clone()));
            self.message(inner, depth + 1);
            self.ends.pop();
            // The line break before a boundary belongs to the boundary.
            let last = &mut self.parts[self.last];
            if !last.kind().starts_with("multipart/") {
                let body = last.body;
                last.body = body
                    .strip_suffix(b"\r\n")
                    .or(body.strip_suffix(b"\n"))
                    .or(body.strip_suffix(b"\r"))
                    .unwrap_or(body);
            }
            self.last = index;
        }
        if !started {
            self.rest();
            self.parts[index].body = &self.data[start..self.at];
        }
    }
}

impl Part<'_> {
    /// The first header of this name, as it came.
    pub fn raw(&self, name: &str) -> Option<&[u8]> {
        let (_, value) = self
            .headers
            .iter()
            .find(|(one, _)| one.eq_ignore_ascii_case(name.as_bytes()))?;
        let blank = value.iter().take_while(|byte| b" \t\r\n".contains(byte)).count();
        let value = &value[blank..];
        let end = value
            .iter()
            .rposition(|byte| !b"\r\n".contains(byte))
            .map_or(0, |at| at + 1);
        Some(&value[..end])
    }

    pub fn text(&self, name: &str) -> String {
        self.raw(name).map(header::readable).unwrap_or_default()
    }

    pub fn exact(&self, name: &str) -> String {
        self.raw(name).map(header::exact).unwrap_or_default()
    }

    pub fn kind(&self) -> String {
        let Some(value) = self.raw("content-type") else {
            return self.default.into();
        };
        let value = header::ascii(value);
        let kind = value.split(';').next().unwrap_or("").trim().to_lowercase();
        if kind.matches('/').count() == 1 {
            kind
        } else {
            "text/plain".into()
        }
    }

    pub fn disposition(&self) -> String {
        let value = self.raw("content-disposition").map(header::ascii).unwrap_or_default();
        value.split(';').next().unwrap_or("").trim().to_lowercase()
    }

    pub fn name(&self) -> String {
        let name = self
            .parameter("content-disposition", "filename")
            .or_else(|| self.parameter("content-type", "name"))
            .unwrap_or_default();
        header::readable(name.as_bytes())
    }

    pub fn charset(&self) -> Option<String> {
        self.parameter("content-type", "charset")
            .map(|name| name.trim().to_lowercase())
            .filter(|name| name.is_ascii() && !name.is_empty())
    }

    pub fn content(&self) -> Cow<'_, [u8]> {
        transfer::decode(self.body, &self.exact("content-transfer-encoding").to_lowercase())
    }

    /// A parameter of a header, also when it is split into pieces or has a charset of its own (RFC 2231).
    fn parameter(&self, header: &str, wanted: &str) -> Option<String> {
        let value = charset::guess(self.raw(header)?);
        let mut pieces: Vec<(u32, String, bool)> = Vec::new();
        for piece in parameters(&value) {
            let (name, value) = piece.split_once('=').unwrap_or((piece, ""));
            let name = name.trim().to_lowercase();
            let value = unquote(value.trim());
            if name == wanted {
                return Some(value);
            }
            let Some(rest) = name.strip_prefix(wanted).and_then(|rest| rest.strip_prefix('*')) else {
                continue;
            };
            let coded = rest.is_empty() || rest.ends_with('*');
            if let Ok(number) = rest
                .trim_end_matches('*')
                .parse()
                .or(if rest.is_empty() { Ok(0) } else { Err(()) })
            {
                pieces.push((number, value, coded));
            }
        }
        pieces.sort_by_key(|(number, ..)| *number);
        let extended = pieces.iter().any(|(.., coded)| *coded);
        let mut bytes = Vec::new();
        for (_, value, coded) in &pieces {
            if *coded {
                bytes.extend(percent_encoding::percent_decode_str(value));
            } else {
                bytes.extend(value.bytes());
            }
        }
        if pieces.is_empty() {
            return None;
        }
        let mut split = bytes.splitn(3, |&byte| byte == b'\'');
        match (split.next(), split.next(), split.next()) {
            (Some(charset), Some(_), Some(text)) if extended => {
                Some(charset::decode(text, std::str::from_utf8(charset).ok()))
            }
            _ => Some(charset::guess(&bytes)),
        }
    }
}

/// The pieces of a header between semicolons that are not quoted, without the value itself.
fn parameters(value: &str) -> impl Iterator<Item = &str> {
    let mut quoted = false;
    let mut escaped = false;
    value
        .split(move |c| {
            if escaped {
                escaped = false;
                return false;
            }
            match c {
                '\\' if quoted => escaped = true,
                '"' => quoted = !quoted,
                ';' => return !quoted,
                _ => {}
            }
            false
        })
        .skip(1)
}

fn unquote(value: &str) -> String {
    if value.len() > 1 {
        if let Some(inner) = value.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')) {
            return inner.replace("\\\\", "\\").replace("\\\"", "\"");
        }
        if let Some(inner) = value.strip_prefix('<').and_then(|rest| rest.strip_suffix('>')) {
            return inner.into();
        }
    }
    value.into()
}
