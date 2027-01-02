use super::{Action, Change, Field, Home, KINDS, Location, checked, decide, money, parse_money, reverse};
use crate::{
    api::{bills::charge, catalog},
    files::sha256,
    wire::LineKind,
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    paper: i64,
    sha256: String,
    changes: Vec<Edit>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    flip_lines: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    line: Option<LineEdit>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    noncharges: Vec<Noncharge>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Noncharge {
    key: String,
    present: String,
    kind: LineKind,
    quote: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct LineEdit {
    key: String,
    present: String,
    value: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    field: Field,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    present: Option<String>,
    value: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    confirm: bool,
}

fn line_change(card: &Value, edit: &LineEdit) -> std::result::Result<Action, &'static str> {
    let (currency, total) = card["amount"].as_str().and_then(parse_money).ok_or("missing total")?;
    let lines = card["lines"].as_array().ok_or("no lines")?;
    let mut action = None;
    let mut sum = 0i128;
    for line in lines.iter().filter(|l| charge(l)) {
        let amount = &line["amount"];
        let mut value = amount["value"].as_str().ok_or("missing amount")?;
        if line["key"] == edit.key {
            if amount["corrected"] == true {
                return Err("already corrected");
            }
            if value != edit.present {
                return Err("present value changed");
            }
            if value == edit.value {
                return Err("unchanged");
            }
            value = &edit.value;
            action = Some(Action::Correct {
                noncharge: None,
                key: edit.key.clone(),
                value: Some(edit.value.clone()),
                place: None,
            });
        }
        let (code, minor) = parse_money(value).ok_or("invalid amount")?;
        if code != currency {
            return Err("different currencies");
        }
        sum += i128::from(minor);
    }
    if sum != i128::from(total) {
        return Err("does not add up");
    }
    action.ok_or("missing line")
}

fn reversed(card: &Value) -> std::result::Result<Vec<Action>, &'static str> {
    let (currency, total) = card["amount"].as_str().and_then(parse_money).ok_or("missing total")?;
    let lines = card["lines"].as_array().filter(|l| !l.is_empty()).ok_or("no lines")?;
    let mut actions = vec![];
    let mut sum = 0i128;
    for line in lines.iter().filter(|l| charge(l)) {
        let amount = &line["amount"];
        if amount["corrected"] == true {
            return Err("already corrected");
        }
        let (code, minor) = amount["value"].as_str().and_then(parse_money).ok_or("missing amount")?;
        if code != currency {
            return Err("different currencies");
        }
        sum += i128::from(minor);
        if minor != 0 {
            actions.push(Action::Correct {
                noncharge: None,
                key: line["key"].as_str().ok_or("missing line")?.to_owned(),
                value: Some(money(code, minor.checked_neg().ok_or("amount out of range")?)),
                place: None,
            });
        }
    }
    if sum == i128::from(total) {
        return Err("already adds up");
    }
    if total >= 0 || -sum != i128::from(total) {
        return Err("not an exact refund");
    }
    Ok(actions)
}

fn set_apart(
    card: &Value,
    edits: &[Noncharge],
    pages: &[(i32, String)],
) -> std::result::Result<Vec<Action>, &'static str> {
    let (currency, total) = card["amount"].as_str().and_then(parse_money).ok_or("missing total")?;
    let lines = card["lines"].as_array().ok_or("no lines")?;
    let mut actions = Vec::new();
    let mut sum = 0i128;
    let mut counted = false;
    for line in lines.iter().filter(|l| charge(l)) {
        let amount = &line["amount"];
        let value = amount["value"].as_str().ok_or("missing amount")?;
        let (code, minor) = parse_money(value).ok_or("invalid amount")?;
        if code != currency {
            return Err("different currencies");
        }
        if let Some(edit) = edits.iter().find(|e| e.key == line["key"]) {
            if amount["corrected"] == true {
                return Err("already corrected");
            }
            if edit.present != value {
                return Err("present value changed");
            }
            let place: Location = serde_json::from_value(amount["place"].clone()).map_err(|_| "missing place")?;
            if !pages
                .iter()
                .any(|(number, page)| *number == place.page as i32 && page.contains(&edit.quote))
            {
                return Err("quote not on line's page");
            }
            actions.push(Action::Correct {
                key: edit.key.clone(),
                value: Some(edit.present.clone()),
                place: Some(place),
                noncharge: Some(edit.kind),
            });
        } else {
            counted = true;
            sum += i128::from(minor);
        }
    }
    if actions.len() != edits.len() {
        return Err("missing or repeated charge");
    }
    if !counted || sum != i128::from(total) {
        return Err("does not add up");
    }
    Ok(actions)
}

