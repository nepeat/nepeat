//! emma-tool backfill end to end: a fake recorder and a fake Discord on loopback, real FFmpeg.
//! Skipped without ffmpeg on PATH unless EMMA_TEST_FFMPEG=require.
#![forbid(unsafe_code)]
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{HeaderMap, StatusCode, header::SET_COOKIE},
    response::IntoResponse,
    routing::{get, post},
};
use live_emma_reaction::ledger::{Ledger, State as Outcome};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
};
use tokio::process::Command;

const BOWL: &str = "020000000001";
const BED: &str = "020000000002";
const START: i64 = 1_764_200_400_000;
/// More than one page of events per camera.
const OTHERS: i64 = 120;

struct Fake {
    video: Vec<u8>,
    /// Whether the account may view the cameras.
    sees: bool,
    /// Answers for the next posts; 200 when empty.
    answers: Vec<StatusCode>,
    exported: Vec<i64>,
    posts: Vec<Value>,
}
type Shared = Arc<Mutex<Fake>>;

fn event(id: &str, camera: &str, start: i64, kind: &str) -> Value {
    json!({"id": id, "camera": camera, "start": start, "smartDetectTypes": [kind]})
}

fn recorded() -> Vec<Value> {
    let mut all = vec![
        event("before", "bowl", START - 1, "animal"),
        event("second", "bowl", START + 20_000, "animal"),
        event("live", "bowl", START + 30_000, "animal"),
        event("first", "bed", START + 10_000, "animal"),
        event("third", "bed", START + 40_000, "animal"),
        event("after", "bed", START + 3_600_000, "animal"),
    ];
    for i in 0..OTHERS {
        all.push(event(
            &format!("person-{i}"),
            "bowl",
            START + 50_000 + i,
            "person",
        ));
    }
    all
}

/// Like the recorder: newest first, at most limit of them, and nothing at all (not an error)
/// for a camera the account may not view.
async fn events(
    State(fake): State<Shared>,
    Query(q): Query<HashMap<String, String>>,
) -> Json<Vec<Value>> {
    let number = |name: &str| q[name].parse::<i64>().unwrap();
    let mut found: Vec<Value> = recorded()
        .into_iter()
        .filter(|e| fake.lock().unwrap().sees && e["camera"] == q["cameras"])
        .filter(|e| (number("start")..=number("end")).contains(&e["start"].as_i64().unwrap()))
        .collect();
    found.sort_by_key(|e| -e["start"].as_i64().unwrap());
    found.truncate(number("limit") as usize);
    Json(found)
}

async fn export(State(fake): State<Shared>, Query(q): Query<HashMap<String, String>>) -> Vec<u8> {
    let mut fake = fake.lock().unwrap();
    fake.exported.push(q["start"].parse().unwrap());
    fake.video.clone()
}

async fn discord(State(fake): State<Shared>, headers: HeaderMap, body: Bytes) -> impl IntoResponse {
    assert!(
        headers["content-type"]
            .to_str()
            .unwrap()
            .starts_with("multipart/form-data")
    );
    let mut fake = fake.lock().unwrap();
    if !fake.answers.is_empty() {
        let status = fake.answers.remove(0);
        return (status, Json(json!({"retry_after": 0.05})));
    }
    let text = String::from_utf8_lossy(&body);
    let payload = text
        .split("\r\n")
        .find(|line| line.starts_with('{'))
        .expect("payload_json");
    assert!(body.windows(4).any(|w| w == b"WEBP"));
    fake.posts.push(serde_json::from_str(payload).unwrap());
    let id = fake.posts.len().to_string();
    (StatusCode::OK, Json(json!({"id": id})))
}

struct Bench {
    fake: Shared,
    origin: String,
    dir: tempfile::TempDir,
}

