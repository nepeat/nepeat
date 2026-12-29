//! Several photos of one long page. They can come in more than one request, and are joined behind the answer: on a slow
//! line the photos alone take almost as long as the proxies wait.

use super::{
    super::{Failure, GONE, Home, INVALID, MAX_UPLOAD_BYTES, Result, UNAVAILABLE, photos},
    File, Sender, Stored, UNREADABLE, enter,
};
use crate::{
    files::{Files, sha256},
    reader::together,
};
use anyhow::{Context, ensure};
use axum::{Json, body::Bytes, http::StatusCode};
use job_queue::Queue;
use serde_json::{Value, json};
use sqlx::PgPool;

/// Joins the photos of an upload. The key is its number.
pub const JOIN: &str = "join";

/// What the form says about the long page.
#[derive(Default)]
pub(super) struct Form {
    is_long: Option<bool>,
    /// The upload to which these photos belong too.
    job: Option<String>,
    more: Option<bool>,
}

impl Form {
    pub(super) fn set(&mut self, name: &str, value: &str) -> Result<()> {
        let flag = || value.parse::<bool>().map_err(|_| INVALID);
        let is_new = match name {
            "long_page" => self.is_long.replace(flag()?).is_none(),
            "more" => self.more.replace(flag()?).is_none(),
            _ => self.job.replace(value.to_owned()).is_none(),
        };
        is_new.then_some(()).ok_or(INVALID)
    }

    pub(super) fn is_set(&self) -> bool {
        self.is_long == Some(true)
    }

    /// Keeps these photos. With the last of them the join is asked for.
    pub(super) async fn take(self, home: &Home, photos: Vec<File>, sender: &Sender) -> Result<String> {
        let more = self.more.unwrap_or(false);
        let is_program = matches!(sender, Sender::Program(..));
        if photos.is_empty() || is_program && (more || self.job.is_some()) {
            return Err(INVALID);
        }
        let contents: Vec<_> = photos.iter().map(|photo| photo.content.clone()).collect();
        // A photo that cannot become a page is refused while its sender still has it.
        tokio::task::spawn_blocking(move || photos::document(&contents, None).map(drop))
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(|_| UNREADABLE)?;
        sender.check().await?;
        let mut kept = vec![];
        for photo in photos {
            let bytes = photo.content.len() as i64;
            kept.push((photo.keep(home).await?, bytes));
        }
        let mut tx = home.pool.begin().await?;
        sender.hold(&mut tx).await?;
        let job: String = match (self.job, sender) {
            (Some(job), _) => sqlx::query_scalar(
                "SELECT job FROM uploads u WHERE job=$1 AND home=$2 AND through IS NULL
                 AND EXISTS (SELECT FROM upload_photos p WHERE p.job=u.job)
                 AND NOT EXISTS (SELECT FROM jobs j WHERE j.kind=$3 AND j.key=u.job) FOR UPDATE",
            )
            .bind(job)
            .bind(&home.name)
            .bind(JOIN)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(GONE)?,
            (None, sender) => {
                let (job, through) = match sender {
                    Sender::Program(connection, job) => (Some(job), Some(&connection.name)),
                    _ => (None, None),
                };
                sqlx::query_scalar(
                    "INSERT INTO uploads(job,home,through) VALUES(coalesce($1,gen_random_uuid()::text),$2,$3) RETURNING job",
                )
                .bind(job)
                .bind(&home.name)
                .bind(through)
                .fetch_one(&mut *tx)
                .await?
            }
        };
        for (photo, bytes) in kept {
            sqlx::query(
                "INSERT INTO upload_photos(job,number,sha256,name,media_type,bytes)
                 SELECT $1,count(*)+1,$2,$3,$4,$5 FROM upload_photos WHERE job=$1",
            )
            .bind(&job)
            .bind(photo.hash)
            .bind(photo.name)
            .bind(photo.media)
            .bind(bytes)
            .execute(&mut *tx)
            .await?;
        }
        let (count, bytes): (i64, i64) =
            sqlx::query_as("SELECT count(*),sum(bytes)::bigint FROM upload_photos WHERE job=$1")
                .bind(&job)
                .fetch_one(&mut *tx)
                .await?;
        if count > 10 || count < 2 && !more {
            return Err(INVALID);
        }
        if bytes > MAX_UPLOAD_BYTES as i64 {
            return Err(Failure(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Send at most 95 MB for one page",
            ));
        }
        if is_program {
            sqlx::query("UPDATE tickets SET bytes=$2 WHERE job=$1")
                .bind(&job)
                .bind(bytes)
                .execute(&mut *tx)
                .await?;
        }
        if !more {
            Queue::add_in(&mut tx, JOIN, &job).await?;
        }
        tx.commit().await?;
        Ok(job)
    }
}

