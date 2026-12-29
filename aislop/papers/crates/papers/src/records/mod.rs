//! The records service. It keeps every reading, guess and correction, and brings Paperless up to date with them.
//!
//! Paperless calls it twice for a new paper: the plugin asks for the text, and a workflow says that the paper is in.
//! Both may fail, when something is off. So the service also looks through Paperless by itself, and whatever it finds
//! without a reading or guesses becomes a job that is not forgotten before it is done.

mod settle;
mod store;

use crate::{
    paperless::{Login, Paperless, Trouble},
    serve, setting,
    wire::{Field, Guess, KINDS, Place, State as Found, amount},
};
use anyhow::Result;
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use base64::{Engine, prelude::BASE64_STANDARD};
use job_queue::{Outcome, Queue};
use page_reader::{Page, Source};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    env,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use store::Store;
use subtle::ConstantTimeEq;
use tokio::sync::Mutex as AsyncMutex;

pub const LARGEST_FILE: usize = 1 << 30;
/// The tagger sees the first pages only. The name of a manual is on its cover.
pub const TAGGED_PAGES: u32 = 5;
/// Pictures that are read while Paperless waits. A file with more is read later, so that it does not hold up the next one.
const PICTURES_AT_ONCE: usize = 8;
const LOOK_EVERY: Duration = Duration::from_secs(60);
/// Every so often the search goes through all documents and not only through the ones that changed last.
const LOOK_AT_ALL_EVERY: Duration = Duration::from_secs(3600);

const SETTLE: &str = "settle";
const READ: &str = "read";

pub struct Records {
    store: Store,
    queue: Queue,
    paperless: Paperless,
    http: reqwest::Client,
    reader: String,
    tagger: String,
    key: String,
    /// The file of the long reading that is going on, so that Paperless does not send it again for every part.
    file: AsyncMutex<Option<(i32, Bytes)>>,
    looked: Mutex<Looked>,
}

#[derive(Clone, Default)]
struct Looked {
    at: Option<Instant>,
    error: Option<String>,
    /// Files that Paperless did not take in.
    refused: Vec<Value>,
}

type Shared = Arc<Records>;

pub async fn run() -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let queue = Queue::open(store.pool()).await?;
    let login = match env::var("PAPERLESS_TOKEN") {
        Ok(token) if !token.is_empty() => Login::Token(token),
        _ => Login::Password {
            user: setting("PAPERLESS_USER")?,
            password: setting("PAPERLESS_PASSWORD")?,
        },
    };
    let records = Arc::new(Records {
        store,
        queue,
        paperless: Paperless::new(&setting("PAPERLESS_URL")?, login)?,
        http: reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(1200))
            .build()?,
        reader: setting("READER_URL")?,
        tagger: setting("TAGGER_URL")?,
        key: setting("PAPERS_KEY")?,
        file: AsyncMutex::default(),
        looked: Mutex::default(),
    });
    let hook = format!("{}/paperless/added", setting("RECORDS_URL")?.trim_end_matches('/'));
    tokio::spawn(look_for_work(records.clone(), hook));
    // Long files have a worker of their own, so letters never wait for them.
    for (kind, lease) in [(SETTLE, 1500), (SETTLE, 1500), (READ, 3000)] {
        let records = records.clone();
        tokio::spawn(async move {
            let work = |job: job_queue::Job| {
                let records = records.clone();
                async move {
                    let Ok(id) = job.key.parse() else {
                        return Outcome::Failed("not the number of a document".into());
                    };
                    // A task of its own, so that a panic is a failed job and not a dead worker.
                    let done = tokio::spawn(async move {
                        match job.kind.as_str() {
                            READ => records.read_a_part(id).await,
                            _ => records.settle(id).await.map(|()| Outcome::Done),
                        }
                    });
                    let outcome = match done.await {
                        Ok(Ok(outcome)) => outcome,
                        Ok(Err(Trouble::Outage(text))) => Outcome::Outage(text),
                        Ok(Err(Trouble::Failed(text))) => Outcome::Failed(text),
                        Err(error) => Outcome::Failed(error.to_string()),
                    };
                    if let Outcome::Outage(text) | Outcome::Failed(text) = &outcome {
                        eprintln!("document {id}: {text}");
                    }
                    outcome
                }
            };
            records.queue.work(&[kind], Duration::from_secs(lease), work).await;
        });
    }
    let app = Router::new()
        .route("/paperless/read", post(plugin_asks))
        .route("/paperless/added", post(added))
        .route("/papers/{id}", get(paper))
        .route("/papers/{id}/pages/{number}", get(page))
        .route("/papers/{id}/values/{field}", put(correct))
        .route("/problems", get(problems))
        .layer(middleware::from_fn_with_state(records.clone(), check_key))
        .route("/healthz", get(|| async { "ok" }))
        .layer(DefaultBodyLimit::max(LARGEST_FILE))
        .with_state(records);
    serve(app).await
}

