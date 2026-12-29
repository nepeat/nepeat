//! Finds dates and says what they are for.

use super::Paper;
use crate::wire::Place;
use chrono::{Datelike, NaiveDate};
use regex::{Captures, Regex};
use std::{ops::Range, sync::LazyLock};

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

type Read = fn(&Captures<'_>) -> Option<NaiveDate>;

static FORMS: LazyLock<Vec<(Regex, Read)>> = LazyLock::new(|| {
    const MONTH: &str = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?";
    let forms: [(String, Read); 6] = [
        (
            format!(r"(?i){MONTH}\s*(\d{{1,2}})(?:st|nd|rd|th)?\s*[,.]?\s*(\d{{4}})\b"),
            |c| day(&c[3], month(&c[1])?, &c[2]),
        ),
        (
            format!(r"(?i)(?:^|[^\d/])(\d{{1,2}})(?:st|nd|rd|th)?\s+{MONTH},?\s+(\d{{4}})\b"),
            |c| day(&c[3], month(&c[2])?, &c[1]),
        ),
        (r"(?:^|[^\d/])(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b".into(), |c| {
            day(&c[1], c[2].parse().ok()?, &c[3])
        }),
        (r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日".into(), |c| {
            day(&c[1], c[2].parse().ok()?, &c[3])
        }),
        (
            r"(令和|平成|昭和)\s*(\d{1,2}|元)\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日".into(),
            |c| {
                let start = match &c[1] {
                    "令和" => 2018,
                    "平成" => 1988,
                    _ => 1925,
                };
                day(
                    &(start + c[2].parse().unwrap_or(1)).to_string(),
                    c[3].parse().ok()?,
                    &c[4],
                )
            },
        ),
        (
            r"民國\s*(\d{1,3})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日".into(),
            |c| {
                day(
                    &(1911 + c[1].parse::<i32>().ok()?).to_string(),
                    c[2].parse().ok()?,
                    &c[3],
                )
            },
        ),
    ];
    forms
        .into_iter()
        .map(|(pattern, read)| (Regex::new(&pattern).expect("a valid pattern"), read))
        .collect()
});

fn month(name: &str) -> Option<u32> {
    let start = name.get(..3)?.to_ascii_lowercase();
    Some(MONTHS.iter().position(|m| *m == start)? as u32 + 1)
}

fn day(year: &str, month: u32, day: &str) -> Option<NaiveDate> {
    NaiveDate::from_ymd_opt(year.parse().ok()?, month, day.parse().ok()?).filter(|d| (1900..2100).contains(&d.year()))
}

/// Which of two small numbers is the day, as in 03/04/2026.
#[derive(Clone, Copy, Debug, PartialEq)]
enum First {
    Month,
    Day,
}

/// "03/04/2026" and "12/17/26".
static NUMBERS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?:^|[^\d/.-])(\d{1,2})([/.-])(\d{1,2})([/.-])(\d{4}|\d{2})\b").expect("a valid pattern")
});

struct Found {
    date: NaiveDate,
    /// Another day can be meant as well, and nothing says which.
    ambiguous: bool,
    range: Range<usize>,
}

/// What the paper says about how it writes dates.
struct Way {
    first: Option<First>,
    arrived: NaiveDate,
}

impl Way {
    fn of(paper: &Paper) -> Self {
        static HINT: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"(?i)\b(?:(dd?[/. -]mm?)|(mm?[/. -]dd?))[/. -]y").expect("a valid pattern"));
        let one = |mut found: Vec<First>| {
            found.dedup();
            if let [first] = found[..] { Some(first) } else { None }
        };
        let texts = || paper.lines.iter().map(|l| l.text.as_str());
        let hints = texts().flat_map(|t| HINT.captures_iter(t));
        let hints: Vec<_> = hints
            .map(|c| if c.get(1).is_some() { First::Day } else { First::Month })
            .collect();
        // A day after the 12th gives away the order of the others.
        let days = texts().flat_map(|t| NUMBERS.captures_iter(t)).filter_map(|c| {
            let (a, b): (u32, u32) = (c[1].parse().ok()?, c[3].parse().ok()?);
            match (a > 12, b > 12) {
                (true, false) if c[5].len() == 4 => Some(First::Day),
                (false, true) => Some(First::Month),
                _ => None,
            }
        });
        let days: Vec<_> = days.collect();
        let first = if !hints.is_empty() {
            one(hints)
        } else if !days.is_empty() {
            one(days)
        } else {
            match super::currency::of(paper, &[]).as_deref() {
                Some("USD") => Some(First::Month),
                Some("EUR" | "GBP" | "CHF" | "AUD" | "NZD" | "SGD" | "SEK" | "NOK" | "DKK") => Some(First::Day),
                _ => None,
            }
        };
        Self {
            first,
            arrived: paper.arrived,
        }
    }

    fn read(&self, c: &Captures<'_>) -> Option<(NaiveDate, bool)> {
        if c[2] != c[4] {
            return None;
        }
        let (a, b): (u32, u32) = (c[1].parse().ok()?, c[3].parse().ok()?);
        let last: i32 = c[5].parse().ok()?;
        let near = |year: i32| {
            if 2000 + year > self.arrived.year() + 2 {
                1900 + year
            } else {
                2000 + year
            }
        };
        let year = if c[5].len() == 2 { near(last) } else { last };
        let month_first = NaiveDate::from_ymd_opt(year, a, b);
        let day_first = NaiveDate::from_ymd_opt(year, b, a);
        let (date, other) = match self.first {
            Some(First::Day) => (day_first.or(month_first), None),
            Some(First::Month) => (month_first.or(day_first), None),
            None => (month_first.or(day_first), day_first),
        };
        let date = date.filter(|d| (1900..2100).contains(&d.year()))?;
        let mut ambiguous = other.is_some_and(|other| other != date);
        if c[5].len() == 2 {
            // Some write the year first. That is the better reading when the usual one is long ago.
            let year_first = NaiveDate::from_ymd_opt(near(a as i32), b, last as u32);
            let age = |date: NaiveDate| (self.arrived - date).num_days().abs();
            ambiguous |= year_first.is_some_and(|other| other != date && age(other) < age(date) && age(date) > 1000);
        }
        Some((date, ambiguous))
    }
}

