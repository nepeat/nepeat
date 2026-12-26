//! emma-tool: replay helpers for live-emma-reaction.
//!
//!   emma-tool history                          list recent animal events on the camera
//!   emma-tool history --event ID --out DIR     prepare one for review and replay
//!   emma-tool backfill --from TIME --to TIME [--post]
//!                                              deliver missed events of a time range
//!   emma-tool export-buffer EXPORT --start TIME --out DIR
//!
//! Credentials come only from the environment (PROTECT_IP, PROTECT_APIKEY, and
//! PROTECT_USER + PROTECT_PASS or PROTECT_COOKIE, EMMA_CAMERA_MAC); credentials are never
//! printed or written.
#![forbid(unsafe_code)]
use anyhow::{Context, Result, bail};
use chrono::{DateTime, FixedOffset, NaiveDateTime, Utc};
use live_emma_reaction::{
    backfill,
    history::{self, Event},
    playlist,
    protect::{self, Session},
};
use std::{
    env,
    path::{Path, PathBuf},
    process::ExitCode,
    time::Duration,
};
use tokio::{fs, process::Command};

const USAGE: &str = "\
usage: emma-tool history [--event ID --out NEW_DIRECTORY]
       emma-tool backfill --from TIME --to TIME [--gap MINUTES] [--post] [--limit N]
       emma-tool export-buffer EXPORT --start TIME --out NEW_DIRECTORY

history         List animal events of the last week on the camera, or prepare one
                (--event) for visual review and replay: review.mp4, 0.ts + live.m3u8
                (an EMMA_BUFFER) and alarm.json (the Alarm Manager POST).
                Needs PROTECT_IP, PROTECT_APIKEY, and PROTECT_USER + PROTECT_PASS
                (a console user that may view recordings) or PROTECT_COOKIE, and
                EMMA_CAMERA_MAC (the camera).
backfill        List the animal events that started in the range on the instance's cameras
                and are not in the channel yet. With --post, deliver them oldest first,
                at most N of them, with a backfill note. Running it again continues.
                --gap thins them out: per camera, one event in that many minutes.
                Needs the history variables, the instance's environment
                (EMMA_CAMERA_MACS, EMMA_DEPLOYMENT and its webhook) and
                EMMA_DELIVERED, the record it shares with the listener.
export-buffer   Turn one continuous Protect export into an EMMA_BUFFER directory:
                closed segments and live.m3u8 with wall-clock times counted from
                --start, the instant of the export's first frame, with its UTC offset
                (e.g. 2026-11-26T19:10:00-08:00).

The output directory must not exist; it is created with mode 0700.";

/// A command-line mistake: usage and exit status 2, like argparse.
struct Usage(String);

enum Fail {
    Usage(String),
    Error(anyhow::Error),
}
impl From<anyhow::Error> for Fail {
    fn from(e: anyhow::Error) -> Fail {
        Fail::Error(e)
    }
}

enum Cmd {
    History {
        event: Option<String>,
        out: Option<PathBuf>,
    },
    Backfill(backfill::Options),
    ExportBuffer {
        export: PathBuf,
        start: DateTime<FixedOffset>,
        out: PathBuf,
    },
    Help,
}

