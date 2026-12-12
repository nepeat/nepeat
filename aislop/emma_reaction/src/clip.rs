mod webp;
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, Utc};
use std::{path::Path, time::Duration};
use tokio::{
    fs,
    process::Command,
    time::{sleep, timeout},
};
use webp::{Piece, finish_animation, join, joined_len, split};

pub const PRE_ROLL_MS: i64 = 1_000;
// Every clip runs at least this long after the event; longer only while it fits.
pub const POST_ROLL_MS: i64 = 6_000;
type Rung = (Option<u32>, u32, u32);
const FULL: Rung = (Some(24), 1920, 1080);

// Read only a local closed recorder segment. The live buffer may still be empty at startup.
pub fn camera_size(dir: &Path) -> Option<(usize, usize)> {
    let playlist = std::fs::read_to_string(dir.join("live.m3u8")).ok()?;
    let name = playlist
        .lines()
        .rev()
        .find(|l| !l.is_empty() && !l.starts_with('#'))?;
    if !segment_name(name) {
        return None;
    }
    let segment = dir.join(name);
    if !segment.is_file() {
        return None;
    }
    let info = emmanet_rt::video::probe(&segment).ok()?;
    (info.width > 0 && info.height > 0).then_some((info.width, info.height))
}

fn segment_name(name: &str) -> bool {
    name.strip_suffix(".ts")
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
}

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
            ensure!(segment_name(line), "invalid segment");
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
    SampledDebug { fps: u32 },
}

