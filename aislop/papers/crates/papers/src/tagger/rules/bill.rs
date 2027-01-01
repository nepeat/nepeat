//! Takes a bill or a receipt apart into its lines.
//!
//! Nothing is made to fit. Every line stands on the paper as it is told here, and the paper's own arithmetic says whether
//! all of them were read.

use super::{
    Line, Paper, currency, dates, money,
    transaction::{self, Flow},
};
use crate::wire::{Bill, BillLine, LineKind, Place, Printed};
use regex::Regex;
use std::sync::LazyLock;

/// The last word of a heading such as "Service … Amount", without spaces.
const HEADS: [&str; 24] = [
    "amount",
    "charge",
    "charges",
    "price",
    "total",
    "linetotal",
    "toll",
    "fee",
    "fees",
    "fine",
    "cost",
    "sum",
    "betrag",
    "preis",
    "gesamt",
    "金額",
    "金额",
    "金額(円)",
    "金额(元)",
    "金額(税込)",
    "价格",
    "價格",
    "小計",
    "小计",
];
const QUANTITIES: [&str; 11] = [
    "qty", "qty.", "quantity", "used", "hours", "units", "menge", "anzahl", "数量", "數量", "用量",
];
const PRICES: [&str; 9] = [
    "rate",
    "price",
    "unitprice",
    "each",
    "einzelpreis",
    "単価",
    "单价",
    "單價",
    "à",
];

/// A column of what is left after each line. What each line costs stands before it.
const BALANCES: [&str; 6] = ["balance", "runningbalance", "saldo", "残高", "余额", "餘額"];

/// Sums of lines above them, and money that is only handed over. These are not told.
const PARTS: [&str; 20] = [
    "subtotal",
    "sub-total",
    "zwischensumme",
    "小計",
    "小计",
    "税抜",
    "内消費税",
    "内税",
    "taxincluded",
    "includestax",
    "enthalten",
    "含税",
    "pagetotal",
    "totalthispage",
    "carriedforward",
    "broughtforward",
    "übertrag",
    "ページ計",
    "cashback",
    "bargeldauszahlung",
];
/// Beside the name of a tax: it is a part of the prices already.
const INCLUDED: [&str; 6] = ["includ", "incl.", "inkl", "darin", "dont", "ofwhich"];
/// What all lines come to.
const TOTALS: [&str; 28] = [
    "total",
    "amountdue",
    "balancedue",
    "newbalance",
    "dueon",
    "pleasepay",
    "paythisamount",
    "youowe",
    "gesamt",
    "summe",
    "zuzahlen",
    "合計",
    "合计",
    "總計",
    "总计",
    "請求金額",
    "请求金额",
    "应缴金额",
    "應繳金額",
    "应付",
    "應付",
    "实付",
    "お支払",
    "支払金額",
    "cardcharged",
    "chargedto",
    "amountcharged",
    "totalcharged",
];
const LESS: [&str; 18] = [
    "discount",
    "coupon",
    "saving",
    "rebate",
    "refund",
    "credit",
    "payment",
    "deposit",
    "rabatt",
    "gutschein",
    "割引",
    "値引",
    "优惠",
    "優惠",
    "折扣",
    "减免",
    "入金",
    "已付",
];
const OLD: [&str; 14] = [
    "previousbalance",
    "priorbalance",
    "lastbill",
    "openingbalance",
    "balanceforward",
    "payment",
    "deposit",
    "anzahlung",
    "前回",
    "繰越",
    "入金",
    "上期",
    "已付",
    "前期",
];
const TAXES: [&str; 11] = [
    "tax",
    "taxes",
    "vat",
    "gst",
    "hst",
    "pst",
    "qst",
    "moms",
    "mwst",
    "ust",
    "mehrwertsteuer",
];
const FEES: [&str; 13] = [
    "fee",
    "fees",
    "surcharge",
    "tip",
    "gratuity",
    "gebühr",
    "trinkgeld",
    "手数料",
    "サービス料",
    "服务费",
    "服務費",
    "滞纳金",
    "延滞",
];
const SHIPPING: [&str; 11] = [
    "shipping",
    "postage",
    "delivery",
    "freight",
    "versand",
    "lieferung",
    "送料",
    "配送",
    "运费",
    "運費",
    "快递",
];

