//! The first tagger: words that stand beside values on household papers in English, Japanese and Chinese.
//! It is quick, needs no model, and knows of each value where it stands.

mod bill;
mod currency;
mod dates;
mod money;
mod numbers;
pub(super) mod pay_slip;
pub(super) mod payments;
pub(super) mod postcard;
pub(super) mod reference;
#[cfg(test)]
mod reference_tests;
pub(super) mod transaction;

use crate::wire::{Bill, Field, Guess, Place, State, ToTag};
use chrono::NaiveDate;
use page_reader::Quad;
use regex::Regex;
use std::sync::LazyLock;

pub(crate) use numbers::printed_number;

/// A line of the paper. Its text has a normal letter for each full-width one, so letters keep their number.
pub(super) struct Line {
    text: String,
    low: String,
    page: u32,
    row: u32,
    quad: Quad,
    edges: Vec<f32>,
    /// In points of a page that is as wide as a sheet of letter paper, or in what stands for them.
    size: f32,
    sure: f32,
}

impl Line {
    fn top(&self) -> f32 {
        self.quad[0][1]
    }

    /// Where the letters from one byte to another stand.
    fn place(&self, bytes: std::ops::Range<usize>) -> Place {
        let edge = |byte: usize| {
            let letter = self.text[..byte].chars().count();
            self.edges.get(letter).copied().unwrap_or(1.0)
        };
        let (from, to) = (edge(bytes.start), edge(bytes.end));
        let [a, b, c, d] = self.quad;
        let between = |p: [f32; 2], q: [f32; 2], t: f32| [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        Place {
            page: self.page,
            quad: [
                between(a, b, from),
                between(a, b, to),
                between(d, c, to),
                between(d, c, from),
            ],
        }
    }

    fn whole(&self) -> Place {
        Place {
            page: self.page,
            quad: self.quad,
        }
    }
}

pub(super) struct Paper {
    lines: Vec<Line>,
    total: u32,
    arrived: NaiveDate,
    home_currency: String,
}

impl Paper {
    pub(super) fn new(from: &ToTag) -> Self {
        let mut lines = vec![];
        for page in &from.pages {
            for line in &page.lines {
                let text: String = line
                    .text
                    .chars()
                    .map(|c| match c {
                        '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
                        '\u{3000}' | '\u{a0}' | '\u{2009}' | '\u{202f}' => ' ',
                        c => c,
                    })
                    .collect();
                lines.push(Line {
                    low: text.to_ascii_lowercase(),
                    text,
                    page: page.number,
                    row: line.row,
                    quad: line.quad,
                    edges: line.edges.clone(),
                    size: height(line.quad, page.height / page.width.max(1.0)) * 612.0,
                    sure: line.sure,
                });
            }
        }
        if let [from, sent, subject, ..] = &mut lines[..]
            && from.page == 1
            && subject.page == 1
            && from.text.starts_with("From: ")
            && subject.text.starts_with("Subject: ")
            && let Some(stamp) = sent.text.strip_prefix("Date: ")
            && stamp.as_bytes().get(10) == Some(&b'T')
            && chrono::DateTime::parse_from_rfc3339(stamp).is_ok()
        {
            sent.text = format!("Sent: {}", stamp.replacen('T', " ", 1));
            sent.low = sent.text.to_ascii_lowercase();
        }
        Self {
            lines,
            total: from.total,
            arrived: from.arrived,
            home_currency: from.home_currency.clone(),
        }
    }

    /// What stands to the left of the line in the same row, the nearest last, and else the line above it.
    fn label(&self, at: usize) -> String {
        let line = &self.lines[at];
        let beside: Vec<&str> = self
            .lines
            .iter()
            .filter(|l| l.page == line.page && l.row == line.row && l.quad[1][0] <= line.quad[0][0] + 0.01)
            .map(|l| l.low.as_str())
            .collect();
        if !beside.is_empty() {
            return beside.join(" ");
        }
        let above = self.lines.iter().filter(|l| {
            l.page == line.page
                && l.top() < line.top()
                && line.top() - l.top() < 0.035
                && l.quad[0][0] < line.quad[1][0]
                && l.quad[1][0] > line.quad[0][0]
        });
        above
            .max_by(|a, b| a.top().total_cmp(&b.top()))
            .map(|l| l.low.clone())
            .unwrap_or_default()
    }

    fn has(&self, words: &str) -> usize {
        self.lines.iter().filter(|l| l.low.contains(words)).count()
    }

    fn first_page(&self) -> impl Iterator<Item = &Line> {
        let first = self.lines.first().map_or(1, |l| l.page);
        self.lines.iter().filter(move |l| l.page == first)
    }

    pub(super) fn amount_on(&self, at: Option<(u32, u32)>, code: &str, minor: i64) -> Option<Place> {
        let hundredths = match crate::wire::scale(code) {
            1 => minor.checked_mul(100)?,
            1000 if minor % 10 != 0 => return None,
            1000 => minor / 10,
            _ => minor,
        };
        let here = |line: &&Line| at.is_none_or(|at| at == (line.page, line.row));
        self.lines.iter().filter(here).find_map(|line| {
            let found = money::all(&line.text)
                .into_iter()
                .chain(at.and_then(|_| money::whole(&line.text)))
                .find(|m| {
                    !m.cut && m.hundredths == hundredths && currency::of(self, &m.signs).as_deref() == Some(code)
                })?;
            // The sum of a page is not what the paper comes to.
            (at.is_some() || !self.is_part((line.page, line.row))).then(|| line.place(found.bytes))
        })
    }

    /// The letters and digits of a row, without what stands between them.
    fn row(&self, at: (u32, u32)) -> String {
        let cells = self.lines.iter().filter(|l| (l.page, l.row) == at);
        cells.map(|l| letters(&l.text)).collect()
    }

    /// Whether a row tells what only some of the lines come to.
    pub(super) fn is_part(&self, at: (u32, u32)) -> bool {
        let row = self.row(at);
        money::SUMS_OF_PARTS.iter().any(|w| row.contains(w))
    }

    /// Whether these words stand in one of these rows.
    pub(super) fn says(&self, rows: &[(u32, u32)], words: &str) -> bool {
        let rows: String = rows.iter().map(|&at| self.row(at)).collect();
        rows.contains(&letters(words))
    }

    pub(super) fn beside_price(&self, price: &Place, name: &str) -> bool {
        let wanted = letters(name);
        let [x, y] = price.quad[0];
        self.lines.iter().enumerate().any(|(i, line)| {
            if line.page != price.page || line.quad[1][0] > x || (line.top() - y).abs() > 0.002 {
                return false;
            }
            let mut text = String::new();
            for cell in &self.lines[i..] {
                if cell.page != line.page
                    || cell.row > line.row.saturating_add(2)
                    || cell.top() < y - 0.002
                    || cell.top() > y + 0.05
                    || cell.row != line.row
                        && self.lines.iter().any(|other| {
                            other.page == cell.page
                                && other.quad[0][0] >= cell.quad[1][0]
                                && (other.top() - cell.top()).abs() < 0.002
                                && !money::all(&other.text).is_empty()
                        })
                {
                    break;
                }
                if cell.row == line.row
                    && cell.quad[0][0] <= x
                    && cell.quad[1][0] >= x
                    && cell.text.chars().all(|c| c.is_ascii_digit() || " .,€$".contains(c))
                {
                    continue;
                }
                if cell.quad[1][0] > x || !money::all(&cell.text).is_empty() {
                    break;
                }
                text.push_str(&letters(&cell.text));
                if text.contains(&wanted) {
                    return true;
                }
                if !wanted.starts_with(&text) {
                    let Some((_, sku)) = cell.text.rsplit_once(' ') else {
                        break;
                    };
                    if !(8..=14).contains(&sku.len()) || !sku.bytes().all(|c| c.is_ascii_digit()) {
                        break;
                    }
                    text.truncate(text.len() - sku.len());
                    if text.len() < 8 || !wanted.starts_with(&text) {
                        break;
                    }
                }
            }
            false
        })
    }