fn parse(args: &[String]) -> Result<Cmd, Usage> {
    let Some((sub, rest)) = args.split_first() else {
        return Err(Usage("a command is required".into()));
    };
    let mut flags: Vec<(String, String)> = vec![];
    let mut positional = vec![];
    let mut it = rest.iter();
    while let Some(arg) = it.next() {
        if arg == "-h" || arg == "--help" {
            return Ok(Cmd::Help);
        } else if let Some(flag) = arg.strip_prefix("--") {
            let (name, value) = match flag.split_once('=') {
                Some((name, value)) => (name.to_owned(), value.to_owned()),
                None if flag == "post" => (flag.to_owned(), String::new()),
                None => {
                    let value = it
                        .next()
                        .ok_or_else(|| Usage(format!("--{flag} needs a value")))?;
                    (flag.to_owned(), value.clone())
                }
            };
            if flags.iter().any(|(n, _)| *n == name) {
                return Err(Usage(format!("--{name} given twice")));
            }
            flags.push((name, value));
        } else {
            positional.push(arg.clone());
        }
    }
    let mut take = |name: &str| {
        flags
            .iter()
            .position(|(n, _)| n == name)
            .map(|i| flags.remove(i).1)
    };
    let cmd = match sub.as_str() {
        "-h" | "--help" | "help" => return Ok(Cmd::Help),
        "history" => {
            let event = take("event");
            let out = take("out").map(PathBuf::from);
            if let Some(id) = &event
                && (!history::valid_id(id) || out.is_none())
            {
                return Err(Usage("use --event ID --out NEW_DIRECTORY".into()));
            }
            if let Some(extra) = positional.first() {
                return Err(Usage(format!("unexpected argument {extra:?}")));
            }
            Cmd::History { event, out }
        }
        "backfill" => {
            let mut time = |name: &str| {
                let value = take(name).ok_or_else(|| Usage(format!("--{name} is required")))?;
                parse_time(name, &value)
            };
            let (from, to) = (time("from")?, time("to")?);
            if from >= to || to > Utc::now() {
                return Err(Usage(
                    "--from must be before --to, and --to not in the future".into(),
                ));
            }
            let mut number = |name: &str| {
                take(name)
                    .map(|n| {
                        n.parse::<u32>()
                            .map_err(|_| Usage(format!("--{name}: not a number: {n:?}")))
                    })
                    .transpose()
            };
            let limit = number("limit")?.map(|n| n as usize);
            let gap = number("gap")?.map(|n| Duration::from_secs(60 * u64::from(n)));
            let post = match take("post").as_deref() {
                None => false,
                Some("") => true,
                Some(_) => return Err(Usage("--post takes no value".into())),
            };
            if let Some(extra) = positional.first() {
                return Err(Usage(format!("unexpected argument {extra:?}")));
            }
            Cmd::Backfill(backfill::Options {
                from,
                to,
                post,
                gap,
                limit,
            })
        }
        "export-buffer" => {
            let start = take("start").ok_or_else(|| Usage("--start is required".into()))?;
            let out = take("out").ok_or_else(|| Usage("--out is required".into()))?;
            let [export] = positional.as_slice() else {
                return Err(Usage("export-buffer takes one EXPORT file".into()));
            };
            Cmd::ExportBuffer {
                export: export.into(),
                start: parse_start(&start)?,
                out: out.into(),
            }
        }
        other => return Err(Usage(format!("unknown command {other:?}"))),
    };
    if let Some((name, _)) = flags.first() {
        return Err(Usage(format!("unknown option --{name}")));
    }
    Ok(cmd)
}

/// An ISO 8601 time with its UTC offset (what Python's fromisoformat took, minus naive times).
fn parse_start(s: &str) -> Result<DateTime<FixedOffset>, Usage> {
    parse_time("start", s)
}

fn parse_time(name: &str, s: &str) -> Result<DateTime<FixedOffset>, Usage> {
    if let Ok(t) = DateTime::parse_from_rfc3339(s) {
        return Ok(t);
    }
    for fmt in [
        "%Y-%m-%dT%H:%M:%S%.f%z",
        "%Y-%m-%d %H:%M:%S%.f%z",
        "%Y-%m-%dT%H:%M%z",
        "%Y-%m-%d %H:%M%z",
    ] {
        if let Ok(t) = DateTime::parse_from_str(s, fmt) {
            return Ok(t);
        }
    }
    let naive = [
        "%Y-%m-%dT%H:%M:%S%.f",
        "%Y-%m-%d %H:%M:%S%.f",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d %H:%M",
    ]
    .iter()
    .any(|fmt| NaiveDateTime::parse_from_str(s, fmt).is_ok());
    Err(Usage(if naive {
        format!("--{name} needs a UTC offset")
    } else {
        format!("--{name}: not an ISO 8601 time: {s:?}")
    }))
}

fn env_set(name: &str) -> Option<String> {
    env::var(name).ok().filter(|v| !v.is_empty())
}

enum Login {
    Cookie(String),
    Password(String, String),
}

