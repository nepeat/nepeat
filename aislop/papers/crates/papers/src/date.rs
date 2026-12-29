use chrono::{Datelike, Months, NaiveDate};
use std::{fmt, str::FromStr};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum Precision {
    Year,
    Month,
    Day,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct Date {
    pub first: NaiveDate,
    pub precision: Precision,
}

impl Date {
    pub fn last(self) -> NaiveDate {
        let months = match self.precision {
            Precision::Day => return self.first,
            Precision::Month => 1,
            Precision::Year => 12,
        };
        (self.first + Months::new(months)).pred_opt().unwrap()
    }

    pub fn label(self) -> String {
        self.first
            .format(match self.precision {
                Precision::Year => "%Y",
                Precision::Month => "%B %Y",
                Precision::Day => "%B %-d, %Y",
            })
            .to_string()
    }
}

impl From<NaiveDate> for Date {
    fn from(first: NaiveDate) -> Self {
        Self {
            first,
            precision: Precision::Day,
        }
    }
}

impl FromStr for Date {
    type Err = ();

    fn from_str(s: &str) -> Result<Self, ()> {
        let (precision, suffix) = match s.len() {
            4 => (Precision::Year, "-01-01"),
            7 => (Precision::Month, "-01"),
            10 => (Precision::Day, ""),
            _ => return Err(()),
        };
        let first: NaiveDate = format!("{s}{suffix}").parse().map_err(|_| ())?;
        let date = Self { first, precision };
        (date.to_string() == s).then_some(date).ok_or(())
    }
}

impl fmt::Display for Date {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.precision {
            Precision::Day => self.first.fmt(f),
            Precision::Month => write!(f, "{:04}-{:02}", self.first.year(), self.first.month()),
            Precision::Year => write!(f, "{:04}", self.first.year()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_canonical_calendar_dates() {
        for value in ["2024", "2024-02", "2024-02-29"] {
            let date: Date = value.parse().unwrap();
            assert_eq!(date.to_string(), value);
            assert_eq!(
                date.last().to_string(),
                if value == "2024" { "2024-12-31" } else { "2024-02-29" }
            );
        }
        for value in [
            "202",
            "2024-2",
            "2024-00",
            "2024-13",
            "2023-02-29",
            "2024-01-",
            "2024-xx",
            "2024- 2",
        ] {
            assert!(value.parse::<Date>().is_err());
        }
    }
}
