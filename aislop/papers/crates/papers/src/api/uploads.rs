use super::{Failure, Home, INVALID, Result, UNAVAILABLE, catalog, files::filename};
use crate::files::{UPLOAD, blocking};
use axum::{
    Json,
    extract::{Extension, Multipart, Path, Request, State, multipart::MultipartError},
    http::StatusCode,
    middleware::Next,
    response::Response,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{Value, json};
use sign_in::{Connection, SignedIn};
use sqlx::{FromRow, PgConnection};
use std::{sync::Arc, time::Duration};
use tokio::{sync::Semaphore, time::timeout};

pub(crate) mod parts;

pub(super) const AT_ONCE: usize = 3;
/// Traefik waits as long for a whole request.
pub(super) const LONGEST: Duration = Duration::from_secs(5 * 60);

pub(super) const SLOW: Failure = Failure(StatusCode::SERVICE_UNAVAILABLE, "The upload took too long");

/// Whoever sends something in, asked again after it is here and until it is kept.
pub(super) enum Sender {
    /// Everybody, when there is no door.
    Anybody,
    FileIn,
    Person(SignedIn),
    /// With the number that the upload gets.
    Program(Connection, String),
}

#[derive(Clone)]
pub(super) struct FileIn;

impl Sender {
    fn gone(&self) -> Failure {
        let text = match self {
            Self::Program(..) => "This connection has ended",
            _ => "Sign in to see papers",
        };
        Failure(StatusCode::UNAUTHORIZED, text)
    }

    async fn check(&self) -> Result<()> {
        let is_there = match self {
            Self::Anybody | Self::FileIn => true,
            Self::Person(signed) => signed.is_not_revoked().await?,
            Self::Program(connection, _) => connection.is_active().await?,
        };
        is_there.then_some(()).ok_or(self.gone())
    }

    async fn hold(&self, db: &mut PgConnection) -> Result<()> {
        let is_there = match self {
            Self::Anybody | Self::FileIn => true,
            Self::Person(signed) => signed.hold(db).await?,
            Self::Program(connection, _) => connection.hold(db).await?,
        };
        is_there.then_some(()).ok_or(self.gone())
    }
}

struct File {
    name: String,
    media: &'static str,
    content: axum::body::Bytes,
}

struct Stored {
    hash: String,
    name: String,
    media: &'static str,
}

impl File {
    async fn reserve(db: &mut PgConnection, files: Vec<&File>) -> Result<()> {
        if files.len() > 1 {
            let hashes: Vec<_> = files.iter().map(|f| crate::files::sha256(&f.content)).collect();
            crate::files::reserve(db, &hashes).await?;
        }
        Ok(())
    }

    async fn keep(self, home: &Home, db: &mut PgConnection) -> Result<Stored> {
        let hash = home.files.put_in(db, self.content).await.map_err(|error| {
            eprintln!("the file store: {error:#}");
            UNAVAILABLE
        })?;
        Ok(Stored {
            hash,
            name: self.name,
            media: self.media,
        })
    }
}

const UNREADABLE: Failure = Failure(StatusCode::UNSUPPORTED_MEDIA_TYPE, "One of the photos cannot be read");
const MAX_PHOTOS: usize = 200;
const TOO_MANY_PHOTOS: Failure = Failure(
    StatusCode::PAYLOAD_TOO_LARGE,
    "Split the photos into groups of up to 200.",
);

fn photo_error(error: anyhow::Error) -> Failure {
    if error.is::<super::photos::TooLarge>() {
        Failure(
            StatusCode::PAYLOAD_TOO_LARGE,
            "The PDF would exceed 128 MiB. Split the photos into smaller letters.",
        )
    } else {
        UNREADABLE
    }
}

fn multipart_error(e: MultipartError) -> Failure {
    Failure(e.status(), "Could not read the upload")
}

struct Input {
    file: File,
    original: Option<File>,
}

impl Input {
    fn original(self) -> File {
        self.original.unwrap_or(self.file)
    }
}

fn assemble(mut files: Vec<Input>) -> anyhow::Result<(File, Vec<File>)> {
    if files.len() == 1 {
        return Ok((files.remove(0).original(), vec![]));
    }
    let pictures: Vec<&[u8]> = files.iter().map(|f| f.file.content.as_ref()).collect();
    let pdf = File {
        name: "scan.pdf".into(),
        media: "application/pdf",
        content: super::photos::document(&pictures, None)?.into(),
    };
    Ok((pdf, files.into_iter().map(Input::original).collect()))
}

#[tokio::test]
async fn both_places_follow_the_work_until_it_finishes() {
    let all = Arc::new(Semaphore::new(1));
    let own = Arc::new(Semaphore::new(1));
    let place = Arc::new((
        all.clone().try_acquire_owned().unwrap(),
        Some(own.clone().try_acquire_owned().unwrap()),
    ));
    let (started, working) = tokio::sync::oneshot::channel();
    let (finish, wait) = std::sync::mpsc::channel();
    let request = tokio::spawn(UPLOAD.scope(place, async move {
        blocking(move || {
            started.send(()).unwrap();
            wait.recv().unwrap();
        })
        .await
        .unwrap();
    }));
    working.await.unwrap();
    request.abort();
    assert!(request.await.is_err());
    assert_eq!((all.available_permits(), own.available_permits()), (0, 0));
    finish.send(()).unwrap();
    let _again = (all.acquire().await.unwrap(), own.acquire().await.unwrap());
}

pub(super) async fn few_at_once(
    State(places): State<Arc<Semaphore>>,
    request: Request,
    next: Next,
) -> Result<Response> {
    let busy = Failure(
        StatusCode::TOO_MANY_REQUESTS,
        "Other papers are arriving. Try again in a minute.",
    );
    let place = places.try_acquire_owned().map_err(|_| busy)?;
    timeout(LONGEST, UPLOAD.scope(Arc::new((place, None)), next.run(request)))
        .await
        .map_err(|_| SLOW)
}

pub(super) async fn upload(
    State(home): State<Home>,
    signed: Option<Extension<SignedIn>>,
    file_in: Option<Extension<FileIn>>,
    form: Multipart,
) -> Result<(StatusCode, Json<Value>)> {
    let sender = match (signed, &file_in) {
        (Some(Extension(person)), _) => Sender::Person(person),
        (None, Some(_)) => Sender::FileIn,
        _ => Sender::Anybody,
    };
    let job = take(&home, form, &sender).await?;
    Ok((StatusCode::ACCEPTED, status(State(home), Path(job), file_in).await?))
}

/// The day at home when an email was sent, from a day or from a time with its zone.
pub(super) async fn sent_on(home: &Home, when: &str) -> Result<NaiveDate> {
    const WRONG: Failure = Failure(
        StatusCode::BAD_REQUEST,
        "emailed is the day an email was sent, or the time with its zone",
    );
    let day = match when.parse::<NaiveDate>() {
        Ok(day) if when.len() == 10 => day,
        _ => {
            let time = DateTime::parse_from_rfc3339(when).map_err(|_| WRONG)?.to_utc();
            sqlx::query_scalar("SELECT ($1::timestamptz AT TIME ZONE $2)::date")
                .bind::<DateTime<Utc>>(time)
                .bind(&home.zone)
                .fetch_one(&home.pool)
                .await?
        }
    };
    let known = NaiveDate::from_ymd_opt(1971, 1, 1).is_some_and(|first| first <= day) && day <= home.today().await?;
    known.then_some(day).ok_or(WRONG)
}

/// The same file can come in several emails. The first of them is the nearest to what the paper is about.
async fn note_email(db: &mut PgConnection, filing: i64, day: Option<NaiveDate>) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO email_days(filing_id,day) SELECT $1,$2 WHERE $2 IS NOT NULL
         ON CONFLICT(filing_id) DO UPDATE SET day=excluded.day,batch=NULL WHERE excluded.day<=email_days.day",
    )
    .bind(filing)
    .bind(day)
    .execute(db)
    .await
    .map(drop)
}

