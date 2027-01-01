//! The text of a PDF. It is read by a second process of this program with little memory and time, because the files come
//! from strangers: one that hangs, blows up or overflows the stack costs one message and not the scan.

mod content;

use crate::process;
use anyhow::Result;
use content::{Operand, Operators};
use lopdf::{Dictionary, Document, Encoding, LoadOptions, Object, ObjectId, Stream};
use std::{
    collections::{BTreeMap, HashMap},
    io::{Read, Write},
    path::PathBuf,
    process::Command,
    sync::OnceLock,
    time::Duration,
};

const PAGES: usize = 5;
const SECONDS: u64 = 20;
const MEMORY: u64 = 1 << 30;
const STREAM: usize = 64 << 20;
const LONGEST: usize = 1 << 20;
pub const BROKEN: &str = "the attached PDF is broken";
pub const LOCKED: &str = "the attached PDF needs a password";

/// The text of the first pages, or why the file cannot be read.
pub fn text(data: &[u8]) -> Result<String, &'static str> {
    if memchr::memmem::find(&data[..data.len().min(1024)], b"%PDF-").is_none() {
        return Err(BROKEN);
    }
    apart(data).unwrap_or(Err(BROKEN))
}

/// This program. Tests run inside another one and name it here.
pub static PROGRAM: OnceLock<PathBuf> = OnceLock::new();

fn apart(data: &[u8]) -> Result<Result<String, &'static str>> {
    let program = match PROGRAM.get() {
        Some(program) => program.clone(),
        None => std::env::current_exe()?,
    };
    let limit = Duration::from_secs(SECONDS);
    let done = process::run(Command::new(program).arg("read-pdf").env_clear(), data, limit)?;
    Ok(match done.code {
        Some(0) => Ok(String::from_utf8(done.out)?),
        Some(3) => Err(LOCKED),
        Some(4) => Err("the attached PDF has no pages"),
        _ => Err(BROKEN),
    })
}

/// The other side of [`text`]: a PDF on standard input, its text on standard output.
pub fn child() -> ! {
    #[cfg(target_os = "linux")]
    let _ = rustix::process::setrlimit(
        rustix::process::Resource::As,
        rustix::process::Rlimit {
            current: Some(MEMORY),
            maximum: Some(MEMORY),
        },
    );
    std::panic::set_hook(Box::new(|_| {}));
    let mut data = Vec::new();
    let code = match std::io::stdin().read_to_end(&mut data).map(|_| read(&data)) {
        Ok(Ok(text)) => std::io::stdout().write_all(text.as_bytes()).map_or(2, |()| 0),
        Ok(Err(code)) => code,
        Err(_) => 2,
    };
    std::process::exit(code)
}

fn read(data: &[u8]) -> Result<String, i32> {
    let options = LoadOptions {
        max_decompressed_size: Some(STREAM),
        ..LoadOptions::default()
    };
    let document = Document::load_mem_with_options(data, options).map_err(|_| 2)?;
    if document.is_encrypted() {
        return Err(3);
    }
    let pages: Vec<ObjectId> = document.page_iter().take(PAGES).collect();
    if pages.is_empty() {
        return Err(4);
    }
    let mut writer = Writer {
        document: &document,
        out: String::new(),
        pen: None,
        depth: 0,
    };
    for page in pages {
        let Ok(content) = document.get_page_content_with_limit(page, STREAM) else {
            continue;
        };
        let fonts = document.get_page_fonts(page).unwrap_or_default();
        let (own, inherited) = document.get_page_resources(page).unwrap_or_default();
        let mut resources: Vec<&Dictionary> = own.into_iter().collect();
        resources.extend(inherited.iter().filter_map(|id| document.get_dictionary(*id).ok()));
        writer.draw(&content, &fonts, &resources, UNIT);
        writer.line();
    }
    // What could be rebuilt of a file that was cut off is not the whole of it.
    if document.xref_recovery.is_some() && writer.out.trim().is_empty() {
        return Err(2);
    }
    writer.out.truncate(floor(&writer.out, LONGEST));
    Ok(writer.out.replace('\u{a0}', " "))
}

