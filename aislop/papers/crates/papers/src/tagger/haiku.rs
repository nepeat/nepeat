use super::rules::Paper;
use crate::{
    records::{TAGGED_PAGES, check},
    wire::{About, Field, Guess, State, Tagged, ToTag, money, parse_money},
};
use anyhow::{Context, Result, ensure};
use claude_budget::{Client, MODEL};
use page_reader::Line;
use serde_json::{Value, json};

mod bill;
#[cfg(test)]
mod tests;

const SYSTEM: &str = include_str!("haiku.txt");

pub(super) fn about() -> About {
    About {
        name: MODEL.into(),
        version: "1".into(),
    }
}

fn rows(paper: &ToTag) -> impl Iterator<Item = (u32, &[Line])> {
    paper
        .pages
        .iter()
        .take(TAGGED_PAGES as usize)
        .flat_map(|page| page.lines.chunk_by(|a, b| a.row == b.row).map(|row| (page.number, row)))
}

fn input(paper: &ToTag) -> String {
    let mut body = String::new();
    for (i, (_, cells)) in rows(paper).enumerate() {
        if i != 0 {
            body.push('\n');
        }
        body.push_str(&format!("{}:", i + 1));
        for line in cells {
            body.push(' ');
            body.push_str(&line.text);
        }
        if body.len() >= 6000 && body.chars().count() >= 6000 {
            break;
        }
    }
    json!({"home_currency":paper.home_currency,"paper":body.chars().take(6000).collect::<String>()}).to_string()
}

fn string(v: &Value) -> Result<&str> {
    let s = v.as_str().context("expected text")?.trim();
    ensure!(!s.is_empty() && !s.chars().any(char::is_control), "invalid text");
    Ok(s)
}

fn value(answer: &Value, field: Field) -> Result<Option<String>> {
    let raw = answer.get(field.name()).context("missing field")?;
    if raw.is_null() && !matches!(field, Field::Title | Field::Kind | Field::Summary | Field::Words) {
        return Ok(None);
    }
    let value = match field {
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
    let mut guesses = Vec::new();
    for field in Field::ALL {
        let value = value(answer, field)?;
        let local = rules.guesses.iter().find(|g| g.field == field);
        let printed = local.and_then(|g| g.value.as_ref());
        let place = value.as_ref().and_then(|v| {
            local
                .filter(|_| printed == Some(v))
                .and_then(|g| g.place.clone())
                .or_else(|| page.locate(field, v))
        });
        let contrary = matches!(field, Field::Date | Field::Amount)
            && printed.is_some()
            && printed != value.as_ref()
            && local.is_some_and(|g| !g.unsure());
        let expected = match field {
            Field::Sender => !matches!(answer["kind"].as_str(), Some("Note" | "Manual" | "Datasheet")),
            Field::Date => matches!(
                answer["kind"].as_str(),
                Some("Bill" | "Receipt" | "Statement" | "Letter")
            ),
            Field::Amount => matches!(answer["kind"].as_str(), Some("Bill" | "Receipt")),
            _ => false,
        };
        let state = if value.is_some() {
            State::Found
        } else if expected || contrary {
            State::Missing
        } else {
            State::None
        };
        let unverified = value.is_some()
            && place.is_none()
            && matches!(
                field,
                Field::Sender | Field::Date | Field::Due | Field::Ends | Field::Amount | Field::Maker | Field::Model
            );
        guesses.push(Guess {
            field,
            state,
            value,
            place,
            sure: if contrary || unverified || state == State::Missing {
                0.5
            } else {
                0.9
            },
        });
    }
    Ok(guesses)
}

fn interpret(paper: &ToTag, rules: &Tagged, answer: &Value) -> Result<Tagged> {
    let mut guesses = guesses(paper, rules, answer)?;
    let bill = bill::read(paper, rules, answer, &mut guesses)?;
    Ok(Tagged {
        by: about(),
        guesses,
        bill,
        retry: false,
    })
}

pub(super) async fn tag(client: &Client, paper: &ToTag, rules: &Tagged) -> Result<Tagged> {
    let answer = client.ask(SYSTEM.trim(), &input(paper), 4096).await?;
    interpret(paper, rules, &serde_json::from_str(&answer)?)
}
