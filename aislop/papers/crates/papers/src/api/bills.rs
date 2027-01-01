use super::{INVALID, Result, decisions::STALE, place};
use crate::wire::{LineKind, Place, money, parse_money};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, types::Json};
use std::collections::HashMap;

#[derive(FromRow)]
pub(super) struct Line {
    filing_id: i64,
    line_id: i64,
    #[sqlx(try_from = "i32")]
    page: u32,
    #[sqlx(json)]
    kind: LineKind,
    name: String,
    quantity: Option<String>,
    currency: String,
    printed_currency: Option<String>,
    amount: i64,
    #[sqlx(json)]
    place: Place,
    corrected: bool,
    value: Option<String>,
    #[sqlx(json(nullable))]
    corrected_place: Option<Place>,
}

/// The lines of these papers, or of all, each with its paper and in the order of the pages.
pub(super) async fn lines(
    db: &mut PgConnection,
    home: &str,
    ids: Option<&[i64]>,
) -> sqlx::Result<HashMap<i64, Vec<Line>>> {
    let rows: Vec<Line> = sqlx::query_as(
        "SELECT v.filing_id,v.line_id,v.page,to_jsonb(coalesce(c.noncharge,b.noncharge,v.kind)) AS kind,
                v.name,v.quantity,v.currency,v.printed_currency,v.amount,v.place,v.corrected,v.value,v.corrected_place
         FROM visible_bill_lines v JOIN bill_lines b USING (tagging_id,line_id)
         LEFT JOIN current_line_corrections a ON (a.home,a.line_id)=(v.home,v.line_id)
         LEFT JOIN line_corrections c ON c.id=a.id
         WHERE v.home=$1 AND ($2 IS NULL OR v.filing_id=ANY($2)) ORDER BY v.page,v.number,v.line_id",
    )
    .bind(home)
    .bind(ids)
    // Planned each time: one plan for both one paper and all of them takes ten times as long for all.
    .persistent(false)
    .fetch_all(db)
    .await?;
    let mut lines = HashMap::<_, Vec<_>>::new();
    for line in rows {
        lines.entry(line.filing_id).or_default().push(line);
    }
    Ok(lines)
}

/// Whether a paper has a total and lines, and these do not come to it, with everything that a person corrected.
pub(crate) async fn lines_miss_the_total(db: &mut PgConnection, home: &str, id: i64) -> sqlx::Result<bool> {
    let total: Option<Option<String>> =
        sqlx::query_scalar("SELECT value FROM effective_fields WHERE filing_id=$1 AND field='amount'")
            .bind(id)
            .fetch_optional(&mut *db)
            .await?;
    let found = lines(db, home, Some(&[id])).await?.remove(&id).unwrap_or_default();
    let total = total.flatten();
    let Some((currency, total)) = total.as_deref().and_then(parse_money) else {
        return Ok(false);
    };
    let amounts = found.iter().filter(|l| l.kind.noncharge().is_none()).map(|line| {
        let value = line.value()?;
        parse_money(&value)
            .filter(|(code, _)| *code == currency)
            .map(|(_, minor)| i128::from(minor))
    });
    let mut amounts = amounts.peekable();
    Ok(amounts.peek().is_some() && amounts.sum::<Option<i128>>() != Some(total.into()))
}

pub(super) fn charge(line: &Value) -> bool {
    !matches!(line["kind"].as_str(), Some("payment" | "subtotal"))
}

pub(super) fn in_currency(currency: &str, value: &str) -> Option<String> {
    let (code, minor) = parse_money(value)?;
    if currency == code {
        return Some(value.to_owned());
    }
    let numerator = i128::from(minor) * i128::from(crate::wire::scale(currency));
    let denominator = i128::from(crate::wire::scale(code));
    if numerator % denominator != 0 {
        return None;
    }
    Some(money(currency, (numerator / denominator).try_into().ok()?))
}

impl Line {
    fn guess(&self) -> Option<String> {
        let printed = money(self.printed_currency.as_deref()?, self.amount);
        in_currency(&self.currency, &printed)
    }

    fn value(&self) -> Option<String> {
        if self.corrected {
            in_currency(&self.currency, self.value.as_deref()?)
        } else {
            self.guess()
        }
    }

    fn shown(&self, key: &str, value: Option<&str>, unsure: bool) -> Value {
        let mut printed = self.place.clone();
        printed.page = self.page;
        let mut confirmed = self.corrected_place.clone();
        if let Some(at) = &mut confirmed {
            at.page = self.page;
        }
        let location = if self.corrected {
            confirmed.as_ref()
        } else {
            Some(&printed)
        };
        let mut choices = vec![];
        if self.corrected
            && let Some(guess) = self.guess()
            && (value != Some(guess.as_str()) || location.is_none())
        {
            choices.push(json!({"value":guess,"place":place(&printed)}));
        }
        let mut line = json!({
            "key":key, "kind":self.kind, "name":self.name,
            "amount":{
                "state":if value.is_some() {"found"} else if unsure {"missing"} else {"none"}, "value":value,
                "sure":if unsure {0} else {1}, "unsure":unsure, "corrected":self.corrected,
                "place":location.map(place), "choices":choices
            }
        });
        if let Some(quantity) = &self.quantity {
            line["quantity"] = json!(quantity);
        }
        line
    }
}

