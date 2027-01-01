use super::rows;
use super::rules::transaction::{self, Flow};
use crate::wire::{Bill, BillLine, Field, Guess, LineKind, Place, Printed, Tagged, ToTag, money, parse_money, scale};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
struct Breakdown {
    currency: Option<String>,
    total: Option<String>,
    total_row: Option<usize>,
    total_page: Option<u32>,
    lines: Vec<Item>,
}

#[derive(Deserialize)]
struct Item {
    row: Option<usize>,
    page: Option<u32>,
    kind: LineKind,
    name: String,
    quantity: Option<String>,
    unit_price: Option<String>,
    amount: String,
}

pub(super) fn paid_folio(paper: &ToTag, answer: &Value) -> Option<Value> {
    if !matches!(answer["kind"].as_str(), Some("Statement" | "Bill" | "Receipt"))
        || !matches!(paper.pages.first()?.source, page_reader::Source::Text)
    {
        return None;
    }
    let (code, 0) = parse_money(answer["amount"].as_str()?)? else {
        return None;
    };
    let bill = Breakdown::deserialize(&answer["bill"]).ok()?;
    if bill.currency.as_deref() != Some(code) {
        return None;
    }
    let total = parse_money(&format!("{code}{}", bill.total?))?.1;
    let page = super::Paper::new(paper);
    let (row, boundary) = page.settled_folio(code, total)?;
    let rows: Vec<_> = rows(paper).collect();
    let mut charges = vec![];
    let mut sum = 0i64;
    for (item, raw) in bill.lines.iter().zip(answer["bill"]["lines"].as_array()?) {
        let n = item.row?;
        if n >= row {
            return None;
        }
        let (number, cells) = rows.get(n.checked_sub(1)?)?;
        let amount = parse_money(&format!("{code}{}", item.amount))?.1;
        let place = page.amount_on(Some((*number, cells[0].row)), code, amount)?;
        if role(item, amount).is_some() && printed_label(item, cells, code) {
            charges.push(raw.clone());
        } else if place.quad[1][0] < boundary {
            charges.push(raw.clone());
            sum = sum.checked_add(amount)?;
        }
    }
    if sum != total {
        return None;
    }
    let mut paid = answer.clone();
    let amount = money(code, total);
    paid["kind"] = Value::from("Receipt");
    paid["amount"] = Value::from(amount.as_str());
    paid["bill"]["lines"] = Value::Array(charges);
    paid["bill"]["total_row"] = Value::from(row);
    paid["summary"] = Value::from(format!("Hotel charges paid: {amount}."));
    Some(paid)
}

/// The number that a text begins with, as its digits and how many of them are behind the point: "3.998", "1,310 gal", "1,5 kg".
fn decimal(text: &str) -> Option<(i128, u32)> {
    let text = text.trim();
    let (sign, text) = text.strip_prefix('-').map_or((1, text), |text| (-1, text));
    let number = text
        .split(|c: char| !c.is_ascii_digit() && c != '.' && c != ',')
        .next()?;
    let thousands = number
        .split(',')
        .skip(1)
        .all(|group| group.split('.').next().is_some_and(|g| g.len() == 3))
        && !number.starts_with('0');
    let number = if thousands {
        number.replace(',', "")
    } else {
        number.replace(',', ".")
    };
    let (whole, part) = number.split_once('.').unwrap_or((&number, ""));
    if whole.is_empty() || part.len() > 8 {
        return None;
    }
    Some((sign * format!("{whole}{part}").parse::<i128>().ok()?, part.len() as u32))
}

/// Whether so many at this price come to the amount. Tills round up or down, so it may be less than one cent off.
fn comes_to(quantity: &str, price: &str, amount: i64, units: i64) -> bool {
    let product = || {
        let ((many, a), (each, b)) = (decimal(quantity)?, decimal(price)?);
        let scale = 10_i128.pow(a + b);
        // A discount has its minus on the amount only.
        let minor = many.checked_mul(each)?.checked_mul(i128::from(units))?.checked_abs()?;
        Some((minor - i128::from(amount).abs() * scale).abs() < scale)
    };
    product().unwrap_or(false)
}

fn agrees(lines: &[BillLine], local: &Bill, repeated_price: bool) -> bool {
    let charges = lines.iter().filter(|l| l.kind.noncharge().is_none());
    charges.clone().count() == local.lines.len()
        && charges.zip(&local.lines).all(|(a, b)| {
            a.amount == b.amount
                && a.place.page == b.place.page
                && (repeated_price || (a.place.quad[0][1] - b.place.quad[0][1]).abs() < 0.01)
                && b.quantity
                    .as_ref()
                    .is_none_or(|q| a.quantity.as_deref().and_then(decimal) == decimal(q))
                && b.unit_price.is_none_or(|p| a.unit_price == Some(p))
        })
}

