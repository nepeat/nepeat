//! Where the original files are kept. Each is there once, under the SHA-256 of what is in it, and is never changed.

use crate::{reader::Rendered, setting};
use anyhow::{Context, Result, ensure};
use axum::body::Bytes;
use object_store::{ObjectStore, ObjectStoreExt, PutMode, aws::AmazonS3Builder};
use sha2::{Digest, Sha256};
use std::{
    env,
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
    time::Duration,
};
use tokio::{
    fs,
    sync::{Mutex, Semaphore},
};

#[async_trait::async_trait]
pub trait Files: Send + Sync {
    /// Nothing when there is no such file. An error means that the store is off.
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>>;
    /// Keeps a file and returns its SHA-256. The same file again changes nothing, unless the one that is there is damaged.
    async fn put(&self, file: Bytes) -> Result<String>;
    async fn picture(&self, hash: &str, number: u32, thumb: bool, original: bool) -> Result<Bytes> {
        self.render(hash, number, thumb, original, None).await
    }
    async fn layout(&self, hash: &str, number: u32, thumb: bool, original: bool, version: &str) -> Result<Rendered> {
        let answer = self.render(hash, number, thumb, original, Some(version)).await?;
        Ok(serde_json::from_slice(&answer)?)
    }
    async fn render(
        &self,
        hash: &str,
        number: u32,
        thumb: bool,
        original: bool,
        layout: Option<&str>,
    ) -> Result<Bytes> {
        static HTTP: LazyLock<reqwest::Client> = LazyLock::new(reqwest::Client::new);
        // An open paper asks for ten pages at once. The reader draws one after the other, so the others wait here with
        // nothing in memory, and the file is fetched once for all of them.
        static TURNS: Semaphore = Semaphore::const_new(2);
        static LAST: Mutex<Option<(String, Bytes)>> = Mutex::const_new(None);
        let _turn = TURNS.acquire().await?;
        let mut last = LAST.lock().await;
        let bytes = match last.take() {
            Some((of, bytes)) if of == hash => bytes,
            _ => self.original(hash).await?.context("Missing original")?,
        };
        *last = Some((hash.to_owned(), bytes.clone()));
        drop(last);
        let url = format!(
            "{}/picture?page={number}&thumb={thumb}&original={original}",
            setting("READER_URL")?
        );
        Ok(HTTP
            .post(url)
            .query(&[("layout", layout)])
            .timeout(Duration::from_secs(120))
            .body(bytes)
            .send()
            .await?
            .error_for_status()?
            .bytes()
            .await?)
    }
}

pub fn open() -> Result<Arc<dyn Files>> {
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
    async fn original(&self, key: &str) -> Result<Option<Bytes>> {
        self.check().await?;
        ensure!(key.bytes().all(|c| c.is_ascii_hexdigit()), "Invalid file key");
        if key.len() != 64 {
            return Ok(None);
        }
        match fs::read(self.0.join(key)).await {
            Ok(bytes) => {
                ensure!(sha256(&bytes) == key, "Stored file does not match its key");
                Ok(Some(bytes.into()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => self.check().await.map(|()| None),
            Err(error) => Err(error).context("reading a file"),
        }
    }
    async fn put(&self, file: Bytes) -> Result<String> {
        self.check().await?;
        let folder = self.0.clone();
        tokio::task::spawn_blocking(move || {
            let name = sha256(&file);
            keep(&folder, &name, &file).map(|()| name)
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

struct Bucket(Arc<dyn ObjectStore>);
fn path(hash: &str) -> Result<object_store::path::Path> {
    ensure!(
        hash.len() == 64 && hash.bytes().all(|c| c.is_ascii_hexdigit()),
        "Invalid file key"
    );
    Ok(format!("originals/{}/{hash}", &hash[..2]).into())
}

#[async_trait::async_trait]
impl Files for Bucket {
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>> {
        let data = match self.0.get(&path(sha256)?).await {
            Ok(get) => get.bytes().await?,
            // Also what stands in front of a store that is off answers 404, and so does a store without its bucket.
            Err(object_store::Error::NotFound { source, .. }) if source.to_string().contains("NoSuchKey") => {
                return Ok(None);
            }
            Err(error) => return Err(error.into()),
        };
        ensure!(
            crate::files::sha256(&data) == sha256,
            "Stored file does not match its key"
        );
        Ok(Some(data))
    }

    async fn put(&self, content: Bytes) -> Result<String> {
        let hash = crate::files::sha256(&content);
        match self
            .0
            .put_opts(&path(&hash)?, content.clone().into(), PutMode::Create.into())
            .await
        {
            Ok(_) => (),
            Err(object_store::Error::AlreadyExists { .. }) => {
                let key = path(&hash)?;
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
            tokio::spawn(async move { files.picture("a long paper", page, true, false).await.is_err() })
        });
        for asked in asked.collect::<Vec<_>>() {
            asked.await.unwrap();
        }
        assert_eq!(files.0.load(std::sync::atomic::Ordering::Relaxed), 1);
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
