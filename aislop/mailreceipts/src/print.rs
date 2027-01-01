//! Print a receipt from a message to PDF: no network, no scripts, and the same bytes every time.

use crate::{
    mail::{
        Mail,
        page::{Attributes, Tags, walk},
    },
    process,
};
use anyhow::{Context, Result, ensure};
use base64::Engine;
use regex::{Regex, bytes};
use std::{
    borrow::Cow,
    path::PathBuf,
    process::Command,
    sync::{LazyLock, OnceLock},
    time::Duration,
};

const DROP: &[&str] = &[
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "svg",
    "math",
    "template",
    "noscript",
    "audio",
    "video",
    "canvas",
    "title",
    "textarea",
    "select",
    "xmp",
    "noembed",
    "noframes",
    "plaintext",
];
const LOSE: &[&str] = &[
    "html", "head", "body", "meta", "link", "base", "form", "input", "button", "source", "track", "area", "map",
];
const KEEP: &[&str] = &[
    "style",
    "class",
    "id",
    "align",
    "valign",
    "width",
    "height",
    "bgcolor",
    "color",
    "border",
    "cellpadding",
    "cellspacing",
    "colspan",
    "rowspan",
    "dir",
    "size",
    "face",
    "nowrap",
    "start",
    "type",
];
const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
];
const POLICY: &str =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const CHROMES: [&str; 5] = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome",
    "google-chrome-stable",
    "chromium",
];

/// Python's `html.escape`, which the pages printed so far were made with.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out += "&amp;",
            '<' => out += "&lt;",
            '>' => out += "&gt;",
            '"' => out += "&quot;",
            '\'' => out += "&#x27;",
            c => out.push(c),
        }
    }
    out
}

/// Styles without anything that fetches. A backslash could spell such a word in another way.
fn still(style: &str) -> String {
    static FETCHES: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)url\s*\([^)]*\)?|@import[^;]*;?|expression\s*\(|image-set\s*\(").unwrap());
    let style: Cow<str> = if style.contains('\\') {
        style.replace('\\', "").into()
    } else {
        style.into()
    };
    FETCHES.replace_all(&style, "").into_owned()
}

fn simple(tag: &str) -> bool {
    tag.starts_with(|c: char| c.is_ascii_lowercase()) && tag.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

struct Cleaner<'a> {
    mail: &'a Mail,
    out: String,
    dropped: Vec<String>,
    style: bool,
}

impl Cleaner<'_> {
    fn attributes(&mut self, attributes: &Attributes) {
        for (name, value) in attributes.iter().filter(|(name, _)| KEEP.contains(name)) {
            let value = if name == "style" {
                still(value)
            } else {
                value.to_owned()
            };
            self.out.extend([" ", name, "=\"", &escape(&value), "\""]);
        }
    }

    fn image(&mut self, attributes: &Attributes) {
        static DATA: LazyLock<Regex> =
            LazyLock::new(|| Regex::new("^(?i)data:image/(png|jpeg|jpg|gif|webp);base64,").unwrap());
        let mut source = attributes.get("src").unwrap_or_default().trim().to_owned();
        if source
            .get(..4)
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("cid:"))
            && let Some((kind, data)) = self.mail.pictures.get(source[4..].trim_matches(['<', '>', ' ']))
        {
            source = format!(
                "data:{kind};base64,{}",
                base64::engine::general_purpose::STANDARD.encode(data)
            );
        }
        if DATA.is_match(&source) {
            self.out.extend(["<img src=\"", &escape(&source), "\""]);
            self.attributes(attributes);
            self.out.push('>');
        } else if let Some(words) = attributes.get("alt").filter(|words| !words.trim().is_empty()) {
            self.out.extend(["<span>", &escape(words), "</span>"]);
        }
    }
}

impl Tags for Cleaner<'_> {
    fn start(&mut self, tag: &str, attributes: &Attributes) {
        if DROP.contains(&tag) {
            self.dropped.push(tag.into());
        }
        if !self.dropped.is_empty() || LOSE.contains(&tag) || !simple(tag) {
            return;
        }
        if tag == "img" {
            return self.image(attributes);
        }
        self.style = tag == "style";
        self.out.extend(["<", tag]);
        self.attributes(attributes);
        self.out.push('>');
    }

    fn end(&mut self, tag: &str) {
        if let Some(last) = self.dropped.last() {
            if last == tag {
                self.dropped.pop();
            }
        } else if ![LOSE, DROP, VOID].iter().any(|names| names.contains(&tag)) && simple(tag) {
            self.style = false;
            self.out.extend(["</", tag, ">"]);
        }
    }

    fn text(&mut self, text: &str) {
        if self.dropped.is_empty() {
            self.out += &if self.style {
                still(text).replace('<', "")
            } else {
                escape(text)
            };
        }
    }
}