impl Bench {
    async fn new() -> Result<Bench> {
        let dir = tempfile::tempdir()?;
        // Four seconds longer than requested, from a keyframe that far ahead of the window.
        let video = dir.path().join("export.mp4");
        let status = Command::new("ffmpeg")
            .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"])
            .arg("testsrc2=size=320x180:rate=8")
            .args([
                "-t", "15", "-c:v", "libx264", "-g", "8", "-pix_fmt", "yuv420p",
            ])
            .arg(&video)
            .status()
            .await?;
        ensure!(status.success(), "ffmpeg could not make the test export");
        let fake = Arc::new(Mutex::new(Fake {
            video: std::fs::read(&video)?,
            sees: true,
            answers: vec![],
            exported: vec![],
            posts: vec![],
        }));
        let cameras = || json!([{"id": "bowl", "mac": BOWL}, {"id": "bed", "mac": BED}]);
        let app = Router::new()
            .route(
                "/api/auth/login",
                post(|| async { ([(SET_COOKIE, "TOKEN=x; path=/")], "{}") }),
            )
            .route(
                "/proxy/protect/integration/v1/cameras",
                get(move || async move { Json(cameras()) }),
            )
            .route(
                "/proxy/protect/api/bootstrap",
                get(move |State(fake): State<Shared>| async move {
                    let sees = fake.lock().unwrap().sees;
                    Json(json!({"cameras": if sees { cameras() } else { json!([]) }}))
                }),
            )
            .route("/proxy/protect/api/events", get(events))
            .route("/proxy/protect/api/video/export", get(export))
            .route("/discord", post(discord))
            .layer(DefaultBodyLimit::max(64 << 20))
            .with_state(fake.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let origin = format!("http://{}", listener.local_addr()?);
        tokio::spawn(async move { axum::serve(listener, app).await });
        Ok(Bench { fake, origin, dir })
    }

    fn record(&self) -> PathBuf {
        self.dir.path().join("delivered.jsonl")
    }

    /// Exit status, stdout and stderr of a backfill of the hour from START.
    async fn run(&self, extra: &[&str]) -> Result<(bool, String, String)> {
        let time = |ms: i64| {
            chrono::DateTime::from_timestamp_millis(ms)
                .context("time")
                .map(|t| t.to_rfc3339())
        };
        let run = Command::new(env!("CARGO_BIN_EXE_emma-tool"))
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("TMPDIR", self.dir.path())
            .env("PROTECT_IP", &self.origin)
            .env("PROTECT_APIKEY", "key")
            .env("PROTECT_USER", "user")
            .env("PROTECT_PASS", "pass")
            .env("EMMA_CAMERA_MACS", format!("{BOWL},{BED}"))
            .env("EMMA_DEPLOYMENT", "prod")
            .env("DISCORD_WEBHOOK_PROD", format!("{}/discord", self.origin))
            .env("EMMA_DELIVERED", self.record())
            .env("EMMA_MAX_POST_MS", "6000")
            .args([
                "backfill",
                "--from",
                &time(START)?,
                "--to",
                &time(START + 3_600_000)?,
            ])
            .args(extra)
            .stdin(Stdio::null())
            .output()
            .await?;
        Ok((
            run.status.success(),
            String::from_utf8(run.stdout)?,
            String::from_utf8(run.stderr)?,
        ))
    }

    fn times(&self) -> Vec<i64> {
        let fake = self.fake.lock().unwrap();
        fake.posts
            .iter()
            .map(|p| {
                let at = p["embeds"][0]["timestamp"].as_str().unwrap();
                chrono::DateTime::parse_from_rfc3339(at)
                    .unwrap()
                    .timestamp_millis()
                    - START
            })
            .collect()
    }
}

fn have_ffmpeg() -> bool {
    let found = std::process::Command::new("ffmpeg")
        .arg("-version")
        .stdout(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    if !found {
        assert!(
            std::env::var("EMMA_TEST_FFMPEG").as_deref() != Ok("require"),
            "ffmpeg is required (EMMA_TEST_FFMPEG=require) but not on PATH"
        );
        eprintln!("SKIP: ffmpeg is not on PATH");
    }
    found
}

fn no_scratch_left(dir: &Path) -> Result<()> {
    let left = std::fs::read_dir(dir)?.count();
    ensure!(
        left == 2,
        "{left} files instead of the export and the record"
    );
    Ok(())
}

#[tokio::test]
async fn posts_each_missed_event_once_and_in_order() -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let bench = Bench::new().await?;
    let ledger = Ledger::new(bench.record());
    ledger.record(BOWL, "live", Outcome::Delivered, Some("0"))?;

    let (ok, out, err) = bench.run(&[]).await?;
    assert!(ok, "{err}");
    assert!(out.contains("camera 1 live already delivered"), "{out}");
    assert!(out.contains("2025-11-26 camera 2: 2 to post"), "{out}");
    assert!(
        out.contains("4 events, 3 to post\nDry run: nothing was posted."),
        "{out}"
    );
    assert!(!out.contains("person") && !out.contains("before") && !out.contains("after"));
    assert!(!out.contains(BOWL), "no MACs in the output");
    assert!(bench.times().is_empty() && bench.fake.lock().unwrap().exported.is_empty());

    // Thinned out: "live" and "third" are 10 and 30 s after the last one kept on their cameras.
    let (ok, out, err) = bench.run(&["--gap", "1"]).await?;
    assert!(ok, "{err}");
    assert!(out.contains("camera 2 third left out by --gap"), "{out}");
    assert!(out.contains("4 events, 2 to post"), "{out}");

    // One, through a rate limit.
    bench.fake.lock().unwrap().answers = vec![StatusCode::TOO_MANY_REQUESTS];
    let (ok, _, err) = bench.run(&["--post", "--limit", "1"]).await?;
    assert!(ok, "{err}");
    assert!(err.contains("rate limit"), "{err}");
    assert_eq!(bench.times(), [10_000]);

    // Discord refuses the next one: stop there, and carry on in the next run.
    bench.fake.lock().unwrap().answers = vec![StatusCode::BAD_REQUEST];
    let (ok, _, err) = bench.run(&["--post"]).await?;
    assert!(
        !ok && err.contains("stopped at second after 0 posts"),
        "{err}"
    );
    let (ok, out, err) = bench.run(&["--post"]).await?;
    assert!(ok, "{err}");
    assert!(out.contains("2 posted, 0 without a clip"), "{out}");
    assert_eq!(bench.times(), [10_000, 20_000, 40_000]);

    let (ok, out, err) = bench.run(&["--post"]).await?;
    assert!(ok, "{err}");
    assert!(out.contains("4 events, 0 to post"), "{out}");
    assert_eq!(bench.times().len(), 3);
    let fake = bench.fake.lock().unwrap();
    for p in &fake.posts {
        assert_eq!(p["embeds"][0]["title"], "live emma reaction!");
        assert_eq!(p["embeds"][0]["footer"]["text"], "backfill");
    }
    assert_eq!(fake.exported[0], START + 10_000 - 3_000);
    no_scratch_left(bench.dir.path())
}

#[tokio::test]
async fn never_repeats_a_post_with_an_unknown_outcome() -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let bench = Bench::new().await?;
    bench.fake.lock().unwrap().answers = vec![StatusCode::BAD_GATEWAY];
    let (ok, _, err) = bench.run(&["--post"]).await?;
    assert!(!ok && err.contains("it may have been posted"), "{err}");
    let (ok, out, err) = bench.run(&["--post"]).await?;
    assert!(ok, "{err}");
    assert!(
        out.contains("first skipped: in progress, or its outcome is unknown"),
        "{out}"
    );
    assert_eq!(bench.times(), [20_000, 30_000, 40_000]);
    Ok(())
}

#[tokio::test]
async fn an_account_without_the_cameras_is_an_error() -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let bench = Bench::new().await?;
    bench.fake.lock().unwrap().sees = false;
    let (ok, out, err) = bench.run(&[]).await?;
    assert!(!ok && err.contains("cannot view camera 1"), "{err}");
    assert!(out.is_empty(), "{out}");
    Ok(())
}