/// "2 x 5,80", "2 @ 0.86", "2.31 lb @ $1.99/lb" and "2点 @580".
static TIMES: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(\d+(?:[.,]\d+)?)\s*([a-z]{1,3}\.?|[点點個个件本枚])?\s*[x×@*]\s*(?:[$¥€£]\s*)?(\d[\d.,]*)?\s*(?:/\s*\w+|ea\.?)?$")
        .expect("a valid pattern")
});

struct Row<'a> {
    cells: Vec<&'a Line>,
    /// In hundredths, and where in the last cell.
    amount: Option<money::Money>,
}

enum Entry {
    Line(BillLine),
    /// What is left of the last bill, and what was paid. It counts only when the total is not right without it.
    Old(BillLine),
    Subtotal(i64),
    Savings(Place),
    Total(Printed),
    /// A row without an amount.
    Unread(Place),
}

#[derive(Default)]
pub(in crate::tagger) struct Explanations {
    places: Vec<Place>,
    pub(in crate::tagger) unsure: bool,
}

impl Explanations {
    pub(in crate::tagger) fn includes(&self, page: u32, start: [f32; 2]) -> bool {
        self.places.iter().any(|p| p.page == page && p.quad[0] == start)
    }
}

impl Paper {
    pub(in crate::tagger) fn explanations(&self) -> Explanations {
        if self
            .lines
            .iter()
            .any(|l| ["original", "saving", "saved"].iter().any(|s| l.low.contains(s)))
        {
            explanations(&entries(&rows(self), &Columns::default(), 100, self.flow()))
        } else {
            Explanations::default()
        }
    }
}

fn explanations(entries: &[Entry]) -> Explanations {
    let mut notes = Explanations::default();
    for entry in entries {
        if let Entry::Savings(place) = entry {
            notes.places.push(place.clone());
        }
    }
    let end = entries
        .iter()
        .position(|e| matches!(e, Entry::Subtotal(_)))
        .unwrap_or(entries.len());
    let above = &entries[..end];
    let mut with: i128 = lines(above, false).map(|l| i128::from(l.amount)).sum();
    let mut discounts = vec![];
    for group in above.windows(3) {
        let [Entry::Line(item), Entry::Line(price), Entry::Line(discount)] = group else {
            continue;
        };
        if item.kind == LineKind::Item
            && item.place.page == discount.place.page
            && super::letters(&price.name) == "originalprice"
            && discount.kind == LineKind::Discount
            && ["discount", "coupon"]
                .iter()
                .any(|s| discount.name.to_ascii_lowercase().contains(s))
            && discount.amount <= 0
            && price.amount.checked_add(discount.amount) == Some(item.amount)
        {
            with -= i128::from(price.amount);
            discounts.push((price, discount));
        }
    }
    if discounts.is_empty() {
        return notes;
    }
    let without = with - discounts.iter().map(|(_, d)| i128::from(d.amount)).sum::<i128>();
    let fits = |sum| matches!(entries.get(end), Some(Entry::Subtotal(amount)) if i128::from(*amount) == sum);
    notes.unsure = fits(with) == fits(without);
    if !notes.unsure {
        for (price, discount) in discounts {
            notes.places.push(price.place.clone());
            if fits(without) {
                notes.places.push(discount.place.clone());
            }
        }
    }
    notes
}

