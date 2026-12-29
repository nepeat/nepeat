//! Where the original files are kept. Each is there once, under the SHA-256 of what is in it, and is never changed.

use crate::setting;
use anyhow::{Context, Result, ensure};
use axum::body::Bytes;
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::fs;

#[async_trait::async_trait]
pub trait Files: Send + Sync {
    /// Nothing when there is no such file. An error means that the store is off.
    async fn original(&self, sha256: &str) -> Result<Option<Bytes>>;
    /// Keeps a file and returns its SHA-256. The same file again changes nothing, unless the one that is there is damaged.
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
}