fn floor(text: &str, mut at: usize) -> usize {
    at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

type Matrix = [f64; 6];
const UNIT: Matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

fn times(a: Matrix, b: Matrix) -> Matrix {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

fn figure(object: &Object) -> f64 {
    object.as_float_f64().unwrap_or(0.0)
}

fn matrix(objects: &[Object]) -> Matrix {
    std::array::from_fn(|n| objects.get(n).map_or(UNIT[n], figure))
}

fn placed(operands: &[Operand]) -> Matrix {
    std::array::from_fn(|n| operands.get(n).map_or(UNIT[n], Operand::number))
}

/// The letters a font names for its codes.
#[derive(Default)]
struct Letters(HashMap<u32, String>);

fn code(bytes: &[u8]) -> u32 {
    bytes.iter().fold(0, |code, &byte| code << 8 | u32::from(byte))
}

impl Letters {
    fn read(table: &[u8]) -> Self {
        let mut letters = HashMap::new();
        let utf16 = |bytes: &[u8]| encoding_rs::UTF_16BE.decode_without_bom_handling(bytes).0.into_owned();
        for (operator, operands) in Operators::new(table) {
            if operator == b"endbfchar" {
                for pair in operands.chunks(2) {
                    if let [Operand::Text(from), Operand::Text(to)] = pair {
                        letters.insert(code(from), utf16(to));
                    }
                }
            } else if operator == b"endbfrange" {
                for range in operands.chunks(3) {
                    let [Operand::Text(from), Operand::Text(until), to] = range else {
                        continue;
                    };
                    let codes = code(from)..=code(until).min(code(from).saturating_add(0xffff));
                    match to {
                        Operand::List(each) => {
                            let texts = each.iter().map(|one| match one {
                                Operand::Text(to) => utf16(to),
                                _ => String::new(),
                            });
                            letters.extend(codes.zip(texts));
                        }
                        Operand::Text(to) if to.len() > 1 => {
                            let (start, last) = to.split_at(to.len() - 2);
                            for (step, one) in codes.enumerate() {
                                let end = (code(last) + step as u32) as u16;
                                letters.insert(one, utf16(&[start, &end.to_be_bytes()].concat()));
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
        Self(letters)
    }
}

struct Font<'a> {
    encoding: Option<Encoding<'a>>,
    letters: Letters,
    widths: BTreeMap<u32, f64>,
    usual: f64,
    wide: bool,
}

impl<'a> Font<'a> {
    fn new(document: &'a Document, font: &'a Dictionary) -> Self {
        let get = |dictionary: &'a Dictionary, key: &[u8]| dictionary.get_deref(key, document).ok();
        let name = get(font, b"Subtype")
            .and_then(|name| name.as_name().ok())
            .unwrap_or_default();
        let wide = name == b"Type0";
        let scale = if name == b"Type3" {
            get(font, b"FontMatrix")
                .and_then(|m| m.as_array().ok())
                .map_or(0.001, |m| matrix(m)[0].abs())
        } else {
            0.001
        };
        let mut widths = BTreeMap::new();
        let mut usual = 0.5;
        if wide {
            let inner = get(font, b"DescendantFonts")
                .and_then(|fonts| fonts.as_array().ok()?.first())
                .and_then(|font| document.dereference(font).ok()?.1.as_dict().ok());
            usual = inner.and_then(|inner| get(inner, b"DW")).map_or(1000.0, figure) * scale;
            let list = inner.and_then(|inner| get(inner, b"W")?.as_array().ok());
            let mut list = list.into_iter().flatten();
            while let (Some(first), Some(next)) = (list.next(), list.next()) {
                let first = figure(first) as u32;
                match document.dereference(next).map(|(_, object)| object) {
                    Ok(Object::Array(each)) => {
                        widths.extend((first..).zip(each.iter().map(|width| figure(width) * scale)));
                    }
                    Ok(until) => {
                        let width = list.next().map_or(0.0, figure) * scale;
                        let until = (figure(until) as u32).min(first.saturating_add(0xffff));
                        widths.extend((first..=until).map(|code| (code, width)));
                    }
                    Err(_) => break,
                }
            }
        } else if let Some(list) = get(font, b"Widths").and_then(|list| list.as_array().ok()) {
            let first = get(font, b"FirstChar").map_or(0.0, figure) as u32;
            let each = list.iter().map(|width| {
                let width = document.dereference(width).map_or(width, |(_, width)| width);
                figure(width) * scale
            });
            widths = (first..).zip(each).collect();
        }
        let table = get(font, b"ToUnicode").and_then(|table| plain(table.as_stream().ok()?));
        Self {
            letters: table.map(|table| Letters::read(&table)).unwrap_or_default(),
            encoding: font.get_font_encoding_with_limit(document, STREAM).ok(),
            widths,
            usual,
            wide,
        }
    }

    fn read(&self, text: &[u8]) -> String {
        if self.letters.0.is_empty() {
            return self.named(text);
        }
        text.chunks(if self.wide { 2 } else { 1 })
            .map(|one| match self.letters.0.get(&code(one)) {
                Some(letter) => letter.clone(),
                None if self.wide => "\u{fffd}".into(),
                None => self.named(one),
            })
            .collect()
    }

    /// The text by the name of the encoding, for fonts without a table.
    fn named(&self, text: &[u8]) -> String {
        let known = self
            .encoding
            .as_ref()
            .and_then(|encoding| encoding.bytes_to_string(text).ok());
        // Encodings for one byte have the same letters and figures.
        known.unwrap_or_else(|| {
            if self.wide {
                String::new()
            } else {
                encoding_rs::WINDOWS_1252
                    .decode_without_bom_handling(text)
                    .0
                    .into_owned()
            }
        })
    }

    fn width(&self, text: &[u8], letter: f64, word: f64) -> f64 {
        let code = |code: u32| self.widths.get(&code).copied().unwrap_or(self.usual) + letter;
        if self.wide {
            text.chunks(2)
                .map(|pair| code(pair.iter().fold(0, |code, &byte| code << 8 | byte as u32)))
                .sum()
        } else {
            text.iter()
                .map(|&byte| code(byte as u32) + if byte == b' ' { word } else { 0.0 })
                .sum()
        }
    }
}

/// The content of a stream without its compression.
fn plain(stream: &Stream) -> Option<Vec<u8>> {
    if stream.is_compressed() {
        stream.decompressed_content_with_limit(STREAM).ok()
    } else {
        Some(stream.content.clone())
    }
}

struct Writer<'a> {
    document: &'a Document,
    out: String,
    /// Where the last text ended on the page, and how large it was.
    pen: Option<(f64, f64, f64)>,
    depth: usize,
}

impl Writer<'_> {
    fn line(&mut self) {
        if !self.out.is_empty() && !self.out.ends_with('\n') {
            self.out.push('\n');
        }
        self.pen = None;
    }

    fn draw(
        &mut self,
        content: &[u8],
        fonts: &BTreeMap<Vec<u8>, &Dictionary>,
        resources: &[&Dictionary],
        outer: Matrix,
    ) {
        let document = self.document;
        let mut made: BTreeMap<Vec<u8>, Font> = BTreeMap::new();
        let mut stack = Vec::new();
        let mut page = outer;
        let (mut text, mut start) = (UNIT, UNIT);
        let (mut font, mut size) = (Vec::new(), 1.0);
        let (mut leading, mut letter, mut word, mut stretch, mut rise) = (0.0, 0.0, 0.0, 1.0, 0.0);
        for (operator, operands) in Operators::new(content) {
            if self.out.len() > LONGEST {
                return;
            }
            let first = operands.first().map_or(0.0, Operand::number);
            let second = operands.get(1).map_or(0.0, Operand::number);
            let mut down = |text: &mut Matrix, x: f64, y: f64| {
                start = times([1.0, 0.0, 0.0, 1.0, x, y], start);
                *text = start;
            };
            let mut shown = None;
            match operator {
                b"q" => stack.push((page, font.clone(), size, leading, letter, word, stretch, rise)),
                b"Q" => {
                    if let Some(saved) = stack.pop() {
                        (page, font, size, leading, letter, word, stretch, rise) = saved;
                    }
                }
                b"cm" => page = times(placed(&operands), page),
                b"BT" => (text, start) = (UNIT, UNIT),
                b"Tf" => {
                    font = operands.first().map(|name| name.name().to_vec()).unwrap_or_default();
                    size = second;
                }
                b"TL" => leading = first,
                b"Tc" => letter = first,
                b"Tw" => word = first,
                b"Tz" => stretch = first / 100.0,
                b"Ts" => rise = first,
                b"Td" => down(&mut text, first, second),
                b"TD" => {
                    leading = -second;
                    down(&mut text, first, second);
                }
                b"Tm" => (text, start) = (placed(&operands), placed(&operands)),
                b"T*" => down(&mut text, 0.0, -leading),
                b"Tj" => shown = Some(operands.as_slice()),
                b"TJ" => {
                    shown = match operands.first() {
                        Some(Operand::List(list)) => Some(list),
                        _ => None,
                    }
                }
                b"'" => {
                    down(&mut text, 0.0, -leading);
                    shown = Some(operands.as_slice());
                }
                b"\"" => {
                    (word, letter) = (first, second);
                    down(&mut text, 0.0, -leading);
                    shown = operands.get(2..);
                }
                b"Do" if self.depth < 5 => {
                    let name = operands.first().map(Operand::name).unwrap_or_default();
                    self.form(name, fonts, resources, page);
                }
                _ => {}
            }
            let Some(shown) = shown else { continue };
            let Some(dictionary) = fonts.get(&font) else { continue };
            let font = made
                .entry(font.clone())
                .or_insert_with(|| Font::new(document, dictionary));
            for piece in shown {
                let Operand::Text(codes) = piece else {
                    text = times(
                        [1.0, 0.0, 0.0, 1.0, -piece.number() / 1000.0 * size * stretch, 0.0],
                        text,
                    );
                    continue;
                };
                let words = font.read(codes);
                let here = times([1.0, 0.0, 0.0, 1.0, 0.0, rise], times(text, page));
                let width = font.width(codes, letter / size, word / size) * size * stretch;
                text = times([1.0, 0.0, 0.0, 1.0, width, 0.0], text);
                let after = times(text, page);
                self.put(&words, here, after, size);
            }
        }
    }

    fn put(&mut self, words: &str, here: Matrix, after: Matrix, size: f64) {
        if words.is_empty() {
            return;
        }
        let (x, y) = (here[4], here[5]);
        let height = (size * here[2].hypot(here[3])).abs().max(0.1);
        if let Some((last, line, before)) = self.pen {
            let same = (y - line).abs() < 0.5 * height.max(before);
            let blank = self.out.ends_with([' ', '\n']) || words.starts_with(' ');
            if !same {
                self.out.push('\n');
            } else if !blank && (x - last > 0.15 * height || x < last - height) {
                self.out.push(' ');
            }
        }
        self.out.push_str(words);
        self.pen = Some((after[4], y, height));
    }

    /// A drawing inside the page, which may hold all of its text.
    fn form(&mut self, name: &[u8], fonts: &BTreeMap<Vec<u8>, &Dictionary>, resources: &[&Dictionary], page: Matrix) {
        let document = self.document;
        let found = resources.iter().find_map(|resources| {
            let forms = resources.get_deref(b"XObject", document).ok()?.as_dict().ok()?;
            forms.get_deref(name, document).ok()?.as_stream().ok()
        });
        let Some(stream) = found.filter(|stream| {
            stream
                .dict
                .get_deref(b"Subtype", document)
                .and_then(Object::as_name)
                .ok()
                == Some(b"Form")
        }) else {
            return;
        };
        let Some(content) = plain(stream) else {
            return;
        };
        let own = stream
            .dict
            .get_deref(b"Resources", document)
            .and_then(Object::as_dict)
            .ok();
        let mut fonts = fonts.clone();
        if let Some(named) = own.and_then(|own| own.get_deref(b"Font", document).ok()?.as_dict().ok()) {
            for (name, font) in named.iter() {
                if let Ok((_, Object::Dictionary(font))) = document.dereference(font) {
                    fonts.insert(name.clone(), font);
                }
            }
        }
        let place = stream
            .dict
            .get_deref(b"Matrix", document)
            .and_then(Object::as_array)
            .ok();
        let place = place.map_or(UNIT, |place| matrix(place));
        let resources: Vec<&Dictionary> = own.into_iter().chain(resources.iter().copied()).collect();
        self.depth += 1;
        self.draw(&content, &fonts, &resources, times(place, page));
        self.depth -= 1;
    }
}
