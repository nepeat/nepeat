use super::super::{Paper, currency, found};
use crate::wire::{Field, Guess, PayRow, Paystub, Place, SURE, money, parse_money};
use regex::Regex;
use std::{ops::Range, sync::LazyLock};

pub(super) struct Parsed {
    pub(super) paystub: Paystub,
    pub(super) gross: Option<Guess>,
    pub(super) net: Option<Guess>,
    pub(super) sender: Option<Guess>,
}

struct Band {
    text: String,
    ends: Vec<(usize, Place)>,
    unsure: bool,
}

impl Band {
    fn place(&self, bytes: Range<usize>) -> Place {
        let at = |byte| &self.ends[self.ends.partition_point(|(end, _)| *end <= byte)].1;
        let first = at(bytes.start);
        let last = at(bytes.end - 1);
        Place {
            page: first.page,
            quad: [first.quad[0], last.quad[1], last.quad[2], first.quad[3]],
        }
    }

    fn end_of(&self, word: &str) -> Option<f32> {
        let start = self.text.to_ascii_lowercase().find(word)?;
        Some(self.place(start..start + word.len()).quad[1][0])
    }
}

fn tables(paper: &Paper) -> [Vec<Band>; 2] {
    static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\S+").unwrap());
    let mut words = paper
        .first_page()
        .flat_map(|line| {
            WORD.find_iter(&line.text)
                .map(|m| (m.as_str(), line.place(m.range()), line.sure < SURE))
        })
        .collect::<Vec<_>>();
    let middle = |place: &Place| (place.quad[0][1] + place.quad[2][1]) / 2.0;
    words.sort_by(|a, b| middle(&a.1).total_cmp(&middle(&b.1)));
    let beside = paper
        .first_page()
        .filter(|l| l.low.contains("benefits"))
        .map(|l| l.quad[0][0])
        .find(|&x| x > 0.45);
    // Without that table, notes can stand beside the first one.
    let year = || {
        let ends = paper
            .first_page()
            .filter(|l| l.low.trim_end().ends_with("year to date"));
        Some(ends.map(|l| l.quad[1][0]).reduce(f32::min)? + 0.015)
    };
    let divider = beside.map(|x| x - 0.005).or_else(year).unwrap_or(1.0);
    let mut tables = [vec![], vec![]];
    let mut rest = words.as_mut_slice();
    while let Some((_, first, _)) = rest.first() {
        let y = middle(first);
        let tolerance = (first.quad[2][1] - first.quad[0][1]) * 0.45;
        let count = rest.partition_point(|(_, p, _)| middle(p) <= y + tolerance);
        let (band, tail) = rest.split_at_mut(count.max(1));
        rest = tail;
        band.sort_by(|a, b| a.1.quad[0][0].total_cmp(&b.1.quad[0][0]));
        let (left, right) = band.split_at(band.partition_point(|(_, p, _)| p.quad[0][0] < divider));
        for (table, words) in tables.iter_mut().zip([left, right]) {
            if words.is_empty() {
                continue;
            }
            let mut text = String::new();
            let mut ends = vec![];
            let mut unsure = false;
            for (word, place, uncertain) in words {
                unsure |= uncertain;
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(word);
                ends.push((text.len(), place.clone()));
            }
            table.push(Band { text, ends, unsure });
        }
    }
    tables
}

fn employer(paper: &Paper) -> Option<Guess> {
    if let Some(named) = super::employer(&super::rows(paper)) {
        return Some(named);
    }
    static COMPANY: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\w\W+(?:inc|llc|ltd|co|corp|corporation|company)\.?$").unwrap());
    let footer = paper
        .first_page()
        .filter(|l| l.top() > 0.62 && l.quad[0][0] < 0.35)
        .map(|l| l.low.trim())
        .collect::<std::collections::HashSet<_>>();
    paper
        .first_page()
        .filter(|l| l.top() < 0.28 && l.quad[0][0] < 0.35)
        .filter(|line| {
            let name = line.text.trim();
            name.starts_with(char::is_alphabetic)
                && !name.contains(':')
                && name.chars().count() <= 127
                && !line.low.starts_with("adp")
                && (footer.contains(line.low.trim()) || COMPANY.is_match(&line.low))
        })
        .min_by(|a, b| a.top().total_cmp(&b.top()))
        .map(|line| {
            found(
                Field::Sender,
                line.text.trim().into(),
                line.sure.min(0.95),
                Some(line.whole()),
            )
        })
}

