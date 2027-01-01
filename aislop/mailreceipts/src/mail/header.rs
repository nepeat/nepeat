//! Header values, addresses and dates as Python's `email` package reads them. The key of a message is made from them,
//! and ledgers hold verdicts and filed papers under these keys, so their quirks are kept on purpose. What people see and
//! the rules judge comes from [`readable`] and [`address`], which do better on broken mail.

use super::charset;
use chrono::{FixedOffset, NaiveDate, TimeZone};
use regex::Regex;
use std::sync::LazyLock;

static ENCODED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"=\?([^?]*?)\?([qQbB])\?(.*?)\?=").unwrap());

fn space(c: char) -> bool {
    c.is_whitespace() || ('\x1c'..='\x1f').contains(&c)
}

pub fn squeeze(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for word in text.split(space).filter(|word| !word.is_empty()) {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// Python shows each byte above 127 as unknown.
pub fn ascii(raw: &[u8]) -> String {
    raw.iter()
        .map(|&b| if b.is_ascii() { b as char } else { '\u{fffd}' })
        .collect()
}

/// A decoded word: its bytes and the charset it names.
type Word = (Vec<u8>, Option<String>);

fn words(value: &str) -> Option<Vec<Word>> {
    let mut found: Vec<(&str, Option<(String, bool)>)> = Vec::new();
    for line in value.split([
        '\n', '\r', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\u{85}', '\u{2028}', '\u{2029}',
    ]) {
        let mut at = 0;
        for word in ENCODED.captures_iter(line) {
            let whole = word.get(0).unwrap();
            let before = &line[at..whole.start()];
            let before = if at == 0 {
                before.trim_start_matches(space)
            } else {
                before
            };
            if !before.is_empty() {
                found.push((before, None));
            }
            found.push((
                word.get(3).unwrap().as_str(),
                Some((word[1].to_lowercase(), word[2].eq_ignore_ascii_case("b"))),
            ));
            at = whole.end();
        }
        let rest = if at == 0 {
            line.trim_start_matches(space)
        } else {
            &line[at..]
        };
        if !rest.is_empty() {
            found.push((rest, None));
        }
    }
    // White space between two encoded words does not count.
    let blank: Vec<usize> = (2..found.len())
        .filter(|&n| found[n].1.is_some() && found[n - 2].1.is_some() && found[n - 1].0.chars().all(space))
        .map(|n| n - 1)
        .collect();
    let mut joined: Vec<Word> = Vec::new();
    for (index, (text, how)) in found.into_iter().enumerate() {
        if blank.contains(&index) {
            continue;
        }
        let (bytes, charset) = match how {
            None => (escaped(text), None),
            Some((charset, true)) => (base64_word(text)?, Some(charset)),
            Some((charset, false)) => (quoted_word(text), Some(charset)),
        };
        match joined.last_mut() {
            Some((last, same)) if *same == charset => {
                if charset.is_none() {
                    last.push(b' ');
                }
                last.extend(bytes);
            }
            _ => joined.push((bytes, charset)),
        }
    }
    Some(joined)
}

/// Python's raw-unicode-escape.
fn escaped(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for c in text.chars() {
        match c as u32 {
            n @ 0..=0xff => out.push(n as u8),
            n @ 0x100..=0xffff => out.extend(format!("\\u{n:04x}").bytes()),
            n => out.extend(format!("\\U{n:08x}").bytes()),
        }
    }
    out
}

fn quoted_word(text: &str) -> Vec<u8> {
    let bytes = escaped(text);
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'_' => out.push(b' '),
            b'=' if let Some(byte) = super::transfer::hex(&bytes[at + 1..]) => {
                out.push(byte);
                at += 2;
            }
            byte => out.push(byte),
        }
        at += 1;
    }
    out
}

fn base64_word(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() {
        return None;
    }
    let padding = (4 - text.len() % 4) % 4;
    let (bytes, whole) = super::transfer::base64(text.bytes().chain(std::iter::repeat_n(b'=', padding)), true);
    whole.then_some(bytes)
}

/// The value as the Python version stored it.
pub fn exact(raw: &[u8]) -> String {
    let value = ascii(raw);
    let decoded = if ENCODED.is_match(&value) {
        words(&value).and_then(|words| {
            words
                .iter()
                .map(|(bytes, charset)| charset::python(bytes, charset.as_deref().unwrap_or("utf-8")))
                .collect::<Option<String>>()
        })
    } else {
        None
    };
    squeeze(&decoded.unwrap_or(value))
}

