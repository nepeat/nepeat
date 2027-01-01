use super::{Shared, setting};
use crate::wire::Tagged;
use anyhow::{Result, bail, ensure};
use claude_budget::MODEL;
use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool, types::Json};
use std::{collections::HashSet, time::Duration};

pub(super) mod import;

pub(super) fn automatic(tagged: &Tagged) -> bool {
    std::env::var("PAPERS_SECOND_READING").as_deref() == Ok("1") && !tagged.retry && tagged.by.name == MODEL
}

pub(super) async fn enqueue(db: &mut PgConnection, filing: i64, tagging: i64) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO second_readings(filing_id,tagging_id,request_id,due_at)
         SELECT h.id,$2,gen_random_uuid()::text,now() FROM home_papers h WHERE h.id=$1 AND h.home=$3 AND h.state='active'
         AND NOT EXISTS (SELECT FROM readings r JOIN taggings t ON t.reading_id=r.id
                         WHERE r.paper_id=h.paper_id AND NOT t.retry AND t.id<>$2)
         ON CONFLICT DO NOTHING",
    )
    .bind(filing)
    .bind(tagging)
    .bind(crate::home_name())
    .execute(db)
    .await?;
    Ok(())
}

async fn candidates(pool: &PgPool, home: &str, unsure: bool) -> sqlx::Result<Vec<(i64, i64)>> {
    let mut papers: Vec<(i64, i64)> = sqlx::query_as(include_str!("second.sql"))
        .bind(home)
        .bind(None::<i64>)
        .bind(MODEL)
        .fetch_all(pool)
        .await?;
    if unsure {
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT filing_id FROM effective_fields
             WHERE field IN ('amount','date','sender') AND NOT corrected AND (sure<$1 OR state='missing')",
        )
        .bind(crate::wire::SURE)
        .fetch_all(pool)
        .await?;
        let ids: HashSet<_> = ids.into_iter().collect();
        papers.retain(|(id, _)| ids.contains(id));
    }
    Ok(papers)
}

pub(super) async fn plan(pool: &PgPool, home: &str, unsure: bool, apply: Option<&str>) -> Result<(usize, String)> {
    let papers = candidates(pool, home, unsure).await?;
    let token = crate::files::sha256(&serde_json::to_vec(&(home, unsure, &papers))?);
    let mut count = papers.len();
    if let Some(given) = apply {
        ensure!(given == token, "The list changed. Preview again.");
        count = 0;
        for batch in papers.chunks(100) {
            let (ids, tags): (Vec<_>, Vec<_>) = batch.iter().copied().unzip();
            let result = sqlx::query(
                "INSERT INTO second_readings(filing_id,tagging_id,request_id,due_at)
                 SELECT ids.*,gen_random_uuid()::text,now() FROM unnest($1::bigint[],$2::bigint[]) ids ON CONFLICT DO NOTHING",
            )
            .bind(ids)
            .bind(tags)
            .execute(pool)
            .await?;
            count += result.rows_affected() as usize;
        }
    }
    Ok((count, token))
}

pub(crate) async fn again(args: &[&str]) -> Result<()> {
    if let ["import", rest @ ..] = args {
        return import::run(rest).await;
    }
    let unsure = args.starts_with(&["--unsure"]);
    let apply = match &args[usize::from(unsure)..] {
        [] => None,
        ["--apply", token] => Some(*token),
        _ => bail!("Use papers again second [--unsure] [--apply PREVIEW]"),
    };
    let pool = PgPool::connect(&setting("DATABASE_URL")?).await?;
    let (count, token) = plan(&pool, &crate::home_name(), unsure, apply).await?;
    let estimate = count as f64 * if unsure { 0.0032 } else { 0.0035 };
    let action = if apply.is_some() { "queued" } else { "eligible" };
    println!("{count} papers {action} for Sonnet, about ${estimate:.2} at typical usage, subject to the monthly limit");
    if apply.is_none() && count > 0 {
        let scope = if unsure { " --unsure" } else { "" };
        println!("To queue these readings: papers again second{scope} --apply {token}");
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Job {
    filing_id: i64,
    tagging_id: i64,
    request_id: String,
}

async fn claim(pool: &PgPool, home: &str) -> sqlx::Result<Option<Job>> {
    sqlx::query_as(
        "UPDATE second_readings SET due_at=now()+interval '5 minutes'
         WHERE (filing_id,tagging_id)=(
            SELECT filing_id,tagging_id FROM second_readings WHERE due_at<=now()
            AND EXISTS (SELECT FROM home_papers WHERE id=filing_id AND home=$1 AND state='active')
            AND NOT EXISTS (SELECT FROM jobs WHERE NOT given_up AND due_at<=now()
                            AND kind IN ('paper','arranged','long','join','letter'))
            ORDER BY due_at LIMIT 1 FOR UPDATE SKIP LOCKED
         ) RETURNING filing_id,tagging_id,request_id",
    )
    .bind(home)
    .fetch_optional(pool)
    .await
}

async fn text(db: impl sqlx::PgExecutor<'_>, home: &str, filing: i64, tagging: i64) -> sqlx::Result<Option<String>> {
    let row: Option<(i64, i64, String)> = sqlx::query_as(include_str!("second.sql"))
        .bind(home)
        .bind(filing)
        .bind(MODEL)
        .persistent(false)
        .fetch_optional(db)
        .await?;
    Ok(row.filter(|(_, tag, _)| *tag == tagging).map(|(_, _, text)| text))
}

pub(super) async fn work(records: &Shared) -> Result<Duration> {
    let pool = records.store.pool();
    let Some(job) = claim(&pool, &records.home).await? else {
        return Ok(Duration::from_secs(5));
    };
    let mut answer = None;
    if let Some(text) = text(&pool, &records.home, job.filing_id, job.tagging_id).await? {
        let response = records
            .http
            .post(format!("{}/second", records.tagger))
            .timeout(Duration::from_secs(200))
            .json(&json!({"text":text,"home_currency":records.home_currency,"request_id":job.request_id}))
            .send()
            .await?;
        match response.status() {
            StatusCode::OK => answer = Some(Json(response.json::<Value>().await?)),
            StatusCode::NO_CONTENT => {}
            StatusCode::PAYMENT_REQUIRED => return Ok(Duration::from_secs(1800)),
            _ => return Ok(Duration::from_secs(60)),
        }
    }
    sqlx::query(
        "UPDATE second_readings SET due_at=NULL,answer=$3 WHERE filing_id=$1 AND tagging_id=$2
         AND ($3::jsonb IS NOT NULL OR EXISTS (SELECT FROM home_papers WHERE id=$1 AND state='active'))",
    )
    .bind(job.filing_id)
    .bind(job.tagging_id)
    .bind(answer)
    .execute(&pool)
    .await?;
    Ok(Duration::from_secs(1))
}

pub(super) async fn run(records: Shared) {
    loop {
        let delay = work(&records).await.unwrap_or_else(|_| {
            eprintln!("second reading interrupted; will resume later");
            Duration::from_secs(60)
        });
        tokio::time::sleep(delay).await;
    }
}
