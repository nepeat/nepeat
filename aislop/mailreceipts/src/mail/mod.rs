//! Take one message apart: headers, text, links, order data and attachments.

pub mod charset;
pub mod header;
mod mime;
pub mod page;
mod transfer;

use page::Page;
use regex::Regex;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::LazyLock};

pub struct Attachment {
    /// Its place among all parts of the message.
    pub part: i64,
    pub name: String,
    pub kind: String,
    pub data: Vec<u8>,
    pub inline: bool,
}

pub struct Mail {
    /// The same for every copy of the message, in every dump and every version of this tool.
    pub key: String,
    pub message_id: String,
    pub date: String,
    pub sender: String,
    pub address: String,
    pub subject: String,
    /// Who wrote the first message that is attached to this one as a message.
    pub enclosed: Option<(String, String)>,
    /// Who wrote a message that a mailing list or another account passed on under its own address.
    pub original: Option<(String, String)>,
    pub labels: Vec<String>,
    pub bulk: bool,
    pub html: String,
    pub plain: String,
    pub page: Page,
    pub attachments: Vec<Attachment>,
    /// Pictures the text can show, with their types.
    pub pictures: BTreeMap<String, (String, Vec<u8>)>,
}

pub fn hash(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// A message is the bytes of an mbox from one separator line to the next.
pub fn parse(data: &[u8]) -> Mail {
    let separator = memchr::memchr(b'\n', data).unwrap_or(data.len());
    let (separator, rest) = (&data[..separator], data.get(separator + 1..).unwrap_or_default());
    let parts = mime::parts(rest);
    let top = &parts[0];

    let mut html = Vec::new();
    let mut plain = Vec::new();
    let mut attachments = Vec::new();
    let mut pictures = BTreeMap::new();
    for (index, part) in parts.iter().enumerate().filter(|(_, part)| !part.holds_parts) {
        let (kind, name) = (part.kind(), part.name());
        let attached = part.disposition() == "attachment";
        if kind == "text/html" && !attached {
            html.push(text(part));
        } else if kind == "text/plain" && !attached && name.is_empty() {
            plain.push(text(part));
        } else if !kind.starts_with("text/calendar")
            && !matches!(
                kind.as_str(),
                "application/pgp-signature" | "application/pkcs7-signature"
            )
        {
            let cid = part.exact("content-id").trim_matches(['<', '>', ' ']).to_owned();
            let data = part.content().into_owned();
            if !cid.is_empty() && kind.starts_with("image/") {
                pictures.insert(cid.clone(), (kind.clone(), data.clone()));
            }
            attachments.push((
                cid.clone(),
                Attachment {
                    part: index as i64,
                    name,
                    kind,
                    data,
                    inline: !cid.is_empty() && !attached,
                },
            ));
        }
    }
    // Some programs mark the only text of a message as an attachment.
    if html.iter().chain(&plain).all(|text| text.trim().is_empty())
        && let Some(at) = attachments.iter().position(|(_, one)| one.kind == "text/html")
    {
        html.push(text(&parts[attachments.remove(at).1.part as usize]));
    }
    let html = html.join("\n");
    let page = if html.is_empty() {
        Page::default()
    } else {
        Page::read(&html)
    };
    let attachments = attachments
        .into_iter()
        .map(|(cid, one)| Attachment {
            inline: one.inline
                || page.pictures.contains(&one.name)
                || one.kind.starts_with("image/") && page.pictures.contains(&cid),
            ..one
        })
        .collect();

    let date = [
        top.exact("date"),
        header::ascii(separator)
            .trim()
            .splitn(3, ' ')
            .last()
            .unwrap_or("")
            .into(),
    ]
    .iter()
    .find_map(|value| header::date(value))
    .unwrap_or_default();
    let message_id = top.exact("message-id").trim_matches(['<', '>', ' ']).to_owned();
    let key = if message_id.is_empty() {
        content_key(data)
    } else {
        // A few senders put one Message-ID on every mail, so the visible headers belong to the key.
        let (_, address) = header::exact_address(&top.exact("from"));
        let seen = hash(format!("{address}\0{date}\0{}", top.exact("subject")).as_bytes());
        format!("id:{message_id}:{}", &seen[..16])
    };
    let (sender, address) = header::address(&top.text("from"));
    let enclosed = parts
        .windows(2)
        .find(|pair| pair[0].holds_parts && pair[0].kind() == "message/rfc822")
        .map(|pair| header::address(&pair[1].text("from")));
    let original = original(top, &sender, &address);
    Mail {
        key,
        enclosed,
        original,
        message_id,
        date,
        sender,
        address: address.to_lowercase(),
        subject: top.text("subject"),
        labels: top
            .text("x-gmail-labels")
            .split(',')
            .map(|label| label.trim().to_owned())
            .filter(|label| !label.is_empty())
            .collect(),
        bulk: top.raw("list-unsubscribe").is_some_and(|value| !value.is_empty()),
        html,
        plain: plain.join("\n"),
        page,
        attachments,
        pictures,
    }
}

/// A group changes the sender to "'Lamp Shop' via Group <group@...>" and keeps the real one in headers of its own. Without
/// them, a name that is an address says it.
fn original(top: &mime::Part, sender: &str, address: &str) -> Option<(String, String)> {
    let (name, passed) = sender
        .rsplit_once(" via ")
        .map_or((sender, false), |(name, _)| (name, true));
    let name = name.trim_matches(['\'', '"', ' ']);
    let headers = ["x-original-from", "x-original-sender"]
        .iter()
        .filter(|_| passed)
        .map(|header| header::address(&top.text(header)));
    headers
        .chain([header::address(name)])
        .map(|(_, real)| real.to_lowercase())
        .find(|real| real.contains('@') && domain(real) != domain(address))
        .map(|real| {
            let name = if name.contains('@') {
                String::new()
            } else {
                name.to_owned()
            };
            (name, real)
        })
}

fn text(part: &mime::Part) -> String {
    static DECLARED: LazyLock<regex::bytes::Regex> =
        LazyLock::new(|| regex::bytes::Regex::new(r#"(?i)charset\s*=\s*["']?\s*([a-z0-9_:-]+)"#).unwrap());
    let data = part.content();
    let charset = part.charset().or_else(|| {
        let start = &data[..data.len().min(2000)];
        let found = DECLARED.captures(start).filter(|_| part.kind() == "text/html")?;
        Some(String::from_utf8_lossy(&found[1]).into_owned())
    });
    charset::decode(&data, charset.as_deref())
}

/// Without a Message-ID the content is the key. Three headers differ between two exports of the same message.
fn content_key(data: &[u8]) -> String {
    let crlf = memchr::memmem::find(data, b"\r\n").map(|_| {
        let mut out = Vec::with_capacity(data.len());
        for line in data.split_inclusive(|&byte| byte == b'\n') {
            match line.strip_suffix(b"\r\n") {
                Some(text) => out.extend([text, b"\n"].concat()),
                None => out.extend_from_slice(line),
            }
        }
        out
    });
    let data = crlf.as_deref().unwrap_or(data);
    let (head, body) = match memchr::memmem::find(data, b"\n\n") {
        Some(at) => (&data[..at], &data[at..]),
        None => (data, &data[data.len()..]),
    };
    let mut kept: Vec<&[u8]> = Vec::new();
    let mut dropping = false;
    for line in head.split(|&byte| byte == b'\n').skip(1) {
        if !matches!(line.first(), Some(b' ' | b'\t')) {
            let name = line.split(|&byte| byte == b':').next().unwrap_or_default();
            dropping = name.len() < line.len()
                && [&b"x-gmail-labels"[..], b"x-gm-thrid", b"x-gm-msgid"]
                    .iter()
                    .any(|export| name.eq_ignore_ascii_case(export));
        }
        if !dropping {
            kept.push(line);
        }
    }
    let (gap, body) = body.split_at(body.len().min(2));
    let blank = |byte: &u8| matches!(byte, b' ' | b'\t'..=b'\r');
    let end = body.iter().rposition(|byte| !blank(byte)).map_or(0, |at| at + 1);
    let all = [&kept.join(&b'\n')[..], gap, &body[..end]].concat();
    format!("content:{}", hash(&all))
}

impl Mail {
    pub fn text(&self) -> &str {
        if self.readable_html() {
            &self.page.text
        } else {
            &self.plain
        }
    }

    /// False when the HTML part is only a stub beside the plain text.
    pub fn readable_html(&self) -> bool {
        let length = self.page.text.chars().take(1 << 20).count();
        length > 40 || 2 * length >= self.plain.trim().chars().take(1 << 21).count()
    }
}

/// The part of a sender that stays the same between its mail servers.
pub fn domain(address: &str) -> String {
    static SHORT: LazyLock<Regex> = LazyLock::new(|| Regex::new("^(com?|net|org|ac|gov)$").unwrap());
    let labels: Vec<&str> = address.rsplit('@').next().unwrap_or("").split('.').collect();
    let short = labels.len() > 2 && labels[labels.len() - 1].len() == 2 && SHORT.is_match(labels[labels.len() - 2]);
    labels[labels.len().saturating_sub(if short { 3 } else { 2 })..].join(".")
}