impl Login {
    /// Everything that can be checked offline is, before the one login.
    fn from_env(command: &str) -> Result<Login, Fail> {
        let login = match (
            env_set("PROTECT_COOKIE"),
            env_set("PROTECT_USER"),
            env_set("PROTECT_PASS"),
        ) {
            (Some(cookie), _, _) => Login::Cookie(cookie),
            (None, Some(user), Some(pass)) => Login::Password(user, pass),
            _ => {
                return Err(Fail::Usage(format!(
                    "{command} requires PROTECT_USER and PROTECT_PASS, or PROTECT_COOKIE"
                )));
            }
        };
        for name in ["PROTECT_IP", "PROTECT_APIKEY"] {
            if env_set(name).is_none() {
                return Err(Fail::Usage(format!("{command} requires {name}")));
            }
        }
        Ok(login)
    }

    async fn open(self) -> Result<(reqwest::Client, Session)> {
        let client = protect::builder()
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(90))
            .build()?;
        let session = match self {
            Login::Cookie(cookie) => Session::from_cookie(&cookie)?,
            Login::Password(user, pass) => Session::login(&client, &user, &pass).await?,
        };
        Ok((client, session))
    }
}

async fn history(event: Option<String>, out: Option<PathBuf>) -> Result<(), Fail> {
    let login = Login::from_env("history")?;
    let mac = protect::mac()?;
    if let (Some(_), Some(out)) = (&event, &out) {
        history::refuse_existing(out)?;
    }
    Ok(run_history(login, event, out, &mac).await?)
}

async fn backfill(opts: backfill::Options) -> Result<(), Fail> {
    let login = Login::from_env("backfill")?;
    let macs = protect::macs()?;
    let (client, session) = login.open().await?;
    Ok(backfill::run(&client, &session, &macs, &opts).await?)
}

async fn run_history(
    login: Login,
    event: Option<String>,
    out: Option<PathBuf>,
    mac: &str,
) -> Result<()> {
    let (client, session) = login.open().await?;
    let cam = protect::camera(&client, mac).await?;
    let events: Vec<Event> = match &event {
        Some(id) => vec![
            session
                .get(&client, &format!("api/events/{id}"), &[])
                .await?
                .json()
                .await?,
        ],
        None => {
            let now = Utc::now().timestamp_millis();
            let query = history::list_query(&cam.id, now);
            session
                .get(&client, "api/events", &query)
                .await?
                .json()
                .await?
        }
    };
    for e in history::candidates(events, &cam.id) {
        let start = e.start()?;
        println!("{} {}", e.id, playlist::isoformat(start * 1000)?);
        let Some(out) = out.as_deref().filter(|_| event.is_some()) else {
            continue;
        };
        history::private_dir(out)?;
        let window = history::window(start);
        history::export(&client, &session, &cam.id, window, out).await?;
        history::finish(out, &e.id, start, window, mac).await?;
        println!("Review review.mp4 for a visible cat before refiring alarm.json.");
        return Ok(());
    }
    if event.is_some() {
        bail!("event was not an animal detection on the target camera");
    }
    Ok(())
}