fn all(text: &str, way: &Way) -> Vec<Found> {
    let mut found: Vec<Found> = vec![];
    let mut add = |c: &Captures<'_>, read: Option<(NaiveDate, bool)>| {
        // The first letter of the match can be the one before the date.
        let range = c.get(1).map_or(0, |m| m.start())..c.get(0).map_or(0, |m| m.end());
        if let Some((date, ambiguous)) = read
            && !found
                .iter()
                .any(|f| f.range.start < range.end && range.start < f.range.end)
        {
            found.push(Found { date, ambiguous, range });
        }
    };
    for (form, read) in FORMS.iter() {
        for c in form.captures_iter(text) {
            add(&c, read(&c).map(|date| (date, false)));
        }
    }
    for c in NUMBERS.captures_iter(text) {
        add(&c, way.read(&c));
    }
    found.sort_by_key(|f| f.range.start);
    found
}

/// Enough to see that something is a date.
const ANY_WAY: Way = Way {
    first: None,
    arrived: NaiveDate::from_ymd_opt(2050, 1, 1).expect("a day"),
};

pub(super) fn locate(paper: &Paper, date: NaiveDate) -> Option<Place> {
    let way = Way::of(paper);
    paper.lines.iter().find_map(|line| {
        all(&line.text, &way)
            .into_iter()
            .find(|d| d.date == date)
            .map(|d| line.place(d.range))
    })
}

pub(super) fn any(text: &str) -> bool {
    !all(text, &ANY_WAY).is_empty()
}

/// The text is a date and nearly nothing else.
pub(super) fn only(text: &str) -> bool {
    let found = all(text, &ANY_WAY);
    found.first().is_some_and(|f| text.trim().len() < f.range.len() + 12)
}

const FOR_THE_PAPER: [&str; 22] = [
    "invoice date",
    "bill date",
    "statement date",
    "notice date",
    "issue date",
    "date of issue",
    "date issued",
    "issued",
    "letter date",
    "order date",
    "date of purchase",
    "report date",
    "signed on",
    "as of",
    "date",
    "発行日",
    "領収日",
    "报告日期",
    "账单日期",
    "购买日期",
    "日期",
    "日付",
];
const FOR_SOMETHING_ELSE: [&str; 40] = [
    "due",
    "pay by",
    "birth",
    "dob",
    "born",
    "expire",
    "valid",
    "until",
    "through",
    "period",
    "from ",
    "before",
    "after",
    "deliver",
    "received",
    "respond",
    "appeal",
    "visit",
    "begin",
    "start",
    "effective",
    "renew",
    "ends",
    "good until",
    "return by",
    "by ",
    "printed",
    "version",
    "revision",
    "期限",
    "截止",
    "有効",
    "生年月日",
    "出生",
    "まで",
    "から",
    "起",
    "至",
    "前",
    "ends on",
];
const FOR_PAYING: [&str; 13] = [
    "due date",
    "payment due",
    "pay by",
    "please pay",
    "due by",
    "due on",
    "due",
    "支払期限",
    "お支払期日",
    "振込期限",
    "缴费截止",
    "繳費期限",
    "截止日期",
];

struct Candidate {
    date: NaiveDate,
    /// The words before it in the line, or else beside or above the line.
    before: String,
    alone: bool,
    in_a_sentence: bool,
    top: f32,
    page: u32,
    sure: f32,
    place: Place,
}

