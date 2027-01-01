//! Amounts and order numbers in running text.

use regex::{Regex, RegexBuilder};
use std::{collections::HashSet, sync::LazyLock};

pub fn pattern(text: &str) -> Regex {
    RegexBuilder::new(text).case_insensitive(true).build().unwrap()
}

const CODES: &[&str] = &[
    "USD", "EUR", "GBP", "CAD", "AUD", "NZD", "JPY", "CHF", "SEK", "NOK", "DKK", "SGD", "HKD", "MXN", "CNY", "INR",
    "TWD", "KRW", "PLN", "BRL", "CZK", "HUF", "THB", "ZAR", "ILS", "PHP", "TRY",
];
/// The longest first, so that a dollar of Hong Kong is not one of the United States.
const SIGNS: &[(&str, &str)] = &[
    ("US$", "USD"),
    ("CA$", "CAD"),
    ("AU$", "AUD"),
    ("NZ$", "NZD"),
    ("HK$", "HKD"),
    ("NT$", "TWD"),
    ("MX$", "MXN"),
    ("C$", "CAD"),
    ("A$", "AUD"),
    ("S$", "SGD"),
    ("R$", "BRL"),
    ("$", "USD"),
    ("€", "EUR"),
    ("£", "GBP"),
    ("¥", "JPY"),
    ("₹", "INR"),
    ("₩", "KRW"),
    ("₱", "PHP"),
    ("₪", "ILS"),
    ("฿", "THB"),
];
/// Signs that may also stand behind the figure.
const LATE: &[(&str, &str)] = &[("€", "EUR"), ("£", "GBP"), ("zł", "PLN"), ("₹", "INR"), ("Kč", "CZK")];

#[derive(Clone, Debug, PartialEq, Default)]
pub struct Sum {
    pub amount: String,
    pub currency: String,
}

struct Found {
    sum: Sum,
    start: usize,
    end: usize,
}

/// A written amount as plain digits with two decimals.
pub fn figure(text: &str) -> String {
    let text: String = text.chars().filter(|c| !matches!(c, '\'' | ' ')).collect();
    let (whole, cents) = match text.len().checked_sub(3).map(|at| (at, text.as_bytes()[at])) {
        Some((at, b'.' | b',')) => (&text[..at], &text[at + 1..]),
        _ => (&text[..], "00"),
    };
    let whole: String = whole.chars().filter(char::is_ascii_digit).collect();
    let whole = whole.trim_start_matches('0');
    format!("{}.{cents}", if whole.is_empty() { "0" } else { whole })
}

/// The length of a figure at the start: groups of three digits or digits in a row, maybe with cents.
fn written(text: &[u8]) -> Option<usize> {
    let digits = |from: usize| text[from..].iter().take_while(|byte| byte.is_ascii_digit()).count();
    let cents =
        |from: usize| (matches!(text.get(from), Some(b'.' | b',')) && digits(from + 1) == 2).then_some(from + 3);
    let first = digits(0);
    if first == 0 {
        return None;
    }
    let mut end = first;
    let mut at = first;
    if first <= 3 {
        while matches!(text.get(at), Some(b',' | b'.' | b'\'' | b' ')) && digits(at + 1) >= 3 {
            let exact = digits(at + 1) == 3;
            at += 4;
            if !exact {
                break;
            }
            end = at;
        }
    }
    Some(cents(end).unwrap_or(end))
}

fn word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte >= 0x80
}

fn code(text: &[u8]) -> Option<&'static str> {
    let start = text.get(..3)?;
    CODES.iter().copied().find(|code| start == code.as_bytes())
}

fn gap(text: &[u8], at: usize) -> usize {
    at + usize::from(text.get(at).is_some_and(u8::is_ascii_whitespace))
}

fn amounts(text: &str) -> impl Iterator<Item = Found> {
    let bytes = text.as_bytes();
    let mut at = 0;
    std::iter::from_fn(move || {
        while at < bytes.len() {
            if let Some(found) = amount(text, at) {
                at = found.end;
                return Some(found);
            }
            at += 1;
        }
        None
    })
}