/// The value for people: bytes without a charset, unknown charsets and split characters are read as well as possible.
pub fn readable(raw: &[u8]) -> String {
    let value = if raw.is_ascii() {
        ascii(raw)
    } else {
        charset::guess(raw)
    };
    if !ENCODED.is_match(&value) {
        return squeeze(&value);
    }
    let Some(words) = words(&value) else {
        return squeeze(&value);
    };
    let decoded: String = words
        .iter()
        .map(|(bytes, charset)| match charset {
            Some(charset) => charset::decode(bytes, Some(charset)),
            None => unescaped(bytes),
        })
        .collect();
    squeeze(&decoded)
}

/// Undoes [`escaped`] for text that stood beside encoded words.
fn unescaped(bytes: &[u8]) -> String {
    static ESCAPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\\u([0-9a-f]{4})|\\U([0-9a-f]{8})").unwrap());
    let text: String = bytes.iter().map(|&b| b as char).collect();
    ESCAPE
        .replace_all(&text, |found: &regex::Captures| {
            let code = found.get(1).or(found.get(2)).unwrap().as_str();
            u32::from_str_radix(code, 16)
                .ok()
                .and_then(char::from_u32)
                .unwrap_or('\u{fffd}')
                .to_string()
        })
        .into_owned()
}

/// Name and address as Python's strict `parseaddr` gives them, or two empty strings for anything odd.
pub fn exact_address(value: &str) -> (String, String) {
    if !balanced(value) {
        // Python parses the text "('', '')" instead and finds two addresses.
        return Default::default();
    }
    let mut parser = Addresses::new(value);
    let mut all = Vec::new();
    while parser.at < parser.field.len() {
        let some = parser.address();
        if some.is_empty() {
            all.push(Default::default());
        } else {
            all.extend(some);
        }
    }
    match all.as_slice() {
        [(name, address)] if !address.contains('[') => (name.clone(), address.clone()),
        _ => Default::default(),
    }
}

/// Name and address also when a comma or a bracket in the name is not quoted.
pub fn address(value: &str) -> (String, String) {
    static ADDRESS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"[^\s<>()\[\]:;,"'@]+@[^\s<>()\[\]:;,"'@]+"#).unwrap());
    let (name, address) = exact_address(value);
    if address.contains('@') {
        return (name, address);
    }
    let Some(found) = ADDRESS.find_iter(value).last() else {
        return if address.is_empty() {
            (squeeze(value), address)
        } else {
            (name, address)
        };
    };
    let name = value[..found.start()].trim_matches(|c: char| space(c) || "<>\"'(),;:".contains(c));
    (squeeze(&name.replace('"', "")), found.as_str().to_owned())
}

/// Whether the brackets outside quoted names match. A quote that never ends quotes nothing.
fn balanced(value: &str) -> bool {
    let mut kept: Vec<char> = Vec::new();
    let mut quote = None;
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        match c {
            '\\' => {
                chars.next();
            }
            '"' if quote.is_some() => kept.truncate(quote.take().unwrap()),
            '"' => quote = Some(kept.len()),
            '(' | ')' => kept.push(c),
            _ => {}
        }
    }
    let mut open = 0;
    for c in kept {
        open += if c == '(' { 1 } else { -1 };
        if open < 0 {
            return false;
        }
    }
    open == 0
}

/// Python's `_AddressList`, by Ben Escoto.
struct Addresses {
    field: Vec<char>,
    at: usize,
    comments: Vec<String>,
    depth: usize,
}

const ENDS: &str = "()<>@,:;.\"[] \t\r\n";

impl Addresses {
    fn new(value: &str) -> Self {
        Self {
            field: value.chars().collect(),
            at: 0,
            comments: Vec::new(),
            depth: 0,
        }
    }

    fn here(&self) -> Option<char> {
        self.field.get(self.at).copied()
    }

    fn gap(&mut self) -> String {
        let mut gap = String::new();
        while let Some(c) = self.here() {
            match c {
                ' ' | '\t' => gap.push(c),
                '\r' | '\n' => {}
                '(' => {
                    let comment = self.delimited(")\r", true);
                    self.comments.push(comment);
                    continue;
                }
                _ => break,
            }
            self.at += 1;
        }
        gap
    }