/// What an upload said about its email stays with it, also when the paper has the day from elsewhere or the photos come later.
async fn wait_with(db: &mut PgConnection, job: &str, day: Option<NaiveDate>) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT INTO upload_emails SELECT $1,$2 WHERE $2 IS NOT NULL
         ON CONFLICT(job) DO UPDATE SET day=least(upload_emails.day,excluded.day)",
    )
    .bind(job)
    .bind(day)
    .execute(db)
    .await
    .map(drop)
}

/// Keeps what is in the form and returns the number of the upload.
pub(super) async fn take(home: &Home, mut form: Multipart, sender: &Sender) -> Result<String> {
    let mut files: Vec<Input> = vec![];
    let mut photos = 0;
    let mut starts: Option<Vec<usize>> = None;
    let mut parts = parts::Form::default();
    let mut emailed = None;
    while let Some(part) = form.next_field().await.map_err(multipart_error)? {
        if let Some(name @ ("long_page" | "job" | "more" | "first")) = part.name()
            && part.file_name().is_none()
        {
            let name = name.to_owned();
            parts.set(&name, &part.text().await.map_err(multipart_error)?)?;
            continue;
        }
        if part.name() == Some("emailed") && emailed.is_none() && part.file_name().is_none() {
            emailed = Some(sent_on(home, &part.text().await.map_err(multipart_error)?).await?);
            continue;
        }
        if part.name() == Some("starts") && starts.is_none() && part.file_name().is_none() {
            starts = Some(serde_json::from_slice(&part.bytes().await.map_err(multipart_error)?).map_err(|_| INVALID)?);
            continue;
        }
        let original = part.name() == Some("original") && !matches!(sender, Sender::Program(..));
        if !original && part.name() != Some("file") {
            return Err(INVALID);
        }
        let name = filename(part.file_name().ok_or(INVALID)?);
        let content = part.bytes().await.map_err(multipart_error)?;
        // By what is in it, as the reader does. Some phones do not say what they send.
        let media = page_reader::media_type(&content).ok_or(Failure(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Expected a PDF, PNG, JPEG or WebP",
        ))?;
        let file = File { name, media, content };
        if original {
            let input = files.last_mut().ok_or(INVALID)?;
            if media == "application/pdf" || input.file.media != "image/jpeg" || input.original.is_some() {
                return Err(INVALID);
            }
            input.original = Some(file);
        } else {
            if media != "application/pdf" {
                photos += 1;
                if photos > MAX_PHOTOS {
                    return Err(TOO_MANY_PHOTOS);
                }
            }
            files.push(Input { file, original: None });
        }
    }
    let starts = starts.unwrap_or_default();
    if parts.is_set() {
        if !starts.is_empty() || files.iter().any(|f| f.file.media == "application/pdf") {
            return Err(INVALID);
        }
        let photos = files.into_iter().map(Input::original).collect();
        return parts.take(home, photos, sender, emailed).await;
    }
    if files.is_empty()
        || starts.windows(2).any(|w| w[0] >= w[1])
        || starts.iter().any(|i| !(2..=files.len()).contains(i))
    {
        return Err(INVALID);
    }
    let bytes: usize = files.iter().map(|input| input.file.content.len()).sum();
    let mut groups: Vec<Vec<Input>> = vec![];
    for (i, input) in files.into_iter().enumerate() {
        if input.file.media == "application/pdf"
            || starts.binary_search(&(i + 1)).is_ok()
            || groups.last().is_none_or(|g| g[0].file.media == "application/pdf")
        {
            groups.push(vec![]);
        }
        groups.last_mut().unwrap().push(input);
    }
    if matches!(sender, Sender::Program(..)) && groups.len() != 1 {
        return Err(Failure(
            StatusCode::BAD_REQUEST,
            "Send one PDF, or the photos of one paper",
        ));
    }
    let mut assembled = vec![];
    for group in groups {
        let file = blocking(move || assemble(group))
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(photo_error)?;
        assembled.push(file);
    }
    sender.check().await?;
    let mut tx = home.pool.begin().await?;
    File::reserve(
        &mut tx,
        assembled
            .iter()
            .flat_map(|(file, photos)| std::iter::once(file).chain(photos))
            .collect(),
    )
    .await?;
    let mut uploaded = vec![];
    for (file, photos) in assembled {
        let size = file.content.len() as i64;
        // Whoever sends photos forgets them once they are taken. So all of them are kept, or the whole batch is refused.
        uploaded.push((uploaded.len(), file.keep(home, &mut tx).await?, photos, size));
    }
    let mut parts = vec![];
    for (i, file, photos, size) in uploaded {
        let mut originals = vec![];
        for photo in photos {
            originals.push(photo.keep(home, &mut tx).await?);
        }
        parts.push((i, file, originals, size));
    }
    parts.sort_by(|a, b| a.1.hash.cmp(&b.1.hash));
    sender.hold(&mut tx).await?;
    let (job, through) = match sender {
        Sender::Program(connection, job) => (Some(job), Some(&connection.name)),
        _ => (None, None),
    };
    let job: String = sqlx::query_scalar(
        "INSERT INTO uploads(job,home,through) VALUES(coalesce($1,gen_random_uuid()::text),$2,$3) RETURNING job",
    )
    .bind(job)
    .bind(&home.name)
    .bind(through)
    .fetch_one(&mut *tx)
    .await?;
    if through.is_some() {
        sqlx::query("UPDATE tickets SET bytes=$2 WHERE job=$1")
            .bind(&job)
            .bind(bytes as i64)
            .execute(&mut *tx)
            .await?;
    }
    wait_with(&mut tx, &job, emailed).await?;
    let origin = match sender {
        Sender::Program(..) => "Assistant",
        Sender::FileIn => "File-in",
        _ => "Screen",
    };
    for (i, file, originals, size) in parts {
        let (filing, already) = enter(&mut tx, &home.name, origin, file, size, originals, false).await?;
        note_email(&mut tx, filing, emailed).await?;
        sqlx::query("INSERT INTO upload_parts(job,position,filing_id,already_here) VALUES($1,$2,$3,$4)")
            .bind(&job)
            .bind(i as i32)
            .bind(filing)
            .bind(already)
            .execute(&mut *tx)
            .await?;
    }
    if photos > 0 && origin == "Screen" {
        parts::resolve(&mut tx, &home.name, &job).await?;
    }
    tx.commit().await?;
    Ok(job)
}