fn amount(text: &str, at: usize) -> Option<Found> {
    let bytes = text.as_bytes();
    let rest = &bytes[at..];
    let before = at.checked_sub(1).map(|at| bytes[at]);
    let closed = |end: usize| !bytes.get(end).is_some_and(|&byte| word(byte));
    if rest[0].is_ascii_digit() {
        if before.is_some_and(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b',')) {
            return None;
        }
        let end = at + written(rest)?;
        let late = gap(bytes, end);
        let found = |currency: &str, after: usize| Found {
            sum: Sum {
                amount: figure(&text[at..end]),
                currency: currency.into(),
            },
            start: at,
            end: after,
        };
        if let Some(code) = code(&bytes[late..]).filter(|_| closed(late + 3)) {
            return Some(found(code, late + 3));
        }
        let (sign, currency) = LATE
            .iter()
            .find(|(sign, _)| bytes[late..].starts_with(sign.as_bytes()))?;
        // "£5 £6" is two amounts with the sign in front.
        let next = gap(bytes, late + sign.len());
        let leads = bytes.get(next).is_some_and(u8::is_ascii_digit) && *sign != "€";
        return (!leads).then(|| found(currency, late + sign.len()));
    }
    if !(rest[0].is_ascii_uppercase() || rest[0] == b'$' || rest[0] >= 0x80) {
        return None;
    }
    let inside = before.is_some_and(word);
    let (currency, length) = match SIGNS.iter().find(|(sign, _)| rest.starts_with(sign.as_bytes())) {
        Some((sign, currency)) if !inside || !rest[0].is_ascii_uppercase() => (*currency, sign.len()),
        _ => (code(rest).filter(|_| !inside)?, 3),
    };
    let mut from = gap(bytes, at + length);
    from = gap(bytes, from + usize::from(bytes.get(from) == Some(&b'$')));
    from += usize::from(bytes.get(from) == Some(&b'-'));
    let end = from + written(bytes.get(from..)?)?;
    let late = gap(bytes, end);
    let after = code(&bytes[late..]).filter(|_| closed(late + 3) && !rest.starts_with("€".as_bytes()));
    Some(Found {
        sum: Sum {
            amount: figure(&text[from..end]),
            currency: after.unwrap_or(currency).into(),
        },
        start: at,
        end: if after.is_some() { late + 3 } else { end },
    })
}

pub fn money(text: &str) -> Option<Sum> {
    amounts(text).next().map(|found| found.sum)
}

const PAID: &str = "amount paid|total paid|amount charged|total charged|you paid|you were charged|payment amount|total payment|payment of|charge of";
const GRAND: &str = r"grand total|order total|invoice total|purchase total|total amount|total for this order|total \(?(?:usd|incl)[^\d$€£]*";
const REFUND: &str = "refund total|total refund|refund amount|amount refunded|refund of|refunded";
const WEAK: &str = r"(?-u:\b)(?:cost|charge amount|fare|amount)(?-u:\b)";

static REFUND_LABEL: LazyLock<Regex> = LazyLock::new(|| pattern(REFUND));
static PAID_LABEL: LazyLock<Regex> = LazyLock::new(|| pattern(PAID));
static GRAND_LABEL: LazyLock<Regex> = LazyLock::new(|| pattern(GRAND));
static TOTAL_LABEL: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?-u:\b)total(?-u:\b)"));
static WEAK_LABEL: LazyLock<Regex> = LazyLock::new(|| pattern(WEAK));

fn goes_on(text: &str, end: usize, words: &[&str]) -> bool {
    let next = |word: &str| text.as_bytes().get(end..end + word.len());
    words
        .iter()
        .any(|word| next(word).is_some_and(|next| next.eq_ignore_ascii_case(word.as_bytes())))
}

/// "Subtotal", "estimated total", "total before tax" and "total savings" are not what was paid.
fn plain_total(text: &str, start: usize, end: usize) -> bool {
    let bytes = text.as_bytes();
    let before = |word: &str| {
        start
            .checked_sub(word.len())
            .is_some_and(|from| bytes[from..start].eq_ignore_ascii_case(word.as_bytes()))
    };
    !["sub", "sub ", "sub-", "estimated "].into_iter().any(before)
        && !goes_on(
            text,
            end,
            &[" before", " savings", " saved", " items", " discount", " points"],
        )
}

/// The amount behind a label with no other figure between them.
fn beside(text: &str, end: usize) -> Option<Sum> {
    let length = text[end..]
        .char_indices()
        .nth(60)
        .map_or(text.len() - end, |(at, _)| at);
    let near = &text[end..end + length];
    let found = amounts(near).next()?;
    let clear = !near[..found.start].bytes().any(|byte| byte.is_ascii_digit());
    (clear && found.sum.amount.bytes().any(|byte| matches!(byte, b'1'..=b'9'))).then_some(found.sum)
}

fn first(label: &Regex, text: &str) -> Option<Sum> {
    label
        .find_iter(text)
        .filter(|found| !goes_on(text, found.end(), &[" before"]))
        .find_map(|found| beside(text, found.end()))
}

