//! Reads amounts, and finds the one that matters: what is to be paid, or what was.

use super::{Paper, currency, found};
use crate::wire::{Field, Guess, is_whole, money};
use regex::Regex;
use std::{ops::Range, sync::LazyLock};

const SIGN: &str = r"(?:US|NT|HK|CA|C|AU|A|NZ|S)?\$|¥|€|£|₩|\b(?:USD|CAD|AUD|NZD|SGD|HKD|TWD|EUR|GBP|CHF|JPY|CNY|RMB|KRW|SEK|NOK|DKK)\b|\b(?:kr|Fr|SFr)\b\.?|新臺幣|新台幣|人民币";
/// "1,204.50", "1.204,50", "1'204.50", "12.90", "12,90" and "8642". A lone "3.459" is the price of a gallon and not
/// three thousand.
const NUMBER: &str = r"\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,3}(?:\.\d{3}){2,}|\d{1,3}(?:['’]\d{3})+(?:\.\d{2})?|\d+[.,]\d{2}|\d+";
const AFTER: &str = r"円|元|€|\b(?:EUR|CHF|USD|CAD|AUD|SEK|NOK|DKK)\b|\bkr\b\.?";

static MONEY: LazyLock<Regex> = LazyLock::new(|| {
    let minus = "[-–—−△▲]";
    Regex::new(&format!(
        r"(?P<minus>{minus}\s?|^\()?(?:(?P<sign>{SIGN})\s*)?(?P<less>{minus})?(?P<number>{NUMBER})\s?(?P<after>{AFTER})?(?P<tail>-|\s?CR\b|\))?"
    ))
    .expect("a valid pattern")
});

/// An amount as it stands in a line.
#[derive(Debug, PartialEq)]
pub(super) struct Money {
    pub hundredths: i64,
    /// Before the number and behind it.
    pub signs: Vec<String>,
    pub bytes: Range<usize>,
}

/// All amounts in a line. A bare number is none: it may be a year or a part of an address.
pub(super) fn all(text: &str) -> Vec<Money> {
    MONEY
        .captures_iter(text)
        .filter_map(|found| read(text, &found))
        .collect()
}

fn read(text: &str, found: &regex::Captures<'_>) -> Option<Money> {
    let number = found.name("number")?;
    let (sign, after) = (found.name("sign"), found.name("after"));
    if sign.is_none() && after.is_none() && !has_cents(number.as_str()) {
        return None;
    }
    let start = sign.map_or(number.start(), |s| s.start());
    // "Repair – $90.00" and "Invoice-$90.00" have a dash between two things, "–$90.00" is less.
    let minus = found.name("minus").filter(|m| {
        let apart = m.as_str().ends_with(char::is_whitespace);
        m.start() == 0 || !(apart || text[..m.start()].ends_with(char::is_alphanumeric))
    });
    let start = minus.map_or(start, |m| m.start());
    // "50.118.22", "14/03.25" and "$0.14246" are something else, and only a whole number is one.
    let before = |c: char| c.is_ascii_digit() || matches!(c, '.' | ',' | '/' | ':' | '#' | '%');
    let mut behind = text[number.end()..].chars();
    let goes_on = match behind.next() {
        Some('.' | ',' | '/' | '-') => behind.next().is_some_and(|c| c.is_ascii_digit()),
        Some(c) => c.is_ascii_digit() || c == '%',
        None => false,
    };
    if text[..start].ends_with(before) || goes_on {
        return None;
    }
    let bracket = minus.is_some_and(|m| m.as_str() == "(");
    let tail = found.name("tail").filter(|t| match t.as_str() {
        ")" => bracket,
        // "$5.00-$9.00" is from one to the other.
        "-" => text[t.end()..].trim().is_empty(),
        _ => true,
    });
    if bracket && tail.is_none() {
        return None;
    }
    let less = minus.is_some() || found.name("less").is_some() || tail.is_some();
    let hundredths = parse(number.as_str())?;
    let end = tail.or(after).map_or(number.end(), |t| t.end());
    Some(Money {
        hundredths: if less { -hundredths } else { hundredths },
        signs: [sign, after]
            .into_iter()
            .flatten()
            .map(|s| s.as_str().to_owned())
            .collect(),
        bytes: start..end,
    })
}

fn has_cents(number: &str) -> bool {
    number.len() > 3 && matches!(number.as_bytes()[number.len() - 3], b'.' | b',')
}

/// In hundredths, whichever way the thousands and the cents are divided.
fn parse(number: &str) -> Option<i64> {
    let digits: String = number.chars().filter(char::is_ascii_digit).collect();
    let value: i64 = digits.parse().ok()?;
    if has_cents(number) {
        Some(value)
    } else {
        value.checked_mul(100)
    }
}

