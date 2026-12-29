//! The tagger service: a reading goes in, guesses come out. It keeps nothing.

mod rules;

use crate::{
    serve,
    wire::{About, Tagged, ToTag},
};
use anyhow::Result;
use axum::{
    Json, Router,
    extract::DefaultBodyLimit,
    routing::{get, post},
};

pub(crate) use rules::tag;

pub fn about() -> About {
    About {
        name: "rules".into(),
        version: "3".into(),
    }
}

pub fn answer(paper: &ToTag) -> Tagged {
    let (guesses, bill) = tag(paper);
    Tagged {
        by: about(),
        guesses,
        bill,
    }
}

pub async fn run() -> Result<()> {
    let app = Router::new()
        .route("/healthz", get(|| async { Json(about()) }))
        .route(
            "/tag",
            post(|Json(paper): Json<ToTag>| async move { Json(answer(&paper)) }),
        )
        .layer(DefaultBodyLimit::max(64 << 20));
    serve(app).await
}
