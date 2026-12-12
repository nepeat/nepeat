//! End to end: the real listener and FFmpeg against a local fake Discord multipart receiver,
//! with synthetic 60 fps video (the Rust form of the old scripts/smoke.py). No network and
//! no GPU; it needs `ffmpeg` on PATH and is skipped without it, unless
//! EMMA_TEST_FFMPEG=require (as in the Nix build's check phase).
#![forbid(unsafe_code)]
use anyhow::{Context, Result, bail, ensure};
use axum::{
    Router,
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, StatusCode, Uri, header::CONTENT_TYPE},
};
use live_emma_reaction::playlist;
use serde_json::{Value, json};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    process::Command,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::timeout,
};

// One listener at a time: each encodes on every core.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
async fn smoke_refire() -> Result<()> {
    smoke(Mode::Refire).await
}

#[tokio::test]
async fn smoke_live() -> Result<()> {
    smoke(Mode::Live).await
}

#[tokio::test]
async fn smoke_camera_pool() -> Result<()> {
    smoke(Mode::Pool).await
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Live,
    Refire,
    Pool,
}

pub fn have_ffmpeg() -> bool {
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

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// name -> body of each part of a multipart/form-data body.
fn parts(content_type: &str, body: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
    let boundary = content_type
        .split(';')
        .find_map(|p| p.trim().strip_prefix("boundary="))
        .context("no multipart boundary")?
        .trim_matches('"');
    let delimiter = format!("--{boundary}").into_bytes();
    let mut rest = body;
    let mut out = vec![];
    let start = find(rest, &delimiter).context("no first boundary")?;
    rest = &rest[start + delimiter.len()..];
    while !rest.starts_with(b"--") {
        rest = rest.strip_prefix(b"\r\n").context("bad part start")?;
        let end = find(rest, &delimiter).context("unterminated part")?;
        let part = rest[..end].strip_suffix(b"\r\n").context("bad part end")?;
        let split = find(part, b"\r\n\r\n").context("part without headers")?;
        let headers = String::from_utf8_lossy(&part[..split]);
        let name = headers
            .split(';')
            .find_map(|p| p.trim().strip_prefix("name="))
            .context("part without name")?
            .split("\r\n")
            .next()
            .unwrap_or("")
            .trim_matches('"')
            .to_owned();
        out.push((name, part[split + 4..].to_vec()));
        rest = &rest[end + delimiter.len()..];
    }
    Ok(out)
}

fn le(bytes: &[u8], at: usize, len: usize) -> Result<u32> {
    let b = bytes.get(at..at + len).context("truncated WebP")?;
    Ok(b.iter().rev().fold(0, |n, &x| n << 8 | x as u32))
}

struct Post {
    content: String,
    canvas: (u32, u32),
}

/// The delivered form: the embed shows the attachment, an animation of 7 s,
/// at most 24 fps.
fn check_form(content_type: &str, body: &[u8]) -> Result<Post> {
    let parts = parts(content_type, body)?;
    let part = |name: &str| {
        parts
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, b)| b.as_slice())
            .with_context(|| format!("no {name} part"))
    };
    let payload: Value = serde_json::from_slice(part("payload_json")?)?;
    ensure!(
        payload["embeds"][0]["image"]["url"] == "attachment://emma.webp",
        "embed image"
    );
    let webp = part("files[0]")?;
    ensure!(
        webp.get(..4) == Some(b"RIFF") && webp.get(8..12) == Some(b"WEBP"),
        "not a WebP"
    );
    let mut canvas = None;
    let mut durations = vec![];
    let mut pos = 12;
    while pos + 8 <= webp.len() {
        let size = le(webp, pos + 4, 4)? as usize;
        match &webp[pos..pos + 4] {
            b"VP8X" => canvas = Some((le(webp, pos + 12, 3)? + 1, le(webp, pos + 15, 3)? + 1)),
            b"ANMF" => durations.push(le(webp, pos + 20, 3)?),
            _ => {}
        }
        pos += 8 + size + size % 2;
    }
    let canvas = canvas.context("missing canvas")?;
    let total: u32 = durations.iter().sum();
    let shortest = durations.iter().copied().min().unwrap_or(0);
    ensure!(
        total == 7000 && 1 < durations.len() && durations.len() <= 168 && shortest >= 41,
        "frame durations {durations:?}"
    );
    eprintln!(
        "validated {canvas:?}, {} frames, {total} ms, {} bytes",
        durations.len(),
        webp.len()
    );
    Ok(Post {
        content: payload["content"].as_str().unwrap_or("").to_owned(),
        canvas,
    })
}