fn candidates(paper: &Paper) -> Vec<Candidate> {
    let mut out = vec![];
    let way = Way::of(paper);
    for (at, line) in paper.lines.iter().enumerate() {
        let mut last = 0;
        for Found { date, ambiguous, range } in all(&line.text, &way) {
            let own = line.low.get(last..range.start).unwrap_or_default().trim().to_owned();
            last = range.end;
            // The words right before the date say what it is, not those at the start of a long sentence.
            let near: String = own
                .chars()
                .rev()
                .take(28)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let before = if own.is_empty() { paper.label(at) } else { near };
            out.push(Candidate {
                date,
                before,
                alone: line.text.trim().len() < range.len() + 4,
                in_a_sentence: line.text.chars().count() > 60,
                top: line.top(),
                page: line.page,
                // Below the limit for sure, whatever else speaks for it.
                sure: if ambiguous { line.sure * 0.6 } else { line.sure },
                place: line.place(range),
            });
        }
    }
    out
}

/// The date the paper was written.
pub(super) fn written(paper: &Paper) -> Option<(NaiveDate, f32, Place)> {
    let mut scored: Vec<(f32, Candidate)> = candidates(paper)
        .into_iter()
        .filter(|c| c.date <= paper.arrived && !FOR_PAYING.iter().any(|w| c.before.contains(w)))
        .map(|c| {
            let mut score: f32 = 1.0;
            score += if FOR_THE_PAPER.iter().any(|w| c.before.contains(w)) {
                2.5
            } else {
                0.0
            };
            score -= if FOR_SOMETHING_ELSE.iter().any(|w| c.before.contains(w)) {
                2.5
            } else {
                0.0
            };
            score += if c.alone && c.before.is_empty() {
                1.8
            } else if c.alone {
                0.6
            } else {
                0.0
            };
            score += if c.page == 1 && c.top < 0.35 { 0.8 } else { 0.0 };
            score -= if c.in_a_sentence { 1.2 } else { 0.0 };
            (score, c)
        })
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (score, best) = scored.first()?;
    if *score < 0.0 {
        return None;
    }
    let other = scored.iter().find(|s| s.1.date != best.date).map_or(-1.0, |s| s.0);
    let lead = (score - other).clamp(0.0, 2.0) / 2.0;
    let sure = (0.35 + 0.1 * score.min(3.5) + 0.28 * lead) * best.sure.max(0.5);
    Some((best.date, sure.min(0.97), best.place.clone()))
}

/// The day by which something has to be paid.
pub(super) fn due(paper: &Paper) -> Option<(NaiveDate, f32, Place)> {
    let found = candidates(paper)
        .into_iter()
        .find(|c| FOR_PAYING.iter().any(|w| c.before.contains(w)))?;
    let near = (paper.arrived - found.date).num_days().abs() < 400;
    Some((
        found.date,
        if near { 0.9 } else { 0.7 } * found.sure.max(0.5),
        found.place,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_read_in_the_ways_papers_write_them() {
        let american = Way {
            first: Some(First::Month),
            arrived: "2026-12-29".parse().unwrap(),
        };
        for (text, date) in [
            ("December 14, 2026", "2026-12-14"),
            ("Dec 9, 2026", "2026-12-09"),
            ("3 March 2025", "2025-03-03"),
            ("05/02/25", "2025-05-02"),
            ("03/14/98", "1998-03-14"),
            ("Invoicedate12/17/2026", "2026-12-17"),
            ("03/14/2025 16:42", "2025-03-14"),
            ("2024-07-19", "2024-07-19"),
            ("発行日 2026年12月10日", "2026-12-10"),
            ("令和8年10月1日", "2026-10-01"),
            ("中華民國 115 年 4 月 20 日", "2026-04-20"),
        ] {
            let found = all(text, &american);
            let found = found.first().map(|f| (f.date.to_string(), f.ambiguous));
            assert_eq!(found, Some((date.to_owned(), false)), "{text}");
        }
        assert!(all("Policy 41-7702-9, 13/45/2026", &american).is_empty());
    }

    #[test]
    fn a_date_that_can_be_two_days_is_not_sure() {
        let read = |first, text: &str| {
            let way = Way {
                first,
                arrived: "2026-12-29".parse().unwrap(),
            };
            all(text, &way)
                .first()
                .map(|f| (f.date.to_string(), f.ambiguous))
                .unwrap()
        };
        let is = |date: &str, ambiguous| (date.to_owned(), ambiguous);
        assert_eq!(read(None, "03/04/2026"), is("2026-03-04", true));
        assert_eq!(read(None, "04/04/2026"), is("2026-04-04", false));
        assert_eq!(read(Some(First::Day), "03/04/2026"), is("2026-04-03", false));
        assert_eq!(read(Some(First::Day), "17.12.2026"), is("2026-12-17", false));
        // 2001, or the first day of 2012.
        assert_eq!(read(Some(First::Month), "12/01/01"), is("2001-12-01", true));
        assert_eq!(read(Some(First::Month), "12/01/26"), is("2026-12-01", false));
    }
}
