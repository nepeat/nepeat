//! The tables. Readings, guesses and corrections are only ever added.

use super::marks::Mark;
use crate::wire::{About, Bill, BillLine, Field, Guess, LineKind, Place, Printed, Read, State, Tagged, money};
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use job_queue::Queue;
use page_reader::{Look, Page};
use serde_json::Value;
use sqlx::{FromRow, PgConnection, PgPool, postgres::PgPoolOptions, types::Json};
use std::{collections::BTreeMap, time::Duration};

pub struct Store {
    pool: PgPool,
}

#[derive(Default, Debug, PartialEq)]
pub(super) struct DateChanges {
    pub months: Vec<i64>,
    pub years: Vec<i64>,
    pub corrected: Vec<i64>,
}

#[derive(FromRow)]
struct Dated {
    id: i64,
    revision: String,
    reading: i64,
    tagging: Option<i64>,
    made: Option<DateTime<Utc>>,
    arranged: bool,
    tax_form: bool,
    value: Option<String>,
    corrected: bool,
    paystub: Option<Json<crate::wire::Paystub>>,
}

/// A page whose text makes no sense, and where its picture is.
#[derive(FromRow)]
pub(super) struct Garbled {
    pub id: i64,
    pub number: i32,
    pub sha256: String,
    pub source_page: i32,
    pub layout: Json<Page>,
}

#[derive(Default)]
pub(super) struct PaySlips {
    pub recognized: usize,
    pub proved: usize,
    pub failed: BTreeMap<String, usize>,
    /// Papers whose corrected net pay is another than the proved one. The correction stays.
    pub differs: Vec<i64>,
}

#[derive(Clone, Debug, FromRow)]
pub struct Reading {
    pub id: i64,
    pub reader: String,
    pub version: String,
    #[sqlx(try_from = "i32")]
    pub total: u32,
    pub finished: bool,
    /// How many pages are there so far.
    #[sqlx(try_from = "i64")]
    pub ready: u32,
}