/// The second is whether the total may be another one: later pages have amounts that it does not speak for, or digits beside
/// an amount may belong to it.
pub(super) fn bill(paper: &Paper) -> Option<(Bill, bool)> {
    let mut rows = rows(paper);
    leave_out_balances(&mut rows);
    let head = rows.iter().position(|r| {
        let last = r.cells[r.cells.len() - 1];
        HEADS.contains(&squeezed(&last.low).as_str()) && !r.has_digits()
    });
    if let Some(head) = head {
        let column = rows[head].cells[rows[head].cells.len() - 1];
        // Below such a heading a bare number is an amount too.
        for row in &mut rows[head + 1..] {
            let last = row.cells[row.cells.len() - 1];
            if row.amount.is_none() && row.cells.len() > 1 && (last.quad[1][0] - column.quad[1][0]).abs() < 0.05 {
                row.amount = money::whole(&last.text);
            }
        }
    }
    let cut = rows.iter().any(|r| r.amount.as_ref().is_some_and(|a| a.cut));
    let signs = rows.iter().filter_map(|r| r.amount.as_ref());
    let signs: Vec<String> = signs.flat_map(|a| a.signs.iter().cloned()).collect();
    let currency = currency::of(paper, &signs);
    let scale = currency.as_deref().map_or(100, crate::wire::scale);

    // The heading is the best place to begin, but some bills have an old balance above it.
    let columns = head.map(|h| Columns::new(&rows[h])).unwrap_or_default();
    let starts = head.map(|h| h + 1).into_iter().chain([0]);
    let mut unsure = false;
    let flow = paper.flow();
    let tries: Vec<Vec<Entry>> = starts
        .map(|start| {
            let mut read = entries(&rows[start..], &columns, scale, flow);
            let notes = explanations(&read);
            unsure |= notes.unsure;
            read.retain(|e| !matches!(e, Entry::Line(l) if notes.includes(l.place.page, l.place.quad[0])));
            read
        })
        .collect();
    let fits = tries
        .iter()
        .find_map(|entries| fitting(entries).map(|(total, old)| (entries, total, old)));
    let (entries, total, old) = fits.or_else(|| {
        let entries = tries.first()?;
        let line = entries.iter().position(|e| matches!(e, Entry::Line(_)))?;
        let is_total = |at: &usize| matches!(entries[*at], Entry::Total(_));
        let total = (line..entries.len())
            .find(is_total)
            .or_else(|| (0..line).find(is_total));
        Some((entries, total.unwrap_or(entries.len()), true))
    })?;

    let above = above(entries, total);
    let lines: Vec<BillLine> = lines(above, old).cloned().collect();
    let after = entries.get(total + 1..).unwrap_or_default();
    let total = entries.get(total).and_then(|e| match e {
        Entry::Total(total) => Some(total.clone()),
        Entry::Line(line) => Some(Printed {
            amount: line.amount,
            place: line.amount_place.clone(),
        }),
        _ => None,
    });
    let open = total.as_ref().is_some_and(|total| {
        after.iter().any(|e| match e {
            Entry::Line(line) => line.place.page > total.place.page,
            Entry::Total(other) => other.place.page > total.place.page && other.amount != total.amount,
            _ => false,
        })
    });
    if lines.is_empty() || (total.is_none() && lines.len() < 2) {
        return None;
    }
    let difference = total
        .as_ref()
        .map(|t| lines.iter().map(|l| l.amount).sum::<i64>() - t.amount);
    let unread = above.iter().filter_map(|e| match e {
        Entry::Unread(place) if difference != Some(0) => Some(place.clone()),
        _ => None,
    });
    let unread = unread.collect();
    let bill = Bill {
        currency,
        lines,
        total,
        difference,
        unread,
        // Wrong lines can come to the total too.
        sure: false,
    };
    Some((bill, open || cut || unsure))
}

/// Takes the balance out of the rows below a heading such as "Charge … Balance".
fn leave_out_balances(rows: &mut [Row]) {
    let head = rows.iter().position(|r| {
        r.cells.len() > 2 && !r.has_digits() && BALANCES.contains(&squeezed(&r.cells[r.cells.len() - 1].low).as_str())
    });
    let Some(head) = head else { return };
    let right = rows[head].cells[rows[head].cells.len() - 1].quad[1][0];
    rows[head].cells.pop();
    for row in &mut rows[head + 1..] {
        let [.., before, last] = row.cells[..] else { continue };
        let amount = money::at_end(&before.text).or_else(|| money::whole(&before.text));
        if row.cells.len() > 2 && amount.is_some() && (last.quad[1][0] - right).abs() < 0.05 {
            row.cells.pop();
            row.amount = amount;
        }
    }
}

fn lines(entries: &[Entry], old: bool) -> impl Iterator<Item = &BillLine> {
    entries.iter().filter_map(move |e| match e {
        Entry::Line(line) => Some(line),
        Entry::Old(line) if old => Some(line),
        _ => None,
    })
}

/// The entries that a total is about: those above it, or all when it stands at the top.
fn above(entries: &[Entry], total: usize) -> &[Entry] {
    let above = &entries[..total];
    if above.iter().any(|e| matches!(e, Entry::Line(_))) {
        above
    } else {
        entries
    }
}

/// The last total that is exactly what its lines come to, and whether the old ones belong to them. After a payment it may
/// be 0, and then an earlier one says more.
fn fitting(entries: &[Entry]) -> Option<(usize, bool)> {
    let fits = entries.iter().enumerate().filter_map(|(at, entry)| {
        let Entry::Total(total) = entry else { return None };
        let above = above(entries, at);
        let comes_to = |old: bool| {
            lines(above, old).count() > 0 && lines(above, old).map(|l| l.amount).sum::<i64>() == total.amount
        };
        let old = [false, true].into_iter().find(|old| comes_to(*old))?;
        Some((total.amount != 0, at, old))
    });
    let (_, total, old) = fits.max()?;
    Some((charged(entries, total, old).unwrap_or(total), old))
}