    fn address(&mut self) -> Vec<(String, String)> {
        self.comments.clear();
        self.gap();
        let start = self.at;
        let phrases = self.phrases();
        self.gap();
        let mut found = Vec::new();
        match self.here() {
            None => {
                if let Some(first) = phrases.first() {
                    found.push((self.comments.join(" "), first.clone()));
                }
            }
            Some('.' | '@') => {
                self.at = start;
                let address = self.spec();
                found.push((self.comments.join(" "), address));
            }
            Some(':') => {
                self.at += 1;
                self.depth += 1;
                while self.at < self.field.len() && self.depth < 20 {
                    self.gap();
                    if self.here() == Some(';') {
                        self.at += 1;
                        break;
                    }
                    found.extend(self.address());
                }
                self.depth -= 1;
            }
            Some('<') => {
                let address = self.route();
                let mut name = phrases.join(" ");
                if !self.comments.is_empty() {
                    name = format!("{name} ({})", self.comments.join(" "));
                }
                found.push((name, address));
            }
            Some(c) => {
                if let Some(first) = phrases.first() {
                    found.push((self.comments.join(" "), first.clone()));
                } else if "()<>@,:;.\"[]".contains(c) {
                    self.at += 1;
                }
            }
        }
        self.gap();
        if self.here() == Some(',') {
            self.at += 1;
        }
        found
    }

    fn route(&mut self) -> String {
        let mut expected = false;
        self.at += 1;
        self.gap();
        while let Some(c) = self.here() {
            if expected {
                self.domain();
                expected = false;
            } else {
                match c {
                    '>' => {
                        self.at += 1;
                        break;
                    }
                    '@' => {
                        self.at += 1;
                        expected = true;
                    }
                    ':' => self.at += 1,
                    _ => {
                        let address = self.spec();
                        self.at += 1;
                        return address;
                    }
                }
            }
            self.gap();
        }
        String::new()
    }

    fn spec(&mut self) -> String {
        let mut parts: Vec<String> = Vec::new();
        self.gap();
        while let Some(c) = self.here() {
            let mut keep = true;
            let blank = parts.last().is_some_and(|last| last.chars().all(space));
            if c == '.' {
                if blank {
                    parts.pop();
                }
                parts.push(".".into());
                self.at += 1;
                keep = false;
            } else if c == '"' {
                let quoted = self.delimited("\"\r", false);
                parts.push(format!("\"{}\"", quoted.replace('\\', "\\\\").replace('"', "\\\"")));
            } else if ENDS.contains(c) {
                if blank {
                    parts.pop();
                }
                break;
            } else {
                parts.push(self.atom(false));
            }
            let gap = self.gap();
            if keep && !gap.is_empty() {
                parts.push(gap);
            }
        }
        if self.here() != Some('@') {
            return parts.concat();
        }
        self.at += 1;
        self.gap();
        let domain = self.domain();
        if domain.is_empty() {
            return domain;
        }
        format!("{}@{domain}", parts.concat())
    }

    fn domain(&mut self) -> String {
        let mut out = String::new();
        while let Some(c) = self.here() {
            match c {
                ' ' | '\t' => self.at += 1,
                '(' => {
                    let comment = self.delimited(")\r", true);
                    self.comments.push(comment);
                }
                '[' => out += &format!("[{}]", self.delimited("]\r", false)),
                '.' => {
                    self.at += 1;
                    out.push('.');
                }
                '@' => return String::new(),
                c if ENDS.contains(c) => break,
                _ => out += &self.atom(false),
            }
        }
        out
    }

    /// The text up to one of the ends. Comments nest, and a stack keeps a thousand of them from being a problem.
    fn delimited(&mut self, ends: &str, nests: bool) -> String {
        let mut out = String::new();
        let mut depth = 1;
        self.at += 1;
        while let Some(c) = self.here() {
            self.at += 1;
            if ends.contains(c) {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            } else if nests && c == '(' {
                depth += 1;
            } else if c == '\\' {
                if let Some(next) = self.here() {
                    out.push(next);
                    self.at += 1;
                }
            } else {
                out.push(c);
            }
        }
        out
    }