#[derive(Default)]
struct Columns {
    rate: Option<f32>,
    hours: Option<f32>,
    current: Option<f32>,
    ytd: Option<f32>,
    /// The year to date stands first, so that no figure is known to be of this period.
    turned: bool,
}

impl Columns {
    fn header(band: &Band) -> Option<Self> {
        let current = band.end_of("this period").or_else(|| band.end_of("current"))?;
        let year = band.end_of("to date").or_else(|| band.end_of("ytd"))?;
        let hours = band.end_of("hours").or_else(|| band.end_of("units"));
        let rate = band.end_of("rate").zip(hours);
        Some(Self {
            rate: rate.map(|(a, b)| a - (b - a)),
            hours: rate.map(|(a, b)| (a + b) / 2.0),
            current: hours.map(|x| (x + current) / 2.0),
            ytd: Some((current + year) / 2.0),
            turned: year <= current,
        })
    }
}

#[derive(Default)]
struct Figures {
    name: String,
    rate: Option<String>,
    hours: Option<String>,
    current: Option<i64>,
    ytd: Option<i64>,
    place: Option<Place>,
    /// Hours whose point is lost, without a rate to tell 40 from 0.40.
    pointless: bool,
}

fn figures(band: &Band, columns: &Columns, earnings: bool) -> Option<Figures> {
    if earnings && let (Some(start), Some(end)) = (columns.hours, columns.current) {
        let mut hours = band
            .ends
            .iter()
            .enumerate()
            .filter(|(_, (_, place))| (start..end).contains(&place.quad[1][0]));
        if let Some((index, (last, place))) = hours.next()
            && hours.next().is_none()
            && index > 0
        {
            let first = band.ends[index - 1].0 + 1;
            let digit = (place.quad[1][0] - place.quad[0][0]) / (last - first) as f32;
            // The thousands of a wide amount reach into this column, one space before the rest.
            let wide = band
                .ends
                .get(index + 1)
                .is_some_and(|(_, next)| next.quad[0][0] - place.quad[1][0] < 2.0 * digit);
            let digits = &band.text[first..*last];
            if !wide && digits.bytes().all(|c| c.is_ascii_digit()) {
                let mut text = band.text.clone();
                text.replace_range(first..*last, &" ".repeat(digits.len()));
                let mut values = numbers(band, &text, columns, earnings)?;
                values.hours = Some(format!("{digits}.00"));
                values.pointless = values.rate.is_none();
                if digits.len() == 2 && !hours_match(&values, false) {
                    values.hours = Some(format!("0.{digits}"));
                    if !hours_match(&values, false) {
                        values.hours = Some(format!("{digits}.00"));
                    }
                }
                return Some(values);
            }
        }
    }
    numbers(band, &band.text, columns, earnings)
}

fn numbers(band: &Band, text: &str, columns: &Columns, earnings: bool) -> Option<Figures> {
    static NUMBER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?:^| )((?:[-–−] *\$?|\$ *[-–−]?)? *([0-9]{1,3}(?:[ ,][0-9]{3})+|[0-9]+)[. ]([0-9]{2,6})\*?)(?:\b|$)",
        )
        .unwrap()
    });
    let mut values = Figures::default();
    let mut end = 0;
    let mut first = text.len();
    let label = if earnings && let Some(rate) = columns.rate {
        band.ends
            .iter()
            .take_while(|(_, p)| p.quad[1][0] < rate)
            .last()
            .map_or(0, |(end, _)| *end)
    } else {
        0
    };
    let matches = NUMBER.captures_iter(&text[label..]).collect::<Vec<_>>();
    for (i, number) in matches.iter().enumerate() {
        let printed = number.get(1)?;
        let start = label + printed.start();
        if i > 0 && !text[end..start].trim_matches([' ', '*']).is_empty() {
            return None;
        }
        first = first.min(start);
        end = label + printed.end();
        let place = band.place(start..end);
        let x = place.quad[1][0];
        let sign = if printed.as_str().contains(['-', '–', '−']) {
            "-"
        } else {
            ""
        };
        let whole = number[2].replace([',', ' '], "");
        let decimal = format!("{sign}{whole}.{}", &number[3]);
        if earnings && columns.current.is_some_and(|at| x < at) {
            let slot = if columns.hours.is_some_and(|at| x < at) {
                &mut values.rate
            } else {
                &mut values.hours
            };
            if slot.replace(decimal).is_some() {
                return None;
            }
        } else {
            if number[3].len() != 2 {
                return None;
            }
            let cents = super::cents(&decimal).filter(|&n| n != i64::MIN)?;
            if i + 1 == matches.len() && (values.current.is_some() || columns.ytd.is_some_and(|at| x >= at)) {
                values.ytd = Some(cents);
            } else if values.current.replace(cents).is_some() {
                return None;
            } else {
                values.place = Some(place);
            }
        }
    }
    values.name = text[..first].trim_matches([' ', ':', '*']).to_owned();
    (!values.name.is_empty() && end > 0 && text[end..].trim_matches([' ', '*']).is_empty()).then_some(values)
}

