use super::rows;
use crate::wire::{Bill, BillLine, Field, Guess, LineKind, Place, Printed, Tagged, ToTag, money, parse_money};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Breakdown {
    currency: Option<String>,
    total: Option<String>,
    total_row: Option<usize>,
    lines: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    row: usize,
    kind: LineKind,
    name: String,
    quantity: Option<String>,
    unit_price: Option<String>,
    amount: String,
}

fn extension(quantity: &str, price: i64) -> Option<i64> {
    let number = quantity
        .trim()
        .split(|c: char| !c.is_ascii_digit() && c != '.' && c != ',')
        .next()?;
    let (whole, part) = number.split_once(['.', ',']).unwrap_or((number, ""));
    if part.len() > 8 {
        return None;
    }
    let scale = 10_i128.pow(part.len() as u32);
    let units: i64 = format!("{whole}{part}").parse().ok()?;
    let product = i128::from(units) * i128::from(price);
    ((product + product.signum() * scale / 2) / scale).try_into().ok()
}

fn agrees(lines: &[BillLine], local: &Bill) -> bool {
    lines.len() == local.lines.len()
        && lines.iter().zip(&local.lines).all(|(a, b)| {
            a.amount == b.amount
                && a.place.page == b.place.page
                && (a.place.quad[0][1] - b.place.quad[0][1]).abs() < 0.01
                && b.quantity.as_ref().is_none_or(|q| a.quantity.as_ref() == Some(q))
                && b.unit_price.is_none_or(|p| a.unit_price == Some(p))
                && match (&b.quantity, b.unit_price) {
                    (Some(q), Some(p)) => extension(q, p) == Some(b.amount),
                    _ => true,
                }
        })
}

pub(super) fn read(paper: &ToTag, rules: &Tagged, answer: &Value, guesses: &mut [Guess]) -> Result<Option<Bill>> {
    if !matches!(answer["kind"].as_str(), Some("Bill" | "Receipt" | "Statement")) {
        return Ok(None);
    }
    let data = Breakdown::deserialize(&answer["bill"])?;
    if data.lines.is_empty() {
        return Ok(rules.bill.clone());
    }
    let code = data.currency.as_deref().unwrap_or("XXX");
    ensure!(
        code.len() == 3 && code.bytes().all(|b| b.is_ascii_uppercase()),
        "invalid currency"
    );
    let minor = |s: &str| {
        parse_money(&format!("{code}{s}"))
            .map(|(_, n)| n)
            .context("invalid price")
    };
    let rows: Vec<_> = rows(paper).collect();
    let row = |n: usize| {
        n.checked_sub(1)
            .and_then(|i| rows.get(i))
            .copied()
            .context("missing row")
    };
    let mut lines = Vec::new();
    let mut verified = data.currency.is_some();
    let mut previous = 0;
    let page = super::Paper::new(paper);
    let mut sum = 0i128;
    for item in data.lines {
        ensure!(
            !item.name.trim().is_empty() && item.name.len() <= 512 && !item.name.chars().any(char::is_control),
            "invalid item"
        );
        let (number, cells) = row(item.row)?;
        let (first, last) = (&cells[0], &cells[cells.len() - 1]);
        let place = Place {
            page: number,
            quad: [first.quad[0], last.quad[1], last.quad[2], first.quad[3]],
        };
        let amount = minor(&item.amount)?;
        let amount_place = page.amount_on(Some((number, first.row)), code, amount);
        verified &= item.row > previous && amount_place.is_some();
        previous = item.row;
        let unit_price = item.unit_price.as_deref().and_then(|p| minor(p).ok());
        if let Some(q) = &item.quantity {
            ensure!(q.len() <= 80 && !q.chars().any(char::is_control), "invalid quantity");
        }
        if item.unit_price.is_some() || item.quantity.is_some() {
            verified &= unit_price.and_then(|p| extension(item.quantity.as_deref()?, p)) == Some(amount);
        }
        sum += i128::from(amount);
        lines.push(BillLine {
            id: None,
            kind: item.kind,
            name: item.name,
            quantity: item.quantity,
            unit_price,
            amount,
            amount_place: amount_place.unwrap_or_else(|| place.clone()),
            place,
        });
    }
    let total = match (data.total, data.total_row) {
        (Some(value), Some(n)) => {
            let (number, cells) = row(n)?;
            let amount = minor(&value)?;
            let place = page.amount_on(Some((number, cells[0].row)), code, amount);
            verified &= place.is_some();
            Some(Printed {
                amount,
                place: place.unwrap_or(Place {
                    page: number,
                    quad: cells[cells.len() - 1].quad,
                }),
            })
        }
        _ => None,
    };
    let difference = total
        .as_ref()
        .and_then(|t| i64::try_from(sum - i128::from(t.amount)).ok());
    verified &= difference == Some(0);
    if let Some(local) = &rules.bill {
        verified &= local.currency == data.currency
            && agrees(&lines, local)
            && local
                .total
                .as_ref()
                .is_none_or(|t| total.as_ref().is_some_and(|v| v.amount == t.amount));
    }
    if let Some(guess) = guesses.iter_mut().find(|g| g.field == Field::Amount) {
        verified &= !guess.unsure();
        if let Some(total) = &total
            && (guess.value.as_ref() != Some(&money(code, total.amount)) || difference != Some(0))
        {
            guess.sure = 0.5;
            verified = false;
        }
    }
    Ok(Some(Bill {
        currency: data.currency,
        lines,
        total,
        difference,
        unread: vec![],
        sure: verified,
    }))
}
