//! What a paper without text is, by its picture.

use super::{about, interpret, keep, value};
use crate::wire::{About, Field, Guess, State, Tagged, ToTag, VISION_PAGES};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use claude_budget::{Client, Unusable};
use serde_json::{Map, Value, json};

const SYSTEM: &str = include_str!("photo.txt");
const SEEN: [Field; 4] = [Field::Title, Field::Kind, Field::Summary, Field::Words];

pub(super) fn is_photo(answer: &Value) -> bool {
    answer["kind"].as_str().is_some_and(|kind| kind.trim() == "Photo")
}

/// Whatever else the answer says about a photo is left out.
pub(super) fn photo(by: About, answer: &Value) -> Result<Tagged> {
    let guess = |field| {
        let value = if SEEN.contains(&field) {
            value(answer, field)?
        } else {
            None
        };
        Ok(Guess {
            field,
            state: if value.is_some() { State::Found } else { State::None },
            value,
            sure: 0.9,
            place: None,
        })
    };
    Ok(Tagged {
        choices: vec![],
        by,
        guesses: Field::ALL.into_iter().map(guess).collect::<Result<_>>()?,
        retry: false,
        bill: None,
        paystub: None,
    })
}

pub(super) fn read(paper: &ToTag, rules: &Tagged, response: &str) -> Result<Tagged> {
    let seen: Map<String, Value> = serde_json::from_str(response)?;
    let mut answer: Map<String, Value> = Field::ALL
        .map(|f| (f.name().to_owned(), Value::Null))
        .into_iter()
        .collect();
    answer.insert("bill".into(), Value::Null);
    for field in SEEN {
        let key = field.name();
        answer.insert(key.into(), seen.get(key).cloned().unwrap_or_default());
    }
    let answer = Value::Object(answer);
    let mut tagged = if is_photo(&answer) {
        photo(about(), &answer)?
    } else {
        let mut tagged = interpret(paper, rules, &answer)?;
        if !tagged.is_postcard() {
            tagged.guesses.retain(|guess| !guess.field.postal());
        }
        // Nothing on it was read, so a person should look at it.
        for guess in &mut tagged.guesses {
            if matches!(guess.field, Field::Title | Field::Kind | Field::Summary) {
                guess.sure = 0.5;
            }
        }
        tagged
    };
    tagged.guesses.retain(keep);
    Ok(tagged)
}

pub(in crate::tagger) async fn tag(client: &Client, paper: &ToTag, rules: &Tagged) -> Result<Tagged> {
    ensure!(
        paper.images.len() <= VISION_PAGES as usize
            && paper
                .images
                .iter()
                .all(|image| image.len() <= 5 << 20
                    && STANDARD.decode(image).is_ok_and(|b| b.starts_with(&[0xff, 0xd8]))),
        "Invalid pictures"
    );
    let text: Vec<&str> = paper
        .pages
        .iter()
        .flat_map(|p| &p.lines)
        .map(|l| l.text.as_str())
        .collect();
    let text: String = text.join("\n").chars().take(6000).collect();
    let user = json!({"text":text}).to_string();
    let answer = client.look(SYSTEM.trim(), &user, &paper.images, 1024).await?;
    // Why it does not fit may quote the paper.
    read(paper, rules, &answer).map_err(|_| Unusable("Claude's answer does not fit the picture").into())
}