/// Finds what no call told us: papers that came in while this service or something it needs was off.
async fn look_for_work(records: Shared, hook: String) {
    let mut prepared = false;
    let mut all_at: Option<Instant> = None;
    loop {
        let found = async {
            if !prepared {
                records.paperless.prepare(&hook, &records.key).await?;
                prepared = true;
            }
            let all = all_at.is_none_or(|at| at.elapsed() > LOOK_AT_ALL_EVERY);
            for page in 1.. {
                let (listed, more) = records.paperless.changed(page).await?;
                let known = records.store.unsettled(&listed).await?;
                for id in &known {
                    records.queue.ensure(SETTLE, &id.to_string()).await?;
                }
                if !more || (!all && known.len() < listed.len()) {
                    break;
                }
            }
            if all {
                all_at = Some(Instant::now());
            }
            records.paperless.refused().await
        };
        let found: Result<_, Trouble> = found.await;
        {
            let mut looked = records.looked.lock().unwrap_or_else(|e| e.into_inner());
            match found {
                Ok(refused) => {
                    *looked = Looked {
                        at: Some(Instant::now()),
                        error: None,
                        refused,
                    }
                }
                Err(trouble) => {
                    eprintln!("looking through Paperless: {trouble}");
                    looked.error = Some(trouble.to_string());
                }
            }
        }
        tokio::time::sleep(if prepared { LOOK_EVERY } else { Duration::from_secs(5) }).await;
    }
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

impl From<Trouble> for Refusal {
    fn from(trouble: Trouble) -> Self {
        let status = match trouble {
            Trouble::Outage(_) => StatusCode::SERVICE_UNAVAILABLE,
            Trouble::Failed(_) => StatusCode::UNPROCESSABLE_ENTITY,
        };
        Self(status, trouble.to_string())
    }
}

impl From<sqlx::Error> for Refusal {
    fn from(error: sqlx::Error) -> Self {
        Trouble::from(error).into()
    }
}

#[derive(Deserialize)]
struct Wanted {
    #[serde(default)]
    pdf: bool,
}

/// What the plugin puts into Paperless.
#[derive(Serialize)]
struct ForPaperless {
    text: String,
    pages: u32,
    pdf: Option<String>,
    thumbnail: Option<String>,
}

async fn plugin_asks(
    State(records): State<Shared>,
    Query(wanted): Query<Wanted>,
    headers: HeaderMap,
    file: Bytes,
) -> Result<Response, Refusal> {
    let paper = records.store.paper(&store::sha256(&file)).await?;
    let reading = match records.store.reading(paper, true).await? {
        Some(reading) => reading,
        None => {
            let look = records.look(&file).await?;
            if look.pictures.len() > PICTURES_AT_ONCE {
                return Ok((StatusCode::ACCEPTED, Json(json!({ "later": look.pictures.len() }))).into_response());
            }
            records.read(paper, &file, &look).await?
        }
    };
    let pages = records.store.pages(reading.id, u32::MAX).await?;
    let text = whole_text(&pages);
    let pdf = (wanted.pdf && pages.iter().any(|p| p.source == Source::Picture))
        .then(|| searchable(&file, &pages))
        .and_then(|made| {
            made.inspect_err(|e| eprintln!("no searchable PDF for {:?}: {e:#}", headers.get("X-Filename")))
                .ok()
        });
    Ok(Json(ForPaperless {
        text,
        pages: reading.total,
        pdf: pdf.map(|pdf| BASE64_STANDARD.encode(pdf)),
        thumbnail: reading.thumbnail.map(|t| BASE64_STANDARD.encode(t)),
    })
    .into_response())
}

#[derive(Deserialize)]
struct Added {
    id: String,
}

async fn added(State(records): State<Shared>, Json(added): Json<Added>) -> Result<StatusCode, Refusal> {
    let id: i32 = added
        .id
        .trim()
        .parse()
        .map_err(|_| Refusal(StatusCode::BAD_REQUEST, "no number of a document".into()))?;
    records.queue.add(SETTLE, &id.to_string()).await?;
    Ok(StatusCode::ACCEPTED)
}

fn unknown() -> Refusal {
    Refusal(StatusCode::NOT_FOUND, "there is no such paper".into())
}

/// A value of a paper, as the app shows it.
#[derive(Serialize)]
struct Shown {
    #[serde(flatten)]
    guess: Guess,
    unsure: bool,
    /// Where a person said it: in the app or in Paperless.
    corrected: Option<String>,
    /// What stood there before the correction.
    guessed: Option<String>,
}

async fn paper(State(records): State<Shared>, Path(id): Path<i32>) -> Result<Response, Refusal> {
    #[derive(Serialize)]
    struct Paper {
        id: i32,
        reading: Option<Value>,
        tagger: Option<Value>,
        values: Vec<Shown>,
    }
    let paper = records.store.paper_of(id).await?.ok_or_else(unknown)?;
    let reading = records.store.reading(paper, false).await?;
    let (by, guesses) = records.store.guesses(paper).await?.unzip();
    let shown = |guess: Guess| {
        (
            guess.field,
            Shown {
                unsure: guess.unsure(),
                guess,
                corrected: None,
                guessed: None,
            },
        )
    };
    let mut values: BTreeMap<Field, Shown> = guesses.unwrap_or_default().into_iter().map(shown).collect();
    for (field, said) in records.store.corrections(paper).await? {
        let guessed = values.remove(&field).and_then(|shown| shown.guess.value);
        let state = if said.value.is_some() {
            Found::Found
        } else {
            Found::None
        };
        let guess = Guess {
            field,
            state,
            value: said.value,
            sure: 1.0,
            place: said.place,
        };
        values.insert(
            field,
            Shown {
                guess,
                unsure: false,
                corrected: Some(said.source),
                guessed,
            },
        );
    }
    let reading =
        reading.map(|r| json!({ "name": r.reader, "version": r.version, "pages": r.total, "finished": r.finished }));
    Ok(Json(Paper {
        id,
        reading,
        tagger: by,
        values: values.into_values().collect(),
    })
    .into_response())
}

async fn page(State(records): State<Shared>, Path((id, number)): Path<(i32, u32)>) -> Result<Json<Page>, Refusal> {
    let paper = records.store.paper_of(id).await?.ok_or_else(unknown)?;
    let reading = records.store.reading(paper, false).await?.ok_or_else(unknown)?;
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
    Path((id, field)): Path<(i32, Field)>,
    Json(correction): Json<Correction>,
) -> Result<StatusCode, Refusal> {
    let value = correction.value.map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
    match &value {
        Some(value) => check(field, value),
        None if field == Field::Title => Err("every paper has a title"),
        None => Ok(()),
    }
    .map_err(|why| Refusal(StatusCode::BAD_REQUEST, why.into()))?;
    let value = value.map(|v| match v.split_at_checked(3) {
        Some((currency, number)) if field == Field::Amount => amount(currency, number),
        _ => v,
    });
    let paper = records.store.paper_of(id).await?.ok_or_else(unknown)?;
    records
        .store
        .correct(paper, field.name(), value.as_deref(), correction.place.as_ref(), "app")
        .await?;
    for id in records.store.documents_of(paper).await? {
        records.queue.add(SETTLE, &id.to_string()).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

fn check(field: Field, value: &str) -> Result<(), &'static str> {
    let fine = match field {
        Field::Date | Field::Due => value.parse::<chrono::NaiveDate>().is_ok(),
        Field::Amount => {
            let (currency, number) = value.split_at_checked(3).unwrap_or(("", value));
            let whole = number
                .split_once('.')
                .map_or(number, |(whole, cents)| if cents.len() == 2 { whole } else { "" });
            currency.len() == 3
                && currency.bytes().all(|c| c.is_ascii_uppercase())
                && !whole.is_empty()
                && number.bytes().all(|c| c.is_ascii_digit() || c == b'.')
        }
        Field::Kind => KINDS.contains(&value),
        Field::Summary => value.len() <= 2000,
        _ => value.chars().count() <= 127,
    };
    fine.then_some(()).ok_or("the value has not the form this field needs")
}

/// Everything that is not as it should be. Nothing that stays unread or untagged may be missing here.
async fn problems(State(records): State<Shared>) -> Result<Json<Value>, Refusal> {
    let looked = records.looked.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let (unread, untagged) = records.store.unfinished().await?;
    let troubles: Vec<Value> = records.queue.troubles().await?.into_iter().map(|t| {
        json!({ "document": t.key.parse::<i32>().ok(), "work": t.kind, "error": t.error, "given_up": t.given_up, "since": t.added_at })
    }).collect();
    Ok(Json(json!({
        "unread": unread,
        "untagged": untagged,
        "troubles": troubles,
        "refused_by_paperless": looked.refused,
        "paperless": { "error": looked.error, "seconds_since_last_look": looked.at.map(|at| at.elapsed().as_secs()) },
    })))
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

fn whole_text(pages: &[Page]) -> String {
    pages
        .iter()
        .map(text)
        .collect::<Vec<_>>()
        .join("\n\n")
        .trim()
        .replace('\0', "")
}

pub fn searchable(file: &[u8], pages: &[Page]) -> Result<Vec<u8>> {
    let lines = pages.iter().filter(|p| p.source == Source::Picture).map(|page| {
        let lines = page.lines.iter().map(|l| text_layer::Line {
            text: &l.text,
            quad: l.quad,
            edges: &l.edges,
        });
        (page.number, lines.collect())
    });
    text_layer::searchable(file, &lines.collect())
}

pub async fn again(what: &str) -> Result<()> {
    let store = Store::open(&setting("DATABASE_URL")?).await?;
    let queue = Queue::open(store.pool()).await?;
    let documents = store.outdate(what == "reading").await?;
    for id in &documents {
        queue.add(SETTLE, &id.to_string()).await?;
    }
    println!("{} papers will be done again by the records service", documents.len());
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_correction_needs_the_form_of_its_field() {
        for (field, value) in [
            (Field::Date, "2026-12-17"),
            (Field::Amount, "USD286.40"),
            (Field::Amount, "JPY8642"),
            (Field::Kind, "Manual"),
            (Field::Sender, "みなと市役所"),
        ] {
            assert_eq!(check(field, value), Ok(()), "{value}");
        }
        for (field, value) in [
            (Field::Date, "12/17/2026"),
            (Field::Amount, "$286.40"),
            (Field::Amount, "USD286.4"),
            (Field::Amount, "USD"),
            (Field::Kind, "Bil"),
        ] {
            assert!(check(field, value).is_err(), "{value}");
        }
    }
}
