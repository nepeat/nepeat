//! The records service. It takes papers in, has them read and tagged, and keeps every reading, guess and correction.
//!
//! A paper and the job for it are noted together, so whatever is off, or stops in the middle, is done later.

pub(crate) mod arranged;
mod marks;
pub(crate) mod names;
mod numbers;
mod read;
pub(crate) mod scans;
pub(crate) mod store;
#[cfg(test)]
mod tests;
pub(crate) mod tiles;

use crate::{
    api::uploads::parts::{self, JOIN, LETTER},
    files::{self, Files},
    home_currency, serve, setting,
    wire::{Bill, Field, Guess, KINDS, LARGEST_FILE, Place, State as Found, money, parse_money},
};
use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use job_queue::{Outcome, Queue};
use page_reader::Page;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt, sync::Arc, time::Duration};
use store::Store;
use subtle::ConstantTimeEq;
use tokio::sync::Mutex;

/// The tagger sees the first pages only. The name of a manual is on its cover.
pub const TAGGED_PAGES: u32 = 5;
/// Pictures that are read in one go. A file with more is read in parts, so that it does not hold up the next one.
const PICTURES_AT_ONCE: usize = 8;

/// Has a paper read and tagged. The key is its number.
pub const PAPER: &str = "paper";
const ARRANGED: &str = "arranged";
/// Reads a long file part by part. The key is the same, and the job above asks for it.
const LONG: &str = "long";

/// How long after a crash somebody else goes on with its jobs.
const LEASE: Duration = Duration::from_secs(60);

/// Whose corrections this service keeps and shows.
const HOME: &str = "home";

pub struct Records {
    store: Store,
    queue: Queue,
    files: Arc<dyn Files>,
    http: reqwest::Client,
    reader: String,
    tagger: String,
    key: String,
    home_currency: String,
    /// The long file that is being read, so that it is not fetched again for every part.
    file: Mutex<Option<(i64, Bytes)>>,
    /// Whose turn it is with the reader. Turns go in the order in which they were asked for, and a paper has one for all
    /// its questions, so it waits for one part of a long file and not for two.
    turn: Mutex<()>,
}

type Shared = Arc<Records>;

/// Why something did not work. An outage is waited for, a failure is tried a few times.
#[derive(Debug)]
pub(crate) enum Trouble {
    Outage(String),
    Failed(String),
    Rejected(String),
}

impl fmt::Display for Trouble {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::Outage(text) | Self::Failed(text) | Self::Rejected(text)) = self;
        f.write_str(text)
    }
}

impl From<Trouble> for Outcome {
    fn from(error: Trouble) -> Self {
        match error {
            Trouble::Outage(text) => Self::Outage(text),
            Trouble::Failed(text) => Self::Failed(text),
            Trouble::Rejected(text) => Self::Rejected(text),
        }
    }
}

impl From<sqlx::Error> for Trouble {
    fn from(error: sqlx::Error) -> Self {
        Self::Outage(format!("the database: {error}"))
    }
}

