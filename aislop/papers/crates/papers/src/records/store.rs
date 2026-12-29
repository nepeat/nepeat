//! The tables. Readings, guesses and corrections are only ever added.

use crate::{
    paperless::Listed,
    wire::{Field, Guess, Place, Read, State, Tagged},
};
use anyhow::{Context, Result};
use base64::{Engine, prelude::BASE64_STANDARD};
use page_reader::Page;
use serde_json::Value;
use sha2::{Digest, Sha256};
use sqlx::{FromRow, PgPool, postgres::PgPoolOptions, types::Json};
use std::{collections::BTreeMap, time::Duration};

pub fn sha256(file: &[u8]) -> String {
    Sha256::digest(file).iter().map(|byte| format!("{byte:02x}")).collect()
}

pub struct Store {
    pool: PgPool,
}

#[derive(Clone, Debug, FromRow)]
pub struct Reading {
    pub id: i64,
    pub reader: String,
    pub version: String,
    #[sqlx(try_from = "i32")]
    pub total: u32,
    pub thumbnail: Option<Vec<u8>>,
    pub finished: bool,
    /// How many pages are there so far.
    #[sqlx(try_from = "i64")]
    pub ready: u32,
}

pub struct Said {
    pub value: Option<String>,
    pub place: Option<Place>,
    pub source: String,
}

/// What we know of a document in Paperless.
#[derive(Default, FromRow)]
pub struct Filed {
    #[sqlx(json)]
    pub asked: BTreeMap<Field, Option<String>>,
    #[sqlx(json)]
    pub written: BTreeMap<Field, String>,
    pub written_text: Option<String>,
}

#[derive(FromRow)]
pub struct Measured {
    pub by: String,
    pub field: String,
    pub corrected: i64,
    pub right: i64,
    pub sure_and_wrong: i64,
}

#[derive(FromRow)]
struct GuessRow {
    field: String,
    state: String,
    value: Option<String>,
    sure: f32,
    place: Option<Json<Place>>,
}

type SaidRow = (String, Option<String>, Option<Json<Place>>, String);

const READING: &str = "SELECT id, reader, version, total, thumbnail, finished_at IS NOT NULL AS finished,
    (SELECT count(*) FROM pages WHERE reading_id = readings.id) AS ready FROM readings
    WHERE paper_id = $1 AND started_at >= (SELECT read_after FROM papers WHERE id = $1)
    AND (finished_at IS NOT NULL OR NOT $2) ORDER BY id DESC LIMIT 1";

