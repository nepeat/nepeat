use super::{Line, Paper, absent, currency, dates, found, sender};
use crate::wire::{Field, Guess, Place, SURE, money};
use regex::Regex;
use std::sync::LazyLock;

mod adp;

struct Row<'a> {
    text: String,
    cells: &'a [Line],
}

impl Row<'_> {
    fn place(&self) -> Place {
        let first = &self.cells[0];
        let last = &self.cells[self.cells.len() - 1];
        Place {
            page: first.page,
            quad: [first.quad[0], last.quad[1], last.quad[2], first.quad[3]],
        }
    }

    fn after(&self, label: &str) -> Option<&str> {
        let rest = self.text.strip_prefix(label)?;
        (rest.is_empty() || rest.starts_with([' ', ':'])).then(|| rest.trim_start_matches([' ', ':']))
    }
}

fn rows(paper: &Paper) -> Vec<Row<'_>> {
    paper
        .lines
        .chunk_by(|a, b| a.page == b.page && a.row == b.row)
        .map(|cells| Row {
            text: cells.iter().map(|c| c.low.trim()).collect::<Vec<_>>().join(" "),
            cells,
        })
        .collect()
}

pub(in crate::tagger) fn matches(paper: &Paper) -> bool {
    recognized(&rows(paper))
}

/// Whether one of these pages is an ADP stub, which is read here only.
pub(in crate::tagger) fn has_adp(paper: &crate::wire::ToTag) -> bool {
    paper.pages.iter().any(|page| {
        adp::matches(&Paper::new(&crate::wire::ToTag {
            known: vec![],
            pages: vec![page.clone()],
            total: 1,
            arrived: paper.arrived,
            home_currency: paper.home_currency.clone(),
            again: false,
            images: vec![],
        }))
    })
}

pub(crate) fn merge(guesses: &mut Vec<Guess>, slip: impl Iterator<Item = Guess>, adp: bool) {
    for local in slip {
        if local.field == Field::Title && !adp || local.field == Field::Sender && local.unsure() {
            continue;
        }
        let Some(guess) = guesses.iter_mut().find(|g| g.field == local.field) else {
            guesses.push(local);
            continue;
        };
        if local.value.is_none() && guess.value.is_some() {
            guess.sure = 0.5;
        } else {
            *guess = local;
        }
    }
}

pub(super) fn heading(text: &str) -> bool {
    matches!(
        text,
        "earnings statement" | "pay statement" | "pay slip" | "payslip" | "pay stub" | "paystub"
    )
}

fn recognized(rows: &[Row<'_>]) -> bool {
    let heading = rows.iter().any(|r| heading(&r.text));
    let day = rows
        .iter()
        .any(|r| r.after("pay date").is_some() || r.after("check date").is_some());
    let net = rows.iter().any(|r| r.after("net pay").is_some());
    let gross = rows.iter().any(|r| r.after("gross pay").is_some());
    heading && (net || day || gross) || net && (day || gross && rows.iter().any(|r| r.text.starts_with("pay period")))
}

fn single<'a>(rows: &'a [Row<'_>], labels: &[&str]) -> Option<(&'a Row<'a>, &'a str)> {
    let mut matches = rows
        .iter()
        .filter_map(|r| labels.iter().find_map(|label| Some((r, r.after(label)?))));
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

fn cents(text: &str) -> Option<i64> {
    text.replace(['$', ',', '.', ' '], "").parse().ok()
}

fn check_matches(rows: &[Row<'_>], check: i64) -> bool {
    static SAMPLE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:sample|specimen|non[ -]?negotiable|not (?:a check|negotiable)|void)\b").unwrap()
    });
    if rows
        .iter()
        .any(|r| SAMPLE.is_match(&r.text) && !r.text.starts_with("void after "))
    {
        return false;
    }
    rows.iter()
        .skip_while(|r| r.after("net check").is_none())
        .skip(1)
        .flat_map(|r| r.text.split_whitespace())
        .filter(|s| s.starts_with('$') && s.contains('.'))
        .all(|s| dollars(s) == Some(check))
}

static PRINTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(\$[0-9]{1,3}(?: [0-9]{3})* [0-9]{2})(?: \$?[0-9]{1,3}(?: [0-9]{3})* [0-9]{2})?$").unwrap()
});

