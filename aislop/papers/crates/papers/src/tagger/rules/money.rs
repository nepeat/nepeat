//! Reads amounts, and finds the one that matters: what is to be paid, or what was.

use super::{Paper, currency, found, transaction};
use crate::wire::{Bill, Field, Guess, Place, money, scale};
use regex::Regex;
use std::{ops::Range, sync::LazyLock};

pub(super) fn minor_units(hundredths: i64, scale: i64) -> Option<i64> {
    match scale {
        1 => (hundredths % 100 == 0).then_some(hundredths / 100),
        1000 => hundredths.checked_mul(10),
        _ => Some(hundredths),
    }
}

const SIGN: &str = r"(?:US|NT|HK|CA|C|AU|A|NZ|S)?\$|¥|€|£|₩|\b(?:USD|CAD|AUD|NZD|SGD|HKD|TWD|EUR|GBP|CHF|JPY|CNY|RMB|KRW|SEK|NOK|DKK|ISK)\b|\b(?:kr|Fr|SFr)\b\.?|新臺幣|新台幣|人民币";
/// "1,204.50", "1.204,50", "1'204.50", "12.90", "12,90" and "8642". A lone "3.459" is the price of a gallon and not
/// three thousand.
const NUMBER: &str = r"\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d{1,3}(?:\.\d{3})+,\d{2}|\d{1,3}(?:\.\d{3}){2,}|\d{1,3}(?:['’]\d{3})+(?:\.\d{2})?|\d+[.,]\d{2}|\d+";
/// "1 204,50", as in France and Sweden. "15 120.00" is more often a day or a quantity in front of an amount.
const SPACED: &str = r"\d{1,3}(?: \d{3})+,\d{2}";
const AFTER: &str = r"円|元|€|\b(?:EUR|CHF|USD|CAD|AUD|SEK|NOK|DKK|ISK)\b|\bkr\b\.?";

static MONEY: LazyLock<Regex> = LazyLock::new(|| {
    let minus = "[-–—−△▲]";
    Regex::new(&format!(
        r"(?P<minus>{minus}\s?|^\()?(?:(?P<sign>{SIGN})\s*)?(?P<less>{minus})?(?:(?P<spaced>\d{{1,3}}(?: \d{{3}})+)\s?(?P<behind>{AFTER})|(?P<number>{SPACED}|{NUMBER})\s?(?P<after>{AFTER})?)(?P<tail>-|\s?CR\b|\))?"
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
    /// Digits stand beside it that may be its thousands, or something else.
    pub cut: bool,
}

/// The last amount in a line. In a line that is nothing but a number, all of its digits belong to it.
pub(super) fn last(text: &str) -> Option<Money> {
    let last = all(text).pop()?;
    if last.cut {
        whole(text).or(Some(last))
    } else {
        Some(last)
    }
}

/// All amounts in a line. A bare number is none: it may be a year or a part of an address.
pub(super) fn all(text: &str) -> Vec<Money> {
    MONEY
        .captures_iter(text)
        .filter_map(|found| read(text, &found))
        .collect()
}

/// The amount that a line ends with. Behind it a till prints a letter for the tax, or a star or 軽 for food in Japan.
pub(super) fn at_end(text: &str) -> Option<Money> {
    static FLAG: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*(?:[A-Z]{1,2}|[*※外内軽])?\s*$").expect("a valid pattern"));
    last(text).filter(|last| FLAG.is_match(&text[last.bytes.end..]))
}

/// A line that is nothing but a number, for a column of amounts without a sign.
pub(super) fn whole(text: &str) -> Option<Money> {
    static ONLY: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"^\s*([-–—−△▲])?(\d{{1,3}}(?: \d{{3}})+(?:[.,]\d{{2}})?|{NUMBER})\s*$"
        ))
        .expect("a valid pattern")
    });
    let found = ONLY.captures(text)?;
    let hundredths = parse(&found[2])?;
    let start = found.get(1).or(found.get(2))?.start();
    Some(Money {
        hundredths: if found.get(1).is_some() {
            -hundredths
        } else {
            hundredths
        },
        signs: vec![],
        // "2 120.00" can be two for 120.00.
        cut: found[2].contains(' ') && !found[2].contains(','),
        bytes: start..found.get(2)?.end(),
    })
}

