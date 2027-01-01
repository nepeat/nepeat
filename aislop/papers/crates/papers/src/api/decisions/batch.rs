use super::{Action, Change, Field, Home, KINDS, checked, decide, reverse};
use crate::{api::catalog, files::sha256};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    paper: i64,
    sha256: String,
    changes: Vec<Edit>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    field: Field,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    present: Option<String>,
    value: String,
}

pub(super) async fn run(home: &Home, args: &[&str]) -> Result<()> {
    let apply = match args {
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
                matches!(edit.field, Field::Kind | Field::Amount | Field::Date | Field::Sender),
                "Choose kind, amount, date or sender"
            );
            ensure!(
                edit.field != Field::Kind || KINDS.contains(&edit.value.as_str()),
                "Unknown kind for paper {}",
                e.paper
            );
            edit.value = checked(edit.field, &edit.value)
                .map_err(|_| anyhow!("Invalid {} for paper {}", edit.field.name(), e.paper))?;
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
        "Need active, unpaired originals in this home"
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
        for edit in &entry.changes {
            let key = edit.field.name();
            plan[key] = if card["fields"][key]["corrected"] == true {
                json!("already corrected")
            } else if card[key].as_str() != edit.present.as_deref() {
                json!("present value changed")
            } else if card[key] == edit.value {
                json!("unchanged")
            } else {
                actions.push(Action::Correct {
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
        let unsure = catalog::awaiting_review(&mut tx, home)
            .await
            .map_err(|e| anyhow!(e.1))?;
        tx.rollback().await?;
        for row in preview {
            println!("{row}");
        }
        println!("{count} changes. Checked {} originals.", ids.len());
        println!("Papers in Unsure in this home: {unsure}");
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
