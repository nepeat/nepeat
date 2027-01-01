//! The reader service: a file goes in, its text and where it stands come out. It keeps nothing.
//!
//! The reading itself is done by a second process of the same program. A file that takes too long, or makes a library fall
//! over, costs that process and not the service.

use crate::{
    serve, setting,
    wire::{About, LARGEST_FILE, Read},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{StatusCode, header::CONTENT_TYPE},
    response::IntoResponse,
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use page_reader::{Line, Quad, Reader};
use serde::{Deserialize, Serialize};
use std::{env, io, ops::Range, path::PathBuf, process::Stdio, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex,
    time::timeout,
};

/// Raise it with every change that may give another text for the same file.
const VERSION: &str = "5";
const WRITE_VERSION: &str = VERSION;

pub(crate) fn picture_version(version: &str) -> &'static str {
    match version {
        "1" | "2" => "1",
        "3" | "4" | "" => "4",
        _ => VERSION,
    }
}

/// The first argument that makes this program the second process.
pub const PROCESS: &str = "reader-process";
const LONGEST_START: Duration = Duration::from_secs(120);

pub(crate) fn about() -> About {
    About {
        name: "pp-ocrv6-small".into(),
        version: VERSION.into(),
    }
}

fn writer() -> About {
    About {
        version: WRITE_VERSION.into(),
        ..about()
    }
}

pub fn open() -> Result<Reader> {
    let path = |name: &str| setting(name).map(PathBuf::from);
    let threads = number("READER_THREADS").unwrap_or(4);
    Reader::open(&path("MODELS_PATH")?, &path("PDFIUM_PATH")?, threads)
}

fn number<T: std::str::FromStr>(name: &str) -> Option<T> {
    env::var(name).ok().and_then(|n| n.parse().ok())
}

/// What the service has the process do with a file. The answer is what goes to the caller.
#[derive(Debug, Deserialize, Serialize)]
enum Ask {
    Look,
    Tiles,
    Strip,
    Join,
    Read { from: u32, to: u32 },
    Picture(Picture),
    Marks { page: u32, quads: Vec<Quad> },
    Remap { page: u32 },
}

fn answer(reader: &Reader, ask: Ask, file: &[u8]) -> Result<Vec<u8>> {
    let answer = match ask {
        Ask::Strip => reader.strip(file)?,
        Ask::Join => reader.join(&parts(file)?.into_iter().map(|part| &file[part]).collect::<Vec<_>>())?,
        Ask::Look => serde_json::to_vec(&reader.look(file)?)?,
        Ask::Tiles => serde_json::to_vec(&reader.tiled_pages(file)?)?,
        Ask::Picture(Picture {
            page,
            thumb,
            original,
            layout,
            ..
        }) => {
            ensure!((1..=i32::MAX as u32).contains(&page), "Invalid page");
            let is_photo = page_reader::media_type(file) != Some("application/pdf") || page_reader::photo_group(file);
            let widths = if thumb { [500, 1800] } else { [1800, 500] };
            let widths = &widths[..if is_photo && layout.is_some() { 2 } else { 1 }];
            let version = if original {
                "1"
            } else {
                picture_version(layout.as_deref().unwrap_or(WRITE_VERSION))
            };
            let mut drawn = match version {
                "1" => reader.pictures(file, page, widths, false)?,
                "4" => reader.legacy_pictures(file, page, widths)?,
                _ if layout.as_deref().is_none_or(|s| s == VERSION) => reader.pictures(file, page, widths, true)?,
                _ => reader.saved_pictures(file, page, widths, layout.as_deref().context("Scan layout")?)?,
            }
            .into_iter();
            let jpeg = drawn.next().context("a picture")?;
            if layout.is_some() {
                let geometry = if original && is_photo {
                    let read = reader.read(file, page..=page)?.pop().context("Missing page")?;
                    ensure!(read.number == page, "Wrong page");
                    Geometry::Original(read.lines)
                } else {
                    Geometry::Stored
                };
                drawing(layout, jpeg, drawn.next(), geometry)?
            } else {
                jpeg
            }
        }
        Ask::Marks { page, quads } => {
            ensure!((1..=i32::MAX as u32).contains(&page), "Invalid page");
            serde_json::to_vec(&reader.on_legacy(file, page, quads)?)?
        }
        Ask::Remap { page } => {
            ensure!((1..=i32::MAX as u32).contains(&page), "Invalid page");
            let parts = parts(file)?;
            ensure!(parts.len() == 3, "Expected places, a layout and a file");
            let quads = serde_json::from_slice(&file[parts[0].clone()])?;
            let (from_scan, saved): (bool, String) = serde_json::from_slice(&file[parts[1].clone()])?;
            let moved = reader.remap_scan(&file[parts[2].clone()], page, quads, from_scan, &saved)?;
            serde_json::to_vec(&(about(), moved))?
        }
        Ask::Read { from, to } => serde_json::to_vec(&Read {
            by: if page_reader::media_type(file) == Some("application/pdf") && !page_reader::photo_group(file) {
                About {
                    version: page_reader::PDF_VERSION.into(),
                    ..writer()
                }
            } else {
                writer()
            },
            total: reader.count(file)?,
            plain: from <= 1 && reader.plain(file).unwrap_or(false),
            pages: if WRITE_VERSION == "4" {
                reader.read_legacy(file, from.max(1)..=to)?
            } else {
                reader.read_scans(file, from.max(1)..=to)?
            },
        })?,
    };
    Ok(answer)
}

