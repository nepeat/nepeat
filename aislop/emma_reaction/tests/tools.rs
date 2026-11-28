//! emma-tool against real FFmpeg on synthetic exports (no network): export-buffer end to
//! end, and the replay files history writes once the export is downloaded. Skipped without
//! `ffmpeg` on PATH unless EMMA_TEST_FFMPEG=require.
#![forbid(unsafe_code)]
use anyhow::{Context, Result, ensure};
use live_emma_reaction::history;
use std::{os::unix::fs::PermissionsExt, path::Path, process::Stdio};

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

/// An H.264 MP4 like a Protect export: `seconds` long, a keyframe every second.
fn export(path: &Path, seconds: &str) -> Result<()> {
    let status = std::process::Command::new("ffmpeg")
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=25",
        ])
        .args([
            "-t", seconds, "-c:v", "libx264", "-g", "25", "-pix_fmt", "yuv420p",
        ])
        .arg(path)
        .status()?;
    ensure!(status.success(), "ffmpeg could not make the test export");
    Ok(())
}

fn tool() -> std::process::Command {
    let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_emma-tool"));
    cmd.env_remove("PROTECT_COOKIE")
        .env_remove("PROTECT_USER")
        .env_remove("PROTECT_PASS")
        .env_remove("EMMA_CAMERA_MAC");
    cmd
}

#[test]
fn export_buffer_writes_a_dated_buffer() -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let tmp = tempfile::tempdir()?;
    let input = tmp.path().join("export.mp4");
    export(&input, "9")?;
    let out = tmp.path().join("buffer");
    let run = tool()
        .args(["export-buffer"])
        .arg(&input)
        .args(["--start", "2026-11-26T19:10:00.250-08:00", "--out"])
        .arg(&out)
        .output()?;
    ensure!(
        run.status.success(),
        "export-buffer failed: {}",
        String::from_utf8_lossy(&run.stderr)
    );
    let said = String::from_utf8(run.stdout)?;
    assert_eq!(
        said.trim(),
        "5 segments through 2026-11-27T03:10:09.250000+00:00"
    );
    let mode = std::fs::metadata(&out)?.permissions().mode();
    assert_eq!(mode & 0o077, 0, "buffer directory is private");
    let live = std::fs::read_to_string(out.join("live.m3u8"))?;
    assert!(live.starts_with(
        "#EXTM3U\n#EXTINF:2.000000,\n#EXT-X-PROGRAM-DATE-TIME:2026-11-27T03:10:00.250+0000\n000000000.ts\n"
    ));
    assert!(live.contains("#EXT-X-PROGRAM-DATE-TIME:2026-11-27T03:10:08.250+0000\n000000004.ts\n"));
    assert!(!out.join("raw.m3u8").exists());
    for i in 0..5 {
        assert!(out.join(format!("{i:09}.ts")).exists());
    }
    // An existing directory is never reused.
    let again = tool()
        .args(["export-buffer"])
        .arg(&input)
        .args(["--start", "2026-11-27T03:10:00Z", "--out"])
        .arg(&out)
        .output()?;
    assert!(!again.status.success());
    assert_eq!(std::fs::read_to_string(out.join("live.m3u8"))?, live);
    // A naive time is refused before anything is made.
    let naive = tool()
        .args(["export-buffer"])
        .arg(&input)
        .args(["--start", "2026-11-27T03:10:00", "--out"])
        .arg(tmp.path().join("naive"))
        .output()?;
    assert_eq!(naive.status.code(), Some(2));
    assert!(!tmp.path().join("naive").exists());
    Ok(())
}

#[tokio::test]
async fn history_finishes_a_downloaded_export() -> Result<()> {
    if !have_ffmpeg() {
        return Ok(());
    }
    let tmp = tempfile::tempdir()?;
    let start = 1_764_200_401_234;
    let window = history::window(start);
    // A full export: 11 s, so its first frame is 3 s before the event.
    let out = tmp.path().join("review");
    history::private_dir(&out)?;
    export(&out.join("review.mp4"), "11")?;
    history::finish(&out, "abc-1", start, window, "AABBCCDDEEFF").await?;
    let live = std::fs::read_to_string(out.join("live.m3u8"))?;
    assert_eq!(
        live,
        "#EXTM3U\n#EXTINF:11.000000,\n#EXT-X-PROGRAM-DATE-TIME:2025-11-26T23:39:58.234+00:00\n0.ts\n"
    );
    let alarm = std::fs::read_to_string(out.join("alarm.json"))?;
    assert_eq!(alarm, history::alarm_json("abc-1", start, "AABBCCDDEEFF")?);
    assert!(out.join("0.ts").metadata().context("0.ts")?.len() > 0);
    // An export that misses the pre-roll is refused and leaves no replay files.
    let short = tmp.path().join("short");
    history::private_dir(&short)?;
    export(&short.join("review.mp4"), "8")?;
    let err = history::finish(&short, "abc-1", start, window, "AABBCCDDEEFF").await;
    assert!(err.is_err_and(|e| e.to_string().contains("incomplete export")));
    assert!(!short.join("live.m3u8").exists() && !short.join("alarm.json").exists());
    Ok(())
}

#[test]
fn history_needs_credentials_before_any_request() -> Result<()> {
    let run = tool()
        .arg("history")
        .env("PROTECT_IP", "192.0.2.1")
        .output()?;
    assert_eq!(run.status.code(), Some(2));
    assert!(
        String::from_utf8_lossy(&run.stderr)
            .contains("PROTECT_USER and PROTECT_PASS, or PROTECT_COOKIE")
    );
    let tmp = tempfile::tempdir()?;
    // An existing --out is refused before the login (192.0.2.1 is never contacted).
    let run = tool()
        .args(["history", "--event", "abc", "--out"])
        .arg(tmp.path())
        .env("PROTECT_IP", "192.0.2.1")
        .env("PROTECT_APIKEY", "x")
        .env("PROTECT_COOKIE", "x=y")
        .env("EMMA_CAMERA_MAC", "AA:BB:CC:DD:EE:FF")
        .output()?;
    assert_eq!(run.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&run.stderr).contains("exists; choose a new directory"));
    // So is a missing camera MAC.
    let run = tool()
        .args(["history", "--event", "abc", "--out"])
        .arg(tmp.path().join("new"))
        .env("PROTECT_IP", "192.0.2.1")
        .env("PROTECT_APIKEY", "x")
        .env("PROTECT_COOKIE", "x=y")
        .output()?;
    assert_eq!(run.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&run.stderr).contains("EMMA_CAMERA_MAC is not set"));
    assert!(!tmp.path().join("new").exists());
    Ok(())
}
