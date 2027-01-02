//! The photos of one paper, in one request or in several. The paper is made of them behind the answer: on a slow line the
//! photos alone take almost as long as the proxies wait.

use super::{
    super::{Failure, GONE, Home, INVALID, MAX_UPLOAD_BYTES, Result, UNAVAILABLE, photos},
    File, Sender, Stored, enter, note_email, photo_error, wait_with,
};
use crate::{
    files::{Files, sha256},
    reader::together,
    records::Trouble,
};
use axum::{Json, body::Bytes, http::StatusCode};
use chrono::NaiveDate;
use job_queue::Queue;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};

/// Makes one long page of the photos of an upload. The key is its number.
pub const JOIN: &str = "join";
/// Makes a letter of them, with a page for each.
pub const LETTER: &str = "letter";

async fn check(contents: Vec<Bytes>, long: bool) -> Result<()> {
    let identity = long.then(|| "0".repeat(64));
    crate::files::blocking(move || photos::document(&contents, identity).map(drop))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(photo_error)
}

async fn original(files: &dyn Files, hash: &str) -> std::result::Result<Bytes, Trouble> {
    files
        .original(hash)
        .await
        .map_err(|error| {
            if error
                .downcast_ref::<std::io::Error>()
                .is_some_and(|e| e.kind() == std::io::ErrorKind::InvalidData)
            {
                Trouble::Rejected("Damaged photo".into())
            } else {
                Trouble::Outage(format!("the file store: {error:#}"))
            }
        })?
        .ok_or_else(|| Trouble::Rejected("Missing photo".into()))
}

/// What the form says about the photos.
#[derive(Default)]
pub(super) struct Form {
    is_long: Option<bool>,
    /// The upload to which these photos belong too.
    job: Option<String>,
    more: Option<bool>,
    /// Which of the upload's photos the first one here is, counted from 1.
    first: Option<i32>,
}

impl Form {
    pub(super) fn set(&mut self, name: &str, value: &str) -> Result<()> {
        let flag = || value.parse::<bool>().map_err(|_| INVALID);
        let is_new = match name {
            "long_page" => self.is_long.replace(flag()?).is_none(),
            "more" => self.more.replace(flag()?).is_none(),
            "first" => self.first.replace(value.parse().map_err(|_| INVALID)?).is_none(),
            _ => self.job.replace(value.to_owned()).is_none(),
        };
        is_new.then_some(()).ok_or(INVALID)
    }

    pub(super) fn is_set(&self) -> bool {
        self.is_long == Some(true) || self.job.is_some() || self.more.is_some()
    }

    /// Keeps these photos. With the last of them the paper is asked for. The same ones may come again, and an upload that
    /// is complete already stays as it is, because the answer can have been lost.
    pub(super) async fn take(
        self,
        home: &Home,
        photos: Vec<File>,
        sender: &Sender,
        emailed: Option<NaiveDate>,
    ) -> Result<String> {
        let more = self.more.unwrap_or(false);
        let kind = if self.is_long == Some(true) { JOIN } else { LETTER };
        let first = self.first.unwrap_or(1);
        let is_program = matches!(sender, Sender::Program(..));
        if photos.is_empty() || first < 1 || is_program && (more || self.job.is_some()) {
            return Err(INVALID);
        }
        sender.check().await?;
        let mut tx = home.pool.begin().await?;
        let job: String = match (self.job, sender) {
            (Some(job), _) => {
                sqlx::query("SELECT FROM uploads WHERE job=$1 AND home=$2 AND through IS NULL FOR UPDATE")
                    .bind(&job)
                    .bind(&home.name)
                    .fetch_optional(&mut *tx)
                    .await?
                    .ok_or(GONE)?;
                let is_complete: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT FROM jobs WHERE kind IN ($2,$3) AND key=$1)
                        OR EXISTS (SELECT FROM upload_parts WHERE job=$1)",
                )
                .bind(&job)
                .bind(JOIN)
                .bind(LETTER)
                .fetch_one(&mut *tx)
                .await?;
                if is_complete {
                    sender.hold(&mut tx).await?;
                    return Ok(job);
                }
                job
            }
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
        wait_with(&mut tx, &job, emailed).await?;
        let earlier: Vec<(i32, String, i64)> =
            sqlx::query_as("SELECT number,sha256,bytes FROM upload_photos WHERE job=$1 ORDER BY number")
                .bind(&job)
                .fetch_all(&mut *tx)
                .await?;
        let from = first as usize - 1;
        let end = from + photos.len();
        let count = earlier.len().max(end);
        if count > super::MAX_PHOTOS {
            return Err(super::TOO_MANY_PHOTOS);
        }
        if from > earlier.len()
            || kind == JOIN && count > 10
            || count < 2 && !more
            || earlier.iter().zip(1..).any(|((number, _, _), n)| *number != n)
        {
            return Err(INVALID);
        }
        let bytes = photos.iter().map(|photo| photo.content.len() as i64).sum::<i64>()
            + earlier
                .iter()
                .enumerate()
                .filter(|(i, _)| !(from..end).contains(i))
                .map(|(_, (_, _, bytes))| bytes)
                .sum::<i64>();
        if bytes > MAX_UPLOAD_BYTES as i64 {
            return Err(Failure(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Send at most 95 MB for one paper",
            ));
        }
        let mut contents = vec![];
        for index in 0..count {
            if (from..end).contains(&index) {
                contents.push(photos[index - from].content.clone());
            } else if !more {
                contents.push(
                    original(home.files.as_ref(), &earlier[index].1)
                        .await
                        .map_err(|error| match error {
                            Trouble::Outage(_) | Trouble::Failed(_) => UNAVAILABLE,
                            Trouble::Rejected(_) => Failure(
                                StatusCode::UNPROCESSABLE_ENTITY,
                                "An earlier photo is missing or damaged. Try again.",
                            ),
                        })?,
                );
            }
        }
        check(contents, kind == JOIN).await?;
        File::reserve(&mut tx, photos.iter().collect()).await?;
        for (number, photo) in (first..).zip(photos) {
            let bytes = photo.content.len() as i64;
            let photo = photo.keep(home, &mut tx).await?;
            sqlx::query(
                "INSERT INTO upload_photos(job,number,sha256,name,media_type,bytes) VALUES($1,$2,$3,$4,$5,$6)
                 ON CONFLICT(job,number) DO UPDATE SET sha256=excluded.sha256,name=excluded.name,
                     media_type=excluded.media_type,bytes=excluded.bytes",
            )
            .bind(&job)
            .bind(number)
            .bind(photo.hash)
            .bind(photo.name)
            .bind(photo.media)
            .bind(bytes)
            .execute(&mut *tx)
            .await?;
        }
        sender.hold(&mut tx).await?;
        if is_program {
            sqlx::query("UPDATE tickets SET bytes=$2 WHERE job=$1")
                .bind(&job)
                .bind(bytes)
                .execute(&mut *tx)
                .await?;
        }
        if !more {
            Queue::add_in(&mut tx, kind, &job).await?;
            if !is_program {
                Queue::prioritize_in(&mut tx, kind, &job).await?;
            }
        }
        tx.commit().await?;
        Ok(job)
    }
}

