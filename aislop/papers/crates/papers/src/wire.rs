//! What the services say to each other. Each side can be replaced by anything that speaks this.

use chrono::NaiveDate;
use page_reader::{Page, Quad};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, fmt, sync::LazyLock};

/// The most bytes of a file that comes in.
pub const LARGEST_FILE: usize = 256 << 20;

/// The answer of a service to `GET /healthz`. The version changes when its results may.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct About {
    pub name: String,
    pub version: String,
}

#[derive(Deserialize, Serialize)]
pub struct Question {
    /// Keeps the answers of the homes apart. Claude does not get it.
    pub home: String,
    pub query: String,
    pub today: NaiveDate,
}

impl Question {
    /// One word is searched for as it is, and so is a number such as that of an account.
    pub fn worth_asking(&self) -> bool {
        let long = |word: &str| word.chars().filter(char::is_ascii_digit).count() >= 5;
        self.query.len() <= 512
            && !self.query.split_whitespace().any(long)
            && !self.query.chars().any(char::is_control)
            && self
                .query
                .split_whitespace()
                .filter(|s| s.contains(char::is_alphabetic))
                .nth(1)
                .is_some()
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Hints {
    pub words: Vec<String>,
    pub kinds: Vec<String>,
    pub senders: Vec<String>,
    pub from: Option<NaiveDate>,
    pub to: Option<NaiveDate>,
}

/// The reader's answer to `POST /read?from=1&to=10` with the file as the body.
#[derive(Debug, Deserialize, Serialize)]
pub struct Read {
    #[serde(default)]
    pub plain: bool,
    #[serde(flatten)]
    pub by: About,
    /// All pages of the file, also those that were not asked for.
    pub total: u32,
    /// It may give fewer than it was asked for, but always the next ones.
    pub pages: Vec<Page>,
}

/// What the tagger gets with `POST /tag`.
#[derive(Debug, Deserialize, Serialize)]
pub struct ToTag {
    /// The first pages. A long file is not sent whole.
    pub pages: Vec<Page>,
    pub total: u32,
    /// The day the paper came in. Nothing was written after it.
    pub arrived: NaiveDate,
    /// What a bare "$" or "¥" means when the paper does not say where it is from. It also tells how days are written there.
    #[serde(default = "dollars")]
    pub home_currency: String,
    /// It was sent before and has guesses for the time being. Then an answer that is of no use is the last one.
    #[serde(default)]
    pub again: bool,
    /// The names on the other papers of this home.
    #[serde(default)]
    pub known: Vec<Known>,
    /// Its first pages as base64 JPEGs, when it [has no text](Self::is_wordless).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<String>,
}

/// With fewer letters and digits than this that the reader is sure of, a paper is known by its picture.
const FEWEST_LETTERS: usize = 16;
/// With as many as this it is a page of text, however badly it was read.
const PAGE_OF_LETTERS: usize = 100;

impl ToTag {
    /// Whether next to no text was found. That is only known when no page is left out. In a photo of things the reader
    /// takes some shapes for letters, but is not sure of them.
    pub fn is_wordless(&self) -> bool {
        let (mut sure, mut all) = (0, 0);
        for line in self.pages.iter().flat_map(|page| &page.lines) {
            let letters = line.text.chars().filter(|c| c.is_alphanumeric()).count();
            all += letters;
            if line.sure >= 0.9 {
                sure += letters;
            }
        }
        self.pages.len() == self.total as usize && sure < FEWEST_LETTERS && all < PAGE_OF_LETTERS
    }
}

/// A sender, maker or model that other papers have.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Known {
    pub field: Field,
    pub name: String,
    /// How many of them.
    pub papers: u32,
    /// Whether a person wrote it.
    pub confirmed: bool,
    pub kinds: Vec<String>,
}

pub fn dollars() -> String {
    "USD".into()
}

pub use claude_budget::SONNET;
pub const VISION_PAGES: u32 = 3;

#[derive(Deserialize, Serialize)]
pub struct Reread {
    pub paper: ToTag,
    pub images: Vec<String>,
    pub request_id: String,
}

#[derive(Deserialize, Serialize)]
pub enum RereadResult {
    Answer { tagged: Box<Tagged>, text: Vec<String> },
    Failed { used: bool, error: String },
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Tagged {
    #[serde(flatten)]
    pub by: About,
    pub guesses: Vec<Guess>,
    #[serde(default)]
    pub retry: bool,
    #[serde(default)]
    pub bill: Option<Bill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paystub: Option<Paystub>,
    /// What else an unsure value can be, for a person to choose.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub choices: Vec<(Field, String)>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct Paystub {
    pub adp: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    pub rows: Vec<PayRow>,
    pub failed: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct PayRow {
    pub group: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hours: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rate: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ytd: Option<String>,
}

impl Tagged {
    pub fn is_postcard(&self) -> bool {
        self.is_kind("Postcard")
    }

    pub fn is_kind(&self, kind: &str) -> bool {
        self.guesses
            .iter()
            .any(|g| g.field == Field::Kind && g.value.as_deref() == Some(kind))
    }
}

/// The lines of a bill or a receipt. Amounts count the currency's smallest unit: 2840 is USD 28.40, and 570 is JPY 570.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Bill {
    /// Empty when the paper speaks for two, such as a "$" with an address in two countries. The amounts are hundredths then.
    pub currency: Option<String>,
    /// In paper order, including payments and subtotals that do not count toward the price.
    pub lines: Vec<BillLine>,
    /// What the paper says that the lines come to.
    pub total: Option<Printed>,
    /// How much more the lines come to than that. When it is not 0, a line is missing or misread, or the paper is wrong.
    pub difference: Option<i64>,
    /// Rows between the lines in which no amount was found. One of them may be what is missing.
    pub unread: Vec<Place>,
    /// Whether the tagger vouches for the lines. Rules never do, because wrong lines can come to the total by chance.
    #[serde(default)]
    pub sure: bool,
}

impl Bill {
    pub fn adds_up(&self) -> bool {
        self.difference == Some(0) && self.currency.is_some()
    }