pub struct Said {
    pub value: Option<String>,
    pub place: Option<Place>,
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

#[derive(FromRow)]
struct BillRow {
    currency: Option<String>,
    total: Option<i64>,
    total_place: Option<Json<Place>>,
    difference: Option<i64>,
    unread: Json<Vec<Place>>,
    sure: bool,
}

#[derive(FromRow)]
struct LineRow {
    line_id: i64,
    kind: String,
    name: String,
    quantity: Option<String>,
    unit_price: Option<i64>,
    amount: i64,
    place: Json<Place>,
    amount_place: Json<Place>,
}

/// How far one line of a bill is above or below another one, when both can be the same line. A line is known by where it
/// stands, because another reader or tagger may give it another name, or read another amount.
///
/// A page can lie on its side or upside down on its picture, so "above" follows the direction of the text.
fn apart(line: &BillLine, (place, amount): (&Place, &Place)) -> Option<f32> {
    let [start, end, ..] = line.place.quad;
    let is_sideways = (end[1] - start[1]).abs() > (end[0] - start[0]).abs();
    let (along, down) = if is_sideways { (1, 0) } else { (0, 1) };
    let [top, bottom] = [[0, 1], [2, 3]].map(|c| move |p: &Place| (p.quad[c[0]][down] + p.quad[c[1]][down]) / 2.0);
    let sides = |p: &Place| {
        let x = p.quad.map(|corner| corner[along]);
        (x.into_iter().fold(1.0, f32::min), x.into_iter().fold(0.0, f32::max))
    };
    let ((left, right), (from, to)) = (sides(&line.place), sides(place));
    let middle = |p: &Place| (top(p) + bottom(p)) / 2.0;
    let height = |p: &Place| (bottom(p) - top(p)).abs();
    let apart = (middle(&line.amount_place) - middle(amount)).abs();
    let near = apart < height(&line.amount_place).max(height(amount)) / 2.0;
    (line.amount_place.page == amount.page && left < to && from < right && near).then_some(apart)
}

#[test]
fn a_line_is_the_same_one_whichever_way_its_page_lies() {
    let place = |quad| Place { page: 1, quad };
    let line = |top: f32, turns: usize| {
        let mut quad = [[0.1, top], [0.9, top], [0.9, top + 0.02], [0.1, top + 0.02]];
        for _ in 0..turns {
            quad = quad.map(|[x, y]| [1.0 - y, x]);
        }
        BillLine {
            id: None,
            kind: LineKind::Item,
            name: String::new(),
            quantity: None,
            unit_price: None,
            amount: 0,
            place: place(quad),
            amount_place: place(quad),
        }
    };
    for turns in 0..4 {
        let is_same = |a: &BillLine, b: &BillLine| apart(a, (&b.place, &b.amount_place)).is_some();
        assert!(is_same(&line(0.5, turns), &line(0.505, turns)), "{turns} quarters");
        assert!(!is_same(&line(0.5, turns), &line(0.53, turns)), "{turns} quarters");
    }
    assert!(apart(&line(0.5, 0), (&line(0.48, 2).place, &line(0.48, 2).amount_place)).is_some());
}

/// Its number, its file, where it and its amount stand, and what people said that the amount is.
type KnownLine = (i64, i64, Json<Place>, Json<Place>, Vec<String>);

/// The number of each line. One that an earlier tagging found at the same place keeps its number. A tagger that got a bad
/// text can have put a line on another row, so one with the amount that a person said is that line too, when it is the only
/// one. Otherwise it would count twice.
async fn line_ids(connection: &mut PgConnection, tagging: i64, bill: &Bill) -> sqlx::Result<Vec<i64>> {
    let lines = &bill.lines;
    let pages: Vec<_> = lines.iter().map(|l| l.amount_place.page as i32).collect();
    let sources: Vec<(i64, i32)> = sqlx::query_as(
        "SELECT coalesce(r.paper_id,s.paper_id),coalesce(p.source_page,u.page)
         FROM taggings t CROSS JOIN unnest($2::integer[]) WITH ORDINALITY u(page,n)
         LEFT JOIN readings r ON r.id=t.reading_id
         LEFT JOIN paper_pages p ON p.filing_id=t.filing_id AND p.number=u.page
         LEFT JOIN home_papers s ON s.id=p.source_id
         WHERE t.id=$1 ORDER BY u.n",
    )
    .bind(tagging)
    .bind(pages)
    .fetch_all(&mut *connection)
    .await?;
    let mut papers: Vec<_> = sources.iter().map(|s| s.0).collect();
    papers.sort_unstable();
    papers.dedup();
    for paper in &papers {
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(paper)
            .execute(&mut *connection)
            .await?;
    }
    let mut known: Vec<KnownLine> = sqlx::query_as(
        "SELECT id, paper_id, place, amount_place,
            ARRAY(SELECT value FROM current_line_corrections c WHERE c.line_id=l.id AND value IS NOT NULL)
         FROM lines l WHERE paper_id = ANY($1) ORDER BY id",
    )
    .bind(papers)
    .fetch_all(&mut *connection)
    .await?;
    let mut placed = vec![];
    for (mut line, (paper, page)) in lines.iter().cloned().zip(sources) {
        line.place.page = page as u32;
        line.amount_place.page = page as u32;
        let same = known.iter().enumerate().filter(|(_, row)| row.1 == paper);
        let same = same.filter_map(|(at, (_, _, place, amount, _))| Some((at, apart(&line, (place, amount))?)));
        let same = same.min_by(|a, b| a.1.total_cmp(&b.1));
        placed.push((same.map(|(at, _)| known.remove(at).0), paper, line));
    }
    let mut ids = vec![];
    for (id, paper, line) in &placed {
        let is_like = |(id, of, other): &(Option<i64>, i64, BillLine)| {
            id.is_none() && of == paper && other.place.page == line.place.page && other.amount == line.amount
        };
        let told = bill.currency.as_deref().map(|currency| money(currency, line.amount));
        let mut said = known.iter().enumerate().filter(|(_, (_, of, place, _, values))| {
            of == paper && place.page == line.place.page && told.as_ref().is_some_and(|told| values.contains(told))
        });
        let said = match (said.next(), said.next()) {
            (Some((at, _)), None) if placed.iter().filter(|other| is_like(other)).count() == 1 => Some(at),
            _ => None,
        };
        let id = match id.or_else(|| said.map(|at| known.remove(at).0)) {
            Some(id) => id,
            None => {
                sqlx::query_scalar("INSERT INTO lines (paper_id, place, amount_place) VALUES ($1, $2, $3) RETURNING id")
                    .bind(paper)
                    .bind(Json(&line.place))
                    .bind(Json(&line.amount_place))
                    .fetch_one(&mut *connection)
                    .await?
            }
        };
        ids.push(id);
    }
    Ok(ids)
}

pub(super) async fn save_bill(db: &mut PgConnection, tagging: i64, bill: &Bill) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO bills (tagging_id, currency, total, total_place, difference, unread, sure) VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(tagging)
    .bind(&bill.currency)
    .bind(bill.total.as_ref().map(|t| t.amount))
    .bind(bill.total.as_ref().map(|t| Json(&t.place)))
    .bind(bill.difference)
    .bind(Json(&bill.unread))
    .bind(bill.sure)
    .execute(&mut *db)
    .await?;
    let ids = line_ids(db, tagging, bill).await?;
    for ((number, line), id) in (1..).zip(&bill.lines).zip(ids) {
        sqlx::query(
            "INSERT INTO bill_lines (tagging_id, number, line_id, kind, name, quantity, unit_price, amount, place, amount_place)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
        )
        .bind(tagging)
        .bind(number)
        .bind(id)
        .bind(line.kind.name())
        .bind(line.name.replace('\0', ""))
        .bind(&line.quantity)
        .bind(line.unit_price)
        .bind(line.amount)
        .bind(Json(&line.place))
        .bind(Json(&line.amount_place))
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

type SaidRow = (String, Option<String>, Option<Json<Place>>);

const READING: &str = "SELECT id, reader, version, total, finished_at IS NOT NULL AS finished,
    (SELECT count(*) FROM pages WHERE reading_id = readings.id) AS ready FROM readings
    WHERE paper_id = $1 AND NOT abandoned AND started_at >= (SELECT read_after FROM papers WHERE id = $1)
    AND (finished_at IS NOT NULL OR NOT $2) ORDER BY started_at DESC, id DESC LIMIT 1";

/// Asks for all the work on a paper, also for what was given up.
pub(crate) async fn ask_in(connection: &mut PgConnection, paper: i64) -> sqlx::Result<()> {
    let paper = paper.to_string();
    Queue::add_in(connection, super::PAPER, &paper).await?;
    Queue::retry_in(connection, super::LONG, &paper).await
}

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

    /// The database's own time. What begins now is newer than everything that was made out of date before.
    pub async fn now(&self) -> sqlx::Result<DateTime<Utc>> {
        sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&self.pool)
            .await
    }

    /// The paper with this file, together with the job that reads it. The same file again is the same paper.
    #[cfg(test)]
    pub async fn take_in(&self, sha256: &str) -> sqlx::Result<i64> {
        let mut all = self.pool.begin().await?;
        let paper = Self::register(&mut all, sha256).await?;
        all.commit().await?;
        Ok(paper)
    }

