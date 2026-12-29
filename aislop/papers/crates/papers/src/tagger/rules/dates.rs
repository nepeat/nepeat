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
    let forms: [(String, Read); 7] = [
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
        // American papers write the month first.
        (r"(?:^|[^\d/-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b".into(), |c| {
            let year = if c[3].len() == 2 {
                format!("20{}", &c[3])
            } else {
                c[3].into()
            };
            day(&year, c[1].parse().ok()?, &c[2]).or_else(|| day(&year, c[2].parse().ok()?, &c[1]))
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

fn all(text: &str) -> Vec<(NaiveDate, Range<usize>)> {
    let mut found: Vec<(NaiveDate, Range<usize>)> = vec![];
    for (form, read) in FORMS.iter() {
        for c in form.captures_iter(text) {
            // The first letter of the match can be the one before the date.
            let range = c.get(1).map_or(0, |m| m.start())..c.get(0).map_or(0, |m| m.end());
            if let Some(date) = read(&c)
                && !found.iter().any(|(_, f)| f.start < range.end && range.start < f.end)
            {
                found.push((date, range));
            }
        }
    }
    found.sort_by_key(|f| f.1.start);
    found
}

pub(super) fn any(text: &str) -> bool {
    !all(text).is_empty()
}

/// The text is a date and nearly nothing else.
pub(super) fn only(text: &str) -> bool {
    all(text).first().is_some_and(|(_, r)| text.trim().len() < r.len() + 12)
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
    for (at, line) in paper.lines.iter().enumerate() {
        let mut last = 0;
        for (date, range) in all(&line.text) {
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
                sure: line.sure,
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
        .filter(|c| c.date <= paper.arrived)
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
        for (text, date) in [
            ("December 14, 2026", "2026-12-14"),
            ("Dec 9, 2026", "2026-12-09"),
            ("3 March 2025", "2025-03-03"),
            ("05/02/25", "2025-05-02"),
            ("Invoicedate12/17/2026", "2026-12-17"),
            ("03/14/2025 16:42", "2025-03-14"),
            ("2024-07-19", "2024-07-19"),
            ("発行日 2026年12月10日", "2026-12-10"),
            ("令和8年10月1日", "2026-10-01"),
            ("中華民國 115 年 4 月 20 日", "2026-04-20"),
        ] {
            assert_eq!(
                all(text).first().map(|d| d.0.to_string()).as_deref(),
                Some(date),
                "{text}"
            );
        }
        assert_eq!(all("Policy 41-7702-9, 13/45/2026"), []);
    }
}