/// The state of an upload that is no paper yet.
pub(super) async fn waits(home: &Home, job: &str) -> Result<Json<Value>> {
    let failed: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM jobs WHERE key=u.job AND kind IN ('join','letter') AND given_up)
         FROM uploads u WHERE u.job=$1 AND u.home=$2 AND (EXISTS (SELECT FROM upload_photos WHERE job=u.job)
             OR EXISTS (SELECT FROM upload_parts WHERE job=u.job))",
    )
    .bind(job)
    .bind(&home.name)
    .fetch_optional(&home.pool)
    .await?
    .ok_or(GONE)?;
    if failed {
        return Ok(Json(json!({"job":job,"state":"failed","papers":[],
            "error":"Could not assemble the photos. Try again or split the letter."})));
    }
    Ok(Json(json!({"job":job,"state":"waiting","papers":[]})))
}

/// Nothing when the reader does not find it certain that the photos show one page. An error when it is not there.
async fn stitch(
    http: &reqwest::Client,
    reader: &str,
    photos: &[Bytes],
) -> std::result::Result<Option<Vec<u8>>, Trouble> {
    let refused = |error: reqwest::Error| {
        let off = error.is_connect()
            || matches!(
                error.status(),
                Some(StatusCode::SERVICE_UNAVAILABLE | StatusCode::TOO_MANY_REQUESTS)
            );
        let message = format!("joining photos: {}", error.without_url());
        if off {
            Trouble::Outage(message)
        } else {
            Trouble::Failed(message)
        }
    };
    let answer = http
        .post(format!("{reader}/stitch"))
        .body(together(photos))
        .send()
        .await
        .map_err(refused)?;
    if answer.status() == StatusCode::UNPROCESSABLE_ENTITY {
        return Ok(None);
    }
    let page = answer
        .error_for_status()
        .map_err(refused)?
        .bytes()
        .await
        .map_err(refused)?;
    if page_reader::media_type(&page) != Some("image/jpeg") {
        return Err(Trouble::Failed("The reader gave no picture".into()));
    }
    Ok(Some(page.into()))
}