pub async fn run() -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let records = Arc::new(Records {
        queue: Queue::open(store.pool()).await?,
        files: files::open(store.pool())?,
        store,
        http: reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(1200))
            .build()?,
        reader: setting("READER_URL")?,
        tagger: setting("TAGGER_URL")?,
        key: setting("PAPERS_KEY")?,
        home_currency: home_currency()?,
        file: Mutex::default(),
        turn: Mutex::default(),
    });
    // Long files have a worker of their own, so letters never wait for them.
    arranged::resume(&records.store.pool(), &records.queue).await?;
    if crate::retention::enabled() {
        let records = records.clone();
        tokio::spawn(async move {
            crate::retention::run(records.store.pool(), &records.file).await;
        });
    }
    for kinds in [&[PAPER, ARRANGED][..], &[PAPER, ARRANGED], &[LONG], &[JOIN], &[LETTER]] {
        let records = records.clone();
        tokio::spawn(async move {
            let work = |job: job_queue::Job| {
                let records = records.clone();
                async move {
                    let (kind, key) = (job.kind.clone(), job.key.clone());
                    // A task of its own, so that a panic is a failed job and not a dead worker.
                    let done = tokio::spawn(async move {
                        if kind == JOIN || kind == LETTER {
                            return records.make_of_photos(&key, kind == JOIN).await;
                        }
                        let paper = key
                            .parse()
                            .map_err(|_| Trouble::Failed("the key is no number".into()))?;
                        match kind.as_str() {
                            LONG => records.read_a_part(paper).await,
                            ARRANGED => records.tag_arranged(paper).await,
                            _ => records.understand(paper).await,
                        }
                    });
                    let outcome = match done.await {
                        Ok(result) => result.unwrap_or_else(Outcome::from),
                        Err(_) => Outcome::Failed("the work on it broke off".into()),
                    };
                    if let Outcome::Outage(text) | Outcome::Failed(text) | Outcome::Rejected(text) = &outcome {
                        eprintln!("{} {}: {text}", job.kind, job.key);
                    }
                    outcome
                }
            };
            records.queue.work(kinds, LEASE, work).await;
        });
    }
    let app = Router::new()
        .route("/papers", post(add))
        .route("/papers/{id}", get(paper))
        .route("/papers/{id}/pages/{number}", get(page))
        .route("/papers/{id}/values/{field}", put(correct))
        .route("/problems", get(problems))
        .layer(middleware::from_fn_with_state(records.clone(), check_key))
        .route("/healthz", get(|| async { "ok" }))
        .route("/metrics", get(metrics))
        .layer(DefaultBodyLimit::max(LARGEST_FILE))
        .with_state(records);
    serve(app).await
}

impl Records {
    async fn make_of_photos(&self, upload: &str, is_long: bool) -> Result<Outcome, Trouble> {
        let reader = is_long.then_some((&self.http, self.reader.as_str()));
        parts::make(&self.store.pool(), self.files.as_ref(), reader, upload)
            .await
            .map(|()| Outcome::Done)
    }
}

async fn metrics(State(records): State<Shared>) -> Result<impl IntoResponse, StatusCode> {
    let count: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM jobs j WHERE given_up AND NOT EXISTS (
            SELECT FROM home_papers h WHERE j.kind IN ('paper','long') AND h.paper_id::text=j.key
            GROUP BY h.paper_id HAVING bool_and(h.state='deleted')
         )",
    )
    .fetch_one(&records.store.pool())
    .await
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    Ok((
        [(axum::http::header::CONTENT_TYPE, "text/plain; version=0.0.4")],
        format!("# TYPE papers_jobs_given_up gauge\npapers_jobs_given_up {count}\n"),
    ))
}

async fn check_key(State(records): State<Shared>, request: Request, next: Next) -> Response {
    let given = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|x| x.to_str().ok())
        .and_then(|x| x.strip_prefix("Bearer "));
    if given.is_some_and(|given| given.as_bytes().ct_eq(records.key.as_bytes()).into()) {
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

struct Refusal(StatusCode, String);

impl IntoResponse for Refusal {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<sqlx::Error> for Refusal {
    fn from(error: sqlx::Error) -> Self {
        Self(StatusCode::SERVICE_UNAVAILABLE, format!("the database: {error}"))
    }
}

fn unknown() -> Refusal {
    Refusal(StatusCode::NOT_FOUND, "there is no such paper".into())
}

/// Whoever gets a number back can throw the file away here: it is kept, and will be read.
async fn add(State(records): State<Shared>, file: Bytes) -> Result<Response, Refusal> {
    if page_reader::media_type(&file).is_none() {
        let why = "only PDF, JPEG, PNG and WebP can be read";
        return Err(Refusal(StatusCode::UNSUPPORTED_MEDIA_TYPE, why.into()));
    }
    let mut tx = records.store.pool().begin().await?;
    let kept = records.files.put_in(&mut tx, file).await;
    let sha256 =
        kept.map_err(|error| Refusal(StatusCode::SERVICE_UNAVAILABLE, format!("the file store: {error:#}")))?;
    let id = Store::register(&mut tx, &sha256).await?;
    tx.commit().await?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "id": id }))).into_response())
}