    pub(super) fn has_date(&self) -> bool {
        self.lines.iter().any(|l| dates::any(&l.text))
    }

    pub(super) fn year_is_period(&self) -> bool {
        kind(self).0 == "Tax form"
            || pay_slip::matches(self)
            || self
                .lines
                .iter()
                .any(|line| line.low.trim() == "w-2" || pay_slip::heading(line.low.trim()))
    }

    pub(super) fn has_amount(&self) -> bool {
        self.lines.iter().any(|l| !money::all(&l.text).is_empty())
    }

    pub(super) fn has_price(&self, row: (u32, u32)) -> bool {
        self.lines
            .iter()
            .filter(|l| (l.page, l.row) == row)
            .any(|l| !money::all(&l.text).is_empty())
    }

    pub(super) fn item_price(&self, row: (u32, u32)) -> bool {
        let label: String = self.row(row).chars().filter(|c| c.is_alphabetic()).collect();
        matches!(label.as_str(), "" | "price" | "itemprice" | "unitprice")
    }

    pub(super) fn settled_folio(&self, code: &str, total: i64) -> Option<(usize, f32)> {
        if total <= 0
            || self.total != 1
            || self.has("hotel") == 0
            || self.has("room") == 0
            || self.has("credit card") == 0
            || currency::of(self, &[]).as_deref() != Some(code)
        {
            return None;
        }
        let debit = self
            .lines
            .iter()
            .find(|l| l.text.strip_prefix("Debit ") == Some(code))?;
        let credit = self
            .lines
            .iter()
            .find(|l| l.row == debit.row && l.text.strip_prefix("Credit ") == Some(code))?;
        if debit.quad[1][0] >= credit.quad[0][0] {
            return None;
        }
        let boundary = (debit.quad[1][0] + credit.quad[0][0]) / 2.;
        let rows: Vec<_> = self.lines.chunk_by(|a, b| a.row == b.row).collect();
        let mut totals = rows
            .iter()
            .enumerate()
            .filter(|(_, cells)| cells.len() == 3 && cells[0].low == "total" && !money::all(&cells[1].text).is_empty());
        let (i, cells) = totals.next()?;
        let value = |l: &Line| {
            let [m] = &money::all(&l.text)[..] else { return None };
            if m.cut || currency::of(self, &m.signs).as_deref() != Some(code) {
                return None;
            }
            money::minor_units(m.hundredths, crate::wire::scale(code))
        };
        if totals.next().is_some()
            || cells[0].row <= debit.row
            || cells[1].quad[1][0] >= boundary
            || cells[2].quad[0][0] <= boundary
            || value(&cells[1])? != total
            || value(&cells[2])? != total
        {
            return None;
        }
        let after = &rows[i + 1..];
        let mut balance = after.iter().flat_map(|r| r.iter());
        let label = balance.next()?;
        if !matches!(label.low.as_str(), "balance" | "balance to" | "balance to pay") {
            return None;
        }
        if label.low == "balance to" && balance.next()?.low != "pay" {
            return None;
        }
        let zero = balance.next()?;
        if !zero.text.trim_start().starts_with('0') || value(zero)? != 0 {
            return None;
        }
        let mut transactions: Vec<_> = after
            .iter()
            .flat_map(|r| r.windows(2))
            .filter(|pair| pair[0].low == "transaction amount")
            .filter_map(|pair| value(&pair[1]))
            .collect();
        let mut payments = 0i64;
        static MASK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[Xx*]{4,}[0-9]{4}$").unwrap());
        for (n, row) in rows[..i].iter().enumerate() {
            if row[0].row <= debit.row {
                continue;
            }
            if row.iter().any(|l| l.low.starts_with("gross ")) {
                break;
            }
            for cell in row
                .iter()
                .filter(|l| l.quad[0][0] > boundary && l.text.contains(|c: char| c.is_ascii_digit()))
            {
                let credit = value(cell)?;
                if credit <= 0 {
                    return None;
                }
                let labelled = row.iter().any(|l| l.low == "credit card");
                if !labelled
                    && (!rows[n.checked_sub(1)?].iter().any(|l| MASK.is_match(&l.text))
                        || row.iter().any(|l| l.text.chars().any(char::is_alphabetic)))
                {
                    return None;
                }
                if let Some(matched) = transactions.iter().position(|&amount| amount == credit) {
                    transactions.swap_remove(matched);
                } else if !labelled {
                    return None;
                }
                payments = payments.checked_add(credit)?;
            }
        }
        if payments != total {
            return None;
        }
        after
            .iter()
            .any(|r| r.len() == 2 && r[0].low == "total gross" && value(&r[1]) == Some(total))
            .then_some((i + 1, boundary))
    }

    /// Whether a name stands where a paper names the one it was sent to: in a greeting, or first of all above an address
    /// when another address or the likely sender stands further up.
    pub(super) fn is_addressed_to(&self, name: &str, sender: Option<&Place>) -> bool {
        if postcard::addresses(&self.lines).is_some_and(|a| a.is_recipient(name)) {
            return true;
        }
        static GREETING: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^\s*(?:dear|to|(?:bill|ship|sold) to|attn|尊敬的|親愛的(?:客戶)?|亲爱的)\b[\s:.]*")
                .expect("a valid pattern")
        });
        static POSTCODE: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\bp\.?\s?o\.? box\b|\b[A-Z]{2}\s+\d{5}\b|〒").expect("a valid pattern"));
        let wanted = letters(name);
        let greeted = self.lines.iter().any(|line| {
            let rest = GREETING.replace(&line.low, "");
            let behind = letters(&rest).strip_prefix(&wanted).map(str::to_owned);
            behind.is_some_and(|behind| {
                behind.is_empty() && rest.len() < line.low.len()
                    || ["様", "女士", "先生", "小姐", "您好"]
                        .iter()
                        .any(|w| behind.starts_with(w))
            })
        });
        let first = self.lines.iter().position(|line| letters(&line.text).contains(&wanted));
        greeted
            || first.is_some_and(|at| {
                let line = &self.lines[at];
                let address = |lines: &[Line]| lines.iter().any(|l| POSTCODE.is_match(&l.text));
                let above = sender.is_some_and(|s| s.page == line.page && s.quad[0][1] < line.top());
                letters(&line.text) == wanted
                    && address(&self.lines[at + 1..self.lines.len().min(at + 4)])
                    && (above || address(&self.lines[..at]))
            })
    }

    pub(super) fn locate(&self, field: Field, value: &str) -> Option<Place> {
        match field {
            Field::Date => dates::locate_written(self, value.parse().ok()?),
            Field::Due => dates::locate_due(self, value.parse().ok()?),
            Field::Ends => dates::locate(self, value.parse().ok()?),
            Field::Amount | Field::Gross => {
                let (code, minor) = crate::wire::parse_money(value)?;
                self.amount_on(None, code, minor)
            }
            _ => {
                let wanted = letters(value);
                let lower = value.to_ascii_lowercase();
                if wanted.is_empty() {
                    return None;
                }
                // "IRS" does not stand in "first". Longer names may, because the reader loses spaces.
                let short = wanted.is_ascii() && wanted.len() < 6;
                let has = |text: &str| {
                    if !short {
                        return letters(text).contains(&wanted);
                    }
                    let words = text.split(|c: char| !c.is_alphanumeric()).map(letters);
                    let words: Vec<String> = words.filter(|w| !w.is_empty()).collect();
                    (1..=wanted.len()).any(|n| words.windows(n).any(|some| some.concat() == wanted))
                };
                // A sender has a line of its own or begins one. In the middle of a sentence it is only spoken of.
                let fits = |line: &Line| {
                    field != Field::Sender
                        || line.text.chars().count() <= 60
                        || letters(&line.text).starts_with(&wanted)
                };
                let in_a_line = self
                    .lines
                    .iter()
                    .find(|line| fits(line) && has(&line.text))
                    .map(|line| {
                        let at = line.low.find(&lower);
                        at.map_or_else(|| line.whole(), |at| line.place(at..at + value.len()))
                    });
                in_a_line.or_else(|| {
                    // A name can go on in the next cell or line.
                    let mut two = self.lines.windows(2).filter(|l| l[0].page == l[1].page && fits(&l[0]));
                    two.find(|l| !has(&l[1].text) && has(&format!("{} {}", l[0].text, l[1].text)))
                        .map(|l| l[0].whole())
                })
            }
        }
    }
}

