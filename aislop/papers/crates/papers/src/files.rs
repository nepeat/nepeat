//! Where the original files are kept. Each is there once, under the SHA-256 of what is in it, and is never changed.

use crate::{reader::Rendered, setting};
use anyhow::{Context, Result, ensure};
use axum::body::Bytes;
use base64::{Engine, engine::general_purpose::STANDARD};
use object_store::{ObjectStore, ObjectStoreExt, PutMode, aws::AmazonS3Builder};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::{
    collections::HashMap,
    env,
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Weak},
    time::Duration,
};
use tokio::{
    fs,
    sync::{Mutex, OnceCell, OwnedSemaphorePermit, Semaphore},
};

mod previews;
pub(crate) use previews::warm;

tokio::task_local! {
    pub(crate) static UPLOAD: Arc<(OwnedSemaphorePermit, Option<OwnedSemaphorePermit>)>;
    pub(crate) static BACKGROUND: ();
}

pub(crate) fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> tokio::task::JoinHandle<T> {
    let places = UPLOAD.try_with(Arc::clone).ok();
    tokio::task::spawn_blocking(move || {
        let _places = places;
        work()
    })
}

static KEPT: LazyLock<std::sync::Mutex<Kept>> = LazyLock::new(|| {
    std::sync::Mutex::new(Kept {
        most: [160_000_000, 96_000_000],
        ..Default::default()
    })
});
static PAGES: Semaphore = Semaphore::const_new(2);
static PHOTOS: Semaphore = Semaphore::const_new(1);
static PDF_THUMBS: Semaphore = Semaphore::const_new(2);
static THUMBS: Semaphore = Semaphore::const_new(1);
static JOBS: Semaphore = Semaphore::const_new(1);
type Original = Arc<OnceCell<Bytes>>;

#[derive(Default)]
struct Sources {
    active: HashMap<(String, bool), Weak<OnceCell<Bytes>>>,
    last: Option<Original>,
}

static SOURCES: LazyLock<std::sync::Mutex<Sources>> = LazyLock::new(Default::default);

fn source(hash: &str, background: bool) -> Original {
    let mut sources = SOURCES.lock().unwrap_or_else(|e| e.into_inner());
    sources.active.retain(|_, file| file.strong_count() > 0);
    let entry = sources.active.entry((hash.to_owned(), background)).or_default();
    let file = entry.upgrade().unwrap_or_else(|| {
        let file = Arc::new(OnceCell::new());
        *entry = Arc::downgrade(&file);
        file
    });
    if !background {
        sources.last = Some(file.clone());
    }
    file
}

pub async fn clear_pictures() {
    let _jobs = JOBS.acquire().await.unwrap();
    let _thumbs = THUMBS.acquire().await.unwrap();
    let _pdf_thumbs = PDF_THUMBS.acquire_many(2).await.unwrap();
    let _photos = PHOTOS.acquire().await.unwrap();
    let _pages = PAGES.acquire_many(2).await.unwrap();
    *SOURCES.lock().unwrap_or_else(|e| e.into_inner()) = Sources::default();
    let mut kept = KEPT.lock().unwrap_or_else(|error| error.into_inner());
    kept.drawn.clear();
    kept.bytes = [0; 2];
}