/// A value of a paper, as an app shows it.
#[derive(Serialize)]
struct Shown {
    #[serde(flatten)]
    guess: Guess,
    unsure: bool,
    corrected: bool,
    /// What stood there before the correction.
    guessed: Option<String>,
}

#[derive(Serialize)]
struct ShownBill {
    #[serde(flatten)]
    bill: Bill,
    unsure: bool,
}

async fn paper(State(records): State<Shared>, Path(id): Path<i64>) -> Result<Response, Refusal> {
    #[derive(Serialize)]
    struct Paper {
        id: i64,
        sha256: String,
        reading: Option<Value>,
        tagger: Option<Value>,
        values: Vec<Shown>,
        bill: Option<ShownBill>,
    }
    let sha256 = records.store.sha256_of(id).await?.ok_or_else(unknown)?;
    let reading = records.store.reading(id, false).await?;
    let (by, guesses, bill) = match records.store.guesses(id).await? {
        Some((by, guesses, bill)) => (Some(by), guesses, bill),
        None => (None, vec![], None),
    };
    let shown = |guess: Guess| {
        let unsure = guess.unsure();
        let shown = Shown {
            guess,
            unsure,
            corrected: false,
            guessed: None,
        };
        (shown.guess.field, shown)
    };
    let mut values: BTreeMap<Field, Shown> = guesses.into_iter().map(shown).collect();
    for (field, said) in records.store.corrections(id, HOME).await? {
        let guessed = values.remove(&field).and_then(|shown| shown.guess.value);
        let guess = Guess {
            field,
            state: if said.value.is_some() {
                Found::Found
            } else {
                Found::None
            },
            value: said.value,
            sure: 1.0,
            place: said.place,
        };
        let shown = Shown {
            guess,
            unsure: false,
            corrected: true,
            guessed,
        };
        values.insert(field, shown);
    }
    // Lines that came to the guessed total do not come to the one a person knows better.
    let total = values.get(&Field::Amount).filter(|shown| shown.corrected);
    let total = total.map(|shown| shown.guess.value.clone());
    let reading = reading.map(|r| {
        json!({ "name": r.reader, "version": r.version, "pages": r.total, "ready": r.ready, "finished": r.finished })
    });
    Ok(Json(Paper {
        id,
        sha256,
        reading,
        tagger: by,
        values: values.into_values().collect(),
        bill: bill.map(|bill| ShownBill {
            unsure: bill.unsure() || total.is_some_and(|total| total != bill.told()),
            bill,
        }),
    })
    .into_response())
}

async fn page(State(records): State<Shared>, Path((id, number)): Path<(i64, u32)>) -> Result<Json<Page>, Refusal> {
    let reading = records.store.reading(id, false).await?.ok_or_else(unknown)?;
    Ok(Json(records.store.page(reading.id, number).await?.ok_or_else(unknown)?))
}

#[derive(Deserialize)]
struct Correction {
    /// Empty when the paper has no such value.
    value: Option<String>,
    place: Option<Place>,
}

async fn correct(
    State(records): State<Shared>,
    Path((id, field)): Path<(i64, Field)>,
    Json(correction): Json<Correction>,
) -> Result<StatusCode, Refusal> {
    let value = correction.value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    match &value {
        Some(value) => check(field, value),
        None if field == Field::Title => Err("every paper has a title"),
        None => Ok(()),
    }
    .map_err(|why| Refusal(StatusCode::BAD_REQUEST, why.into()))?;
    let value = value.map(|v| match parse_money(&v) {
        Some((currency, minor)) if matches!(field, Field::Amount | Field::Gross) => money(currency, minor),
        _ => v,
    });
    records.store.sha256_of(id).await?.ok_or_else(unknown)?;
    let place = correction.place.as_ref();
    records
        .store
        .correct(id, HOME, field.name(), value.as_deref(), place)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) fn check(field: Field, value: &str) -> Result<(), &'static str> {
    let fine = match field {
        Field::Date | Field::Due | Field::Ends => value.parse::<crate::date::Date>().is_ok(),
        Field::Amount | Field::Gross => parse_money(value).is_some(),
        Field::Kind => KINDS.contains(&value),
        Field::Summary | Field::Words => value.len() <= 2000,
        Field::Message => value.len() <= 32000,
        Field::Recipient => value.len() <= 1000,
        _ => value.chars().count() <= 127,
    };
    fine.then_some(()).ok_or("the value has not the form this field needs")
}