/// Whether one name is the other one or a part of it, whatever stands between the letters.
pub(super) fn is_part_of(name: &str, other: &str) -> bool {
    letters(other).contains(&letters(name))
}

fn letters(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

fn height(quad: Quad, ratio: f32) -> f32 {
    let (x, y) = (quad[3][0] - quad[0][0], (quad[3][1] - quad[0][1]) * ratio);
    (x * x + y * y).sqrt()
}

#[cfg(test)]
pub(crate) fn printed_date(from: &ToTag) -> Option<Guess> {
    let paper = Paper::new(from);
    if let Some(guesses) = reference::read(&paper) {
        return guesses.into_iter().find(|g| g.field == Field::Date);
    }
    let (date, sure, place) = dates::written(&paper)?;
    Some(found(Field::Date, date.to_string(), sure, Some(place)))
}

/// Every day on the paper that can be the one on which it was made.
pub(crate) fn possible_dates(from: &ToTag) -> Vec<crate::date::Date> {
    dates::possible(&Paper::new(from))
}

pub(crate) fn tag(from: &ToTag) -> (Vec<Guess>, Option<Bill>, Option<crate::wire::Paystub>) {
    let paper = Paper::new(from);
    if let Some((guesses, stub)) = pay_slip::read(&paper) {
        return (guesses, None, Some(stub));
    }
    if let Some(card) = postcard::read(&paper, postcard::is_chaos(from)) {
        return (card, None, None);
    }
    if let Some(reference) = reference::read(&paper) {
        return (reference, None, None);
    }
    let (mut kind, mut kind_sure, mut kind_place) = kind(&paper);
    if kind_sure < 0.65 && paper.flow() == transaction::Flow::Refund {
        (kind, kind_sure, kind_place) = ("Receipt", 0.7, None);
    }
    let (bill, open) = bill::bill(&paper).unzip();
    let adds_up = bill.as_ref().is_some_and(Bill::adds_up);
    if adds_up && kind_sure < 0.65 && bill.as_ref().is_some_and(|b| b.lines.len() > 1) {
        // Few tills print the word receipt, but lines that come to a total say it too.
        let due = dates::due(&paper).is_some();
        (kind, kind_sure, kind_place) = (if due { "Bill" } else { "Receipt" }, 0.7, None);
    }
    // A bank's statement has amounts too. It is a bill only when they come to a total.
    let bill = bill.filter(|_| matches!(kind, "Bill" | "Receipt") || (kind == "Statement" && adds_up));
    let thing = matches!(kind, "Manual" | "Datasheet");
    let mut guesses = vec![found(Field::Kind, kind.into(), kind_sure, kind_place)];
    if matches!(kind, "Bill" | "Receipt") {
        guesses.extend(printed_number(&from.pages, None));
    }
    let sender = sender(&paper);
    let heading = heading(&paper, sender.as_ref());
    let model = model(&paper, thing);
    let name = sender.as_ref().map(|s| tidy(&s.value));

    let date = if kind == "Payment" {
        payments::notice_date(&paper)
    } else {
        dates::written(&paper).map(|(date, sure, place)| found(Field::Date, date.to_string(), sure, Some(place)))
    };
    guesses.push(date.unwrap_or_else(|| absent(Field::Date, !thing && !matches!(kind, "Note" | "Tax form"))));
    if thing {
        guesses.extend(sender.map(|s| found(Field::Maker, tidy(&s.value), s.sure * 0.9, s.place)));
    } else {
        guesses.push(sender.map_or_else(
            || absent(Field::Sender, kind != "Note"),
            |s| found(Field::Sender, tidy(&s.value), s.sure, s.place),
        ));
    }
    if thing || kind == "Warranty" {
        guesses.extend(model.clone());
    }
    let amount = match kind {
        "Payment" => {
            Some(payments::transfer_amount(&paper).unwrap_or_else(|| absent(Field::Amount, paper.has_amount())))
        }
        "Bill" | "Receipt" | "Statement" | "Tax form" => money::total(&paper),
        _ => None,
    };
    let amount = match (amount, bill.as_ref().and_then(money::of_bill)) {
        (Some(told), Some(sum)) if told.value == sum.value => Some(if told.sure < sum.sure { sum } else { told }),
        // Two amounts are called the total. "Amount due" says more than a sum, and a sum more than "total".
        (Some(told), Some(sum)) => Some(money::doubted(if told.sure >= 0.9 { told } else { sum })),
        (told, sum) => told.or(sum),
    };
    let amount = if matches!(kind, "Bill" | "Receipt") {
        paper.full_price(bill.as_ref()).or(amount)
    } else {
        amount
    };
    let amount = if open == Some(true) {
        amount.map(money::doubted)
    } else {
        amount
    };
    guesses.extend(amount.clone());
    let due = (!matches!(kind, "Receipt" | "Payment" | "Manual" | "Datasheet"))
        .then(|| dates::due(&paper))
        .flatten();
    guesses.extend(
        due.clone()
            .map(|(date, sure, place)| found(Field::Due, date.to_string(), sure, Some(place))),
    );

    let model = model.and_then(|m| m.value);
    let (title, title_sure, title_place) = match (&heading, &name) {
        (Some(h), Some(name)) if h.generic => (format!("{}, {name}", h.value), 0.7, h.place.clone()),
        (Some(h), _) => (h.value.clone(), h.sure, h.place.clone()),
        (None, Some(name)) => (format!("{kind}, {name}"), 0.5, None),
        (None, None) => (kind.to_owned(), 0.3, None),
    };
    let summary = summary(
        kind,
        &title,
        name.as_deref(),
        model.as_deref(),
        amount.as_ref(),
        due.as_ref().map(|d| d.0),
    );
    guesses.push(found(Field::Title, title, title_sure, title_place));
    guesses.push(found(Field::Summary, summary, title_sure.min(kind_sure), None));
    (guesses, bill, None)
}

fn found(field: Field, value: String, sure: f32, place: Option<Place>) -> Guess {
    Guess {
        field,
        state: State::Found,
        value: Some(value),
        sure: (sure.clamp(0.0, 1.0) * 100.0).round() / 100.0,
        place,
    }
}

pub(super) fn absent(field: Field, expected: bool) -> Guess {
    let state = if expected { State::Missing } else { State::None };
    Guess {
        field,
        state,
        value: None,
        sure: if expected { 0.5 } else { 0.8 },
        place: None,
    }
}

/// Words that say the kind, and how much they say. A heading says more than a sentence.
const KIND_WORDS: &[(&str, &str, f32)] = &[
    ("Bill", "invoice", 3.0),
    ("Bill", "bill", 1.5),
    ("Bill", "amount due", 2.0),
    ("Bill", "total due", 2.0),
    ("Bill", "balance due", 2.0),
    ("Bill", "please pay", 1.5),
    ("Bill", "pay by", 1.5),
    ("Bill", "citation", 2.0),
    ("Bill", "請求書", 3.0),
    ("Bill", "支払期限", 2.0),
    ("Bill", "账单", 3.0),
    ("Bill", "應繳", 2.0),
    ("Bill", "应缴", 2.0),
    ("Receipt", "receipt", 3.0),
    ("Receipt", "change", 0.5),
    ("Receipt", "subtotal", 1.0),
    ("Receipt", "visa", 1.0),
    ("Receipt", "cash", 1.0),
    ("Receipt", "approved", 1.0),
    ("Receipt", "clerk", 1.5),
    ("Receipt", "sale", 0.7),
    ("Receipt", "paid", 0.7),
    ("Receipt", "returns within", 1.0),
    ("Receipt", "領収", 3.5),
    ("Receipt", "收据", 3.0),
    ("Receipt", "发票", 2.0),
    ("Receipt", "お釣り", 2.0),
    ("Statement", "statement", 3.0),
    ("Statement", "explanation of benefits", 4.0),
    ("Statement", "this is not a bill", 4.0),
    ("Statement", "opening balance", 2.0),
    ("Statement", "closing balance", 2.0),
    ("Statement", "ending balance", 2.0),
    ("Statement", "account summary", 2.0),
    ("Statement", "对账单", 3.0),
    ("Statement", "明細書", 2.5),
    ("Letter", "dear ", 3.0),
    ("Letter", "sincerely", 2.0),
    ("Letter", "notice", 1.5),
    ("Letter", "regards", 1.5),
    ("Letter", "お知らせ", 3.0),
    ("Letter", "拝啓", 3.0),
    ("Letter", "申し上げます", 1.5),
    ("Letter", "親愛的", 3.0),
    ("Letter", "尊敬的", 3.0),
    ("Letter", "通知", 2.0),
    ("Letter", "敬上", 1.5),
    ("Letter", "敬祝", 1.5),
    ("Contract", "agreement", 3.0),
    ("Contract", "contract", 2.5),
    ("Contract", "lease", 2.5),
    ("Contract", "policy", 1.0),
    ("Contract", "between", 0.5),
    ("Contract", "terms", 0.7),
    ("Contract", "契約書", 4.0),
    ("Contract", "合同", 4.0),
    ("Contract", "甲方", 1.5),
    ("Contract", "the parties", 1.5),
    ("Tax form", "form 10", 5.0),
    ("Tax form", "form w-", 5.0),
    ("Tax form", "internal revenue service", 2.0),
    ("Tax form", "calendar year", 2.0),
    ("Tax form", "omb no", 2.0),
    ("Tax form", "wage and tax", 4.0),
    ("Tax form", "源泉徴収", 5.0),
    ("Tax form", "tax return", 1.0),
    ("Warranty", "warranty", 4.0),
    ("Warranty", "guarantee", 2.0),
    ("Warranty", "保証書", 5.0),
    ("Warranty", "保修", 3.5),
    ("Certificate", "certificate", 4.0),
    ("Certificate", "registration", 2.5),
    ("Certificate", "permit", 2.5),
    ("Certificate", "certifies", 2.0),
    ("Certificate", "member id", 1.0),
    ("Certificate", "証明書", 4.0),
    ("Certificate", "证书", 4.0),
    ("Certificate", "valid until", 1.0),
    ("Certificate", "vaccination", 1.5),
    ("Report", "report", 2.5),
    ("Report", "results", 2.0),
    ("Report", "inspection", 2.0),
    ("Report", "reference range", 3.0),
    ("Report", "prescription", 2.0),
    ("Report", "findings", 1.5),
    ("Report", "体检", 4.0),
    ("Report", "検査結果", 4.0),
    ("Report", "参考范围", 3.0),
    ("Report", "transcript", 3.0),
    ("Manual", "user manual", 6.0),
    ("Manual", "owner's manual", 6.0),
    ("Manual", "instruction manual", 6.0),
    ("Manual", "user guide", 6.0),
    ("Manual", "quick guide", 6.0),
    ("Manual", "quick start", 6.0),
    ("Manual", "instruction book", 6.0),
    ("Manual", "installation guide", 6.0),
    ("Manual", "operating instructions", 6.0),
    ("Manual", "assembly", 2.5),
    ("Manual", "table of contents", 2.0),
    ("Manual", "safety instructions", 2.0),
    ("Manual", "troubleshooting", 2.5),
    ("Manual", "read this manual", 3.0),
    ("Manual", "取扱説明書", 6.0),
    ("Manual", "说明书", 6.0),
    ("Manual", "使用手册", 6.0),
    ("Manual", "guide to", 2.0),
    ("Manual", "ingredients", 2.0),
    ("Datasheet", "datasheet", 6.0),
    ("Datasheet", "data sheet", 6.0),
    ("Datasheet", "technical data", 3.0),
    ("Datasheet", "electrical characteristics", 4.0),
    ("Datasheet", "absolute maximum", 4.0),
    ("Datasheet", "データシート", 6.0),
    ("Datasheet", "规格书", 6.0),
];

fn kind(paper: &Paper) -> (&'static str, f32, Option<Place>) {
    if let Some((kind, place)) = payments::notice(paper) {
        return (kind, 0.9, Some(place));
    }
    let usual = usual_size(paper);
    let mut scores: Vec<(&str, f32, Option<Place>, f32)> = vec![];
    for &(kind, word, weight) in KIND_WORDS {
        // Only the first few times count, or a long text about bills would become one.
        for line in paper.lines.iter().filter(|l| l.low.contains(word)).take(2) {
            let big =
                line.size > usual * 1.25 || (line.text.chars().count() < 40 && line.top() < 0.25 && line.page == 1);
            let score = weight * if big { 2.0 } else { 0.6 };
            let at = line.low.find(word).unwrap_or(0);
            let place = line.place(at..at + word.len());
            match scores.iter_mut().find(|s| s.0 == kind) {
                Some(s) => {
                    s.1 += score;
                    if score > s.3 {
                        (s.2, s.3) = (Some(place), score);
                    }
                }
                None => scores.push((kind, score, Some(place), score)),
            }
        }
    }
    if paper.total > 12 {
        for s in &mut scores {
            if matches!(s.0, "Manual" | "Datasheet") {
                s.1 *= 1.5;
            }
        }
    }
    scores.sort_by(|a, b| b.1.total_cmp(&a.1));
    let words: usize = paper.lines.iter().map(|l| l.text.split_whitespace().count()).sum();
    let second = scores.get(1).map_or(0.0, |s| s.1);
    match scores.into_iter().next() {
        Some((kind, score, place, _)) if score >= 1.5 => {
            // A clear winner with a strong word is worth much, two equal ones are a coin toss.
            let strength = (score / 6.0).min(1.0);
            let lead = (score - second) / score;
            (kind, 0.4 + 0.3 * strength + 0.28 * lead * strength, place)
        }
        _ if words < 60 => ("Note", 0.6, None),
        _ => ("Letter", 0.4, None),
    }
}

/// The size of most of the text.
fn usual_size(paper: &Paper) -> f32 {
    let mut sizes: Vec<(f32, usize)> = paper.lines.iter().map(|l| (l.size, l.text.chars().count())).collect();
    sizes.sort_by(|a, b| a.0.total_cmp(&b.0));
    let half = sizes.iter().map(|s| s.1).sum::<usize>() / 2;
    let mut seen = 0;
    sizes
        .iter()
        .find(|s| {
            seen += s.1;
            seen >= half
        })
        .map_or(10.0, |s| s.0)
}

struct Name {
    value: String,
    sure: f32,
    place: Option<Place>,
}

static COMPANY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\b(inc|llc|ltd|corp|co|company|bank|credit union|insurance|utilities|energy|power|water|clinic|hospital|veterinary|dental|dentist|pharmacy|labs?|office|department|agency|city of|county|state|university|college|school|services?|billing|group|center|centre|motors|auto|repair|property|properties|management|mobile|wireless|internet|cable|plan|health|store|shop|market|hardware|appliances|society|association|registry|rescue|studio|hotel|airlines?|storage|training|tolls?|legal|law|partners|solutions|systems|electric|gas|telecom|foundation|authority)\b|株式会社|有限会社|会社|銀行|病院|クリニック|市役所|区役所|ホテル|有限公司|公司|医院|中心|银行|商行|大学|協会|事務所|文具店|商店|店$",
    )
    .expect("a valid pattern")
});
static ON_BEHALF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:invoice for|on behalf of|for services (?:by|of|provided by)|services by|because|provided by|billing for)\s+((?:[A-Z][\w.&'-]*\s?){2,5}?)(?:,| took| -|\.|$)")
        .expect("a valid pattern")
});
static ADDRESS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\d+\s+\w+|\bp\.?\s?o\.? box\b|\b[A-Z]{2}\s+\d{5}\b|〒|\(\d{3}\)|\d{3}-\d{4}|電話|电话|客服|^\d|^no\b|page \d|@|https?:|www\.")
        .expect("a valid pattern")
});
static NAME_BOX: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(?:\w{1,2}\s+)?(?:payer|filer|employer|lender|recipient's/lender|issuer|insurer)\b")
        .expect("a valid pattern")
});