fn hours_match(values: &Figures, salary: bool) -> bool {
    let (Some(rate), Some(hours)) = (&values.rate, &values.hours) else {
        return true;
    };
    let Some(current) = values.current else { return false };
    if salary
        && rate.split_once('.').is_some_and(|(_, digits)| digits.len() == 2)
        && super::cents(rate) == Some(current)
    {
        return true;
    }
    let scaled = |n: &str| {
        let (_, digits) = n.split_once('.')?;
        Some((i128::from(super::cents(n)?), 10i128.pow(digits.len() as u32)))
    };
    let (Some((r, rs)), Some((h, hs))) = (scaled(rate), scaled(hours)) else {
        return false;
    };
    let scale = rs * hs / 100;
    (r * h).abs_diff(i128::from(current) * scale) <= scale as u128
}

#[derive(Default)]
struct Statement {
    rows: Vec<PayRow>,
    gross: Option<(i64, Place)>,
    net: Option<(i64, Place)>,
    check: Option<(i64, f32)>,
    bad_hours: bool,
    bad_gross: bool,
    bad_deductions: bool,
    bad_payments: bool,
}

impl Statement {
    fn read(&mut self, bands: &[Band], code: &str, benefits: bool, salary: bool) {
        static TAX: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"\b(?:tax|surtax|medicare|social security|sdi|pfml|paid (?:family|medical)|withholding)\b")
                .unwrap()
        });
        let other = |s: &str| matches!(s, "other" | "other deductions" | "deductions other");
        let separate = bands.iter().any(|band| other(&band.text.to_ascii_lowercase()));
        let mut columns = Columns::default();
        let mut section = if benefits && self.net.is_some() && self.check.is_none() {
            "payments"
        } else {
            ""
        };
        for band in bands {
            let text = band.text.to_ascii_lowercase();
            if benefits && text.contains("benefits") {
                section = "benefits";
            }
            if let Some(header) = Columns::header(band) {
                if !benefits && (band.unsure || header.turned) {
                    self.bad_hours = true;
                    self.bad_gross = true;
                    self.bad_deductions = true;
                }
                columns = header;
                if !benefits {
                    section = "earnings";
                }
                continue;
            }
            if benefits {
                if text.starts_with("basis of pay") || text.contains("exemptions/allowances") {
                    break;
                }
            } else {
                if text.starts_with("gross pay") || text.starts_with("net pay") {
                    let gross = text.starts_with("gross");
                    let slot = if gross {
                        section = "deductions";
                        &mut self.gross
                    } else {
                        section = "payments";
                        &mut self.net
                    };
                    let value = figures(band, &columns, false).and_then(|v| v.current.zip(v.place));
                    let bad = band.unsure || slot.is_some() || value.is_none();
                    self.bad_gross |= bad && gross;
                    self.bad_deductions |= bad;
                    self.bad_payments |= bad && !gross;
                    *slot = value;
                    continue;
                }
                if matches!(text.as_str(), "statutory" | "deductions statutory" | "deductions") {
                    section = if separate { "statutory" } else { "deductions" };
                    continue;
                }
                if other(&text) {
                    section = "other";
                    continue;
                }
            }
            let payment = ["checking", "savings", "direct deposit", "net check"]
                .iter()
                .any(|label| text.starts_with(label));
            let group = match section {
                _ if payment && section != "benefits" => "payments",
                "payments" if self.check.is_none() && text.contains(['-', '–', '−']) => "payments",
                "deductions" if TAX.is_match(&text) => "statutory",
                "deductions" => "other",
                "" | "payments" => continue,
                group => group,
            };
            let values = figures(band, &columns, group == "earnings");
            if band.unsure || values.is_none() && (text.contains(|c: char| c.is_ascii_digit()) || payment) {
                match group {
                    "payments" => self.bad_payments = true,
                    "earnings" => self.bad_gross = true,
                    "statutory" | "other" => self.bad_deductions = true,
                    _ => (),
                }
            }
            let Some(values) = values else { continue };
            if group == "earnings" {
                self.bad_hours |=
                    !hours_match(&values, salary) || values.pointless || band.unsure && values.rate.is_some();
            }
            if group == "payments" {
                self.bad_payments |= values.current.is_none();
                if text.starts_with("net check") {
                    self.bad_payments |= self.check.is_some();
                    self.check = values.current.zip(values.place.map(|p| p.quad[0][1]));
                }
            }
            let amount = |value: i64| {
                money(
                    code,
                    match group {
                        "statutory" | "other" => -value.abs(),
                        "payments" => value.abs(),
                        _ => value,
                    },
                )
            };
            self.rows.push(PayRow {
                group: group.into(),
                name: values.name,
                hours: values.hours,
                rate: values.rate,
                current: values.current.map(amount),
                ytd: values.ytd.map(amount),
            });
        }
    }

    fn check_agrees(&self, paper: &Paper) -> bool {
        let Some((check, top)) = self.check else { return true };
        paper
            .first_page()
            .filter(|line| line.top() > top + 0.005)
            .flat_map(|line| line.text.split_whitespace().map(move |word| (line.sure, word)))
            .filter(|(_, word)| word.starts_with('$') && word.contains('.'))
            .all(|(sure, word)| sure >= SURE && super::dollars(word) == Some(check))
    }
}