fn read(text: &str, found: &regex::Captures<'_>) -> Option<Money> {
    let number = found.name("number").or(found.name("spaced"))?;
    let (sign, after) = (found.name("sign"), found.name("after").or(found.name("behind")));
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
        // "$5.00-$9.00" is from one to the other, and "¥18,400-" closes the amount on a Japanese receipt.
        "-" => text[t.end()..].trim().is_empty() && !sign.or(after).is_some_and(|s| matches!(s.as_str(), "¥" | "円")),
        _ => true,
    });
    if bracket && tail.is_none() {
        return None;
    }
    static THOUSANDS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?:^|[^\d.,/:-])\d{1,3} $").expect("a valid pattern"));
    static REST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^ \d{3}(?:\D|$)").expect("a valid pattern"));
    let group = number
        .as_str()
        .split(|c: char| !c.is_ascii_digit())
        .next()
        .map_or(0, str::len);
    let cut = sign.is_none() && group == 3 && THOUSANDS.is_match(&text[..number.start()])
        || group == number.len() && group <= 3 && REST.is_match(&text[number.end()..]);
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
        cut,
        bytes: start..end,
    })
}

fn has_cents(number: &str) -> bool {
    number.len() > 3 && matches!(number.as_bytes()[number.len() - 3], b'.' | b',')
}

