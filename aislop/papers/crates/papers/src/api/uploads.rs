use super::{Failure, GONE, Home, INVALID, Result, UNAVAILABLE, catalog, files::filename};
use axum::{
    Json,
    extract::{Extension, Multipart, Path, Request, State, multipart::MultipartError},
    http::StatusCode,
    middleware::Next,
    response::Response,
};
use serde_json::{Value, json};
use sign_in::{Connection, SignedIn};
use sqlx::{FromRow, PgConnection};
use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};
use tokio::{sync::Semaphore, time::timeout};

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
    async fn keep(self, home: &Home) -> Result<Stored> {
        let hash = home.files.put(self.content).await.map_err(|error| {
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

async fn stitch(reader: &str, files: &[Input]) -> Option<Vec<u8>> {
    static HTTP: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);
    let mut body = Vec::with_capacity(files.iter().map(|input| 4 + input.file.content.len()).sum());
    for input in files {
        let bytes = &input.file.content;
        body.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        body.extend_from_slice(bytes);
    }
    let response = HTTP
        .post(format!("{reader}/stitch"))
        .timeout(Duration::from_secs(120))
        .header("Content-Type", "application/octet-stream")
        .body(body)
        .send()
        .await
        .ok()?;
    if response.status() != StatusCode::OK || response.headers().get("Content-Type")? != "image/jpeg" {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    (page_reader::media_type(&bytes) == Some("image/jpeg") && bytes.ends_with(b"\xff\xd9")).then(|| bytes.to_vec())
}

fn assemble(mut files: Vec<Input>, long_page: bool, scan: Option<Vec<u8>>) -> anyhow::Result<(File, Vec<File>)> {
    if files.len() == 1 {
        return Ok((files.remove(0).original(), vec![]));
    }
    let identity = long_page.then(|| {
        let hashes: String = files
            .iter()
            .map(|input| crate::files::sha256(&input.original.as_ref().unwrap_or(&input.file).content))
            .collect();
        crate::files::sha256(hashes.as_bytes())
    });
    if let (Some(mut scan), Some(hash)) = (scan, &identity) {
        scan.extend_from_slice(hash.as_bytes());
        let file = File {
            name: "scan.jpg".into(),
            media: "image/jpeg",
            content: scan.into(),
        };
        return Ok((file, files.into_iter().map(Input::original).collect()));
    }
    let pictures: Vec<&[u8]> = files.iter().map(|f| f.file.content.as_ref()).collect();
    let pdf = File {
        name: "scan.pdf".into(),
        media: "application/pdf",
        content: super::photos::document(&pictures, identity)?.into(),
    };
    Ok((pdf, files.into_iter().map(Input::original).collect()))
}

/// An upload is in memory until it is answered, so a few large or slow ones would take all of it.
pub(super) async fn few_at_once(places: State<Arc<Semaphore>>, request: Request, next: Next) -> Result<Response> {
    let busy = Failure(
        StatusCode::TOO_MANY_REQUESTS,
        "Other papers are arriving. Try again in a minute.",
    );
    let _place = places.try_acquire().map_err(|_| busy)?;
    timeout(LONGEST, next.run(request)).await.map_err(|_| SLOW)
}

pub(super) async fn upload(
    State(home): State<Home>,
    signed: Option<Extension<SignedIn>>,
    file_in: Option<Extension<FileIn>>,
    form: Multipart,
) -> Result<(StatusCode, Json<Value>)> {
    let sender = match (signed, file_in) {
        (Some(Extension(person)), _) => Sender::Person(person),
        (None, Some(_)) => Sender::FileIn,
        _ => Sender::Anybody,
    };
    let job = take(&home, form, &sender).await?;
    Ok((StatusCode::ACCEPTED, status(State(home), Path(job)).await?))
}

/// Keeps what is in the form and returns the number of the upload.
pub(super) async fn take(home: &Home, mut form: Multipart, sender: &Sender) -> Result<String> {
    let mut files: Vec<Input> = vec![];
    let mut starts: Option<Vec<usize>> = None;
    let mut long_page: Option<bool> = None;
    while let Some(part) = form.next_field().await.map_err(multipart_error)? {
        if part.name() == Some("long_page") && long_page.is_none() && part.file_name().is_none() {
            long_page =
                Some(serde_json::from_slice(&part.bytes().await.map_err(multipart_error)?).map_err(|_| INVALID)?);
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
            files.push(Input { file, original: None });
        }
    }
    let starts = starts.unwrap_or_default();
    let long_page = long_page.unwrap_or(false);
    if files.is_empty()
        || starts.windows(2).any(|w| w[0] >= w[1])
        || starts.iter().any(|i| !(2..=files.len()).contains(i))
        || long_page
            && (!(2..=10).contains(&files.len())
                || !starts.is_empty()
                || files.iter().any(|f| f.file.media == "application/pdf"))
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
    let mut joined = None;
    for group in groups {
        let scan = if long_page && let Some(reader) = &home.reader {
            stitch(reader, &group).await
        } else {
            None
        };
        if long_page {
            joined = Some(scan.is_some());
        }
        let file = tokio::task::spawn_blocking(move || assemble(group, long_page, scan))
            .await
            .map_err(|_| UNAVAILABLE)?
            .map_err(|_| UNREADABLE)?;
        assembled.push(file);
    }
    sender.check().await?;
    let mut uploaded = vec![];
    for (file, photos) in assembled {
        let size = file.content.len() as i64;
        // Whoever sends photos forgets them once they are taken. So all of them are kept, or the whole batch is refused.
        uploaded.push((uploaded.len(), file.keep(home).await?, photos, size));
    }
    let mut parts = vec![];
    for (i, file, photos, size) in uploaded {
        let mut originals = vec![];
        for photo in photos {
            originals.push(photo.keep(home).await?);
        }
        parts.push((i, file, originals, size));
    }
    parts.sort_by(|a, b| a.1.hash.cmp(&b.1.hash));
    let mut tx = home.pool.begin().await?;
    sender.hold(&mut tx).await?;
    let (job, through) = match sender {
        Sender::Program(connection, job) => (Some(job), Some(&connection.name)),
        _ => (None, None),
    };
    let job: String = sqlx::query_scalar(
        "INSERT INTO uploads(job,home,through,joined) VALUES(coalesce($1,gen_random_uuid()::text),$2,$3,$4) RETURNING job",
    )
    .bind(job)
    .bind(&home.name)
    .bind(through)
    .bind(joined)
    .fetch_one(&mut *tx)
    .await?;
    if through.is_some() {
        sqlx::query("UPDATE tickets SET bytes=$2 WHERE job=$1")
            .bind(&job)
            .bind(bytes as i64)
            .execute(&mut *tx)
            .await?;
    }
    let origin = match sender {
        Sender::Program(..) => "Assistant",
        Sender::FileIn => "File-in",
        _ => "Screen",
    };
    for (i, file, originals, size) in parts {
        let paper: i64 = sqlx::query_scalar(
            "INSERT INTO papers(sha256,bytes) VALUES($1,$2) ON CONFLICT(sha256) DO UPDATE SET bytes=excluded.bytes RETURNING id",
        )
        .bind(file.hash)
        .bind(size)
        .fetch_one(&mut *tx)
        .await?;
        let filing: i64 = sqlx::query_scalar(
            "INSERT INTO home_papers(home,paper_id,name,media_type,origin) VALUES($1,$2,$3,$4,$5)
             ON CONFLICT(home,paper_id) DO UPDATE SET home=excluded.home RETURNING id",
        )
        .bind(&home.name)
        .bind(paper)
        .bind(file.name)
        .bind(file.media)
        .bind(origin)
        .fetch_one(&mut *tx)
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
            .bind((joined == Some(true) && number > 1).then_some(1_i32))
            .execute(&mut *tx)
            .await?;
        }
        super::arrange::bring_back(&mut tx, filing).await?;
        crate::records::store::ask_in(&mut tx, paper).await?;
        sqlx::query("INSERT INTO upload_parts(job,position,filing_id) VALUES($1,$2,$3)")
            .bind(&job)
            .bind(i as i32)
            .bind(filing)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(job)
}

#[derive(FromRow)]
struct Sent {
    id: i64,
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

pub(super) async fn status(State(home): State<Home>, Path(job): Path<String>) -> Result<Json<Value>> {
    let sent: Vec<Sent> = sqlx::query_as(
        "SELECT h.id, h.name, u.joined, coalesce(j.refused,false) AS refused, coalesce(j.taken,false) AS taken, coalesce(j.fresh,false) AS fresh,
            EXISTS (SELECT FROM visible_papers v WHERE v.id=h.id AND v.tagging IS NOT NULL) AS tagged,
            CASE WHEN h.state<>'active' THEN ARRAY(SELECT v.id FROM visible_pages v WHERE v.home=h.home AND v.source_id=h.id
                GROUP BY v.id ORDER BY min(v.source_page),v.id) END AS parts
         FROM uploads u JOIN upload_parts part USING(job) JOIN home_papers h ON part.filing_id=h.id AND h.home=u.home
         LEFT JOIN LATERAL (
            SELECT bool_or(given_up OR tries>1 AND error IS NOT NULL AND taken_until IS NULL) AS refused,
                bool_or(taken_until IS NOT NULL) AS taken, bool_or(kind='paper' AND error IS NULL) AS fresh
            FROM jobs WHERE kind IN ('paper','long') AND key=h.paper_id::text
         ) j ON true
         WHERE job=$1 AND u.home=$2 ORDER BY position",
    )
    .bind(&job)
    .bind(&home.name)
    .fetch_all(&home.pool)
    .await?;
    if sent.is_empty() {
        return Err(GONE);
    }
    let shown = |file: &Sent| file.parts.clone().unwrap_or_else(|| vec![file.id]);
    let ids: Vec<_> = sent.iter().flat_map(shown).collect();
    let cards = catalog::cards(&home, &ids, false).await?;
    let mut papers = vec![];
    let mut refused = vec![];
    let mut pending = false;
    for file in &sent {
        let find = |id: i64| {
            let id = id.to_string();
            cards.iter().find(|c| c["id"] == id)
        };
        if let Some(parts) = &file.parts {
            for card in parts.iter().filter_map(|id| find(*id)) {
                // Two of the files can be in one paper since.
                if !papers.contains(&card) {
                    papers.push(card);
                }
            }
            continue;
        }
        let card = find(file.id);
        papers.extend(card);
        if card.is_some_and(|c| c["pages"] != 0 && c["ready"] == c["pages"]) {
            // It has no title before the tagger has answered. When that is off, the paper is there all the same.
            pending |= !file.tagged && file.fresh;
        } else if file.refused {
            refused.push(file.name.as_str());
        } else {
            pending = true;
        }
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
    if let Some(joined) = sent[0].joined {
        result["joined"] = json!(joined);
    }
    if state == "failed" {
        result["error"] = json!(format!("Could not read {}", refused.join(", ")));
    }
    Ok(Json(result))
}
