//! Archived Protect events: which are animal sightings on the camera, and the files a
//! replay needs (`review.mp4`, `0.ts` + `live.m3u8` for EMMA_BUFFER, `alarm.json`).
use crate::{
    clip::{POST_ROLL_MS, PRE_ROLL_MS},
    playlist,
    protect::Session,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{DirBuilder, OpenOptions},
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::Path,
};
use tokio::{io::AsyncWriteExt, process::Command};

/// How far back the listing looks.
pub const LOOKBACK_MS: i64 = 7 * 86_400_000;
/// Events per request.
const PAGE: usize = 100;
/// Event IDs are used in a URL path.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
}

#[derive(Deserialize)]
pub struct Event {
    pub id: String,
    #[serde(default)]
    camera: Value,
    #[serde(default, rename = "smartDetectTypes")]
    smart_detect_types: Value,
    start: Value,
}

impl Event {
    /// Start of the detection, epoch ms.
    pub fn start(&self) -> Result<i64> {
        match &self.start {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f.trunc() as i64)),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }
        .with_context(|| format!("event {} has no usable start", self.id))
    }
    fn is_animal_on(&self, camera: &str) -> bool {
        self.camera.as_str() == Some(camera)
            && self
                .smart_detect_types
                .as_array()
                .is_some_and(|types| types.iter().any(|t| t == "animal"))
    }
}

/// The query for the listing: animal smart detections on the camera, newest first.
pub fn list_query(camera: &str, now_ms: i64) -> Vec<(&'static str, String)> {
    range_query(camera, now_ms - LOOKBACK_MS, now_ms)
}

fn range_query(camera: &str, from: i64, to: i64) -> Vec<(&'static str, String)> {
    vec![
        ("cameras", camera.to_owned()),
        ("types", "smartDetectZone".into()),
        ("start", from.to_string()),
        ("end", to.to_string()),
        ("smartDetectTypes", "animal".into()),
        ("limit", PAGE.to_string()),
        ("orderDirection", "DESC".into()),
    ]
}

/// Animal detections on the camera that started in `from..to` (ms), with their starts, each
/// once. Asks for page after page, newest first.
pub async fn between(
    client: &reqwest::Client,
    session: &Session,
    camera: &str,
    from: i64,
    to: i64,
) -> Result<Vec<(i64, Event)>> {
    let mut seen = HashSet::new();
    let mut found = vec![];
    let mut end = to;
    loop {
        let page: Vec<Event> = session
            .get(client, "api/events", &range_query(camera, from, end))
            .await?
            .json()
            .await?;
        let full = page.len() >= PAGE;
        let known = seen.len();
        for event in page {
            let start = event.start()?;
            end = end.min(start + 1);
            if seen.insert(event.id.clone())
                && event.is_animal_on(camera)
                && (from..to).contains(&start)
            {
                found.push((start, event));
            }
        }
        if !full {
            return Ok(found);
        }
        ensure!(seen.len() > known, "Protect repeats a page of events");
    }
}

/// Download the camera's recording of `window` as `review.mp4` in `out`.
pub async fn export(
    client: &reqwest::Client,
    session: &Session,
    camera: &str,
    window: (i64, i64),
    out: &Path,
) -> Result<()> {
    let query = [
        ("camera", camera.to_owned()),
        ("channel", "0".into()),
        ("start", window.0.to_string()),
        ("end", window.1.to_string()),
    ];
    let mut res = session.get(client, "api/video/export", &query).await?;
    let path = out.join("review.mp4");
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .await
        .with_context(|| format!("cannot create {}", path.display()))?;
    while let Some(chunk) = res.chunk().await.context("export download failed")? {
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(())
}

/// Animal detections on the camera, in order, each once (this recorder lists some twice).
pub fn candidates(events: Vec<Event>, camera: &str) -> Vec<Event> {
    let mut seen = HashSet::new();
    events
        .into_iter()
        .filter(|e| seen.insert(e.id.clone()))
        .filter(|e| e.is_animal_on(camera))
        .collect()
}

/// The span to export around an event. The export begins on the keyframe at or before the
/// requested start (one-second GOP here), so ask for more and date it from its end.
pub fn window(start: i64) -> (i64, i64) {
    window_until(start, POST_ROLL_MS)
}

/// The same with footage for a clip that runs up to `max_post_ms` after the event.
pub fn window_until(start: i64, max_post_ms: i64) -> (i64, i64) {
    (
        start - PRE_ROLL_MS - 2000,
        start + max_post_ms.max(POST_ROLL_MS) + 2000,
    )
}

/// Wall-clock time of the export's first frame, dated from the end of the window. An export
/// that does not reach back to the pre-roll (or reaches implausibly far) is refused.
pub fn first_frame((clip_start, clip_end): (i64, i64), start: i64, seconds: f64) -> Result<i64> {
    let first = clip_end - (seconds * 1000.0).round_ties_even() as i64;
    ensure!(
        (clip_start - 3000..=start - PRE_ROLL_MS).contains(&first),
        "incomplete export; skip refire"
    );
    Ok(first)
}

/// `live.m3u8` for the one segment `0.ts` that starts at `first` (ms).
pub fn live_playlist(seconds: f64, first: i64) -> Result<String> {
    Ok(playlist::render(&[playlist::Segment {
        name: "0.ts".into(),
        seconds,
        at: playlist::stamp_ms(first * 1000)?,
    }]))
}

#[derive(Serialize)]
struct Replay<'a> {
    alarm: Alarm<'a>,
    timestamp: i64,
}
#[derive(Serialize)]
struct Alarm<'a> {
    name: &'a str,
    sources: [Source<'a>; 1],
    conditions: [Condition<'a>; 1],
    triggers: [Trigger<'a>; 1],
}
#[derive(Serialize)]
struct Source<'a> {
    device: &'a str,
    #[serde(rename = "type")]
    kind: &'a str,
}
#[derive(Serialize)]
struct Condition<'a> {
    condition: Is<'a>,
}
#[derive(Serialize)]
struct Is<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    source: &'a str,
}
#[derive(Serialize)]
struct Trigger<'a> {
    key: &'a str,
    device: &'a str,
    #[serde(rename = "eventId")]
    event_id: &'a str,
}

