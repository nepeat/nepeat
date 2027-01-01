//! Ask Claude Sonnet about messages the local rules are unsure of.
//!
//! The messages are untrusted. Claude gets a trimmed text and no tools, and every answer is checked against the message
//! before it counts.

pub mod api;
pub mod claude_code;

use crate::{decide::decide, ledger::Costs, say, scan::trim};
use anyhow::{Result, bail};
use regex::Regex;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, PoisonError, mpsc::channel},
    time::{Duration, Instant},
};

/// Characters from the start and the end of a message in a question.
const ASKED: (usize, usize) = (2500, 1200);
const OUTCOMES: [&str; 5] = ["receipt", "refund", "not_receipt", "needs_visit", "needs_person"];
const DOCUMENTS: [&str; 4] = ["attachment", "email", "link", "none"];
const TEXTS: [&str; 6] = ["vendor", "date", "total", "currency", "order_number", "reason"];
pub const SYSTEM: &str = include_str!("system.txt");

pub fn schema() -> Value {
    let mut fields = json!({
        "id": {"type": "integer"},
        "outcome": {"type": "string", "enum": OUTCOMES},
        "document": {"type": "string", "enum": DOCUMENTS},
    });
    for name in TEXTS {
        fields[name] = json!({"type": "string"});
    }
    let names: Vec<&String> = fields
        .as_object()
        .into_iter()
        .flat_map(|fields| fields.keys())
        .collect();
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["verdicts"],
        "properties": {"verdicts": {"type": "array", "items": {
            "type": "object", "additionalProperties": false, "required": names, "properties": fields,
        }}},
    })
}

#[derive(Clone, Debug, Default)]
pub struct Item {
    pub id: i64,
    pub key: String,
    pub sender: String,
    pub address: String,
    pub date: String,
    pub subject: String,
    pub files: String,
    pub text: String,
}

/// The messages between marker lines that nobody could have written into them.
pub fn question(batch: &[Item]) -> Result<String> {
    let mut random = [0; 8];
    std::io::Read::read_exact(&mut std::fs::File::open("/dev/urandom")?, &mut random)?;
    let marker: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let mut parts = vec![format!("Give a verdict for each of these {} messages.", batch.len())];
    for item in batch {
        parts.push(format!(
            "=== {marker} message {} ===\nFrom: {} <{}>\nDate: {}\nSubject: {}\nAttachments: {}\n\n{}\n=== {marker} end ===",
            item.id,
            item.sender,
            item.address,
            item.date,
            item.subject,
            if item.files.is_empty() { "none" } else { &item.files },
            item.text
        ));
    }
    Ok(parts.join("\n\n"))
}

/// Raw verdicts by message, and the model that gave them.
#[derive(Debug, Default)]
pub struct Reply {
    pub verdicts: HashMap<i64, Value>,
    pub model: String,
}

impl Reply {
    pub fn new(answer: &Value, model: String) -> Self {
        let verdicts = answer["verdicts"].as_array().into_iter().flatten();
        Self {
            verdicts: verdicts
                .filter_map(|one| Some((one["id"].as_i64()?, one.clone())))
                .collect(),
            model,
        }
    }
}

pub enum Failure {
    /// The subscription has no usage left for now.
    Limited,
    Unavailable(String),
}

pub trait Route: Sync {
    fn ask(&self, batch: &[Item]) -> Result<Reply, Failure>;
}