/// Files the photos as one page if a reader joins them, and otherwise with a page for each in their order. An error means
/// that something is off.
pub(crate) async fn make(
    pool: &PgPool,
    files: &dyn Files,
    reader: Option<(&reqwest::Client, &str)>,
    job: &str,
) -> std::result::Result<(), Trouble> {
    let rows: Vec<(String, String, String)> =
        sqlx::query_as("SELECT sha256,name,media_type FROM upload_photos WHERE job=$1 ORDER BY number")
            .bind(job)
            .fetch_all(pool)
            .await?;
    let (mut photos, mut originals) = (vec![], vec![]);
    for (hash, name, media) in rows {
        let photo = original(files, &hash).await?;
        let media = page_reader::media_type(&photo)
            .filter(|&found| found == media)
            .ok_or_else(|| Trouble::Rejected("Wrong photo".into()))?;
        photos.push(photo);
        originals.push(Stored { hash, name, media });
    }
    if photos.is_empty() {
        return Ok(());
    }
    let scan = match reader {
        Some((http, url)) => stitch(http, url, &photos).await?,
        None => None,
    };
    let joined = scan.is_some();
    // The same long page from other photos is another paper, so that each keeps its own. A letter has them all in it.
    let identity = sha256(originals.iter().map(|o| o.hash.as_str()).collect::<String>().as_bytes());
    let (name, media, content) = match scan {
        Some(mut scan) => {
            scan.extend_from_slice(identity.as_bytes());
            ("scan.jpg", "image/jpeg", scan)
        }
        None => {
            let pdf = {
                let identity = reader.is_some().then_some(identity);
                tokio::task::spawn_blocking(move || photos::document(&photos, identity))
                    .await
                    .map_err(|_| Trouble::Failed("Assembling the photos broke off".into()))?
                    .map_err(|error| Trouble::Rejected(format!("making a PDF of photos: {error:#}")))?
            };
            ("scan.pdf", "application/pdf", pdf)
        }
    };
    let size = content.len() as i64;
    let mut tx = pool.begin().await?;
    let file = Stored {
        hash: files
            .put_in(&mut tx, content.into())
            .await
            .map_err(|error| Trouble::Outage(format!("the file store: {error:#}")))?,
        name: name.into(),
        media,
    };
    let (home, through, emailed): (String, Option<String>, Option<NaiveDate>) =
        sqlx::query_as("UPDATE uploads SET joined=$2 WHERE job=$1 RETURNING home,through,(SELECT day FROM upload_emails e WHERE e.job=$1)")
            .bind(job)
            .bind(reader.is_some().then_some(joined))
            .fetch_one(&mut *tx)
            .await?;
    let origin = if through.is_some() { "Assistant" } else { "Screen" };
    let (filing, already) = enter(&mut tx, &home, origin, file, size, originals, joined)
        .await
        .map_err(|failure| {
            if failure.0.is_server_error() {
                Trouble::Outage(failure.1.into())
            } else {
                Trouble::Failed(failure.1.into())
            }
        })?;
    note_email(&mut tx, filing, emailed).await?;
    sqlx::query("INSERT INTO upload_parts(job,position,filing_id,already_here) VALUES($1,0,$2,$3)")
        .bind(job)
        .bind(filing)
        .bind(already)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM upload_photos WHERE job=$1")
        .bind(job)
        .execute(&mut *tx)
        .await?;
    if through.is_none() {
        resolve(&mut tx, &home, job).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(super) async fn resolve(db: &mut PgConnection, home: &str, job: &str) -> sqlx::Result<()> {
    let found: Vec<(i64, Option<NaiveDate>)> = sqlx::query_as(
        "WITH stopped AS (
            SELECT u.job,j.kind FROM jobs j JOIN uploads u ON u.job=j.key
            WHERE u.home=$1 AND u.through IS NULL AND j.kind IN ('letter','join')
              AND j.given_up AND j.taken_until IS NULL AND NOT EXISTS (SELECT FROM upload_parts WHERE job=u.job)
            ORDER BY u.job FOR UPDATE OF j
         ), matched AS (
            SELECT s.job,s.kind,f.number,saved.id,saved.fresh FROM stopped s JOIN upload_photos f USING(job)
            LEFT JOIN LATERAL (
                SELECT h.id,EXISTS (SELECT FROM upload_parts WHERE job=$2 AND filing_id=h.id) AS fresh
                FROM home_papers h JOIN papers p ON p.id=h.paper_id
                WHERE h.home=$1 AND h.state='active' AND (p.sha256=f.sha256 OR EXISTS (
                    SELECT FROM photo_files WHERE filing_id=h.id AND sha256=f.sha256))
                ORDER BY fresh DESC,h.id LIMIT 1
            ) saved ON true
         ), covered AS (
            SELECT job,kind FROM matched GROUP BY job,kind HAVING bool_and(id IS NOT NULL) AND bool_or(fresh)
         ), done AS (
            DELETE FROM jobs j USING covered c WHERE j.kind=c.kind AND j.key=c.job AND j.given_up AND j.taken_until IS NULL
            RETURNING j.key AS job
         )
         INSERT INTO upload_parts(job,position,filing_id)
         SELECT job,min(number)-1,id FROM matched JOIN done USING(job) GROUP BY job,id
         RETURNING filing_id,(SELECT day FROM upload_emails e WHERE e.job=upload_parts.job)",
    )
    .bind(home)
    .bind(job)
    .fetch_all(&mut *db)
    .await?;
    for (filing, day) in found {
        note_email(db, filing, day).await?;
    }
    Ok(())
}
