use super::{
    names,
    rules::{self, Paper},
};
use crate::{
    records::{TAGGED_PAGES, check},
    wire::{About, Field, Guess, SONNET, State, Tagged, ToTag, money, parse_money},
};
use anyhow::{Context, Result, ensure};
use claude_budget::{Client, MODEL, Unusable};
use page_reader::Line;
use serde_json::{Value, json};

mod bill;
pub(super) mod photo;
pub(super) mod second;
#[cfg(test)]
mod tests;
pub(super) mod vision;

/// The most letters of a paper that go to the model.
const LONGEST: usize = 6000;

pub(super) const SYSTEM: &str = include_str!("haiku.txt");

pub(super) fn about() -> About {
    About {
        name: MODEL.into(),
        version: "19".into(),
    }
}

fn rows(paper: &ToTag) -> impl Iterator<Item = (u32, &[Line])> {
    paper
        .pages
        .iter()
        .take(TAGGED_PAGES as usize)
        .flat_map(|page| page.lines.chunk_by(|a, b| a.row == b.row).map(|row| (page.number, row)))
}

/// What the model sees of a paper, and how many pages and rows of it.
fn beginning(paper: &ToTag) -> (String, u32, usize) {
    let mut body = String::new();
    let mut seen = 0;
    let mut count = 0;
    for (i, (page, cells)) in rows(paper).enumerate() {
        if i != 0 {
            body.push('\n');
        }
        body.push_str(&format!("{}:", i + 1));
        for line in cells {
            body.push(' ');
            body.push_str(&line.text);
        }
        seen = page;
        count = i + 1;
        if body.len() >= LONGEST && body.chars().count() >= LONGEST {
            break;
        }
    }
    (body.chars().take(LONGEST).collect(), seen, count)
}

pub(super) fn seen(paper: &ToTag) -> u32 {
    beginning(paper).1
}

/// Known names in what the model sees of the paper.
fn known(paper: &ToTag) -> Vec<names::Listed> {
    if paper.known.is_empty() {
        return vec![];
    }
    let (_, _, count) = beginning(paper);
    let mut left = LONGEST;
    let text = |(_, cells): (u32, &[Line])| {
        let row: String = cells.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join("  ");
        let row: String = row.chars().take(left).collect();
        left -= row.chars().count();
        row
    };
    names::listed(paper, &rows(paper).take(count).map(text).collect::<Vec<_>>())
}

pub(super) fn input(paper: &ToTag) -> String {
    let mut input = json!({"home_currency":paper.home_currency,"paper":beginning(paper).0});
    let listed = known(paper);
    if !listed.is_empty() {
        input["known_names"] = names::shown(&listed);
    }
    input.to_string()
}

fn string(v: &Value) -> Result<&str> {
    let s = v.as_str().context("expected text")?.trim();
    ensure!(!s.is_empty() && !s.chars().any(char::is_control), "invalid text");
    Ok(s)
}

fn value(answer: &Value, field: Field) -> Result<Option<String>> {
    if field == Field::Gross {
        return Ok(answer["gross"]
            .as_str()
            .and_then(parse_money)
            .map(|(code, minor)| money(code, minor)));
    }
    if field.postal() && (answer["kind"] != "Postcard" || answer[field.name()].is_null()) {
        return Ok(None);
    }
    let raw = answer.get(field.name()).context("missing field")?;
    if raw.is_null() && !matches!(field, Field::Title | Field::Kind | Field::Summary | Field::Words) {
        return Ok(None);
    }
    let value = match field {
        Field::Message => {
            let text = raw.as_str().context("expected message")?.trim();
            ensure!(!text.is_empty() && !text.contains('\0'), "invalid message");
            text.to_owned()
        }
        Field::Words => {
            let words = raw.as_array().context("expected words")?;
            ensure!((1..=8).contains(&words.len()), "invalid number of words");
            words.iter().map(string).collect::<Result<Vec<_>>>()?.join(" ")
        }
        Field::Amount => {
            let (code, minor) = parse_money(string(raw)?).context("invalid total")?;
            money(code, minor)
        }
        _ => string(raw)?.to_owned(),
    };
    check(field, &value).map_err(anyhow::Error::msg)?;
    Ok(Some(value))
}