    pub async fn register(all: &mut PgConnection, sha256: &str) -> sqlx::Result<i64> {
        // Somebody else may add it at the same time. Only a later statement sees that one.
        sqlx::query("INSERT INTO papers (sha256) VALUES ($1) ON CONFLICT DO NOTHING")
            .bind(sha256)
            .execute(&mut *all)
            .await?;
        let paper: i64 = sqlx::query_scalar("SELECT id FROM papers WHERE sha256 = $1")
            .bind(sha256)
            .fetch_one(&mut *all)
            .await?;
        ask_in(all, paper).await?;
        Ok(paper)
    }

    /// The name of the paper's original in the file store. Nothing when there is no such paper.
    pub async fn sha256_of(&self, paper: i64) -> sqlx::Result<Option<String>> {
        sqlx::query_scalar("SELECT sha256 FROM papers WHERE id = $1")
            .bind(paper)
            .fetch_optional(&self.pool)
            .await
    }

    /// Which pages are pictures, as found since the paper was last to be read again.
    pub async fn look(&self, paper: i64) -> sqlx::Result<Option<Look>> {
        let look: Option<Json<Look>> = sqlx::query_scalar(
            "SELECT look FROM papers WHERE id = $1 AND look->>'pdf_version' = $2 AND looked_at >= read_after",
        )
        .bind(paper)
        .bind(crate::reader::PDF_VERSION)
        .fetch_optional(&self.pool)
        .await?;
        Ok(look.map(|look| look.0))
    }