#[async_trait::async_trait]
pub trait Files: Send + Sync {
    /// Nothing when there is no such file. An error means that the store is off.
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>>;
    /// Keeps a file and returns its SHA-256. The same file again changes nothing, unless the one that is there is damaged.
    async fn put(&self, file: Bytes) -> Result<String> {
        self.put_at(file, 0).await
    }
    async fn put_at(&self, _: Bytes, _: i64) -> Result<String> {
        anyhow::bail!("A transaction is required for this store")
    }
    async fn put_in(&self, _: &mut PgConnection, file: Bytes) -> Result<String> {
        self.put(file).await
    }
    async fn unlink(&self, _: &str) -> Result<()> {
        anyhow::bail!("Not a physical store")
    }
    async fn size(&self, key: &str) -> Result<u64> {
        Ok(self.original(key).await?.context("Missing file")?.len() as u64)
    }
    async fn preview(&self, _: &str) -> Result<Option<Bytes>> {
        Ok(None)
    }
    async fn save_preview(&self, _: &str, _: Bytes) -> Result<()> {
        anyhow::bail!("Not a physical store")
    }
    async fn cached(&self, _: &Asked) -> Option<Rendered> {
        None
    }
    async fn picture(&self, hash: &str, number: u32, thumb: bool, version: &str) -> Result<Bytes> {
        let drawn = self.layout(hash, number, thumb, false, version).await?;
        Ok(STANDARD.decode(drawn.image)?.into())
    }
    async fn layout(&self, hash: &str, number: u32, thumb: bool, original: bool, version: &str) -> Result<Rendered> {
        type Drawing = Mutex<Option<(Original, tokio::sync::SemaphorePermit<'static>)>>;
        type Drawings = HashMap<(String, u32, bool), Weak<Drawing>>;
        static DRAWING: LazyLock<std::sync::Mutex<Drawings>> = LazyLock::new(Default::default);
        let kept = || KEPT.lock().unwrap_or_else(|error| error.into_inner());
        let mut asked = Asked::new(hash, number, thumb, original, version);
        let background = BACKGROUND.try_with(|_| ()).is_ok();
        if let Some(drawn) = kept().get(&asked) {
            return Ok(drawn);
        }
        let drawing = {
            let mut files = DRAWING.lock().unwrap_or_else(|e| e.into_inner());
            files.retain(|_, lock| lock.strong_count() > 0);
            let lock = files
                .entry((hash.to_owned(), if thumb { 0 } else { number }, background))
                .or_default();
            lock.upgrade().unwrap_or_else(|| {
                let new = Arc::new(Mutex::new(None));
                *lock = Arc::downgrade(&new);
                new
            })
        };
        let mut drawing = drawing.lock().await;
        // Whoever was before may have asked for the same page.
        if let Some(drawn) = kept().get(&asked) {
            return Ok(drawn);
        }
        if thumb
            && number == 1
            && !original
            && !background
            && let Some(drawn) = self.cached(&asked).await
        {
            return Ok(drawn);
        }
        if drawing.is_none() {
            let slots = if background {
                &JOBS
            } else if thumb && version == page_reader::PDF_VERSION {
                &PDF_THUMBS
            } else if thumb {
                &THUMBS
            } else if version == page_reader::PDF_VERSION && !original {
                &PAGES
            } else {
                &PHOTOS
            };
            let slot = slots.acquire().await?;
            *drawing = Some((source(hash, background), slot));
        }
        let (source, _) = drawing.as_ref().unwrap();
        let file = source
            .get_or_try_init(|| async { self.original(hash).await?.context("Missing original") })
            .await?;
        let mut drawn = self.draw(&asked, file.clone()).await?;
        let other = drawn.other.take();
        let mut kept = kept();
        kept.put(asked.clone(), drawn.clone());
        if let Some(image) = other {
            asked.thumb = !thumb;
            let geometry = drawn.geometry.clone();
            kept.put(
                asked,
                Rendered {
                    image,
                    other: None,
                    geometry,
                },
            );
        }
        Ok(drawn)
    }
    async fn draw(&self, asked: &Asked, file: Bytes) -> Result<Rendered> {
        static HTTP: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);
        let Asked {
            number,
            thumb,
            original,
            layout,
            ..
        } = asked;
        let url = format!(
            "{}/picture?page={number}&thumb={thumb}&original={original}&background={}",
            setting("READER_URL")?,
            BACKGROUND.try_with(|_| ()).is_ok()
        );
        let view = asked
            .grid
            .as_deref()
            .unwrap_or(if *layout == "5" { "5:missing" } else { layout });
        let answer = HTTP
            .post(url)
            .query(&[("layout", view)])
            .timeout(Duration::from_secs(120))
            .body(file)
            .send()
            .await?;
        let drawn: crate::reader::Drawing = serde_json::from_slice(&answer.error_for_status()?.bytes().await?)?;
        ensure!(
            *layout != "5" || drawn.layout.as_deref() == Some(view),
            "Reader did not use the saved scan"
        );
        Ok(drawn.rendered)
    }
}

