use crate::{
    files::{self, Files},
    setting,
};
use anyhow::{Result, ensure};
use axum::body::Bytes;
use chrono::Utc;
use serde_json::json;
use sqlx::{FromRow, PgConnection, PgPool};
use std::{collections::BTreeSet, time::Duration};
use tokio::{sync::Mutex, time::sleep};

pub(crate) mod requested;
#[cfg(test)]
mod tests;

const LIMIT: usize = 25;
const FILE_LIMIT: usize = 100;

pub fn enabled() -> bool {
    std::env::var("PAPERS_PURGE").as_deref() == Ok("1")
}

#[derive(FromRow)]
struct Filing {
    id: i64,
    title: String,
    source: bool,
    files: Vec<String>,
    unreferenced: Vec<String>,
}

async fn plan(db: &mut PgConnection) -> Result<Vec<Filing>> {
    selected(db, None).await
}

async fn selected(db: &mut PgConnection, ids: Option<&[i64]>) -> Result<Vec<Filing>> {
    Ok(sqlx::query_as(include_str!("retention/plan.sql"))
        .bind(ids)
        .fetch_all(db)
        .await?)
}

fn unreferenced(rows: &[Filing]) -> BTreeSet<&String> {
    rows.iter().flat_map(|r| &r.unreferenced).collect()
}

pub async fn preview() -> Result<()> {
    let pool = PgPool::connect(&setting("DATABASE_URL")?).await?;
    let store = files::storage()?;
    let mut tx = pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;
    let rows = plan(&mut tx).await?;
    let removing = unreferenced(&rows);
    let all: BTreeSet<_> = rows.iter().flat_map(|r| &r.files).collect();
    let mut bytes = 0;
    for hash in &removing {
        let generation = sqlx::query_scalar("SELECT generation FROM original_paths WHERE sha256=$1")
            .bind(hash)
            .fetch_optional(&mut *tx)
            .await?;
        bytes += store.size(&files::key(hash, generation.unwrap_or(0))).await?;
    }
    let waiting: i64 = sqlx::query_scalar("SELECT count(*) FROM retired_originals")
        .fetch_one(&mut *tx)
        .await?;
    tx.rollback().await?;
    println!(
        "{}",
        json!({"asOf":Utc::now(),"filings":rows.len(),"files":removing.len(),"bytes":bytes,
        "keptShared":all.len()-removing.len(),"previouslyRetired":waiting,
        "overLimit":rows.len()>LIMIT || removing.len()+waiting as usize>FILE_LIMIT})
    );
    for row in &rows {
        println!(
            "{}",
            json!({"number":row.id,"title":row.title,"superseded":row.source,
            "files":row.unreferenced.len(),"keptShared":row.files.len()-row.unreferenced.len()})
        );
    }
    Ok(())
}

async fn lock(db: &mut PgConnection) -> Result<()> {
    sqlx::query("SET LOCAL lock_timeout='5s'").execute(&mut *db).await?;
    sqlx::query("SELECT pg_advisory_xact_lock(445,30)")
        .execute(&mut *db)
        .await?;
    lock_references(db).await
}

async fn lock_references(db: &mut PgConnection) -> Result<()> {
    sqlx::query(
        "LOCK TABLE papers,home_papers,paper_pages,photo_files,upload_photos,receipt_versions,original_paths
                 IN SHARE ROW EXCLUSIVE MODE",
    )
    .execute(db)
    .await?;
    Ok(())
}

async fn referenced(db: &mut PgConnection, hash: &str, generation: i64) -> Result<bool> {
    Ok(sqlx::query_scalar(
        "SELECT coalesce((SELECT generation FROM original_paths WHERE sha256=$1),0)=$2 AND
            (EXISTS (SELECT FROM papers WHERE sha256=$1)
             OR EXISTS (SELECT FROM photo_files WHERE sha256=$1)
             OR EXISTS (SELECT FROM upload_photos WHERE sha256=$1))",
    )
    .bind(hash)
    .bind(generation)
    .fetch_one(db)
    .await?)
}

pub(crate) async fn retire(db: &mut PgConnection) -> Result<Vec<(i64, i64)>> {
    lock(db).await?;
    let rows = plan(db).await?;
    let files = unreferenced(&rows);
    let pending: i64 = sqlx::query_scalar("SELECT count(*) FROM retired_originals")
        .fetch_one(&mut *db)
        .await?;
    ensure!(
        rows.len() <= LIMIT && files.len() + pending as usize <= FILE_LIMIT,
        "Stopped before removal: {} filings (limit {LIMIT}), {} files and {pending} pending (limit {FILE_LIMIT})",
        rows.len(),
        files.len()
    );
    remove(db, &rows, None).await
}

#[derive(Debug)]
struct Busy;

impl std::fmt::Display for Busy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("A paper is still being processed")
    }
}

