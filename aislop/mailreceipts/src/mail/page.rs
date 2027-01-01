//! The text, links and order data of an HTML body. Nothing is fetched or run.

use html5gum::{
    Span, Tokenizer,
    emitters::callback::{CallbackEmitter, CallbackEvent},
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const LONGEST: usize = 5 << 20;
const BLOCKS: &[&str] = &[
    "br", "p", "div", "tr", "li", "table", "h1", "h2", "h3", "h4", "h5", "h6", "section", "hr",
];
/// Their content is not for reading. The tokenizer hands it over as plain text.
const SILENT: &[&str] = &["style", "title", "script", "iframe", "xmp", "noembed", "noscript"];

pub trait Tags {
    fn start(&mut self, tag: &str, attributes: &Attributes);
    fn end(&mut self, tag: &str);
    fn text(&mut self, text: &str);
}

#[derive(Default)]
pub struct Attributes(Vec<(String, String)>);

impl Attributes {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.iter().find(|(one, _)| *one == name).map(|(_, value)| value)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &str)> {
        self.0.iter().map(|(name, value)| (name.as_str(), value.as_str()))
    }
}

pub fn walk(html: &str, tags: &mut impl Tags) {
    let mut end = html.len().min(LONGEST);
    while !html.is_char_boundary(end) {
        end -= 1;
    }
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let mut open: Option<(String, Attributes)> = None;
    let mut emitter = CallbackEmitter::new(|event: CallbackEvent<'_>, _: Span<()>| -> Option<()> {
        match event {
            CallbackEvent::OpenStartTag { name } => open = Some((text(name), Attributes::default())),
            CallbackEvent::AttributeName { name } => {
                if let Some((_, attributes)) = &mut open {
                    attributes.0.push((text(name), String::new()));
                }
            }
            CallbackEvent::AttributeValue { value } => {
                if let Some(last) = open.as_mut().and_then(|(_, attributes)| attributes.0.last_mut()) {
                    last.1 = text(value);
                }
            }
            CallbackEvent::CloseStartTag { .. } => {
                if let Some((tag, attributes)) = open.take() {
                    tags.start(&tag, &attributes);
                }
            }
            CallbackEvent::EndTag { name } => tags.end(&String::from_utf8_lossy(name)),
            CallbackEvent::String { value } => tags.text(&String::from_utf8_lossy(value)),
            _ => {}
        }
        None
    });
    emitter.naively_switch_states(true);
    Tokenizer::new_with_emitter(&html[..end], emitter).for_each(drop);
}

#[derive(Default)]
pub struct Page {
    pub text: String,
    /// The words of each link and where it goes.
    pub links: Vec<(String, String)>,
    /// Pictures in the text that are parts of the message.
    pub pictures: BTreeSet<String>,
    /// schema.org objects.
    pub data: Vec<Value>,
    pub micro: BTreeMap<String, String>,
    pub types: BTreeSet<String>,
}

#[derive(Default)]
struct Reader {
    page: Page,
    out: String,
    silent: Option<String>,
    script: Option<String>,
    link: Option<(String, usize)>,
}

impl Page {
    pub fn read(html: &str) -> Self {
        let mut reader = Reader::default();
        walk(html, &mut reader);
        reader.page.text = lines(&reader.out);
        reader.page
    }

    fn collect(&mut self, value: &Value, depth: usize) {
        if depth > 20 {
            return;
        }
        match value {
            Value::Array(items) => items.iter().for_each(|item| self.collect(item, depth + 1)),
            Value::Object(items) => {
                if let Some(kind) = items.get("@type") {
                    for kind in kind.as_array().map_or(std::slice::from_ref(kind), Vec::as_slice) {
                        self.types.insert(last(kind.as_str().unwrap_or_default()).into());
                    }
                    self.data.push(value.clone());
                }
                for item in items.values().filter(|item| item.is_array() || item.is_object()) {
                    self.collect(item, depth + 1);
                }
            }
            _ => {}
        }
    }
}

fn last(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

/// Characters that pad the start of a message in the list of a mail program, or turn the direction of a number.
fn hidden(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}' | '\u{180e}'
        | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

/// Lines without hidden characters, repeated white space or empty lines.
pub fn lines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.split('\n') {
        let start = out.len();
        let mut gap = false;
        for c in line.chars() {
            if c.is_whitespace() || ('\x1c'..='\x1f').contains(&c) {
                gap = true;
            } else if !hidden(c) {
                if gap && out.len() > start {
                    out.push(' ');
                }
                gap = false;
                out.push(c);
            }
        }
        if out.len() > start {
            out.push('\n');
        }
    }
    out.pop();
    out
}

impl Tags for Reader {
    fn start(&mut self, tag: &str, attributes: &Attributes) {
        if BLOCKS.contains(&tag) {
            self.out.push('\n');
        } else if matches!(tag, "td" | "th") {
            self.out.push(' ');
        }
        if SILENT.contains(&tag) {
            self.silent = Some(tag.into());
            let data = tag == "script"
                && attributes
                    .get("type")
                    .is_some_and(|kind| kind.to_lowercase().contains("ld+json"));
            self.script = data.then(String::new);
        } else if let ("a", Some(to)) = (tag, attributes.get("href").filter(|to| !to.is_empty())) {
            self.link = Some((to.trim().into(), self.out.len()));
        } else if tag == "img" {
            let source = attributes.get("src").unwrap_or_default();
            if source
                .get(..4)
                .is_some_and(|scheme| scheme.eq_ignore_ascii_case("cid:"))
            {
                self.page
                    .pictures
                    .insert(source[4..].trim_matches(['<', '>', ' ']).into());
            }
            if let Some(words) = attributes.get("alt").filter(|words| !words.is_empty()) {
                self.out.extend([" ", words, " "]);
            }
        }
        if let Some(kind) = attributes.get("itemtype") {
            self.page.types.insert(last(kind.trim_end_matches('/')).into());
        }
        let filled = |name| attributes.get(name).filter(|value| !value.is_empty());
        if let (Some(name), Some(value)) = (filled("itemprop"), filled("content").or(filled("href"))) {
            self.page.micro.entry(name.to_lowercase()).or_insert(value.into());
        }
    }

    fn end(&mut self, tag: &str) {
        if tag == "script"
            && let Some(data) = self.script.take()
            && let Ok(value) = serde_json::from_str(&data)
        {
            self.page.collect(&value, 0);
        }
        if self.silent.as_deref() == Some(tag) {
            self.silent = None;
        }
        if tag == "a"
            && let Some((to, start)) = self.link.take()
        {
            let words = lines(&self.out[start..]).replace('\n', " ");
            self.page.links.push((words.chars().take(200).collect(), to));
        }
        if BLOCKS.contains(&tag) {
            self.out.push('\n');
        }
    }

    fn text(&mut self, text: &str) {
        if let Some(script) = &mut self.script {
            script.push_str(text);
        } else if self.silent.is_none() {
            self.out.push_str(text);
        }
    }
}