fn advice(rows: &[Row<'_>], value: &str) -> Option<(i64, bool)> {
    static ACCOUNT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:checking|savings) (?:[a-z0-9*]+ ){1,2}-([0-9]{1,3}(?: [0-9]{3})* [0-9]{2})$").unwrap()
    });
    single(rows, &["gross pay"])?;
    let table = rows
        .iter()
        .any(|r| r.text.contains("this period year to date") || columns(r));
    let current = |s: &str| {
        let printed = PRINTED.captures(s)?;
        (table || &printed[1] == s).then(|| cents(&printed[1]))?
    };
    let net = current(value)?;
    let header = rows
        .iter()
        .any(|r| r.text.starts_with("deposited to the account of ") && r.text.ends_with(" amount"));
    let deposits = rows
        .iter()
        .filter(|r| r.after("checking").is_some() || r.after("savings").is_some());
    let sum = deposits
        .map(|r| cents(&ACCOUNT.captures(&r.text)?[1]))
        .try_fold(0i64, |sum, item| sum.checked_add(item?));
    let paid = single(rows, &["net check"]).and_then(|(_, check)| current(check));
    let proved = sum.zip(paid).is_some_and(|(deposits, check)| {
        (if deposits > 0 { header && table } else { !header })
            && deposits.checked_add(check) == Some(net)
            && (check == 0 || check_matches(rows, check))
    });
    let annual = !table
        && rows
            .iter()
            .any(|r| r.text.contains("year to date") || r.text.contains("ytd"));
    Some((net, net > 0 && proved && !annual))
}

