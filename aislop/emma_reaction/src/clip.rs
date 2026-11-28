use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Utc};
use std::{path::Path, time::Duration};
use tokio::{
    fs,
    process::Command,
    time::{sleep, timeout},
};

pub const PRE_ROLL_MS: i64 = 1_000;
// Every clip runs at least this long after the event; longer only while it fits.
pub const POST_ROLL_MS: i64 = 6_000;
const FULL: (u32, u32, u32) = (24, 1920, 1080);

// Closed segments from the one holding `start`, and where their unbroken
// wall-clock run ends (at most the first segment boundary at or after `stop`).
pub(crate) fn coverage(playlist: &str, start: i64, stop: i64) -> Result<(Vec<&str>, f64, i64)> {
    let mut stamp = None;
    let mut duration = None;
    let mut names = vec![];
    let mut first = 0;
    let mut end = 0;
    for line in playlist.lines() {
        if let Some(t) = line.strip_prefix("#EXT-X-PROGRAM-DATE-TIME:") {
            stamp = Some(DateTime::parse_from_str(t, "%Y-%m-%dT%H:%M:%S%.f%z")?.timestamp_millis());
        } else if let Some(t) = line.strip_prefix("#EXTINF:") {
            duration = Some((t.trim_end_matches(',').parse::<f64>()? * 1000.).round() as i64);
        } else if !line.starts_with('#') && !line.is_empty() {
            let at = stamp.take().context("missing program date time")?;
            let until = at + duration.take().context("missing segment length")?;
            if until <= start {
                continue;
            }
            if names.is_empty() {
                ensure!(at <= start, "pre-roll outside buffer");
                first = at;
            } else if (at - end).abs() > 5 {
                break; // stream discontinuity: the clip ends here
            }
            ensure!(
                line.strip_suffix(".ts")
                    .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())),
                "invalid segment"
            );
            names.push(line);
            end = until;
            if end >= stop {
                break;
            }
        }
    }
    ensure!(!names.is_empty(), "waiting for complete clip");
    Ok((names, (start - first) as f64 / 1000., end))
}

// Select only closed segments, and require an unbroken wall-clock interval.
#[cfg(test)]
fn selection(playlist: &str, start: i64, stop: i64) -> Result<(Vec<&str>, f64)> {
    let (names, offset, end) = coverage(playlist, start, stop)?;
    ensure!(end >= stop, "waiting for complete clip");
    Ok((names, offset))
}

// WebP uses integer milliseconds. FFmpeg estimates the final frame delay on
// variable-rate streams; hold that frame until the requested clip boundary.
fn finish_animation(bytes: &mut [u8], duration_ms: i64) -> Result<()> {
    ensure!(
        bytes.get(..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "invalid WebP"
    );
    let mut offset = 12;
    let mut total = 0i64;
    let mut last = None;
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into()?) as usize;
        ensure!(offset + 8 + size <= bytes.len(), "truncated WebP");
        if &bytes[offset..offset + 4] == b"ANMF" {
            ensure!(size >= 16, "truncated frame");
            let pos = offset + 20;
            let delay = u32::from_le_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], 0]) as i64;
            last = Some((pos, delay));
            total += delay;
        }
        offset += 8 + size + size % 2;
    }
    let (pos, delay) = last.context("missing animation frames")?;
    let correction = duration_ms - total;
    ensure!(
        correction.abs() <= 250 && delay + correction > 0,
        "incomplete animation ({total} ms)"
    );
    bytes[pos..pos + 3].copy_from_slice(&((delay + correction) as u32).to_le_bytes()[..3]);
    Ok(())
}

/// Copied segments of one event and how much of them may be shown.
pub struct Clip {
    scratch: tempfile::TempDir,
    offset: f64,
    available_ms: i64,
}

/// Where the frames come from: the copied segments, or the drawn debug.mp4, whose clip
/// starts `start` seconds in (the segments' offset when it has their whole timeline, 0 when
/// only the shown part was drawn).
#[derive(Clone, Copy)]
pub enum Source {
    Segments,
    Debug { start: f64 },
}

impl Source {
    fn input(self) -> &'static [&'static str] {
        match self {
            Source::Segments => &["-f", "concat", "-safe", "1", "-i", "clip.txt"],
            Source::Debug { .. } => &["-i", "debug.mp4"],
        }
    }

    // where the clip starts in this input
    fn offset(self, clip: &Clip) -> f64 {
        match self {
            Source::Segments => clip.offset,
            Source::Debug { start } => start,
        }
    }
}

