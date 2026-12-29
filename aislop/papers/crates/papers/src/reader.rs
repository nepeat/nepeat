//! The reader service: a file goes in, its text and where it stands come out. It keeps nothing.

use crate::{
    serve, setting,
    wire::{About, Read},
};
use anyhow::Result;
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use base64::{Engine, prelude::BASE64_STANDARD};
use page_reader::{Look, Reader};
use serde::Deserialize;
use std::{
    env,
    path::PathBuf,
    sync::{Arc, Mutex, PoisonError},
};

const THUMBNAIL_WIDTH: u32 = 500;
/// Raise it with every change that may give another text for the same file.
const VERSION: &str = "1";

fn about() -> About {
    About {
        name: "pp-ocrv6-small".into(),
        version: VERSION.into(),
    }
}

pub fn open() -> Result<Reader> {
    let path = |name: &str| setting(name).map(PathBuf::from);
    let threads = env::var("READER_THREADS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(4);
    Reader::open(&path("MODELS_PATH")?, &path("PDFIUM_PATH")?, threads)
}

/// One file at a time, because reading one already uses all processors the service has.
type Shared = Arc<Mutex<Reader>>;

#[derive(Deserialize)]
struct Pages {
    from: u32,
    to: u32,
}

pub async fn run() -> Result<()> {
    let reader: Shared = Arc::new(Mutex::new(open()?));
    let app = Router::new()
        .route("/healthz", get(|| async { Json(about()) }))
        .route("/look", post(look))
        .route("/read", post(read))
        .layer(DefaultBodyLimit::max(crate::records::LARGEST_FILE))
        .with_state(reader);
    serve(app).await
}

type Refused = (StatusCode, String);

async fn look(State(reader): State<Shared>, file: Bytes) -> Result<Json<Look>, Refused> {
    blocking(reader, move |reader| reader.look(&file)).await.map(Json)
}

async fn read(State(reader): State<Shared>, Query(pages): Query<Pages>, file: Bytes) -> Result<Json<Read>, Refused> {
    let answer = blocking(reader, move |reader| {
        let total = reader.look(&file)?.pages;
        let thumbnail = match pages.from {
            ..=1 => Some(BASE64_STANDARD.encode(reader.thumbnail(&file, THUMBNAIL_WIDTH)?)),
            _ => None,
        };
        Ok(Read {
            by: about(),
            total,
            pages: reader.read(&file, pages.from.max(1)..=pages.to)?,
            thumbnail,
        })
    });
    answer.await.map(Json)
}

/// What the file itself makes impossible is the caller's to know, and trying again would not help.
async fn blocking<T: Send + 'static>(
    reader: Shared,
    work: impl FnOnce(&Reader) -> Result<T> + Send + 'static,
) -> Result<T, Refused> {
    let work = move || work(&reader.lock().unwrap_or_else(PoisonError::into_inner));
    match tokio::task::spawn_blocking(work).await {
        Ok(result) => result.map_err(|error| (StatusCode::UNPROCESSABLE_ENTITY, format!("{error:#}"))),
        Err(error) => Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            format!("the reader stumbled over this file: {error}"),
        )),
    }
}
