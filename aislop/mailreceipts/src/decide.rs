//! Give every message one outcome.

use crate::{
    judge::{
        ACCEPT, Document, UNSURE, Verdict, is_later, is_unpaid,
        money::{figure, order_numbers},
    },
    mail::domain,
};
use anyhow::Result;
use chrono::{DateTime, NaiveDate, NaiveDateTime};
use fancy_regex::{Regex, RegexBuilder};
use rusqlite::{Connection, params};
use serde::Deserialize;
use std::{
    cmp::Reverse,
    collections::{HashMap, HashSet, hash_map::Entry},
};

struct Rule {
    id: i64,
    sender: String,
    subject: Option<Regex>,
    outcome: String,
}

fn rules(db: &Connection) -> Result<Vec<Rule>> {
    let mut query = db.prepare("SELECT id, sender, subject, outcome FROM rules ORDER BY id")?;
    let rows = query.query_map([], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?, row.get(3)?))
    })?;
    rows.map(|row| {
        let (id, sender, subject, outcome) = row?;
        Ok(Rule {
            id,
            sender,
            subject: subject_pattern(&subject)?,
            outcome,
        })
    })
    .collect()
}

/// Rules may look ahead and behind, as in Python.
pub fn subject_pattern(subject: &str) -> Result<Option<Regex>> {
    Ok(if subject.is_empty() {
        None
    } else {
        Some(RegexBuilder::new(subject).case_insensitive(true).build()?)
    })
}

/// The most exact local rule: an address before a domain, a subject before none.
fn ruled<'a>(rules: &'a [Rule], address: &str, subject: &str) -> Option<&'a Rule> {
    let site = format!("@{}", domain(address));
    rules
        .iter()
        .filter(|rule| rule.sender == address || rule.sender == site)
        .filter(|rule| {
            rule.subject
                .as_ref()
                .is_none_or(|pattern| pattern.is_match(subject).unwrap_or(false))
        })
        .min_by_key(|rule| (rule.sender.starts_with('@'), rule.subject.is_none()))
}