impl Source {
    fn input(self) -> &'static [&'static str] {
        match self {
            Source::Segments => &["-f", "concat", "-safe", "1", "-i", "clip.txt"],
            Source::Debug { .. } | Source::SampledDebug { .. } => &["-i", "debug.mp4"],
        }
    }

    fn rungs(self) -> Vec<Rung> {
        let cap = match self {
            Source::Segments => return RUNGS.to_vec(),
            Source::Debug { .. } => None,
            Source::SampledDebug { fps } => Some(fps),
        };
        vec![(cap, FULL.1, FULL.2), (cap, 1280, 720), (cap, 640, 360)]
    }

    // where the clip starts in this input
    fn offset(self, clip: &Clip) -> f64 {
        match self {
            Source::Segments => clip.offset,
            Source::Debug { start } => start,
            Source::SampledDebug { .. } => 0.0,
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
pub struct Shown {
    available: i64,
    selected: tokio::sync::watch::Sender<Option<(i64, Option<usize>)>>,
    max_fps: Option<std::num::NonZeroU32>,
}

impl Shown {
    pub fn new(clip: &Clip) -> std::sync::Arc<Shown> {
        Self::with_max_fps(clip, None)
    }

    pub fn with_max_fps(
        clip: &Clip,
        max_fps: Option<std::num::NonZeroU32>,
    ) -> std::sync::Arc<Shown> {
        std::sync::Arc::new(Shown {
            available: clip.available_ms,
            max_fps,
            selected: tokio::sync::watch::channel(None).0,
        })
    }
    pub fn set(&self, ms: i64) {
        self.select(ms, None);
    }

    fn select(&self, ms: i64, bytes: Option<usize>) {
        self.selected.send_replace(Some((ms, bytes)));
    }

    pub async fn selected(&self) -> (i64, Option<usize>) {
        let mut rx = self.selected.subscribe();
        rx.wait_for(Option::is_some)
            .await
            .expect("sender borrowed")
            .unwrap()
    }
}
impl emmanet_rt::pipeline::VideoWindow for Shown {
    fn max_fps(&self) -> Option<std::num::NonZeroU32> {
        self.max_fps
    }
    fn seconds(&self) -> f64 {
        self.final_seconds()
            .unwrap_or(self.available as f64 / 1000.0)
    }
    fn final_seconds(&self) -> Option<f64> {
        self.selected.borrow().map(|(ms, _)| ms as f64 / 1000.0)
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
    let max_fps = shown.max_fps;
    let (finished, result) = tokio::sync::oneshot::channel();
    tokio::task::spawn_blocking(move || {
        let Ok(mut models) = models.lock() else {
            let _ = finished.send(Err(anyhow::anyhow!(
                "debug models are poisoned by an earlier panic"
            )));
            return;
        };
        let timings = models.annotate_window(&source, &output, true, start, &*shown, |_, _, _| {});
        // annotate_window has finished the MP4. Its WebP encode can overlap the ORT
        // runs that release the arenas. The same lock still serializes all GPU work.
        let _ = finished.send(timings);
        if let Err(e) = models.release() {
            eprintln!("debug models: {e:#}");
        }
    });
    let timings = timeout(Duration::from_secs(300), result)
        .await
        .context("in-process debug drawing timed out")?
        .context("in-process debug drawing stopped before finishing the clip")??;
    eprintln!("debug drawing: {timings}");
    Ok(match max_fps {
        // A slower camera keeps its native rate via min(source_fps, fps).
        Some(fps) => Source::SampledDebug { fps: fps.get() },
        None => Source::Debug { start: 0.0 },
    })
}

fn filter((fps, width, height): Rung, trim: &str) -> String {
    let rate = fps.map_or_else(String::new, |fps| format!("fps='min(source_fps,{fps})',"));
    format!(
        "{rate}{trim}scale='min(iw,{width})':'min(ih,{height})':force_original_aspect_ratio=decrease:force_divisible_by=2"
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
    (_, width, height): Rung,
    font: Option<&str>,
    trim: &str,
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
        "color=c=black@0:s={bar_w}x{bar_h}:r=30,{trim}format=rgba,geq=r='{}':g='{}':b='{}':a='255*{inside}*if({tick},1,0.55+0.45*{played})'",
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
const RUNGS: [Rung; 7] = [
    FULL,
    (Some(20), 1920, 1080),
    (Some(16), 1920, 1080),
    (Some(12), 1920, 1080),
    (Some(10), 1920, 1080),
    (Some(10), 1280, 720),
    (Some(8), 640, 360),
];
// One WebP encoder uses one core, so a clip is encoded as one-second pieces
// side by side and their frames are joined into a single animation.
const PIECE_MS: i64 = 1_000;
static JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(24);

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
    encode_with_hint(clip, source, limit, floor, fixed_ms, false, encoders, None).await
}

/// Publish the base duration before retrying lower qualities, so the debug
/// encoder can work alongside those retries.
pub async fn encode_reaction(
    clip: &Clip,
    limit: u64,
    floor: u32,
    shown: &Shown,
    encoders: &tokio::sync::Semaphore,
) -> Result<Vec<u8>> {
    let (bytes, ms) = encode_with_hint(
        clip,
        Source::Segments,
        limit,
        floor,
        None,
        false,
        encoders,
        Some(shown),
    )
    .await?;
    shown.select(ms, Some(bytes.len()));
    Ok(bytes)
}

/// Encode the debug view at the delivered reaction's exact length. When an
/// extended Q75 reaction nearly fills the budget, its annotated view often
/// needs Q60. Both encoders can share the first decode, scale and overlay.
/// Supply the original byte count only for the in-process drawing. External
/// commands may replace or transform the footage arbitrarily.
pub async fn encode_debug(
    clip: &Clip,
    source: Source,
    limit: u64,
    floor: u32,
    shown_ms: i64,
    reaction_bytes: Option<usize>,
    encoders: &tokio::sync::Semaphore,
) -> Result<(Vec<u8>, i64)> {
    let try_pair = matches!(source, Source::Debug { .. })
        && shown_ms > PRE_ROLL_MS + POST_ROLL_MS
        && floor == 75
        && reaction_bytes.is_some_and(|bytes| bytes as u64 >= limit - limit / 10);
    encode_with_hint(
        clip,
        source,
        limit,
        floor,
        Some(shown_ms),
        try_pair,
        encoders,
        None,
    )
    .await
}

async fn encode_with_hint(
    clip: &Clip,
    source: Source,
    limit: u64,
    floor: u32,
    fixed_ms: Option<i64>,
    try_pair: bool,
    encoders: &tokio::sync::Semaphore,
    selection: Option<&Shown>,
) -> Result<(Vec<u8>, i64)> {
    let _encoder = encoders.acquire().await?;
    let (bytes, ms, quality, rung) =
        match pieced(clip, source, limit, floor, fixed_ms, try_pair, selection).await {
            Ok(found) => found,
            Err(e) => {
                // e.g. a motionless second that the encoder stores as a still image
                eprintln!("encoding in pieces failed ({e:#}); encoding in one piece");
                if let Some(shown) = selection {
                    shown.set(PRE_ROLL_MS + POST_ROLL_MS);
                }
                whole(clip, source, limit, fixed_ms).await?
            }
        };
    eprintln!(
        "encoded {} bytes, {ms} ms at quality {quality} with {}",
        bytes.len(),
        filter(rung, "")
    );
    Ok((bytes, ms))
}

type Encoded = (Vec<u8>, i64, u32, Rung);

async fn pieced(
    clip: &Clip,
    source: Source,
    limit: u64,
    floor: u32,
    fixed_ms: Option<i64>,
    try_pair: bool,
    selection: Option<&Shown>,
) -> Result<Encoded> {
    let dir = clip.scratch.path();
    let base = (PRE_ROLL_MS + POST_ROLL_MS) / PIECE_MS;
    let mut base_at_75 = None;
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
                let first = source.rungs()[0];
                let mut all = pieces(dir, source, source.offset(clip), most, first, floor).await?;
                let fits = (base + 1..=most)
                    .rev()
                    .find(|&n| joined_len(&all[..n as usize]) <= limit);
                if let Some(n) = fits {
                    return Ok((join(&all[..n as usize]), n * PIECE_MS, floor, first));
                }
                // Segment encodes have no duration-dependent timeline overlay.
                if floor == 75 && matches!(source, Source::Segments) {
                    all.truncate(base as usize);
                    base_at_75 = Some(all);
                }
            }
            if let Some(shown) = selection {
                shown.set(base * PIECE_MS);
            }
            base
        }
    };
    for (i, rung) in source.rungs().into_iter().enumerate() {
        // Sampled clips have more bytes per frame. Accept Q84 immediately if
        // it fits, and use the measured size to pick a lower quality otherwise.
        let probe_quality = if matches!(source, Source::SampledDebug { .. }) && i == 0 {
            84
        } else {
            75
        };
        let offset = source.offset(clip);
        let mut companion = None;
        let measured = match base_at_75.take() {
            Some(all) => all, // first rung is FULL
            None if try_pair && i == 0 && probe_quality == 75 => {
                match piece_qualities(dir, source, offset, count, rung, [75, 60]).await {
                    Ok([primary, second]) => {
                        companion = Some(second);
                        primary
                    }
                    Err(e) => {
                        eprintln!("paired debug encode failed ({e:#}), retrying Q75 alone");
                        pieces(dir, source, offset, count, rung, 75).await?
                    }
                }
            }
            None => pieces(dir, source, offset, count, rung, probe_quality).await?,
        };
        if let Some((quality, all)) = fit(
            dir,
            source,
            offset,
            measured,
            probe_quality,
            companion,
            rung,
            limit,
        )
        .await?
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
    measured: Vec<Piece>,
    probe_quality: u32,
    mut companion: Option<Vec<Piece>>,
    rung: Rung,
    limit: u64,
) -> Result<Option<(u32, Vec<Piece>)>> {
    let count = measured.len() as i64;
    let size = joined_len(&measured) as f64;
    let fits = size <= limit as f64;
    if probe_quality == 84 && fits {
        return Ok(Some((84, measured)));
    }
    let probe_ratio = SIZES
        .iter()
        .find(|(q, _)| *q == probe_quality)
        .context("unknown probe quality")?
        .1;
    let size_at_75 = size / probe_ratio;
    // Qualities worth trying, best first: those predicted to fit, with a margin.
    let mut tries: Vec<u32> = SIZES
        .iter()
        .rev()
        .filter(|(q, ratio)| {
            *q != probe_quality
                && (*q > probe_quality) == fits
                && size_at_75 * ratio <= limit as f64 * 0.97
        })
        .map(|(q, _)| *q)
        .collect();
    if !fits && tries.is_empty() && size_at_75 * SIZES[0].1 <= limit as f64 * 1.08 {
        tries.push(SIZES[0].0); // a near miss on the prediction is worth one try
    }
    for quality in tries {
        let all = if quality == 60
            && let Some(ready) = companion.take()
        {
            ready
        } else {
            pieces(dir, source, offset, count, rung, quality).await?
        };
        if joined_len(&all) <= limit {
            return Ok(Some((quality, all)));
        }
    }
    Ok(fits.then_some((probe_quality, measured)))
}

// The first `count` seconds of the clip, each encoded on its own.
async fn pieces(
    dir: &Path,
    source: Source,
    offset: f64,
    count: i64,
    rung: Rung,
    quality: u32,
) -> Result<Vec<Piece>> {
    let [all] = piece_qualities(dir, source, offset, count, rung, [quality]).await?;
    Ok(all)
}

async fn piece_qualities<const N: usize>(
    dir: &Path,
    source: Source,
    offset: f64,
    count: i64,
    rung: Rung,
    qualities: [u32; N],
) -> Result<[Vec<Piece>; N]> {
    let mut jobs = tokio::task::JoinSet::new();
    for i in 0..count {
        let dir = dir.to_owned();
        jobs.spawn(async move {
            let window = (i * PIECE_MS, PIECE_MS);
            let bytes = render(
                &dir,
                source,
                offset,
                count * PIECE_MS,
                window,
                rung,
                qualities,
            )
            .await?;
            let pieces = bytes
                .iter()
                .map(|webp| split(webp))
                .collect::<Result<Vec<_>>>()?;
            anyhow::Ok((i, pieces))
        });
    }
    let mut ordered = Vec::with_capacity(count as usize);
    while let Some(job) = jobs.join_next().await {
        ordered.push(job??);
    }
    ordered.sort_unstable_by_key(|(i, _)| *i);
    let mut all = std::array::from_fn(|_| Vec::with_capacity(ordered.len()));
    for (_, pieces) in ordered {
        for (list, piece) in all.iter_mut().zip(pieces) {
            list.push(piece);
        }
    }
    Ok(all)
}

// The guaranteed (or fixed) length as single encodes, one per quality.
async fn whole(clip: &Clip, source: Source, limit: u64, fixed_ms: Option<i64>) -> Result<Encoded> {
    let dir = clip.scratch.path();
    let ms = fixed_ms.unwrap_or(PRE_ROLL_MS + POST_ROLL_MS);
    for rung in source.rungs() {
        let jobs: Vec<_> = COARSE
            .iter()
            .map(|&quality| {
                let (dir, offset) = (dir.to_owned(), source.offset(clip));
                tokio::spawn(async move {
                    let [bytes] =
                        render(&dir, source, offset, ms, (0, ms), rung, [quality]).await?;
                    anyhow::Ok(bytes)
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
async fn render<const N: usize>(
    clip: &Path,
    source: Source,
    offset: f64,
    total_ms: i64,
    (from_ms, len_ms): (i64, i64),
    rung: Rung,
    qualities: [u32; N],
) -> Result<[Vec<u8>; N]> {
    // Output seeking preserves the camera's frame grid. Drop the unused prefix
    // after fps, before scaling or painting it. Keep an extra second for output
    // timestamp rounding and for framesync to align the 30 Hz overlay.
    let start = offset + from_ms as f64 / 1000.0;
    let trim = if start > 1.0 {
        format!("trim=start={:.3},", start - 1.0)
    } else {
        String::new()
    };
    let filter = filter(rung, &trim);
    let graph = match source {
        Source::Segments => format!("[0:v]{filter}[out]"),
        Source::Debug { .. } | Source::SampledDebug { .. } => {
            let font = std::env::var("EMMA_DEBUG_FONT").ok();
            let (labels, bar, overlay) = timeline(total_ms, offset, rung, font.as_deref(), &trim);
            format!("[0:v]{filter}{labels}[main];{bar}[bar];[main][bar]{overlay}[out]")
        }
    };
    let mut cmd = Command::new("ffmpeg");
    cmd.kill_on_drop(true)
        .current_dir(clip)
        .args(["-nostdin", "-v", "error", "-y"])
        .args(["-threads", "2", "-filter_complex_threads", "2"])
        .args(source.input());
    let labels = std::array::from_fn::<_, N, _>(|i| {
        if N == 1 {
            "[out]".into()
        } else {
            format!("[webp{i}]")
        }
    });
    let graph = if N == 1 {
        graph
    } else {
        format!("{graph};[out]split={N}{}", labels.concat())
    };
    cmd.args(["-filter_complex", &graph]);
    let view = match source {
        Source::Segments => "plain",
        Source::Debug { .. } | Source::SampledDebug { .. } => "debug",
    };
    let names = qualities.map(|q| {
        format!(
            "emma-{view}-{}-{}-{q}-{from_ms}-{len_ms}-{N}.webp",
            rung.0.unwrap_or(0),
            rung.2
        )
    });
    for ((quality, label), name) in qualities.iter().zip(labels).zip(&names) {
        cmd.args([
            "-ss",
            &format!("{start:.3}"),
            "-t",
            &format!("{:.3}", len_ms as f64 / 1000.0),
            "-an",
            "-map",
            &label,
            "-c:v",
            "libwebp_anim",
            "-quality",
            &quality.to_string(),
            "-compression_level",
            EFFORT,
            "-loop",
            "0",
            name,
        ]);
    }
    let _job = JOBS.acquire_many(N as u32).await?;
    let status = timeout(Duration::from_secs(180), cmd.status()).await??;
    ensure!(status.success(), "ffmpeg encode failed");
    let mut outputs = std::array::from_fn(|_| Vec::new());
    for (name, output) in names.iter().zip(&mut outputs) {
        let path = clip.join(name);
        *output = fs::read(&path).await?;
        fs::remove_file(path).await?;
        finish_animation(output, len_ms)?;
    }
    Ok(outputs)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sampled_debug_keeps_its_rate_at_every_resolution() {
        for fps in [4, 12, 30] {
            assert_eq!(
                Source::SampledDebug { fps }.rungs(),
                [
                    (Some(fps), 1920, 1080),
                    (Some(fps), 1280, 720),
                    (Some(fps), 640, 360)
                ]
            );
        }
        assert_eq!(Source::Segments.rungs(), RUNGS);
    }

    #[tokio::test]
    async fn detector_waits_for_selected_window() {
        use emmanet_rt::pipeline::VideoWindow;
        let clip = Clip {
            scratch: tempfile::tempdir().unwrap(),
            offset: 0.0,
            available_ms: 9_000,
        };
        let window = Shown::with_max_fps(&clip, std::num::NonZeroU32::new(4));
        assert_eq!(window.max_fps().unwrap().get(), 4);
        assert_eq!(window.seconds(), 9.0);
        assert_eq!(window.final_seconds(), None);
        window.set(7_000);
        assert_eq!(window.selected().await, (7_000, None));
        assert_eq!(window.seconds(), 7.0);
        assert_eq!(window.final_seconds(), Some(7.0));
    }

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
}

#[cfg(test)]
mod tagged_tests;