    pub async fn looked(&self, paper: i64, look: &Look, begun: DateTime<Utc>) -> sqlx::Result<()> {
        sqlx::query("UPDATE papers SET look = $2::jsonb || jsonb_build_object('pdf_version',$4::text), looked_at = $3 WHERE id = $1")
            .bind(paper)
            .bind(Json(look))
            .bind(begun)
            .bind(crate::reader::PDF_VERSION)
            .execute(&self.pool)
            .await
            .map(drop)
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

    /// What was found about the file so far is not right any more. The next reading begins with looking through it.
    pub async fn forget(&self, paper: i64) -> sqlx::Result<()> {
        sqlx::query(
            "WITH given_up AS (UPDATE readings SET abandoned = true WHERE paper_id = $1 AND finished_at IS NULL)
             UPDATE papers SET look = NULL WHERE id = $1",
        )
        .bind(paper)
        .execute(&self.pool)
        .await
        .map(drop)
    }

    /// Adds the next pages to a reading, or to a new one. It is finished when all pages of the file are there.
    ///
    /// Returns nothing when these pages do not go on where the reading stopped, or come from another version of the reader
    /// or from a file of another length. Then the reading is given up, and the next one begins at the first page.
    pub async fn add_pages(
        &self,
        paper: i64,
        reading: Option<i64>,
        read: &Read,
        begun: DateTime<Utc>,
    ) -> sqlx::Result<Option<i64>> {
        let mut all = self.pool.begin().await?;
        let there = match reading {
            None => 0,
            Some(reading) => {
                sqlx::query("SELECT FROM readings WHERE id = $1 FOR UPDATE")
                    .bind(reading)
                    .execute(&mut *all)
                    .await?;
                let same: Option<i64> = sqlx::query_scalar(
                    "SELECT (SELECT count(*) FROM pages WHERE reading_id = r.id) FROM readings r
                     WHERE id = $1 AND paper_id = $2 AND NOT abandoned AND reader = $3 AND version = $4 AND total = $5",
                )
                .bind(reading)
                .bind(paper)
                .bind(&read.by.name)
                .bind(&read.by.version)
                .bind(read.total as i32)
                .fetch_optional(&mut *all)
                .await?;
                same.unwrap_or(-1)
            }
        };
        let numbers: Vec<i64> = read.pages.iter().map(|page| i64::from(page.number)).collect();
        let first = numbers.first().copied().unwrap_or(0);
        // Pages that are there already come from a worker whose lease ran out.
        let goes_on = (1..=there + 1).contains(&first)
            && numbers
                .iter()
                .zip(first..)
                .all(|(number, expected)| *number == expected)
            && first + numbers.len() as i64 - 1 <= i64::from(read.total);
        if !goes_on {
            sqlx::query("UPDATE readings SET abandoned = true WHERE id = $1 AND finished_at IS NULL")
                .bind(reading)
                .execute(&mut *all)
                .await?;
            all.commit().await?;
            return Ok(None);
        }
        let reading = match reading {
            Some(reading) => reading,
            None => {
                sqlx::query_scalar(
                    "INSERT INTO readings (paper_id, reader, version, total, started_at, plain) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
                )
                .bind(paper)
                .bind(&read.by.name)
                .bind(&read.by.version)
                .bind(read.total as i32)
                .bind(begun)
                .bind(read.plain)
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
        all.commit().await?;
        Ok(Some(reading))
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

    /// Whether the newest guesses that are not out of date are for the time being only, and how old they are.
    pub async fn tagging_needs_retry(&self, reading: i64) -> sqlx::Result<Option<(bool, Duration)>> {
        let newest: Option<(bool, f64)> = sqlx::query_as(
            "SELECT t.retry, extract(epoch FROM clock_timestamp() - t.made_at)::float8 FROM taggings t JOIN readings r ON r.id = t.reading_id JOIN papers p ON p.id = r.paper_id
             WHERE r.id = $1 AND t.made_at >= p.tag_after ORDER BY t.made_at DESC, t.id DESC LIMIT 1",
        )
        .bind(reading)
        .fetch_optional(&self.pool)
        .await?;
        Ok(newest.map(|(retry, age)| (retry, Duration::from_secs_f64(age.max(0.0)))))
    }

    pub async fn add_guesses(&self, reading: i64, tagged: &Tagged, begun: DateTime<Utc>) -> sqlx::Result<()> {
        let mut all = self.pool.begin().await?;
        Self::save_guesses(&mut all, reading, tagged, begun, None).await?;
        all.commit().await
    }

    pub(super) async fn add_guesses_and_move(
        &self,
        reading: i64,
        tagged: &Tagged,
        begun: DateTime<Utc>,
        moved: &[Mark],
    ) -> sqlx::Result<bool> {
        let mut all = self.pool.begin().await?;
        let paper: Option<i64> = sqlx::query_scalar(
            "SELECT r.paper_id FROM readings r JOIN source_readings s ON s.paper_id=r.paper_id
             JOIN readings old ON old.id=s.id WHERE r.id=$1 AND r.reader='pp-ocrv6-small'
             AND r.version='5' AND old.version IN ('1','2','3','4')
             AND EXISTS (SELECT FROM pages WHERE reading_id=r.id AND layout ? 'scan')",
        )
        .bind(reading)
        .fetch_optional(&mut *all)
        .await?;
        if let Some(paper) = paper {
            sqlx::query(
                "SELECT h.id FROM home_papers h WHERE h.paper_id=$1 OR h.id IN (
                SELECT p.filing_id FROM paper_pages p JOIN home_papers src ON p.source_id=src.id WHERE src.paper_id=$1
            ) ORDER BY h.id FOR NO KEY UPDATE",
            )
            .bind(paper)
            .execute(&mut *all)
            .await?;
            let mut current = super::marks::all(&mut all, paper, None).await?;
            for (mark, planned) in current.iter_mut().zip(moved) {
                mark.to = planned.to;
            }
            if current != moved {
                return Ok(false);
            }
        }
        let transition = (paper.is_some() || !moved.is_empty()).then_some(moved);
        Self::save_guesses(&mut all, reading, tagged, begun, transition).await?;
        all.commit().await?;
        Ok(true)
    }

    async fn save_guesses(
        all: &mut PgConnection,
        reading: i64,
        tagged: &Tagged,
        begun: DateTime<Utc>,
        transition: Option<&[Mark]>,
    ) -> sqlx::Result<()> {
        let tagging: i64 = sqlx::query_scalar(
            "INSERT INTO taggings (reading_id, tagger, version, made_at, retry, paystub)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        )
        .bind(reading)
        .bind(&tagged.by.name)
        .bind(&tagged.by.version)
        .bind(begun)
        .bind(tagged.retry)
        .bind(tagged.paystub.as_ref().map(Json))
        .fetch_one(&mut *all)
        .await?;
        if let Some(moved) = transition {
            let shown: bool = sqlx::query_scalar("SELECT EXISTS(SELECT FROM source_readings WHERE id=$1)")
                .bind(reading)
                .fetch_one(&mut *all)
                .await?;
            if !shown {
                if !tagged.retry {
                    return Err(sqlx::Error::Protocol("Scan did not become visible".into()));
                }
                return Ok(());
            }
            super::marks::save(all, moved).await?;
        }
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
        if let Some(bill) = &tagged.bill {
            save_bill(all, tagging, bill).await?;
        }
        let filings: Vec<i64> =
            sqlx::query_scalar("SELECT h.id FROM readings r JOIN home_papers h ON h.paper_id=r.paper_id WHERE r.id=$1")
                .bind(reading)
                .fetch_all(&mut *all)
                .await?;
        for filing in filings {
            super::names::save_choices(all, filing, tagged).await?;
        }
        Ok(())
    }

    /// The newest guesses for the newest reading that has any, also when a newer one waits for its own. What counts is when
    /// they were begun, because an old answer can come late. Those for the time being only count when there are no others.
    /// With them come the lines of a bill.
    pub async fn guesses(&self, paper: i64) -> sqlx::Result<Option<(Value, Vec<Guess>, Option<Bill>)>> {
        let newest: Option<(i64, String, String, bool)> = sqlx::query_as(
            "SELECT t.id, t.tagger, t.version, t.retry FROM taggings t JOIN readings r ON r.id = t.reading_id WHERE r.paper_id = $1
             AND NOT r.abandoned ORDER BY t.retry, r.started_at DESC, r.id DESC, t.made_at DESC, t.id DESC LIMIT 1",
        )
        .bind(paper)
        .fetch_optional(&self.pool)
        .await?;
        let Some((id, name, version, retry)) = newest else {
            return Ok(None);
        };
        Ok(Some((
            serde_json::json!({ "name": name, "version": version, "retry": retry }),
            self.guesses_for(id).await?,
            self.bill(id).await?,
        )))
    }

    pub(super) async fn guesses_for(&self, id: i64) -> sqlx::Result<Vec<Guess>> {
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
        Ok(guesses.collect())
    }

    pub(super) async fn check_pay_slips(&self, currency: &str, apply: bool) -> sqlx::Result<PaySlips> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            reading: i64,
            tagging: Option<i64>,
            made_at: Option<DateTime<Utc>>,
            corrected: bool,
            net: Option<String>,
        }
        let candidates: Vec<Candidate> = sqlx::query_as(
            "SELECT v.id,v.revision,v.reading,t.id AS tagging,t.made_at,coalesce(n.corrected,false) AS corrected,n.value AS net
             FROM visible_papers v JOIN home_papers h ON h.id=v.id
             LEFT JOIN arranged_tagging a ON a.filing_id=v.id
             LEFT JOIN taggings t ON a.filing_id IS NULL AND t.id=v.tagging
             JOIN effective_fields k ON k.filing_id=v.id AND k.field='kind' AND k.value='Statement'
             LEFT JOIN effective_fields n ON n.filing_id=v.id AND n.field='amount'
             WHERE v.total=1 AND v.ready=1 AND (a.finished_at IS NOT NULL OR NOT t.retry)
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE (c.filing_id=v.id OR c.paper_id=h.paper_id) AND c.field='kind')
             -- New guesses for a file change the revision of all its papers, so those with their own come first.
             ORDER BY t.id IS NOT NULL,v.id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut report = PaySlips::default();
        // The homes that have the same file share its guesses.
        let mut saved = std::collections::HashSet::new();
        for candidate in candidates {
            let id = candidate.id;
            let paper = super::arranged::input(&mut *self.pool.acquire().await?, id, currency.to_owned()).await?;
            let Some((slip, stub)) = crate::tagger::pay_slip(&paper) else {
                continue;
            };
            let failed = stub.failed.clone();
            let net = slip.iter().find(|g| g.field == Field::Amount && !g.unsure());
            let differs = candidate.corrected && net.is_some_and(|g| g.value != candidate.net);
            if apply {
                let adp = stub.adp;
                let mut tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "pay-slip".into(),
                        version: "3".into(),
                    },
                    guesses: Vec::new(),
                    retry: false,
                    bill: None,
                    paystub: Some(stub),
                };
                if let Some((tagging, made_at)) = candidate.tagging.zip(candidate.made_at) {
                    if saved.insert(tagging) {
                        tagged.guesses = self.guesses_for(tagging).await?;
                        crate::tagger::merge_pay_slip(&mut tagged.guesses, slip.into_iter(), adp);
                        self.add_guesses(candidate.reading, &tagged, made_at).await?;
                    }
                } else {
                    let mut tx = self.pool.begin().await?;
                    let changed = sqlx::query(
                        "UPDATE home_papers SET revision=gen_random_uuid()::text
                         WHERE id=$1 AND revision=$2 AND state='active'",
                    )
                    .bind(id)
                    .bind(candidate.revision)
                    .execute(&mut *tx)
                    .await?;
                    if changed.rows_affected() == 0 {
                        continue;
                    }
                    let fields: Vec<Json<Guess>> =
                        sqlx::query_scalar("SELECT to_jsonb(g) FROM arranged_guesses g WHERE filing_id=$1")
                            .bind(id)
                            .fetch_all(&mut *tx)
                            .await?;
                    tagged.guesses = fields.into_iter().map(|g| g.0).collect();
                    crate::tagger::merge_pay_slip(&mut tagged.guesses, slip.into_iter(), adp);
                    super::arranged::save_fields(&mut tx, id, tagged).await?;
                    tx.commit().await?;
                }
            }
            report.recognized += 1;
            report.proved += usize::from(failed.is_empty());
            for check in failed {
                *report.failed.entry(check).or_default() += 1;
            }
            if differs {
                report.differs.push(id);
            }
        }
        report.differs.sort_unstable();
        Ok(report)
    }

