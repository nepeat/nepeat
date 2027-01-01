//! Random messages for somebody to read, and how often the decision about them was wrong.

use crate::{file::fetch, ledger, mail::hash};
use anyhow::Result;
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::io::Write;

/// Copies random messages of each side out of the dumps, until there are enough of each.
pub fn sample(db: &Connection, each: usize, seed: i64, threads: usize) -> Result<()> {
    let accepted = "outcome IN ('ready', 'filed', 'in_papers', 'linked', 'needs_visit', 'needs_person')";
    for (side, condition) in [
        (
            "accepted",
            format!("{accepted} AND key NOT IN (SELECT key FROM verdicts)"),
        ),
        (
            "rejected",
            "outcome = 'not_receipt' AND key NOT IN (SELECT key FROM verdicts)".into(),
        ),
        (
            "sonnet accepted",
            format!("{accepted} AND key IN (SELECT key FROM verdicts)"),
        ),
        (
            "sonnet rejected",
            "outcome = 'not_receipt' AND key IN (SELECT key FROM verdicts)".into(),
        ),
    ] {
        let have: usize = db.query_row("SELECT count(*) FROM samples WHERE side = ?", [side], |row| row.get(0))?;
        let query = format!("SELECT id FROM messages WHERE {condition} AND id NOT IN (SELECT message FROM samples)");
        let mut ids = db
            .prepare(&query)?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        ids.sort_by_cached_key(|id| hash(format!("{seed} {id}").as_bytes()));
        for id in ids.iter().take(each.saturating_sub(have)) {
            db.execute("INSERT INTO samples (message, side) VALUES (?, ?)", params![id, side])?;
        }
    }
    let folder = ledger::home()?.join("samples");
    ledger::private_folder(&folder)?;
    fetch(
        db,
        threads,
        "id IN (SELECT message FROM samples)",
        |_, _, data| {
            let start = memchr::memchr(b'\n', data).map_or(0, |at| at + 1);
            data[start..].to_vec()
        },
        |id, data| {
            let path = folder.join(format!("{id}.eml"));
            if !path.exists() {
                ledger::private_file(&path)?.write_all(&data)?;
            }
            Ok(())
        },
    )
}

pub fn mark(db: &Connection, message: i64, verdict: &str, note: &str) -> Result<()> {
    let changed = db.execute(
        "UPDATE samples SET verdict = ?, note = ? WHERE message = ?",
        params![verdict, note, message],
    )?;
    anyhow::ensure!(changed == 1, "This message is not in the sample");
    Ok(())
}

/// Error rates with a 95% Wilson interval.
pub fn rates(db: &Connection) -> Result<Value> {
    let mut query = db.prepare(
        "SELECT side, count(verdict), count(*) FILTER (WHERE verdict = 'wrong'), count(*) - count(verdict) \
         FROM samples GROUP BY side",
    )?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)?,
        ))
    })?;
    let mut result = json!({});
    for row in rows {
        let (side, size, wrong, unread) = row?;
        let interval = (size > 0).then(|| {
            let (z, n) = (1.96, size as f64);
            let p = wrong as f64 / n;
            let middle = p + z * z / (2.0 * n);
            let spread = z * (p * (1.0 - p) / n + z * z / (4.0 * n * n)).sqrt();
            [-1.0, 1.0].map(|side| (1000.0 * (middle + side * spread) / (1.0 + z * z / n)).round() / 10.0)
        });
        let interval = interval.map_or(json!([null, null]), |both| json!(both));
        result[side] = json!({"read": size, "wrong": wrong, "percent_95": interval, "unread": unread});
    }
    Ok(result)
}