/// Why a verdict cannot be trusted, or nothing.
pub fn check(verdict: Option<&Value>, item: &Item) -> &'static str {
    static DATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(19|20)\d\d-[01]\d-[0-3]\d$").unwrap());
    static CURRENCY: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[A-Z]{3}$").unwrap());
    static TOTAL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9]+(\.[0-9]{1,2})?$").unwrap());
    let Some(verdict) = verdict else {
        return "no verdict";
    };
    let text = |name: &str| verdict[name].as_str();
    if !text("outcome").is_some_and(|one| OUTCOMES.contains(&one))
        || !text("document").is_some_and(|one| DOCUMENTS.contains(&one))
    {
        return "unknown outcome or document";
    }
    if TEXTS
        .iter()
        .any(|name| text(name).is_none_or(|text| text.chars().count() > 300))
    {
        return "a field is missing or too long";
    }
    if verdict["outcome"] == "not_receipt" {
        return "";
    }
    let filled = |name: &str| text(name).filter(|text| !text.is_empty());
    if filled("date").is_some_and(|date| !DATE.is_match(date)) {
        return "the date is not a date";
    }
    if filled("currency").is_some_and(|currency| !CURRENCY.is_match(currency)) {
        return "the currency is not a currency";
    }
    let plain = |text: &str| -> String {
        text.chars()
            .filter(|c| !c.is_whitespace() && !matches!(c, ',' | '.' | '\''))
            .collect()
    };
    let seen = plain(&format!("{} {}", item.subject, item.text));
    if let Some(total) = filled("total") {
        if !TOTAL.is_match(total) {
            return "the total is not an amount";
        }
        let (whole, cents) = total.split_once('.').unwrap_or((total, ""));
        if !seen.contains(&plain(total)) && !(matches!(cents, "0" | "00") && seen.contains(whole)) {
            return "the total is not in the message";
        }
    }
    if filled("order_number").is_some_and(|number| !seen.contains(&plain(number))) {
        return "the order number is not in the message";
    }
    ""
}

struct Settled {
    key: String,
    model: String,
    verdict: String,
    problem: &'static str,
}

/// A verdict for each message. Those without a usable one are asked about once more, alone.
fn answer(route: &dyn Route, batch: &[Item], wait: u64) -> Result<Vec<Settled>> {
    let mut first = reply(route, batch, wait)?;
    let mut settled = Vec::new();
    for item in batch {
        let mut verdict = first.verdicts.remove(&item.id);
        let mut model = first.model.clone();
        let mut problem = check(verdict.as_ref(), item);
        if !problem.is_empty() {
            let mut again = reply(route, std::slice::from_ref(item), wait)?;
            verdict = again.verdicts.remove(&item.id);
            problem = check(verdict.as_ref(), item);
            model = again.model;
        }
        settled.push(Settled {
            key: item.key.clone(),
            model,
            verdict: serde_json::to_string(&verdict)?,
            problem,
        });
    }
    Ok(settled)
}

fn reply(route: &dyn Route, batch: &[Item], wait: u64) -> Result<Reply> {
    let mut failures = 0;
    loop {
        match route.ask(batch) {
            Ok(reply) => return Ok(reply),
            Err(Failure::Limited) if wait == 0 => {
                bail!("The usage limit is reached. Run the same command again later.")
            }
            Err(Failure::Limited) => {
                say(&format!("The usage limit is reached. Next try in {wait} minutes."));
                std::thread::sleep(Duration::from_secs(wait * 60));
            }
            Err(Failure::Unavailable(why)) => {
                failures += 1;
                if failures == 3 {
                    bail!("{why}. Nothing was lost; run the same command again.");
                }
                std::thread::sleep(Duration::from_secs(5 * failures));
            }
        }
    }
}

pub struct Options {
    pub batch: usize,
    pub wait: u64,
    pub most: Option<usize>,
    pub workers: usize,
    /// Stop before the calls in the ledger cost more than this many dollars.
    pub limit: Option<f64>,
}

/// Messages the rules decided alone, for a second opinion.
#[derive(Clone, Copy)]
pub enum Side {
    Accepted,
    Rejected,
}

/// Get verdicts for uncertain messages.
pub fn ask(db: &Connection, route: &dyn Route, options: &Options) -> Result<()> {
    let which = "outcome = 'uncertain' AND key NOT IN (SELECT key FROM verdicts) ORDER BY id";
    let asked = ask_about(db, route, options, which, "verdicts");
    decide(db)?;
    asked
}