/// Wait for the footage, up to `max_post_ms` after the event, and copy it.
/// At least the guaranteed post-roll must be there; anything beyond is optional.
pub async fn prepare(dir: &Path, event: i64, max_post_ms: i64) -> Result<Clip> {
    let start = event - PRE_ROLL_MS;
    let need = event + POST_ROLL_MS;
    let want = event + max_post_ms.max(POST_ROLL_MS);
    let scratch = tempfile::tempdir()?;
    let playlist = dir.join("live.m3u8");
    let mut tries = 0;
    let (names, offset, end) = loop {
        let data = fs::read_to_string(&playlist).await.unwrap_or_default();
        // Past this the recorder has closed every segment it will for this event.
        let late = Utc::now().timestamp_millis() >= want + 6_000;
        match coverage(&data, start, want) {
            Ok((names, off, end)) if end >= want || (late && end >= need) => {
                break (
                    names.into_iter().map(str::to_owned).collect::<Vec<_>>(),
                    off,
                    end.min(want),
                );
            }
            Ok(_) if late && tries >= 20 => anyhow::bail!("waiting for complete clip"),
            Err(e) if late && tries >= 20 => return Err(e),
            _ => {
                tries += 1;
                sleep(Duration::from_secs(1)).await;
            }
        }
    };
    let mut list = String::new();
    for (i, name) in names.iter().enumerate() {
        let local = format!("{i}.ts");
        fs::copy(dir.join(name), scratch.path().join(&local)).await?;
        list.push_str(&format!("file '{local}'\n"));
    }
    fs::write(scratch.path().join("clip.txt"), list).await?;
    Ok(Clip {
        scratch,
        offset,
        available_ms: end - start,
    })
}

// The clip's video as one MPEG-TS file (stream copy), the input of the debug drawing.
async fn join_source(clip: &Clip) -> Result<std::path::PathBuf> {
    let dir = clip.scratch.path();
    let status = Command::new("ffmpeg")
        .kill_on_drop(true)
        .current_dir(dir)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            "clip.txt",
            "-map",
            "0:v:0",
            "-c",
            "copy",
            "-f",
            "mpegts",
            "source.ts",
        ])
        .status()
        .await?;
    ensure!(status.success(), "ffmpeg join failed");
    Ok(dir.join("source.ts"))
}

/// Run `command SOURCE OUTPUT` to draw on the clip; OUTPUT keeps SOURCE's timeline.
pub async fn annotate(clip: &Clip, command: &str) -> Result<Source> {
    let dir = clip.scratch.path();
    let source = join_source(clip).await?;
    let status = timeout(
        Duration::from_secs(300),
        Command::new(command)
            .kill_on_drop(true)
            .current_dir(dir)
            .arg(&source)
            .arg(dir.join("debug.mp4"))
            .status(),
    )
    .await
    .context("debug command timed out")??;
    ensure!(status.success(), "debug command failed ({status})");
    ensure!(
        fs::try_exists(dir.join("debug.mp4")).await?,
        "debug command wrote no video"
    );
    Ok(Source::Debug { start: clip.offset })
}

/// How much of the clip is shown (ms), as far as known: all of the footage until the reaction
/// has chosen its length. The debug drawing stops there.
pub struct Shown(std::sync::atomic::AtomicI64);

impl Shown {
    pub fn new(clip: &Clip) -> std::sync::Arc<Shown> {
        std::sync::Arc::new(Shown(clip.available_ms.into()))
    }
    pub fn set(&self, ms: i64) {
        self.0.store(ms, std::sync::atomic::Ordering::Relaxed);
    }
    fn seconds(&self) -> f64 {
        self.0.load(std::sync::atomic::Ordering::Relaxed) as f64 / 1000.0
    }
}

