use super::rules::{self, Paper};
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
#[cfg(test)]
mod tests;
pub(super) mod vision;

const SYSTEM: &str = include_str!("haiku.txt");

pub(super) fn about() -> About {
    About {
        name: MODEL.into(),
        version: "9".into(),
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
        if body.len() >= 6000 && body.chars().count() >= 6000 {
            break;
        }
    }
    (body.chars().take(6000).collect(), seen, count)
}

pub(super) fn seen(paper: &ToTag) -> u32 {
    beginning(paper).1
}

fn input(paper: &ToTag) -> String {
    json!({"home_currency":paper.home_currency,"paper":beginning(paper).0}).to_string()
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
    let mut guesses = Vec::new();
    let payroll = rules.paystub.is_some() || answer["kind"] == "Paystub";
    for field in Field::ALL {
        if reference && matches!(field, Field::Amount | Field::Due) {
            continue;
        }
        let local = rules.guesses.iter().find(|g| g.field == field);
        if reference
            && field == Field::Date
            && let Some(guess) = local.filter(|g| rules.is_kind("Reference") && g.value.is_some() && !g.unsure())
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
        let value = value(answer, field)?.filter(|v| {
            !(field == Field::Gross && !payroll)
                && !(field == Field::Date && v.len() == 4 && (answer["kind"] == "Tax form" || page.year_is_period()))
        });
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
        let found = value.as_ref().and_then(|v| page.locate(field, v));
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
                Some("Bill" | "Receipt" | "Statement" | "Paystub") => true,
                // Many letters have no day on them, and then there is nothing to look for.
                Some("Letter" | "Warranty") => page.has_date(),
                _ => false,
            },
            Field::Amount => match answer["kind"].as_str() {
                Some("Bill" | "Paystub") => true,
                Some("Receipt") => page.has_amount(),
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
    let reference = answer["kind"] == "Reference";
    let charges = ["amount", "bill", "due"].iter().any(|key| !answer[key].is_null());
    if rules.is_kind("Reference") && (!reference || charges)
        || reference && !rules.is_kind("Reference") && rules::reference::personal(&Paper::new(paper))
    {
        return Ok(Tagged {
            by,
            guesses: rules.guesses.clone(),
            bill: rules.bill.clone(),
            paystub: rules.paystub.clone(),
            retry: false,
        });
    }
    let mut guesses = guesses(paper, rules, answer)?;
    // Lines that make no sense are not worth losing the rest for.
    let bill = bill::read(paper, rules, answer, &mut guesses, by.name == SONNET).unwrap_or_else(|_| rules.bill.clone());
    Ok(Tagged {
        by,
        guesses,
        bill,
        paystub: rules.paystub.clone(),
        retry: false,
    })
}

pub(super) async fn tag(client: &Client, paper: &ToTag, rules: &Tagged) -> Result<Tagged> {
    let answer = client.ask(SYSTEM.trim(), &input(paper), 4096).await?;
    // Why it does not fit may quote the paper.
    let read = serde_json::from_str(&answer).map_err(anyhow::Error::from);
    let read = read.and_then(|answer: Value| {
        ensure!(!photo::is_photo(&answer), "only a picture shows that");
        interpret(paper, rules, &answer)
    });
    let mut tagged = read.map_err(|_| Unusable("Claude's answer does not fit the paper"))?;
    tagged.guesses.retain(keep);
    Ok(tagged)
}

fn keep(guess: &Guess) -> bool {
    if guess.field == Field::Gross {
        guess.state != State::None
    } else {
        !guess.field.postal() || guess.value.is_some()
    }
}