    fn atom(&mut self, dots: bool) -> String {
        let mut out = String::new();
        while let Some(c) = self.here().filter(|&c| !ENDS.contains(c) || dots && c == '.') {
            out.push(c);
            self.at += 1;
        }
        out
    }

    fn phrases(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        while let Some(c) = self.here() {
            match c {
                ' ' | '\t' | '\r' | '\n' => self.at += 1,
                '"' => out.push(self.delimited("\"\r", false)),
                '(' => {
                    let comment = self.delimited(")\r", true);
                    self.comments.push(comment);
                }
                c if c != '.' && ENDS.contains(c) => break,
                _ => out.push(self.atom(true)),
            }
        }
        out
    }
}

const MONTHS: [&str; 24] = [
    "jan",
    "feb",
    "mar",
    "apr",
    "may",
    "jun",
    "jul",
    "aug",
    "sep",
    "oct",
    "nov",
    "dec",
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];
const DAYS: [&str; 7] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/// An ISO date as Python's `parsedate_to_datetime(...).isoformat()` writes it. Without a zone it is UTC.
pub fn date(value: &str) -> Option<String> {
    let mut data: Vec<String> = value.split(space).filter(|s| !s.is_empty()).map(String::from).collect();
    let first = data.first()?;
    if first.ends_with(',') || DAYS.contains(&first.to_lowercase().as_str()) {
        data.remove(0);
    } else if let Some(at) = first.rfind(',') {
        data[0] = first[at + 1..].to_owned();
    }
    if data.len() == 3 {
        let stuff: Vec<String> = data[0].split('-').map(String::from).collect();
        if stuff.len() == 3 {
            data.splice(0..1, stuff);
        }
    }
    if data.len() == 4 {
        let time = data[3].clone();
        match time.find('+').or_else(|| time.find('-')) {
            Some(at) if at > 0 => {
                data[3] = time[..at].to_owned();
                data.push(time[at..].to_owned());
            }
            _ => data.push(String::new()),
        }
    }
    data.truncate(5);
    let [mut day, mut month, mut year, mut time, mut zone]: [String; 5] = data.try_into().ok()?;
    if day.is_empty() || month.is_empty() || year.is_empty() {
        return None;
    }
    let place = |name: &str| MONTHS.iter().position(|month| *month == name.to_lowercase());
    if place(&month).is_none() {
        std::mem::swap(&mut day, &mut month);
    }
    let month = place(&month)? as u32 % 12 + 1;
    let uncomma = |text: &mut String| {
        if text.ends_with(',') {
            text.pop();
        }
    };
    uncomma(&mut day);
    if year.find(':').is_some_and(|at| at > 0) {
        std::mem::swap(&mut year, &mut time);
    }
    uncomma(&mut year);
    if !year.chars().next()?.is_numeric() {
        std::mem::swap(&mut year, &mut zone);
    }
    uncomma(&mut time);
    let split = if time.contains(':') { ':' } else { '.' };
    let time: Vec<&str> = time.split(split).collect();
    let (hour, minute, second) = match time.as_slice() {
        [hour, minute] => (*hour, *minute, "0"),
        [hour, minute, second] => (*hour, *minute, *second),
        _ => return None,
    };
    let mut year: i32 = year.parse().ok()?;
    if (0..100).contains(&year) {
        year += if year > 68 { 1900 } else { 2000 };
    }
    let naive = NaiveDate::from_ymd_opt(year, month, day.parse().ok()?)
        .filter(|_| (1..=9999).contains(&year))?
        .and_hms_opt(hour.parse().ok()?, minute.parse().ok()?, second.parse().ok()?)?;
    let zone = match zone.to_uppercase().as_str() {
        "UT" | "UTC" | "GMT" | "Z" => 0,
        "AST" | "EDT" => -400,
        "ADT" => -300,
        "EST" | "CDT" => -500,
        "CST" | "MDT" => -600,
        "MST" | "PDT" => -700,
        "PST" => -800,
        other => other.parse::<i32>().unwrap_or(0),
    };
    let offset = zone.signum() * ((zone.abs() / 100).checked_mul(3600)? + zone.abs() % 100 * 60);
    let when = FixedOffset::east_opt(offset)?.from_local_datetime(&naive).single()?;
    Some(when.format("%Y-%m-%dT%H:%M:%S%:z").to_string())
}
