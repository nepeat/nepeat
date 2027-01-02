//! Finds dates and says what they are for.

use super::Paper;
use crate::date::{Date, Precision};
use crate::wire::Place;
use chrono::{Datelike, NaiveDate};
use regex::{Captures, Regex};
use std::{ops::Range, sync::LazyLock};

const MONTHS: [&str; 12] = [
    "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
];

type Read = fn(&Captures<'_>) -> Option<NaiveDate>;

const MONTH: &str = r"(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?";

static FORMS: LazyLock<Vec<(Regex, Read)>> = LazyLock::new(|| {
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
    date: Date,
    /// Another day can be meant as well, and nothing says which.
    ambiguous: bool,
    range: Range<usize>,
}

fn partial(text: &str) -> Option<Found> {
    static SHORT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(&format!(
            r"(?ix)^\s*(?:(?:(?:invoice|bill|statement|issue|publication|release|print|pay|due)\s+date|date(?:\s+of\s+issue)?|(?:rates\s+)?effective|issued|published|revised|printed|revision|edition|payment\s+due|due|pay\s+by|expires|valid\s+until|ends|発行日|発行|日付|日期|支払期限)\s*[:：-]?\s*)?
            (?P<value>(?:{MONTH}\s*,?\s+|(\d{{1,2}})/)?((?:19|20)\d{{2}})(?:[-/](\d{{1,2}})|\s*年(?:\s*(\d{{1,2}})\s*月)?)?)\s*[.]?\s*$"
        )).unwrap()
    });
    let c = SHORT.captures(text)?;
    let year = &c[4];
    let mut months = [2, 3, 5, 6].into_iter().filter_map(|i| c.get(i));
    let date = if let Some(m) = months.next() {
        if months.next().is_some() {
            return None;
        }
        let m = month(m.as_str()).or_else(|| m.as_str().parse().ok())?;
        format!("{year}-{m:02}").parse().ok()?
    } else {
        year.parse().ok()?
    };
    Some(Found {
        date,
        ambiguous: false,
        range: c.name("value")?.range(),
    })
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
                Some("EUR" | "GBP" | "CHF" | "AUD" | "NZD" | "SGD" | "SEK" | "NOK" | "DKK" | "ISK") => Some(First::Day),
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
            found.push(Found {
                date: date.into(),
                ambiguous,
                range,
            });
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
    if found.is_empty()
        && let Some(short) = partial(text)
    {
        found.push(short);
    }
    found.sort_by_key(|f| f.range.start);
    found
}

/// Enough to see that something is a date.
const ANY_WAY: Way = Way {
    first: None,
    arrived: NaiveDate::from_ymd_opt(2050, 1, 1).expect("a day"),
};

/// Where a day stands whose words before and behind it fit, also when it goes on in the next line. One that can be another
/// day as well does not count.
fn locate_where(paper: &Paper, date: Date, fits: impl Fn(&str, &str) -> bool) -> Option<Place> {
    let way = Way::of(paper);
    paper.lines.iter().enumerate().find_map(|(at, line)| {
        let next = paper
            .lines
            .get(at + 1)
            .filter(|next| date.precision == Precision::Day && next.page == line.page);
        let text = format!("{} {}", line.text, next.map_or("", |next| &next.text));
        let low = text.to_ascii_lowercase();
        let mut last = 0;
        let mut found = all(&text, &way).into_iter().filter(|d| d.range.start < line.text.len());
        found.find_map(|d| {
            let before = words_before(paper, at, &low[last..d.range.start]);
            last = d.range.end;
            let behind: String = low[d.range.end..].chars().take(6).collect();
            (d.date == date && !d.ambiguous && fits(&before, &behind))
                .then(|| line.place(d.range.start..d.range.end.min(line.text.len())))
        })
    })
}

pub(super) fn locate(paper: &Paper, date: Date) -> Option<Place> {
    locate_where(paper, date, |_, _| true)
}

/// Where the day stands on which the paper was made. The words beside it must not say that it is for something else.
pub(super) fn locate_written(paper: &Paper, date: Date) -> Option<Place> {
    let other = candidates(paper)
        .iter()
        .any(|c| c.date != date && c.date.first <= paper.arrived);
    locate_where(paper, date, |before, _| {
        let for_something_else = FOR_SOMETHING_ELSE.iter().chain(&["service date"]).any(|w| {
            // The day of a visit is the day of the paper when no other one is there.
            before.contains(w) && (*w != "visit" || other)
        });
        date.first <= paper.arrived && !for_something_else && !FOR_PAYING.is_match(before)
    })
}