/// What was paid in the end when more came after the total, such as a tip: the amount that all lines come to, whatever it
/// is called.
fn charged(entries: &[Entry], total: usize, old: bool) -> Option<usize> {
    // A total at the top has all its lines below it.
    lines(&entries[..total], old).next()?;
    let mut sum: i64 = lines(&entries[..total], old).map(|l| l.amount).sum();
    let mut more = false;
    for (at, entry) in entries.iter().enumerate().skip(total + 1) {
        let Entry::Line(line) = entry else { continue };
        if more && sum != 0 && line.amount == sum {
            return Some(at);
        }
        sum += line.amount;
        more = true;
    }
    None
}

fn entries(rows: &[Row], columns: &Columns, scale: i64, flow: Flow) -> Vec<Entry> {
    let minor = |hundredths| money::minor_units(hundredths, scale);
    let mut out: Vec<Entry> = vec![];
    // The row above, when it has no amount. It may be the name of what comes next.
    let mut above: Option<&Row> = None;
    for row in rows {
        let read = row.amount.as_ref();
        let Some((money, amount)) = read.and_then(|m| Some((m, minor(m.hundredths)?))) else {
            above = Some(row);
            out.push(Entry::Unread(row.place()));
            continue;
        };
        let last = row.cells[row.cells.len() - 1];
        let amount_place = last.place(money.bytes.clone());
        let label = row.label(money);
        let label = label.trim().trim_end_matches([':', '.', '…']).trim_end();
        let words = squeezed(&label.to_lowercase());
        let before = above.take();

        let times = TIMES.captures(label);
        let price = |number: &str| money::parse(number).and_then(minor);
        if let Some(times) = &times
            && times.get(3).is_none()
        {
            // "2 x 5,80" below a line says how that line came about.
            if let Some(Entry::Line(line)) = out.iter_mut().rev().find(|e| !matches!(e, Entry::Unread(_))) {
                line.quantity = Some(quantity(times));
                line.unit_price = Some(amount);
                continue;
            }
        }
        if matches!(words.as_str(), "subtotal" | "sub-total") {
            out.push(Entry::Subtotal(amount));
            continue;
        }
        if words.starts_with("additionalsavings") || words.starts_with("yousaved") {
            out.push(Entry::Savings(row.place()));
            continue;
        }
        if PARTS.iter().any(|w| words.contains(w)) || transaction::tender(&label.to_ascii_lowercase(), amount) {
            continue;
        }
        let kind = kind(label, &words, if flow == Flow::Refund { amount.abs() } else { amount });
        let with_tax = matches!(kind, LineKind::Tax) && INCLUDED.iter().any(|w| words.contains(w));
        // "Total incl. VAT" is all of it, and "VAT included" is a part.
        let whole_sum = with_tax && TOTALS.iter().any(|w| words.starts_with(w));
        if with_tax && !whole_sum {
            continue;
        }
        let total = TOTALS.iter().any(|w| words.contains(w)) && !matches!(kind, LineKind::Tax);
        if whole_sum
            || (total && !words.contains("saving"))
            || (flow == Flow::Refund && transaction::refund_total(&words))
        {
            out.push(Entry::Total(Printed {
                amount: flow.total(amount),
                place: amount_place,
            }));
            continue;
        }
        // Whoever saved something is told so without a minus, and that is no line.
        if label.chars().count() > 70 || (words.contains("saving") && amount > 0) {
            out.push(Entry::Unread(row.place()));
            continue;
        }
        let (mut quantity_told, mut unit_price) = columns.numbers(row, minor);
        let mut name = row.name(money, columns);
        let mut place = row.place();
        if let Some(times) = &times {
            quantity_told = Some(quantity(times));
            unit_price = times.get(3).and_then(|p| price(p.as_str()));
            name.clear();
        }
        if name.is_empty() {
            let Some(named) = before else {
                out.push(Entry::Unread(row.place()));
                continue;
            };
            name = named.cells.iter().map(|c| c.text.trim()).collect::<Vec<_>>().join(" ");
            place.quad = [
                named.place().quad[0],
                named.place().quad[1],
                place.quad[2],
                place.quad[3],
            ];
            out.pop();
        }
        let less = LESS.iter().any(|w| words.contains(w));
        let entry = if OLD.iter().any(|w| words.contains(w)) {
            Entry::Old
        } else {
            Entry::Line
        };
        out.push(entry(BillLine {
            id: None,
            kind,
            name,
            quantity: quantity_told,
            unit_price,
            amount: flow.line(kind, label, if less { -amount.abs() } else { amount }),
            place,
            amount_place,
        }));
    }
    out
}

