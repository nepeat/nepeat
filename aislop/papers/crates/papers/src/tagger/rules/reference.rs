use super::{Field, Guess, Line, Paper, absent, dates, found, money, sender, tidy};
use regex::Regex;
use std::sync::LazyLock;

static ADDRESSEE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?m)^(?:(?:bill(?:ed)? to|ship to|sold to|dear|prepared for|service address|",
        r"customer name|account holder|(?:quote|estimate) for)\b[:\s]+|",
        r"(?:applicant|name|signature) *: *)[\pL\d]",
    ))
    .unwrap()
});
static ACCOUNT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:account|acct\.?|invoice|customer|statement)\s*(?:number|no\.?|#|id|:)?\s*[:#-]?\s*[\da-z*-]*\d")
        .unwrap()
});
const TRANSACTION: &[&str] = &[
    "amount due",
    "balance due",
    "total due",
    "please pay",
    "pay by",
    "payment due",
    "paid",
    "payment received",
    "charged to",
    "closing balance",
    "ending balance",
    "account summary",
    "billing period",
    "statement date",
    "total bill",
    "invoice date",
];
static RATES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:rate sheets?|rate schedules?|schedule of (?:rates|fees|charges)|tariffs?|rates effective|(?:electric|gas|water) (?:price )?summary sheet|how (?:a |your )?(?:\w+ ){0,4}bill is calculated)\b").unwrap()
});
static SAMPLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:sample|example|blank|model|illustrative)\s+(?:\w+ ){0,3}(?:invoice|bill|statement|receipt|form|contract|calculation)\b|^(?:worked |billing )?example\s*(?:\d+|:|$)").unwrap()
});
static GUIDE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(?:pamphlet|brochure|guide|specifications?|standards)$|\bstandard (?:no\.? )?\d|^(?:a |the )?guide to\b",
    )
    .unwrap()
});

pub(in crate::tagger) fn personal(paper: &Paper) -> bool {
    let first = paper.first_page().map(|l| l.low.trim()).collect::<Vec<_>>().join("\n");
    ADDRESSEE.is_match(&first)
        || ACCOUNT.is_match(&first) && TRANSACTION.iter().any(|marker| first.contains(marker))
        || first
            .lines()
            .any(|line| matches!(line, "receipt" | "sales receipt" | "invoice" | "account statement"))
}

fn paid_order(paper: &Paper) -> bool {
    paper.first_page().any(|l| l.low.starts_with("paid with:"))
        && paper.first_page().any(|l| {
            l.low
                .strip_prefix("order #")
                .is_some_and(|id| id.bytes().any(|c| c.is_ascii_digit()))
        })
}

fn subject(paper: &Paper) -> Option<(&Line, &'static str, &'static str)> {
    for line in paper.first_page() {
        let text = line.low.trim();
        if line.top() > 0.35 || text.len() > 100 {
            continue;
        }
        if RATES.is_match(text) {
            return Some((
                line,
                "Rates and charges",
                "Explains rates and how charges are calculated.",
            ));
        }
        if text.ends_with("price list") || text.ends_with("price sheet") {
            return Some((line, "Price list", "Lists prices for comparison."));
        }
        if SAMPLE.is_match(text) {
            return Some((line, "Example", "Shows an example for reference."));
        }
        if text.ends_with("form")
            && paper
                .first_page()
                .any(|l| l.low.contains("___") || l.low.trim() == "name:")
        {
            return Some((line, "Blank form", "Lists the information needed to complete the form."));
        }
        if GUIDE.is_match(text) && !paid_order(paper) {
            return Some((line, "Reference guide", "Provides guidance and requirements."));
        }
    }
    let mut schedules = paper.lines.iter().filter(|l| l.low.trim().starts_with("schedule "));
    let first = schedules.next()?;
    if first.page != 1 || !schedules.any(|l| l.low != first.low) {
        return None;
    }
    let mut totals = paper
        .lines
        .iter()
        .filter(|l| l.low.trim().starts_with("total bill"))
        .filter_map(|l| money::last(&l.text));
    let total = totals.next()?;
    totals.any(|other| other.hundredths != total.hundredths).then_some((
        first,
        "Rate comparison",
        "Compares example bills under different rate schedules.",
    ))
}

pub(in crate::tagger) fn read(paper: &Paper) -> Option<Vec<Guess>> {
    let (line, fallback, summary) = subject(paper)?;
    let device = super::KIND_WORDS.iter().any(|&(kind, word, weight)| {
        matches!(kind, "Manual" | "Datasheet") && weight >= 4.0 && paper.first_page().any(|l| l.low.contains(word))
    });
    if personal(paper) || device {
        return None;
    }
    let title = line.text.trim();
    let title = if title.contains(['$', '€', '£', '¥'])
        || dates::any(title)
        || line.low.starts_with("schedule ")
        || title.len() > 100
    {
        fallback
    } else {
        title
    };
    let mut guesses = vec![
        found(Field::Kind, "Reference".into(), 0.95, Some(line.whole())),
        found(Field::Title, title.to_owned(), 0.9, Some(line.whole())),
        found(Field::Summary, format!("{title}: {summary}"), 0.9, None),
        dates::effective(paper).or_else(|| dates::written(paper)).map_or_else(
            || absent(Field::Date, false),
            |(date, sure, place)| found(Field::Date, date.to_string(), sure, Some(place)),
        ),
    ];
    if let Some(name) = sender(paper).filter(|s| s.sure >= crate::wire::SURE && s.value != title) {
        guesses.push(found(Field::Sender, tidy(&name.value), name.sure, name.place));
    }
    Some(guesses)
}