/// One drawing of a page. Files never change, so it is always the same.
#[derive(Clone, Eq, Hash, PartialEq)]
pub struct Asked {
    hash: String,
    number: u32,
    thumb: bool,
    original: bool,
    layout: &'static str,
    grid: Option<String>,
}

impl Asked {
    fn new(hash: &str, number: u32, thumb: bool, original: bool, version: &str) -> Self {
        Self {
            hash: hash.to_owned(),
            number,
            thumb,
            original,
            grid: (!original && version.starts_with("5:")).then(|| version.to_owned()),
            layout: if original {
                "1"
            } else {
                crate::reader::picture_version(version)
            },
        }
    }
}

/// What was drawn last, because a photo takes seconds. Large pictures do not push out the small ones of the timeline.
#[derive(Default)]
struct Kept {
    drawn: HashMap<Asked, (u64, Rendered)>,
    clock: u64,
    bytes: [usize; 2],
    /// For the large and for the small.
    most: [usize; 2],
}

impl Kept {
    fn get(&mut self, asked: &Asked) -> Option<Rendered> {
        self.clock += 1;
        let (used, drawn) = self.drawn.get_mut(asked)?;
        *used = self.clock;
        Some(drawn.clone())
    }

    fn put(&mut self, asked: Asked, drawn: Rendered) {
        let size = usize::from(asked.thumb);
        self.clock += 1;
        self.bytes[size] += drawn.image.len();
        if let Some((_, before)) = self.drawn.insert(asked, (self.clock, drawn)) {
            self.bytes[size] -= before.image.len();
        }
        while self.bytes[size] > self.most[size] {
            let same = self.drawn.iter().filter(|(asked, _)| usize::from(asked.thumb) == size);
            let Some(oldest) = same.min_by_key(|(_, (used, _))| used).map(|(asked, _)| asked.clone()) else {
                break;
            };
            let (_, drawn) = self.drawn.remove(&oldest).expect("it was just found");
            self.bytes[size] -= drawn.image.len();
        }
    }
}

pub fn open(pool: PgPool) -> Result<Arc<dyn Files>> {
    Ok(Arc::new(Current(pool, storage()?)))
}

pub(crate) struct Current(pub PgPool, pub Arc<dyn Files>);

pub async fn reserve(db: &mut PgConnection, hashes: &[String]) -> sqlx::Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock_shared(445,30)")
        .execute(&mut *db)
        .await?;
    sqlx::query(
        "INSERT INTO original_paths(sha256,generation)
         SELECT h,pg_current_xact_id()::text::bigint FROM unnest($1::text[]) AS u(h)
         WHERE EXISTS (SELECT FROM purged_papers)
           AND NOT EXISTS (SELECT FROM papers WHERE sha256=h)
           AND NOT EXISTS (SELECT FROM photo_files WHERE sha256=h)
           AND NOT EXISTS (SELECT FROM upload_photos WHERE sha256=h)
         ORDER BY h ON CONFLICT DO NOTHING",
    )
    .bind(hashes)
    .execute(db)
    .await?;
    Ok(())
}

#[async_trait::async_trait]
impl Files for Current {
    async fn cached(&self, asked: &Asked) -> Option<Rendered> {
        tokio::time::timeout(Duration::from_millis(180), self.load_preview(asked))
            .await
            .ok()?
            .ok()?
    }
    async fn original(&self, hash: &str) -> Result<Option<Bytes>> {
        let generation = sqlx::query_scalar("SELECT generation FROM original_paths WHERE sha256=$1")
            .bind(hash)
            .fetch_optional(&self.0)
            .await?;
        self.1.original(&key(hash, generation.unwrap_or(0))).await
    }

    async fn put_in(&self, db: &mut PgConnection, file: Bytes) -> Result<String> {
        let hash = sha256(&file);
        reserve(db, std::slice::from_ref(&hash)).await?;
        let generation = sqlx::query_scalar("SELECT generation FROM original_paths WHERE sha256=$1")
            .bind(&hash)
            .fetch_optional(db)
            .await?;
        self.1.put_at(file, generation.unwrap_or(0)).await
    }
}

pub fn key(hash: &str, generation: i64) -> String {
    if generation == 0 {
        hash.to_owned()
    } else {
        format!("{hash}.{generation}")
    }
}