/// Everything that is not as it should be. Nothing that stays unread or untagged may be missing here.
async fn problems(State(records): State<Shared>) -> Result<Json<Value>, Refusal> {
    let (unread, untagged) = records.store.unfinished().await?;
    let troubles = records.queue.troubles().await?.into_iter().map(|t| {
        // What was split or joined has a number of its own, which is not that of a file.
        let name = if t.kind == ARRANGED { ARRANGED } else { "paper" };
        json!({ (name): t.key.parse::<i64>().ok(), "error": t.error, "given_up": t.given_up, "since": t.added_at })
    });
    let troubles: Vec<Value> = troubles.collect();
    Ok(Json(
        json!({ "unread": unread, "untagged": untagged, "troubles": troubles }),
    ))
}

/// The text of a page, with a row of a table in one line.
pub fn text(page: &Page) -> String {
    let mut out = String::new();
    let mut row = None;
    for line in &page.lines {
        if row.is_some() {
            out.push(if row == Some(line.row) { ' ' } else { '\n' });
        }
        out.push_str(&line.text);
        row = Some(line.row);
    }
    out
}

pub async fn again(what: &str) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    Queue::open(store.pool()).await?;
    let papers = if what == "photos" {
        upgraded_reader().await?;
        let photos = crate::api::photos::backfill(&store.pool(), files::open(store.pool())?.as_ref()).await?;
        store.outdate_photos(&photos).await?
    } else {
        store.outdate(what == "reading").await?
    };
    println!("{papers} papers will be done again by the records service");
    Ok(())
}

async fn upgraded_reader() -> Result<String> {
    let reader = setting("READER_URL")?;
    let about: crate::wire::About = reqwest::get(format!("{reader}/healthz"))
        .await?
        .error_for_status()?
        .json()
        .await?;
    anyhow::ensure!(
        about == crate::reader::about(),
        "Upgrade the reader before re-reading photos"
    );
    Ok(reader)
}

/// Without papers it only shows what a new reading would give.
pub async fn garbled(papers: &[i64]) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let reader = upgraded_reader().await?;
    let found = store.garbled().await?;
    if !papers.is_empty() {
        Queue::open(store.pool()).await?;
        for id in papers {
            anyhow::ensure!(found.iter().any(|p| p.id == *id), "the text of paper {id} makes sense");
        }
        store.read_again(papers).await?;
        println!("{} papers will be read again by the records service", papers.len());
        return Ok(());
    }
    let (files, http, currency) = (files::open(store.pool())?, reqwest::Client::new(), home_currency()?);
    for paper in found.chunk_by(|a, b| a.id == b.id) {
        let id = paper[0].id;
        let mut input = arranged::input(&mut *store.pool().acquire().await?, id, currency.clone()).await?;
        let mut seen = false;
        for old in paper {
            let file = files.original(&old.sha256).await?.context("the file is gone")?;
            let read: crate::wire::Read = http
                .post(format!("{reader}/read?from={0}&to={0}", old.source_page))
                .body(file)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            let mut page = read.pages.into_iter().next().context("the reader gave no page")?;
            page.number = old.number as u32;
            let [(before, sure), (after, surer)] = [&old.layout.lines, &page.lines].map(|l| page_reader::legibility(l));
            println!(
                "paper {id} page {}: {before} letters, {sure:.2} sure; new {after} letters, {surer:.2} sure",
                old.number
            );
            if let Some(place) = input.pages.iter_mut().find(|p| p.number == page.number) {
                *place = page;
                seen = true;
            }
        }
        let bill = match crate::tagger::answer(&input).bill {
            _ if !seen => "the tagger does not see these pages",
            Some(bill) if bill.adds_up() => "the new lines come to the total",
            Some(_) => "the new lines do not come to the total",
            None => "no bill",
        };
        println!("paper {id}: {bill}");
    }
    println!("{} pages make no sense", found.len());
    Ok(())
}