async fn discord(
    State(labels): State<UnboundedSender<Result<Post, String>>>,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> (StatusCode, String) {
    let checked = if uri.path() != "/discord" || uri.query() != Some("wait=true") {
        Err(format!("unexpected request {uri}"))
    } else {
        let content_type = headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        check_form(content_type, &body).map_err(|e| format!("{e:#}"))
    };
    let reply = match &checked {
        Ok(post) => {
            let receipt = if post.content.contains("TEST · Protect Alarm Manager") {
                "test-receipt"
            } else if post.canvas == (320, 180) {
                "bed-receipt"
            } else {
                "smoke-receipt"
            };
            (StatusCode::OK, json!({ "id": receipt }).to_string())
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.clone()),
    };
    let _ = labels.send(checked);
    reply
}

async fn label(labels: &mut UnboundedReceiver<Result<Post, String>>, secs: u64) -> Result<String> {
    match timeout(Duration::from_secs(secs), labels.recv()).await {
        Ok(Some(Ok(post))) => {
            ensure!(
                post.canvas == (1920, 1080),
                "unexpected canvas {:?}",
                post.canvas
            );
            Ok(post.content)
        }
        Ok(Some(Err(e))) => bail!("delivered form is wrong: {e}"),
        Ok(None) => bail!("receiver stopped"),
        Err(_) => bail!("nothing delivered within {secs} s"),
    }
}

async fn synthetic_buffer(dir: &Path, start: i64, bed: bool) -> Result<()> {
    let status = Command::new("ffmpeg")
        .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"])
        .arg(if bed {
            "testsrc2=size=320x180:rate=8"
        } else {
            "testsrc2=size=320x180:rate=60,pad=2560:1440:1120:630"
        })
        .args(["-t", "7", "-c:v", "mpeg2video", "-f", "mpegts"])
        .arg(dir.join("0.ts"))
        .status()
        .await?;
    ensure!(status.success(), "ffmpeg could not make the test video");
    let segments = [playlist::Segment {
        name: "0.ts".into(),
        seconds: 7.0,
        at: playlist::isoformat(start * 1_000_000)?,
    }];
    std::fs::write(dir.join("live.m3u8"), playlist::render(&segments))?;
    Ok(())
}

async fn smoke(mode: Mode) -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let _one = SERIAL.lock().await;
    let tmp = tempfile::tempdir()?;
    let (send, mut labels) = unbounded_channel();
    let receiver = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let receiver_addr = receiver.local_addr()?;
    let app = Router::new()
        .fallback(discord)
        .layer(DefaultBodyLimit::max(64 << 20))
        .with_state(send);
    tokio::spawn(async move { axum::serve(receiver, app).await });

    let listen = {
        let probe = std::net::TcpListener::bind("127.0.0.1:0")?;
        probe.local_addr()?
    };
    let start = chrono::Utc::now().timestamp() - 20;
    let mut command = Command::new(env!("CARGO_BIN_EXE_live-emma-reaction"));
    command.env_clear();
    let webhook = format!("http://{receiver_addr}/discord");
    match mode {
        Mode::Live => command
            .env("EMMA_DEPLOYMENT", "prod")
            .env("DISCORD_WEBHOOK_PROD", &webhook),
        Mode::Refire => command
            .env("EMMA_DEPLOYMENT", "test")
            .env("DISCORD_WEBHOOK_TEST", &webhook),
        Mode::Pool => command.env("DISCORD_WEBHOOK", &webhook),
    };
    if mode == Mode::Pool {
        command.env("EMMA_CAMERA_MACS", "020000000001,02:00:00:00:00:02");
        for (mac, bed) in [("020000000001", false), ("020000000002", true)] {
            let dir = tmp.path().join(mac);
            std::fs::create_dir(&dir)?;
            synthetic_buffer(&dir, start, bed).await?;
        }
    } else {
        synthetic_buffer(tmp.path(), start, false).await?;
    }
    // A clean environment and a working directory without .env: nothing reaches Protect,
    // Discord or the GPU, whatever the shell or a .env would configure.
    let mut server = command
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("TMPDIR", tmp.path())
        .env("EMMA_BUFFER", tmp.path())
        .env("EMMA_LISTEN", listen.to_string())
        .env(
            "EMMA_MODE",
            if mode == Mode::Live { "live" } else { "refire" },
        )
        .env("DISCORD_UPLOAD_BYTES", "10485760")
        .env("EMMA_MAX_POST_MS", "15000")
        .env("EMMA_EXTEND_QUALITY", "75")
        .env("EMMA_DEBUG_CMD", "")
        .env("EMMA_DEBUG_MODELS", "")
        .current_dir(tmp.path())
        .kill_on_drop(true)
        .spawn()
        .context("cannot start the listener")?;

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(300))
        .build()?;
    let mut up = false;
    for _ in 0..100 {
        if client
            .get(format!("http://{listen}/healthz"))
            .send()
            .await
            .is_ok()
        {
            up = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    ensure!(up, "listener did not come up");

    let mut trigger = json!({"device": "FAKE_MAC", "key": "person", "eventId": "smoke"});
    let fire = |triggers: Value| {
        let payload = json!({
            "timestamp": 1000 * start + 1000,
            "alarm": {"triggers": triggers, "metadata": "x".repeat(256 * 1024)},
        });
        let request = client
            .post(format!("http://{listen}/protect"))
            .json(&payload);
        async move {
            let res = request.send().await?;
            anyhow::Ok((res.status().as_u16(), res.text().await?))
        }
    };
    assert_eq!(
        fire(json!([trigger])).await?.0,
        204,
        "a person trigger is ignored"
    );
    trigger["key"] = json!("animal");
    if mode == Mode::Pool {
        // Missing and unconfigured devices cannot select a feed, even for previews.
        let unknown = json!({"device":"020000000099", "key":"animal", "eventId":"smoke"});
        let missing = json!({"key":"animal", "eventId":"testEventId"});
        assert_eq!(fire(json!([missing, unknown])).await?.0, 204);
        let bowl = json!({"device":"020000000001", "key":"animal", "eventId":"smoke"});
        let bed = json!({"device":"02-00-00-00-00-02", "key":"cat", "eventId":"smoke"});
        // Same ID and timestamp on two cameras. The receiver derives each receipt
        // from the actual WebP dimensions so swapped buffers fail this assertion.
        assert_eq!(
            fire(json!([unknown, bed, bowl, bed])).await?,
            (200, "bed-receipt\nsmoke-receipt".into())
        );
        assert_eq!(
            fire(json!([bowl, bed])).await?,
            (200, "already delivered or processing".into())
        );
    } else if mode == Mode::Live {
        assert_eq!(fire(json!([trigger])).await?.0, 202);
        assert_eq!(
            label(&mut labels, 60).await?,
            "",
            "live posts are unlabelled"
        );
    } else {
        assert_eq!(fire(json!([trigger])).await?, (200, "smoke-receipt".into()));
        assert!(label(&mut labels, 5).await?.contains("EVENT REFIRE"));
        if let Some(t) = trigger.as_object_mut() {
            t.remove("device");
        }
        assert_eq!(
            fire(json!([trigger])).await?,
            (200, "already delivered or processing".into())
        );
        trigger["eventId"] = json!("testEventId");
        for _ in 0..2 {
            assert_eq!(fire(json!([trigger])).await?, (200, "test-receipt".into()));
            assert!(
                label(&mut labels, 5)
                    .await?
                    .contains("TEST · Protect Alarm Manager")
            );
        }
    }
    server.start_kill()?;
    server.wait().await?;
    Ok(())
}
