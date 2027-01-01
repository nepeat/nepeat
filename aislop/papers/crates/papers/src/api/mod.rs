mod admin;
mod arrange;
mod bills;
mod catalog;
mod decisions;
mod file_in;
mod files;
mod inventory;
mod mcp;
pub(crate) mod photos;
mod rates;
mod redaction;
pub(crate) mod reread;
mod search;
mod site;
pub(crate) mod uploads;
mod versions;

#[cfg(test)]
pub(crate) mod tests;

pub(crate) use arrange::batch::delete;
pub(crate) use bills::lines_miss_the_total;
pub(crate) use decisions::correct;
pub use file_in::file_in;

use crate::files::Files;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{Extensions, HeaderMap, StatusCode, Version, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::NaiveDate;
use serde_json::{Value, json};
use sign_in::{Door, Look, Settings, SignedIn};
use sqlx::PgPool;
use std::{env, path::Path, sync::Arc};
use tokio::sync::Semaphore;
use tower_http::compression::CompressionLayer;

const LOOK: Look = Look {
    name: "papers",
    files: &[
        ("style.css", include_bytes!("look/style.css")),
        (
            "icon.svg",
            include_bytes!("../../../../web/src/client/public/auth/look/icon.svg"),
        ),
        (
            "apple-touch-icon.png",
            include_bytes!("../../../../web/src/client/public/auth/look/apple-touch-icon.png"),
        ),
        (
            "manifest.webmanifest",
            include_bytes!("../../../../web/src/client/public/auth/look/manifest.webmanifest"),
        ),
        (
            "barlow-semi-condensed-600.woff2",
            include_bytes!("look/barlow-semi-condensed-600.woff2"),
        ),
        (
            "barlow-semi-condensed-700.woff2",
            include_bytes!("look/barlow-semi-condensed-700.woff2"),
        ),
        (
            "libre-franklin-400.woff2",
            include_bytes!("look/libre-franklin-400.woff2"),
        ),
    ],
};

const MAX_UPLOAD_BYTES: usize = 95_000_000;
const _: () = {
    assert!(MAX_UPLOAD_BYTES <= 95_000_000);
};

#[derive(Clone)]
struct Home {
    name: String,
    pool: PgPool,
    files: Arc<dyn Files>,
    zone: String,
    local: bool,
    /// Every way to search goes through this, so none can forget it.
    tagger: Option<search::Tagger>,
    /// Where bills and receipts can be sent.
    inventory: Option<Arc<inventory::Inventory>>,
}

impl Home {
    async fn open() -> anyhow::Result<Self> {
        let store = crate::records::store::Store::open(&crate::setting("DATABASE_URL")?).await?;
        let pool = store.pool();
        job_queue::Queue::open(pool.clone()).await?;
        Self::with_pool(pool).await
    }

    async fn with_pool(pool: PgPool) -> anyhow::Result<Self> {
        let home = Self {
            name: crate::home_name(),
            files: crate::files::open(pool.clone())?,
            pool,
            zone: env::var("PAPERS_ZONE").unwrap_or_else(|_| "America/Los_Angeles".into()),
            local: env::var("PAPERS_LOCAL").as_deref() == Ok("1"),
            tagger: crate::setting("TAGGER_URL")
                .ok()
                .map(|url| search::Tagger::new(&url))
                .transpose()?,
            inventory: inventory::Inventory::read(|name| env::var(name).ok())?.map(Arc::new),
        };
        home.today()
            .await
            .map_err(|_| anyhow::anyhow!("cannot read today's date in PAPERS_ZONE"))?;
        Ok(home)
    }

    async fn today(&self) -> Result<NaiveDate> {
        Ok(sqlx::query_scalar("SELECT (now() AT TIME ZONE $1)::date")
            .bind(&self.zone)
            .fetch_one(&self.pool)
            .await?)
    }
}

pub async fn run() -> anyhow::Result<()> {
    let home = Home::open().await?;
    tokio::spawn(crate::retention::clear_after_purge(home.pool.clone()));
    tokio::spawn(crate::files::warm(home.pool.clone()));
    crate::home_currency()?;
    tokio::spawn(rates::refresh(home.pool.clone()));
    // Also with half of the settings, so that a slip cannot open a server that others can reach.
    anyhow::ensure!(
        !home.local || crate::setting("PUBLIC_URL").is_err(),
        "PAPERS_LOCAL=1 lets everybody in, so it cannot be used together with PUBLIC_URL"
    );
    let site = match crate::setting("PAPERS_WEB") {
        Ok(folder) => site::routes(Path::new(&folder))?,
        Err(_) => Router::new(),
    };
    let settings = Settings::read(|name| env::var(name).ok());
    crate::serve(app(home, site, settings).await?).await
}

/// Signs everybody out everywhere.
pub async fn sign_out() -> anyhow::Result<()> {
    let store = crate::records::store::Store::open(&crate::setting("DATABASE_URL")?).await?;
    println!(
        "{} sessions ended, and all connections",
        sign_in::end_all(&store.pool()).await?
    );
    Ok(())
}

/// Everything that is answered. Only `/healthz` is in front of the door.
async fn app(home: Home, site: Router, settings: std::result::Result<Settings, Vec<String>>) -> anyhow::Result<Router> {
    let (pool, is_local) = (home.pool.clone(), home.local);
    let places = Arc::new(Semaphore::new(uploads::AT_ONCE));
    let inside = site.nest("/api/v1", routes(home.clone(), places.clone()));
    let app = match settings {
        _ if is_local => sign_in::harden(inside.merge(LOOK.routes()), false),
        Ok(settings) => {
            claude_budget::init(&pool).await?;
            let door = Door::open(pool, settings, &LOOK).await?;
            let (programs, tickets) = mcp::routes(home, door.clone(), places);
            door.connect(inside, &mcp::GRANT, programs, tickets)
        }
        Err(problems) => {
            problems
                .iter()
                .for_each(|problem| eprintln!("closed to everybody: {problem}"));
            sign_in::shut(LOOK.name)
        }
    };
    Ok(app.route("/healthz", get(|| async { "ok" })))
}

fn routes(home: Home, places: Arc<Semaphore>) -> Router {
    routes_with_removal(home, places, crate::retention::enabled())
}

fn routes_with_removal(home: Home, places: Arc<Semaphore>, enabled: bool) -> Router {
    Router::new()
        .merge(admin::routes())
        .route("/catalog", get(catalog::catalog))
        .route(
            "/redaction",
            get(redaction::read)
                .put(redaction::write)
                .layer(DefaultBodyLimit::max(128 * 1024)),
        )
        .route("/arrange", post(arrange::arrange))
        .route("/deleted", get(arrange::deleted))
        .route(
            "/removals",
            get(arrange::progress).post(move |home, body| arrange::remove(home, body, enabled)),
        )
        .route("/papers/{id}", get(catalog::paper))
        .route("/papers/{id}/versions", post(versions::change))
        .route("/papers/{id}/pages", get(files::pages))
        .route("/papers/{id}/pages/{number}", get(files::page))
        .route("/papers/{id}/pages/{number}/original", get(files::photo))
        .route("/papers/{id}/pages/{number}/layout", get(files::layout))
        .route("/papers/{id}/original", get(files::original))
        .route("/search", post(search::search))
        .route("/seen", post(catalog::seen))
        .route("/papers/{id}/changes", post(decisions::change))
        .route("/papers/{id}/reread", post(reread::start))
        .route("/papers/{id}/inventory", get(inventory::state).post(inventory::send))
        .route("/undo/{token}", post(decisions::undo))
        .route(
            "/uploads",
            post(uploads::upload)
                .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
                .layer(middleware::from_fn_with_state(places, uploads::few_at_once)),
        )
        .route("/uploads/{job}", get(uploads::status))
        .fallback(|| async { GONE })
        .layer(middleware::from_fn_with_state(home.clone(), identify))
        // The screens load the whole list again after each decision. Pictures and originals are small enough already.
        .layer(CompressionLayer::new().compress_when(
            |_: StatusCode, _: Version, headers: &HeaderMap, _: &Extensions| {
                headers
                    .get(header::CONTENT_TYPE)
                    .is_some_and(|kind| kind == "application/json")
            },
        ))
        .with_state(home)
}

async fn identify(State(home): State<Home>, request: Request, next: Next) -> Response {
    let mut response = if home.local || request.extensions().get::<SignedIn>().is_some() {
        next.run(request).await
    } else {
        Failure(StatusCode::UNAUTHORIZED, "Sign in to see papers").into_response()
    };
    let status = response.status();
    if !status.is_success()
        && status != StatusCode::NOT_MODIFIED
        && response
            .headers()
            .get(header::CONTENT_TYPE)
            .is_none_or(|v| v != "application/json")
    {
        response = match status {
            StatusCode::UNPROCESSABLE_ENTITY => INVALID,
            _ => Failure(status, status.canonical_reason().unwrap_or("Invalid request")),
        }
        .into_response();
    }
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
    response
        .headers_mut()
        .insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    response
}

#[derive(Debug)]
struct Failure(StatusCode, &'static str);

type Result<T> = std::result::Result<T, Failure>;
const GONE: Failure = Failure(StatusCode::NOT_FOUND, "No such paper, page or job");
const INVALID: Failure = Failure(StatusCode::BAD_REQUEST, "Invalid request");
const UNAVAILABLE: Failure = Failure(StatusCode::SERVICE_UNAVAILABLE, "Papers is unavailable");

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error": self.1}))).into_response()
    }
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        // Its text can hold what somebody searched for or typed.
        let code = error.as_database_error().and_then(|error| error.code());
        eprintln!("screens: the database failed: {}", code.unwrap_or("no answer".into()));
        UNAVAILABLE
    }
}

fn place(p: &crate::wire::Place) -> Value {
    let bounds = |i: usize| {
        let sides = p.quad.map(|xy| xy[i].clamp(0., 1.));
        let left = sides.into_iter().fold(1., f32::min);
        (left, sides.into_iter().fold(0., f32::max) - left)
    };
    let (x, w) = bounds(0);
    let (y, h) = bounds(1);
    json!({"page":p.page, "box":[x,y,w,h]})
}