/// The amount beside the most telling label.
pub fn total(text: &str, refund: bool) -> Option<Sum> {
    let refunded = if refund { first(&REFUND_LABEL, text) } else { None };
    refunded
        .or_else(|| first(&PAID_LABEL, text))
        .or_else(|| first(&GRAND_LABEL, text))
        // The last plain "total" stands below the others.
        .or_else(|| {
            TOTAL_LABEL
                .find_iter(text)
                .filter(|found| plain_total(text, found.start(), found.end()))
                .filter_map(|found| beside(text, found.end()))
                .last()
        })
}

/// An amount beside a label that says too little to count.
pub fn weak_total(text: &str) -> Option<Sum> {
    first(&WEAK_LABEL, text)
}

static NUMBERED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?-u:\b)(order|invoice|receipt|confirmation|transaction|booking|reference)((?: +(?:number|no\.?|num|id|code)(?-u:\b))?\s*(?:is(?-u:\b))?\s*[:#]*)\s*#?\s*([A-Z0-9][A-Z0-9_/-]{3,39})(?-u:\b)",
    )
});

/// The number a credit note has itself, and not that of the order it is for.
pub fn credit_number(text: &str) -> String {
    static CREDIT: LazyLock<Regex> = LazyLock::new(|| {
        pattern(
            r"(?-u:\b)credit (?:note|memo)(?: +(?:number|no\.?|num|id)(?-u:\b))?\s*[:#]*\s*([A-Z0-9][A-Z0-9_/-]{2,39})(?-u:\b)",
        )
    });
    CREDIT
        .captures_iter(text)
        .map(|found| found[1].trim_matches(['-', '_', '/']).to_owned())
        .find(|number| number.bytes().filter(u8::is_ascii_digit).count() >= 3)
        .unwrap_or_default()
}

/// Each number with its kind and place.
fn numbers(text: &str) -> impl Iterator<Item = (String, &str, usize)> {
    static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(19|20)\d\d([-/]\d\d?){0,2}$").unwrap());
    static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new("[a-z]{5}").unwrap());
    let mut at = 0;
    std::iter::from_fn(move || {
        loop {
            let found = NUMBERED.captures_at(text, at)?;
            let (kind, value) = (found.get(1).unwrap(), found.get(3).unwrap());
            let number = value.as_str().trim_matches(['-', '_', '/']);
            let digits = number.bytes().filter(u8::is_ascii_digit).count();
            let marked = !found[2].trim().is_empty();
            if digits >= if marked { 3 } else { 6 } && !NAME.is_match(number) && !DATE.is_match(number) {
                at = value.end();
                return Some((kind.as_str().to_lowercase(), number, at));
            }
            // What looked like a number may be the label of the real one: "your order / Order number: 12345".
            at = kind.end();
        }
    })
}

fn start(text: &str, most: usize) -> &str {
    &text[..text.char_indices().nth(most).map_or(text.len(), |(at, _)| at)]
}

pub fn number(text: &str) -> String {
    let found: Vec<_> = numbers(start(text, 100_000)).collect();
    [
        "order",
        "invoice",
        "booking",
        "confirmation",
        "receipt",
        "transaction",
        "reference",
    ]
    .iter()
    .find_map(|kind| found.iter().find(|(one, ..)| one == kind))
    .map_or(String::new(), |(_, number, _)| (*number).into())
}

/// Every order number in a message, in capitals. It may be about several orders.
pub fn order_numbers(text: &str) -> HashSet<String> {
    numbers(text)
        .map(|(_, number, _)| number.to_uppercase())
        .filter(|number| number.bytes().filter(u8::is_ascii_digit).count() >= 5)
        .collect()
}

/// The orders of a message that holds more than one: each number with the total between it and the next number.
pub fn orders(text: &str) -> Vec<(String, Sum)> {
    let text = start(text, 100_000);
    let mut places: Vec<(&str, usize)> = Vec::new();
    for (kind, number, at) in numbers(text) {
        if kind == "order" && !places.iter().any(|(known, _)| known.eq_ignore_ascii_case(number)) {
            places.push((number, at));
        }
    }
    let ends = places.iter().skip(1).map(|(_, at)| *at).chain([text.len()]);
    let found: Vec<_> = places
        .iter()
        .zip(ends)
        .filter_map(|((number, at), end)| Some(((*number).to_owned(), first(&GRAND_LABEL, &text[*at..end])?)))
        .collect();
    if found.len() > 1 { found } else { Vec::new() }
}