fn quantity(times: &regex::Captures<'_>) -> String {
    let unit = times.get(2).map_or("", |u| u.as_str());
    let space = if unit.is_ascii() && !unit.is_empty() { " " } else { "" };
    format!("{}{space}{unit}", &times[1])
}

fn kind(label: &str, words: &str, amount: i64) -> LineKind {
    let low = label.to_lowercase();
    let has = |list: &[&str]| {
        let mut alone = low.split(|c: char| !c.is_alphanumeric());
        alone.any(|w| list.contains(&w)) || list.iter().any(|w| !w.is_ascii() && words.contains(w))
    };
    if has(&TAXES) || ["消費税", "税額", "税额", "增值税"].iter().any(|w| words.contains(w)) {
        LineKind::Tax
    } else if amount < 0 || LESS.iter().any(|w| words.contains(w)) {
        LineKind::Discount
    } else if has(&SHIPPING) {
        LineKind::Shipping
    } else if has(&FEES) {
        LineKind::Fee
    } else {
        LineKind::Item
    }
}

fn rows(paper: &Paper) -> Vec<Row<'_>> {
    let mut rows: Vec<Row> = vec![];
    for line in paper.lines.iter().filter(|l| !l.text.trim().is_empty()) {
        match rows.last_mut() {
            Some(row) if row.cells[0].page == line.page && row.cells[0].row == line.row => row.cells.push(line),
            _ => rows.push(Row {
                cells: vec![line],
                amount: None,
            }),
        }
    }
    for row in &mut rows {
        row.cells.sort_by(|a, b| a.quad[0][0].total_cmp(&b.quad[0][0]));
        // A till prints a letter for the tax behind the amount.
        let flag = |c: &Line| {
            let flag = c.text.trim();
            flag.chars().count() <= 2 && flag.chars().all(|c| c.is_ascii_uppercase() || "*※外内軽".contains(c))
        };
        if row.cells.len() > 1 && row.cells.last().is_some_and(|c| flag(c)) {
            row.cells.pop();
        }
        let last = row.cells.last().expect("a row has a cell");
        row.amount = money::at_end(&last.text).or_else(|| {
            let start = last.text.rfind('(')?;
            let label = &last.low[..start];
            if !label.contains("discount") && !label.contains("coupon") {
                return None;
            }
            let mut amount = money::at_end(&last.text[start..])?;
            amount.bytes = amount.bytes.start + start..amount.bytes.end + start;
            Some(amount)
        });
    }
    rows
}

fn squeezed(text: &str) -> String {
    text.split_whitespace().collect()
}

impl Row<'_> {
    fn has_digits(&self) -> bool {
        self.cells.iter().any(|c| c.text.contains(|c: char| c.is_ascii_digit()))
    }

    fn place(&self) -> Place {
        let (first, last) = (self.cells[0], self.cells[self.cells.len() - 1]);
        Place {
            page: first.page,
            quad: [first.quad[0], last.quad[1], last.quad[2], first.quad[3]],
        }
    }

    /// All words but the amount.
    fn label(&self, money: &money::Money) -> String {
        let (last, others) = self.cells.split_last().expect("a row has a cell");
        let own = last.text[..money.bytes.start].trim();
        others
            .iter()
            .map(|c| c.text.trim())
            .chain([own])
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// What was bought. Days, meters and the columns for how many and how much each are left out.
    fn name(&self, money: &money::Money, columns: &Columns) -> String {
        let (last, others) = self.cells.split_last().expect("a row has a cell");
        let mut parts: Vec<&str> = others
            .iter()
            .filter(|c| !columns.is_number(c))
            .map(|c| c.text.trim())
            .collect();
        parts.push(last.text[..money.bytes.start].trim());
        let says = |t: &&str| t.contains(char::is_alphabetic) && !dates::only(t);
        if parts.iter().any(says) {
            parts.retain(says);
        }
        parts.retain(|t| !t.is_empty());
        parts.join(" ").trim_end_matches([':', '.', '…', ' ']).to_owned()
    }
}