/// Words beside the amount without their spaces, the best first.
const LABELS: [(&str, f32); 26] = [
    ("amountdue", 0.95),
    ("totaldue", 0.95),
    ("balancedue", 0.95),
    ("amountyouowe", 0.95),
    ("youowe", 0.9),
    ("youmayowe", 0.85),
    ("paythisamount", 0.95),
    ("ifpaidby", 0.8),
    ("ご請求金額", 0.95),
    ("請求金額", 0.93),
    ("应缴金额", 0.95),
    ("應繳金額", 0.95),
    ("grandtotal", 0.9),
    ("合計", 0.88),
    ("合计", 0.88),
    ("金額", 0.7),
    ("total", 0.85),
    ("estimate", 0.6),
    ("interestincome", 0.8),
    ("interestreceived", 0.8),
    ("closingbalance", 0.7),
    ("endingbalance", 0.7),
    ("wages", 0.7),
    ("amount", 0.6),
    ("fee", 0.4),
    ("paid", 0.5),
];
const NOT_THESE: [&str; 12] = [
    "subtotal",
    "tax",
    "previous",
    "lastbill",
    "change",
    "tendered",
    "savings",
    "minimum",
    "消費税",
    "小計",
    "discount",
    "credit",
];

pub(super) fn total(paper: &Paper) -> Option<Guess> {
    let mut best: Option<(f32, f32, Guess)> = None;
    for (at, line) in paper.lines.iter().enumerate() {
        let Some(amount) = all(&line.text).pop() else {
            continue;
        };
        let own = line.low.get(..amount.bytes.start).unwrap_or_default().trim();
        let label = if own.chars().any(char::is_alphabetic) {
            own.to_owned()
        } else {
            paper.label(at)
        };
        // The reader sometimes loses a space, as in "Totaldue".
        let label: String = label.split_whitespace().collect();
        if NOT_THESE.iter().any(|w| label.contains(w)) && !label.contains("interest") {
            continue;
        }
        let Some(&(_, weight)) = LABELS.iter().find(|l| label.contains(l.0)) else {
            continue;
        };
        // A long sentence with a total in it is about something else.
        let weight = if label.chars().count() > 45 {
            weight - 0.3
        } else {
            weight
        };
        let currency = currency::of(paper, &amount.signs);
        // It is dollars most of the time, but nothing says so.
        let mut known = if currency.is_some() { 1.0 } else { 0.6 };
        let currency = currency.unwrap_or_else(|| "USD".into());
        let mut minor = amount.hundredths;
        if is_whole(&currency) {
            // There is no half yen, so one of the two was misread.
            known = if minor % 100 == 0 { known } else { 0.6 };
            minor /= 100;
        }
        let place = line.place(amount.bytes);
        let sure = weight * line.sure.max(0.5) * known;
        let guess = found(Field::Amount, money(&currency, minor), sure, Some(place));
        // Of two equal ones the lower is the last word.
        if best
            .as_ref()
            .is_none_or(|b| weight > b.0 || (weight == b.0 && line.top() >= b.1))
        {
            best = Some((weight, line.top(), guess));
        }
    }
    best.map(|b| b.2).filter(|g| g.sure >= 0.4)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_is_read_whole_and_with_its_sign() {
        for (text, hundredths, amount) in [
            ("Total $1,204.50", 120_450, "$1,204.50"),
            ("Amount due €12,34", 1234, "€12,34"),
            ("Saal 1.250,00 €", 125_000, "1.250,00 €"),
            ("Zimmer CHF 1'180.00", 118_000, "CHF 1'180.00"),
            ("Credit -$35.42", -3542, "-$35.42"),
            ("Balance $-35.42 today", -3542, "$-35.42"),
            ("($35.42)", -3542, "($35.42)"),
            ("35.42 CR", -3542, "35.42 CR"),
            ("12.00-", -1200, "12.00-"),
            ("Total (with tax $12.34)", 1234, "$12.34"),
            ("– $640.00", -64_000, "– $640.00"),
            ("Repair – $90.00", 9000, "$90.00"),
            ("合計 800円", 80_000, "800円"),
            ("値引 △267円", -26_700, "△267円"),
        ] {
            let found = all(text).pop().unwrap_or_else(|| panic!("nothing in {text}"));
            assert_eq!((found.hundredths, &text[found.bytes]), (hundredths, amount), "{text}");
        }
        for text in [
            "Meter 50,118",
            "Rate $0.14246",
            "Regular $3.459",
            "12.03.25",
            "Tel 555-0142",
            "TAX 9.10%",
            "2026",
        ] {
            assert_eq!(all(text), [], "{text}");
        }
    }
}
