use super::{Field, Guess, Line, Paper, ToTag, absent, found, letters};
use regex::Regex;
use std::sync::LazyLock;

static HEADING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:post ?card|postkarte|carte postale|郵便はがき|明信片|place stamp here|this side for address only)\s*[.:!ー-]?\s*$").unwrap()
});
static BRAND: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)c3post\s*\.\s*de|delivering at the speed of chaos|^\s*chaos\s*post\b").unwrap());
static CODE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b[A-Z0-9]{18,24}\b").unwrap());
static EVENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(?:[2-9]\dC3|rC3|(?:CCCamp|Chaos Communication Camp|MCH|GPN|WHY)\s*['’]?\d{2,4})\b").unwrap()
});
static LABEL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*(bill\s*to|ship\s*to|to|from|an|von)(?:\s*[:：]\s*|\s*$)").unwrap());
static MESSAGE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^\s*(?:(?:message|nachricht)\s*:\s*|[-‐‑–—_=·. ]{4,}$)").unwrap());
static RECEIPT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(?:receipt|einlieferungsbeleg|quittung|einlieferschein)\b").unwrap());

pub(in crate::tagger) fn is_chaos(from: &ToTag) -> bool {
    from.pages.iter().any(|page| {
        page.lines.iter().any(|l| BRAND.is_match(&l.text))
            && page.lines.iter().any(|l| {
                LABEL.is_match(&l.text)
                    || CODE.is_match(&l.text)
                    || RECEIPT.is_match(&l.text)
                    || l.text.to_ascii_lowercase().contains("tracking")
                    || l.text.to_ascii_lowercase().contains("speed of chaos")
            })
    })
}

#[derive(Clone, Copy)]
struct Part<'a> {
    line: &'a Line,
    text: &'a str,
}

#[derive(Default)]
pub(super) struct Addresses<'a> {
    from: Vec<Part<'a>>,
    to: Vec<Part<'a>>,
    message: Vec<Part<'a>>,
    uncertain: bool,
}

impl<'a> Addresses<'a> {
    pub(super) fn sender(&self) -> Option<super::Name> {
        let part = self.from.first()?;
        Some(super::Name {
            value: part.text.into(),
            sure: part.line.sure.min(0.9),
            place: Some(part.line.whole()),
        })
    }

    pub(super) fn is_recipient(&self, name: &str) -> bool {
        let name = letters(name);
        !name.is_empty() && self.to.iter().any(|p| letters(p.text).contains(&name))
    }
}

fn join(parts: &[Part<'_>], field: Field, uncertain: bool) -> Guess {
    let Some(first) = parts.first() else {
        return absent(field, false);
    };
    let mut text = String::new();
    let mut sure: f32 = if uncertain { 0.6 } else { 0.95 };
    let mut row = first.line.row;
    for part in parts {
        if !text.is_empty() {
            text.push(if field == Field::Message && row != part.line.row {
                '\n'
            } else {
                ' '
            });
        }
        row = part.line.row;
        text.push_str(part.text);
        sure = sure.min(part.line.sure);
    }
    if crate::records::check(field, &text).is_err() {
        return absent(field, true);
    }
    found(field, text, sure, Some(first.line.whole()))
}

fn body<'a>(lines: &[&'a Line], out: &mut Addresses<'a>) {
    for (n, &line) in lines.iter().enumerate() {
        let start = if n == 0 {
            MESSAGE.find(&line.text).map_or(0, |m| m.end())
        } else {
            0
        };
        let text = line.text[start..].trim();
        if !text.is_empty() && !line.text.starts_with("Data Matrix: ") {
            out.message.push(Part { line, text });
        }
    }
}