async fn remove(db: &mut PgConnection, rows: &[Filing], requested_by: Option<&str>) -> Result<Vec<(i64, i64)>> {
    if rows.is_empty() {
        return Ok(vec![]);
    }
    sqlx::query("LOCK TABLE jobs IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *db)
        .await?;
    let ids: Vec<_> = rows.iter().map(|r| r.id).collect();
    sqlx::query(
        "CREATE TEMP TABLE removing ON COMMIT DROP AS SELECT id,home,paper_id FROM home_papers WHERE id=ANY($1)",
    )
    .bind(&ids)
    .execute(&mut *db)
    .await?;
    let busy: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM jobs WHERE taken_until>now() AND
        ((kind IN ('paper','long') AND key IN (SELECT paper_id::text FROM removing))
        OR (kind='arranged' AND key IN (SELECT id::text FROM removing))))",
    )
    .fetch_one(&mut *db)
    .await?;
    ensure!(!busy, Busy);
    sqlx::raw_sql(include_str!("retention/remove.sql"))
        .execute(&mut *db)
        .await?;
    let hashes: Vec<_> = unreferenced(rows).into_iter().collect();
    let retired: i64 = sqlx::query_scalar(
        "WITH paths AS (
            DELETE FROM original_paths WHERE sha256=ANY($1) RETURNING sha256,generation
         ), retired AS (
            INSERT INTO retired_originals(sha256,generation)
            SELECT sha256,coalesce(generation,0) FROM unnest($1::text[]) h(sha256) LEFT JOIN paths USING(sha256)
            WHERE NOT EXISTS (SELECT FROM papers WHERE sha256=h.sha256)
              AND NOT EXISTS (SELECT FROM photo_files WHERE sha256=h.sha256)
              AND NOT EXISTS (SELECT FROM upload_photos WHERE sha256=h.sha256)
            RETURNING sha256,generation
         ), queued AS (
            INSERT INTO jobs(kind,key) SELECT 'unlink',jsonb_build_array($2::text,sha256,generation)::text
            FROM retired WHERE $2 IS NOT NULL
         ) SELECT count(*) FROM retired",
    )
    .bind(&hashes)
    .bind(requested_by)
    .fetch_one(&mut *db)
    .await?;
    ensure!(retired as usize == hashes.len(), "Original still in use");
    let counts: Vec<_> = rows.iter().map(|r| r.unreferenced.len() as i64).collect();
    Ok(sqlx::query_as(
        "INSERT INTO purged_papers(filing_id,removed_on,files)
        SELECT id,(now() AT TIME ZONE 'UTC')::date,n FROM unnest($1::bigint[],$2::bigint[]) AS t(id,n)
        RETURNING filing_id,files",
    )
    .bind(ids)
    .bind(counts)
    .fetch_all(db)
    .await?)
}

async fn unlink(db: &mut PgConnection, store: &dyn Files) -> Result<bool> {
    let Some((hash, generation)): Option<(String, i64)> = sqlx::query_as(
        "SELECT sha256,generation FROM retired_originals ORDER BY sha256,generation LIMIT 1 FOR UPDATE SKIP LOCKED",
    )
    .fetch_optional(&mut *db)
    .await?
    else {
        return Ok(false);
    };
    unlink_retired(db, store, &hash, generation).await?;
    Ok(true)
}

async fn unlink_retired(db: &mut PgConnection, store: &dyn Files, hash: &str, generation: i64) -> Result<()> {
    ensure!(
        !referenced(db, hash, generation).await?,
        "Retired file has a live reference"
    );
    store.unlink(&files::key(hash, generation)).await?;
    sqlx::query("DELETE FROM retired_originals WHERE sha256=$1 AND generation=$2")
        .bind(hash)
        .bind(generation)
        .execute(db)
        .await?;
    Ok(())
}

async fn commit_removals(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await?;
    let removed = retire(&mut tx).await?;
    tx.commit().await?;
    for (id, count) in removed {
        println!("Removed paper {id} on {}: {count} files", Utc::now().date_naive());
    }
    Ok(())
}

async fn drain(pool: &PgPool, store: &dyn Files) -> Result<()> {
    for _ in 0..FILE_LIMIT {
        let mut tx = pool.begin().await?;
        let more = unlink(&mut tx, store).await?;
        tx.commit().await?;
        if !more {
            break;
        }
    }
    Ok(())
}

async fn purge(pool: &PgPool, store: &dyn Files) -> Result<()> {
    let removals = commit_removals(pool).await;
    let unlinks = drain(pool, store).await;
    removals.and(unlinks)
}

pub async fn clear_after_purge(pool: PgPool) {
    let mut last = 0;
    loop {
        if let Ok(count) = sqlx::query_scalar::<_, i64>("SELECT count(*) FROM purged_papers")
            .fetch_one(&pool)
            .await
            && count != last
        {
            files::clear_pictures().await;
            last = count;
        }
        sleep(Duration::from_secs(60)).await;
    }
}

pub async fn run(pool: PgPool, file: &Mutex<Option<(i64, Bytes)>>) {
    loop {
        let now = Utc::now();
        let today = now.date_naive().and_hms_opt(1, 15, 0).unwrap().and_utc();
        let next = if today > now {
            today
        } else {
            today + chrono::Duration::days(1)
        };
        sleep((next - now).to_std().unwrap()).await;
        let result = match files::storage() {
            Ok(store) => purge(&pool, store.as_ref()).await,
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            if error.is::<sqlx::Error>() || error.is::<object_store::Error>() {
                eprintln!("Retention stopped: database or file store error");
            } else {
                eprintln!("Retention stopped: {error}");
            }
        }
        file.lock().await.take();
        files::clear_pictures().await;
    }
}
