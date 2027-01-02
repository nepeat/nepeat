use super::{Arrange, Home, Revision, change};
use anyhow::{Result, ensure};
use sqlx::PgPool;

#[cfg(test)]
mod tests;

fn selection<'a>(args: &[&'a str]) -> Result<(Vec<String>, Option<&'a str>)> {
    let (hashes, apply) = match args {
        [hashes @ .., "--apply", preview] => (hashes, Some(*preview)),
        _ => (args, None),
    };
    ensure!(
        !hashes.is_empty()
            && hashes
                .iter()
                .all(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())),
        "Usage: papers delete SHA256... [--apply PREVIEW] (full SHA-256 hashes only)"
    );
    let mut hashes: Vec<_> = hashes.iter().map(|s| s.to_ascii_lowercase()).collect();
    hashes.sort_unstable();
    hashes.dedup();
    Ok((hashes, apply))
}

pub(crate) async fn delete(args: &[&str]) -> Result<()> {
    let (hashes, apply) = selection(args)?;
    let pool = PgPool::connect(&crate::setting("DATABASE_URL")?).await?;
    let home = Home::with_pool(pool).await?;
    let (count, preview) = run(&home, &hashes, apply).await?;
    if apply.is_some() {
        println!("Moved {count} to Deleted.");
    } else {
        println!("Preview: {count} of {} would move to Deleted.", hashes.len());
        if count > 0 {
            println!("To move these papers, repeat the command with --apply {preview}");
        }
    }
    Ok(())
}

#[derive(serde::Serialize, sqlx::FromRow)]
struct Entry {
    hash: String,
    id: Option<i64>,
    revision: Option<String>,
    skip: Option<String>,
}

async fn run(home: &Home, hashes: &[String], apply: Option<&str>) -> Result<(usize, String)> {
    let mut tx = home.pool.begin().await?;
    if apply.is_some() {
        sqlx::query(
            "SELECT FROM papers p JOIN home_papers h ON h.paper_id=p.id
             WHERE h.home=$1 AND p.sha256=ANY($2) ORDER BY p.sha256 FOR UPDATE OF p",
        )
        .bind(&home.name)
        .bind(hashes)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "SELECT FROM papers p JOIN home_papers h ON h.paper_id=p.id
             WHERE h.home=$1 AND p.sha256=ANY($2) ORDER BY h.id FOR UPDATE OF h",
        )
        .bind(&home.name)
        .bind(hashes)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("SET TRANSACTION READ ONLY").execute(&mut *tx).await?;
    }
    let rows: Vec<Entry> = sqlx::query_as(
        "SELECT hash,h.id,h.revision,CASE
            WHEN h.id IS NULL THEN 'not in this space'
            WHEN h.state<>'active' THEN h.state
            WHEN EXISTS (SELECT FROM receipt_versions WHERE scan=h.id OR digital=h.id) THEN 'linked versions'
            WHEN EXISTS (SELECT FROM home_papers WHERE paper_id=p.id AND id<>h.id)
              OR EXISTS (SELECT FROM paper_pages WHERE source_id=h.id AND filing_id<>h.id)
              OR EXISTS (SELECT FROM photo_files WHERE filing_id=h.id OR sha256=hash)
              OR EXISTS (SELECT FROM upload_photos WHERE sha256=hash) THEN 'shared or grouped'
            WHEN single_upload.filing_id IS NULL THEN 'repeat or unknown upload history'
            WHEN NOT EXISTS (SELECT FROM visible_papers WHERE id=h.id)
             AND NOT EXISTS (SELECT FROM jobs WHERE kind IN ('paper','long') AND key=p.id::text
                              AND (given_up OR tries>1 AND error IS NOT NULL)) THEN 'not yet in the library'
         END AS skip
         FROM unnest($2::text[]) AS requested(hash)
         LEFT JOIN papers p ON p.sha256=hash
         LEFT JOIN home_papers h ON h.paper_id=p.id AND h.home=$1
         LEFT JOIN (SELECT filing_id FROM upload_parts GROUP BY filing_id
                    HAVING count(*)=1 AND bool_and(already_here IS FALSE)) single_upload ON single_upload.filing_id=h.id
         ORDER BY hash",
    )
    .bind(&home.name)
    .bind(hashes)
    .fetch_all(&mut *tx)
    .await?;
    let preview = crate::files::sha256(&serde_json::to_vec(&(&home.name, &rows))?);
    let count = rows.iter().filter(|row| row.skip.is_none()).count();
    if let Some(shown) = apply {
        ensure!(count > 0 && shown == preview, "Selection changed. Preview again.");
        let today = home.today().await.map_err(|e| anyhow::anyhow!(e.1))?;
        for row in rows.into_iter().filter(|row| row.skip.is_none()) {
            let paper = Revision {
                id: row.id.unwrap().to_string(),
                revision: row.revision.unwrap(),
            };
            change(&mut tx, home, today, Arrange::Delete { paper })
                .await
                .map_err(|e| anyhow::anyhow!(e.1))?;
        }
        tx.commit().await?;
    } else {
        tx.rollback().await?;
        for row in rows {
            let id = row.id.map_or_else(|| "-".into(), |id| id.to_string());
            println!(
                "{} paper {id}: {}",
                row.hash,
                row.skip.as_deref().unwrap_or("move to Deleted")
            );
        }
    }
    Ok((count, preview))
}