fn digest(name: &str) -> Result<&str> {
    let hash = match name.split_once('.') {
        Some((hash, generation)) => {
            ensure!(
                generation
                    .parse::<i64>()
                    .is_ok_and(|n| n > 0 && n.to_string() == generation),
                "Invalid generation"
            );
            hash
        }
        None => name,
    };
    ensure!(
        hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "Invalid file key"
    );
    Ok(hash)
}

pub fn storage() -> Result<Arc<dyn Files>> {
    if let Ok(host) = setting("BUCKET_HOST") {
        let port: u16 = setting("BUCKET_PORT")?.parse()?;
        let scheme = if port == 443 { "https" } else { "http" };
        let bucket = AmazonS3Builder::new()
            .with_endpoint(format!("{scheme}://{host}:{port}"))
            .with_allow_http(port != 443)
            .with_bucket_name(setting("BUCKET_NAME")?)
            .with_region(env::var("BUCKET_REGION").unwrap_or_else(|_| "us-east-1".into()))
            .with_access_key_id(setting("AWS_ACCESS_KEY_ID")?)
            .with_secret_access_key(setting("AWS_SECRET_ACCESS_KEY")?)
            .build()?;
        return Ok(Arc::new(Bucket(Arc::new(bucket))));
    }
    Ok(Arc::new(Folder(setting("PAPERS_FOLDER")?.into())))
}

pub fn sha256(file: &[u8]) -> String {
    Sha256::digest(file).iter().map(|byte| format!("{byte:02x}")).collect()
}

pub struct Folder(pub PathBuf);

impl Folder {
    /// A folder that is missing may be a disk that is not there. Making a new one would hide that.
    async fn check(&self) -> Result<()> {
        ensure!(
            fs::try_exists(&self.0).await?,
            "the folder {} is not there",
            self.0.display()
        );
        Ok(())
    }
}