/// The same drawing in process with warm models (emmanet-rt), off the async runtime: only the
/// shown part (from the clip's start until `shown`), so debug.mp4 starts at the clip.
/// The models are used by one clip at a time.
pub async fn annotate_in_process(
    clip: &Clip,
    models: std::sync::Arc<std::sync::Mutex<emmanet_rt::Models>>,
    shown: std::sync::Arc<Shown>,
) -> Result<Source> {
    let source = join_source(clip).await?;
    let output = clip.scratch.path().join("debug.mp4");
    let start = clip.offset;
    let job = tokio::task::spawn_blocking(move || -> Result<emmanet_rt::Timings> {
        let mut models = models
            .lock()
            .map_err(|_| anyhow::anyhow!("debug models are poisoned by an earlier panic"))?;
        let until = || shown.seconds();
        let timings = models.annotate_window(&source, &output, true, start, &until, |_, _, _| {});
        // between clips the service idles: give the GPU arena back, keep the sessions
        if let Err(e) = models.release() {
            eprintln!("debug models: {e:#}");
        }
        timings
    });
    // A timed-out job keeps its thread (and the models) until it ends; the clip is dropped.
    let timings = timeout(Duration::from_secs(300), job)
        .await
        .context("in-process debug drawing timed out")?
        .context("in-process debug drawing panicked")??;
    eprintln!("debug drawing: {timings}");
    Ok(Source::Debug { start: 0.0 })
}

fn filter((fps, width, height): (u32, u32, u32)) -> String {
    format!(
        "fps='min(source_fps,{fps})',scale='min(iw,{width})':'min(ih,{height})':force_original_aspect_ratio=decrease:force_divisible_by=2"
    )
}

// Debug timeline: a small rounded bar, centred above the bottom edge, that
// fills as the clip plays. Pre-roll, the guaranteed post-roll and the
// size-permitting extension are three tints; ticks mark the event and the end
// of the guaranteed part. Returns the label filters for the main chain, the
// bar's own source chain and its overlay.
fn timeline(
    duration_ms: i64,
    offset: f64,
    (_, width, height): (u32, u32, u32),
    font: Option<&str>,
) -> (String, String, String) {
    let total = duration_ms as f64;
    let (bar_w, bar_h) = ((width * 3 / 5) & !1, (height / 90).max(6) & !1);
    let margin = height / 22;
    let event = PRE_ROLL_MS as f64 / total * bar_w as f64;
    let kept = ((PRE_ROLL_MS + POST_ROLL_MS) as f64 / total).min(1.0) * bar_w as f64;
    let radius = bar_h as f64 / 2.0;
    // Coverage of the pill shape, of the played part, and of the two ticks.
    let inside = format!(
        "clip({radius}-hypot(X-clip(X,{radius},W-{radius}),Y-{:.1})+0.5,0,1)",
        (bar_h as f64 - 1.0) / 2.0
    );
    let played = format!(
        "clip(W*clip((T-{offset:.3})/{:.3},0,1)-X+0.5,0,1)",
        total / 1000.0
    );
    let tick = format!("gt(lt(abs(X-{event:.1}),1.5)+lt(abs(X-{kept:.1}),1),0)");
    let channel = |pre: u8, guaranteed: u8, extension: u8| {
        format!(
            "if({tick},255,(0.45+0.55*{played})*if(lt(X,{event:.1}),{pre},if(lt(X,{kept:.1}),{guaranteed},{extension})))"
        )
    };
    let bar = format!(
        "color=c=black@0:s={bar_w}x{bar_h}:r=30,format=rgba,geq=r='{}':g='{}':b='{}':a='255*{inside}*if({tick},1,0.55+0.45*{played})'",
        channel(96, 74, 251),
        channel(165, 222, 191),
        channel(250, 128, 36),
    );
    let overlay = format!("overlay=x=(main_w-overlay_w)/2:y=main_h-overlay_h-{margin}:shortest=1");
    let mut labels = String::new();
    if let Some(font) = font {
        let mut label = |text: &str, at: f64| {
            labels.push_str(&format!(
                ",drawtext=fontfile={font}:text='{text}':x=(w-{bar_w})/2+{at:.1}-tw/2:y=h-{}-th-6:fontsize={}:fontcolor=white@0.9:shadowcolor=black@0.8:shadowx=1:shadowy=1",
                margin + bar_h,
                (height / 60).max(10)
            ));
        };
        label("-1s", 0.0);
        label("event", event);
        let end = (duration_ms - PRE_ROLL_MS) as f64 / 1000.0;
        if kept < bar_w as f64 {
            label("+6s", kept);
        }
        label(&format!("+{end:.0}s"), bar_w as f64);
    }
    (labels, bar, overlay)
}