    pub fn unsure(&self) -> bool {
        !self.sure || !self.adds_up()
    }

    /// The total as the value of [`Field::Amount`].
    pub fn told(&self) -> Option<String> {
        Some(money(self.currency.as_deref()?, self.total.as_ref()?.amount))
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct BillLine {
    /// Its number in the records, which stays the same when the paper is read or tagged again. A tagger leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    pub kind: LineKind,
    pub name: String,
    /// As it is printed, such as "338 kWh".
    pub quantity: Option<String>,
    pub unit_price: Option<i64>,
    /// For all of them. A discount is less than 0.
    pub amount: i64,
    /// The whole line.
    pub place: Place,
    pub amount_place: Place,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Item,
    Discount,
    Shipping,
    Tax,
    Fee,
    Payment,
    Subtotal,
}

impl LineKind {
    pub const ALL: [LineKind; 7] = [
        LineKind::Item,
        LineKind::Discount,
        LineKind::Shipping,
        LineKind::Tax,
        LineKind::Fee,
        LineKind::Payment,
        LineKind::Subtotal,
    ];

    pub fn name(self) -> &'static str {
        match self {
            LineKind::Item => "item",
            LineKind::Discount => "discount",
            LineKind::Shipping => "shipping",
            LineKind::Tax => "tax",
            LineKind::Fee => "fee",
            LineKind::Payment => "payment",
            LineKind::Subtotal => "subtotal",
        }
    }

    pub fn noncharge(self) -> Option<&'static str> {
        matches!(self, Self::Payment | Self::Subtotal).then(|| self.name())
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Printed {
    pub amount: i64,
    pub place: Place,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    Title,
    Kind,
    Sender,
    Recipient,
    Message,
    Tracking,
    Event,
    Date,
    Number,
    Amount,
    Gross,
    Due,
    Ends,
    Maker,
    Model,
    Summary,
    Words,
}

impl Field {
    pub fn postal(self) -> bool {
        matches!(self, Field::Recipient | Field::Message | Field::Tracking | Field::Event)
    }

    pub const ALL: [Field; 17] = [
        Field::Title,
        Field::Kind,
        Field::Sender,
        Field::Recipient,
        Field::Message,
        Field::Tracking,
        Field::Event,
        Field::Date,
        Field::Number,
        Field::Amount,
        Field::Gross,
        Field::Due,
        Field::Ends,
        Field::Maker,
        Field::Model,
        Field::Summary,
        Field::Words,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Field::Title => "title",
            Field::Kind => "kind",
            Field::Sender => "sender",
            Field::Recipient => "recipient",
            Field::Message => "message",
            Field::Tracking => "tracking",
            Field::Event => "event",
            Field::Date => "date",
            Field::Number => "number",
            Field::Amount => "amount",
            Field::Gross => "gross",
            Field::Due => "due",
            Field::Ends => "ends",
            Field::Maker => "maker",
            Field::Model => "model",
            Field::Summary => "summary",
            Field::Words => "words",
        }
    }
}

impl fmt::Display for Field {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.name())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Found,
    /// The paper has no such value and needs none, such as the date of a manual.
    None,
    /// The paper should have one, but it was not found.
    Missing,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Place {
    pub page: u32,
    pub quad: Quad,
}

/// Dates are `2026-12-29`, `2026-12` or `2026`, an amount is `USD286.40`, and a kind is one of [`KINDS`].
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Guess {
    pub field: Field,
    pub state: State,
    pub value: Option<String>,
    /// From 0 to 1. For a value that is not there, how sure the tagger is of that.
    pub sure: f32,
    pub place: Option<Place>,
}

/// Guesses below this deserve the small "?".
pub const SURE: f32 = 0.8;

impl Guess {
    pub fn unsure(&self) -> bool {
        self.state == State::Missing || self.sure < SURE
    }
}

#[derive(Deserialize)]
struct Billing {
    receipts: HashMap<String, String>,
    whole: Vec<String>,
    thousandths: Vec<String>,
}

static BILLING: LazyLock<Billing> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../web/src/shared/billing.json")).expect("billing rules")
});

pub fn receipt_kind(kind: &str) -> Option<&'static str> {
    BILLING
        .receipts
        .get(&kind.trim().to_ascii_lowercase())
        .map(String::as_str)
}