fn printed_label(item: &Item, cells: &[page_reader::Line], code: &str) -> bool {
    let words = |text: &str| {
        text.chars()
            .filter(|c| c.is_alphabetic())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    let printed: String = cells.iter().map(|cell| words(&cell.text)).collect();
    let named = words(&item.name);
    let Some((prefix, suffix)) = printed.split_once(&named) else {
        return false;
    };
    matches!(
        prefix,
        "" | "jan" | "feb" | "mar" | "apr" | "may" | "jun" | "jul" | "aug" | "sep" | "oct" | "nov" | "dec"
    ) && (matches!(suffix, "" | "cr")
        || code.eq_ignore_ascii_case(suffix)
        || code.get(..2).is_some_and(|c| c.eq_ignore_ascii_case(suffix)))
}

fn role(item: &Item, amount: i64) -> Option<LineKind> {
    let label = item.name.trim().trim_end_matches(':').to_ascii_lowercase();
    let kind = item.kind;
    let tender = transaction::tender(
        &label,
        if kind == LineKind::Discount {
            -amount.abs()
        } else {
            amount
        },
    );
    if tender
        || kind == LineKind::Payment
            && !label.contains("coupon")
            && !label.contains("discount")
            && (matches!(
                label.as_str(),
                "payment"
                    | "payments"
                    | "prepayment"
                    | "amount paid"
                    | "card payment"
                    | "applied balance"
                    | "credit applied"
                    | "credit card payment"
                    | "gift card amount"
                    | "gift card/voucher"
                    | "paid"
            ) || [
                "paid by ",
                "paid with ",
                "payment by ",
                "payment method ",
                "charged to ",
                "total charged to ",
                "amount paid with ",
                "total paid by ",
            ]
            .iter()
            .any(|s| label.starts_with(s)))
    {
        return Some(LineKind::Payment);
    }
    if kind == LineKind::Subtotal
        && (matches!(
            label.as_str(),
            "tax included" | "included tax" | "vat included" | "total before tax" | "total before discount"
        ) || label.starts_with("subtotal")
            || label.starts_with("sub-total")
            || label.starts_with("sub total")
            || label.ends_with(" subtotal")
            || label.ends_with(" total"))
    {
        return Some(LineKind::Subtotal);
    }
    None
}

fn confirms(rules: &Tagged, amount: &Guess) -> bool {
    rules
        .guesses
        .iter()
        .any(|g| g.field == Field::Amount && g.value == amount.value && !g.unsure())
}

pub(super) fn fallback(rules: &Tagged, guesses: &mut [Guess]) -> Option<Bill> {
    let bill = rules.bill.as_ref()?;
    if let Some(amount) = guesses.iter_mut().find(|g| g.field == Field::Amount)
        && amount.value.is_some()
        && !confirms(rules, amount)
    {
        amount.sure = 0.5;
    }
    Some(bill.clone())
}

pub(super) fn read(
    paper: &ToTag,
    rules: &Tagged,
    answer: &Value,
    guesses: &mut [Guess],
    pictures: bool,
) -> Result<Option<Bill>> {
    if rules.paystub.is_some() || !matches!(answer["kind"].as_str(), Some("Bill" | "Receipt" | "Statement")) {
        return Ok(None);
    }
    let mut data = Breakdown::deserialize(&answer["bill"])?;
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
    let limit = if pictures {
        super::beginning(paper).2
    } else {
        usize::MAX
    };
    let rows: Vec<_> = rows(paper).take(limit).collect();
    let row = |n: usize| n.checked_sub(1).and_then(|i| rows.get(i)).copied();
    let picture = |number: Option<u32>| Place {
        page: number
            .filter(|n| (1..=paper.pages.len() as u32).contains(n))
            .unwrap_or(1),
        quad: [[0., 0.], [1., 0.], [1., 1.], [0., 1.]],
    };
    let page = super::Paper::new(paper);
    let notes = page.explanations();
    let flow = page.flow();
    let price_on = |at, amount: i64, total: bool| {
        page.amount_on(Some(at), code, amount).or_else(|| {
            (flow == Flow::Refund || total && flow == Flow::Payment)
                .then(|| page.amount_on(Some(at), code, -amount))
                .flatten()
        })
    };
    data.lines.retain(|item| {
        let name = item.name.to_ascii_lowercase();
        !name.starts_with("additional savings")
            && !name.starts_with("you saved")
            && !item.row.and_then(row).is_some_and(|(number, cells)| {
                (!pictures || item.page.is_none_or(|p| p == number)) && notes.includes(number, cells[0].quad[0])
            })
    });
    let units = scale(code);
    let text = !pictures
        && paper
            .pages
            .iter()
            .all(|p| p.lines.is_empty() || matches!(p.source, page_reader::Source::Text));
    if text {
        let mut occupied: Vec<usize> = data.lines.iter().filter_map(|item| item.row).collect();
        for item in &mut data.lines {
            let Some(n) = item.row else { continue };
            let Some((number, cells)) = row(n) else { continue };
            let at = (number, cells[0].row);
            if item.kind != LineKind::Item || page.has_price(at) {
                continue;
            }
            let named = page.says(&[at], &item.name);
            let top = cells[0].quad[0][1];
            let amount = minor(&item.amount)?;
            for j in n + 1..=n + 5 {
                let Some((p, cells)) = row(j) else { break };
                if p != number || occupied.contains(&j) || data.total_row == Some(j) {
                    break;
                }
                let candidate = (p, cells[0].row);
                if page.has_price(candidate) {
                    if page.item_price(candidate)
                        && let Some(price) = price_on(candidate, amount, false)
                        && (named || (price.quad[0][1] - top).abs() < 0.002 && page.beside_price(&price, &item.name))
                    {
                        item.row = Some(j);
                        occupied.push(j);
                    }
                    break;
                }
            }
        }
    }
    let taken: Vec<usize> = data.lines.iter().filter_map(|item| item.row).collect();
    let mut lines = Vec::new();
    let mut unpriced = Vec::new();
    let mut verified = data.currency.is_some() && !notes.unsure;
    let mut previous = 0;
    let mut sum = 0i128;
    for item in data.lines {
        ensure!(
            !item.name.trim().is_empty() && item.name.len() <= 512 && !item.name.chars().any(char::is_control),
            "invalid item"
        );
        let raw = minor(&item.amount)?;
        let at = item
            .row
            .and_then(row)
            .filter(|(n, _)| !pictures || item.page.is_none_or(|p| p == *n));
        let role = role(&item, raw);
        if role.is_some() {
            ensure!(
                at.is_some_and(|(number, cells)| printed_label(&item, cells, code)
                    && page.amount_on(Some((number, cells[0].row)), code, raw).is_some()),
                "unsupported payment or subtotal"
            );
        } else {
            ensure!(item.kind.noncharge().is_none(), "unclear payment or subtotal");
        }
        let kind = role.unwrap_or(item.kind);
        let amount = if role.is_some() {
            raw
        } else {
            flow.line(kind, &item.name, raw)
        };
        let (place, amount_place) = if let Some((number, cells)) = at {
            let (first, last) = (&cells[0], &cells[cells.len() - 1]);
            let place = Place {
                page: number,
                quad: [first.quad[0], last.quad[1], last.quad[2], first.quad[3]],
            };
            let printed = price_on((number, first.row), amount, false);
            if printed.is_none() {
                unpriced.push(amount);
                verified = false;
            }
            (place.clone(), printed.unwrap_or(place))
        } else {
            ensure!(pictures, "missing row");
            unpriced.push(amount);
            verified = false;
            let place = picture(item.page);
            (
                place.clone(),
                Place {
                    page: place.page,
                    quad: [[0.; 2]; 4],
                },
            )
        };
        let n = at.and(item.row).unwrap_or(0);
        verified &= n > previous;
        previous = n;
        // The name stands in the line itself, or in the rows around it up to the next line of the bill.
        let free = |n: &usize| !taken.contains(n);
        let mut near: Vec<usize> = (n.saturating_sub(3)..n).rev().take_while(free).collect();
        near.reverse();
        near.push(n);
        near.extend((n + 1..n + 3).take_while(free));
        let near = near
            .into_iter()
            .filter_map(row)
            .filter(|(page, _)| !pictures || *page == place.page);
        if pictures {
            let numbers = near.clone().flat_map(|(_, cells)| cells).flat_map(|line| {
                line.text
                    .split(|c: char| !c.is_ascii_digit() && c != '.' && c != ',')
                    .filter_map(decimal)
            });
            for value in item.quantity.iter().chain(&item.unit_price) {
                verified &= decimal(value).is_some_and(|n| numbers.clone().any(|printed| printed == n));
            }
        }
        let near: Vec<_> = near.map(|(page, cells)| (page, cells[0].row)).collect();
        verified &= page.says(&near, &item.name) || text && page.beside_price(&amount_place, &item.name);
        let unit_price = item.unit_price.as_deref().and_then(|p| minor(p).ok());
        if let Some(q) = &item.quantity {
            ensure!(q.len() <= 80 && !q.chars().any(char::is_control), "invalid quantity");
        }
        // How many there are says nothing without a price.
        if let Some(price) = &item.unit_price {
            verified &= comes_to(item.quantity.as_deref().unwrap_or("1"), price, amount, units);
        }
        if role.is_none() {
            sum += i128::from(amount);
        }
        lines.push(BillLine {
            id: None,
            kind,
            name: item.name,
            quantity: item.quantity,
            unit_price,
            amount,
            amount_place,
            place,
        });
    }
    let own_total = data.total_row.is_some_and(|n| taken.contains(&n));
    let at = data
        .total_row
        .and_then(row)
        .filter(|(n, _)| !pictures || data.total_page.is_none_or(|p| p == *n));
    let mut printed_total = false;
    let mut total = match (data.total, at) {
        (Some(value), Some((number, cells))) => {
            let amount = flow.total(minor(&value)?);
            let row = (number, cells[0].row);
            let place = price_on(row, amount, true);
            // A line that is its own total proves nothing, and neither does the sum of one page.
            let repeated_item = unpriced.contains(&amount) && page.item_price(row);
            printed_total = place.is_some() && !own_total && !page.is_part(row) && !repeated_item;
            verified &= printed_total;
            Some(Printed {
                amount,
                place: place.unwrap_or(Place {
                    page: number,
                    quad: cells[cells.len() - 1].quad,
                }),
            })
        }
        (Some(value), None) if pictures => {
            verified = false;
            Some(Printed {
                amount: flow.total(minor(&value)?),
                place: picture(data.total_page),
            })
        }
        (Some(_), None) if data.total_row.is_some() => anyhow::bail!("missing row"),
        _ => None,
    };
    if lines.is_empty() && total.is_none() {
        return Ok(fallback(rules, guesses));
    }
    if let Some(full) = page.full_price(rules.bill.as_ref())
        && let Some((currency, price)) = full.value.as_deref().and_then(parse_money)
        && currency == code
        && i128::from(price) == sum
        && total.as_ref().is_none_or(|t| t.amount != price)
    {
        total = full.place.map(|place| Printed { amount: price, place });
        printed_total = total.is_some();
    }
    let difference = total
        .as_ref()
        .filter(|_| lines.iter().any(|l| l.kind.noncharge().is_none()))
        .and_then(|t| i64::try_from(sum - i128::from(t.amount)).ok());
    verified &= difference == Some(0);
    // Lines of the rules that do not come to a total say nothing against these.
    let local = rules.bill.as_ref().filter(|local| local.adds_up());
    if let Some(local) = local {
        let repeated_price = text
            && matches!(lines.as_slice(), [l] if l.kind == LineKind::Item)
            && row(taken[0]).is_some_and(|(_, cells)| {
                cells
                    .iter()
                    .any(|cell| cell.text.to_ascii_lowercase().starts_with("item total"))
            });
        verified &= local.currency == data.currency
            && agrees(&lines, local, repeated_price)
            && local
                .total
                .as_ref()
                .is_none_or(|t| total.as_ref().is_some_and(|v| v.amount == t.amount));
    }
    if let Some(guess) = guesses.iter_mut().find(|g| g.field == Field::Amount) {
        let is = |amount: i64| guess.value.as_ref() == Some(&money(code, amount));
        let agreed = confirms(rules, guess);
        let settled = verified
            && guess.unsure()
            && rules
                .guesses
                .iter()
                .any(|g| g.field == Field::Amount && !g.unsure() && g.value.as_deref() == Some(&money(code, 0)));
        let explicit = if text
            && answer["kind"] == "Receipt"
            && difference == Some(0)
            && let Some(total) = &total
            && is(total.amount)
            && (total.amount > 0 || flow == Flow::Refund && total.amount < 0)
            && (settled || (!guess.unsure() || flow == Flow::Refund) && !agreed && !printed_total)
        {
            page.receipt_total(code, total.amount, settled)
        } else {
            None
        };
        let doubtful = match &total {
            // The same number elsewhere on the paper does not prove a total that the reading has no row for.
            Some(total) => !is(total.amount) || !agreed && (!printed_total || difference.is_some_and(|d| d != 0)),
            None => !agreed && (i64::try_from(sum).is_ok_and(is) || lines.iter().any(|l| is(l.amount))),
        };
        if !agreed && local.is_some_and(|bill| bill.told() != guess.value) {
            guess.sure = 0.5;
        } else if let Some(place) = explicit {
            guess.place = Some(place);
            guess.sure = 0.9;
        } else if doubtful {
            guess.sure = 0.5;
        }
        verified &= !guess.unsure();
    }
    if lines.is_empty() {
        return Ok(rules.bill.clone());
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
