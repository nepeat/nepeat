use crate::{files::sha256, tagger::second_facts};
use anyhow::{Result, anyhow, bail, ensure};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool, types::Json};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{self, Read},
};

const POLICY: &str = "sonnet-text-v2";
const LIMIT: u64 = 32 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    amount: Value,
    date: Value,
    sender: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reading {
    id: i64,
    tagging: i64,
    revision: String,
    sha256: String,
    policy: String,
    currency: String,
    #[serde(deserialize_with = "answer")]
    answer: Value,
}

fn answer<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Value, D::Error> {
    let fields = Answer::deserialize(input)?;
    let mut checked =
        second_facts(&json!(fields).to_string()).map_err(|_| serde::de::Error::custom("invalid facts"))?;
    checked["source"] = json!("claude-code");
    checked["policy"] = json!(POLICY);
    Ok(checked)
}

fn parse(input: &str, currency: &str) -> Result<Vec<Reading>> {
    let mut ids = HashSet::new();
    let mut rows = Vec::new();
    for (n, line) in input.lines().enumerate() {
        ensure!(
            serde_json::from_str::<Value>(line).is_ok_and(|v| v["answer"].is_object()),
            "Expected reading and answer objects on line {}",
            n + 1
        );
        let row: Reading = serde_json::from_str(line).map_err(|_| anyhow!("Invalid reading on line {}", n + 1))?;
        ensure!(
            row.id > 0
                && row.tagging > 0
                && !row.revision.trim().is_empty()
                && row.sha256.len() == 64
                && row
                    .sha256
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
            "Invalid identifiers or digest on line {}",
            n + 1
        );
        ensure!(
            row.policy == POLICY && row.currency == currency,
            "Wrong policy or home currency for paper {}",
            row.id
        );
        ensure!(ids.insert(row.id), "Duplicate paper {}", row.id);
        rows.push(row);
    }
    ensure!(!rows.is_empty(), "No readings");
    Ok(rows)
}

#[derive(Default)]
pub(in crate::records) struct Report {
    pub ready: Vec<i64>,
    pub existing: Vec<i64>,
    pub stale: Vec<i64>,
    pub token: String,
}

async fn current(
    db: &mut PgConnection,
    home: &str,
    rows: &[Reading],
    apply: bool,
) -> sqlx::Result<HashMap<i64, (String, bool)>> {
    let ids: Vec<_> = rows.iter().map(|r| r.id).collect();
    let locked: Option<Vec<i64>> = if apply {
        Some(
            sqlx::query_scalar(
                "WITH locked AS (
                SELECT a.filing_id FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
                WHERE h.home=$1 AND a.filing_id=ANY($2) ORDER BY a.filing_id FOR SHARE OF a SKIP LOCKED
             )
             SELECT h.id FROM home_papers h LEFT JOIN arranged_tagging a ON a.filing_id=h.id
             WHERE h.home=$1 AND h.id=ANY($2) AND (a.filing_id IS NULL OR h.id IN (SELECT filing_id FROM locked))
             ORDER BY h.id FOR NO KEY UPDATE OF h SKIP LOCKED",
            )
            .bind(home)
            .bind(&ids)
            .fetch_all(&mut *db)
            .await?,
        )
    } else {
        None
    };
    let tags: Vec<_> = rows.iter().map(|r| r.tagging).collect();
    let found: Vec<(i64, String, bool)> = sqlx::query_as(
        "SELECT h.id,h.revision,s.filing_id IS NOT NULL
         FROM unnest($2::bigint[],$3::bigint[]) AS input(id,tagging)
         JOIN home_papers h ON h.id=input.id
         LEFT JOIN second_readings s ON s.filing_id=h.id AND s.tagging_id=input.tagging
         WHERE h.home=$1 AND h.state='active' AND ($4::bigint[] IS NULL OR h.id=ANY($4))
           AND NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=h.id AND r.changes IS NOT NULL)",
    )
    .bind(home)
    .bind(ids)
    .bind(tags)
    .bind(locked)
    .fetch_all(db)
    .await?;
    Ok(found
        .into_iter()
        .map(|(id, revision, exists)| (id, (revision, exists)))
        .collect())
}