/// Get second opinions. `decide` takes them into account.
pub fn check_side(db: &Connection, route: &dyn Route, options: &Options, side: Side) -> Result<()> {
    let which = match side {
        Side::Accepted => "outcome IN ('ready', 'needs_visit', 'needs_person', 'in_papers')",
        Side::Rejected => {
            "outcome = 'not_receipt' AND reason NOT LIKE 'local rule%' \
             AND (score > 0 OR found LIKE '%labelled total%')"
        }
    };
    let which = format!(
        "{which} AND key NOT IN (SELECT key FROM verdicts) AND key NOT IN (SELECT key FROM checks) ORDER BY score DESC, id"
    );
    ask_about(db, route, options, &which, "checks")
}

/// Each answer is saved at once, and nothing is asked twice.
fn ask_about(db: &Connection, route: &dyn Route, options: &Options, which: &str, table: &str) -> Result<()> {
    let mut items: Vec<Item> = db
        .prepare(&format!(
            "SELECT id, key, sender, address, date, subject, files, excerpt FROM messages WHERE {which}"
        ))?
        .query_map([], |row| {
            Ok(Item {
                id: row.get(0)?,
                key: row.get(1)?,
                sender: row.get(2)?,
                address: row.get(3)?,
                date: row.get(4)?,
                subject: row.get(5)?,
                files: row.get(6)?,
                text: trim(&row.get::<_, String>(7)?, ASKED.0, ASKED.1),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    items.truncate(options.most.unwrap_or(usize::MAX));
    say(&format!("{} messages to ask about", items.len()));
    let costs = Costs::of(db)?;
    let before = costs.nanodollars()?;
    let batches = Mutex::new(items.chunks(options.batch.max(1)));
    let next = || batches.lock().unwrap_or_else(PoisonError::into_inner).next();
    let (send, receive) = channel();
    let (begun, mut done, mut failed) = (Instant::now(), 0, None);
    std::thread::scope(|scope| -> Result<()> {
        for _ in 0..options.workers.max(1) {
            let (send, next, costs) = (send.clone(), &next, &costs);
            scope.spawn(move || {
                while let Some(batch) = next() {
                    let spent = || Ok::<_, anyhow::Error>(costs.nanodollars()? as f64 / 1e9);
                    let settled = match options.limit.map(|limit| Ok::<_, anyhow::Error>(spent()? >= limit)) {
                        Some(Err(error)) => Err(error),
                        Some(Ok(true)) => Err(anyhow::anyhow!("The cost limit is reached")),
                        _ => answer(route, batch, options.wait),
                    };
                    let stop = settled.is_err();
                    if send.send(settled).is_err() || stop {
                        return;
                    }
                }
            });
        }
        drop(send);
        for settled in receive {
            match settled {
                Ok(settled) => {
                    done += settled.len();
                    let change = db.unchecked_transaction()?;
                    for one in settled {
                        change.execute(
                            &format!(
                                "INSERT OR REPLACE INTO {table} (key, model, verdict, problem) VALUES (?, ?, ?, ?)"
                            ),
                            params![one.key, one.model, one.verdict, one.problem],
                        )?;
                    }
                    change.commit()?;
                    say(&format!("{done} of {} asked", items.len()));
                }
                // The other workers finish what they paid for, and take nothing new.
                Err(error) => {
                    while next().is_some() {}
                    failed.get_or_insert(error);
                }
            }
        }
        Ok(())
    })?;
    let minutes = begun.elapsed().as_secs_f64() / 60.0;
    let after = costs.nanodollars()?;
    say(&format!(
        "{:.0} messages a minute for ${:.2}. All calls of this ledger cost ${:.2}",
        done as f64 / minutes,
        (after - before) as f64 / 1e9,
        after as f64 / 1e9
    ));
    failed.map_or(Ok(()), Err)
}