pub fn scale(currency: &str) -> i64 {
    if BILLING.whole.iter().any(|code| code == currency) {
        1
    } else if BILLING.thousandths.iter().any(|code| code == currency) {
        1000
    } else {
        100
    }
}

/// An amount in the currency's smallest unit in its one form, such as `USD45.00`, `EUR-2.00` and `JPY8642`.
pub fn money(currency: &str, minor: i64) -> String {
    let scale = scale(currency) as u64;
    if scale == 1 {
        return format!("{currency}{minor}");
    }
    let sign = if minor < 0 { "-" } else { "" };
    let minor = minor.unsigned_abs();
    let digits = scale.ilog10() as usize;
    format!("{currency}{sign}{}.{:0digits$}", minor / scale, minor % scale)
}

/// Older amounts and reassigned lines may have two decimal places even in a three-place currency.
pub fn parse_money(value: &str) -> Option<(&str, i64)> {
    let (currency, number) = value.split_at_checked(3)?;
    let (sign, number) = number.strip_prefix('-').map_or((1, number), |number| (-1, number));
    let (whole, fraction) = number.split_once('.').unwrap_or((number, "00"));
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
    if !currency.bytes().all(|b| b.is_ascii_uppercase()) || !digits(whole) || !digits(fraction) {
        return None;
    }
    let scale = scale(currency);
    let part: i64 = fraction.parse().ok()?;
    let minor = match (scale, fraction.len()) {
        (1, 2) if part == 0 => 0,
        (100, 2) | (1000, 3) => part,
        (1000, 2) => part * 10,
        _ => return None,
    };
    let total = whole.parse::<i64>().ok()?.checked_mul(scale)?.checked_add(minor)?;
    Some((currency, sign * total))
}

pub const KINDS: [&str; 17] = [
    "Bill",
    "Receipt",
    "Payment",
    "Statement",
    "Paystub",
    "Letter",
    "Contract",
    "Tax form",
    "Warranty",
    "Certificate",
    "Report",
    "Note",
    "Postcard",
    "Manual",
    "Datasheet",
    "Reference",
    "Photo",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_receipt_number_can_be_read_from_a_stored_guess() {
        let guess: Guess =
            serde_json::from_str(r#"{"field":"number","state":"found","value":"A-0045","sure":1}"#).unwrap();
        assert_eq!(guess.field.name(), "number");
        assert_eq!(guess.value.as_deref(), Some("A-0045"));
    }

    #[test]
    fn thousandths_round_trip_without_rounding() {
        for (input, units, canonical) in [
            ("KWD12.345", 12345, "KWD12.345"),
            ("KWD12.34", 12340, "KWD12.340"),
            ("BHD10", 10000, "BHD10.000"),
            ("JOD-0.001", -1, "JOD-0.001"),
        ] {
            let (code, minor) = parse_money(input).unwrap();
            assert_eq!(minor, units);
            assert_eq!(money(code, minor), canonical);
        }
        for input in ["KWD12.3456", "KWD.001", "USD1.001", "BHD9223372036854775.808"] {
            assert_eq!(parse_money(input), None);
        }
    }

    #[test]
    fn an_amount_has_one_form() {
        for (value, currency, minor, form) in [
            ("USD1204.05", "USD", 120_405, "USD1204.05"),
            ("USD45", "USD", 4500, "USD45.00"),
            ("EUR-0.05", "EUR", -5, "EUR-0.05"),
            ("JPY8642.00", "JPY", 8642, "JPY8642"),
            ("JPY-267", "JPY", -267, "JPY-267"),
        ] {
            assert_eq!(parse_money(value), Some((currency, minor)), "{value}");
            assert_eq!(money(currency, minor), form);
        }
        for value in [
            "USD", "USD1.2", "USD1.2.", "USD1,204", "JPY12.99", "usd5", "$5.00", "USD--5", "円円5", "",
        ] {
            assert_eq!(parse_money(value), None, "{value}");
        }
    }
}
