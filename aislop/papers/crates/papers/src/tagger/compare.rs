//! Asks Claude about invented papers with and without the names of other papers, and counts what comes out.

use super::{haiku, names};
use crate::wire::{Field, Known, Tagged, ToTag};
use anyhow::{Context, Result};
use claude_budget::Client;
use page_reader::{Line, Page, Source};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

#[derive(Deserialize)]
struct Cases {
    known: Vec<Known>,
    papers: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    id: String,
    text: String,
    /// The right values. A field that is not there is not looked at, and an empty one has to stay empty.
    expect: BTreeMap<Field, Option<String>>,
    /// Other ways in which the paper itself writes the right one.
    #[serde(default)]
    printed: Vec<String>,
    /// Names on the paper that belong to somebody else there.
    #[serde(default)]
    mentioned: Vec<String>,
}

#[derive(Deserialize, Serialize)]
struct Answers {
    without: Value,
    with: Value,
}

#[derive(Default)]
struct Count {
    right: usize,
    wrong_merge: usize,
    missed_merge: usize,
    wrong_field: usize,
    other: usize,
    /// How many of those that are not right have a question.
    asked: usize,
    questions: usize,
}

/// A page with this text, each line of it below the one before.
pub(crate) fn page(number: u32, text: &str) -> Page {
    let mut lines = vec![];
    for (i, text) in text.lines().enumerate() {
        let start = text.len() - text.trim_start().len();
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let width = text.chars().count();
        let x = start as f32 / 120.;
        let y = i as f32 / 90.;
        let end = (x + width as f32 / 120.).min(1.);
        lines.push(Line {
            text: text.into(),
            sure: 1.,
            row: i as u32,
            quad: [[x, y], [end, y], [end, y + 0.01], [x, y + 0.01]],
            edges: (0..=width).map(|i| i as f32 / width as f32).collect(),
        });
    }
    Page {
        scan: None,
        number,
        source: Source::Text,
        width: 612.,
        height: 792.,
        lines,
    }
}

fn paper(case: &Case, known: &[Known]) -> ToTag {
    ToTag {
        images: vec![],
        pages: vec![page(1, &case.text)],
        total: 1,
        arrived: chrono::NaiveDate::from_ymd_opt(2026, 12, 30).unwrap_or_default(),
        home_currency: crate::wire::dollars(),
        again: false,
        known: known.to_vec(),
    }
}

impl Count {
    fn add(&mut self, case: &Case, known: &[Known], tagged: &Tagged) -> Vec<String> {
        let mut faults = vec![];
        for (&field, right) in &case.expect {
            let guess = tagged.guesses.iter().find(|g| g.field == field);
            let value = guess.and_then(|g| g.value.as_ref());
            let unsure = guess.is_some_and(crate::wire::Guess::unsure);
            self.questions += usize::from(unsure);
            if value == right.as_ref() {
                self.right += 1;
                continue;
            }
            self.asked += usize::from(unsure);
            let is = |names: &[String]| value.is_some_and(|v| names.contains(v));
            let (count, fault) = if is(&case.mentioned) {
                (&mut self.wrong_field, "wrong field")
            } else if is(&case.printed) {
                (&mut self.missed_merge, "missed merge")
            } else if value.is_some_and(|v| known.iter().any(|k| k.field == field && k.name == *v)) {
                (&mut self.wrong_merge, "wrong merge")
            } else {
                (&mut self.other, "other")
            };
            *count += 1;
            let mark = if unsure { ", asked" } else { "" };
            faults.push(format!("{} {field}: {fault}{mark}: {value:?}, not {right:?}", case.id));
        }
        faults
    }
}

