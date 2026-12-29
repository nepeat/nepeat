//! Finds the amount that matters: what is to be paid, or what was.

use super::{Paper, found};
use crate::wire::{Field, Guess};
use regex::Regex;
use std::sync::LazyLock;

static MONEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(US\$|NT\$|\$|¥|€|£|USD|新臺幣|人民币)?\s*(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+\.\d{2}|\d+)\s*(円|元)?",
    )
    .expect("a valid pattern")
});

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
        let Some(m) = MONEY.captures_iter(&line.text).filter(|c| is_money(c)).last() else {
            continue;
        };
        let (whole, number) = (m.get(0)?, m.get(2)?);
        let own = line.low.get(..whole.start()).unwrap_or_default().trim();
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
        let currency = currency(&m, paper);
        let value = format!("{currency}{}", number.as_str().replace(',', ""));
        let start = m.get(1).map_or(number.start(), |s| s.start());
        let end = m.get(3).map_or(number.end(), |s| s.end());
        let guess = found(
            Field::Amount,
            value,
            weight * line.sure.max(0.5),
            Some(line.place(start..end)),
        );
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

/// A bare number may be anything. It needs a sign or cents.
fn is_money(m: &regex::Captures<'_>) -> bool {
    m.get(1).is_some() || m.get(3).is_some() || m[2].contains('.')
}

fn currency(m: &regex::Captures<'_>, paper: &Paper) -> &'static str {
    match (m.get(1).map(|s| s.as_str()), m.get(3).map(|s| s.as_str())) {
        (Some("€"), _) => "EUR",
        (Some("£"), _) => "GBP",
        (Some("NT$" | "新臺幣"), _) => "TWD",
        (Some("¥"), _) | (_, Some("円")) => {
            let kana = paper
                .lines
                .iter()
                .any(|l| l.text.chars().any(|c| ('\u{3040}'..='\u{30ff}').contains(&c)));
            if kana { "JPY" } else { "CNY" }
        }
        (Some("人民币"), _) | (_, Some("元")) => "CNY",
        _ => "USD",
    }
}