fn guesses(paper: &ToTag, rules: &Tagged, answer: &Value) -> Result<Vec<Guess>> {
    let page = Paper::new(paper);
    let card = rules.is_postcard();
    let reference = answer["kind"] == "Reference";
    let payment = answer["kind"] == "Payment";
    let mut guesses = Vec::new();
    let payroll = rules.paystub.is_some() || answer["kind"] == "Paystub";
    for field in Field::ALL {
        if reference && matches!(field, Field::Amount | Field::Due) {
            continue;
        }
        let movement = payment && matches!(field, Field::Date | Field::Amount);
        let verified;
        let local = if movement && !rules.is_kind("Payment") {
            verified = match field {
                Field::Date => rules::payments::notice_date(&page),
                _ => rules::payments::transfer_amount(&page),
            };
            verified.as_ref()
        } else {
            rules.guesses.iter().find(|g| g.field == field)
        };
        if field == Field::Number {
            if !payroll && matches!(answer["kind"].as_str(), Some("Bill" | "Receipt")) {
                let number = local
                    .cloned()
                    .or_else(|| rules::printed_number(&paper.pages, answer["number"].as_str()));
                guesses.push(number.unwrap_or_else(|| rules::absent(field, false)));
            }
            continue;
        }
        if (reference && rules.is_kind("Reference") || payment)
            && field == Field::Date
            && let Some(guess) = local.filter(|g| g.value.is_some() && !g.unsure())
        {
            guesses.push(guess.clone());
            continue;
        }
        if card
            && (field == Field::Sender || field.postal())
            && let Some(guess) = local.filter(|g| g.value.is_some())
        {
            guesses.push(guess.clone());
            continue;
        }
        let mut value = value(answer, field)?.filter(|v| match field {
            Field::Gross => payroll,
            Field::Date if v.len() == 4 => answer["kind"] != "Tax form" && !page.year_is_period(),
            _ => true,
        });
        if field == Field::Amount
            && !payroll
            && let Some((code, n)) = value.as_deref().and_then(parse_money)
        {
            let flow = if payment {
                rules::transaction::Flow::Payment
            } else {
                page.flow()
            };
            if matches!(answer["kind"].as_str(), Some("Bill" | "Receipt"))
                && let Some(full) = page.full_price(rules.bill.as_ref())
                && full
                    .value
                    .as_deref()
                    .and_then(parse_money)
                    .is_some_and(|(currency, price)| currency == code && price > n && n >= 0)
            {
                guesses.push(full);
                continue;
            }
            value = Some(money(code, flow.total(n)));
        }
        if matches!(field, Field::Date | Field::Due)
            && let Some(guess) = local.filter(|g| !g.unsure())
            && let Some(printed) = &guess.value
            && value.as_ref().map_or(printed.len() < 10, |v| {
                v != printed && (v.starts_with(printed) || printed.starts_with(v))
            })
        {
            guesses.push(guess.clone());
            continue;
        }
        let printed = local.and_then(|g| g.value.as_ref());
        let same = local.filter(|_| printed.is_some() && printed == value.as_ref());
        let found = value.as_ref().filter(|_| !movement).and_then(|v| page.locate(field, v));
        // A day or an amount that the rules doubt is not proven by the same one from here, but two find no name by chance.
        let proven = found.is_some() || same.is_some_and(|g| field == Field::Sender || !g.unsure());
        let place = same.and_then(|g| g.place.clone()).or(found);
        let differs = match (field, printed, &value) {
            (Field::Date | Field::Due | Field::Amount, Some(_), _) => printed != value.as_ref(),
            (Field::Sender, Some(a), Some(b)) => !rules::is_part_of(a, b) && !rules::is_part_of(b, a),
            _ => false,
        };
        let contrary = differs && local.is_some_and(|g| !g.unsure());
        let expected = match field {
            Field::Gross => payroll,
            Field::Sender => !matches!(
                answer["kind"].as_str(),
                Some("Note" | "Manual" | "Datasheet" | "Postcard" | "Reference" | "Photo")
            ),
            Field::Date => match answer["kind"].as_str() {
                Some("Bill" | "Receipt" | "Payment" | "Statement" | "Paystub") => true,
                // Many letters have no day on them, and then there is nothing to look for.
                Some("Letter" | "Warranty") => page.has_date(),
                _ => false,
            },
            Field::Amount => match answer["kind"].as_str() {
                Some("Bill" | "Paystub") => true,
                Some("Receipt" | "Payment") => page.has_amount(),
                _ => false,
            },
            _ => false,
        };
        let state = if value.is_some() {
            State::Found
        } else if expected || contrary {
            State::Missing
        } else {
            State::None
        };
        let unverified = match (field, &value) {
            (Field::Due, _) if local.is_some_and(Guess::unsure) && page.competing_deadlines() => true,
            (Field::Gross, _) | (Field::Amount, _) if payroll => true,
            (Field::Recipient | Field::Message | Field::Tracking | Field::Event, Some(_)) => !proven,
            (Field::Sender, Some(name)) => {
                let other = local.filter(|_| same.is_none()).and_then(|g| g.place.as_ref());
                !proven || page.is_addressed_to(name, other)
            }
            (Field::Date | Field::Due | Field::Ends | Field::Amount | Field::Maker | Field::Model, Some(_)) => !proven,
            _ => false,
        };
        // Nothing is due before the day the paper was made, and nothing ends on it.
        let date = |s: &str| s.parse::<crate::date::Date>().ok();
        let made = answer["date"].as_str().and_then(date);
        let early = value
            .as_deref()
            .and_then(date)
            .zip(made)
            .is_some_and(|(day, made)| match field {
                Field::Due => day.last() < made.first,
                Field::Ends => day.last() <= made.first,
                _ => false,
            });
        guesses.push(Guess {
            field,
            state,
            value,
            place,
            sure: if contrary || unverified || early || state == State::Missing {
                0.5
            } else {
                0.9
            },
        });
    }
    if let Some(stub) = &rules.paystub {
        rules::pay_slip::merge(&mut guesses, rules.guesses.iter().cloned(), stub.adp);
    }
    Ok(guesses)
}