/// The columns for how many and for how much each, where the heading names them.
#[derive(Default)]
struct Columns {
    quantity: Option<[f32; 2]>,
    price: Option<[f32; 2]>,
}

impl Columns {
    fn new(head: &Row) -> Self {
        let (_, cells) = head.cells.split_last().expect("a row has a cell");
        let find = |words: &[&str]| {
            let cell = cells.iter().find(|c| words.contains(&squeezed(&c.low).as_str()))?;
            Some([cell.quad[0][0] - 0.02, cell.quad[1][0] + 0.02])
        };
        Self {
            quantity: find(&QUANTITIES),
            price: find(&PRICES),
        }
    }

    fn holds(column: Option<[f32; 2]>, cell: &Line) -> bool {
        let digit = cell.text.contains(|c: char| c.is_ascii_digit());
        digit && column.is_some_and(|[left, right]| cell.quad[0][0] < right && cell.quad[1][0] > left)
    }

    fn is_number(&self, cell: &Line) -> bool {
        Self::holds(self.quantity, cell) || Self::holds(self.price, cell)
    }

    fn numbers(&self, row: &Row, minor: impl Fn(i64) -> Option<i64>) -> (Option<String>, Option<i64>) {
        let (_, cells) = row.cells.split_last().expect("a row has a cell");
        let quantity = cells
            .iter()
            .find(|c| Self::holds(self.quantity, c))
            .map(|c| c.text.trim().to_owned());
        // "$0.14246" for a kilowatt hour is no amount of money.
        let price = cells.iter().find(|c| Self::holds(self.price, c));
        let price = price
            .and_then(|c| money::at_end(&c.text))
            .and_then(|m| minor(m.hundredths));
        (quantity, price)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::ToTag;
    use page_reader::{Page, Source};

    /// Cells are divided by "|". The last one stands on the right, the first one on the left.
    fn read(rows: &[&str]) -> Option<Bill> {
        let mut lines = vec![];
        for (row, text) in rows.iter().enumerate() {
            let cells: Vec<&str> = text.split('|').map(str::trim).collect();
            for (i, cell) in cells.iter().enumerate() {
                let left = if i == 0 {
                    0.1
                } else {
                    0.8 - (cells.len() - 1 - i) as f32 * 0.17
                };
                let (top, bottom) = (row as f32 * 0.02, row as f32 * 0.02 + 0.015);
                lines.push(page_reader::Line {
                    text: (*cell).into(),
                    row: row as u32,
                    quad: [[left, top], [left + 0.1, top], [left + 0.1, bottom], [left, bottom]],
                    edges: vec![],
                    sure: 0.99,
                });
            }
        }
        let page = Page {
            scan: None,
            number: 1,
            width: 612.0,
            height: 792.0,
            source: Source::Picture,
            lines,
        };
        bill(&Paper::new(&ToTag {
            known: vec![],
            pages: vec![page],
            total: 1,
            arrived: "2026-12-29".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
        }))
        .map(|(bill, _)| bill)
    }

    fn told(bill: &Bill) -> Vec<(LineKind, &str, i64)> {
        bill.lines.iter().map(|l| (l.kind, l.name.as_str(), l.amount)).collect()
    }

    #[test]
    fn the_price_at_the_item_can_already_include_the_coupon() {
        let bill = read(&[
            "PAPER FINCH",
            "***** COUPON DISCOUNT *****",
            "42 Pencil | $0.00",
            "Original Price: | $1.85",
            "COUPON DISCOUNT: | ($1.85)",
            "Coupon Number: 937206",
            "Notebook $6.50",
            "Original Price: $9.00",
            "Coupon discount: ($2.50)",
            "Ribbon | $3.10",
            "Subtotal | $9.60",
            "Sales tax | $0.48",
            "Total | $10.08",
            "Additional Savings: $4.35",
        ])
        .unwrap();
        assert_eq!(
            told(&bill),
            [
                (LineKind::Item, "42 Pencil", 0),
                (LineKind::Item, "Notebook", 650),
                (LineKind::Item, "Ribbon", 310),
                (LineKind::Tax, "Sales tax", 48),
            ]
        );
        assert!(bill.adds_up());
    }

    #[test]
    fn discounts_in_the_sum_stay_and_savings_at_the_end_do_not() {
        let bill = read(&[
            "Satchel $21.00",
            "Discount -$3.00",
            "Subtotal $18.00",
            "Coupon -$2.00",
            "Additional savings -$5.00",
            "You saved $5.00",
            "Total $16.00",
        ])
        .unwrap();
        assert_eq!(
            told(&bill),
            [
                (LineKind::Item, "Satchel", 2100),
                (LineKind::Discount, "Discount", -300),
                (LineKind::Discount, "Coupon", -200),
            ]
        );
        assert!(bill.adds_up());
    }

    #[test]
    fn a_pair_needs_both_the_item_and_a_decisive_subtotal() {
        for (original, discount, subtotal, keep) in [
            ("Original price $9.00", "Coupon -$2.00", "Subtotal $5.00", true),
            ("Original price $9.00", "Coupon -$2.00", "Subtotal $6.00", true),
            ("Original price $7.00", "Coupon $0.00", "Subtotal $7.00", true),
            ("Original price $9.01", "Coupon -$2.00", "Subtotal $7.00", true),
            ("Original price $9.00", "Coupon -$2.00", "Subtotal $7.00", false),
        ] {
            let bill = read(&["Pen $7.00", original, discount, subtotal, "Total $7.00"]).unwrap();
            assert_eq!(bill.lines.iter().any(|l| l.kind == LineKind::Discount), keep);
            assert!(bill.unsure());
        }
    }

    #[test]
    fn a_receipt_from_a_till() {
        let bill = read(&[
            "JUNO MARKET",
            "214 Pine St, Port Ellery, WA 98399",
            "12/19/2026 17:42",
            "PEARS",
            "3 @ 0.80 | 2.40 F",
            "RYE BREAD | 6.25 F",
            "SOAP | 4.10 | T",
            "2 x 2.05",
            "BONUS CARD SAVINGS | -1.00",
            "SUBTOTAL | 11.75",
            "TAX 9.1% | 0.37",
            "TOTAL | $12.12",
            "VISA **** 4410 | 12.12",
            "YOU SAVED | 1.00",
        ])
        .unwrap();
        assert_eq!(
            told(&bill),
            [
                (LineKind::Item, "PEARS", 240),
                (LineKind::Item, "RYE BREAD", 625),
                (LineKind::Item, "SOAP", 410),
                (LineKind::Discount, "BONUS CARD SAVINGS", -100),
                (LineKind::Tax, "TAX 9.1%", 37),
            ]
        );
        let how = |at: usize| (bill.lines[at].quantity.as_deref(), bill.lines[at].unit_price);
        assert_eq!(
            (how(0), how(1), how(2)),
            ((Some("3"), Some(80)), (None, None), (Some("2"), Some(205)))
        );
        assert_eq!(
            (bill.currency.as_deref(), bill.adds_up(), bill.unsure()),
            (Some("USD"), true, true)
        );
        assert_eq!(bill.total.unwrap().amount, 1212);
    }

    #[test]
    fn a_line_that_is_missing_is_told_and_not_made_up() {
        let bill = read(&[
            "Fernhill Plumbing, Port Ellery, WA 98399",
            "Work | Hours | Rate | Amount",
            "Repair of the drain | 1.5 | $90.00 | $135.00",
            "Trap and seal | ~~",
            "Travel | 1 | $20.00 | $20.00",
            "Total due | $173.60",
        ])
        .unwrap();
        assert_eq!(
            told(&bill),
            [
                (LineKind::Item, "Repair of the drain", 13500),
                (LineKind::Item, "Travel", 2000)
            ]
        );
        assert_eq!(
            (bill.lines[0].quantity.as_deref(), bill.lines[0].unit_price),
            (Some("1.5"), Some(9000))
        );
        assert_eq!(
            (bill.difference, bill.unread.len(), bill.unsure()),
            (Some(-1860), 1, true)
        );
    }

    #[test]
    fn other_countries_write_numbers_in_other_ways() {
        let german = read(&[
            "Gasthaus Lindenhof, Bamberg",
            "Kartoffelsuppe | 7,80 A",
            "Apfelsaft | 7,00 B",
            "2 x 3,50",
            "Saal für die Feier | 1.250,00 €",
            "SUMME EUR | 1.264,80",
            "Enthalten 19 % MwSt | 201,94",
        ])
        .unwrap();
        assert_eq!(
            german.lines.iter().map(|l| l.amount).collect::<Vec<_>>(),
            [780, 700, 125_000]
        );
        assert_eq!((german.currency.as_deref(), german.difference), (Some("EUR"), Some(0)));
        let japanese = read(&[
            "ことり文具店",
            "色えんぴつ 12色",
            "2点 @640 | ¥1,280※",
            "便せん | ¥420",
            "クーポン値引 | -¥100",
            "合計 | ¥1,600",
            "(内消費税 | ¥145)",
        ])
        .unwrap();
        assert_eq!(
            told(&japanese),
            [
                (LineKind::Item, "色えんぴつ 12色", 1280),
                (LineKind::Item, "便せん", 420),
                (LineKind::Discount, "クーポン値引", -100)
            ]
        );
        assert_eq!(japanese.lines[0].quantity.as_deref(), Some("2点"));
        assert_eq!((japanese.currency.as_deref(), japanese.adds_up()), (Some("JPY"), true));
        let canadian = read(&[
            "Harbour Books, 12 Quay Rd, Victoria BC V8W 1A4",
            "Atlas | $30.00",
            "GST 5 % | $1.50",
            "Shipping | $4.00",
            "Total | $35.50",
        ])
        .unwrap();
        assert_eq!(
            canadian.lines.iter().map(|l| l.kind).collect::<Vec<_>>(),
            [LineKind::Item, LineKind::Tax, LineKind::Shipping]
        );
        assert_eq!(
            (canadian.currency.as_deref(), canadian.difference),
            (Some("CAD"), Some(0))
        );
    }

    #[test]
    fn a_heading_names_the_columns() {
        let bill = read(&[
            "あおば電力株式会社",
            "内訳 | 数量 | 金額",
            "基本料金 | 40A | 1,247円",
            "電力量料金 | 268kWh | 7,018円",
            "ご請求金額 | 8,265円",
        ])
        .unwrap();
        assert_eq!(
            told(&bill),
            [(LineKind::Item, "基本料金", 1247), (LineKind::Item, "電力量料金", 7018)]
        );
        assert_eq!(bill.lines[1].quantity.as_deref(), Some("268kWh"));
        let bare = read(&[
            "项目 | 用量 | 单价 | 金额(元)",
            "居民生活用水 | 36 | 2.07 | 74.52",
            "垃圾费 | 1 | 8 | 8",
            "应缴金额 | 82.52",
        ])
        .unwrap();
        assert_eq!(
            told(&bare),
            [(LineKind::Item, "居民生活用水", 7452), (LineKind::Item, "垃圾费", 800)]
        );
        assert_eq!(
            (bare.lines[0].unit_price, bare.currency.as_deref()),
            (Some(207), Some("CNY"))
        );
    }

    #[test]
    fn the_last_total_that_fits_counts() {
        let dinner = read(&[
            "Soup | $9.00",
            "Fish | $21.00",
            "Total | $30.00",
            "Tip | $6.00",
            "Total | $36.00",
        ])
        .unwrap();
        assert_eq!((dinner.lines.len(), dinner.total.unwrap().amount), (3, 3600));
        let paid = read(&[
            "Lamp | $30.00",
            "Total | $30.00",
            "Payment, card | $30.00",
            "Balance due | $0.00",
        ])
        .unwrap();
        assert_eq!((paid.lines.len(), paid.total.unwrap().amount), (1, 3000));
        let above = read(&[
            "Amount due | $30.00",
            "Service | Amount",
            "Water | $10.00",
            "Power | $20.00",
        ])
        .unwrap();
        assert_eq!((above.lines.len(), above.difference), (2, Some(0)));
        assert_eq!((above.currency.as_deref(), above.adds_up()), (Some("USD"), true));
    }

    #[test]
    fn what_was_paid_before_is_no_line_of_this_bill() {
        let rows = [
            "Previous balance | $68.90",
            "Payment received, thank you | $68.90",
            "Power | $48.15",
            "Water | $25.00",
            "Amount due | $73.15",
        ];
        let bill = read(&rows).unwrap();
        assert_eq!(
            told(&bill),
            [(LineKind::Item, "Power", 4815), (LineKind::Item, "Water", 2500)]
        );
        let bill = read(&[
            "Surgery | $1,120.00",
            "Insurance payment | -$934.80",
            "Amount due | $185.20",
        ])
        .unwrap();
        assert_eq!((bill.lines.len(), bill.difference), (2, Some(0)));
    }

    #[test]
    fn a_letter_has_no_lines() {
        assert_eq!(
            read(&["Dear Robin,", "from March the rent will be $1,865.00", "Kind regards"]),
            None
        );
    }
}