pub(in crate::records) async fn process(
    pool: &PgPool,
    home: &str,
    currency: &str,
    input: &str,
    apply: Option<&str>,
) -> Result<Report> {
    let rows = parse(input, currency)?;
    let file = sha256(input.as_bytes());
    let token = |mask: &[u8]| {
        let approved = BASE64_URL_SAFE_NO_PAD.encode(mask);
        let binding = json!([
            "second-import",
            home,
            currency,
            POLICY,
            claude_budget::MODEL,
            file,
            approved
        ]);
        format!("{}.{approved}", sha256(binding.to_string().as_bytes()))
    };
    let mut mask = vec![0_u8; rows.len().div_ceil(8)];
    if let Some(given) = apply {
        let approved = given
            .split_once('.')
            .and_then(|(_, s)| BASE64_URL_SAFE_NO_PAD.decode(s).ok());
        mask = approved
            .filter(|m| m.len() == mask.len() && token(m) == given)
            .ok_or_else(|| anyhow!("The preview does not match. Preview again."))?;
    }
    let mut report = Report::default();
    let mut index = 0;
    for batch in rows.chunks(100) {
        let mut tx = pool.begin().await?;
        let current = current(&mut tx, home, batch, apply.is_some()).await?;
        for row in batch {
            let byte = &mut mask[index / 8];
            let bit = 1 << (index % 8);
            index += 1;
            let id = row.id;
            let Some((revision, exists)) = current.get(&id) else {
                report.stale.push(id);
                continue;
            };
            if *exists {
                report.existing.push(id);
                continue;
            }
            if (apply.is_some() && *byte & bit == 0)
                || revision != &row.revision
                || super::text(&mut *tx, home, id, row.tagging)
                    .await?
                    .is_none_or(|body| sha256(body.as_bytes()) != row.sha256)
            {
                report.stale.push(id);
                continue;
            }
            if apply.is_some() {
                let result = sqlx::query(
                    "INSERT INTO second_readings(filing_id,tagging_id,request_id,answer,due_at)
                     VALUES($1,$2,gen_random_uuid()::text,$3,NULL) ON CONFLICT DO NOTHING",
                )
                .bind(id)
                .bind(row.tagging)
                .bind(Json(&row.answer))
                .execute(&mut *tx)
                .await?;
                if result.rows_affected() == 0 {
                    report.existing.push(id);
                    continue;
                }
            }
            *byte |= bit;
            report.ready.push(id);
        }
        tx.commit().await?;
    }
    report.token = token(&mask);
    Ok(report)
}

pub(super) async fn run(args: &[&str]) -> Result<()> {
    let (path, apply) = match args {
        [file] => (*file, None),
        [file, "--apply", token] => (*file, Some(*token)),
        _ => bail!("Use papers again second import FILE [--apply TOKEN]"),
    };
    let source: Box<dyn Read> = match path {
        "-" => Box::new(io::stdin().lock()),
        _ => Box::new(File::open(path).map_err(|_| anyhow!("Cannot open readings"))?),
    };
    let mut input = String::new();
    source
        .take(LIMIT + 1)
        .read_to_string(&mut input)
        .map_err(|_| anyhow!("Cannot read UTF-8 readings"))?;
    ensure!(input.len() as u64 <= LIMIT, "Readings exceed 32 MiB");
    let currency = crate::home_currency().map_err(|_| anyhow!("Invalid home currency"))?;
    let pool = PgPool::connect(&crate::setting("DATABASE_URL")?)
        .await
        .map_err(|_| anyhow!("Cannot connect to the records database"))?;
    let report = process(&pool, &crate::home_name(), &currency, &input, apply)
        .await
        .map_err(|error| {
            if error.is::<sqlx::Error>() {
                anyhow!("Database error. Preview again; earlier batches may have been saved.")
            } else {
                error
            }
        })?;
    let action = if apply.is_some() { "imported" } else { "eligible" };
    for (label, ids) in [
        (action, &report.ready),
        ("already present", &report.existing),
        ("stale or ineligible", &report.stale),
    ] {
        println!("{} {label}: {ids:?}", ids.len());
    }
    if apply.is_none() && !report.ready.is_empty() {
        println!("Repeat with --apply {}", report.token);
    }
    Ok(())
}