/// Several files in one, each with its length before it.
pub(crate) fn together(files: &[impl AsRef<[u8]>]) -> Vec<u8> {
    let mut all = Vec::with_capacity(files.iter().map(|file| 4 + file.as_ref().len()).sum());
    for file in files {
        all.extend((file.as_ref().len() as u32).to_le_bytes());
        all.extend(file.as_ref());
    }
    all
}

/// Where each of them is.
fn parts(all: &[u8]) -> Result<Vec<Range<usize>>> {
    let mut parts = vec![];
    let mut at = 0;
    while at < all.len() {
        let length = all[at..].first_chunk().context("a file without its length")?;
        let part = at + 4..at + 4 + u32::from_le_bytes(*length) as usize;
        ensure!(
            part.end <= all.len() && parts.len() < 10,
            "not the files of a long page"
        );
        at = part.end;
        parts.push(part);
    }
    Ok(parts)
}

/// The second process. It gets a question and a file, gives a word and an answer, and ends with the service.
pub fn process() -> Result<()> {
    let reader = open()?;
    respond(|ask, file| answer(&reader, ask, file))
}

fn drawing(layout: Option<String>, jpeg: Vec<u8>, other: Option<Vec<u8>>, geometry: Geometry) -> Result<Vec<u8>> {
    Ok(serde_json::to_vec(&Drawing {
        layout,
        rendered: Rendered {
            image: STANDARD.encode(jpeg),
            other: other.map(|jpeg| STANDARD.encode(jpeg)),
            geometry,
        },
    })?)
}

pub fn pdf_process() -> Result<()> {
    let pdf = page_reader::PdfPictures::open(&PathBuf::from(setting("PDFIUM_PATH")?))?;
    respond(|ask, file| {
        let Ask::Picture(Picture {
            page, thumb, layout, ..
        }) = ask
        else {
            anyhow::bail!("Expected a page")
        };
        ensure!((1..=i32::MAX as u32).contains(&page), "Invalid page");
        let jpeg = pdf
            .pictures(file, page, &[if thumb { 500 } else { 1800 }])?
            .pop()
            .context("a picture")?;
        match layout {
            Some(_) => drawing(layout, jpeg, None, Geometry::Stored),
            None => Ok(jpeg),
        }
    })
}

fn respond(answer: impl Fn(Ask, &[u8]) -> Result<Vec<u8>>) -> Result<()> {
    let (mut from, mut to) = (io::stdin().lock(), io::stdout().lock());
    write(&mut to, b"ready")?;
    while let Some(ask) = read(&mut from)? {
        let file = read(&mut from)?.context("a question without a file")?;
        match answer(serde_json::from_slice(&ask)?, &file) {
            Ok(answer) => write(&mut to, b"done").and_then(|()| write(&mut to, &answer))?,
            Err(error) => write(&mut to, b"refused").and_then(|()| write(&mut to, format!("{error:#}").as_bytes()))?,
        }
    }
    Ok(())
}

/// Each message is its length and then its bytes.
fn write(to: &mut impl io::Write, message: &[u8]) -> io::Result<()> {
    to.write_all(&(message.len() as u64).to_le_bytes())?;
    to.write_all(message)?;
    to.flush()
}