/// Makes a stored file a paper of this home and has it read. `joined`: all photos show its only page.
async fn enter(
    db: &mut PgConnection,
    home: &str,
    origin: &str,
    file: Stored,
    size: i64,
    originals: Vec<Stored>,
    joined: bool,
) -> Result<(i64, bool)> {
    let paper: i64 = sqlx::query_scalar(
        "INSERT INTO papers(sha256,bytes) VALUES($1,$2) ON CONFLICT(sha256) DO UPDATE SET bytes=excluded.bytes RETURNING id",
    )
    .bind(file.hash)
    .bind(size)
    .fetch_one(&mut *db)
    .await?;
    let (filing, already): (i64, bool) = sqlx::query_as(
        "INSERT INTO home_papers(home,paper_id,name,media_type,origin) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(home,paper_id) DO UPDATE SET home=excluded.home RETURNING id, old.id IS NOT NULL",
    )
    .bind(home)
    .bind(paper)
    .bind(file.name)
    .bind(file.media)
    .bind(origin)
    .fetch_one(&mut *db)
    .await?;
    for (number, photo) in (1_i32..).zip(originals) {
        sqlx::query(
            "INSERT INTO photo_files(filing_id,number,sha256,name,media_type,extra_for) VALUES($1,$2,$3,$4,$5,$6)
             ON CONFLICT(filing_id,number) DO UPDATE SET sha256=excluded.sha256,name=excluded.name,
                 media_type=excluded.media_type,recovered=false WHERE photo_files.recovered",
        )
        .bind(filing)
        .bind(number)
        .bind(photo.hash)
        .bind(photo.name)
        .bind(photo.media)
        .bind((joined && number > 1).then_some(1_i32))
        .execute(&mut *db)
        .await?;
    }
    super::arrange::bring_back(&mut *db, filing).await?;
    crate::records::store::ask_in(&mut *db, paper).await?;
    if origin == "Screen" {
        job_queue::Queue::prioritize_in(db, crate::records::PAPER, &paper.to_string()).await?;
    }
    Ok((filing, already))
}

