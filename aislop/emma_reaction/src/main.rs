#![forbid(unsafe_code)]
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header::CONTENT_LENGTH},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use reqwest::multipart;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, env, path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::{Mutex, Semaphore};

use live_emma_reaction::{clip, protect};

const MAX_WEBHOOK_BYTES: usize = 8 * 1024 * 1024;

#[derive(Deserialize)]
struct Hook {
    timestamp: i64,
    alarm: Alarm,
}
#[derive(Deserialize)]
struct Alarm {
    triggers: Vec<Trigger>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Trigger {
    key: String,
    event_id: Option<String>,
}
/// Warm emmanet models for the debug clip (EMMA_DEBUG_MODELS). Loading starts at startup;
/// a failure (no GPU, no ONNX Runtime, bad model dir) only disables the in-process drawing.
struct DebugModels {
    dir: PathBuf,
    cell: tokio::sync::OnceCell<Option<Arc<std::sync::Mutex<emmanet_rt::Models>>>>,
}

impl DebugModels {
    async fn get(&self) -> Option<Arc<std::sync::Mutex<emmanet_rt::Models>>> {
        self.cell
            .get_or_init(|| async {
                let dir = self.dir.clone();
                let started = std::time::Instant::now();
                let loaded = tokio::task::spawn_blocking(move || {
                    let opts = emmanet_rt::engine::Options::default();
                    let choice = emmanet_rt::Choice {
                        sam: true,
                        // EMMA_DEBUG_DET=fp32 picks det_v2.onnx over the FP16 graph infer.py matches
                        det_fp16: env::var("EMMA_DEBUG_DET").map_or(true, |v| v != "fp32"),
                        // EMMA_DEBUG_SAM=fp16: the FP16 SAM encoder graph
                        sam_fp16: env::var("EMMA_DEBUG_SAM").is_ok_and(|v| v == "fp16"),
                        // EMMA_DEBUG_ID=fp16: the FP16 identity graph
                        id_fp16: env::var("EMMA_DEBUG_ID").is_ok_and(|v| v == "fp16"),
                        // EMMA_DEBUG_TRT_CACHE=DIR: the SAM encoder on TensorRT, engine cached
                        // there (the first start builds it, a minute or two, before the
                        // models count as loaded)
                        trt_cache: env::var_os("EMMA_DEBUG_TRT_CACHE")
                            .filter(|d| !d.is_empty())
                            .map(PathBuf::from),
                    };
                    emmanet_rt::Models::load_choice(&dir, None, &opts, &choice)
                })
                .await;
                match loaded {
                    Ok(Ok(models)) => {
                        eprintln!(
                            "debug models loaded from {} (spec {}) on {} in {:.1} s",
                            self.dir.display(),
                            models.spec.version,
                            models.device(),
                            started.elapsed().as_secs_f64()
                        );
                        for line in models.placement() {
                            eprintln!("debug models: {line}");
                        }
                        for line in &models.spec.defaulted {
                            eprintln!("debug models: spec fallback {line}");
                        }
                        Some(Arc::new(std::sync::Mutex::new(models)))
                    }
                    Ok(Err(e)) => {
                        eprintln!("debug models disabled: {e:#}");
                        None
                    }
                    Err(e) => {
                        eprintln!("debug models disabled: loading panicked: {e}");
                        None
                    }
                }
            })
            .await
            .clone()
    }
}

struct App {
    dir: PathBuf,
    limit: u64,
    url: String,
    refire: bool,
    max_post_ms: i64,
    extend_quality: u32,
    debug: Option<String>,
    debug_models: Option<Arc<DebugModels>>,
    client: reqwest::Client,
    slots: Arc<Semaphore>,
    encoders: Semaphore,
    sent: Mutex<HashSet<String>>,
}

async fn deliver(app: &App, event: i64, protect_test: bool) -> Result<String> {
    let clip = clip::prepare(&app.dir, event, app.max_post_ms).await?;
    let shown = clip::Shown::new(&clip);
    let reaction = async {
        let (bytes, shown_ms) = clip::encode(
            &clip,
            clip::Source::Segments,
            app.limit,
            app.extend_quality,
            None,
            &app.encoders,
        )
        .await?;
        // the debug drawing stops at the length the reaction shows
        shown.set(shown_ms);
        let receipt = send(
            app,
            event,
            protect_test,
            "live emma reaction",
            0x0066cc,
            bytes,
        )
        .await?;
        anyhow::Ok((receipt, shown_ms))
    };
    // The debug drawing runs beside the reaction's encode; it is extra, so its
    // failure never costs the reaction.
    let annotated = async {
        let models = match &app.debug_models {
            Some(m) => m.get().await,
            None => None,
        };
        match (models, &app.debug) {
            (Some(models), _) => {
                Some(clip::annotate_in_process(&clip, models, shown.clone()).await)
            }
            (None, Some(command)) => Some(clip::annotate(&clip, command).await),
            (None, None) => None,
        }
    };
    let (reaction, annotated) = tokio::join!(reaction, annotated);
    let (receipt, shown_ms) = reaction?;
    if let Some(annotated) = annotated {
        let debug = async {
            let source = annotated?;
            let (bytes, _) = clip::encode(
                &clip,
                source,
                app.limit,
                app.extend_quality,
                Some(shown_ms),
                &app.encoders,
            )
            .await?;
            send(
                app,
                event,
                protect_test,
                "debug emma reaction",
                0xcc6600,
                bytes,
            )
            .await
        };
        match debug.await {
            Ok(id) => eprintln!("delivered debug message {id}"),
            Err(e) => eprintln!("debug clip failed: {e:#}"),
        }
    }
    Ok(receipt)
}

async fn send(
    app: &App,
    event: i64,
    protect_test: bool,
    name: &str,
    color: u32,
    bytes: Vec<u8>,
) -> Result<String> {
    let mut body = json!({"username":name,"allowed_mentions":{"parse":[]},
        "embeds":[{"title":format!("{name}!"),"color":color,"timestamp":DateTime::from_timestamp_millis(event).context("bad event time")?.to_rfc3339(),
        "image":{"url":"attachment://emma.webp"}}],
        "attachments":[{"id":0,"filename":"emma.webp"}]});
    if protect_test {
        body["content"] = json!("**TEST · Protect Alarm Manager** — camera preview");
    } else if app.refire {
        body["content"] = json!("**TEST · EVENT REFIRE** — replay of a recorded sighting");
    }
    let form = multipart::Form::new()
        .text("payload_json", body.to_string())
        .part(
            "files[0]",
            multipart::Part::bytes(bytes)
                .file_name("emma.webp")
                .mime_str("image/webp")?,
        );
    let res = app
        .client
        .post(&app.url)
        .query(&[("wait", "true")])
        .multipart(form)
        .send()
        .await
        .map_err(|e| e.without_url())?;
    ensure!(
        res.status().is_success(),
        "Discord returned {}",
        res.status()
    );
    let message: Value = res.json().await.map_err(|e| e.without_url())?;
    Ok(message["id"]
        .as_str()
        .context("Discord omitted receipt")?
        .to_owned())
}

async fn hook(
    State(app): State<Arc<App>>,
    headers: HeaderMap,
    payload: Result<Json<Hook>, JsonRejection>,
) -> (StatusCode, String) {
    let h = match payload {
        Ok(Json(h)) => h,
        Err(err) => {
            let length = headers
                .get(CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<usize>().ok());
            eprintln!(
                "webhook rejected: HTTP {}, declared bytes {length:?}, limit {MAX_WEBHOOK_BYTES}",
                err.status()
            );
            return (err.status(), err.body_text());
        }
    };
    let Some(t) = h
        .alarm
        .triggers
        .iter()
        .find(|t| t.key.eq_ignore_ascii_case("animal") || t.key.eq_ignore_ascii_case("cat"))
    else {
        eprintln!(
            "webhook skipped: no animal or cat trigger among {} triggers",
            h.alarm.triggers.len()
        );
        return (StatusCode::NO_CONTENT, String::new());
    };
    if !((clip::PRE_ROLL_MS + 1)..=Utc::now().timestamp_millis() + 3000).contains(&h.timestamp) {
        eprintln!("webhook rejected: invalid timestamp {}", h.timestamp);
        return (StatusCode::BAD_REQUEST, "invalid timestamp".into());
    }
    let protect_test = t.event_id.as_deref() == Some("testEventId");
    let dedupe_key = (!protect_test).then(|| {
        t.event_id
            .clone()
            .unwrap_or_else(|| h.timestamp.to_string())
    });
    let mut seen = app.sent.lock().await;
    if dedupe_key.as_ref().is_some_and(|key| seen.contains(key)) {
        eprintln!("duplicate animal webhook at {}", h.timestamp);
        return (StatusCode::OK, "already delivered or processing".into());
    }
    let Ok(permit) = app.slots.clone().try_acquire_owned() else {
        eprintln!("webhook deferred: encoder busy");
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "encoder busy; retry".into(),
        );
    };
    if seen.len() >= 4096 && app.slots.available_permits() == 7 {
        seen.clear()
    }
    if let Some(key) = &dedupe_key {
        seen.insert(key.clone());
    }
    drop(seen);
    eprintln!(
        "animal webhook accepted at {} (Protect test: {protect_test})",
        h.timestamp
    );
    let wait_for_receipt = app.refire;
    let job = tokio::spawn(async move {
        let _permit = permit;
        match deliver(&app, h.timestamp, protect_test).await {
            Ok(receipt) => {
                eprintln!("delivered message {receipt}");
                (StatusCode::OK, receipt)
            }
            Err(e) => {
                if let Some(key) = &dedupe_key {
                    app.sent.lock().await.remove(key);
                }
                eprintln!("delivery failed: {e:#}");
                (StatusCode::BAD_GATEWAY, "clip or delivery failed".into())
            }
        }
    });
    if wait_for_receipt {
        job.await
            .unwrap_or((StatusCode::INTERNAL_SERVER_ERROR, "worker stopped".into()))
    } else {
        (StatusCode::ACCEPTED, "processing".into())
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    let listen = env::var("EMMA_LISTEN").unwrap_or_else(|_| "127.0.0.1:8787".into());
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    let scratch = tempfile::tempdir()?;
    let dir = match env::var("EMMA_BUFFER") {
        Ok(path) => PathBuf::from(path),
        Err(_) => {
            let path = scratch.path().to_owned();
            let dest = path.clone();
            tokio::spawn(async move {
                loop {
                    if let Err(e) = protect::record(&dest).await {
                        eprintln!("recorder: {e}")
                    }
                    // Discard timestamps from the previous stream before reconnecting.
                    let _ = tokio::fs::remove_file(dest.join("live.m3u8")).await;
                    tokio::time::sleep(Duration::from_secs(2)).await;
                }
            });
            path
        }
    };
    let app = Arc::new(App {
        dir,
        limit: env::var("DISCORD_UPLOAD_BYTES")
            .unwrap_or_else(|_| "10485760".into())
            .parse()?,
        url: env::var("DISCORD_WEBHOOK")?,
        refire: env::var("EMMA_MODE").as_deref() == Ok("refire"),
        max_post_ms: env::var("EMMA_MAX_POST_MS")
            .unwrap_or_else(|_| "15000".into())
            .parse()?,
        extend_quality: env::var("EMMA_EXTEND_QUALITY")
            .unwrap_or_else(|_| "75".into())
            .parse()?,
        debug: env::var("EMMA_DEBUG_CMD").ok().filter(|c| !c.is_empty()),
        debug_models: env::var_os("EMMA_DEBUG_MODELS")
            .filter(|d| !d.is_empty())
            .map(|dir| {
                Arc::new(DebugModels {
                    dir: dir.into(),
                    cell: tokio::sync::OnceCell::new(),
                })
            }),
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()?,
        slots: Arc::new(Semaphore::new(8)),
        encoders: Semaphore::new(2),
        sent: Mutex::default(),
    });
    if let Some(models) = app.debug_models.clone() {
        // load now so the first clip finds them warm
        tokio::spawn(async move {
            models.get().await;
        });
    }
    let router = Router::new()
        .route("/protect", post(hook))
        .route("/healthz", get(|| async { "ok" }))
        .layer(DefaultBodyLimit::max(MAX_WEBHOOK_BYTES))
        .with_state(app);
    eprintln!("listening on {listen}");
    axum::serve(listener, router)
        .with_graceful_shutdown(async {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("SIGTERM handler");
            tokio::select! { _ = term.recv()=>(), _ = tokio::signal::ctrl_c()=>() }
        })
        .await?;
    Ok(())
}