pub(super) fn addresses(lines: &[Line]) -> Option<Addresses<'_>> {
    for (i, left) in lines.iter().enumerate() {
        let Some(label) = LABEL.captures(&left.text) else {
            continue;
        };
        let [x, y] = left.quad[0];
        let angle = (left.quad[1][1] - y).atan2(left.quad[1][0] - x);
        let (s, c) = angle.sin_cos();
        let across = |[u, v]: [f32; 2]| (u - x) * c + (v - y) * s;
        let down = |[u, v]: [f32; 2]| (v - y) * c - (u - x) * s;
        let Some(right) = lines[i + 1..].iter().take(8).find(|l| {
            l.page == left.page
                && across(l.quad[0]) > 0.08
                && (l.row == left.row || down(l.quad[0]).abs() < down(left.quad[3]))
                && LABEL.is_match(&l.text)
        }) else {
            continue;
        };
        let a = letters(&label[1]);
        let b = letters(&LABEL.captures(&right.text)?[1]);
        let from_left = match (a.as_str(), b.as_str()) {
            ("to", "from") | ("an", "von") => Some(false),
            ("from", "to") | ("von", "an") => Some(true),
            ("billto", "shipto") | ("shipto", "billto") => None,
            _ => continue,
        };
        let mut out = Addresses::default();
        let width = across(right.quad[0]);
        let mut lines: Vec<_> = lines[i..]
            .iter()
            .take_while(|l| l.page == left.page)
            .filter(|l| {
                (-width * 0.28..width * 2.05).contains(&across(l.quad[0])) && !l.text.starts_with("Data Matrix: ")
            })
            .collect();
        lines.sort_by(|a, b| down(a.quad[0]).total_cmp(&down(b.quad[0])));
        let mut last = left;
        for (n, &line) in lines.iter().enumerate() {
            let heading = std::ptr::eq(line, left) || std::ptr::eq(line, right);
            let text = if heading {
                &line.text[LABEL.find(&line.text)?.end()..]
            } else {
                &line.text
            }
            .trim();
            if text.is_empty() {
                continue;
            }
            let height = (down(last.quad[3]) - down(last.quad[0])).max(0.005);
            let gap = down(line.quad[0]) - down(last.quad[3]) > height * 1.3;
            let wide = across(line.quad[1]) > width * 1.18 && across(line.quad[0]) < width * 0.4;
            let on_left = across(line.quad[0]) < width * 0.8;
            let column = if from_left == Some(on_left) {
                &mut out.from
            } else {
                &mut out.to
            };
            if !heading && (MESSAGE.is_match(text) || gap || wide || column.len() >= 4) {
                out.uncertain = !(MESSAGE.is_match(text) || gap && wide);
                body(&lines[n..], &mut out);
                break;
            }
            column.push(Part { line, text });
            last = line;
        }
        return Some(out);
    }
    None
}

fn stacked<'a>(lines: &[&'a Line]) -> Addresses<'a> {
    let mut out = Addresses::default();
    let mut sender = None;
    for (n, &line) in lines.iter().enumerate() {
        if MESSAGE.is_match(&line.text) {
            body(&lines[n..], &mut out);
            break;
        }
        let mut text = line.text.trim();
        if let Some(label) = LABEL.captures(text) {
            if sender.is_some() && out.from.is_empty() && out.to.is_empty() {
                out.uncertain = true;
                sender = None;
                continue;
            }
            sender = Some(matches!(letters(&label[1]).as_str(), "from" | "von"));
            text = text[label[0].len()..].trim();
        } else if EVENT.is_match(text) || CODE.is_match(text) || BRAND.is_match(text) {
            sender = None;
        }
        if let Some(from) = sender
            && !text.is_empty()
            && !line.text.starts_with("Data Matrix: ")
        {
            let column = if from { &mut out.from } else { &mut out.to };
            if column.len() < 4 {
                column.push(Part { line, text });
            }
        }
    }
    out
}