/// Nothing when the other side is gone.
fn read(from: &mut impl io::Read) -> io::Result<Option<Vec<u8>>> {
    let mut length = [0; 8];
    match from.read_exact(&mut length) {
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        read => read?,
    }
    let mut message = vec![0; u64::from_le_bytes(length) as usize];
    from.read_exact(&mut message)?;
    Ok(Some(message))
}

struct Process {
    to: ChildStdin,
    from: ChildStdout,
    /// Stops the process when this is dropped.
    _child: Child,
}

impl Process {
    async fn start(worker: Worker) -> Result<Self> {
        let mut command = Command::new(env::current_exe()?);
        command.arg(PROCESS);
        match worker {
            Worker::Pdf => {
                command.arg("pdf");
            }
            Worker::Small => {
                command.env("READER_THREADS", "1").env("RAYON_NUM_THREADS", "1");
            }
            Worker::Reader => {}
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let mut process = Self {
            to: child.stdin.take().context("a pipe")?,
            from: child.stdout.take().context("a pipe")?,
            _child: child,
        };
        let ready = timeout(LONGEST_START, process.receive()).await;
        ensure!(
            ready.context("it did not get ready")?.context("it did not start")? == b"ready",
            "it said something else than that it is ready"
        );
        Ok(process)
    }

    async fn send(&mut self, message: &[u8]) -> io::Result<()> {
        self.to.write_all(&(message.len() as u64).to_le_bytes()).await?;
        self.to.write_all(message).await?;
        self.to.flush().await
    }

    async fn receive(&mut self) -> Result<Vec<u8>> {
        let length = self.from.read_u64_le().await?;
        ensure!(length <= LARGEST_FILE as u64, "its answer is too long");
        let mut message = vec![0; length as usize];
        self.from.read_exact(&mut message).await?;
        Ok(message)
    }

    /// The answer, or why the file is refused.
    async fn ask(&mut self, ask: &Ask, file: &[u8]) -> Result<Result<Vec<u8>, String>> {
        self.send(&serde_json::to_vec(ask)?).await?;
        self.send(file).await?;
        let word = self.receive().await?;
        let answer = self.receive().await?;
        Ok(match word.as_slice() {
            b"done" => Ok(answer),
            _ => Err(String::from_utf8_lossy(&answer).into_owned()),
        })
    }
}

#[derive(Clone, Copy)]
enum Worker {
    Reader,
    Small,
    Pdf,
}

#[derive(Clone)]
struct Service {
    process: Arc<Mutex<Option<Process>>>,
    second: Option<Arc<Mutex<Option<Process>>>>,
    longest: Duration,
    worker: Worker,
}

type Refused = (StatusCode, String);

impl Service {
    /// What the file itself makes impossible is the caller's to know, and trying again would not help.
    async fn ask(&self, ask: Ask, file: Bytes) -> Result<Vec<u8>, Refused> {
        let refused = |why: String| (StatusCode::UNPROCESSABLE_ENTITY, why);
        let mut process = match &self.second {
            None => self.process.clone().lock_owned().await,
            Some(second) => tokio::select! {
                biased;
                first = self.process.clone().lock_owned() => first,
                other = second.clone().lock_owned() => other,
            },
        };
        let longest = self.longest;
        let worker = self.worker;
        let cancellable = matches!(ask, Ask::Picture(_));
        let work = async move {
            let mut running = match process.take() {
                Some(running) => running,
                None => Process::start(worker).await.map_err(|error| {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        format!("the reading process: {error:#}"),
                    )
                })?,
            };
            match timeout(longest, running.ask(&ask, &file)).await {
                Ok(Ok(answer)) => {
                    *process = Some(running);
                    answer.map_err(refused)
                }
                // Without its place in the service the process is stopped, and the next file gets a new one.
                Ok(Err(error)) => Err(refused(format!("the reader fell over this file: {error:#}"))),
                Err(_) => Err(refused(format!(
                    "the reader was stopped after {} seconds",
                    longest.as_secs()
                ))),
            }
        };
        if cancellable {
            work.await
        } else {
            tokio::spawn(work)
                .await
                .unwrap_or_else(|error| Err(refused(error.to_string())))
        }
    }
}

#[derive(Deserialize)]
struct Pages {
    from: u32,
    to: u32,
}

