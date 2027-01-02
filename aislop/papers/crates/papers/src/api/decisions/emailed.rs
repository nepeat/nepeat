//! When the emails of papers that are here already were sent. A day is only filled in where there is none.

use super::Home;
use crate::{
    api::{catalog, uploads::sent_on},
    files::sha256,
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::api) struct Entry {
    sha256: String,
    emailed: String,
}

pub(super) async fn run(home: &Home, args: &[&str]) -> Result<()> {
    let apply = match args {
        ["--emailed"] => None,
        ["--emailed", "--apply", token] => Some(*token),
        ["--undo-emailed", token] => return undo(home, token).await,
        _ => bail!("Usage: papers correct --emailed [--apply PREVIEW] or --undo-emailed BATCH"),
    };
    let entries: Vec<Entry> = serde_json::from_reader(std::io::stdin().lock()).context("Need a JSON array")?;
    for line in fill(home, &entries, apply).await? {
        println!("{line}");
    }
    Ok(())
}

async fn cards(db: &mut sqlx::PgConnection, home: &Home) -> Result<BTreeMap<String, Value>> {
    let cards = catalog::every_in(db, home).await.map_err(|e| anyhow!(e.1))?;
    Ok(cards.into_iter().map(|card| (card["id"].to_string(), card)).collect())
}

/// Does all of it and looks at what has changed on the screens. Without the right token nothing of it stays.
pub(in crate::api) async fn fill(home: &Home, entries: &[Entry], apply: Option<&str>) -> Result<Vec<String>> {
    let mut days = BTreeMap::new();
    for (number, entry) in (1..).zip(entries) {
        let day = sent_on(home, &entry.emailed).await;
        let day = day.map_err(|e| anyhow!("Entry {number}: {}", e.1))?;
        let hash = entry.sha256.to_ascii_lowercase();
        ensure!(days.insert(hash, day).is_none(), "Entry {number} is there twice");
    }
    let (hashes, days): (Vec<String>, Vec<NaiveDate>) = days.into_iter().unzip();
    let mut tx = catalog::catalog_transaction(home).await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
        .execute(&mut *tx)
        .await?;
    let found: Vec<(i64, NaiveDate, Option<NaiveDate>)> = sqlx::query_as(
        "SELECT h.id,given.day,e.day FROM unnest($2::text[],$3::date[]) AS given(sha256,day)
         JOIN papers p USING(sha256) JOIN home_papers h ON h.paper_id=p.id AND h.home=$1
         LEFT JOIN email_days e ON e.filing_id=h.id ORDER BY h.id",
    )
    .bind(&home.name)
    .bind(&hashes)
    .bind(&days)
    .fetch_all(&mut *tx)
    .await?;
    let (ids, new): (Vec<i64>, Vec<NaiveDate>) = found
        .iter()
        .filter(|(_, _, old)| old.is_none())
        .map(|(id, day, _)| (*id, *day))
        .unzip();
    let same = found.iter().filter(|(_, day, old)| *old == Some(*day)).count();
    let before = cards(&mut tx, home).await?;
    // The same selection can be saved again after an undo, so what it is undone by is its own each time.
    let batch: String = sqlx::query_scalar("SELECT gen_random_uuid()::text")
        .fetch_one(&mut *tx)
        .await?;
    let token = format!(
        "{}-{}",
        ids.len(),
        sha256(&serde_json::to_vec(&(&home.name, &ids, &new))?)
    );
    let filled =
        sqlx::query("INSERT INTO email_days(filing_id,day,batch) SELECT *,$3 FROM unnest($1::bigint[],$2::date[])")
            .bind(&ids)
            .bind(&new)
            .bind(&batch)
            .execute(&mut *tx)
            .await?;
    ensure!(
        filled.rows_affected() == ids.len() as u64,
        "Not every day was filled in"
    );
    let after = cards(&mut tx, home).await?;
    let mut lines = vec![];
    for (id, old) in &before {
        let new = after.get(id).context("A paper is gone")?;
        ensure!(old["date"] == new["date"], "The date of paper {id} would change");
        if old != new {
            lines.push(
                json!({"paper":new["id"],"title":new["title"],"added":new["added"],"emailed":new["emailed"],
                "unsure":{"before":old["unsure"],"after":new["unsure"]}})
                .to_string(),
            );
        }
    }
    lines.push(format!(
        "{} days to fill in, {} papers look different. {same} have the same day already, {} another one that stays. {} of {} files are not here.",
        ids.len(),
        lines.len(),
        found.len() - ids.len() - same,
        hashes.len() - found.len(),
        hashes.len(),
    ));
    match apply {
        None => {
            tx.rollback().await?;
            if !ids.is_empty() {
                lines.push(format!("To save, repeat with --apply {token}"));
            }
        }
        Some(shown) => {
            ensure!(shown == token && !ids.is_empty(), "Selection changed. Preview again.");
            tx.commit().await?;
            lines.push(format!("Saved. Undo: papers correct --undo-emailed {batch}"));
        }
    }
    Ok(lines)
}

/// An upload can have brought a later day meanwhile, which comes back.
pub(in crate::api) async fn undo(home: &Home, batch: &str) -> Result<()> {
    let mut tx = home.pool.begin().await?;
    let gone: Vec<i64> = sqlx::query_scalar(
        "DELETE FROM email_days e USING home_papers h WHERE h.id=e.filing_id AND h.home=$1 AND e.batch=$2
         RETURNING e.filing_id",
    )
    .bind(&home.name)
    .bind(batch)
    .fetch_all(&mut *tx)
    .await?;
    ensure!(!gone.is_empty(), "Unknown batch");
    let back = sqlx::query(
        "INSERT INTO email_days(filing_id,day) SELECT p.filing_id,min(u.day) FROM upload_parts p JOIN upload_emails u USING(job)
         WHERE p.filing_id=ANY($1) GROUP BY p.filing_id",
    )
    .bind(&gone)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    println!(
        "Undone: {} days. {} came back from an upload.",
        gone.len(),
        back.rows_affected()
    );
    Ok(())
}