#[derive(FromRow)]
struct Sent {
    id: i64,
    already: bool,
    name: String,
    joined: Option<bool>,
    /// The reader has refused the file more than once. It is tried again, but nobody should wait for that.
    refused: bool,
    taken: bool,
    /// Nobody has looked at it yet, or the first look goes on.
    fresh: bool,
    tagged: bool,
    /// The papers that its pages went to, when it was split or joined since.
    parts: Option<Vec<i64>>,
}

pub(super) async fn status(
    State(home): State<Home>,
    Path(job): Path<String>,
    file_in: Option<Extension<FileIn>>,
) -> Result<Json<Value>> {
    let mut tx = catalog::catalog_transaction(&home).await?;
    let sent: Vec<Sent> = sqlx::query_as(
        "SELECT h.id, h.name, u.joined, coalesce(part.already_here,false) AS already,
            coalesce(j.refused,false) AS refused, coalesce(j.taken,false) AS taken, coalesce(j.fresh,false) AS fresh,
            EXISTS (SELECT FROM visible_papers v WHERE v.id=h.id AND v.tagging IS NOT NULL) AS tagged,
            CASE WHEN paired.scan IS NOT NULL THEN ARRAY[paired.scan]
            WHEN h.state<>'active' THEN ARRAY(SELECT v.id FROM visible_pages v WHERE v.home=h.home AND v.source_id=h.id
                GROUP BY v.id ORDER BY min(v.source_page),v.id) END AS parts
         FROM uploads u JOIN upload_parts part USING(job) JOIN home_papers h ON part.filing_id=h.id AND h.home=u.home
         LEFT JOIN receipt_versions paired ON paired.digital=h.id
         LEFT JOIN LATERAL (
            SELECT bool_or(given_up OR tries>1 AND error IS NOT NULL AND taken_until IS NULL) AS refused,
                bool_or(taken_until IS NOT NULL) AS taken, bool_or(kind='paper' AND error IS NULL) AS fresh
            FROM jobs WHERE kind IN ('paper','long') AND key=h.paper_id::text
         ) j ON true
         WHERE job=$1 AND u.home=$2 ORDER BY position",
    )
    .bind(&job)
    .bind(&home.name)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    if sent.is_empty() {
        return parts::waits(&home, &job).await;
    }
    let shown = |file: &Sent| file.parts.clone().unwrap_or_else(|| vec![file.id]);
    let ids: Vec<_> = sent.iter().flat_map(shown).collect();
    let cards = catalog::cards(&home, &ids, false).await?;
    let mut papers: Vec<Value> = vec![];
    let mut refused = vec![];
    let mut pending = false;
    for file in &sent {
        let find = |id: i64| {
            let id = id.to_string();
            let mut card = cards.iter().find(|c| c["id"] == id)?.clone();
            if file.already {
                card["alreadyHere"] = json!(true);
            }
            Some(card)
        };
        if let Some(parts) = &file.parts {
            for card in parts.iter().filter_map(|id| find(*id)) {
                // Two of the files can be in one paper since.
                if !papers.iter().any(|shown| shown["id"] == card["id"]) {
                    papers.push(card);
                }
            }
            continue;
        }
        let card = find(file.id);
        if card
            .as_ref()
            .is_some_and(|c| c["pages"] != 0 && c["ready"] == c["pages"])
        {
            // It has no title before the tagger has answered. When that is off, the paper is there all the same.
            pending |= !file.tagged && file.fresh;
        } else if file.refused {
            refused.push(file.name.as_str());
        } else {
            pending = true;
        }
        papers.extend(card);
    }
    let state = if pending {
        if !papers.is_empty() || sent.iter().any(|s| s.taken) {
            "reading"
        } else {
            "waiting"
        }
    } else if !refused.is_empty() {
        "failed"
    } else {
        "done"
    };
    let mut result = json!({"job":job,"state":state,"papers":papers});
    if file_in.is_none()
        && state == "done"
        && let Some(papers) = result["papers"].as_array_mut()
    {
        super::versions::suggestions(&home, papers).await?;
    }
    if let Some(joined) = sent[0].joined {
        result["joined"] = json!(joined);
    }
    if state == "failed" {
        result["error"] = json!(format!("Could not read {}", refused.join(", ")));
    }
    Ok(Json(result))
}