fn sender(paper: &Paper) -> Option<Name> {
    let addresses = postcard::addresses(&paper.lines);
    if let Some(sender) = addresses.as_ref().and_then(|a| a.sender()) {
        return Some(sender);
    }
    let usual = usual_size(paper);
    // A tax office's form is sent by the bank or the employer that filled it in.
    let mut boxes: Vec<(usize, &Line)> = paper
        .lines
        .iter()
        .enumerate()
        .filter(|(_, l)| NAME_BOX.is_match(&l.low) && (l.low.contains("name") || l.low.contains("provider")))
        .collect();
    // On an insurer's form the employer is only mentioned.
    boxes.sort_by_key(|(_, l)| l.low.contains("employer"));
    if let Some(&(at, label)) = boxes.first() {
        let next = paper.lines.iter().skip(at + 1).find(|l| {
            l.top() > label.top()
                && l.quad[0][0] < label.quad[1][0]
                && (l.quad[0][0] - label.quad[0][0]).abs() < 0.08
                && l.text.len() > 3
        });
        if let Some(line) = next {
            return Some(Name {
                value: line.text.trim().into(),
                sure: 0.8,
                place: Some(line.whole()),
            });
        }
    }
    for line in &paper.lines {
        if let Some(found) = ON_BEHALF.captures(&line.text).and_then(|c| c.get(1))
            && COMPANY.is_match(found.as_str())
        {
            let value = found.as_str().trim_end().to_owned();
            let end = found.start() + value.len();
            return Some(Name {
                value,
                sure: 0.75,
                place: Some(line.place(found.start()..end)),
            });
        }
    }
    if let [from, sent, subject, ..] = &paper.lines[..]
        && from.page == 1
        && subject.page == 1
        && sent.text.starts_with("Sent: ")
        && subject.text.starts_with("Subject: ")
        && let Some(value) = from.text.strip_prefix("From: ")
        && let Some((name, address)) = value.rsplit_once(" <")
        && address.contains('@')
        && address.ends_with('>')
        && !name.trim().is_empty()
        && from.sure >= crate::wire::SURE
    {
        return Some(Name {
            value: name.to_owned(),
            sure: 0.75,
            place: Some(from.place(6..6 + name.len())),
        });
    }
    let mut best: Option<(f32, Name)> = None;
    for line in paper.first_page() {
        if addresses.as_ref().is_some_and(|a| a.is_recipient(&line.text)) {
            continue;
        }
        let text = line.text.trim();
        // "Stowaway Storage · 2 Cannery Road" and "Alderfinch Property, 3 Juniper Court" begin with the name.
        let mut head = text
            .split(['·', '|'])
            .next()
            .unwrap_or(text)
            .trim()
            .trim_end_matches(['-', ',']);
        if let Some((first, _)) = head.split_once(", ")
            && COMPANY.is_match(first)
        {
            head = first;
        }
        let low = head.to_ascii_lowercase();
        if !(2..=60).contains(&head.chars().count())
            || ADDRESS.is_match(head)
            || is_heading_word(&low)
            || dates::any(head)
        {
            continue;
        }
        let company = COMPANY.is_match(head);
        let times = paper.has(&low);
        let mut score = 0.0;
        score += if company { 2.0 } else { 0.0 };
        score += if line.top() < 0.12 {
            1.5
        } else if line.top() < 0.25 {
            0.7
        } else {
            0.0
        };
        score += ((line.size / usual - 1.0) * 2.0).clamp(0.0, 1.6);
        score += if times > 1 { 1.2 } else { 0.0 };
        score -= if head.ends_with(['.', ':', '。']) { 2.0 } else { 0.0 };
        score -= if low.starts_with("dear") || head.contains('様') || head.contains("女士") || head.contains("小姐")
        {
            4.0
        } else {
            0.0
        };
        score -= if head.split_whitespace().count() > 7 { 1.5 } else { 0.0 };
        if best.as_ref().is_none_or(|b| score > b.0) {
            let sure = (0.25 + score * 0.13).min(0.93) * line.sure.max(0.6);
            best = Some((
                score,
                Name {
                    value: head.into(),
                    sure,
                    place: Some(line.place(0..line.text.find(head).unwrap_or(0) + head.len())),
                },
            ));
        }
    }
    best.filter(|b| b.0 >= 1.5).map(|b| b.1)
}