const COARSE: [u32; 10] = [50, 60, 70, 75, 80, 84, 88, 92, 96, 100];
// libwebp effort 0-6: 2 takes about 40% less time than 4 for about 7% more bytes.
const EFFORT: &str = "2";
// Keep 1080p while reducing frame rate before trying smaller dimensions.
const RUNGS: [(u32, u32, u32); 7] = [
    FULL,
    (20, 1920, 1080),
    (16, 1920, 1080),
    (12, 1920, 1080),
    (10, 1920, 1080),
    (10, 1280, 720),
    (8, 640, 360),
];
// One WebP encoder uses one core, so a clip is encoded as one-second pieces
// side by side and their frames are joined into a single animation.
const PIECE_MS: i64 = 1_000;
static JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(24);

/// One second of animation: the chunks before its frames, and its frames.
struct Piece {
    header: Vec<u8>,
    frames: Vec<u8>,
}

// Every piece starts on a full opaque frame, so pieces can follow one another.
fn split(bytes: &[u8]) -> Result<Piece> {
    ensure!(
        bytes.get(..4) == Some(b"RIFF") && bytes.get(8..12) == Some(b"WEBP"),
        "invalid WebP"
    );
    let mut offset = 12;
    while offset + 8 <= bytes.len() {
        if &bytes[offset..offset + 4] == b"ANMF" {
            return Ok(Piece {
                header: bytes[12..offset].to_vec(),
                frames: bytes[offset..].to_vec(),
            });
        }
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into()?) as usize;
        offset += 8 + size + size % 2;
    }
    anyhow::bail!("piece is not an animation")
}

fn joined_len(pieces: &[Piece]) -> u64 {
    let frames: usize = pieces.iter().map(|p| p.frames.len()).sum();
    (12 + pieces.first().map_or(0, |p| p.header.len()) + frames) as u64
}

fn join(pieces: &[Piece]) -> Vec<u8> {
    let len = joined_len(pieces) as usize;
    let mut out = Vec::with_capacity(len);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((len - 8) as u32).to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&pieces[0].header);
    for piece in pieces {
        out.extend_from_slice(&piece.frames);
    }
    out
}

/// Encode the clip within `limit` bytes. With `fixed_ms` unset, the clip is
/// first made as long as the footage allows while full size and frame rate
/// still fit at `floor` quality; otherwise the best quality that fits is used,
/// then lower frame rates and sizes. Returns the animation and its length.
pub async fn encode(
    clip: &Clip,
    source: Source,
    limit: u64,
    floor: u32,
    fixed_ms: Option<i64>,
    encoders: &tokio::sync::Semaphore,
) -> Result<(Vec<u8>, i64)> {
    let _encoder = encoders.acquire().await?;
    let (bytes, ms, quality, rung) = match pieced(clip, source, limit, floor, fixed_ms).await {
        Ok(found) => found,
        Err(e) => {
            // e.g. a motionless second that the encoder stores as a still image
            eprintln!("encoding in pieces failed ({e:#}); encoding in one piece");
            whole(clip, source, limit, fixed_ms).await?
        }
    };
    eprintln!(
        "encoded {} bytes, {ms} ms at quality {quality} with {}",
        bytes.len(),
        filter(rung)
    );
    Ok((bytes, ms))
}

type Encoded = (Vec<u8>, i64, u32, (u32, u32, u32));

async fn pieced(
    clip: &Clip,
    source: Source,
    limit: u64,
    floor: u32,
    fixed_ms: Option<i64>,
) -> Result<Encoded> {
    let dir = clip.scratch.path();
    let base = (PRE_ROLL_MS + POST_ROLL_MS) / PIECE_MS;
    let count = match fixed_ms {
        Some(ms) => {
            ensure!(ms % PIECE_MS == 0, "clip length is not whole pieces");
            ms / PIECE_MS
        }
        None => {
            // Length first: every second once at the floor quality, then the
            // longest run of them that fits. No length is encoded twice.
            let most = clip.available_ms / PIECE_MS;
            if most > base {
                let all = pieces(dir, source, source.offset(clip), most, FULL, floor).await?;
                let fits = (base + 1..=most)
                    .rev()
                    .find(|&n| joined_len(&all[..n as usize]) <= limit);
                if let Some(n) = fits {
                    return Ok((join(&all[..n as usize]), n * PIECE_MS, floor, FULL));
                }
            }
            base
        }
    };
    for rung in RUNGS {
        if let Some((quality, all)) =
            fit(dir, source, source.offset(clip), count, rung, limit).await?
        {
            return Ok((join(&all), count * PIECE_MS, quality, rung));
        }
    }
    anyhow::bail!("animation exceeds upload limit")
}

