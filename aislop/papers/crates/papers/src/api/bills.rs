use super::{INVALID, Result, place};
use crate::wire::{Place, money, parse_money};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json};

#[derive(Deserialize)]
pub(super) struct Line {
    line_id: i64,
    page: u32,
    kind: String,
    name: String,
    quantity: Option<String>,
    currency: String,
    printed_currency: Option<String>,
    amount: i64,
    place: Place,
    sure: bool,
    corrected: bool,
    value: Option<String>,
    corrected_place: Option<Place>,
}

pub(super) fn in_currency(currency: &str, value: &str) -> Option<String> {
    let (code, number) = value.split_at_checked(3)?;
    if currency == code {
        return Some(value.to_owned());
    }
    let (_, minor) = parse_money(&format!("{currency}{number}"))?;
    Some(money(currency, minor))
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

pub(super) fn add(card: &mut Value, lines: &[Line], detail: bool, questions: &mut Vec<String>) {
    if lines.is_empty() {
        return;
    }
    let values: Vec<_> = lines.iter().map(Line::value).collect();
    let agrees = card["amount"]
        .as_str()
        .and_then(parse_money)
        .is_some_and(|(currency, total)| {
            let amounts = values.iter().map(|v| {
                let (code, minor) = parse_money(v.as_deref()?)?;
                (currency == code).then_some(i128::from(minor))
            });
            amounts.sum::<Option<i128>>() == Some(i128::from(total))
        });
    let mut shown = vec![];
    for (line, value) in lines.iter().zip(values) {
        let key = format!("line:{}", line.line_id);
        let unsure = (!line.corrected && (!agrees || !line.sure)) || (line.value.is_some() && value.is_none());
        if detail {
            shown.push(line.shown(&key, value.as_deref(), unsure));
        }
        if unsure {
            questions.push(key);
        }
    }
    if detail {
        card["lines"] = Value::Array(shown);
    }
}

pub(super) async fn correct(
    db: &mut PgConnection,
    home: &str,
    filing: i64,
    token: &str,
    line: i64,
    value: Option<String>,
    location: Option<Place>,
) -> Result<()> {
    let (currency, page): (String, i32) = sqlx::query_as(
        "SELECT l.currency,l.page FROM visible_bill_lines l
         WHERE l.home=$1 AND l.filing_id=$2 AND l.line_id=$3",
    )
    .bind(home)
    .bind(filing)
    .bind(line)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(INVALID)?;
    if location.as_ref().is_some_and(|p| p.page != page as u32) {
        return Err(INVALID);
    }
    let value = value
        .map(|v| {
            let (code, minor) = parse_money(&v).ok_or(INVALID)?;
            (code == currency).then(|| money(code, minor)).ok_or(INVALID)
        })
        .transpose()?;
    sqlx::query("INSERT INTO line_corrections(home,line_id,decision,value,place) VALUES($1,$2,$3,$4,$5)")
        .bind(home)
        .bind(line)
        .bind(token)
        .bind(value)
        .bind(location.map(Json))
        .execute(db)
        .await?;
    Ok(())
}