/// With Claude it asks and prints its answers too. Without, it needs answers from before, or prints what it would ask.
pub(crate) async fn names(file: &Path, answers: Option<&Path>) -> Result<()> {
    let cases: Cases = serde_json::from_slice(&std::fs::read(file)?).context("the invented papers")?;
    let mut given: BTreeMap<String, Answers> = match answers {
        Some(file) => serde_json::from_slice(&std::fs::read(file)?).context("the answers")?,
        None => BTreeMap::new(),
    };
    if answers.is_none() {
        let client = Client::from_env().await?;
        let mut prompts = vec![];
        for case in &cases.papers {
            let (without, with) = (paper(case, &[]), paper(case, &cases.known));
            let Some(client) = &client else {
                prompts.push(json!({"id":case.id, "without":haiku::input(&without), "with":haiku::input(&with)}));
                continue;
            };
            let (without, with) = (haiku::ask(client, &without).await, haiku::ask(client, &with).await);
            match (without, with) {
                (Ok(without), Ok(with)) => {
                    let one = Answers {
                        without: without.into(),
                        with: with.into(),
                    };
                    given.insert(case.id.clone(), one);
                }
                (a, b) => eprintln!("{}: {:?} {:?}", case.id, a.err(), b.err()),
            }
        }
        if client.is_none() {
            println!(
                "{}",
                serde_json::to_string_pretty(&json!({"system":haiku::SYSTEM.trim(),"papers":prompts}))?
            );
            return Ok(());
        }
        println!("{}", serde_json::to_string(&given)?);
    }
    let known = names::groups(&cases.known);
    let mut counts: [Count; 3] = Default::default();
    let mut unread = 0;
    let mut second = 0;
    for case in &cases.papers {
        let Some(given) = given.get(&case.id) else {
            unread += 1;
            continue;
        };
        let (without, with) = (paper(case, &[]), paper(case, &cases.known));
        let text = |v: &Value| v.as_str().map_or_else(|| v.to_string(), str::to_owned);
        let read = |paper: &ToTag, answer: &Value| haiku::read(paper, &super::answer(paper), &text(answer));
        let (Ok(plain), Ok(listed)) = (read(&without, &given.without), read(&with, &given.with)) else {
            unread += 1;
            println!("{}: an answer does not fit", case.id);
            continue;
        };
        let mut settled = read(&without, &given.without)?;
        names::settle(&with, &mut settled, &[], None);
        second += usize::from(haiku::unlisted(&with, &text(&given.with)));
        for (i, (label, tagged)) in [("without", &plain), ("own rules", &settled), ("list", &listed)]
            .into_iter()
            .enumerate()
        {
            for fault in counts[i].add(case, &known, tagged) {
                println!("{label:10}{fault}");
            }
        }
    }
    println!(
        "{:12}{:>8}{:>13}{:>14}{:>13}{:>8}{:>18}{:>11}",
        "", "right", "wrong merge", "missed merge", "wrong field", "other", "of these asked", "questions"
    );
    for (label, c) in ["without", "own rules", "list"].into_iter().zip(&counts) {
        println!(
            "{label:12}{:>8}{:>13}{:>14}{:>13}{:>8}{:>18}{:>11}",
            c.right, c.wrong_merge, c.missed_merge, c.wrong_field, c.other, c.asked, c.questions
        );
    }
    println!(
        "{} papers, {unread} without a usable answer, {second} where a second turn would ask",
        cases.papers.len()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whatever_listed_name_the_model_chooses_nobody_becomes_somebody_else_unasked() {
        let cases: Cases = serde_json::from_str(include_str!("../../tests/names.json")).unwrap();
        assert!(cases.papers.len() >= 60);
        let mut tried = 0;
        for case in &cases.papers {
            let paper = paper(case, &cases.known);
            let input: Value = serde_json::from_str(&haiku::input(&paper)).unwrap();
            for listed in input["known_names"].as_array().into_iter().flatten() {
                let name = listed["name"].as_str().unwrap();
                let mut answer = json!({
                    "title":"Some paper", "sender":null, "kind":"Letter", "date":null, "amount":null, "due":null,
                    "ends":null, "maker":null, "model":null, "summary":"A letter.", "words":["paper"], "bill":null
                });
                answer[listed["field"].as_str().unwrap()] = listed["name"].clone();
                let rules = crate::tagger::answer(&paper);
                let tagged = haiku::read(&paper, &rules, &answer.to_string()).unwrap();
                let guess = tagged
                    .guesses
                    .iter()
                    .find(|g| listed["field"] == g.field.name())
                    .unwrap();
                let right = case.expect.values().any(|v| v.as_deref() == Some(name));
                let printed = case.text.contains(name);
                assert!(
                    right || printed || guess.unsure() && guess.value.as_deref() != Some(name),
                    "{}: {name} {guess:?}",
                    case.id
                );
                tried += 1;
            }
        }
        assert!(tried > 60, "{tried}");
    }
}
