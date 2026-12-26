#![forbid(unsafe_code)]
mod delivery_history;
mod feeds;
use delivery_history::DeliveryHistory;
use feeds::Feeds;

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header::CONTENT_LENGTH},
    routing::{get, post},
};
use chrono::Utc;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashSet,
    env,
    net::{IpAddr, UdpSocket},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::sync::Semaphore;

use live_emma_reaction::{
    clip,
    delivery::{self, Post, SendError, Settings},
    ledger::{Ledger, State as Outcome},
};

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
    #[serde(default)]
    device: Value,
}
/// Warm emmanet models for the debug clip (EMMA_DEBUG_MODELS). Loading starts at startup;
/// a failure (no GPU, no ONNX Runtime, bad model dir) only disables the in-process drawing.
struct DebugModels {
    dir: PathBuf,
    buffer: PathBuf,
    cell: tokio::sync::OnceCell<Option<Arc<std::sync::Mutex<emmanet_rt::Models>>>>,
}

impl DebugModels {
    async fn get(&self) -> Option<Arc<std::sync::Mutex<emmanet_rt::Models>>> {
        self.cell
            .get_or_init(|| async {
                let dir = self.dir.clone();
                let buffer = self.buffer.clone();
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
                    emmanet_rt::Models::load_for_camera(
                        &dir,
                        None,
                        &opts,
                        &choice,
                        clip::camera_size(&buffer),
                    )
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
    feeds: Feeds,
    settings: Settings,
    url: String,
    refire: bool,
    debug_fps: Option<std::num::NonZeroU32>,
    debug: Option<String>,
    debug_models: Option<Arc<DebugModels>>,
    client: reqwest::Client,
    slots: Arc<Semaphore>,
    encoders: Semaphore,
    sent: Arc<std::sync::Mutex<DeliveryHistory>>,
    /// EMMA_DELIVERED: tells backfills what was posted live.
    ledger: Option<Ledger>,
}

impl App {
    /// Bookkeeping never costs a reaction.
    fn note(&self, event: &Option<(String, String)>, state: Outcome, message: Option<&str>) {
        if let (Some(ledger), Some((camera, id))) = (&self.ledger, event)
            && let Err(e) = ledger.record(camera, id, state, message)
        {
            eprintln!("delivery record: {e:#}");
        }
    }
}

async fn deliver(app: &App, dir: &Path, event: i64, protect_test: bool) -> Result<String> {
    let clip = clip::prepare(dir, event, app.settings.max_post_ms).await?;
    let shown = clip::Shown::with_max_fps(&clip, app.debug_fps);
    let reaction = async {
        let bytes = clip::encode_reaction(
            &clip,
            app.settings.limit,
            app.settings.extend_quality,
            &shown,
            &app.encoders,
        )
        .await?;
        send(
            app,
            event,
            protect_test,
            "live emma reaction",
            0x0066cc,
            bytes,
        )
        .await
    };
    // The debug drawing runs beside the reaction's encode; it is extra, so its
    // failure never costs the reaction.
    let debug = async {
        let models = match &app.debug_models {
            Some(m) => m.get().await,
            None => None,
        };
        let (source, in_process) = match (models, &app.debug) {
            (Some(models), _) => (
                clip::annotate_in_process(&clip, models, shown.clone()).await?,
                true,
            ),
            (None, Some(command)) => (clip::annotate(&clip, command).await?, false),
            (None, None) => return Ok(None),
        };
        let (ms, plain_bytes) = shown.selected().await;
        let (bytes, _) = clip::encode_debug(
            &clip,
            source,
            app.settings.limit,
            app.settings.extend_quality,
            ms,
            plain_bytes.filter(|_| in_process),
            &app.encoders,
        )
        .await?;
        anyhow::Ok(Some(bytes))
    };
    // A plain failure cancels the wait for a duration. Debug failures are
    // best effort, and its upload always follows the plain receipt.
    let (receipt, debug) = tokio::try_join!(reaction, async { anyhow::Ok(debug.await) })?;
    match debug {
        Ok(Some(bytes)) => {
            match send(
                app,
                event,
                protect_test,
                "debug emma reaction",
                0xcc6600,
                bytes,
            )
            .await
            {
                Ok(id) => eprintln!("delivered debug message {id}"),
                Err(e) => eprintln!("debug clip failed: {e:#}"),
            }
        }
        Ok(None) => (),
        Err(e) => eprintln!("debug clip failed: {e:#}"),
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
    let content = if protect_test {
        Some("**TEST · Protect Alarm Manager** — camera preview")
    } else if app.refire {
        Some("**TEST · EVENT REFIRE** — replay of a recorded sighting")
    } else {
        None
    };
    let post = Post {
        name,
        color,
        event,
        content,
        footer: None,
    };
    Ok(delivery::send(&app.client, &app.url, &post, bytes).await?)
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
    // A POST has one timestamp. Clip each matching camera once, even if more
    // than one trigger describes the same sighting.
    let mut cameras = HashSet::new();
    let targets: Vec<_> = h
        .alarm
        .triggers
        .iter()
        .filter_map(|t| {
            if !(t.key.eq_ignore_ascii_case("animal") || t.key.eq_ignore_ascii_case("cat")) {
                return None;
            }
            let (mac, dir) = app.feeds.source(t.device.as_str())?;
            cameras.insert(mac).then_some((mac, dir, t))
        })
        .collect();
    if targets.is_empty() {
        eprintln!("webhook skipped: no animal or cat trigger for a configured camera");
        return (StatusCode::NO_CONTENT, String::new());
    }
    if !((clip::PRE_ROLL_MS + 1)..=Utc::now().timestamp_millis() + 3000).contains(&h.timestamp) {
        eprintln!("webhook rejected: invalid timestamp {}", h.timestamp);
        return (StatusCode::BAD_REQUEST, "invalid timestamp".into());
    }
    let mut jobs = Vec::new();
    for (mac, dir, t) in targets {
        match enqueue(&app, mac, dir, t, h.timestamp).await {
            Ok(Some(job)) => jobs.push(job),
            Ok(None) => (),
            Err(()) => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    "encoder busy; retry".into(),
                );
            }
        }
    }
    if jobs.is_empty() {
        return (StatusCode::OK, "already delivered or processing".into());
    }
    if !app.refire {
        return (StatusCode::ACCEPTED, "processing".into());
    }

    let mut receipts = Vec::new();
    for job in jobs {
        match job.await {
            Ok(Ok(receipt)) => receipts.push(receipt),
            Ok(Err(_)) => return (StatusCode::BAD_GATEWAY, "clip or delivery failed".into()),
            Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "worker stopped".into()),
        }
    }
    (StatusCode::OK, receipts.join("\n"))
}

async fn enqueue(
    app: &Arc<App>,
    camera: &str,
    dir: &Path,
    t: &Trigger,
    timestamp: i64,
) -> Result<Option<tokio::task::JoinHandle<Result<String>>>, ()> {
    let protect_test = t.event_id.as_deref() == Some("testEventId");
    let dedupe_key = (!protect_test).then(|| {
        (
            camera.to_owned(),
            t.event_id.clone().unwrap_or_else(|| timestamp.to_string()),
        )
    });
    let Some(reservation) =
        DeliveryHistory::reserve(&app.sent, dedupe_key.clone(), &app.slots).map_err(|_| ())?
    else {
        return Ok(None);
    };
    eprintln!("animal webhook accepted for {camera} at {timestamp} (Protect test: {protect_test})");
    let app = Arc::clone(app);
    let dir = dir.to_owned();
    app.note(&dedupe_key, Outcome::Posting, None);
    Ok(Some(tokio::spawn(async move {
        let result = deliver(&app, &dir, timestamp, protect_test).await;
        match &result {
            Ok(receipt) => {
                reservation.complete();
                app.note(&dedupe_key, Outcome::Delivered, Some(receipt));
                eprintln!("delivered message {receipt}");
            }
            Err(e) => {
                if !matches!(e.downcast_ref(), Some(SendError::Unknown(_))) {
                    app.note(&dedupe_key, Outcome::Failed, None);
                }
                eprintln!("delivery failed: {e:#}");
            }
        }
        result
    })))
}

/// The socket stays open when the host loses this address (a changed DHCP lease), but alarms
/// no longer reach it. Say so in the journal, and again when the address is back.
async fn watch_address(ip: IpAddr) {
    let mut present = true;
    loop {
        let now = UdpSocket::bind((ip, 0)).is_ok();
        if now != present {
            present = now;
            if present {
                eprintln!("listen address {ip} is back on this host");
            } else {
                eprintln!("listen address {ip} is gone from this host: alarms cannot arrive");
            }
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenvy::dotenv().ok();
    let url = delivery::webhook_url()?;
    let listen = env::var("EMMA_LISTEN").unwrap_or_else(|_| "127.0.0.1:8787".into());
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    let scratch = tempfile::tempdir()?;
    let feeds = Feeds::open(scratch.path())?;
    let warmup_buffer = feeds.warmup_buffer().to_owned();
    let app = Arc::new(App {
        feeds,
        settings: Settings::from_env()?,
        url,
        refire: env::var("EMMA_MODE").as_deref() == Ok("refire"),
        debug_fps: std::num::NonZeroU32::new(
            env::var("EMMA_DEBUG_FPS")
                .unwrap_or_else(|_| "0".into())
                .parse()
                .context("EMMA_DEBUG_FPS must be a nonnegative integer")?,
        ),
        debug: env::var("EMMA_DEBUG_CMD").ok().filter(|c| !c.is_empty()),
        debug_models: env::var_os("EMMA_DEBUG_MODELS")
            .filter(|d| !d.is_empty())
            .map(|models| {
                Arc::new(DebugModels {
                    dir: models.into(),
                    buffer: warmup_buffer,
                    cell: tokio::sync::OnceCell::new(),
                })
            }),
        client: reqwest::Client::builder()
            .timeout(Duration::from_secs(45))
            .build()?,
        slots: Arc::new(Semaphore::new(8)),
        encoders: Semaphore::new(2),
        sent: Arc::default(),
        ledger: Ledger::from_env(),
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
    tokio::spawn(watch_address(listener.local_addr()?.ip()));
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