// Typical size of this footage at each quality, relative to quality 75.
const SIZES: [(u32, f64); 10] = [
    (50, 0.74),
    (60, 0.84),
    (70, 0.94),
    (75, 1.0),
    (80, 1.18),
    (84, 1.36),
    (88, 1.62),
    (92, 2.11),
    (96, 3.0),
    (100, 3.95),
];

// The best quality that fits, found by measuring one quality and predicting
// the rest: a couple of encodes instead of one per quality. None when even
// the lowest quality is too big at this frame rate and size.
async fn fit(
    dir: &Path,
    source: Source,
    offset: f64,
    count: i64,
    rung: (u32, u32, u32),
    limit: u64,
) -> Result<Option<(u32, Vec<Piece>)>> {
    let measured = pieces(dir, source, offset, count, rung, 75).await?;
    let size = joined_len(&measured) as f64;
    let fits = size <= limit as f64;
    // Qualities worth trying, best first: those predicted to fit, with a margin.
    let mut tries: Vec<u32> = SIZES
        .iter()
        .rev()
        .filter(|(q, ratio)| *q != 75 && (*q > 75) == fits && size * ratio <= limit as f64 * 0.97)
        .map(|(q, _)| *q)
        .collect();
    if !fits && tries.is_empty() && size * SIZES[0].1 <= limit as f64 * 1.08 {
        tries.push(SIZES[0].0); // a near miss on the prediction is worth one try
    }
    for quality in tries {
        let all = pieces(dir, source, offset, count, rung, quality).await?;
        if joined_len(&all) <= limit {
            return Ok(Some((quality, all)));
        }
    }
    Ok(fits.then_some((75, measured)))
}

// The first `count` seconds of the clip, each encoded on its own.
async fn pieces(
    dir: &Path,
    source: Source,
    offset: f64,
    count: i64,
    rung: (u32, u32, u32),
    quality: u32,
) -> Result<Vec<Piece>> {
    let jobs: Vec<_> = (0..count)
        .map(|i| {
            let dir = dir.to_owned();
            tokio::spawn(async move {
                let window = (i * PIECE_MS, PIECE_MS);
                let total = count * PIECE_MS;
                split(&render(&dir, source, offset, total, window, rung, quality).await?)
            })
        })
        .collect();
    let mut all = Vec::with_capacity(jobs.len());
    for job in jobs {
        all.push(job.await??);
    }
    Ok(all)
}

// The guaranteed (or fixed) length as single encodes, one per quality.
async fn whole(clip: &Clip, source: Source, limit: u64, fixed_ms: Option<i64>) -> Result<Encoded> {
    let dir = clip.scratch.path();
    let ms = fixed_ms.unwrap_or(PRE_ROLL_MS + POST_ROLL_MS);
    for rung in RUNGS {
        let jobs: Vec<_> = COARSE
            .iter()
            .map(|&quality| {
                let (dir, offset) = (dir.to_owned(), source.offset(clip));
                tokio::spawn(async move {
                    render(&dir, source, offset, ms, (0, ms), rung, quality).await
                })
            })
            .collect();
        let mut best = None;
        for (job, &quality) in jobs.into_iter().zip(&COARSE) {
            let bytes = job.await??;
            if bytes.len() as u64 <= limit {
                best = Some((bytes, ms, quality, rung));
            }
        }
        if let Some(found) = best {
            return Ok(found);
        }
    }
    anyhow::bail!("animation exceeds upload limit")
}