/// The state of an upload that is no paper yet.
pub(super) async fn waits(home: &Home, job: &str) -> Result<Json<Value>> {
    let waits: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM uploads u JOIN upload_photos USING(job) WHERE u.job=$1 AND u.home=$2)",
    )
    .bind(job)
    .bind(&home.name)
    .fetch_one(&home.pool)
    .await?;
    if !waits {
        return Err(GONE);
    }
    Ok(Json(json!({"job":job,"state":"waiting","papers":[]})))
}

/// Nothing when the reader does not find it certain that the photos show one page. An error when it is not there.
async fn stitch(http: &reqwest::Client, reader: &str, photos: &[Bytes]) -> anyhow::Result<Option<Vec<u8>>> {
    let answer = http
        .post(format!("{reader}/stitch"))
        .body(together(photos))
        .send()
        .await?;
    if answer.status() == StatusCode::UNPROCESSABLE_ENTITY {
        return Ok(None);
    }
    let page = answer.error_for_status()?.bytes().await?;
    ensure!(
        page_reader::media_type(&page) == Some("image/jpeg"),
        "The reader gave no picture"
    );
    Ok(Some(page.into()))
}

/// Files the photos as one page, or as separate ones in the order they came. An error means that something is off.
pub(crate) async fn join(
    pool: &PgPool,
    files: &dyn Files,
    http: &reqwest::Client,
    reader: &str,
    job: &str,
) -> anyhow::Result<()> {
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT sha256,name,media_type FROM upload_photos WHERE job=$1 ORDER BY number")
            .bind(job)
            .fetch_all(pool)
            .await?;
    let (mut photos, mut originals) = (vec![], vec![]);
    for (hash, name, media) in rows {
        let photo = files.original(&hash).await?.context("Missing photo")?;
        let media = page_reader::media_type(&photo)
            .filter(|&found| found == media)
            .context("Wrong photo")?;
        photos.push(photo);
        originals.push(Stored { hash, name, media });
    }
    if photos.is_empty() {
        return Ok(());
    }
    let scan = stitch(http, reader, &photos).await?;
    let joined = scan.is_some();
    // The same page from other photos is another paper, so that each keeps its own.
    let identity = sha256(originals.iter().map(|o| o.hash.as_str()).collect::<String>().as_bytes());
    let (name, media, content) = match scan {
        Some(mut scan) => {
            scan.extend_from_slice(identity.as_bytes());
            ("scan.jpg", "image/jpeg", scan)
        }
        None => {
            let pdf = tokio::task::spawn_blocking(move || photos::document(&photos, Some(identity))).await??;
            ("scan.pdf", "application/pdf", pdf)
        }
    };
    let size = content.len() as i64;
    let file = Stored {
        hash: files.put(content.into()).await?,
        name: name.into(),
        media,
    };
    let mut tx = pool.begin().await?;
    let (home, through): (String, Option<String>) =
        sqlx::query_as("UPDATE uploads SET joined=$2 WHERE job=$1 RETURNING home,through")
            .bind(job)
            .bind(joined)
            .fetch_one(&mut *tx)
            .await?;
    let origin = if through.is_some() { "Assistant" } else { "Screen" };
    let filing = enter(&mut tx, &home, origin, file, size, originals, joined)
        .await
        .map_err(|failure| anyhow::anyhow!("{}", failure.1))?;
    sqlx::query("INSERT INTO upload_parts(job,position,filing_id) VALUES($1,0,$2)")
        .bind(job)
        .bind(filing)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM upload_photos WHERE job=$1")
        .bind(job)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}
