mod arrange;
mod bills;
mod catalog;
mod decisions;
mod files;
mod photos;
mod rates;
mod search;
mod uploads;

#[cfg(test)]
mod tests;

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
use sqlx::PgPool;
use std::{env, sync::Arc};
use tower_http::compression::CompressionLayer;

#[derive(Clone)]
struct Home {
    name: String,
    pool: PgPool,
    files: Arc<dyn Files>,
    zone: String,
    local: bool,
}

impl Home {
    async fn today(&self) -> Result<NaiveDate> {
        Ok(sqlx::query_scalar("SELECT (now() AT TIME ZONE $1)::date")
            .bind(&self.zone)
            .fetch_one(&self.pool)
            .await?)
    }
}

pub async fn run() -> anyhow::Result<()> {
    let store = crate::records::store::Store::open(&crate::setting("DATABASE_URL")?).await?;
    let pool = store.pool();
    job_queue::Queue::open(pool.clone()).await?;
    let name = env::var("PAPERS_HOME").unwrap_or_else(|_| "home".into());
    let files = crate::files::open()?;
    let home = Home {
        name,
        pool,
        files,
        zone: env::var("PAPERS_ZONE").unwrap_or_else(|_| "America/Los_Angeles".into()),
        local: env::var("PAPERS_LOCAL").as_deref() == Ok("1"),
    };
    crate::home_currency()?;
    home.today()
        .await
        .map_err(|_| anyhow::anyhow!("cannot read today's date in PAPERS_ZONE"))?;
    tokio::spawn(rates::refresh(home.pool.clone()));
    crate::serve(
        Router::new()
            .nest("/api/v1", routes(home))
            .route("/healthz", get(|| async { "ok" })),
    )
    .await
}

fn routes(home: Home) -> Router {
    Router::new()
        .route("/catalog", get(catalog::catalog))
        .route("/arrange", post(arrange::arrange))
        .route("/deleted", get(arrange::deleted))
        .route("/papers/{id}", get(catalog::paper))
        .route("/papers/{id}/pages/{number}", get(files::page))
        .route("/papers/{id}/original", get(files::original))
        .route("/search", get(search::search))
        .route("/seen", post(catalog::seen))
        .route("/papers/{id}/changes", post(decisions::change))
        .route("/undo/{token}", post(decisions::undo))
        .route(
            "/uploads",
            post(uploads::upload).layer(DefaultBodyLimit::max(128 << 20)),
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
    let mut response = if home.local {
        next.run(request).await
    } else {
        Failure(StatusCode::UNAUTHORIZED, "Sign in to see papers").into_response()
    };
    let status = response.status();
    if !status.is_success()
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
        eprintln!("screens: {error}");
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