// Encode `window` (start and length, ms into the shown clip of `total_ms`).
async fn render(
    clip: &Path,
    source: Source,
    offset: f64,
    total_ms: i64,
    (from_ms, len_ms): (i64, i64),
    rung: (u32, u32, u32),
    quality: u32,
) -> Result<Vec<u8>> {
    let name = format!(
        "emma-{}-{}-{quality}-{from_ms}-{len_ms}.webp",
        rung.0, rung.2
    );
    let filter = filter(rung);
    let graph = match source {
        Source::Segments => format!("[0:v]{filter}[out]"),
        Source::Debug { .. } => {
            let font = std::env::var("EMMA_DEBUG_FONT").ok();
            let (labels, bar, overlay) = timeline(total_ms, offset, rung, font.as_deref());
            format!("[0:v]{filter}{labels}[main];{bar}[bar];[main][bar]{overlay}[out]")
        }
    };
    let _job = JOBS.acquire().await?;
    let status = timeout(
        Duration::from_secs(180),
        Command::new("ffmpeg")
            .kill_on_drop(true)
            .current_dir(clip)
            .args(["-nostdin", "-v", "error", "-y"])
            .args(source.input())
            .args([
                "-ss",
                &format!("{:.3}", offset + from_ms as f64 / 1000.0),
                "-t",
                &format!("{:.3}", len_ms as f64 / 1000.0),
                "-an",
                "-filter_complex",
                &graph,
                "-map",
                "[out]",
                "-c:v",
                "libwebp_anim",
                "-quality",
                &quality.to_string(),
                "-compression_level",
                EFFORT,
                "-loop",
                "0",
                &name,
            ])
            .status(),
    )
    .await??;
    ensure!(status.success(), "ffmpeg encode failed");
    let mut bytes = fs::read(clip.join(&name)).await?;
    fs::remove_file(clip.join(&name)).await?;
    finish_animation(&mut bytes, len_ms)?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn window_crosses_segments() {
        let mut s = String::new();
        for i in 0..6 {
            s += &format!(
                "#EXTINF:2.0,\n#EXT-X-PROGRAM-DATE-TIME:1970-01-01T00:00:{:02}.000+0000\n{i}.ts\n",
                2 * i
            );
        }
        assert_eq!(
            selection(&s, 3500, 10500).unwrap(),
            (vec!["1.ts", "2.ts", "3.ts", "4.ts", "5.ts"], 1.5)
        );
        assert!(selection(&s, 5500, 12500).is_err());
        assert!(selection(&s.replace("00:00:06", "00:00:07"), 3500, 10500).is_err());
    }
    #[test]
    fn coverage_stops_at_the_footage() {
        let mut s = String::new();
        for i in 0..6 {
            s += &format!(
                "#EXTINF:2.0,\n#EXT-X-PROGRAM-DATE-TIME:1970-01-01T00:00:{:02}.000+0000\n{i}.ts\n",
                2 * i
            );
        }
        // Asked for more than exists: everything up to the end of the buffer.
        let (names, offset, end) = coverage(&s, 3500, 30_000).unwrap();
        assert_eq!((names.len(), offset, end), (5, 1.5, 12_000));
        // A gap ends the clip instead of failing it.
        let gap = s.replace("00:00:08", "00:00:09");
        assert_eq!(coverage(&gap, 3500, 30_000).unwrap().2, 8_000);
        assert!(coverage(&s, 13_000, 30_000).is_err());
    }
    #[test]
    fn pieces_join_into_one_animation() {
        let chunk = |tag: &[u8; 4], body: &[u8]| {
            let mut c = tag.to_vec();
            c.extend_from_slice(&(body.len() as u32).to_le_bytes());
            c.extend_from_slice(body);
            c.extend(std::iter::repeat_n(0, body.len() % 2));
            c
        };
        let file = |frames: &[&[u8]]| {
            let mut body = b"WEBP".to_vec();
            body.extend(chunk(b"VP8X", &[0x02; 10]));
            body.extend(chunk(b"ANIM", &[0; 6]));
            for f in frames {
                body.extend(chunk(b"ANMF", f));
            }
            let mut out = b"RIFF".to_vec();
            out.extend_from_slice(&(body.len() as u32).to_le_bytes());
            out.extend(body);
            out
        };
        let (a, b) = (file(&[&[1; 17], &[2; 20]]), file(&[&[3; 19]]));
        let parts = [split(&a).unwrap(), split(&b).unwrap()];
        let joined = join(&parts);
        assert_eq!(joined, file(&[&[1; 17], &[2; 20], &[3; 19]]));
        assert_eq!(joined_len(&parts), joined.len() as u64);
        assert!(split(&file(&[])).is_err());
    }
}