async fn inspect(home: &Home) -> Result<()> {
    let ids: Vec<i64> = serde_json::from_reader(std::io::stdin().lock())?;
    ensure!(!ids.is_empty(), "Empty selection");
    let mut tx = catalog::catalog_transaction(home).await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let history: Vec<(i64, String, bool, Value)> = sqlx::query_as(
        "SELECT h.id,p.sha256,h.skipped,jsonb_build_object(
            'amount_at',a.made_at,'last_edit',(
                SELECT max(greatest(d.made_at,u.made_at)) FROM decisions d
                LEFT JOIN decisions u ON u.reverses=d.token
                LEFT JOIN corrections c ON c.id=d.correction_id
                LEFT JOIN line_corrections l ON l.decision=d.token
                WHERE d.filing_id=h.id AND (c.field='amount' OR l.id IS NOT NULL)))
         FROM home_papers h JOIN papers p ON p.id=h.paper_id
         LEFT JOIN current_corrections a ON a.filing_id=h.id AND a.field='amount'
         WHERE h.home=$1 AND h.id=ANY($2) AND h.state='active'
         AND NOT EXISTS (SELECT FROM receipt_versions WHERE scan=h.id OR digital=h.id)",
    )
    .bind(&home.name)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    ensure!(
        history.len() == ids.len(),
        "Need distinct active, unpaired originals in this space"
    );
    let mut cards = catalog::details(&mut tx, home, &ids).await.map_err(|e| anyhow!(e.1))?;
    let mut report = catalog::review_summary(&mut tx, home, Some(&ids))
        .await
        .map_err(|e| anyhow!(e.1))?;
    for (id, hash, skipped, mut row) in history {
        let mut card = cards.remove(&id).with_context(|| format!("Missing paper {id}"))?;
        row["sha256"] = json!(hash);
        row["skipped"] = json!(skipped);
        row["revision"] = card["revision"].take();
        row["unsure"] = card["unsure"].take();
        row["amount"] = card["amount"].clone();
        row["lines"] = json!({});
        row["noncharges"] = json!({});
        if let Some(lines) = card["lines"].as_array_mut() {
            for line in lines {
                let key = line["key"].as_str().context("Missing line key")?.to_owned();
                if !charge(line) {
                    row["noncharges"][&key] = line["kind"].clone();
                }
                line["kind"].take();
                row["lines"][key] = line["amount"].take()["value"].clone();
            }
        }
        row["fields"] = json!(sha256(&serde_json::to_vec(&card)?));
        report["papers"][id.to_string()] = row;
    }
    tx.rollback().await?;
    println!("{report}");
    Ok(())
}