impl Store {
    pub async fn open(url: &str) -> Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(8)
            .acquire_timeout(Duration::from_secs(10))
            .connect(url)
            .await;
        let pool = pool.context("connecting to the database")?;
        sqlx::migrate!()
            .run(&pool)
            .await
            .context("bringing the tables up to date")?;
        Ok(Self { pool })
    }

    pub fn pool(&self) -> PgPool {
        self.pool.clone()
    }

    /// The paper with this file, which is new when nobody saw it before.
    pub async fn paper(&self, sha256: &str) -> sqlx::Result<i64> {
        sqlx::query_scalar(
            "WITH made AS (INSERT INTO papers (sha256) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id)
             SELECT id FROM made UNION ALL SELECT id FROM papers WHERE sha256 = $1 LIMIT 1",
        )
        .bind(sha256)
        .fetch_one(&self.pool)
        .await
    }

    pub async fn paper_of(&self, document: i32) -> sqlx::Result<Option<i64>> {
        let found: Option<Option<i64>> = sqlx::query_scalar("SELECT paper_id FROM documents WHERE paperless_id = $1")
            .bind(document)
            .fetch_optional(&self.pool)
            .await?;
        Ok(found.flatten())
    }

    pub async fn documents_of(&self, paper: i64) -> sqlx::Result<Vec<i32>> {
        sqlx::query_scalar("SELECT paperless_id FROM documents WHERE paper_id = $1 AND gone_at IS NULL")
            .bind(paper)
            .fetch_all(&self.pool)
            .await
    }

    pub async fn arrived(&self, paper: i64) -> sqlx::Result<chrono::NaiveDate> {
        sqlx::query_scalar("SELECT arrived_at::date FROM papers WHERE id = $1")
            .bind(paper)
            .fetch_one(&self.pool)
            .await
    }

    /// The newest reading that is not out of date.
    pub async fn reading(&self, paper: i64, finished: bool) -> sqlx::Result<Option<Reading>> {
        sqlx::query_as(READING)
            .bind(paper)
            .bind(finished)
            .fetch_optional(&self.pool)
            .await
    }

    /// Adds pages to a reading, or to a new one. It is finished when all pages of the file are there.
    pub async fn add_pages(&self, paper: i64, reading: Option<i64>, read: &Read) -> sqlx::Result<()> {
        let mut all = self.pool.begin().await?;
        let reading = match reading {
            Some(reading) => reading,
            None => {
                let thumbnail = read.thumbnail.as_deref().and_then(|t| BASE64_STANDARD.decode(t).ok());
                sqlx::query_scalar(
                    "INSERT INTO readings (paper_id, reader, version, total, thumbnail) VALUES ($1, $2, $3, $4, $5) RETURNING id",
                )
                .bind(paper)
                .bind(&read.by.name)
                .bind(&read.by.version)
                .bind(read.total as i32)
                .bind(thumbnail)
                .fetch_one(&mut *all)
                .await?
            }
        };
        for page in &read.pages {
            sqlx::query(
                "INSERT INTO pages (reading_id, number, text, layout) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
            )
            .bind(reading)
            .bind(page.number as i32)
            .bind(super::text(page).replace('\0', ""))
            .bind(Json(page))
            .execute(&mut *all)
            .await?;
        }
        sqlx::query(
            "UPDATE readings SET finished_at = clock_timestamp() WHERE id = $1 AND total <= (SELECT count(*) FROM pages WHERE reading_id = $1)",
        )
        .bind(reading)
        .execute(&mut *all)
        .await?;
        all.commit().await
    }

    pub async fn pages(&self, reading: i64, last: u32) -> sqlx::Result<Vec<Page>> {
        let pages: Vec<Json<Page>> =
            sqlx::query_scalar("SELECT layout FROM pages WHERE reading_id = $1 AND number <= $2 ORDER BY number")
                .bind(reading)
                .bind(i32::try_from(last).unwrap_or(i32::MAX))
                .fetch_all(&self.pool)
                .await?;
        Ok(pages.into_iter().map(|p| p.0).collect())
    }

    pub async fn page(&self, reading: i64, number: u32) -> sqlx::Result<Option<Page>> {
        let page: Option<Json<Page>> =
            sqlx::query_scalar("SELECT layout FROM pages WHERE reading_id = $1 AND number = $2")
                .bind(reading)
                .bind(number as i32)
                .fetch_optional(&self.pool)
                .await?;
        Ok(page.map(|p| p.0))
    }

    /// The newest guesses for a reading that are not out of date.
    pub async fn is_tagged(&self, reading: i64) -> sqlx::Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM taggings t JOIN readings r ON r.id = t.reading_id JOIN papers p ON p.id = r.paper_id
             WHERE r.id = $1 AND t.made_at >= p.tag_after)",
        )
        .bind(reading)
        .fetch_one(&self.pool)
        .await
    }

    pub async fn add_guesses(&self, reading: i64, tagged: &Tagged) -> sqlx::Result<()> {
        let mut all = self.pool.begin().await?;
        let tagging: i64 =
            sqlx::query_scalar("INSERT INTO taggings (reading_id, tagger, version) VALUES ($1, $2, $3) RETURNING id")
                .bind(reading)
                .bind(&tagged.by.name)
                .bind(&tagged.by.version)
                .fetch_one(&mut *all)
                .await?;
        for guess in &tagged.guesses {
            let state = match guess.state {
                State::Found => "found",
                State::None => "none",
                State::Missing => "missing",
            };
            sqlx::query(
                "INSERT INTO guesses (tagging_id, field, state, value, sure, place) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
            )
            .bind(tagging)
            .bind(guess.field.name())
            .bind(state)
            .bind(&guess.value)
            .bind(guess.sure)
            .bind(guess.place.as_ref().map(Json))
            .execute(&mut *all)
            .await?;
        }
        all.commit().await
    }

    /// The newest guesses, also when a newer reading waits for its own.
    pub async fn guesses(&self, paper: i64) -> sqlx::Result<Option<(Value, Vec<Guess>)>> {
        let newest: Option<(i64, String, String)> = sqlx::query_as(
            "SELECT t.id, t.tagger, t.version FROM taggings t JOIN readings r ON r.id = t.reading_id WHERE r.paper_id = $1
             ORDER BY t.id DESC LIMIT 1",
        )
        .bind(paper)
        .fetch_optional(&self.pool)
        .await?;
        let Some((id, name, version)) = newest else {
            return Ok(None);
        };
        let rows: Vec<GuessRow> =
            sqlx::query_as("SELECT field, state, value, sure, place FROM guesses WHERE tagging_id = $1")
                .bind(id)
                .fetch_all(&self.pool)
                .await?;
        let guesses = rows.into_iter().filter_map(|row| {
            Some(Guess {
                field: Field::ALL.into_iter().find(|f| f.name() == row.field)?,
                state: match row.state.as_str() {
                    "found" => State::Found,
                    "none" => State::None,
                    _ => State::Missing,
                },
                value: row.value,
                sure: row.sure,
                place: row.place.map(|p| p.0),
            })
        });
        Ok(Some((
            serde_json::json!({ "name": name, "version": version }),
            guesses.collect(),
        )))
    }

    pub async fn correct(
        &self,
        paper: i64,
        field: &str,
        value: Option<&str>,
        place: Option<&Place>,
        source: &str,
    ) -> sqlx::Result<()> {
        sqlx::query("INSERT INTO corrections (paper_id, field, value, place, source) VALUES ($1, $2, $3, $4, $5)")
            .bind(paper)
            .bind(field)
            .bind(value)
            .bind(place.map(Json))
            .bind(source)
            .execute(&self.pool)
            .await
            .map(drop)
    }

    /// The newest correction of each field.
    pub async fn corrections(&self, paper: i64) -> sqlx::Result<BTreeMap<Field, Said>> {
        let rows: Vec<SaidRow> = sqlx::query_as(
            "SELECT DISTINCT ON (field) field, value, place, source FROM corrections WHERE paper_id = $1 ORDER BY field, id DESC",
        )
        .bind(paper)
        .fetch_all(&self.pool)
        .await?;
        let said = rows.into_iter().filter_map(|(field, value, place, source)| {
            let field = Field::ALL.into_iter().find(|f| f.name() == field)?;
            Some((
                field,
                Said {
                    value,
                    place: place.map(|p| p.0),
                    source,
                },
            ))
        });
        Ok(said.collect())
    }

    /// A person's own text of the whole paper, when they changed it in Paperless.
    pub async fn corrected_text(&self, paper: i64) -> sqlx::Result<Option<String>> {
        sqlx::query_scalar(
            "SELECT value FROM corrections WHERE paper_id = $1 AND field = 'text' ORDER BY id DESC LIMIT 1",
        )
        .bind(paper)
        .fetch_optional(&self.pool)
        .await
        .map(Option::flatten)
    }

    /// Notes that the document is there, before anything can go wrong with it.
    pub async fn filed(&self, document: i32, paper: i64) -> sqlx::Result<Filed> {
        // Another file under the same number is another paper, and nothing of the old one was written to it.
        sqlx::query_as(
            "INSERT INTO documents AS d (paperless_id, paper_id) VALUES ($1, $2) ON CONFLICT (paperless_id) DO UPDATE SET
             paper_id = $2, gone_at = NULL, modified = NULL,
             asked = CASE WHEN d.paper_id = $2 THEN d.asked ELSE '{}' END,
             written = CASE WHEN d.paper_id = $2 THEN d.written ELSE '{}' END,
             written_text = CASE WHEN d.paper_id = $2 THEN d.written_text END
             RETURNING asked, written, written_text",
        )
        .bind(document)
        .bind(paper)
        .fetch_one(&self.pool)
        .await
    }

    pub async fn wrote(
        &self,
        document: i32,
        asked: &BTreeMap<Field, Option<String>>,
        written: &BTreeMap<Field, String>,
    ) -> sqlx::Result<()> {
        sqlx::query("UPDATE documents SET asked = $2, written = $3 WHERE paperless_id = $1")
            .bind(document)
            .bind(Json(asked))
            .bind(Json(written))
            .execute(&self.pool)
            .await
            .map(drop)
    }

    pub async fn wrote_text(&self, document: i32, sha256: &str) -> sqlx::Result<()> {
        sqlx::query("UPDATE documents SET written_text = $2 WHERE paperless_id = $1")
            .bind(document)
            .bind(sha256)
            .execute(&self.pool)
            .await
            .map(drop)
    }

    /// Everything about the document is done, as of this state of it in Paperless.
    pub async fn settled(&self, document: i32, modified: &str) -> sqlx::Result<()> {
        sqlx::query("UPDATE documents SET modified = $2 WHERE paperless_id = $1")
            .bind(document)
            .bind(modified)
            .execute(&self.pool)
            .await
            .map(drop)
    }

    pub async fn gone(&self, document: i32) -> sqlx::Result<()> {
        sqlx::query("UPDATE documents SET gone_at = now() WHERE paperless_id = $1")
            .bind(document)
            .execute(&self.pool)
            .await
            .map(drop)
    }

    /// Those of the listed documents that are new or not as we left them.
    pub async fn unsettled(&self, listed: &[Listed]) -> sqlx::Result<Vec<i32>> {
        let (ids, modified): (Vec<i32>, Vec<&str>) = listed.iter().map(|l| (l.id, l.modified.as_str())).unzip();
        sqlx::query_scalar(
            "SELECT l.id FROM unnest($1::integer[], $2::text[]) AS l (id, modified) LEFT JOIN documents d ON d.paperless_id = l.id
             WHERE d.modified IS DISTINCT FROM l.modified OR d.gone_at IS NOT NULL",
        )
        .bind(ids)
        .bind(modified)
        .fetch_all(&self.pool)
        .await
    }

    /// The documents without a finished reading, and those without guesses.
    pub async fn unfinished(&self) -> sqlx::Result<(Vec<i32>, Vec<i32>)> {
        let read = "EXISTS (SELECT FROM readings r WHERE r.paper_id = d.paper_id AND r.finished_at IS NOT NULL)";
        let tagged =
            "EXISTS (SELECT FROM taggings t JOIN readings r ON r.id = t.reading_id WHERE r.paper_id = d.paper_id)";
        let mut found = [vec![], vec![]];
        for (found, has) in found.iter_mut().zip([read, tagged]) {
            let sql = format!("SELECT paperless_id FROM documents d WHERE gone_at IS NULL AND NOT {has} ORDER BY 1");
            *found = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_all(&self.pool)
                .await?;
        }
        let [unread, untagged] = found;
        Ok((unread, untagged))
    }

    /// Makes all readings, or all guesses, out of date. Returns the documents that need new ones.
    pub async fn outdate(&self, readings: bool) -> sqlx::Result<Vec<i32>> {
        let column = if readings { "read_after" } else { "tag_after" };
        let sql = format!("UPDATE papers SET {column} = now()");
        sqlx::query(sqlx::AssertSqlSafe(sql)).execute(&self.pool).await?;
        sqlx::query_scalar("SELECT paperless_id FROM documents WHERE gone_at IS NULL ORDER BY paperless_id DESC")
            .fetch_all(&self.pool)
            .await
    }

    pub async fn measure(&self, sure: f32) -> sqlx::Result<Vec<Measured>> {
        sqlx::query_as(
            "WITH said AS (SELECT DISTINCT ON (paper_id, field) paper_id, field, value FROM corrections ORDER BY paper_id, field, id DESC),
             guessed AS (
                 SELECT DISTINCT ON (r.paper_id, t.tagger, t.version, g.field) r.paper_id, t.tagger || ' ' || t.version AS by, g.field, g.value, g.sure
                 FROM guesses g JOIN taggings t ON t.id = g.tagging_id JOIN readings r ON r.id = t.reading_id
                 ORDER BY r.paper_id, t.tagger, t.version, g.field, t.id DESC
             )
             SELECT by, field, count(*) AS corrected, count(*) FILTER (WHERE same) AS right,
                 count(*) FILTER (WHERE NOT same AND sure >= $1) AS sure_and_wrong
             FROM (SELECT g.by, g.field, g.sure, g.value IS NOT DISTINCT FROM s.value AS same FROM said s JOIN guessed g USING (paper_id, field)) x
             GROUP BY by, field ORDER BY by, field",
        )
        .bind(sure)
        .fetch_all(&self.pool)
        .await
    }
}
