//! What the services say to each other. Each side can be replaced by anything that speaks this.

use chrono::NaiveDate;
use page_reader::{Page, Quad};
use serde::{Deserialize, Serialize};
use std::fmt;

/// The most bytes of a file that comes in.
pub const LARGEST_FILE: usize = 256 << 20;

/// The answer of a service to `GET /healthz`. The version changes when its results may.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct About {
    pub name: String,
    pub version: String,
}

/// The reader's answer to `POST /read?from=1&to=10` with the file as the body.
#[derive(Debug, Deserialize, Serialize)]
pub struct Read {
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
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Tagged {
    #[serde(flatten)]
    pub by: About,
    pub guesses: Vec<Guess>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Hash, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Field {
    Title,
    Kind,
    Sender,
    Date,
    Amount,
    Due,
    Maker,
    Model,
    Summary,
}

impl Field {
    pub const ALL: [Field; 9] = [
        Field::Title,
        Field::Kind,
        Field::Sender,
        Field::Date,
        Field::Amount,
        Field::Due,
        Field::Maker,
        Field::Model,
        Field::Summary,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Field::Title => "title",
            Field::Kind => "kind",
            Field::Sender => "sender",
            Field::Date => "date",
            Field::Amount => "amount",
            Field::Due => "due",
            Field::Maker => "maker",
            Field::Model => "model",
            Field::Summary => "summary",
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

/// A date and a due day are `2026-12-29`, an amount is `USD286.40`, and a kind is one of [`KINDS`].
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

/// Currencies without a smaller unit.
const WHOLE: [&str; 2] = ["JPY", "KRW"];

/// The one form of an amount: `USD45.00` and `JPY8642`.
pub fn amount(currency: &str, number: &str) -> String {
    let number = number.replace(',', "");
    let (whole, cents) = number.split_once('.').unwrap_or((&number, "00"));
    if WHOLE.contains(&currency) {
        format!("{currency}{whole}")
    } else {
        format!("{currency}{whole}.{cents}")
    }
}

pub const KINDS: [&str; 12] = [
    "Bill",
    "Receipt",
    "Statement",
    "Letter",
    "Contract",
    "Tax form",
    "Warranty",
    "Certificate",
    "Report",
    "Note",
    "Manual",
    "Datasheet",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_has_one_form() {
        assert_eq!(amount("USD", "1,204"), "USD1204.00");
        assert_eq!(amount("USD", "73.15"), "USD73.15");
        assert_eq!(amount("JPY", "8,642.00"), "JPY8642");
    }
}