#[derive(Debug, Deserialize, Serialize)]
struct Picture {
    page: u32,
    thumb: bool,
    #[serde(default)]
    background: bool,
    #[serde(default)]
    original: bool,
    layout: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Drawing {
    pub layout: Option<String>,
    #[serde(flatten)]
    pub rendered: Rendered,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Rendered {
    pub image: String,
    /// A photo in the size that was not asked for, which will be next.
    pub other: Option<String>,
    pub geometry: Geometry,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) enum Geometry {
    Stored,
    Original(Vec<Line>),
}

#[derive(Deserialize)]
struct Marks {
    page: u32,
    quads: String,
}

#[derive(Deserialize)]
struct Remap {
    page: u32,
}

pub async fn run() -> Result<()> {
    let service = Service {
        // Starting it now shows at once whether the models are there.
        process: Arc::new(Mutex::new(Some(
            Process::start(Worker::Reader).await.context("the reading process")?,
        ))),
        longest: Duration::from_secs(number("READER_SECONDS").unwrap_or(300)),
        worker: Worker::Reader,
        second: None,
    };
    let lane = |worker| Service {
        process: Arc::default(),
        second: matches!(worker, Worker::Pdf).then(Arc::default),
        longest: service.longest,
        worker,
    };
    let pages = lane(Worker::Pdf);
    let thumbs = lane(Worker::Pdf);
    let photos = lane(Worker::Small);
    let originals = lane(Worker::Reader);
    let jobs = lane(Worker::Small);
    let json = |answer: Vec<u8>| ([(CONTENT_TYPE, "application/json")], answer).into_response();
    let app = Router::new()
        .route("/healthz", get(|| async { Json(writer()) }))
        .route(
            "/stitch",
            post({
                let pictures = lane(Worker::Reader);
                move |file: Bytes| async move {
                    let photos = parts(&file).map_err(|error| (StatusCode::BAD_REQUEST, error.to_string()))?;
                    let mut strips = vec![];
                    for photo in photos {
                        strips.push(pictures.ask(Ask::Strip, file.slice(photo)).await?);
                    }
                    let page = pictures.ask(Ask::Join, together(&strips).into()).await?;
                    Ok::<_, Refused>(([(CONTENT_TYPE, "image/jpeg")], page))
                }
            }),
        )
        .route(
            "/picture",
            post(move |Query(picture): Query<Picture>, file: Bytes| async move {
                let media = if picture.layout.is_some() {
                    "application/json"
                } else {
                    "image/jpeg"
                };
                let lane = if picture.background {
                    jobs
                } else if page_reader::media_type(&file) == Some("application/pdf") && !page_reader::photo_group(&file) {
                    if picture.thumb { thumbs } else { pages }
                } else if picture.thumb {
                    photos
                } else {
                    originals
                };
                let drawn = lane.ask(Ask::Picture(picture), file).await;
                drawn.map(|answer| ([(CONTENT_TYPE, media)], answer))
            }),
        )
        .route(
            "/marks",
            post(
                move |State(service): State<Service>, Query(Marks { page, quads }): Query<Marks>, file: Bytes| async move {
                    let quads = serde_json::from_str(&quads).map_err(|error| (StatusCode::BAD_REQUEST, error.to_string()))?;
                    service.ask(Ask::Marks { page, quads }, file).await.map(json)
                },
            ),
        )
        .route(
            "/remap",
            post(
                move |State(service): State<Service>, Query(Remap { page }): Query<Remap>, file: Bytes| async move {
                    service.ask(Ask::Remap { page }, file).await.map(json)
                },
            ),
        )
        .route(
            "/tiles",
            post(move |State(service): State<Service>, file: Bytes| async move {
                service.ask(Ask::Tiles, file).await.map(json)
            }),
        )
        .route(
            "/look",
            post(move |State(service): State<Service>, file: Bytes| async move {
                service.ask(Ask::Look, file).await.map(json)
            }),
        )
        .route(
            "/read",
            post(
                move |State(service): State<Service>, Query(Pages { from, to }): Query<Pages>, file: Bytes| async move {
                    service.ask(Ask::Read { from, to }, file).await.map(json)
                },
            ),
        )
        .layer(DefaultBodyLimit::max(LARGEST_FILE))
        .with_state(service);
    serve(app).await
}