struct Said {
    model: String,
    verdict: String,
    problem: String,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Answer {
    outcome: String,
    document: String,
    vendor: String,
    total: String,
    currency: String,
    order_number: String,
    reason: String,
}

/// What one message is on its own. Changes what was found to what the verdict knows better.
fn outcome(
    labels: &[String],
    score: i64,
    found: &mut Verdict,
    rule: Option<&Rule>,
    said: Option<&Said>,
) -> Result<(&'static str, String)> {
    let has = |names: &[&str]| {
        labels
            .iter()
            .any(|label| names.contains(&label.to_lowercase().as_str()))
    };
    if has(&["spam"]) {
        return Ok(("spam", "Gmail put it in Spam".into()));
    }
    if has(&["draft", "drafts"]) {
        return Ok(("not_receipt", "a draft".into()));
    }
    if has(&["chat", "chats"]) {
        return Ok(("not_receipt", "a chat".into()));
    }
    let score = if has(&["sent"]) && !has(&["inbox"]) {
        score.min(ACCEPT - 1)
    } else {
        score
    };
    let mut because = found.reasons.join("; ");
    if let Some(rule) = rule {
        because = format!("local rule {}", rule.id);
        match rule.outcome.as_str() {
            "not_receipt" => return Ok(("not_receipt", because)),
            "needs_visit" => return Ok(("needs_visit", because)),
            _ => {}
        }
    } else if let Some(said) = said {
        if !said.problem.is_empty() {
            return Ok((
                "needs_person",
                format!("{} gave no usable verdict: {}", said.model, said.problem),
            ));
        }
        let answer: Answer = serde_json::from_str(&said.verdict)?;
        because = format!("{}: {}", said.model, answer.reason);
        if answer.outcome == "not_receipt" {
            return Ok(("not_receipt", because));
        }
        let better = |into: &mut String, value: &str| {
            if !value.is_empty() {
                *into = value.into();
            }
        };
        better(&mut found.vendor, &answer.vendor);
        better(&mut found.number, &answer.order_number);
        if answer.total.bytes().any(|byte| matches!(byte, b'1'..=b'9')) {
            let (whole, cents) = answer.total.split_once('.').unwrap_or((&answer.total, ""));
            found.amount = figure(&format!("{whole}.{cents:0<2}"));
            better(&mut found.currency, &answer.currency);
            if found.currency.is_empty() {
                found.currency = "USD".into();
            }
        }
        found.refund = answer.outcome == "refund";
        match answer.outcome.as_str() {
            "needs_visit" => return Ok(("needs_visit", because)),
            "needs_person" => return Ok(("needs_person", because)),
            _ => {}
        }
        if found.documents.is_empty() && answer.document == "email" && !answer.total.is_empty() {
            found.documents = vec![Document {
                part: -1,
                kind: "html".into(),
                ..Document::default()
            }];
            found.problem.clear();
        }
    } else if score < UNSURE {
        if because.is_empty() {
            because = "nothing points to a receipt".into();
        }
        return Ok(("not_receipt", because));
    } else if score < ACCEPT {
        return Ok(("uncertain", because));
    }
    Ok(if !found.documents.is_empty() {
        ("ready", because)
    } else if !found.visit.is_empty() {
        ("needs_visit", because)
    } else if found.problem.is_empty() {
        ("needs_person", "nothing to file was found".into())
    } else {
        ("needs_person", found.problem.clone())
    })
}

impl Said {
    /// Whether a second opinion overrules the rules. An attached invoice is kept even if it does not say that it was paid.
    fn overrules(&self, found: &Verdict, score: i64) -> Result<bool> {
        let answer: Answer = serde_json::from_str(&self.verdict)?;
        Ok(match answer.outcome.as_str() {
            _ if score < ACCEPT => true,
            "receipt" | "refund" => true,
            "not_receipt" => !found
                .documents
                .iter()
                .any(|one| one.kind == "pdf" && !one.amount.is_empty()),
            _ => found.documents.is_empty() || found.amount.is_empty(),
        })
    }
}

fn said(db: &Connection, query: &str) -> Result<HashMap<String, Said>> {
    let mut query = db.prepare(query)?;
    let rows = query.query_map([], |row| {
        let said = Said {
            model: row.get(1)?,
            verdict: row.get(2)?,
            problem: row.get(3)?,
        };
        Ok((row.get(0)?, said))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

struct One {
    id: i64,
    outcome: String,
    why: String,
    found: Verdict,
    filed: bool,
    primary: Option<i64>,
    date: String,
    day: Option<NaiveDate>,
    /// In seconds, across time zones.
    time: Option<i64>,
    /// As the ledger has it now.
    before: (String, String, Option<i64>, String),
}

impl One {
    fn link(&mut self, to: i64, why: &str) {
        (self.outcome, self.why, self.primary) = ("linked".into(), why.into(), Some(to));
    }

    /// All payment services count as one.
    fn sender(&self) -> &str {
        if service(&self.found.domain) == 2 {
            "a payment service"
        } else {
            &self.found.domain
        }
    }

    fn covers(&self, other: &Self, part: bool) -> bool {
        if self.outcome == "uncertain" || other.outcome == "uncertain" && self.outcome != "ready" && !self.filed {
            return false;
        }
        other.found.amount.is_empty() || other.found.amount == self.found.amount || part && !self.found.shipping
    }

    /// A parcel is a part of its order, and so is what the rules are unsure of.
    fn is_part(&self) -> bool {
        self.found.shipping || self.outcome == "uncertain"
    }
}

fn day(date: &str) -> Option<NaiveDate> {
    date.get(..10)?.parse().ok()
}

fn time(date: &str) -> Option<i64> {
    let zoned = DateTime::parse_from_rfc3339(date).map(|date| date.timestamp());
    zoned
        .ok()
        .or_else(|| Some(date.parse::<NaiveDateTime>().ok()?.and_utc().timestamp()))
}

/// Starts over each time, except for what is filed or on its way.
pub fn decide(db: &Connection) -> Result<()> {
    let rules = rules(db)?;
    let verdicts = said(db, "SELECT key, model, verdict, problem FROM verdicts")?;
    let checks = said(db, "SELECT key, model, verdict, problem FROM checks WHERE problem = ''")?;
    let ids = |query: &str| -> Result<HashSet<i64>> {
        Ok(db
            .prepare(query)?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    };
    let fixed = ids(
        "SELECT message FROM documents WHERE state != 'ready' UNION SELECT id FROM messages WHERE outcome = 'filed'",
    )?;
    let unprintable = ids("SELECT id FROM messages WHERE outcome = 'needs_person' AND reason LIKE 'printing: %'")?;

    let mut firsts: HashMap<String, i64> = HashMap::new();
    {
        // A copy outside Spam stands for its twin in Spam.
        let mut query = db.prepare("SELECT id, key FROM messages ORDER BY labels LIKE '%\"Spam\"%', id")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let (id, key) = (row.get(0)?, row.get(1)?);
            if fixed.contains(&id) {
                firsts.insert(key, id);
            } else {
                firsts.entry(key).or_insert(id);
            }
        }
    }

    let mut done: Vec<One> = Vec::new();
    let mut orders: HashMap<(String, String, bool), Vec<One>> = HashMap::new();
    let mut changes = Vec::new();
    let mut query = db.prepare(
        "SELECT id, key, date, address, subject, labels, score, found, outcome, reason, primary_id, plan FROM messages \
         ORDER BY id",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let first = firsts[&row.get::<_, String>(1)?];
        let before = (row.get(8)?, row.get(9)?, row.get(10)?, row.get::<_, String>(11)?);
        let filed = fixed.contains(&id);
        if id != first && !filed {
            let now = (
                "duplicate".to_owned(),
                "the same message".to_owned(),
                Some(first),
                "{}".to_owned(),
            );
            if now != before {
                changes.push((id, now));
            }
            continue;
        }
        if unprintable.contains(&id) {
            continue;
        }
        let mut found: Verdict = serde_json::from_str(row.get_ref(7)?.as_str()?)?;
        let (outcome, why) = if filed {
            if before.3 != "{}" {
                let planned: Verdict = serde_json::from_str(&before.3)?;
                // Plans made before the senders behind a group were known name the group.
                found = if planned.domain == found.domain {
                    planned
                } else {
                    Verdict {
                        domain: found.domain,
                        vendor: found.vendor,
                        ..planned
                    }
                };
            }
            (before.0.clone(), before.1.clone())
        } else {
            let (address, subject): (String, String) = (row.get(3)?, row.get(4)?);
            let labels: Vec<String> = serde_json::from_str(row.get_ref(5)?.as_str()?)?;
            let (key, score) = (row.get_ref(1)?.as_str()?, row.get(6)?);
            let said = match (verdicts.get(key), checks.get(key)) {
                (None, Some(second)) if second.overrules(&found, score)? => Some(second),
                (first, _) => first,
            };
            let (name, why) = outcome(&labels, score, &mut found, ruled(&rules, &address, &subject), said)?;
            (name.to_owned(), why)
        };
        let one = One {
            id,
            outcome,
            why,
            found,
            filed,
            primary: None,
            date: row.get(2)?,
            day: day(row.get_ref(2)?.as_str()?),
            time: time(row.get_ref(2)?.as_str()?),
            before,
        };
        let counts = filed || ["ready", "needs_visit", "uncertain"].contains(&one.outcome.as_str());
        if counts && !one.found.number.is_empty() {
            let order = (
                one.found.domain.clone(),
                one.found.number.to_uppercase(),
                one.found.refund,
            );
            orders.entry(order).or_default().push(one);
        } else {
            done.push(one);
        }
    }

    // Messages that hold several orders cover the later messages about each of them.
    let mut several: Vec<(String, String, bool, i64, String)> = orders
        .values()
        .flatten()
        .filter(|one| one.filed || one.outcome == "ready")
        .flat_map(|one| {
            let found = &one.found;
            found.also.iter().map(move |order| {
                (
                    found.domain.clone(),
                    order.number.to_uppercase(),
                    found.refund,
                    one.id,
                    order.amount.clone(),
                )
            })
        })
        .collect();
    several.sort_by_key(|order| order.3);
    for (domain, number, refund, id, amount) in several {
        for one in orders.get_mut(&(domain, number, refund)).into_iter().flatten() {
            let fits = one.is_part() || [&amount, ""].contains(&one.found.amount.as_str());
            if fits && one.id != id && !one.filed && one.found.also.is_empty() {
                one.link(id, "the same order");
            }
        }
    }
    for (_, mut group) in orders {
        group.sort_by_key(|one| {
            let found = &one.found;
            Reverse((
                one.filed,
                one.outcome == "ready",
                !found.forwarded,
                !found.shipping,
                found.documents.iter().any(|document| document.kind == "pdf"),
                !found.amount.is_empty(),
                found.size,
                Reverse(one.id),
            ))
        });
        let mut kept: Vec<One> = Vec::new();
        for mut one in group {
            // One number with two totals may be two payments, so both stay.
            let same = kept
                .iter()
                .find(|kept| kept.covers(&one, one.is_part()))
                .map(|kept| kept.id);
            match same.filter(|_| !one.filed) {
                _ if one.outcome == "linked" => done.push(one),
                Some(id) => {
                    one.link(id, "the same order");
                    done.push(one);
                }
                None => kept.push(one),
            }
        }
        done.extend(kept);
    }
    done.sort_by_key(|one| one.id);
    part_of(db, &mut done)?;
    one_payment(db, &mut done)?;

    for one in done {
        let now = (one.outcome, one.why, one.primary, serde_json::to_string(&one.found)?);
        if now != one.before {
            changes.push((one.id, now));
        }
    }
    drop(rows);
    // In the order of the rows, each page of the ledger is written once.
    changes.sort_by_key(|(id, _)| *id);
    let change = db.unchecked_transaction()?;
    {
        let mut update =
            change.prepare("UPDATE messages SET outcome = ?, reason = ?, primary_id = ?, plan = ? WHERE id = ?")?;
        for (id, (outcome, why, primary, plan)) in changes {
            update.execute(params![outcome, why, primary, plan, id])?;
        }
    }
    change.execute(
        "DELETE FROM documents WHERE state = 'ready' AND message NOT IN (SELECT id FROM messages WHERE outcome = 'ready')",
        [],
    )?;
    change.commit()?;
    match_papers(db)
}

/// Link delivery notices and questions to the receipt of their order when its number alone did not. A refund only belongs
/// to another message about a refund.
fn part_of(db: &Connection, all: &mut [One]) -> Result<()> {
    let mut text = db.prepare("SELECT subject, excerpt FROM messages WHERE id = ?")?;
    let mut ready: Vec<usize> = (0..all.len())
        .filter(|&index| all[index].filed || all[index].outcome == "ready")
        .collect();
    ready.sort_by(|&a, &b| (&all[a].date, all[a].id).cmp(&(&all[b].date, all[b].id)));
    let sum = |one: &One| {
        let found = &one.found;
        (
            found.domain.clone(),
            found.currency.clone(),
            found.amount.clone(),
            found.refund,
        )
    };
    let mut orders: HashMap<(String, String, bool), i64> = HashMap::new();
    let mut sums: HashMap<_, Vec<(i64, Option<NaiveDate>)>> = HashMap::new();
    let mut payments: HashMap<_, Vec<(i64, i64)>> = HashMap::new();
    let mut parts = Vec::new();
    for index in ready {
        let one = &all[index];
        let (subject, excerpt): (String, String) = text.query_row([one.id], |row| Ok((row.get(0)?, row.get(1)?)))?;
        if (one.found.shipping || is_later(&subject)) && !one.filed {
            parts.push(index);
            continue;
        }
        let mut numbers = order_numbers(&excerpt);
        numbers.insert(one.found.number.to_uppercase());
        for number in numbers.into_iter().filter(|number| !number.is_empty()) {
            orders
                .entry((one.found.domain.clone(), number, one.found.refund))
                .or_insert(one.id);
        }
        sums.entry(sum(one)).or_default().push((one.id, one.day));
        if let (2, Some(time)) = (service(&one.found.domain), one.time) {
            payments.entry(sum(one)).or_default().push((time, one.id));
        }
    }
    for index in parts {
        let one = &all[index];
        let first = if !one.found.number.is_empty() {
            orders
                .get(&(
                    one.found.domain.clone(),
                    one.found.number.to_uppercase(),
                    one.found.refund,
                ))
                .copied()
        } else if one.found.amount.is_empty() {
            None
        } else {
            let same = sums.entry(sum(one)).or_default();
            let near = |day: &Option<NaiveDate>| matches!((day, one.day), (Some(a), Some(b)) if (*a - b).num_days().abs() <= 45);
            let first = same.iter().find(|(_, day)| near(day)).map(|(id, _)| *id);
            if first.is_none() {
                same.push((one.id, one.day));
            }
            first
        };
        // A payment service numbers its notices by themselves, so the last payment of the same sum before one is meant.
        let paid = || {
            let time = one.time.filter(|_| !one.found.amount.is_empty())?;
            let before = payments.get(&sum(one))?.iter();
            before
                .filter(|(paid, _)| (0..=14 * 86_400).contains(&(time - paid)))
                .max()
                .map(|(_, id)| *id)
        };
        if let Some(first) = first.or_else(paid) {
            all[index].link(first, "the same order");
        }
    }
    Ok(())
}

/// A shop and the service that took the money may both write about one payment. They are one when amount, currency and day
/// fit and one names the other, or both name the same order. The message of the shop is filed, unless it only asks for the
/// money and has no file: then the service is the one that says it was paid.
///
/// Pairs that share an order number come first, then those closest in time. Several messages may belong to the one that is
/// kept, but only one of each sender: two messages of a payment service are two payments. Any but the first must share the
/// number or be at most 15 minutes away. So must both links when a message goes on to the one its partner belongs to.
fn one_payment(db: &Connection, all: &mut [One]) -> Result<()> {
    let mut sums: HashMap<(String, String, bool), Vec<usize>> = HashMap::new();
    for (index, one) in all.iter().enumerate() {
        let found = &one.found;
        if (one.filed || one.outcome == "ready") && !found.amount.is_empty() && one.day.is_some() {
            let sum = (found.amount.clone(), found.currency.clone(), found.refund);
            sums.entry(sum).or_default().push(index);
        }
    }
    let mut text = db.prepare("SELECT subject, subject || ' ' || excerpt FROM messages WHERE id = ?")?;
    for group in sums.into_values().filter(|group| group.len() > 1) {
        let mut texts: HashMap<usize, (HashSet<String>, bool)> = HashMap::new();
        let mut pairs = Vec::new();
        for (at, &a) in group.iter().enumerate() {
            for &b in &group[at + 1..] {
                let (one, other) = (&all[a], &all[b]);
                let apart = (one.day.unwrap_or_default() - other.day.unwrap_or_default())
                    .num_days()
                    .abs();
                if apart > 1 || one.found.domain == other.found.domain || one.filed && other.filed {
                    continue;
                }
                for index in [a, b] {
                    if let Entry::Vacant(entry) = texts.entry(index) {
                        let (subject, text): (String, String) =
                            text.query_row([all[index].id], |row| Ok((row.get(0)?, row.get(1)?)))?;
                        entry.insert((words(&text), is_unpaid(&subject, &text)));
                    }
                }
                let names = |who: usize, whom: usize| {
                    let found = &all[whom].found;
                    let named = |name: &str| {
                        let name = words(name);
                        name.iter().any(|word| word.len() > 3) && name.is_subset(&texts[&who].0)
                    };
                    named(&found.vendor) || named(found.domain.split('.').next().unwrap_or(""))
                };
                let number = &one.found.number;
                let same = number.len() > 4 && number.eq_ignore_ascii_case(&other.found.number);
                let seconds = one.time.zip(other.time).map_or(apart * 86_400, |(a, b)| (a - b).abs());
                let (forth, back) = (names(a, b), names(b, a));
                if same || forth || back {
                    let weight = |index: usize, named: bool| {
                        let found = &all[index].found;
                        let pdf = found.documents.iter().any(|one| one.kind == "pdf");
                        let asks = !pdf && texts[&index].1;
                        // One that sends a file sells something itself, or sends the receipt of the shop.
                        let service = if pdf { 0 } else { service(&found.domain) };
                        // Between two shops the one that is named sold something.
                        (all[index].filed, !asks, Reverse(service), pdf, named, found.size)
                    };
                    let keep = weight(a, back) >= weight(b, forth);
                    pairs.push((!same, seconds, a, b, keep, same || seconds <= 900));
                }
            }
        }
        pairs.sort();
        let mut dropped: HashMap<usize, (usize, bool)> = HashMap::new();
        let mut kept: HashMap<usize, HashSet<String>> = HashMap::new();
        for (_, _, a, b, first, sure) in pairs {
            let (keep, drop) = if first { (a, b) } else { (b, a) };
            if dropped.contains_key(&drop) || kept.contains_key(&drop) {
                continue;
            }
            let keep = match dropped.get(&keep) {
                None => keep,
                Some(&(first, true)) if sure && all[first].sender() != all[drop].sender() => first,
                Some(_) => continue,
            };
            let others = kept.entry(keep).or_default();
            if (others.is_empty() || sure) && others.insert(all[drop].sender().to_owned()) {
                dropped.insert(drop, (keep, sure));
                let id = all[keep].id;
                all[drop].link(id, "the same payment from another sender");
            }
        }
        // What was linked to the dropped message is still reachable through it.
    }
    Ok(())
}

/// How surely a sender only moves money: 2 for a payment service, 1 for a shop whose account also pays in other shops and
/// for a service that writes the receipts of shops.
fn service(domain: &str) -> u8 {
    const SERVICES: &[&str] = &[
        "paypal",
        "venmo",
        "klarna",
        "afterpay",
        "affirm",
        "sezzle",
        "cash",
        "americanexpress",
    ];
    let name = domain.split('.').next().unwrap_or("");
    if SERVICES.contains(&name) {
        2
    } else {
        u8::from(["amazon", "stripe", "squareup"].contains(&name))
    }
}

fn words(name: &str) -> HashSet<String> {
    name.to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| word.len() > 2)
        .filter(|word| !["inc", "llc", "the", "com", "store", "and", "ltd", "corp"].contains(word))
        .map(String::from)
        .collect()
}

/// Hold back receipts that papers had before this tool filed anything.
pub fn match_papers(db: &Connection) -> Result<()> {
    struct Paper {
        id: String,
        sender: HashSet<String>,
        day: Option<NaiveDate>,
        amount: String,
        number: String,
    }
    let before: Vec<Paper> = db
        .prepare(
            "SELECT id, sender, date, amount, number FROM papers \
             WHERE id NOT IN (SELECT paper FROM documents WHERE paper IS NOT NULL)",
        )?
        .query_map([], |row| {
            Ok(Paper {
                id: row.get(0)?,
                sender: words(&row.get::<_, String>(1)?),
                day: day(&row.get::<_, String>(2)?),
                amount: row.get(3)?,
                number: row.get::<_, String>(4)?.to_uppercase(),
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    if before.is_empty() {
        return Ok(());
    }
    let waiting: Vec<(i64, String, String)> = db
        .prepare(
            "SELECT id, date, plan FROM messages WHERE outcome IN ('ready', 'needs_visit') \
             AND id NOT IN (SELECT message FROM documents WHERE state != 'ready')",
        )?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let change = db.unchecked_transaction()?;
    for (id, date, plan) in waiting {
        let plan: Verdict = serde_json::from_str(&plan)?;
        let mut names = words(&plan.vendor);
        names.extend(words(plan.domain.split('.').next().unwrap_or("")));
        let (sum, number, date) = (
            format!("{}{}", plan.currency, plan.amount),
            plan.number.to_uppercase(),
            day(&date),
        );
        let known = before.iter().find(|paper| {
            let vendor = !names.is_disjoint(&paper.sender);
            let total = !plan.amount.is_empty() && paper.amount == sum;
            let near = matches!((date, paper.day), (Some(a), Some(b)) if (a - b).num_days().abs() <= 3);
            let both = !number.is_empty() && !paper.number.is_empty();
            (both && number == paper.number && (vendor || total)) || (vendor && total && near && !both)
        });
        if let Some(paper) = known {
            change.execute(
                "UPDATE messages SET outcome = 'in_papers', reason = 'papers has it', paper = ? WHERE id = ?",
                params![paper.id, id],
            )?;
            change.execute("DELETE FROM documents WHERE message = ?", [id])?;
        }
    }
    change.commit()?;
    Ok(())
}