/// Where the day stands by which something has to be done. The words around it say so.
pub(super) fn locate_due(paper: &Paper, date: Date) -> Option<Place> {
    const UNTIL: [&str; 13] = [
        "by", "before", "until", "till", "through", "deadline", "no later", "within", "respond", "以前", "まで", "前",
        "截止",
    ];
    locate_where(paper, date, |before, behind| match payment_label(before) {
        Some(label) => label != Payment::Historical,
        None => FOR_PAYING.is_match(behind) || UNTIL.iter().any(|w| before.contains(w) || behind.contains(w)),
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

#[derive(PartialEq)]
enum Payment {
    Historical,
    General,
    Specific,
}

static FOR_PAYING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?x)
        \b(?P<history>previous|prior|last|past|original|former)[\s-]*
            (?:(?:month['’]?s?|bill|statement|minimum|payment|amount|balance|total|was)\s*[:-]?\s*)*due(?:\s*(?:date|by|on))*\b
        |(?P<current>\b(?:(?:minimum\s*)?payment\s*due(?:\s*(?:date|by|on))*|pay\s*by|please\s*pay|current\s*(?:amount|balance)?\s*due)\b
            |支払期限|お支払期日|振込期限|缴费截止|繳費期限|截止日期)
        |\b(?:(?:amount|balance|total|minimum|payment)\s*)*due(?:\s*(?:date|by|on))*\b",
    )
    .expect("payment labels")
});

fn payment_label(before: &str) -> Option<Payment> {
    let label = FOR_PAYING.captures_iter(before).last()?;
    Some(if label.name("history").is_some() {
        Payment::Historical
    } else if label.name("current").is_some() {
        Payment::Specific
    } else {
        Payment::General
    })
}

struct Candidate {
    line: usize,
    date: Date,
    /// The words before it in the line, or else beside or above the line.
    before: String,
    alone: bool,
    in_a_sentence: bool,
    top: f32,
    page: u32,
    sure: f32,
    place: Place,
}

/// The words right before a date say what it is, not those at the start of a long sentence. Without any it is the label.
fn words_before(paper: &Paper, at: usize, own: &str) -> String {
    let own = own.trim();
    if matches!(own, "" | ":" | "：") {
        return paper.label(at);
    }
    let long = own.chars().count().saturating_sub(28);
    if long > 0
        && let Some(label) = FOR_PAYING.find_iter(own).last()
        && own[label.end()..].chars().count() < 28
        && own[label.start()..].chars().count() > 28
    {
        return own[label.start()..].to_owned();
    }
    own.chars().skip(long).collect()
}

fn candidates(paper: &Paper) -> Vec<Candidate> {
    let mut out = vec![];
    let way = Way::of(paper);
    for (at, line) in paper.lines.iter().enumerate() {
        let mut last = 0;
        for Found { date, ambiguous, range } in all(&line.text, &way) {
            let before = words_before(paper, at, line.low.get(last..range.start).unwrap_or_default());
            last = range.end;
            out.push(Candidate {
                line: at,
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

pub(super) fn effective(paper: &Paper) -> Option<(Date, f32, Place)> {
    let mut dates = candidates(paper).into_iter().filter(|c| c.before.contains("effective"));
    let first = dates.next()?;
    let sure = if dates.any(|c| c.date != first.date) { 0.6 } else { 0.95 };
    Some((first.date, first.sure * sure, first.place))
}

pub(super) fn notice(paper: &Paper) -> Option<(Date, f32, Place)> {
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:sent|date|notice date|date of notice|issued|issue date)[: ]*(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?)?$").unwrap()
    });
    static UTC: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\d:\d\d(?::\d\d)?(?:\.\d+)?\s*(?:z|utc|gmt|[+-]00:?00)\b").unwrap());
    let mut notices = candidates(paper)
        .into_iter()
        .filter(|c| c.date.first <= paper.arrived && LABEL.is_match(&c.before));
    let first = notices.next()?;
    let sure = if UTC.is_match(&paper.lines[first.line].low) || notices.any(|c| c.date != first.date) {
        0.6
    } else {
        0.95
    };
    Some((first.date, first.sure * sure, first.place))
}

pub(super) fn payroll(paper: &Paper, stub: &mut crate::wire::Paystub) -> Option<(Date, f32, Place)> {
    let dates = candidates(paper);
    let named = |labels: &[&str]| {
        let mut matches = dates
            .iter()
            .filter(|c| labels.contains(&c.before.trim_end_matches([' ', ':'])));
        let first = matches.next()?;
        matches.all(|c| c.date == first.date).then_some(first)
    };
    let day = named(&["pay date", "check date", "payment date"])
        .filter(|c| c.date.precision != Precision::Year && c.date.first <= paper.arrived)
        .map(|c| (c.date, c.sure, c.place.clone()));
    let start = named(&["period beginning", "pay period start"]);
    let end = named(&["period ending", "pay period end"]);
    let period = start
        .zip(end)
        .or_else(|| {
            let pair = dates.windows(2).find(|pair| {
                matches!(pair[0].before.trim_end_matches([' ', ':']), "period" | "pay period")
                    && pair[0].page == pair[1].page
                    && matches!(pair[1].before.trim(), "-" | "–" | "to")
            })?;
            Some((&pair[0], &pair[1]))
        })
        .filter(|(a, b)| a.date <= b.date && a.sure >= crate::wire::SURE && b.sure >= crate::wire::SURE);
    if let Some((a, b)) = period {
        stub.start = Some(a.date.to_string());
        stub.end = Some(b.date.to_string());
    }
    day
}

/// Each date that is not to come, and how much speaks for it as the day the paper was written. Below zero it is another day.
fn scored(paper: &Paper) -> Vec<(f32, Candidate)> {
    candidates(paper)
        .into_iter()
        .filter(|c| c.date.first <= paper.arrived && !FOR_PAYING.is_match(&c.before))
        .map(|c| {
            if c.date.precision != Precision::Day {
                let unrelated = FOR_SOMETHING_ELSE
                    .iter()
                    .chain(&["copyright", "©", "tax year", "model", "total"])
                    .any(|w| !matches!(*w, "revision" | "printed") && c.before.contains(w));
                return (if unrelated { -1.0 } else { 3.5 }, c);
            }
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
        .collect()
}

pub(super) fn possible(paper: &Paper) -> Vec<Date> {
    let found = scored(paper).into_iter().filter(|(score, _)| *score >= 0.0);
    found.map(|(_, c)| c.date).collect()
}

/// The date the paper was written.
pub(super) fn written(paper: &Paper) -> Option<(Date, f32, Place)> {
    let mut scored = scored(paper);
    let precision = scored
        .iter()
        .filter(|(score, _)| *score >= 0.0)
        .map(|(_, c)| c.date.precision)
        .max()?;
    scored.retain(|(_, c)| c.date.precision == precision);
    scored.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (score, best) = scored.first()?;
    if precision == Precision::Year && paper.year_is_period() {
        return None;
    }
    let other = scored.iter().find(|s| s.1.date != best.date).map_or(-1.0, |s| s.0);
    let lead = (score - other).clamp(0.0, 2.0) / 2.0;
    let sure = (0.35 + 0.1 * score.min(3.5) + 0.28 * lead) * best.sure.max(0.5);
    Some((best.date, sure.min(0.97), best.place.clone()))
}

fn payment(paper: &Paper) -> Option<(Candidate, bool)> {
    let mut dates: Vec<_> = candidates(paper)
        .into_iter()
        .filter_map(|c| match payment_label(&c.before)? {
            Payment::Historical => None,
            label => Some((label == Payment::Specific, c)),
        })
        .collect();
    dates.sort_by_key(|(specific, c)| std::cmp::Reverse((c.date.precision, *specific)));
    let mut dates = dates.into_iter();
    let (_, found) = dates.next()?;
    let conflict = dates.any(|(_, c)| c.date.last() < found.date.first || c.date.first > found.date.last());
    Some((found, conflict))
}

impl Paper {
    pub(in crate::tagger) fn competing_deadlines(&self) -> bool {
        payment(self).is_some_and(|(_, conflict)| conflict)
    }
}

/// The day by which something has to be paid.
pub(super) fn due(paper: &Paper) -> Option<(Date, f32, Place)> {
    let (found, conflict) = payment(paper)?;
    let near = (paper.arrived - found.date.first).num_days().abs() < 400;
    Some((
        found.date,
        if near && !conflict { 0.9 } else { 0.7 } * found.sure.max(0.5),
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