/// What the first page says, if it is one. A letter about them has no such heading and no totals.
fn first(paper: &Paper) -> Option<String> {
    static ADP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\badp\b|\bco\. file dept\. clock vchr\.").unwrap());
    if !paper.first_page().any(|line| line.low.contains("earnings")) {
        return None;
    }
    let text = paper
        .first_page()
        .map(|line| line.low.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let starts = |label| paper.first_page().any(|line| line.low.trim_start().starts_with(label));
    let headed = paper.first_page().any(|line| line.low.trim() == "earnings statement")
        || starts("gross pay") && starts("net pay");
    (headed && text.contains("earnings statement") && ADP.is_match(&text)).then_some(text)
}

pub(super) fn matches(paper: &Paper) -> bool {
    first(paper).is_some()
}

pub(super) fn parse(paper: &Paper) -> Option<Parsed> {
    let text = first(paper)?;
    let [left, right] = tables(paper);
    let mut statement = Statement::default();
    let code = currency::of(paper, &["$".into()]);
    if let Some(code) = &code {
        let salary = text.contains("basis of pay: salary")
            || right
                .iter()
                .any(|band| band.text.eq_ignore_ascii_case("basis of pay: salary"));
        statement.read(&left, code, false, salary);
        statement.read(&right, code, true, false);
    }
    let sum = |groups: &[&str]| {
        statement
            .rows
            .iter()
            .filter(|row| groups.contains(&row.group.as_str()))
            .filter_map(|row| Some(i128::from(parse_money(row.current.as_deref()?)?.1)))
            .reduce(|sum, n| sum + n)
    };
    let gross = statement.gross.as_ref().map(|(n, _)| i128::from(*n));
    let net = statement.net.as_ref().map(|(n, _)| i128::from(*n));
    let hours = !statement.bad_hours;
    let earnings = !statement.bad_gross && gross.is_some() && sum(&["earnings"]) == gross;
    let deductions = !statement.bad_deductions
        && net.is_some()
        && gross.map(|g| g + sum(&["statutory", "other"]).unwrap_or(0)) == net;
    let copy = text.contains("non-negotiable")
        || text.contains("non negotiable")
        || paper.first_page().any(|l| l.low.trim() == "void");
    let payments = !statement.bad_payments
        && (copy || statement.check_agrees(paper))
        && sum(&["payments"]).map_or(copy && earnings && deductions, |paid| Some(paid) == net);
    let failed = [
        ("hours", hours),
        ("gross", earnings),
        ("deductions", deductions),
        ("payments", payments),
    ]
    .into_iter()
    .filter(|(_, ok)| !ok)
    .map(|(name, _)| name.into())
    .collect();
    let clear = paper.total == 1 && currency::of(paper, &[]) == code;
    let guess = |field, printed: Option<(i64, Place)>, proved| {
        let (amount, place) = printed?;
        Some(found(
            field,
            money(code.as_ref()?, amount),
            if clear && proved { 0.95 } else { 0.5 },
            Some(place),
        ))
    };
    Some(Parsed {
        paystub: Paystub {
            rows: statement.rows,
            failed,
            adp: true,
            ..Paystub::default()
        },
        gross: guess(Field::Gross, statement.gross, hours && earnings),
        net: guess(Field::Amount, statement.net, deductions && payments),
        sender: employer(paper),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tagger::rules::Line;

    fn slip() -> Paper {
        let mut lines = vec![];
        let mut put = |row: u32, right: f32, text: &str| {
            let n = text.chars().count();
            let left = right - n as f32 * 0.005;
            let y = row as f32 * 0.025 + if right < 0.3 { 0.002 } else { 0.0 };
            lines.push(Line {
                text: text.into(),
                low: text.to_ascii_lowercase(),
                page: 1,
                row: lines.len() as u32,
                quad: [[left, y], [right, y], [right, y + 0.01], [left, y + 0.01]],
                edges: (0..=n).map(|i| i as f32 / n as f32).collect(),
                size: 8.0,
                sure: 1.0,
            });
        };
        put(1, 0.82, "Earnings Statement");
        put(2, 0.32, "CO. FILE DEPT. CLOCK VCHR.");
        put(3, 0.20, "Kite String Theater");
        put(3, 0.80, "Period Ending:");
        put(4, 0.70, "Recipient Name");
        put(9, 0.21, "rate");
        put(9, 0.29, "salary/hours");
        put(9, 0.38, "this period");
        put(9, 0.48, "year to date");
        put(9, 0.65, "Other Benefits and");
        put(9, 0.81, "this period");
        put(9, 0.95, "year to date");
        put(10, 0.10, "Regular");
        put(10, 0.21, "12 3450");
        put(10, 0.29, "20 00");
        put(10, 0.38, "246 90");
        put(10, 0.48, "1 034 00");
        put(10, 0.70, "Employer Match");
        put(10, 0.81, "31 00");
        put(10, 0.95, "209 00");
        put(11, 0.10, "Bonus");
        put(11, 0.38, "33.73");
        put(11, 0.48, "71.08");
        put(11, 0.70, "Training");
        put(11, 0.95, "305 00");
        put(12, 0.10, "Holiday");
        put(12, 0.48, "82 40");
        put(13, 0.17, "Gross Pay");
        put(13, 0.38, "$280 63");
        put(13, 0.48, "1 187 48");
        put(14, 0.22, "Statutory");
        put(15, 0.20, "Federal Income Tax");
        put(15, 0.38, "-50 21");
        put(15, 0.48, "180 00");
        put(16, 0.20, "Other");
        put(17, 0.20, "Medical");
        put(17, 0.38, "-15 03*");
        put(17, 0.48, "60 12");
        put(18, 0.20, "*Transit");
        put(18, 0.38, "-5.08");
        put(19, 0.20, "Parking");
        put(19, 0.48, "19 42");
        put(20, 0.18, "Net Pay");
        put(20, 0.38, "$210 31");
        put(20, 0.48, "$927 94");
        put(21, 0.19, "Checking 1");
        put(21, 0.38, "-95 10");
        put(22, 0.16, "Savings");
        put(22, 0.38, "-48.20");
        put(23, 0.17, "Net Check");
        put(23, 0.38, "$67 01");
        put(24, 0.30, "* Excluded from federal taxable wages");
        put(30, 0.20, "Kite String Theater");
        put(31, 0.85, "ADP, Inc.");
        put(32, 0.78, "NON-NEGOTIABLE");
        lines.reverse();
        Paper {
            lines,
            total: 1,
            arrived: Default::default(),
            home_currency: "USD".into(),
        }
    }

    fn change(paper: &mut Paper, old: &str, new: &str) {
        let line = paper.lines.iter_mut().find(|l| l.text == old).unwrap();
        line.text = new.into();
        line.low = new.to_ascii_lowercase();
        let n = new.chars().count();
        line.edges = (0..=n).map(|i| i as f32 / n as f32).collect();
    }

    #[test]
    fn reads_both_tables_by_position_not_pdf_order_or_row_number() {
        let result = parse(&slip()).unwrap();
        let sender = result.sender.unwrap();
        assert_eq!(sender.value.as_deref(), Some("Kite String Theater"));
        assert!(sender.place.unwrap().quad[0][1] < 0.2);
        let gross = result.gross.unwrap();
        assert_eq!(gross.value.as_deref(), Some("USD280.63"));
        assert!(!gross.unsure());
        assert_eq!(gross.place.unwrap().quad[1][0], 0.38);
        let net = result.net.unwrap();
        assert_eq!(net.value.as_deref(), Some("USD210.31"));
        assert!(!net.unsure());
        assert_eq!(net.place.unwrap().quad[1][0], 0.38);
        assert!(result.paystub.adp);
        assert_eq!(result.paystub.failed, Vec::<String>::new());
        let rows = result.paystub.rows;
        assert_eq!(rows.len(), 12);
        let row = |name| rows.iter().find(|r| r.name == name).unwrap();
        assert_eq!(row("Regular").group, "earnings");
        assert_eq!(row("Regular").rate.as_deref(), Some("12.3450"));
        assert_eq!(row("Regular").hours.as_deref(), Some("20.00"));
        assert_eq!(row("Regular").ytd.as_deref(), Some("USD1034.00"));
        assert_eq!(row("Bonus").rate, None);
        assert_eq!(row("Bonus").hours, None);
        assert_eq!(row("Holiday").current, None);
        assert_eq!(row("Holiday").ytd.as_deref(), Some("USD82.40"));
        assert_eq!(row("Federal Income Tax").group, "statutory");
        assert_eq!(row("Federal Income Tax").current.as_deref(), Some("USD-50.21"));
        assert_eq!(row("Medical").group, "other");
        assert_eq!(row("Medical").current.as_deref(), Some("USD-15.03"));
        assert_eq!(row("Medical").ytd.as_deref(), Some("USD-60.12"));
        assert_eq!(row("Transit").current.as_deref(), Some("USD-5.08"));
        assert_eq!(row("Parking").current, None);
        assert_eq!(row("Parking").ytd.as_deref(), Some("USD-19.42"));
        assert_eq!(row("Employer Match").group, "benefits");
        assert_eq!(row("Employer Match").current.as_deref(), Some("USD31.00"));
        assert_eq!(row("Training").current, None);
        assert_eq!(row("Training").ytd.as_deref(), Some("USD305.00"));
        assert_eq!(row("Checking 1").group, "payments");
        assert_eq!(row("Checking 1").current.as_deref(), Some("USD95.10"));
        assert_eq!(row("Savings").current.as_deref(), Some("USD48.20"));
        assert_eq!(row("Net Check").current.as_deref(), Some("USD67.01"));
    }

    #[test]
    fn year_to_date_crosses_the_middle_and_payments_continue_above_benefits() {
        let mut paper = slip();
        change(&mut paper, "Savings", "Reserve");
        for line in &mut paper.lines {
            if line.quad[1][0] == 0.48 {
                for p in &mut line.quad {
                    p[0] += 0.06;
                }
            } else if matches!(line.text.as_str(), "Reserve" | "-48.20" | "Net Check" | "$67 01") {
                for p in &mut line.quad {
                    p[0] += 0.49;
                    p[1] -= 0.40;
                }
            }
        }
        let result = parse(&paper).unwrap();
        assert!(result.paystub.failed.is_empty());
        let rows = result.paystub.rows;
        let row = |name| rows.iter().find(|r| r.name == name).unwrap();
        assert_eq!(row("Reserve").group, "payments");
        assert_eq!(row("Net Check").group, "payments");
        assert_eq!(row("Employer Match").group, "benefits");
        assert_eq!(row("Regular").ytd.as_deref(), Some("USD1034.00"));
    }

    #[test]
    fn a_number_in_an_earning_label_is_not_part_of_the_year_to_date() {
        let mut paper = slip();
        change(&mut paper, "Holiday", "Shift $3 2");
        let result = parse(&paper).unwrap();
        assert!(result.paystub.failed.is_empty());
        let row = result.paystub.rows.iter().find(|r| r.name == "Shift $3 2").unwrap();
        assert_eq!(row.ytd.as_deref(), Some("USD82.40"));
        assert!(row.current.is_none());
    }

    #[test]
    fn the_first_column_of_the_header_is_not_the_employer() {
        let mut paper = slip();
        change(&mut paper, "CO. FILE DEPT. CLOCK VCHR.", "CO.");
        let sender = parse(&paper).unwrap().sender.unwrap();
        assert_eq!(sender.value.as_deref(), Some("Kite String Theater"));
    }

    #[test]
    fn a_wide_amount_is_not_split_into_hours() {
        let mut paper = slip();
        for (old, new) in [
            ("33.73", "12 033 73"),
            ("$280 63", "$12 280 63"),
            ("$210 31", "$12 210 31"),
            ("-95 10", "-12 095 10"),
        ] {
            change(&mut paper, old, new);
        }
        // As a PDF has it: each word has its own place, and the thousands stand left of the middle of the columns.
        for line in &mut paper.lines {
            if line.quad[1][0] == 0.29 {
                line.quad[1][0] = 0.33;
                line.quad[2][0] = 0.33;
            }
        }
        let result = parse(&paper).unwrap();
        assert_eq!(result.paystub.failed, Vec::<String>::new());
        let bonus = result.paystub.rows.iter().find(|r| r.name == "Bonus").unwrap();
        assert_eq!(bonus.current.as_deref(), Some("USD12033.73"));
        assert_eq!(bonus.hours, None);
        assert_eq!(result.gross.unwrap().value.as_deref(), Some("USD12280.63"));
    }

    #[test]
    fn hours_that_lost_their_point_are_a_question_without_a_rate() {
        let mut paper = slip();
        change(&mut paper, "20 00", "40");
        paper.lines.retain(|l| l.text != "12 3450");
        let result = parse(&paper).unwrap();
        assert_eq!(result.paystub.failed, ["hours"]);
        assert!(result.gross.unwrap().unsure());
    }

    #[test]
    fn the_year_to_date_in_the_first_column_proves_nothing() {
        let mut paper = slip();
        for line in &mut paper.lines {
            let x = match line.quad[1][0] {
                0.38 => 0.10,
                0.48 => -0.10,
                _ => continue,
            };
            for p in &mut line.quad {
                p[0] += x;
            }
        }
        paper.lines.retain(|l| !matches!(l.text.as_str(), "12 3450" | "20 00"));
        let result = parse(&paper).unwrap();
        assert!(result.gross.is_none_or(|g| g.unsure()));
        assert!(result.net.is_none_or(|g| g.unsure()));
    }

    #[test]
    fn notes_beside_the_first_table_are_not_part_of_its_rows() {
        let mut paper = slip();
        paper
            .lines
            .retain(|l| !(0.2..0.32).contains(&l.top()) || l.quad[1][0] < 0.5);
        let note = "Your vacation of 12 days";
        paper.lines.push(Line {
            text: note.into(),
            low: note.to_ascii_lowercase(),
            page: 1,
            row: 99,
            quad: [[0.52, 0.275], [0.8, 0.275], [0.8, 0.285], [0.52, 0.285]],
            edges: (0..=note.len()).map(|i| i as f32 / note.len() as f32).collect(),
            size: 8.0,
            sure: 1.0,
        });
        assert_eq!(parse(&paper).unwrap().paystub.failed, Vec::<String>::new());
    }

    #[test]
    fn an_isolated_hours_cell_needs_the_rate_to_confirm_a_missing_point() {
        let mut paper = slip();
        change(&mut paper, "20 00", "20");
        assert!(parse(&paper).unwrap().paystub.failed.is_empty());
        change(&mut paper, "246 90", "2 47");
        let result = parse(&paper).unwrap();
        assert_eq!(result.paystub.failed, ["gross"]);
        assert_eq!(result.paystub.rows[0].hours.as_deref(), Some("0.20"));
        change(&mut paper, "2 47", "6 00");
        assert_eq!(parse(&paper).unwrap().paystub.failed, ["hours", "gross"]);
    }

    #[test]
    fn independent_proofs_and_one_cent_tolerance() {
        let mut paper = slip();
        let errors = [
            ("12 3450", "12 3460", "hours"),
            ("33.73", "33.72", "gross"),
            ("-15 03*", "-15 02*", "deductions"),
            ("$67 01", "$67 02", "payments"),
        ];
        for (old, new, failed) in errors {
            let mut broken = slip();
            change(&mut broken, old, new);
            let result = parse(&broken).unwrap();
            assert_eq!(result.paystub.failed, [failed]);
            assert_eq!(result.gross.unwrap().unsure(), matches!(failed, "hours" | "gross"));
            assert_eq!(
                result.net.unwrap().unsure(),
                matches!(failed, "deductions" | "payments")
            );
            change(&mut paper, old, new);
        }
        assert_eq!(
            parse(&paper).unwrap().paystub.failed,
            ["hours", "gross", "deductions", "payments"]
        );
        let mut close = slip();
        change(&mut close, "12 3450", "12 3455");
        assert!(parse(&close).unwrap().paystub.failed.is_empty());
    }

    #[test]
    fn salary_rate_is_the_period_amount_only_with_a_salary_marker() {
        let mut paper = slip();
        change(&mut paper, "12 3450", "246 90");
        assert_eq!(parse(&paper).unwrap().paystub.failed, ["hours"]);
        change(&mut paper, "Recipient Name", "Basis of Pay: Salary");
        assert!(parse(&paper).unwrap().paystub.failed.is_empty());
    }

    #[test]
    fn a_void_copy_is_not_a_contradiction_but_an_actual_payment_is() {
        let mut paper = slip();
        change(&mut paper, "NON-NEGOTIABLE", "VOID");
        change(&mut paper, "-95 10", "-95 09");
        assert_eq!(parse(&paper).unwrap().paystub.failed, ["payments"]);
        paper.lines.retain(|line| !(0.52..0.59).contains(&line.top()));
        let copy = parse(&paper).unwrap();
        assert!(!copy.net.unwrap().unsure());
        assert!(copy.paystub.failed.is_empty());
        change(&mut paper, "VOID", "No copy");
        assert_eq!(parse(&paper).unwrap().paystub.failed, ["payments"]);
    }

    #[test]
    fn a_separate_check_must_match_the_balance_after_deposits() {
        let mut paper = slip();
        change(&mut paper, "NON-NEGOTIABLE", "Pay to the order of A. Reader $67.01");
        assert!(parse(&paper).unwrap().paystub.failed.is_empty());
        change(&mut paper, "Pay to the order of A. Reader $67.01", "$67.02");
        let parsed = parse(&paper).unwrap();
        assert_eq!(parsed.paystub.failed, ["payments"]);
        assert!(parsed.net.unwrap().unsure());
    }

    #[test]
    fn a_low_confidence_cell_prevents_the_proof_that_uses_it() {
        for (cell, failures) in [
            ("20 00", vec!["hours", "gross"]),
            ("$280 63", vec!["gross", "deductions"]),
            ("-15 03*", vec!["deductions"]),
            ("$210 31", vec!["deductions", "payments"]),
            ("-48.20", vec!["payments"]),
        ] {
            let mut paper = slip();
            paper.lines.iter_mut().find(|l| l.text == cell).unwrap().sure = 0.4;
            let parsed = parse(&paper).unwrap();
            assert_eq!(parsed.paystub.failed, failures);
            assert!(parsed.gross.unwrap().unsure() || parsed.net.unwrap().unsure());
        }
    }

    #[test]
    fn no_current_total_is_never_replaced_by_the_year_to_date() {
        let mut paper = slip();
        paper
            .lines
            .retain(|l| !matches!(l.text.as_str(), "$280 63" | "$210 31"));
        let result = parse(&paper).unwrap();
        assert!(result.gross.is_none() && result.net.is_none());
        assert_eq!(result.paystub.failed, ["gross", "deductions", "payments"]);
        paper
            .lines
            .retain(|l| matches!(l.text.as_str(), "Earnings Statement" | "ADP, Inc."));
        assert!(parse(&paper).unwrap().paystub.adp);
        change(&mut paper, "ADP, Inc.", "Acme Payroll");
        assert!(parse(&paper).is_none());
    }
}