async fn export_buffer(export: &Path, start: DateTime<FixedOffset>, out: &Path) -> Result<()> {
    let export = std::fs::canonicalize(export)
        .with_context(|| format!("cannot read export {}", export.display()))?;
    history::private_dir(out)?;
    let status = Command::new("ffmpeg")
        .current_dir(out)
        .arg("-nostdin")
        .args(["-v", "error", "-i"])
        .arg(&export)
        .args(["-map", "0:v:0", "-c", "copy", "-f", "hls", "-hls_time", "2"])
        .args([
            "-hls_list_size",
            "0",
            "-hls_segment_filename",
            "%09d.ts",
            "raw.m3u8",
        ])
        .status()
        .await
        .context("cannot run ffmpeg")?;
    anyhow::ensure!(
        status.success(),
        "ffmpeg could not segment the export ({status})"
    );
    let raw = out.join("raw.m3u8");
    let (live, count, end) =
        playlist::rebase(&fs::read_to_string(&raw).await?, start.timestamp_micros())?;
    history::write_new(&out.join("live.m3u8"), live.as_bytes())?;
    fs::remove_file(&raw).await?;
    println!("{count} segments through {}", playlist::isoformat(end)?);
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let result = match parse(&args) {
        Ok(Cmd::Help) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Ok(Cmd::History { event, out }) => history(event, out).await,
        Ok(Cmd::Backfill(opts)) => backfill(opts).await,
        Ok(Cmd::ExportBuffer { export, start, out }) => export_buffer(&export, start, &out)
            .await
            .map_err(Fail::Error),
        Err(Usage(e)) => Err(Fail::Usage(e)),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(Fail::Usage(e)) => {
            eprintln!("{USAGE}\n\nemma-tool: error: {e}");
            ExitCode::from(2)
        }
        Err(Fail::Error(e)) => {
            eprintln!("emma-tool: {e:#}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(str::to_owned).collect()
    }
    #[test]
    fn history_arguments() {
        assert!(matches!(
            parse(&args("history")),
            Ok(Cmd::History {
                event: None,
                out: None
            })
        ));
        assert!(matches!(
            parse(&args("history --event abc-1 --out /x")),
            Ok(Cmd::History {
                event: Some(_),
                out: Some(_)
            })
        ));
        assert!(matches!(
            parse(&args("history --event=abc --out=/x")),
            Ok(Cmd::History { .. })
        ));
        assert!(parse(&args("history --event abc")).is_err());
        assert!(parse(&args("history --event ../x --out /x")).is_err());
        assert!(parse(&args("history --bogus 1")).is_err());
        assert!(parse(&args("history --out")).is_err());
        assert!(parse(&args("frobnicate")).is_err());
        assert!(matches!(parse(&args("history -h")), Ok(Cmd::Help)));
    }
    #[test]
    fn backfill_arguments() {
        let range = "backfill --from 2026-11-26T19:10:00-08:00 --to 2026-11-27T03:20:00Z";
        let Ok(Cmd::Backfill(opts)) = parse(&args(range)) else {
            panic!("backfill did not parse");
        };
        assert_eq!((opts.to - opts.from).num_minutes(), 10);
        assert!(!opts.post && opts.limit.is_none());
        let Ok(Cmd::Backfill(opts)) = parse(&args(&format!("{range} --post --limit 1 --gap 180")))
        else {
            panic!("backfill --post did not parse");
        };
        assert!(opts.post && opts.limit == Some(1));
        assert_eq!(opts.gap, Some(Duration::from_secs(3 * 3600)));
        for bad in [
            "backfill --from 2026-11-27T03:10:00Z",
            "backfill --from 2026-11-27T03:10:00Z --to 2026-11-27T03:10:00Z",
            "backfill --from 2026-11-27T03:10:00 --to 2026-11-27T03:20:00Z",
            "backfill --from 2026-11-27T03:10:00Z --to 2999-01-01T00:00:00Z",
            &format!("{range} --post=no"),
            &format!("{range} --limit few"),
            &format!("{range} extra"),
        ] {
            assert!(matches!(parse(&args(bad)), Err(Usage(_))), "{bad}");
        }
    }
    #[test]
    fn export_buffer_arguments() {
        let Ok(Cmd::ExportBuffer { start, .. }) = parse(&args(
            "export-buffer e.mp4 --start 2026-11-26T19:10:00-08:00 --out /x",
        )) else {
            panic!("export-buffer did not parse");
        };
        assert_eq!(start.timestamp(), 1_795_749_000);
        for ok in [
            "2026-11-27T03:10:00Z",
            "2026-11-27T03:10:00.250+00:00",
            "2026-11-27 03:10:00+0000",
            "2026-11-27T03:10+00:00",
        ] {
            assert!(parse_start(ok).is_ok(), "{ok}");
        }
        assert!(
            matches!(parse_start("2026-11-27T03:10:00"), Err(Usage(e)) if e.contains("UTC offset"))
        );
        assert!(parse_start("yesterday").is_err());
        assert!(parse(&args("export-buffer e.mp4 --out /x")).is_err());
        assert!(parse(&args("export-buffer --start 2026-11-27T03:10:00Z --out /x")).is_err());
    }
}
