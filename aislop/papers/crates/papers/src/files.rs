//! Where the original files are kept. Each is there once, under the SHA-256 of what is in it, and is never changed.

use crate::setting;
use anyhow::{Context, Result, ensure};
use axum::body::Bytes;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::{fs, io::AsyncWriteExt};

#[async_trait::async_trait]
pub trait Files: Send + Sync {
    /// Nothing when there is no such file. An error means that the store is off.
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>>;
    /// Keeps a file and returns its SHA-256. The same file again changes nothing.
    async fn put(&self, file: Bytes) -> Result<String>;
}

pub fn open() -> Result<Arc<dyn Files>> {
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
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>> {
        match fs::read(self.0.join(sha256)).await {
            Ok(file) => Ok(Some(file.into())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => self.check().await.map(|()| None),
            Err(error) => Err(error).context("reading a file"),
        }
    }

    async fn put(&self, file: Bytes) -> Result<String> {
        self.check().await?;
        let name = sha256(&file);
        let to = self.0.join(&name);
        if fs::metadata(&to)
            .await
            .is_ok_and(|there| there.len() == file.len() as u64)
        {
            return Ok(name);
        }
        // It gets its name when it is whole, so that a crash leaves no half file under it.
        let part = self.0.join(format!("{name}.{}.part", std::process::id()));
        let kept = keep(&part, &to, &file).await;
        if kept.is_err() {
            let _ = fs::remove_file(&part).await;
        }
        kept.map(|()| name).context("keeping a file")
    }
}

async fn keep(part: &Path, to: &Path, file: &[u8]) -> std::io::Result<()> {
    let mut open = fs::File::create(part).await?;
    open.write_all(file).await?;
    open.sync_all().await?;
    fs::rename(part, to).await?;
    match to.parent() {
        Some(folder) => fs::File::open(folder).await?.sync_all().await,
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