pub async fn tag_again(paper: i64) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    Queue::open(store.pool()).await?;
    anyhow::ensure!(
        store.outdate_tagging(paper).await?,
        "Paper {paper} does not exist, was deleted, or has an answer from Sonnet that stays"
    );
    println!("paper {paper} will be tagged again by the records service");
    Ok(())
}

pub async fn pay_slips(apply: bool) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let report = store.check_pay_slips(&home_currency()?, apply).await?;
    let action = if apply { "saved" } else { "would save" };
    println!(
        "{action} {} paystubs: {} proved, {} unsure",
        report.recognized,
        report.proved,
        report.recognized - report.proved
    );
    for (check, count) in report.failed {
        println!("{check}: {count}");
    }
    for id in report.differs {
        println!("paper {id}: the corrected net pay differs");
    }
    Ok(())
}

pub async fn references(apply: bool) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let papers = store.check_references(&home_currency()?, apply).await?;
    for id in &papers {
        println!("paper {id}");
    }
    let action = if apply { "saved" } else { "would save" };
    println!("{action} {} references", papers.len());
    Ok(())
}

pub async fn discounts(apply: bool) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let papers = store.check_discounts(&home_currency()?, apply).await?;
    for id in &papers {
        println!("paper {id}");
    }
    let action = if apply { "saved" } else { "would save" };
    println!("{action} {} bills", papers.len());
    Ok(())
}

pub async fn numbers(apply: bool) -> Result<()> {
    let pool = sqlx::PgPool::connect(&setting("DATABASE_URL")?).await?;
    let counts = numbers::check(&pool, apply).await?;
    let action = if apply { "saved" } else { "would save" };
    println!(
        "{} bills and receipts: {} existing numbers, {} corrections, {action} {} numbers, {} left empty",
        counts.checked,
        counts.existing,
        counts.corrected,
        counts.found,
        counts.checked - counts.existing - counts.corrected - counts.found
    );
    Ok(())
}

pub async fn dates(apply: bool) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let changes = store.check_dates(&home_currency()?, apply).await?;
    let action = if apply { "saved" } else { "would save" };
    for (label, ids) in [
        (format!("{action} months"), changes.months),
        (format!("{action} years"), changes.years),
        (
            "unchanged corrections on the first with only a month printed".into(),
            changes.corrected,
        ),
    ] {
        println!("{label}: {} papers {ids:?}", ids.len());
    }
    Ok(())
}

pub async fn names(chosen: Option<(&str, &str, &str)>, apply: bool) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let chosen = chosen
        .map(|(name, from, to)| {
            let field = crate::tagger::names::FIELDS.into_iter().find(|f| f.name() == name);
            Ok::<_, anyhow::Error>((field.context("the field is sender, maker or model")?, from, to))
        })
        .transpose()?;
    let found = store.check_names(chosen, apply).await?;
    for j in &found.joins {
        let kept = match j.kept {
            0 => String::new(),
            n => format!(", {n} corrected by a person keep it"),
        };
        println!("{}: {:?} -> {:?}, papers {:?}{kept}", j.field, j.from, j.to, j.papers);
    }
    if !found.alike.is_empty() {
        println!("look alike and stay apart, unless joined with: again names join FIELD FROM TO --apply");
    }
    for (field, (a, n), (b, m)) in &found.alike {
        println!("{field}: {a:?} ({n}) and {b:?} ({m})");
    }
    let action = if apply { "joined" } else { "would join" };
    println!("{action} {} spellings", found.joins.len());
    Ok(())
}

/// Corrections are the right answers that people gave us. This counts how often each version had guessed them.
pub async fn measure() -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    println!(
        "{:24}{:10}{:>10}{:>8}{:>18}",
        "tagger", "field", "corrected", "right", "sure and wrong"
    );
    for m in store.measure(crate::wire::SURE).await? {
        println!(
            "{:24}{:10}{:>10}{:>8}{:>18}",
            m.by, m.field, m.corrected, m.right, m.sure_and_wrong
        );
    }
    Ok(())
}