fn tracking(lines: &[&Line]) -> Option<Guess> {
    let mut printed = None;
    let mut decoded = None;
    for &line in lines {
        if let Some(code) = CODE.find(&line.text).filter(|m| {
            m.as_str().bytes().any(|c| c.is_ascii_digit()) && m.as_str().bytes().any(|c| c.is_ascii_alphabetic())
        }) {
            let slot = if line.text.starts_with("Data Matrix: ") {
                &mut decoded
            } else {
                &mut printed
            };
            slot.get_or_insert((line, code));
        }
    }
    let (line, code) = decoded.or(printed)?;
    let sure = match (decoded, printed) {
        (Some(_), Some((_, other))) if code.as_str() != other.as_str() => 0.5,
        (Some(_), _) => 0.99,
        _ => line.sure.min(0.75),
    };
    Some(found(
        Field::Tracking,
        code.as_str().into(),
        sure,
        Some(if decoded.is_some() {
            line.whole()
        } else {
            line.place(code.range())
        }),
    ))
}

pub(super) fn read(paper: &Paper, chaos: bool) -> Option<Vec<Guess>> {
    let marker = paper.lines.iter().find(|l| {
        if chaos {
            BRAND.is_match(&l.text)
        } else {
            HEADING.is_match(&l.text)
        }
    })?;
    let page = paper
        .lines
        .chunk_by(|a, b| a.page == b.page)
        .find(|p| p[0].page == marker.page)?;
    let lines: Vec<_> = page.iter().collect();
    let addresses = addresses(page).unwrap_or_else(|| stacked(&lines));
    let sender = join(&addresses.from, Field::Sender, addresses.uncertain);
    let recipient = join(&addresses.to, Field::Recipient, addresses.uncertain);
    let message = join(&addresses.message, Field::Message, addresses.uncertain);
    let receipt = chaos && message.value.is_none() && lines.iter().any(|l| RECEIPT.is_match(&l.text));
    let kind = if receipt { "Receipt" } else { "Postcard" };
    let title = if receipt {
        "Chaos Post receipt"
    } else if chaos {
        "Chaos Post postcard"
    } else {
        kind
    };
    let summary = match (&sender.value, &recipient.value) {
        (Some(from), Some(to)) => format!("{kind} from {from} to {to}."),
        (Some(from), None) => format!("{kind} from {from}."),
        (None, Some(to)) => format!("{kind} to {to}."),
        _ => format!("{title}."),
    };
    let mut guesses = vec![
        found(Field::Kind, kind.into(), 0.98, Some(marker.whole())),
        found(Field::Title, title.into(), 0.9, None),
        found(Field::Summary, summary, 0.9, None),
        sender,
        recipient,
        message,
    ];
    if chaos {
        guesses.extend(tracking(&lines));
    }
    if let Some((line, event)) = paper.lines.iter().find_map(|l| EVENT.find(&l.text).map(|e| (l, e))) {
        guesses.push(found(
            Field::Event,
            event.as_str().into(),
            line.sure,
            Some(line.place(event.range())),
        ));
    }
    Some(guesses)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{api::tests::page, tagger};
    use page_reader::Page;

    fn sample(text: &str) -> ToTag {
        let mut back = page(2, text);
        for l in &mut back.lines {
            if l.quad[0][0] > 0.25 {
                l.row -= 1;
                for point in &mut l.quad {
                    point[1] -= 1.0 / 90.;
                }
            }
        }
        ToTag {
            known: vec![],
            pages: vec![
                Page {
                    scan: None,
                    lines: vec![],
                    ..page(1, "")
                },
                back,
            ],
            total: 2,
            arrived: "2026-12-28".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        }
    }

    #[test]
    fn labels_in_either_order_and_an_unrelated_stamp() {
        for columns in [
            "TO:\n                                    FROM:\nMira Test\n                                    Robin\nDECT 1234\n                                    Assembly Moonbeam",
            "FROM:\n                                    TO:\nRobin\n                                    Mira Test\nAssembly Moonbeam\n                                    DECT 1234",
        ] {
            let mut input = sample(&format!(
                "office.c3post.de\nChaos Post\n40C3\n88MOONBEAM0000TEST99\n{columns}\n--------\nMeet by the rover.\nI'll bring the stars.\nData Matrix: 88MOONBEAM0000TEST99"
            ));
            let mut stamp = page(
                2,
                "                                                                                       12345",
            );
            input.pages[1].lines.append(&mut stamp.lines);
            let result = tagger::answer(&input);
            for (field, expected) in [
                (Field::Kind, "Postcard"),
                (Field::Sender, "Robin Assembly Moonbeam"),
                (Field::Recipient, "Mira Test DECT 1234"),
                (Field::Message, "Meet by the rover.\nI'll bring the stars."),
                (Field::Tracking, "88MOONBEAM0000TEST99"),
                (Field::Event, "40C3"),
            ] {
                let guess = result.guesses.iter().find(|g| g.field == field).unwrap();
                assert_eq!(guess.value.as_deref(), Some(expected), "{field}");
                assert_eq!(guess.place.as_ref().unwrap().page, 2);
            }
            assert!(result.bill.is_none());
        }
    }

    #[test]
    fn tilted_columns_and_column_order_do_not_change_the_address() {
        let mut input = sample(
            "Chaos Post\nTO:\n                                    FROM:\nMira\n                                    Robin\nDECT 1234\n                                    Moonbeam\n----\nOpen skies!",
        );
        let back = &mut input.pages[1];
        back.lines[1..7].sort_by(|a, b| a.quad[0][0].total_cmp(&b.quad[0][0]));
        for (row, line) in back.lines.iter_mut().enumerate() {
            line.row = row as u32;
            for point in &mut line.quad {
                *point = [1.0 - point[1], point[0]];
            }
        }
        let result = tagger::answer(&input);
        for expected in ["Robin Moonbeam", "Mira DECT 1234", "Open skies!"] {
            assert!(
                result.guesses.iter().any(|g| g.value.as_deref() == Some(expected)),
                "{expected}"
            );
        }
    }

    #[test]
    fn a_tracking_slip_is_not_a_purchase_and_disagreement_needs_review() {
        let paper = sample("Chaos Post receipt\nTracking: 88MOONBEAM0000TEST99\nData Matrix: 88MOONBEAM0000TEST98");
        let result = tagger::answer(&paper);
        assert!(result.bill.is_none());
        let guess = |field| result.guesses.iter().find(|g| g.field == field).unwrap();
        assert_eq!(guess(Field::Kind).value.as_deref(), Some("Receipt"));
        assert_eq!(guess(Field::Tracking).value.as_deref(), Some("88MOONBEAM0000TEST98"));
        assert!(guess(Field::Tracking).unsure());
    }

    #[test]
    fn an_unsent_card_and_a_stacked_address() {
        let blank = tagger::answer(&sample("POSTKARTE"));
        assert!(blank.guesses.iter().any(|g| g.value.as_deref() == Some("Postcard")));
        assert!(blank.guesses.iter().all(|g| !g.unsure()));
        let sent = tagger::answer(&sample("Postcard\nFrom: River\nTo: Sparrow\nMessage: Hello\nGoodbye"));
        for value in ["River", "Sparrow", "Hello\nGoodbye"] {
            assert!(sent.guesses.iter().any(|g| g.value.as_deref() == Some(value)));
        }
    }

    #[test]
    fn neither_billing_nor_delivery_address_is_the_sender() {
        let input = sample(
            "Invoice\nBill to\n                                    Ship to\nMira Test\n                                    Deer Lodge",
        );
        let paper = Paper::new(&input);
        assert!(paper.is_addressed_to("Mira Test", None));
        assert!(paper.is_addressed_to("Deer Lodge", None));
        assert!(!paper.is_addressed_to("Moonbeam", None));
        let input = sample(
            "Letter\nTo:\n                                    From:\nMira Test\n                                    Moonbeam",
        );
        let guesses = tagger::answer(&input).guesses;
        assert!(
            guesses
                .iter()
                .any(|g| g.field == Field::Sender && g.value.as_deref() == Some("Moonbeam"))
        );
    }
}