#[async_trait::async_trait]
impl Files for Folder {
    async fn preview(&self, key: &str) -> Result<Option<Bytes>> {
        digest(key)?;
        match fs::read(self.0.join(format!("{key}.thumb"))).await {
            Ok(bytes) => Ok(Some(bytes.into())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
    async fn save_preview(&self, key: &str, bytes: Bytes) -> Result<()> {
        digest(key)?;
        let folder = self.0.clone();
        let name = format!("{key}.thumb");
        blocking(move || keep(&folder, &name, &bytes)).await??;
        Ok(())
    }
    async fn original(&self, key: &str) -> Result<Option<Bytes>> {
        self.check().await?;
        if key.len() != 64 && key.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Ok(None);
        }
        let hash = digest(key)?;
        match fs::read(self.0.join(key)).await {
            Ok(bytes) => {
                check_original(&bytes, hash)?;
                Ok(Some(bytes.into()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => self.check().await.map(|()| None),
            Err(error) => Err(error).context("reading a file"),
        }
    }
    async fn unlink(&self, name: &str) -> Result<()> {
        digest(name)?;
        self.check().await?;
        if let Err(error) = fs::remove_file(self.0.join(format!("{name}.thumb"))).await
            && error.kind() != std::io::ErrorKind::NotFound
        {
            return Err(error.into());
        }
        match fs::remove_file(self.0.join(name)).await {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => self.check().await,
            result => Ok(result?),
        }
    }
    async fn put_at(&self, file: Bytes, generation: i64) -> Result<String> {
        self.check().await?;
        let folder = self.0.clone();
        blocking(move || {
            let name = sha256(&file);
            keep(&folder, &key(&name, generation), &file).map(|()| name)
        })
        .await?
        .context("keeping a file")
    }
}

fn keep(folder: &Path, name: &str, file: &[u8]) -> std::io::Result<()> {
    let to = folder.join(name);
    if !std::fs::read(&to).is_ok_and(|there| there == file) {
        // It gets its name when it is whole, so that a crash leaves no half file under it.
        let mut part = tempfile::NamedTempFile::new_in(folder)?;
        part.write_all(file)?;
        part.as_file().sync_all()?;
        part.persist(to)?;
    }
    // Also for a file that was there, because whoever brought it may not be done with this yet.
    File::open(folder)?.sync_all()
}

fn check_original(bytes: &[u8], hash: &str) -> Result<()> {
    ensure!(
        sha256(bytes) == hash,
        std::io::Error::new(std::io::ErrorKind::InvalidData, "Stored file does not match its key")
    );
    Ok(())
}

struct Bucket(Arc<dyn ObjectStore>);
fn path(hash: &str) -> Result<object_store::path::Path> {
    digest(hash)?;
    Ok(format!("originals/{}/{hash}", &hash[..2]).into())
}

fn preview_path(key: &str) -> Result<object_store::path::Path> {
    digest(key)?;
    Ok(format!("thumbnails/{}/{key}", &key[..2]).into())
}

#[async_trait::async_trait]
impl Files for Bucket {
    async fn preview(&self, key: &str) -> Result<Option<Bytes>> {
        match self.0.get(&preview_path(key)?).await {
            Ok(get) => Ok(Some(get.bytes().await?)),
            Err(object_store::Error::NotFound { .. }) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }
    async fn save_preview(&self, key: &str, bytes: Bytes) -> Result<()> {
        self.0.put(&preview_path(key)?, bytes.into()).await?;
        Ok(())
    }
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>> {
        let data = match self.0.get(&path(sha256)?).await {
            Ok(get) => get.bytes().await?,
            // Also what stands in front of a store that is off answers 404, and so does a store without its bucket.
            Err(object_store::Error::NotFound { source, .. }) if source.to_string().contains("NoSuchKey") => {
                return Ok(None);
            }
            Err(error) => return Err(error.into()),
        };
        check_original(&data, digest(sha256)?)?;
        Ok(Some(data))
    }

    async fn size(&self, name: &str) -> Result<u64> {
        Ok(self.0.head(&path(name)?).await?.size)
    }

    async fn unlink(&self, name: &str) -> Result<()> {
        self.0.delete(&preview_path(name)?).await?;
        self.0.delete(&path(name)?).await?;
        Ok(())
    }

    async fn put_at(&self, content: Bytes, generation: i64) -> Result<String> {
        let hash = crate::files::sha256(&content);
        let key = path(&key(&hash, generation))?;
        match self
            .0
            .put_opts(&key, content.clone().into(), PutMode::Create.into())
            .await
        {
            Ok(_) => (),
            Err(object_store::Error::AlreadyExists { .. }) => {
                let object = self.0.get(&key).await?;
                let version = object_store::UpdateVersion {
                    e_tag: object.meta.e_tag.clone(),
                    version: object.meta.version.clone(),
                };
                if object.bytes().await? != content {
                    ensure!(version.e_tag.is_some(), "Missing ETag on damaged original");
                    self.0
                        .put_opts(&key, content.into(), PutMode::Update(version).into())
                        .await?;
                }
            }
            Err(error) => return Err(error.into()),
        }
        Ok(hash)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        http::{HeaderMap, StatusCode},
        routing::put,
    };
    use std::sync::OnceLock;

    #[tokio::test]
    async fn a_file_is_kept_once_and_a_missing_folder_is_told_from_a_missing_file() {
        let folder = Folder(std::env::temp_dir().join(format!("papers-files-{}", std::process::id())));
        assert!(folder.put(Bytes::from("a")).await.is_err());
        assert!(folder.original("a").await.is_err());
        fs::create_dir(&folder.0).await.unwrap();
        let name = folder.put(Bytes::from("a")).await.unwrap();
        assert_eq!(folder.put(Bytes::from("a")).await.unwrap(), name);
        assert_eq!(folder.original(&name).await.unwrap().as_deref(), Some(b"a".as_slice()));
        assert_eq!(folder.original("b").await.unwrap(), None);
        assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1);
        fs::remove_dir_all(&folder.0).await.unwrap();
    }

    #[tokio::test]
    async fn the_same_file_can_come_at_once_and_replaces_a_damaged_one() {
        let folder = Folder(std::env::temp_dir().join(format!("papers-files-at-once-{}", std::process::id())));
        fs::create_dir(&folder.0).await.unwrap();
        let file = Bytes::from(vec![7; 1 << 20]);
        let name = sha256(&file);
        for _ in 0..20 {
            let (a, b, c) = tokio::join!(
                folder.put(file.clone()),
                folder.put(file.clone()),
                folder.put(file.clone())
            );
            for put in [a, b, c] {
                assert_eq!(put.unwrap(), name);
            }
            assert_eq!(folder.original(&name).await.unwrap().as_ref(), Some(&file));
            assert_eq!(std::fs::read_dir(&folder.0).unwrap().count(), 1);
            // As long as before, but not the same.
            fs::write(folder.0.join(&name), vec![8; 1 << 20]).await.unwrap();
        }
        fs::remove_dir_all(&folder.0).await.unwrap();
    }

    #[tokio::test]
    async fn simultaneous_file_uploads_publish_one_intact_original() -> Result<()> {
        let root = env::temp_dir().join(format!("papers-race-{}", std::process::id()));
        std::fs::create_dir_all(&root)?;
        let store = Folder(root.clone());
        let data = Bytes::from_static(include_bytes!("../tests/papers/manual.pdf"));
        let (first, second) = tokio::join!(store.put(data.clone()), store.put(data.clone()));
        let hash = first?;
        assert_eq!(hash, second?);
        assert_eq!(store.original(&hash).await?, Some(data.clone()));
        assert!(store.original(&sha256(b"nothing")).await?.is_none());
        assert!(store.original("../other").await.is_err());
        let file = root.join(&hash);
        assert_eq!(std::fs::read_dir(file.parent().unwrap())?.count(), 1);
        std::fs::write(&file, b"broken")?;
        assert!(store.original(&hash).await.is_err());
        assert_eq!(store.put(data.clone()).await?, hash);
        assert_eq!(std::fs::read(&file)?, data);
        std::fs::remove_dir_all(root)?;
        Ok(())
    }

    #[tokio::test]
    async fn a_thumbnail_need_not_wait_for_another_file_to_finish_drawing() {
        struct Reader(tokio::sync::Notify);
        #[async_trait::async_trait]
        impl Files for Reader {
            async fn original(&self, _: &str) -> Result<Option<Bytes>> {
                Ok(Some(Bytes::new()))
            }
            async fn put(&self, _: Bytes) -> Result<String> {
                unreachable!()
            }
            async fn draw(&self, asked: &Asked, _: Bytes) -> Result<Rendered> {
                if !asked.thumb {
                    self.0.notify_one();
                    std::future::pending::<()>().await;
                }
                Ok(Rendered {
                    image: STANDARD.encode("thumb"),
                    other: None,
                    geometry: crate::reader::Geometry::Stored,
                })
            }
        }
        let files = Reader(tokio::sync::Notify::new());
        let thumb = async {
            files.0.notified().await;
            files.picture("other file", 1, true, "4").await.unwrap()
        };
        tokio::select! {
            _ = files.picture("slow file", 1, false, "4") => panic!("unexpected drawing"),
            bytes = tokio::time::timeout(Duration::from_secs(3), thumb) => assert_eq!(bytes.unwrap(), "thumb"),
        }
    }

    #[tokio::test]
    async fn an_open_page_passes_an_unfinished_thumbnail_of_the_same_file() {
        struct Slow(tokio::sync::Notify);
        #[async_trait::async_trait]
        impl Files for Slow {
            async fn original(&self, _: &str) -> Result<Option<Bytes>> {
                Ok(Some(Bytes::from_static(b"paper")))
            }
            async fn draw(&self, asked: &Asked, _: Bytes) -> Result<Rendered> {
                if asked.thumb {
                    self.0.notify_one();
                    std::future::pending::<()>().await;
                }
                Ok(Rendered {
                    image: STANDARD.encode("open"),
                    other: None,
                    geometry: crate::reader::Geometry::Stored,
                })
            }
        }
        let files = Slow(tokio::sync::Notify::new());
        let paper = "an open paper with a slow thumbnail";
        let open = async {
            files.0.notified().await;
            files.picture(paper, 1, false, page_reader::PDF_VERSION).await.unwrap()
        };
        tokio::select! {
            _ = files.picture(paper, 1, true, page_reader::PDF_VERSION) => panic!("unexpected drawing"),
            bytes = tokio::time::timeout(Duration::from_secs(3), open) => assert_eq!(bytes.unwrap(), "open"),
        }
    }

    #[tokio::test]
    async fn neighbouring_full_pages_share_the_download_but_not_the_draw() {
        struct Pages(std::sync::atomic::AtomicUsize, tokio::sync::Barrier);
        #[async_trait::async_trait]
        impl Files for Pages {
            async fn original(&self, _: &str) -> Result<Option<Bytes>> {
                self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tokio::task::yield_now().await;
                Ok(Some(Bytes::from_static(b"manual")))
            }
            async fn draw(&self, asked: &Asked, _: Bytes) -> Result<Rendered> {
                self.1.wait().await;
                Ok(Rendered {
                    image: STANDARD.encode(asked.number.to_string()),
                    other: None,
                    geometry: crate::reader::Geometry::Stored,
                })
            }
        }
        let files = Pages(0.into(), tokio::sync::Barrier::new(2));
        let draw = |number| files.picture("two open pages", number, false, page_reader::PDF_VERSION);
        let (first, second) = tokio::time::timeout(Duration::from_secs(3), async { tokio::join!(draw(1), draw(2)) })
            .await
            .unwrap();
        assert_eq!(first.unwrap(), "1");
        assert_eq!(second.unwrap(), "2");
        assert_eq!(files.0.load(std::sync::atomic::Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn ten_pages_of_a_paper_at_once_fetch_it_once() {
        #[derive(Default)]
        struct Counting(std::sync::atomic::AtomicUsize);
        #[async_trait::async_trait]
        impl Files for Counting {
            async fn original(&self, _: &str) -> Result<Option<Bytes>> {
                self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tokio::task::yield_now().await;
                Ok(Some(Bytes::from_static(b"%PDF-")))
            }
            async fn put(&self, _: Bytes) -> Result<String> {
                unreachable!()
            }
        }
        let files = Arc::new(Counting::default());
        let asked = (1..=10).map(|page| {
            let files = files.clone();
            // There is no reader here to answer.
            tokio::spawn(async move { files.picture("a long paper", page, true, "4").await.is_err() })
        });
        for asked in asked.collect::<Vec<_>>() {
            asked.await.unwrap();
        }
        assert_eq!(files.0.load(std::sync::atomic::Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn a_photo_is_drawn_once_for_both_sizes_and_what_was_used_last_stays() {
        #[derive(Default)]
        struct Camera(std::sync::Mutex<Vec<(bool, bool, &'static str)>>);
        #[async_trait::async_trait]
        impl Files for Camera {
            async fn original(&self, _: &str) -> Result<Option<Bytes>> {
                Ok(Some(Bytes::from_static(b"photo")))
            }
            async fn put(&self, _: Bytes) -> Result<String> {
                unreachable!()
            }
            async fn draw(&self, asked: &Asked, _: Bytes) -> Result<Rendered> {
                let Asked {
                    thumb,
                    original,
                    layout,
                    ..
                } = *asked;
                self.0.lock().unwrap().push((thumb, original, layout));
                let image = |thumb: bool| STANDARD.encode(if thumb { "small" } else { "large" });
                Ok(Rendered {
                    image: image(thumb),
                    other: Some(image(!thumb)),
                    geometry: crate::reader::Geometry::Stored,
                })
            }
        }
        let camera = Camera::default();
        let hash = "a photo that is drawn once";
        let (first, second) = tokio::join!(
            camera.layout(hash, 1, true, false, "3"),
            camera.layout(hash, 1, true, false, "3")
        );
        assert_eq!(first.unwrap().image, second.unwrap().image);
        assert_eq!(camera.picture(hash, 1, true, "4").await.unwrap(), "small");
        assert_eq!(camera.picture(hash, 1, false, "4").await.unwrap(), "large");
        assert_eq!(camera.0.lock().unwrap().as_slice(), [(true, false, "4")]);
        camera.layout(hash, 1, false, true, "1").await.unwrap();
        camera.picture(hash, 1, false, "1").await.unwrap();
        camera.layout(hash, 1, true, false, "2").await.unwrap();
        camera.picture(hash, 1, true, "5").await.unwrap();
        camera.layout(hash, 1, false, false, "5").await.unwrap();
        camera.picture(hash, 1, false, "4").await.unwrap();
        assert_eq!(
            camera.0.lock().unwrap()[1..],
            [(false, true, "1"), (false, false, "1"), (true, false, "5")]
        );

        let mut kept = Kept {
            most: [10, 10],
            ..Default::default()
        };
        let page = |number, thumb| Asked {
            hash: String::new(),
            number,
            thumb,
            original: false,
            layout: "4",
            grid: None,
        };
        let drawn = || Rendered {
            image: "12345".into(),
            other: None,
            geometry: crate::reader::Geometry::Stored,
        };
        for number in [1, 2] {
            kept.put(page(number, true), drawn());
        }
        kept.get(&page(1, true)).unwrap();
        for number in 3..9 {
            kept.put(page(number, false), drawn());
        }
        kept.put(page(3, true), drawn());
        let there = |kept: &mut Kept, thumb| {
            let there = (1..9).filter(|&number| kept.get(&page(number, thumb)).is_some());
            there.collect::<Vec<_>>()
        };
        assert_eq!(there(&mut kept, true), [1, 3]);
        assert_eq!(there(&mut kept, false), [7, 8]);
    }

    #[tokio::test]
    async fn a_repeat_upload_repairs_only_the_damaged_object() -> Result<()> {
        let bucket = Bucket(Arc::new(object_store::memory::InMemory::new()));
        let data = Bytes::from_static(b"An invented receipt");
        let hash = bucket.put(data.clone()).await?;
        let key = path(&hash)?;
        let before = bucket.0.head(&key).await?.e_tag;
        assert_eq!(bucket.put(data.clone()).await?, hash);
        assert_eq!(bucket.0.head(&key).await?.e_tag, before);
        bucket.0.put(&key, Bytes::from_static(b"damaged").into()).await?;
        assert!(bucket.original(&hash).await.is_err());
        assert_eq!(bucket.put(data.clone()).await?, hash);
        assert_eq!(bucket.original(&hash).await?, Some(data));
        Ok(())
    }

    #[tokio::test]
    async fn only_a_store_that_is_there_can_say_that_a_file_is_missing() -> Result<()> {
        for (says, missing) in [
            ("<Error><Code>NoSuchKey</Code></Error>", true),
            ("<Error><Code>NoSuchBucket</Code></Error>", false),
            ("default backend - 404", false),
        ] {
            let app = Router::new().fallback(move || async move { (StatusCode::NOT_FOUND, says) });
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
            let bucket = AmazonS3Builder::new()
                .with_bucket_name("test")
                .with_region("us-east-1")
                .with_endpoint(format!("http://{}", listener.local_addr()?))
                .with_allow_http(true)
                .with_skip_signature(true)
                .build()?;
            tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let found = Bucket(Arc::new(bucket)).original(&sha256(b"nothing")).await;
            assert_eq!(matches!(found, Ok(None)), missing, "{says}: {found:?}");
        }
        Ok(())
    }

    #[tokio::test]
    async fn bucket_uses_create_only_puts_and_checks_previous_contents() -> Result<()> {
        let data = Bytes::from_static(b"An invented letter");
        let hash = sha256(&data);
        let object = Arc::new(OnceLock::new());
        let saved = object.clone();
        let handler = put(move |headers: HeaderMap, body: Bytes| async move {
            assert_eq!(headers["if-none-match"], "*");
            let status = if saved.set(body).is_ok() {
                StatusCode::OK
            } else {
                StatusCode::PRECONDITION_FAILED
            };
            (status, [("etag", "\"one\"")])
        })
        .get(move || async move {
            (
                [("last-modified", "Wed, 21 Oct 2015 07:28:00 GMT"), ("etag", "\"one\"")],
                object.get().unwrap().clone(),
            )
        });
        let app = Router::new().route(&format!("/test/{}", path(&hash)?), handler);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let bucket = AmazonS3Builder::new()
            .with_bucket_name("test")
            .with_region("us-east-1")
            .with_endpoint(format!("http://{}", listener.local_addr()?))
            .with_allow_http(true)
            .with_skip_signature(true)
            .build()?;
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let store = Bucket(Arc::new(bucket));
        assert_eq!(store.put(data.clone()).await?, hash);
        assert_eq!(store.put(data.clone()).await?, hash);
        assert_eq!(store.original(&hash).await?, Some(data));
        Ok(())
    }
}