/// Words that head a paper and are no name. "Billing" may well be part of one.
fn is_heading_word(low: &str) -> bool {
    const WORDS: [&str; 17] = [
        "invoice",
        "receipt",
        "statement",
        "bill",
        "notice",
        "certificate",
        "agreement",
        "warranty",
        "report",
        "form",
        "estimate",
        "explanation",
        "manual",
        "guide",
        "datasheet",
        "summary",
        "contents",
    ];
    const PARTS: [&str; 18] = [
        "data sheet",
        "policy no",
        "account no",
        "領収書",
        "請求書",
        "領 収 書",
        "お知らせ",
        "契約書",
        "保証書",
        "説明書",
        "账单",
        "合同",
        "保修卡",
        "通知",
        "报告",
        "说明书",
        "收据",
        "minutes of",
    ];
    low.split(|c: char| !c.is_alphanumeric())
        .any(|word| WORDS.contains(&word))
        || PARTS.iter().any(|p| low.contains(p))
}

struct Heading {
    value: String,
    sure: f32,
    place: Option<Place>,
    /// It only says the kind, such as "Invoice".
    generic: bool,
}

const ENDINGS: [&str; 8] = [
    "sincerely",
    "best regards",
    "kind regards",
    "regards",
    "yours",
    "thank you",
    "敬具",
    "此致",
];