/// The line that makes the others not come to the total: one that is too many, or one with the wrong sign. Nothing when more
/// than one could be it.
fn reason(lines: &[Line], amounts: &[Option<i128>], total: i128) -> Option<usize> {
    let more = amounts.iter().copied().sum::<Option<i128>>()? - total;
    let mut found = (0..lines.len()).filter(|&i| {
        let amount = amounts[i].unwrap_or_default();
        amount != 0 && !lines[i].corrected && (amount == more || 2 * amount == more)
    });
    found.next().filter(|_| found.next().is_none())
}

/// Whether the lines leave out a quarter of the total or more.
fn lacks(total: i128, sum: i128) -> bool {
    total != 0 && (total - sum) * total.signum() * 4 >= total.abs()
}

/// Adds the lines to a paper, and to its questions what a person has to decide about them.
/// Lines that come to the total leave the question of the total to the field itself.
/// `said`: a person has given the total.
pub(super) fn add(card: &mut Value, lines: &[Line], detail: bool, said: bool, questions: &mut Vec<String>) {
    if lines.is_empty() {
        return;
    }
    let values: Vec<_> = lines.iter().map(Line::value).collect();
    let total = card["amount"].as_str().and_then(parse_money);
    let amounts: Vec<_> = values
        .iter()
        .zip(lines)
        .map(|(value, line)| {
            if line.kind.noncharge().is_some() {
                return Some(0);
            }
            let (code, minor) = parse_money(value.as_deref()?)?;
            total
                .is_some_and(|(currency, _)| currency == code)
                .then_some(i128::from(minor))
        })
        .collect();
    let total = total.map(|(_, minor)| i128::from(minor));
    let sum = amounts.iter().copied().sum::<Option<i128>>();
    let agrees = total.is_some() && sum == total;
    let key = |line: &Line| format!("line:{}", line.line_id);
    let reason = total
        .filter(|_| !agrees)
        .and_then(|total| reason(lines, &amounts, total));
    // Lines that were not read at all. Other papers can list a part only, such as a statement.
    let doubtful = lines.iter().any(|l| l.kind.noncharge().is_none())
        && reason.is_none()
        && total.zip(sum).is_some_and(|(total, sum)| lacks(total, sum))
        && super::versions::receipt(card);
    let amount = "amount".to_owned();
    if doubtful && !said && !questions.contains(&amount) {
        questions.push(amount);
    }
    if let Some(line) = reason {
        questions.push(key(&lines[line]));
    }
    let mut shown = vec![];
    for (line, value) in lines.iter().zip(values) {
        // What a person said about this line does not fit the currency any more.
        let lost = line.value.is_some() && value.is_none();
        if lost {
            questions.push(key(line));
        }
        if detail {
            shown.push(line.shown(
                &key(line),
                value.as_deref(),
                lost || !agrees && !line.corrected && line.kind.noncharge().is_none(),
            ));
        }
    }
    if detail {
        card["lines"] = Value::Array(shown);
    }
}

pub(super) struct Correction {
    pub line: i64,
    pub value: Option<String>,
    pub location: Option<Place>,
    pub noncharge: Option<LineKind>,
}

pub(super) async fn correct(
    db: &mut PgConnection,
    home: &str,
    filing: i64,
    token: &str,
    Correction {
        line,
        value,
        location,
        noncharge,
    }: Correction,
) -> Result<()> {
    let found: Option<(String, i32, i64)> = sqlx::query_as(
        "SELECT l.currency,l.page,l.tagging_id FROM visible_bill_lines l
         WHERE l.home=$1 AND l.filing_id=$2 AND l.line_id=$3",
    )
    .bind(home)
    .bind(filing)
    .bind(line)
    .fetch_optional(&mut *db)
    .await?;
    let Some((currency, page, printed)) = found else {
        // An answer for a split or joined paper keeps the revision, and may leave out a line that is on the screen.
        let on_a_page: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM lines l JOIN home_papers s ON s.paper_id=l.paper_id JOIN paper_pages p
                ON p.source_id=s.id AND p.source_page=(l.place->>'page')::integer WHERE l.id=$1 AND p.filing_id=$2)",
        )
        .bind(line)
        .bind(filing)
        .fetch_one(&mut *db)
        .await?;
        return Err(if on_a_page { STALE } else { INVALID });
    };
    if location.as_ref().is_some_and(|p| p.page != page as u32) {
        return Err(INVALID);
    }
    let value = value
        .map(|v| {
            let (code, minor) = parse_money(&v).ok_or(INVALID)?;
            (code == currency).then(|| money(code, minor)).ok_or(INVALID)
        })
        .transpose()?;
    sqlx::query(
        "INSERT INTO line_corrections(home,line_id,decision,value,place,printed,noncharge)
        VALUES($1,$2,$3,$4,$5,$6,coalesce($7,(SELECT coalesce(c.noncharge,b.noncharge)
            FROM bill_lines b LEFT JOIN current_line_corrections a ON a.home=$1 AND a.line_id=b.line_id
            LEFT JOIN line_corrections c ON c.id=a.id WHERE b.tagging_id=$6 AND b.line_id=$2)))",
    )
    .bind(home)
    .bind(line)
    .bind(token)
    .bind(value)
    .bind(location.map(Json))
    .bind(printed)
    .bind(noncharge.and_then(LineKind::noncharge))
    .execute(db)
    .await?;
    Ok(())
}