pub fn document(mail: &Mail) -> String {
    let body = if !mail.html.is_empty() && mail.readable_html() {
        let mut cleaner = Cleaner {
            mail,
            out: String::new(),
            dropped: Vec::new(),
            style: false,
        };
        walk(&mail.html, &mut cleaner);
        cleaner.out
    } else {
        format!(
            r#"<pre style="white-space:pre-wrap;font:10pt sans-serif">{}</pre>"#,
            escape(&mail.plain)
        )
    };
    let sender = if mail.sender.is_empty() {
        mail.address.clone()
    } else {
        format!("{} <{}>", mail.sender, mail.address)
    };
    // Papers reads this form, and a date in the text goes before "Sent". Another time zone could change the day.
    let sent = [(0, 10), (11, 19), (19, mail.date.len())].map(|(from, to)| mail.date.get(from..to).unwrap_or_default());
    let sent = sent.join(" ").trim().to_owned();
    let rows: String = [("From", &sender), ("Sent", &sent), ("Subject", &mail.subject)]
        .iter()
        .map(|(name, value)| format!("<div><b>{name}:</b> {}</div>", escape(value)))
        .collect();
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" \
         content=\"{POLICY}\"><title>{}</title></head><body>\
         <div style=\"all:initial;display:block;font:10pt sans-serif;color:#000;border-bottom:1px solid #000;\
         margin-bottom:12px;padding-bottom:6px\">{rows}</div>{body}</body></html>",
        escape(&mail.subject)
    )
}

pub fn chrome() -> Result<&'static PathBuf> {
    static FOUND: OnceLock<Option<PathBuf>> = OnceLock::new();
    FOUND
        .get_or_init(|| {
            let folders = std::env::var_os("PATH").unwrap_or_default();
            let named = std::env::var("CHROME").ok().filter(|name| !name.is_empty());
            named.iter().map(String::as_str).chain(CHROMES).find_map(|name| {
                // A name with a slash is a path, and joining it to a folder leaves it as it is.
                let places = std::env::split_paths(&folders).map(|folder| folder.join(name));
                places
                    .chain([PathBuf::from(name)])
                    .find(|path| path.is_absolute() && path.is_file())
            })
        })
        .as_ref()
        .context("Chrome or Chromium is needed to print receipts. Set CHROME to its path.")
}

pub fn print(mail: &Mail) -> Result<Vec<u8>> {
    static STAMP: LazyLock<bytes::Regex> =
        LazyLock::new(|| bytes::Regex::new(r"(/(?:CreationDate|ModDate) \(D:)\d{14}").unwrap());
    let scratch = tempfile::Builder::new().prefix("mailreceipts-").tempdir()?;
    let (page, out) = (scratch.path().join("page.html"), scratch.path().join("page.pdf"));
    std::fs::write(&page, document(mail))?;
    let mut command = Command::new(chrome()?);
    if std::env::var_os("MAILRECEIPTS_NO_SANDBOX").is_some_and(|value| !value.is_empty()) {
        command.arg("--no-sandbox");
    }
    command
        .args([
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-extensions",
            "--host-resolver-rules=MAP * ~NOTFOUND",
            "--proxy-server=http://127.0.0.1:9",
            "--proxy-bypass-list=<-loopback>",
            "--no-pdf-header-footer",
        ])
        .arg(format!("--user-data-dir={}", scratch.path().join("profile").display()))
        .arg(format!("--print-to-pdf={}", out.display()))
        .arg(format!("file://{}", page.display()));
    let done = process::run(&mut command, b"", Duration::from_secs(90))?;
    ensure!(done.code == Some(0), "Chrome did not print the message");
    let printed = std::fs::read(out)?;
    Ok(STAMP.replace_all(&printed, &b"${1}20000101000000"[..]).into_owned())
}