fn heading(paper: &Paper, sender: Option<&Name>) -> Option<Heading> {
    static SUBJECT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?i)^(?:subject|re|about|主旨|件名)\s*[::]\s*(.{4,})").expect("a valid pattern"));
    for line in paper.first_page() {
        if let Some(found) = SUBJECT.captures(&line.text).and_then(|c| c.get(1)) {
            let place = Some(line.place(found.range()));
            return Some(Heading {
                value: found.as_str().trim().into(),
                sure: 0.85,
                place,
                generic: false,
            });
        }
    }
    let usual = usual_size(paper);
    let from = sender.map(|s| s.value.to_ascii_lowercase()).unwrap_or_default();
    let mut best: Option<(f32, &Line)> = None;
    // Below the greeting at the end stands a signature, which is often bigger than the subject.
    let end = paper
        .first_page()
        .find(|l| ENDINGS.iter().any(|e| l.low.starts_with(e)))
        .map_or(0.6, Line::top);
    for line in paper.first_page().filter(|l| l.top() < end.min(0.6)) {
        let letterhead = line.top() < 0.16 && COMPANY.is_match(&line.text) && !is_heading_word(&line.low);
        if letterhead {
            continue;
        }
        let count = line.text.trim().chars().count();
        if !(4..=90).contains(&count)
            || line.low.contains(&from) && !from.is_empty()
            || ADDRESS.is_match(line.text.trim())
            || dates::only(&line.text)
        {
            continue;
        }
        let mut score = (line.size / usual - 1.0).clamp(0.0, 1.2) * 2.0;
        score += if is_heading_word(&line.low) && count < 50 {
            0.8
        } else {
            0.0
        };
        score -= if line.text.trim().ends_with(['.', '。', ':']) {
            1.0
        } else {
            0.0
        };
        score -= if line.low.starts_with("dear") || line.text.contains('様') {
            3.0
        } else {
            0.0
        };
        // "Invoice no. 88-20417" is a number and no title.
        let digits = line.text.chars().filter(char::is_ascii_digit).count();
        score -= if digits * 3 > count { 1.5 } else { 0.0 };
        if best.is_none_or(|b| score > b.0) {
            best = Some((score, line));
        }
    }
    let (score, line) = best.filter(|b| b.0 > 0.25)?;
    let value = line.text.trim().to_owned();
    let generic = is_heading_word(&line.low) && value.split_whitespace().count() <= 3 && value.is_ascii();
    Some(Heading {
        value: tidy(&value),
        sure: (0.55 + score * 0.12).min(0.85),
        place: Some(line.whole()),
        generic,
    })
}

fn model(paper: &Paper, thing: bool) -> Option<Guess> {
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:\bmodel(?: (?:no\.?|number|name))?|型番|型号|型號|品番)\s*[::.]?\s*([A-Z0-9][\w/.+-]*(?: ?[\w/.+-]*\d[\w/.+-]*)?)?")
            .expect("a valid pattern")
    });
    static CODE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b[A-Z][A-Za-z]{0,7}[- ]?\d[A-Z0-9/-]*\b").expect("a valid pattern"));
    for (at, line) in paper.lines.iter().enumerate() {
        let Some(found) = LABEL.captures(&line.text) else {
            continue;
        };
        if let Some(value) = found
            .get(1)
            .filter(|v| v.as_str().contains(|c: char| c.is_ascii_digit()))
        {
            return Some(found_model(value.as_str(), 0.88, line.place(value.range())));
        }
        let beside = paper
            .lines
            .get(at + 1)
            .filter(|l| l.page == line.page && l.row == line.row && line.text.chars().count() < 16);
        if let Some(next) = beside {
            let value = next.text.split(',').next().unwrap_or(&next.text).trim();
            return Some(found_model(
                value,
                0.85,
                next.place(0..next.text.find(value).unwrap_or(0) + value.len()),
            ));
        }
    }
    // The biggest line of a manual with something like a type number in it.
    let titled = paper
        .first_page()
        .filter(|l| CODE.is_match(&l.text))
        .max_by(|a, b| a.size.total_cmp(&b.size));
    let (line, code) = titled.filter(|_| thing).and_then(|l| Some((l, CODE.find(&l.text)?)))?;
    Some(found_model(code.as_str(), 0.6, line.place(code.range())))
}

fn found_model(value: &str, sure: f32, place: Place) -> Guess {
    found(
        Field::Model,
        value.trim_end_matches(['.', ',']).into(),
        sure,
        Some(place),
    )
}