pub(super) async fn run(home: &Home, args: &[&str]) -> Result<()> {
    let apply = match args {
        ["--inspect-batch"] => return inspect(home).await,
        ["--undo-batch", token] => return undo(home, token).await,
        ["--batch", "--apply", token] => Some(*token),
        ["--batch"] => None,
        _ => bail!("Usage: papers correct --batch [--apply PREVIEW] or --undo-batch PREVIEW"),
    };
    let mut entries: Vec<Entry> = serde_json::from_reader(std::io::stdin().lock())?;
    entries.sort_by_key(|e| e.paper);
    ensure!(!entries.is_empty(), "Empty selection");
    ensure!(entries.windows(2).all(|p| p[0].paper != p[1].paper), "Repeated paper");
    for e in &mut entries {
        ensure!(
            [
                e.flip_lines,
                e.line.is_some(),
                !e.noncharges.is_empty(),
                !e.changes.is_empty()
            ]
            .into_iter()
            .filter(|b| *b)
            .count()
                <= 1,
            "Do not mix a line edit with other changes"
        );
        for line in &e.noncharges {
            ensure!(
                line.kind.noncharge().is_some()
                    && line.key.starts_with("line:")
                    && line.quote.chars().filter(|c| c.is_alphabetic()).count() >= 3,
                "Expected a payment or subtotal with a line key and a printed quote"
            );
        }
        if let Some(line) = &mut e.line {
            ensure!(line.key.starts_with("line:"), "Expected a line key");
            line.value = checked(Field::Amount, &line.value).map_err(|_| anyhow!("Invalid line amount"))?;
        }
        ensure!(
            e.sha256.len() == 64 && e.sha256.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid SHA-256 for paper {}",
            e.paper
        );
        e.changes.sort_by_key(|edit| edit.field);
        ensure!(
            e.changes.windows(2).all(|pair| pair[0].field != pair[1].field),
            "Repeated field on paper {}",
            e.paper
        );
        for edit in &mut e.changes {
            ensure!(
                matches!(
                    edit.field,
                    Field::Kind
                        | Field::Amount
                        | Field::Date
                        | Field::Sender
                        | Field::Due
                        | Field::Ends
                        | Field::Maker
                        | Field::Model
                        | Field::Title
                        | Field::Summary
                ),
                "Unsupported batch field"
            );
            ensure!(
                edit.field != Field::Kind || KINDS.contains(&edit.value.as_str()),
                "Unknown kind for paper {}",
                e.paper
            );
            edit.value = checked(edit.field, &edit.value)
                .map_err(|_| anyhow!("Invalid {} for paper {}", edit.field.name(), e.paper))?;
            ensure!(
                !edit.confirm || edit.present.as_ref() == Some(&edit.value),
                "Cannot confirm a different value"
            );
        }
    }
    let ids: Vec<_> = entries.iter().map(|e| e.paper).collect();
    let mut tx = catalog::catalog_transaction(home).await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let originals: Vec<(i64, String, bool)> = sqlx::query_as(
        "SELECT h.id,p.sha256,h.skipped FROM home_papers h JOIN papers p ON p.id=h.paper_id
         WHERE h.home=$1 AND h.id=ANY($2) AND h.state='active'
         AND NOT EXISTS (SELECT FROM receipt_versions WHERE scan=h.id OR digital=h.id) ORDER BY h.id",
    )
    .bind(&home.name)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    ensure!(
        originals.len() == entries.len(),
        "Need active, unpaired originals in this space"
    );
    for (entry, (id, hash, _)) in entries.iter().zip(&originals) {
        ensure!(
            entry.paper == *id && entry.sha256.eq_ignore_ascii_case(hash),
            "Wrong original for paper {}",
            entry.paper
        );
    }
    let cards = catalog::details(&mut tx, home, &ids).await.map_err(|e| anyhow!(e.1))?;
    let mut preview = vec![];
    let mut changes = Vec::new();
    let mut count = 0;
    for (entry, (id, _, skipped)) in entries.iter().zip(&originals) {
        let card = cards
            .get(id)
            .with_context(|| format!("Paper {id} is not in the library"))?;
        let revision = card["revision"].as_str().context("Missing revision")?;
        let mut actions = Vec::new();
        let mut plan = json!({});
        let asked = |key: &str| {
            !*skipped
                && card["unsure"]
                    .as_array()
                    .is_some_and(|keys| keys.iter().any(|k| k == key))
        };
        if !entry.noncharges.is_empty() {
            if *skipped
                || !card["unsure"].as_array().is_some_and(|keys| {
                    keys.iter()
                        .any(|key| key.as_str().is_some_and(|k| k.starts_with("line:")))
                })
            {
                plan["lines"] = json!("not asked");
            } else {
                let pages: Vec<(i32,String)> = sqlx::query_as(
                    "SELECT v.number,p.text FROM visible_pages v JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
                     WHERE v.id=$1 AND v.home=$2",
                ).bind(id).bind(&home.name).fetch_all(&mut *tx).await?;
                match set_apart(card, &entry.noncharges, &pages) {
                    Ok(lines) => {
                        for edit in &entry.noncharges {
                            plan[&edit.key] = json!(edit.kind);
                        }
                        actions = lines;
                    }
                    Err(reason) => plan["lines"] = json!(reason),
                }
            }
        }
        if let Some(line) = &entry.line {
            plan[&line.key] = if !asked(&line.key) {
                json!("not asked")
            } else {
                match line_change(card, line) {
                    Ok(action) => {
                        actions.push(action);
                        json!("correct")
                    }
                    Err(reason) => json!(reason),
                }
            };
        }
        if entry.flip_lines {
            match reversed(card) {
                Ok(lines) => {
                    for action in &lines {
                        if let Action::Correct { key, .. } = action {
                            plan[key] = json!("reverse");
                        }
                    }
                    actions = lines;
                }
                Err(reason) => plan["lines"] = json!(reason),
            }
        }
        for edit in &entry.changes {
            let key = edit.field.name();
            plan[key] = if card["fields"][key]["corrected"] == true {
                json!("already corrected")
            } else if card["fields"][key]["value"].as_str() != edit.present.as_deref() {
                json!("present value changed")
            } else if edit.confirm && !asked(key) {
                json!("not asked")
            } else if edit.confirm {
                let place: Option<Location> = serde_json::from_value(card["fields"][key]["place"].clone())?;
                actions.push(Action::Correct {
                    noncharge: None,
                    key: key.to_owned(),
                    value: Some(edit.value.clone()),
                    place,
                });
                json!("confirm")
            } else if card["fields"][key]["value"] == edit.value {
                json!("unchanged")
            } else {
                actions.push(Action::Correct {
                    noncharge: None,
                    key: key.to_owned(),
                    value: Some(edit.value.clone()),
                    place: None,
                });
                json!("correct")
            };
        }
        count += actions.len();
        changes.push((*id, revision.to_owned(), actions));
        let fields = [
            &card["amount"],
            &card["date"],
            &card["sender"],
            &card["title"],
            &card["lines"],
        ];
        preview.push(json!({"paper":id,"revision":revision,"kind":card["kind"],"plan":plan,
            "values":sha256(&serde_json::to_vec(&fields)?),"unsure":card["unsure"],"skipped":skipped}));
    }
    let hash = sha256(&serde_json::to_vec(&(&home.name, entries, &preview))?);
    let token = format!("{count}-{hash}");
    let Some(shown) = apply else {
        let summary = catalog::review_summary(&mut tx, home, None)
            .await
            .map_err(|e| anyhow!(e.1))?;
        tx.rollback().await?;
        for row in preview {
            println!("{row}");
        }
        println!("{count} changes. Checked {} originals.", ids.len());
        println!("Papers in Unsure in this space: {}", summary["unsure"]);
        if count > 0 {
            println!("To save, repeat with --apply {token}");
        }
        return Ok(());
    };
    ensure!(shown == token && count > 0, "Selection changed. Preview again.");
    for (id, mut revision, actions) in changes {
        for action in actions {
            (_, revision) = decide(&mut tx, home, id, Change { revision, action }, Some(&token))
                .await
                .map_err(|e| anyhow!("Paper {id}: {}", e.1))?;
        }
    }
    tx.commit().await?;
    println!("Corrected {count} fields. Undo: papers correct --undo-batch {token}");
    Ok(())
}

async fn undo(home: &Home, batch: &str) -> Result<()> {
    let mut tx = home.pool.begin().await?;
    let tokens: Vec<String> = sqlx::query_scalar(
        "SELECT d.token FROM decisions d JOIN home_papers h ON h.id=d.filing_id
         WHERE d.batch=$1 AND h.home=$2 ORDER BY h.id FOR UPDATE OF h",
    )
    .bind(batch)
    .bind(&home.name)
    .fetch_all(&mut *tx)
    .await?;
    ensure!(
        !tokens.is_empty() && batch.starts_with(&format!("{}-", tokens.len())),
        "Unknown or incomplete batch"
    );
    for token in &tokens {
        reverse(&mut tx, home, token, true).await.map_err(|e| anyhow!(e.1))?;
    }
    tx.commit().await?;
    println!("Undone: {} corrections.", tokens.len());
    Ok(())
}