/// JSON laid out like Python's `json.dumps` (`", "` and `": "`), so the files match.
struct PythonStyle;
impl serde_json::ser::Formatter for PythonStyle {
    fn begin_array_value<W: ?Sized + Write>(
        &mut self,
        w: &mut W,
        first: bool,
    ) -> std::io::Result<()> {
        if first { Ok(()) } else { w.write_all(b", ") }
    }
    fn begin_object_key<W: ?Sized + Write>(
        &mut self,
        w: &mut W,
        first: bool,
    ) -> std::io::Result<()> {
        if first { Ok(()) } else { w.write_all(b", ") }
    }
    fn begin_object_value<W: ?Sized + Write>(&mut self, w: &mut W) -> std::io::Result<()> {
        w.write_all(b": ")
    }
}

/// The Alarm Manager POST body that replays the event (`alarm.json`) on the camera `mac`.
pub fn alarm_json(event_id: &str, start: i64, mac: &str) -> Result<String> {
    let replay = Replay {
        alarm: Alarm {
            name: "Emma animal detection",
            sources: [Source {
                device: mac,
                kind: "include",
            }],
            conditions: [Condition {
                condition: Is {
                    kind: "is",
                    source: "animal",
                },
            }],
            triggers: [Trigger {
                key: "animal",
                device: mac,
                event_id,
            }],
        },
        timestamp: start,
    };
    let mut out = vec![];
    replay.serialize(&mut serde_json::Serializer::with_formatter(
        &mut out,
        PythonStyle,
    ))?;
    Ok(String::from_utf8(out)?)
}

/// A new directory only the user can enter. An existing path is never reused.
pub fn private_dir(path: &Path) -> Result<()> {
    DirBuilder::new()
        .mode(0o700)
        .create(path)
        .with_context(|| format!("cannot create new directory {}", path.display()))
}

/// Refuse early (before any request) when the output path exists already.
pub fn refuse_existing(path: &Path) -> Result<()> {
    if path.symlink_metadata().is_ok() {
        bail!("{} exists; choose a new directory", path.display());
    }
    Ok(())
}

/// Write a new file (mode 0600); an existing one is never replaced.
pub fn write_new(path: &Path, data: &[u8]) -> Result<()> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .and_then(|mut f| f.write_all(data))
        .with_context(|| format!("cannot write {}", path.display()))
}