    pub(super) async fn check_references(&self, currency: &str, apply: bool) -> sqlx::Result<Vec<i64>> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            reading: i64,
            made_at: Option<DateTime<Utc>>,
        }
        let candidates = sqlx::query_as::<_, Candidate>(
            "SELECT DISTINCT ON (v.reading,a.filing_id) v.id,v.revision,v.reading,t.made_at
             FROM visible_papers v JOIN home_papers h ON h.id=v.id
             LEFT JOIN arranged_tagging a ON a.filing_id=v.id
             LEFT JOIN taggings t ON a.filing_id IS NULL AND t.id=v.tagging
             JOIN effective_fields g ON g.filing_id=v.id AND g.field='kind' AND g.value NOT IN ('Reference','Postcard')
             WHERE (a.finished_at IS NOT NULL OR NOT t.retry AND t.tagger<>'pay-slip')
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE (c.filing_id=v.id OR c.paper_id=h.paper_id)
                               AND c.field IN ('kind','amount','due'))
               AND NOT EXISTS (SELECT FROM visible_bill_lines b WHERE b.filing_id=v.id AND b.corrected)
               AND NOT EXISTS (SELECT FROM lines b JOIN current_line_corrections c ON c.line_id=b.id WHERE b.paper_id=h.paper_id)
             ORDER BY v.reading,a.filing_id,v.id",
        ).fetch_all(&self.pool).await?;
        let mut references = vec![];
        for row in candidates {
            let mut db = self.pool.acquire().await?;
            let paper = super::arranged::input(&mut db, row.id, currency.to_owned()).await?;
            let Some(mut guesses) = crate::tagger::reference(&paper) else {
                continue;
            };
            if apply {
                let old: Vec<Json<Guess>> = sqlx::query_scalar(
                    "SELECT to_jsonb(e) FROM effective_fields e WHERE filing_id=$1
                     AND field IN ('date','sender') AND state='found' AND NOT corrected",
                )
                .bind(row.id)
                .fetch_all(&mut *db)
                .await?;
                drop(db);
                for Json(previous) in old {
                    if !guesses.iter().any(|g| g.field == previous.field && g.value.is_some()) {
                        guesses.retain(|g| g.field != previous.field);
                        guesses.push(previous);
                    }
                }
                let tagged = Tagged {
                    choices: vec![],
                    by: crate::tagger::about(),
                    guesses,
                    retry: false,
                    bill: None,
                    paystub: None,
                };
                if let Some(made) = row.made_at {
                    self.add_guesses(row.reading, &tagged, made).await?;
                } else {
                    let mut tx = self.pool.begin().await?;
                    let changed = sqlx::query(
                        "UPDATE home_papers SET revision=gen_random_uuid()::text
                         WHERE id=$1 AND revision=$2 AND state='active'",
                    )
                    .bind(row.id)
                    .bind(row.revision)
                    .execute(&mut *tx)
                    .await?;
                    if changed.rows_affected() == 0 {
                        continue;
                    }
                    super::arranged::save(&mut tx, row.id, &paper, tagged).await?;
                    tx.commit().await?;
                }
            }
            references.push(row.id);
        }
        Ok(references)
    }

    pub(super) async fn check_discounts(&self, currency: &str, apply: bool) -> sqlx::Result<Vec<i64>> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            tagging: i64,
            reading: Option<i64>,
            made_at: DateTime<Utc>,
            value: String,
        }
        let candidates = sqlx::query_as::<_, Candidate>(
            "SELECT p.id,p.revision,t.id AS tagging,CASE WHEN a.filing_id IS NULL THEN t.reading_id END AS reading,
                    t.made_at,f.value
             FROM visible_papers p JOIN home_papers h ON h.id=p.id
             LEFT JOIN arranged_tagging a ON a.filing_id=p.id
             JOIN taggings t ON t.id=coalesce(a.line_tagging,p.tagging)
             JOIN bills b ON b.tagging_id=t.id
             JOIN effective_fields f ON f.filing_id=p.id AND f.field='amount' AND f.value IS NOT NULL AND NOT f.corrected
             WHERE p.ready=p.total AND NOT t.retry AND b.difference<>0 AND t.paystub IS NULL
               AND (a.filing_id IS NULL OR (a.finished_at IS NOT NULL AND a.line_pages>=p.total))
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE c.paper_id=h.paper_id AND c.field='amount')
               AND NOT EXISTS (SELECT FROM visible_bill_lines l WHERE l.filing_id=p.id AND l.corrected)
               AND NOT EXISTS (SELECT FROM lines l JOIN current_line_corrections c ON c.line_id=l.id WHERE l.paper_id=h.paper_id)
             ORDER BY p.id",
        ).fetch_all(&self.pool).await?;
        let mut changed = vec![];
        for c in candidates {
            let mut tx = self.pool.begin().await?;
            let paper = super::arranged::input(&mut tx, c.id, currency.to_owned()).await?;
            let Some(bill) = self
                .bill(c.tagging)
                .await?
                .filter(|b| b.told().as_ref() == Some(&c.value))
            else {
                continue;
            };
            let Some(bill) = crate::tagger::repair_discounts(&paper, bill) else {
                continue;
            };
            if apply {
                let locked = sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 AND revision=$2 AND state='active'")
                    .bind(c.id).bind(c.revision).execute(&mut *tx).await?;
                if locked.rows_affected() == 0 {
                    continue;
                }
                let mut tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "discounts".into(),
                        version: "1".into(),
                    },
                    guesses: vec![],
                    retry: false,
                    bill: Some(bill),
                    paystub: None,
                };
                if let Some(reading) = c.reading {
                    tagged.guesses = self.guesses_for(c.tagging).await?;
                    Self::save_guesses(&mut tx, reading, &tagged, c.made_at, None).await?;
                } else {
                    super::arranged::save_lines(&mut tx, c.id, &paper, &tagged).await?;
                }
                tx.commit().await?;
            }
            changed.push(c.id);
        }
        Ok(changed)
    }

    pub(super) async fn check_dates(&self, currency: &str, apply: bool) -> sqlx::Result<DateChanges> {
        let papers: Vec<Dated> = sqlx::query_as(
            "SELECT p.id,p.revision,p.reading,p.tagging,t.made_at AS made,a.filing_id IS NOT NULL AS arranged,
                    f.value,coalesce(f.corrected,false) AS corrected,t.paystub,
                    EXISTS (SELECT FROM effective_fields k WHERE k.filing_id=p.id AND k.field='kind' AND k.value='Tax form') AS tax_form
             FROM visible_papers p LEFT JOIN taggings t ON t.id=p.tagging
             LEFT JOIN arranged_tagging a ON a.filing_id=p.id
             LEFT JOIN effective_fields f ON f.filing_id=p.id AND f.field='date'
             WHERE p.ready=p.total AND (a.finished_at IS NOT NULL OR (a.filing_id IS NULL AND NOT t.retry))
               AND ((f.value IS NULL AND NOT coalesce(f.corrected,false)) OR f.value LIKE '____-__-01')
             ORDER BY p.id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut changes = DateChanges::default();
        for p in papers {
            let input = super::arranged::input(&mut *self.pool.acquire().await?, p.id, currency.to_owned()).await?;
            let Some(date) = crate::tagger::printed_date(&input) else {
                continue;
            };
            let Some(value) = date.value.as_deref().filter(|s| s.len() < 10 && !date.unsure()) else {
                continue;
            };
            if p.tax_form && value.len() == 4 {
                continue;
            }
            if let Some(old) = &p.value {
                if !old.starts_with(value) || (value.len() == 4 && !old.ends_with("-01-01")) {
                    continue;
                }
                if p.corrected {
                    if value.len() == 7 {
                        changes.corrected.push(p.id);
                    }
                    continue;
                }
            }
            if value.len() == 7 {
                changes.months.push(p.id);
            } else {
                changes.years.push(p.id);
            }
            if !apply {
                continue;
            }
            if p.arranged {
                let mut tx = self.pool.begin().await?;
                let locked = sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 AND revision=$2 AND state='active'")
                    .bind(p.id).bind(p.revision).execute(&mut *tx).await?;
                if locked.rows_affected() == 1 {
                    sqlx::query(
                        "INSERT INTO arranged_guesses(filing_id,field,state,value,place,sure)
                        VALUES($1,'date','found',$2,$3,$4) ON CONFLICT(filing_id,field) DO UPDATE SET
                        state='found',value=excluded.value,place=excluded.place,sure=excluded.sure",
                    )
                    .bind(p.id)
                    .bind(value)
                    .bind(date.place.map(Json))
                    .bind(date.sure)
                    .execute(&mut *tx)
                    .await?;
                }
                tx.commit().await?;
            } else if let (Some(tagging), Some(made)) = (p.tagging, p.made) {
                let mut guesses = self.guesses_for(tagging).await?;
                guesses.retain(|g| g.field != Field::Date);
                guesses.push(date);
                let tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "printed-date".into(),
                        version: "1".into(),
                    },
                    guesses,
                    retry: false,
                    bill: self.bill(tagging).await?,
                    paystub: p.paystub.map(|s| s.0),
                };
                self.add_guesses(p.reading, &tagged, made).await?;
            }
        }
        Ok(changes)
    }

    pub(super) async fn bill(&self, tagging: i64) -> sqlx::Result<Option<Bill>> {
        let bill: Option<BillRow> = sqlx::query_as(
            "SELECT currency, total, total_place, difference, unread, sure FROM bills WHERE tagging_id = $1",
        )
        .bind(tagging)
        .fetch_optional(&self.pool)
        .await?;
        let Some(bill) = bill else { return Ok(None) };
        let lines: Vec<LineRow> = sqlx::query_as(
            "SELECT line_id, kind, name, quantity, unit_price, amount, place, amount_place FROM bill_lines WHERE tagging_id = $1 ORDER BY number",
        )
        .bind(tagging)
        .fetch_all(&self.pool)
        .await?;
        let lines = lines.into_iter().map(|line| BillLine {
            id: Some(line.line_id),
            kind: LineKind::ALL
                .into_iter()
                .find(|k| k.name() == line.kind)
                .unwrap_or(LineKind::Item),
            name: line.name,
            quantity: line.quantity,
            unit_price: line.unit_price,
            amount: line.amount,
            place: line.place.0,
            amount_place: line.amount_place.0,
        });
        Ok(Some(Bill {
            currency: bill.currency,
            lines: lines.collect(),
            total: bill
                .total
                .zip(bill.total_place)
                .map(|(amount, place)| Printed { amount, place: place.0 }),
            difference: bill.difference,
            unread: bill.unread.0,
            sure: bill.sure,
        }))
    }

    pub async fn correct(
        &self,
        paper: i64,
        home: &str,
        field: &str,
        value: Option<&str>,
        place: Option<&Place>,
    ) -> sqlx::Result<()> {
        sqlx::query("INSERT INTO corrections (paper_id, home, field, value, place) VALUES ($1, $2, $3, $4, $5)")
            .bind(paper)
            .bind(home)
            .bind(field)
            .bind(value)
            .bind(place.map(Json))
            .execute(&self.pool)
            .await
            .map(drop)
    }

    /// The newest correction of each field.
    pub async fn corrections(&self, paper: i64, home: &str) -> sqlx::Result<BTreeMap<Field, Said>> {
        let rows: Vec<SaidRow> =
            sqlx::query_as("SELECT field, value, place FROM current_corrections WHERE paper_id = $1 AND home = $2")
                .bind(paper)
                .bind(home)
                .fetch_all(&self.pool)
                .await?;
        let said = rows.into_iter().filter_map(|(field, value, place)| {
            let field = Field::ALL.into_iter().find(|f| f.name() == field)?;
            Some((
                field,
                Said {
                    value,
                    place: place.map(|p| p.0),
                },
            ))
        });
        Ok(said.collect())
    }

    /// The papers without a finished reading that is not out of date, and those without such guesses.
    pub async fn unfinished(&self) -> sqlx::Result<(Vec<i64>, Vec<i64>)> {
        let read =
            "EXISTS (SELECT FROM readings r WHERE r.paper_id = p.id AND NOT r.abandoned AND r.finished_at IS NOT NULL
                    AND r.started_at >= p.read_after)";
        let tagged = "EXISTS (SELECT FROM taggings t JOIN readings r ON r.id = t.reading_id WHERE r.paper_id = p.id
                      AND NOT r.abandoned AND r.started_at >= p.read_after AND t.made_at >= p.tag_after)";
        let mut found = [vec![], vec![]];
        for (found, has) in found.iter_mut().zip([read, tagged]) {
            let sql = format!("SELECT id FROM papers p WHERE NOT {has} ORDER BY id");
            *found = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
                .fetch_all(&self.pool)
                .await?;
        }
        let [unread, untagged] = found;
        Ok((unread, untagged))
    }

    /// Makes all readings, or all guesses, out of date, together with the jobs for new ones. Returns for how many papers.
    pub async fn outdate(&self, readings: bool) -> sqlx::Result<usize> {
        let mut all = self.pool.begin().await?;
        let count = Self::outdate_in(&mut all, readings, None).await?;
        all.commit().await?;
        Ok(count)
    }

    /// One paper, by the number that people see. What Sonnet read stays, so asking again would be paid for nothing.
    pub async fn outdate_tagging(&self, filing: i64) -> sqlx::Result<bool> {
        let mut all = self.pool.begin().await?;
        let file: Option<Option<i64>> = sqlx::query_scalar(
            "SELECT paper_id FROM home_papers h WHERE id=$1 AND state='active'
             AND NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=h.id AND r.changes IS NOT NULL)",
        )
        .bind(filing)
        .fetch_optional(&mut *all)
        .await?;
        let Some(file) = file else { return Ok(false) };
        let files: Vec<i64> = file.into_iter().collect();
        let count = Self::outdate_in(&mut all, false, Some((&files, &[filing]))).await?;
        all.commit().await?;
        Ok(count > 0)
    }

    /// Those that were read before there were scans, and what was split or joined from them.
    pub async fn outdate_photos(&self, photos: &[i64]) -> sqlx::Result<usize> {
        let mut all = self.pool.begin().await?;
        let photos: Vec<i64> = sqlx::query_scalar(
            "SELECT id FROM papers p WHERE id=ANY($1) AND EXISTS (SELECT FROM readings r WHERE r.paper_id=p.id
                AND NOT r.abandoned AND r.started_at>=p.read_after AND r.version IN ('1','2')) ORDER BY id FOR UPDATE",
        )
        .bind(photos)
        .fetch_all(&mut *all)
        .await?;
        let arranged: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT p.filing_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
             WHERE s.paper_id=ANY($1) AND p.filing_id<>s.id",
        )
        .bind(&photos)
        .fetch_all(&mut *all)
        .await?;
        let count = Self::outdate_in(&mut all, true, Some((&photos, &arranged))).await?;
        all.commit().await?;
        Ok(count)
    }

    pub(super) async fn garbled(&self) -> sqlx::Result<Vec<Garbled>> {
        let mut pages: Vec<Garbled> = sqlx::query_as(
            "SELECT v.id,v.number,f.sha256,v.source_page,p.layout FROM visible_pages v
             JOIN home_papers s ON s.id=v.source_id JOIN papers f ON f.id=s.paper_id
             JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
             WHERE p.layout->>'source'='picture' ORDER BY v.id,v.number",
        )
        .fetch_all(&self.pool)
        .await?;
        pages.retain(|p| page_reader::is_nonsense(&p.layout.lines));
        Ok(pages)
    }

    /// Reads the files of these papers again. An answer of Sonnet stays, but not lines beside it that miss the total.
    pub(super) async fn read_again(&self, papers: &[i64]) -> Result<()> {
        let mut all = self.pool.begin().await?;
        let files: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT s.paper_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
             WHERE p.filing_id=ANY($1) AND s.paper_id IS NOT NULL",
        )
        .bind(papers)
        .fetch_all(&mut *all)
        .await?;
        Self::queue_files(&mut all, &files, None).await?;
        Ok(all.commit().await?)
    }

    pub(super) async fn read_files_again(&self, files: &[i64], selected: &[i64]) -> Result<()> {
        let mut all = self.pool.begin().await?;
        Self::queue_files(&mut all, files, Some(selected)).await?;
        Ok(all.commit().await?)
    }

    async fn queue_files(all: &mut PgConnection, files: &[i64], selected: Option<&[i64]>) -> Result<()> {
        let filings: Vec<i64> = sqlx::query_scalar(
            "SELECT DISTINCT p.filing_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id WHERE s.paper_id=ANY($1)",
        )
        .bind(files)
        .fetch_all(&mut *all)
        .await?;
        if let Some(selected) = selected {
            let active: Vec<i64> = sqlx::query_scalar(
                "SELECT id FROM home_papers WHERE id=ANY($1) AND state='active' ORDER BY id FOR UPDATE",
            )
            .bind(&filings)
            .fetch_all(&mut *all)
            .await?;
            anyhow::ensure!(
                active == selected,
                "The papers sharing these files changed. Preview again"
            );
        }
        Self::outdate_in(all, true, Some((files, &filings))).await?;
        let reread: Vec<(i64, String)> = sqlx::query_as(
            "SELECT h.id,h.home FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
             WHERE h.state='active' AND h.id=ANY($1) AND a.finished_at IS NOT NULL AND a.line_tagging IS NOT NULL",
        )
        .bind(&filings)
        .fetch_all(&mut *all)
        .await?;
        for (filing, home) in reread {
            if crate::api::lines_miss_the_total(all, &home, filing).await? {
                // Until there are new ones, the lines are those that were found in the file.
                sqlx::query("UPDATE arranged_tagging SET line_tagging=NULL,line_pages=0 WHERE filing_id=$1")
                    .bind(filing)
                    .execute(&mut *all)
                    .await?;
                Queue::add_in(all, super::ARRANGED, &filing.to_string()).await?;
            }
        }
        Ok(())
    }

    pub(crate) async fn outdate_in(
        db: &mut PgConnection,
        readings: bool,
        targets: Option<(&[i64], &[i64])>,
    ) -> sqlx::Result<usize> {
        let column = if readings { "read_after" } else { "tag_after" };
        let sql = format!(
            "UPDATE papers SET {column} = clock_timestamp() WHERE $1::bigint[] IS NULL OR id=ANY($1) RETURNING id"
        );
        let papers: Vec<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql))
            .bind(targets.map(|(files, _)| files))
            .fetch_all(&mut *db)
            .await?;
        for paper in &papers {
            ask_in(db, *paper).await?;
        }
        let arranged: Vec<i64> = sqlx::query_scalar(
            "UPDATE arranged_tagging a SET request_id=gen_random_uuid()::text,retry_since=NULL,finished_at=NULL
             FROM home_papers h WHERE h.id=a.filing_id AND h.state='active'
             AND ($1::bigint[] IS NULL OR a.filing_id=ANY($1))
             AND NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=a.filing_id AND r.changes IS NOT NULL)
             RETURNING a.filing_id",
        )
        .bind(targets.map(|(_, filings)| filings))
        .fetch_all(&mut *db)
        .await?;
        for filing in &arranged {
            Queue::add_in(db, super::ARRANGED, &filing.to_string()).await?;
        }
        Ok(papers.len() + arranged.len())
    }

    pub async fn measure(&self, sure: f32) -> sqlx::Result<Vec<Measured>> {
        sqlx::query_as(
            "WITH said AS (SELECT paper_id, field, value FROM current_corrections),
             guessed AS (
                 SELECT DISTINCT ON (r.paper_id, t.tagger, t.version, g.field) r.paper_id, t.tagger || ' ' || t.version AS by, g.field, g.value, g.sure
                 FROM guesses g JOIN taggings t ON t.id = g.tagging_id JOIN readings r ON r.id = t.reading_id
                 ORDER BY r.paper_id, t.tagger, t.version, g.field, t.made_at DESC, t.id DESC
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