fn dollars(text: &str) -> Option<i64> {
    static AMOUNT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\$?(?:[0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)\.[0-9]{2}$").unwrap());
    AMOUNT.is_match(text).then(|| cents(text))?
}

fn columns(row: &Row<'_>) -> bool {
    matches!(
        row.text.as_str(),
        "current ytd" | "this period year to date" | "current year to date"
    )
}

fn signed_table(rows: &[Row<'_>]) -> Option<i128> {
    let start = rows.iter().position(columns)? + 1;
    let end = rows.iter().position(|r| r.after("net pay").is_some())?;
    let (earnings, deductions) = rows.get(start..end)?.split_first()?;
    let [label, current, annual] = earnings.cells else {
        return None;
    };
    if !matches!(
        label.low.split(',').next()?,
        "gross pay" | "regular pay" | "total earnings"
    ) || deductions.is_empty()
    {
        return None;
    }
    dollars(&annual.text)?;
    let gross = i128::from(dollars(&current.text)?);
    let debit = |cell: &Line| dollars(cell.text.strip_prefix(['-', '–', '−'])?.trim_start());
    deductions.iter().try_fold(gross, |left, row| {
        let [_, amount, annual] = row.cells else { return None };
        debit(annual)?;
        Some(left - i128::from(debit(amount)?))
    })
}

fn decimal(rows: &[Row<'_>], value: &str) -> Option<(i64, bool)> {
    let table = rows.iter().take_while(|r| r.after("net pay").is_none()).any(columns);
    let current = |text: &str| {
        if !table {
            return dollars(text);
        }
        let (first, annual) = text.split_once(' ')?;
        dollars(annual)?;
        dollars(first)
    };
    let net = current(value).or_else(|| dollars(value))?;
    let component = |labels: &[&str]| current(single(rows, labels)?.1);
    let computed = component(&["gross pay"])
        .zip(component(&["taxes", "total taxes"]))
        .zip(component(&["deductions", "total deductions"]))
        .map(|((gross, taxes), deductions)| i128::from(gross) - i128::from(taxes) - i128::from(deductions))
        .or_else(|| signed_table(rows));
    let deposits = rows
        .iter()
        .filter_map(|r| r.after("direct deposit"))
        .collect::<Vec<_>>();
    let paid = match deposits.as_slice() {
        [] => computed.is_some(),
        [one] => dollars(one) == Some(net),
        _ => false,
    };
    let annual = rows.iter().any(|r| {
        let letters = super::letters(&r.text);
        (letters.contains("ytd") || letters.contains("yeartodate")) && !columns(r)
    });
    Some((
        net,
        !annual && paid && computed.is_none_or(|sum| sum == i128::from(net)),
    ))
}

fn amount(paper: &Paper, rows: &[Row<'_>]) -> Option<Guess> {
    let (row, value) = single(rows, &["net pay"])?;
    let (net, proved) = advice(rows, value).or_else(|| decimal(rows, value))?;
    let code = currency::of(paper, &["$".to_owned()])?;
    let clear = paper.total == 1
        && (value.starts_with('$')
            || rows
                .iter()
                .any(|r| r.text.split_whitespace().any(|w| w.eq_ignore_ascii_case(&code))))
        && rows.iter().filter(|r| r.text.contains("net pay")).count() == 1
        && paper.lines.iter().all(|l| l.sure >= SURE)
        && currency::of(paper, &[]).as_ref() == Some(&code);
    Some(found(
        Field::Amount,
        money(&code, net),
        if proved && clear { 0.95 } else { 0.5 },
        Some(row.place()),
    ))
}

fn employer(rows: &[Row<'_>]) -> Option<Guess> {
    static CITY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r", [\pL .'-]+, [A-Z]{2}(?: [0-9]{5})?$").unwrap());
    let mut labels = rows.iter().filter_map(|row| {
        let label = row.text.split_once(':')?.0.trim();
        if !matches!(label, "employer" | "employer name") {
            return None;
        }
        let text = row.cells.iter().map(|c| c.text.as_str()).collect::<Vec<_>>().join(" ");
        let (_, name) = text.split_once(':')?;
        let name = CITY.replace(name.trim(), "");
        let sure = row.cells.iter().map(|l| l.sure).fold(1.0, f32::min);
        (!name.is_empty() && !name.contains(':') && name.chars().count() <= 127)
            .then(|| found(Field::Sender, name.into_owned(), sure, Some(row.place())))
    });
    let named = labels.next()?;
    labels.next().is_none().then_some(named)
}

fn gross(paper: &Paper, rows: &[Row<'_>]) -> Option<Guess> {
    let (row, value) = single(rows, &["gross pay", "total earnings", "gross earnings"])?;
    let table = rows
        .iter()
        .any(|r| columns(r) || r.text.contains("this period year to date"));
    let (minor, both) = if let Some(printed) = PRINTED.captures(value) {
        let both = &printed[1] != value;
        ((table || !both).then(|| cents(&printed[1]))??, both)
    } else if let Some((first, annual)) = value.split_once(' ') {
        if !table {
            return None;
        }
        dollars(annual)?;
        (dollars(first)?, true)
    } else {
        (dollars(value)?, false)
    };
    let code = currency::of(paper, &["$".to_owned()])?;
    let clear = paper.total == 1
        && row.cells.iter().all(|c| c.sure >= SURE)
        && currency::of(paper, &[]).as_ref() == Some(&code)
        // One figure in a table of two can be the year to date.
        && (both
            || !rows
                .iter()
                .any(|r| r.text.contains("ytd") || r.text.contains("year to date")));
    Some(found(
        Field::Gross,
        money(&code, minor),
        if clear { 0.9 } else { 0.5 },
        Some(row.place()),
    ))
}

pub(in crate::tagger) fn read(paper: &Paper) -> Option<(Vec<Guess>, crate::wire::Paystub)> {
    let rows = rows(paper);
    let parsed = adp::parse(paper);
    if parsed.is_none() && !recognized(&rows) {
        return None;
    }
    let (mut stub, gross, amount, named) = match parsed {
        Some(p) => (p.paystub, p.gross, p.net, p.sender),
        None => (
            crate::wire::Paystub::default(),
            gross(paper, &rows),
            amount(paper, &rows),
            None,
        ),
    };
    let day = dates::payroll(paper, &mut stub);
    let employer = employer(&rows)
        .or(named)
        .or_else(|| sender(paper).map(|s| found(Field::Sender, s.value, 0.5, s.place)));
    let amount = amount.unwrap_or_else(|| absent(Field::Amount, true));
    let gross = gross.unwrap_or_else(|| absent(Field::Gross, true));
    if !stub.adp {
        if gross.unsure() {
            stub.failed.push("gross".into());
        }
        if amount.unsure() {
            stub.failed.push("payments".into());
        }
    }
    let title = stub
        .end
        .as_ref()
        .map_or_else(|| "Paystub".into(), |end| format!("Paystub ending {end}"));
    let mut summary = match (&stub.start, &stub.end) {
        (Some(a), Some(b)) => format!("Paystub from {a} to {b}"),
        _ => "Paystub".into(),
    };
    if !amount.unsure()
        && let Some(value) = &amount.value
    {
        summary += &format!(", net pay {} {}", &value[..3], &value[3..]);
    }
    Some((
        vec![
            found(Field::Kind, "Paystub".into(), 0.95, None),
            found(Field::Title, title, 0.9, None),
            employer.unwrap_or_else(|| absent(Field::Sender, true)),
            day.map_or_else(
                || absent(Field::Date, true),
                |(d, sure, place)| found(Field::Date, d.to_string(), sure, Some(place)),
            ),
            amount,
            gross,
            found(Field::Summary, summary + ".", 0.9, None),
        ],
        stub,
    ))
}