/// After `review.mp4` is in `out`: the MPEG-TS copy the listener clips from, its dated
/// playlist and the alarm to replay.
pub async fn finish(
    out: &Path,
    event_id: &str,
    start: i64,
    window: (i64, i64),
    mac: &str,
) -> Result<()> {
    let status = Command::new("ffmpeg")
        .current_dir(out)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-i",
            "review.mp4",
            "-map",
            "0:v:0",
        ])
        .args(["-c", "copy", "-f", "mpegts", "0.ts"])
        .status()
        .await
        .context("cannot run ffmpeg")?;
    ensure!(
        status.success(),
        "ffmpeg could not copy the export ({status})"
    );
    let probe = Command::new("ffprobe")
        .current_dir(out)
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries"])
        .args(["stream=duration", "-of", "csv=p=0", "review.mp4"])
        .output()
        .await
        .context("cannot run ffprobe")?;
    ensure!(probe.status.success(), "ffprobe failed ({})", probe.status);
    let text = String::from_utf8_lossy(&probe.stdout);
    let line = text.lines().next().unwrap_or("").trim();
    let seconds: f64 = line
        .parse()
        .with_context(|| format!("ffprobe gave no video duration ({line:?})"))?;
    let first = first_frame(window, start, seconds)?;
    write_new(
        &out.join("live.m3u8"),
        live_playlist(seconds, first)?.as_bytes(),
    )?;
    write_new(
        &out.join("alarm.json"),
        alarm_json(event_id, start, mac)?.as_bytes(),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: &str, camera: &str, types: Value) -> Event {
        serde_json::from_value(serde_json::json!({
            "id": id, "camera": camera, "smartDetectTypes": types, "start": 1_764_200_401_234i64,
        }))
        .unwrap()
    }

    #[test]
    fn candidates_are_animals_on_the_camera_once() {
        let animal = serde_json::json!(["animal"]);
        let events = vec![
            event("a", "cam", animal.clone()),
            event("b", "other", animal.clone()),
            event("a", "cam", animal.clone()),
            event("c", "cam", serde_json::json!(["person", "animal"])),
            event("d", "cam", serde_json::json!(["person"])),
            event("e", "cam", Value::Null),
        ];
        let ids: Vec<String> = candidates(events, "cam")
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert_eq!(ids, ["a", "c"]);
        let missing: Event = serde_json::from_str(r#"{"id":"f","start":1.5e12}"#).unwrap();
        assert!(!missing.is_animal_on("cam"));
        assert_eq!(missing.start().unwrap(), 1_500_000_000_000);
        let bad: Event = serde_json::from_str(r#"{"id":"g","start":null}"#).unwrap();
        assert!(bad.start().is_err());
    }

    #[test]
    fn ids_are_path_safe() {
        assert!(valid_id("6790a1b2-00ff-4c3d"));
        assert!(!valid_id(""));
        assert!(!valid_id("../x"));
        assert!(!valid_id("a?b"));
    }

    #[test]
    fn query_looks_back_a_week() {
        let q = list_query("cam", 1_000_000_000_000);
        assert_eq!(q[2], ("start", "999395200000".to_owned()));
        assert_eq!(q[3], ("end", "1000000000000".to_owned()));
    }

    #[test]
    fn export_is_dated_from_its_end() {
        let start = 1_764_200_401_234;
        let w = window(start);
        assert_eq!(w, (start - 3000, start + 8000));
        // an export from the keyframe 0.4 s before the requested start
        assert_eq!(first_frame(w, start, 11.4).unwrap(), start - 3400);
        // the shortest acceptable export still reaches the pre-roll
        assert_eq!(first_frame(w, start, 9.0).unwrap(), start - 1000);
        assert!(first_frame(w, start, 8.999).is_err());
        assert!(first_frame(w, start, 14.0).unwrap() == start - 6000);
        assert!(first_frame(w, start, 14.001).is_err());
        // Python's round() is half to even: 10062.5 ms is 10062
        assert_eq!(first_frame(w, start, 10.0625).unwrap(), w.1 - 10_062);
    }

    #[test]
    fn replay_files_match_python() {
        // python3: json.dumps({"alarm": alarm, "timestamp": start}) as scripts/history.py writes it
        assert_eq!(
            alarm_json("abc-1", 1_764_200_401_234, "AABBCCDDEEFF").unwrap(),
            r#"{"alarm": {"name": "Emma animal detection", "sources": [{"device": "AABBCCDDEEFF", "type": "include"}], "conditions": [{"condition": {"type": "is", "source": "animal"}}], "triggers": [{"key": "animal", "device": "AABBCCDDEEFF", "eventId": "abc-1"}]}, "timestamp": 1764200401234}"#
        );
        assert_eq!(
            live_playlist(11.4, 1_764_200_397_834).unwrap(),
            "#EXTM3U\n#EXTINF:11.400000,\n#EXT-X-PROGRAM-DATE-TIME:2025-11-26T23:39:57.834+00:00\n0.ts\n"
        );
    }

    #[test]
    fn files_and_directories_are_new_and_private() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("review");
        refuse_existing(&dir).unwrap();
        private_dir(&dir).unwrap();
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0);
        assert!(refuse_existing(&dir).is_err());
        assert!(private_dir(&dir).is_err());
        write_new(&dir.join("f"), b"one").unwrap();
        assert!(write_new(&dir.join("f"), b"two").is_err());
        assert_eq!(std::fs::read(dir.join("f")).unwrap(), b"one");
    }
}