fn interpret(paper: &ToTag, rules: &Tagged, answer: &Value) -> Result<Tagged> {
    interpret_as(about(), paper, rules, answer)
}

fn interpret_as(by: About, paper: &ToTag, rules: &Tagged, answer: &Value) -> Result<Tagged> {
    let listed = known(paper);
    let mut answer = answer.clone();
    if answer["kind"] == "Payment" && matches!(rules::payments::notice(&Paper::new(paper)), Some(("Receipt", _))) {
        answer["kind"] = json!("Receipt");
    }
    let picks = names::picks(paper, &listed, &mut answer);
    let mut tagged = checked(by, paper, rules, &answer)?;
    names::settle(paper, &mut tagged, &picks, Some(&listed));
    Ok(tagged)
}

fn checked(by: About, paper: &ToTag, rules: &Tagged, answer: &Value) -> Result<Tagged> {
    let folio = bill::paid_folio(paper, answer);
    let answer = folio.as_ref().unwrap_or(answer);
    let reference = answer["kind"] == "Reference";
    let charges = ["amount", "bill", "due"].iter().any(|key| !answer[key].is_null());
    let not_payment = answer["kind"] == "Payment" && {
        let page = Paper::new(paper);
        rules::payments::incomplete(&page).is_some()
            || rules::payments::not_a_transfer(&page)
            || matches!(rules::payments::notice(&page), Some(("Letter", _)))
    };
    if rules.is_kind("Reference") && (!reference || charges)
        || reference && !rules.is_kind("Reference") && rules::reference::personal(&Paper::new(paper))
        || not_payment
    {
        return Ok(Tagged {
            choices: vec![],
            by,
            guesses: rules.guesses.clone(),
            bill: rules.bill.clone(),
            paystub: rules.paystub.clone(),
            retry: false,
        });
    }
    let mut guesses = guesses(paper, rules, answer)?;
    // Lines that make no sense are not worth losing the rest for.
    let bill = bill::read(paper, rules, answer, &mut guesses, by.name == SONNET)
        .unwrap_or_else(|_| bill::fallback(rules, &mut guesses));
    Ok(Tagged {
        choices: vec![],
        by,
        guesses,
        bill,
        paystub: rules.paystub.clone(),
        retry: false,
    })
}

pub(super) async fn tag(client: &Client, paper: &ToTag, rules: &Tagged) -> Result<Tagged> {
    read(paper, rules, &ask(client, paper).await?)
}

pub(super) async fn ask(client: &Client, paper: &ToTag) -> Result<String> {
    client.ask(SYSTEM.trim(), &input(paper), 4096).await
}

/// Whether the answer looks like a known name that was not on its list.
pub(super) fn unlisted(paper: &ToTag, answer: &str) -> bool {
    let listed = known(paper);
    let answer: Value = serde_json::from_str(answer).unwrap_or_default();
    names::FIELDS.iter().any(|&field| {
        let value = answer[field.name()].as_str();
        value.is_some_and(|value| names::unseen(&names::groups(&paper.known), &listed, field, value).is_some())
    })
}

pub(super) fn read(paper: &ToTag, rules: &Tagged, answer: &str) -> Result<Tagged> {
    // Why it does not fit may quote the paper.
    let read = serde_json::from_str(answer).map_err(anyhow::Error::from);
    let read = read.and_then(|answer: Value| {
        ensure!(!photo::is_photo(&answer), "only a picture shows that");
        interpret(paper, rules, &answer)
    });
    let mut tagged = read.map_err(|_| Unusable("Claude's answer does not fit the paper"))?;
    rules::payments::check(paper, &mut tagged);
    tagged.guesses.retain(keep);
    Ok(tagged)
}

fn keep(guess: &Guess) -> bool {
    if matches!(guess.field, Field::Gross | Field::Number) {
        guess.state != State::None
    } else {
        !guess.field.postal() || guess.value.is_some()
    }
}