/// In hundredths, whichever way the thousands and the cents are divided.
pub(super) fn parse(number: &str) -> Option<i64> {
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
const NOT_THESE: [&str; 17] = [
    "subtotal",
    "pagetotal",
    "totalthispage",
    "carriedforward",
    "broughtforward",
    "zwischensumme",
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

/// What only some of the lines come to.
pub(super) const SUMS_OF_PARTS: [&str; 8] = [
    "subtotal",
    "pagetotal",
    "totalthispage",
    "carriedforward",
    "broughtforward",
    "zwischensumme",
    "小計",
    "小计",
];

pub(super) fn total(paper: &Paper) -> Option<Guess> {
    let flow = paper.flow();
    let mut best: Option<(f32, f32, Guess)> = None;
    // The same words beside another amount. Then it takes the lines of the bill to say which one it is.
    let mut rival = false;
    let signs: Vec<String> = paper
        .lines
        .iter()
        .flat_map(|l| all(&l.text))
        .flat_map(|a| a.signs)
        .collect();
    let mixed = currency::differ(&signs);
    for (at, line) in paper.lines.iter().enumerate() {
        let Some(amount) = last(&line.text) else {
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
        let weight = if flow == transaction::Flow::Refund && transaction::refund_total(label.trim_end_matches(':')) {
            0.95
        } else if let Some(&(_, weight)) = LABELS.iter().find(|l| label.contains(l.0)) {
            weight
        } else {
            continue;
        };
        // A long sentence with a total in it is about something else.
        let weight = if label.chars().count() > 45 {
            weight - 0.3
        } else {
            weight
        };
        let currency = currency::of(paper, &amount.signs);
        let known = if currency.is_some() && !mixed && !amount.cut {
            1.0
        } else {
            UNSURE
        };
        let currency = currency.unwrap_or_else(|| paper.home_currency.clone());
        let Some(minor) = minor_units(amount.hundredths, scale(&currency)) else {
            continue;
        };
        let place = line.place(amount.bytes);
        let sure = weight * line.sure.max(0.5) * known;
        let guess = found(Field::Amount, money(&currency, flow.total(minor)), sure, Some(place));
        rival = match &best {
            Some((other, _, guess_before)) if *other == weight => rival || guess_before.value != guess.value,
            Some((other, ..)) if *other > weight => rival,
            _ => false,
        };
        // Of two equal ones the lower is the last word.
        if best
            .as_ref()
            .is_none_or(|b| weight > b.0 || (weight == b.0 && line.top() >= b.1))
        {
            best = Some((weight, line.top(), guess));
        }
    }
    let best = best.map(|b| b.2).filter(|g| g.sure >= 0.4)?;
    Some(if rival { doubted(best) } else { best })
}

impl Paper {
    pub(super) fn receipt_label(&self, i: usize, only_price: bool) -> Option<&str> {
        let line = &self.lines[i];
        let left = self.lines.iter().filter(|other| {
            other.page == line.page && other.quad[1][0] <= line.quad[0][0] && (other.top() - line.top()).abs() < 0.002
        });
        let beside = left.max_by(|a, b| a.quad[1][0].total_cmp(&b.quad[1][0]));
        let previous = i.checked_sub(1).and_then(|j| self.lines.get(j)).filter(|other| {
            other.page == line.page
                && (line.top() - other.top()).abs() <= 0.04
                && (other.top() < line.top() && (other.quad[0][0] - line.quad[0][0]).abs() < 0.01
                    || only_price && other.low.trim() == "total")
        });
        let label = match beside {
            Some(cell) if cell.row == line.row || previous.is_some_and(|above| !all(&above.text).is_empty()) => cell,
            _ => previous.or(beside)?,
        };
        let cells = self
            .lines
            .iter()
            .filter(|other| other.page == label.page && other.row == label.row);
        (cells.count() == if label.row == line.row { 2 } else { 1 }).then(|| label.low.trim())
    }

    pub(in crate::tagger) fn receipt_total(&self, code: &str, amount: i64, settled: bool) -> Option<Place> {
        let flow = self.flow();
        static RIVAL: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\b(?:total(?:due|paid|charged)?|paid|charged|balance\s*due)\b").unwrap());
        let rival = |text: &str| RIVAL.is_match(text) && !text.starts_with("total before tax");
        let mut found = None;
        let mut cleared = false;
        let mut order = false;
        let prices: Vec<_> = self
            .lines
            .iter()
            .enumerate()
            .filter_map(|(i, line)| {
                let mut prices = all(&line.text).into_iter();
                Some((i, prices.next()?, prices.next().is_some()))
            })
            .collect();
        let only_price = prices.len() == 1;
        for (i, price, multiple) in prices {
            let line = &self.lines[i];
            let prefix = line.low[..price.bytes.start].trim();
            let label = if prefix.is_empty() {
                self.receipt_label(i, only_price).unwrap_or_default()
            } else {
                prefix
            };
            let label = label.trim_end_matches(':').trim_end();
            let suffix = line.low[price.bytes.end..].trim();
            let matches = !multiple
                && !price.cut
                && !price.signs.is_empty()
                && minor_units(price.hundredths, scale(code)).map(|n| flow.total(n)) == Some(amount);
            let complete = match label {
                "balance due" if price.hundredths == 0 && suffix.is_empty() && !price.cut && !multiple => {
                    cleared = true;
                    continue;
                }
                "order total" if order => return None,
                "order total" => {
                    order = true;
                    suffix.is_empty()
                }
                "total"
                | "grand total"
                | "total amount"
                | "total amount charged"
                | "total paid"
                | "amount charged"
                | "total charged to you"
                | "invoice total"
                | "total invoice"
                | "amount paid"
                | "payment amount"
                | "you paid"
                | "amount refunded"
                | "refund amount"
                | "amount due"
                | "total due" => suffix.is_empty(),
                "your payment amount of" => suffix.starts_with("to "),
                "you will be issued a refund of" => suffix.starts_with("for "),
                _ if !matches
                    && (rival(label)
                        || self.lines.iter().any(|cell| {
                            cell.page == line.page
                                && (cell.row == line.row || (cell.top() - line.top()).abs() < 0.002)
                                && rival(&cell.low)
                        })) =>
                {
                    return None;
                }
                _ => continue,
            };
            if !matches || currency::of(self, &price.signs).as_deref() != Some(code) {
                return None;
            }
            if complete {
                found = Some(line.place(price.bytes));
            }
        }
        found.filter(|_| !settled || cleared)
    }
}

/// What makes an amount unsure that everything else speaks for.
const UNSURE: f32 = 0.6;

pub(super) fn doubted(guess: Guess) -> Guess {
    Guess {
        sure: guess.sure.min(UNSURE),
        ..guess
    }
}

/// The total of a bill whose lines come to it, for one that is named in a way we do not know.
pub(super) fn of_bill(bill: &Bill) -> Option<Guess> {
    let total = bill.total.as_ref().filter(|_| bill.adds_up())?;
    let value = money(bill.currency.as_deref()?, total.amount);
    Some(found(Field::Amount, value, 0.85, Some(total.place.clone())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_at_the_end_of_a_line_can_have_a_letter_behind_it() {
        for (text, hundredths) in [
            ("OAT MILK 4.29 F", 429),
            ("便せん ¥1,280※", 128_000),
            ("Saal 1.250,00 € A", 125_000),
        ] {
            assert_eq!(at_end(text).map(|m| m.hundredths), Some(hundredths), "{text}");
        }
        assert_eq!(at_end("A fee of $15.00 is added"), None);
        assert_eq!(
            (whole("8,642").map(|m| m.hundredths), whole("40A")),
            (Some(864_200), None)
        );
    }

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
            ("Total 1 330,00 €", 133_000, "1 330,00 €"),
            ("Summa 12 450 kr", 1_245_000, "12 450 kr"),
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

    #[test]
    fn digits_beside_an_amount_may_belong_to_it() {
        for (text, cut) in [
            ("Total 1 200.00", true),
            ("Total € 1 200", true),
            ("Total 1200.00", false),
            ("12/15 120.00", false),
            ("2026 120.00", false),
            ("3 $120.00", false),
            ("40A 12.00", false),
        ] {
            assert_eq!(all(text).pop().map(|a| a.cut), Some(cut), "{text}");
        }
        for (text, cut) in [("1 200.00", true), ("1 200,00", false)] {
            assert_eq!(
                at_end(text).map(|a| (a.hundredths, a.cut)),
                Some((120_000, cut)),
                "{text}"
            );
        }
    }
}
