//! Deliver recorded animal events that the listener missed, oldest first.
use crate::{
    clip,
    delivery::{self, Post, SendError, Settings},
    history,
    ledger::{Ledger, State},
    protect::{self, Session},
};
use anyhow::{Context, Result, ensure};
use chrono::{DateTime, FixedOffset};
use reqwest::Client;
use std::{collections::BTreeMap, time::Duration};
use tokio::sync::Semaphore;

/// An export starts on a keyframe, and a camera may send one only every five seconds: accept
/// footage from this much earlier than `history::finish` does.
const LATE_KEYFRAME_MS: i64 = 2_000;

pub struct Options {
    /// Events that started in `from..to`. Times and days print in `from`'s UTC offset.
    pub from: DateTime<FixedOffset>,
    pub to: DateTime<FixedOffset>,
    pub post: bool,
    /// Thin the range out: per camera, only events at least this long after the last one kept.
    pub gap: Option<Duration>,
    pub limit: Option<usize>,
}

struct Sighting {
    start: i64,
    id: String,
    /// Index into the instance's cameras.
    camera: usize,
}

struct Camera {
    id: String,
    mac: String,
}

/// List the range and, with `post`, deliver what is not in the channel yet. Fails at the end
/// if any clip could not be made; running it again picks those up.
pub async fn run(
    client: &Client,
    session: &Session,
    macs: &[String],
    opts: &Options,
) -> Result<()> {
    let ledger = Ledger::from_env().context("EMMA_DELIVERED is not set")?;
    let target = if opts.post {
        Some((
            delivery::webhook_url()?,
            Settings::from_env()?,
            ledger.lock()?,
        ))
    } else {
        None
    };

    let visible = session.cameras(client).await?;
    let mut cameras = vec![];
    for (i, mac) in macs.iter().enumerate() {
        let id = protect::camera(client, mac).await?.id;
        ensure!(
            visible.contains(&id),
            "the Protect account cannot view camera {}; give it view and playback access",
            i + 1
        );
        cameras.push(Camera {
            id,
            mac: mac.clone(),
        });
    }
    let (from, to) = (opts.from.timestamp_millis(), opts.to.timestamp_millis());
    let mut sightings = vec![];
    for (i, camera) in cameras.iter().enumerate() {
        for (start, event) in history::between(client, session, &camera.id, from, to).await? {
            sightings.push(Sighting {
                start,
                id: event.id,
                camera: i,
            });
        }
    }
    sightings.sort_by(|a, b| (a.start, a.camera, &a.id).cmp(&(b.start, b.camera, &b.id)));

    let states = ledger.states()?;
    let mut days: BTreeMap<(String, usize), usize> = BTreeMap::new();
    let mut waiting = vec![];
    let gap = opts.gap.map_or(0, |gap| gap.as_millis() as i64);
    // From the whole range, so a later run keeps the same events.
    let mut kept = vec![None; cameras.len()];
    for s in &sightings {
        let last = &mut kept[s.camera];
        let thinned = last.is_some_and(|last| s.start - last < gap);
        if !thinned {
            *last = Some(s.start);
        }
        let at = DateTime::from_timestamp_millis(s.start)
            .context("bad event time")?
            .with_timezone(opts.from.offset());
        let state = states.get(&(cameras[s.camera].mac.clone(), s.id.clone()));
        println!(
            "{} camera {} {} {}",
            at.format("%Y-%m-%d %H:%M:%S"),
            s.camera + 1,
            s.id,
            match state {
                Some(State::Delivered) => "already delivered",
                Some(State::Posting) => "skipped: in progress, or its outcome is unknown",
                Some(State::Failed) | None if thinned => "left out by --gap",
                Some(State::Failed) | None => "to post",
            }
        );
        if !thinned && matches!(state, Some(State::Failed) | None) {
            *days
                .entry((at.format("%Y-%m-%d").to_string(), s.camera + 1))
                .or_default() += 1;
            waiting.push(s);
        }
    }
    for ((day, camera), count) in &days {
        println!("{day} camera {camera}: {count} to post");
    }
    println!("{} events, {} to post", sightings.len(), waiting.len());
    let Some((url, settings, _lock)) = target else {
        println!("Dry run: nothing was posted.");
        return Ok(());
    };

    let discord = Client::builder().timeout(Duration::from_secs(45)).build()?;
    let mut posted = 0;
    let mut failed = 0;
    for s in waiting.into_iter().take(opts.limit.unwrap_or(usize::MAX)) {
        let camera = &cameras[s.camera];
        // The listener may have taken it since the listing.
        if matches!(
            ledger.states()?.get(&(camera.mac.clone(), s.id.clone())),
            Some(State::Delivered | State::Posting)
        ) {
            println!("{} was taken by the listener", s.id);
            continue;
        }
        let bytes = match make(client, session, camera, s, &settings).await {
            Ok(bytes) => bytes,
            Err(e) => {
                ledger.record(&camera.mac, &s.id, State::Failed, None)?;
                eprintln!("{} has no clip: {e:#}", s.id);
                failed += 1;
                continue;
            }
        };
        ledger.record(&camera.mac, &s.id, State::Posting, None)?;
        let post = Post {
            name: "live emma reaction",
            color: 0x0066cc,
            event: s.start,
            content: None,
            footer: Some("backfill"),
        };
        match delivery::send(&discord, &url, &post, bytes).await {
            Ok(message) => {
                ledger.record(&camera.mac, &s.id, State::Delivered, Some(&message))?;
                posted += 1;
                println!("{} delivered as message {message}", s.id);
            }
            // Later posts would meet the same problem, and order matters: stop here.
            Err(e) => {
                if matches!(e, SendError::Refused(_)) {
                    ledger.record(&camera.mac, &s.id, State::Failed, None)?;
                }
                return Err(e).with_context(|| format!("stopped at {} after {posted} posts", s.id));
            }
        }
    }
    println!("{posted} posted, {failed} without a clip");
    ensure!(failed == 0, "{failed} events could not be clipped");
    Ok(())
}

/// The clip the listener would have posted, from the recorder's archive.
async fn make(
    client: &Client,
    session: &Session,
    camera: &Camera,
    s: &Sighting,
    settings: &Settings,
) -> Result<Vec<u8>> {
    let tmp = tempfile::tempdir()?;
    let window = history::window_until(s.start, settings.max_post_ms);
    history::export(client, session, &camera.id, window, tmp.path()).await?;
    let dated = (window.0 - LATE_KEYFRAME_MS, window.1);
    history::finish(tmp.path(), &s.id, s.start, dated, &camera.mac).await?;
    let clip = clip::prepare(tmp.path(), s.start, settings.max_post_ms).await?;
    let shown = clip::Shown::new(&clip);
    clip::encode_reaction(
        &clip,
        settings.limit,
        settings.extend_quality,
        &shown,
        &Semaphore::new(1),
    )
    .await
}