/// A name in capitals is written the usual way.
fn tidy(name: &str) -> String {
    let letters = name.chars().filter(char::is_ascii_alphabetic).count();
    if letters < 5 || name.chars().any(|c| c.is_ascii_lowercase()) {
        return name.trim().into();
    }
    name.split_whitespace()
        .map(|word| {
            let mut letters = word.chars();
            letters.next().map_or(String::new(), |first| {
                format!("{first}{}", letters.as_str().to_ascii_lowercase())
            })
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn summary(
    kind: &str,
    title: &str,
    name: Option<&str>,
    model: Option<&str>,
    amount: Option<&Guess>,
    due: Option<crate::date::Date>,
) -> String {
    let mut out = kind.to_owned();
    if matches!(kind, "Manual" | "Datasheet") {
        let thing: Vec<&str> = [name, model].into_iter().flatten().collect();
        if thing.is_empty() {
            out += &format!(": {title}")
        } else {
            out += &format!(" for {}", thing.join(" "))
        }
        return out + ".";
    }
    if let Some(name) = name {
        out += &format!(" from {name}");
    }
    if !title.contains(kind) && Some(title) != name {
        out += &format!(": {title}");
    }
    if let Some(amount) = amount.and_then(|a| a.value.as_deref()) {
        out += &format!(", {} {}", &amount[..3], &amount[3..]);
    }
    if let Some(due) = due {
        out += &format!(", due {}", due.label());
    }
    out + "."
}

#[cfg(test)]
mod tests {
    use super::*;
    use page_reader::{Page, Source};

    /// What is guessed for a paper with these lines below each other, and whether it is sure.
    fn guess(field: Field, lines: &[&str]) -> (Option<String>, bool) {
        let line = |(row, text): (usize, &&str)| {
            let (top, bottom) = (0.1 + row as f32 * 0.04, 0.12 + row as f32 * 0.04);
            page_reader::Line {
                text: (*text).into(),
                sure: 1.0,
                quad: [[0.1, top], [0.9, top], [0.9, bottom], [0.1, bottom]],
                row: row as u32,
                edges: vec![],
            }
        };
        let page = Page {
            scan: None,
            number: 1,
            width: 612.0,
            height: 792.0,
            source: Source::Picture,
            lines: lines.iter().enumerate().map(line).collect(),
        };
        let (guesses, _, _) = tag(&ToTag {
            known: vec![],
            pages: vec![page],
            total: 1,
            arrived: "2026-12-29".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        });
        let guess = guesses.into_iter().find(|g| g.field == field).expect("a guess");
        (guess.value.clone(), !guess.unsure())
    }

    #[test]
    fn a_tax_or_payroll_year_is_not_the_issue_date() {
        for lines in [
            &["Form W-2", "2023", "Wage and Tax Statement"][..],
            &["W-2", "2023"],
            &["Pay slip", "2023"],
            &["Pay stub", "2023", "Net pay $50.00"],
        ] {
            assert_eq!(guess(Field::Date, lines).0, None, "{lines:?}");
        }
        assert_eq!(
            guess(Field::Date, &["Form W-2", "2023", "Issued: 2024-01-25"])
                .0
                .as_deref(),
            Some("2024-01-25")
        );
    }

    #[test]
    fn dates_keep_only_the_precision_on_the_page() {
        for (heading, printed, expected) in [
            ("User manual", "April 2023", "2023-04"),
            ("User manual", "April, 2023", "2023-04"),
            ("User manual", "04/2023", "2023-04"),
            ("User manual", "2023年4月", "2023-04"),
            ("User manual", "2023", "2023"),
            ("User manual", "Published: Apr. 2023", "2023-04"),
            ("Letter", "Date: 2023", "2023"),
            ("Statement", "Statement date: 2023-04", "2023-04"),
            ("Letter", "April 1, 2023", "2023-04-01"),
            ("Letter", "April 14, 2023", "2023-04-14"),
            ("Letter", "1 April 2023", "2023-04-01"),
            ("Letter", "2023年4月1日", "2023-04-01"),
            ("Letter", "2023-04-01", "2023-04-01"),
            ("Letter", "04/18/2023", "2023-04-18"),
            ("April 2023", "Date: 2023-04-12", "2023-04-12"),
            ("2023", "Date: April 1, 2023", "2023-04-01"),
        ] {
            let got = guess(Field::Date, &[heading, printed]);
            assert_eq!(got, (Some(expected.into()), true), "{printed}");
        }
        for other in [
            "© 2023",
            "Model 2023",
            "Tax year: 2023",
            "13/2023",
            "02/29/2023",
            "Total $2023",
            "Due April 2023",
        ] {
            assert_eq!(guess(Field::Date, &["User manual", other]).0, None, "{other}");
        }
        assert_eq!(
            guess(Field::Due, &["Invoice", "Due: April 2027"]),
            (Some("2027-04".into()), true)
        );
    }

    #[test]
    fn payment_deadlines_ignore_old_bills_and_flag_competing_dates() {
        let payment = "Payment due: 2027-01-25";
        let expected = Some("2027-01-25".to_owned());
        for printed in [
            "Last bill $50 Payment due: 2027-01-25",
            "Duedate01/25/2027",
            "Paymentdue: 2027-01-25",
            "Minimumpaymentdueby01/25/2027",
            "Totalamountdue01/25/2027",
            "Dueon01/25/2027",
            "Past 30 days: $0.00 Payment due: 2027-01-25",
            "支払期限 2027-01-25",
        ] {
            assert_eq!(
                guess(Field::Due, &["Invoice", printed]),
                (expected.clone(), true),
                "{printed}"
            );
        }
        assert_eq!(
            guess(
                Field::Due,
                &["Invoice", "Payment due January 2027", "Due date: 2027-01-25"]
            ),
            (expected.clone(), true)
        );
        for other in [
            "Previous amount due: 2026-11-11",
            "Previous minimum payment due date: 2026-11-11",
            "Membership dues: 2026-11-11",
            "Past due: 2026-11-11",
            "Past-due balance: 2026-11-11",
        ] {
            for lines in [["Invoice", other, payment], ["Invoice", payment, other]] {
                assert_eq!(guess(Field::Due, &lines), (expected.clone(), true), "{lines:?}");
            }
        }
        for other in ["Due: 2027-01-04", "Amount due: 2027-02-02"] {
            for lines in [["Invoice", other, payment], ["Invoice", payment, other]] {
                assert_eq!(guess(Field::Due, &lines), (expected.clone(), false), "{lines:?}");
            }
        }
        assert!(!guess(Field::Due, &["Invoice", payment, "Pay by 2027-01-26"]).1);
        assert_eq!(
            guess(Field::Due, &["Invoice", payment, "Pay by 2027-01-25"]),
            (expected, true)
        );
    }

    #[test]
    fn an_amount_is_sure_only_when_its_currency_is() {
        for (text, value) in [
            ("Amount due €12,34", "EUR12.34"),
            ("Amount due EUR 12.34", "EUR12.34"),
            ("Amount due $12.34 CAD", "CAD12.34"),
            ("合計 800円", "JPY800"),
        ] {
            assert_eq!(
                guess(Field::Amount, &["INVOICE", text]),
                (Some(value.into()), true),
                "{text}"
            );
        }
        // At home a bare "$" says enough, and an address elsewhere says something else.
        let amount = |lines: &[&str]| guess(Field::Amount, lines);
        assert_eq!(
            amount(&["INVOICE", "Amount due -$12.34"]),
            (Some("USD-12.34".into()), true)
        );
        let abroad = ["INVOICE", "12 Quay Rd, Victoria BC V8W 1A4", "Amount due $12.34"];
        assert_eq!(amount(&abroad), (Some("CAD12.34".into()), true));
        let between = [
            "INVOICE",
            "Victoria BC V8W 1A4",
            "Seattle, WA 98103",
            "Amount due $12.34",
        ];
        assert!(!amount(&between).1, "one of the two is the sender");
        assert!(
            !amount(&["INVOICE", "Amount due ¥1,234"]).1,
            "nobody at home pays with these"
        );
    }

    /// Cells are divided by "|", and "---" begins a page.
    fn table(rows: &[&str]) -> (Option<Bill>, Option<(String, bool)>) {
        let mut pages: Vec<Page> = vec![];
        let page = |number: usize| Page {
            scan: None,
            number: number as u32,
            width: 600.0,
            height: 800.0,
            source: Source::Text,
            lines: vec![],
        };
        pages.push(page(1));
        let mut row = 0;
        for text in rows {
            if *text == "---" {
                pages.push(page(pages.len() + 1));
                row = 0;
                continue;
            }
            let cells: Vec<&str> = text.split('|').collect();
            for (at, cell) in cells.iter().enumerate() {
                let (left, wide) = match at {
                    0 => (0.06, 0.32),
                    _ => (0.78 - (cells.len() - at - 1) as f32 * 0.18, 0.15),
                };
                let (top, bottom) = (0.05 + row as f32 * 0.05, 0.07 + row as f32 * 0.05);
                let letters = cell.chars().count();
                pages.last_mut().unwrap().lines.push(page_reader::Line {
                    text: (*cell).into(),
                    sure: 1.0,
                    quad: [[left, top], [left + wide, top], [left + wide, bottom], [left, bottom]],
                    row,
                    edges: (0..=letters).map(|i| i as f32 / letters as f32).collect(),
                });
            }
            row += 1;
        }
        let (guesses, bill, _) = tag(&ToTag {
            known: vec![],
            total: pages.len() as u32,
            pages,
            arrived: "2026-12-29".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        });
        let amount = guesses.into_iter().find(|g| g.field == Field::Amount);
        (bill, amount.map(|g| (g.value.clone().unwrap(), !g.unsure())))
    }

    /// Layouts that a reviewer made up, each with a trap.
    #[test]
    fn a_bill_is_right_or_unsure() {
        type Lines<'a> = Option<(&'a str, &'a [i64], i64)>;
        let cases: [(&str, Lines, &str, &[&str]); 10] = [
            (
                "a space between the thousands",
                Some(("EUR", &[120_000, 2500, 10_500], 133_000)),
                "EUR1330.00",
                &[
                    "INVOICE EUR",
                    "Café furniture|1\u{202f}200,00 €",
                    "Shipping|25,00 €",
                    "Tax|105,00 €",
                    "Amount due|1\u{202f}330,00 €",
                ],
            ),
            (
                "two currencies",
                None,
                "",
                &["INVOICE", "Local work|$8.00", "Travel allowance|€2.00", "Total|$10.00"],
            ),
            (
                "parts of a yen",
                None,
                "",
                &["INVOICE JPY", "Printing|500.40円", "Handling|40円", "合計|540.40円"],
            ),
            (
                "the total of a page",
                Some(("USD", &[1200, 500], 1700)),
                "USD17.00",
                &[
                    "INVOICE",
                    "Department A|$12",
                    "Page total|$12",
                    "---",
                    "Freight|$5",
                    "Card charged|$17",
                ],
            ),
            (
                "a tip after the total",
                Some(("USD", &[3200, 600], 3800)),
                "USD38.00",
                &[
                    "RECEIPT",
                    "Dinner|$32.00",
                    "Total|$32.00",
                    "Gratuity|+$6.00",
                    "Charged to Visa|$38.00",
                ],
            ),
            (
                "three times four is not eight",
                Some(("USD", &[800, 200], 1000)),
                "USD10.00",
                &[
                    "INVOICE",
                    "Description|Qty|Unit price|Amount",
                    "Packing crate|3|$4.00|$8.00",
                    "Delivery|$2.00",
                    "Total|$10.00",
                ],
            ),
            (
                "a balance beside the charges",
                Some(("USD", &[500, -1000, 1500], 1000)),
                "USD10.00",
                &[
                    "INVOICE",
                    "Description|Charge|Balance",
                    "Meter read|$5.00|$5.00",
                    "Adjustment|-$10.00|-$5.00",
                    "Callout|$15.00|$10.00",
                    "Amount due|$10.00",
                ],
            ),
            (
                "a minus on either side",
                Some(("USD", &[180_000, -1500, -500, 1000, 900], 179_900)),
                "USD1799.00",
                &[
                    "INVOICE",
                    "Description|Amount",
                    "Workbench|1,800",
                    "Promo|-$15.00",
                    "Voucher|$5.00-",
                    "Shipping|10",
                    "Tax|9",
                    "Total|$1,799",
                ],
            ),
            (
                "a tax that is in the prices",
                Some(("EUR", &[2400, 600], 3000)),
                "EUR30.00",
                &[
                    "RECEIPT",
                    "Mug|24,00 €",
                    "Tea|6,00 €",
                    "Subtotal|30,00 €",
                    "VAT included|5,00 €",
                    "TOTAL|30,00 €",
                ],
            ),
            (
                "cash that is handed out, in Singapore",
                Some(("SGD", &[2000, 180], 2180)),
                "SGD21.80",
                &[
                    "RECEIPT",
                    "Singapore",
                    "Houseware|$20.00",
                    "GST 9%|$1.80",
                    "Total|$21.80",
                    "Cash back|$10.00",
                    "Debit taken|$31.80",
                ],
            ),
        ];
        for (what, lines, amount, rows) in cases {
            let (bill, told) = table(rows);
            let bill = bill.as_ref();
            assert!(bill.is_none_or(Bill::unsure), "{what}: rules never vouch for lines");
            assert!(
                told.as_ref().is_none_or(|(value, sure)| !sure || value == amount),
                "{what}: {told:?}"
            );
            let adds_up = bill.filter(|b| b.adds_up()).map(|b| {
                let amounts: Vec<i64> = b.lines.iter().map(|l| l.amount).collect();
                (
                    b.currency.as_deref().unwrap(),
                    amounts,
                    b.total.as_ref().unwrap().amount,
                )
            });
            assert_eq!(adds_up, lines.map(|(c, l, t)| (c, l.to_vec(), t)), "{what}");
        }
    }

    #[test]
    fn a_later_charge_makes_the_total_unsure_or_is_the_total() {
        let amount = |rows: &[&str]| table(rows).1.unwrap();
        // Nothing on the second page says what it all comes to.
        let open = ["INVOICE", "Oak shelf|$12.00", "Total|$12.00", "---", "Freight|$5.00"];
        assert_eq!(amount(&open), ("USD12.00".into(), false));
        let tip = [
            "RECEIPT",
            "Soup|$32.00",
            "Total|$32.00",
            "Tip|$6.00",
            "Kartenzahlung|$38.00",
        ];
        assert!(!amount(&tip).1 || amount(&tip).0 == "USD38.00");
        let paid = ["RECEIPT", "Soup|$32.00", "Total|$32.00", "Cash|$40.00", "Change|$8.00"];
        assert_eq!(amount(&paid), ("USD32.00".into(), true));
    }

    #[test]
    fn a_tax_that_several_countries_have_says_only_where_it_is_not() {
        let gst = |place: &str| guess(Field::Amount, &["INVOICE", place, "GST 5 % $1.00", "Total due $21.00"]);
        assert_eq!(gst("Singapore 048616"), (Some("SGD21.00".into()), true));
        assert_eq!(gst("Auckland, New Zealand"), (Some("NZD21.00".into()), true));
        assert_eq!(gst("Victoria BC V8W 1A4"), (Some("CAD21.00".into()), true));
        assert!(!gst("12 Quay Road").1, "it is not from the United States");
    }

    #[test]
    fn amounts_that_lost_their_thousands_do_not_vouch_for_each_other() {
        let rows = |thousand: &str| {
            let of = |label: &str, rest: &str| format!("{label}{thousand}{rest}");
            [
                of("Oak table|$", "100.00"),
                of("Oak bench|$", "100.00"),
                of("Total $", "200.00"),
            ]
        };
        for thousand in ["", "1 "] {
            let rows = rows(thousand);
            let (_, amount) = table(&["INVOICE", &rows[0], &rows[1], &rows[2]]);
            assert_eq!(amount.unwrap().1, thousand.is_empty(), "{rows:?}");
        }
        let bare = ["INVOICE", "Oak table|1 100.00", "Oak bench|1 100.00", "Total|1 200.00"];
        assert!(!table(&bare).1.unwrap().1);
    }

    #[test]
    fn signs_of_two_currencies_leave_the_total_unsure() {
        for goods in ["Goods ¥32,800", "Goods €32.80", "Goods CHF 32.80"] {
            assert!(
                !guess(Field::Amount, &["INVOICE", goods, "Total due $15.00"]).1,
                "{goods}"
            );
        }
        let one = ["INVOICE", "Goods US$32.80", "Total due $32.80"];
        assert_eq!(guess(Field::Amount, &one), (Some("USD32.80".into()), true));
    }

    #[test]
    fn a_date_is_sure_only_when_it_can_be_one_day() {
        let date = |lines: &[&str]| guess(Field::Date, lines);
        let invoice = "Invoice date: 03/04/2026";
        assert_eq!(date(&["INVOICE", invoice]), (Some("2026-03-04".into()), true));
        let between = ["INVOICE", "Victoria BC V8W 1A4", "Seattle, WA 98103", invoice];
        assert_eq!(date(&between), (Some("2026-03-04".into()), false));
        assert_eq!(
            date(&["INVOICE", invoice, "Total £12.00"]),
            (Some("2026-04-03".into()), true)
        );
        assert_eq!(
            date(&["INVOICE", invoice, "Visit 25/03/2026"]),
            (Some("2026-04-03".into()), true)
        );
        let told = "Invoice date (DD/MM/YYYY): 03/04/2026";
        assert_eq!(
            date(&["INVOICE", "Seattle, WA 98103", told]),
            (Some("2026-04-03".into()), true)
        );
        assert!(!date(&["INVOICE", "Seattle, WA 98103", "Invoice date: 12/01/01"]).1);
        // The day to pay by is not the day it was written.
        assert_eq!(date(&["INVOICE", "Due date: 2026-12-20"]), (None, false));
    }
}
