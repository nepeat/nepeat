//! One recorder per configured MAC. Legacy listeners accept alarms without a device.
use anyhow::{Context, Result, ensure};
use live_emma_reaction::protect;
use std::{
    collections::BTreeMap,
    env,
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) enum Feeds {
    Single(PathBuf),
    Pool(BTreeMap<String, PathBuf>),
}

impl Feeds {
    pub fn open(scratch: &Path) -> Result<Self> {
        let buffer = env::var_os("EMMA_BUFFER").map(PathBuf::from);
        let Some(list) = env::var_os("EMMA_CAMERA_MACS") else {
            if let Some(dir) = buffer {
                return Ok(Self::Single(dir));
            }
            record(protect::mac()?, scratch.to_owned());
            return Ok(Self::Single(scratch.to_owned()));
        };

        let list = list.to_str().context("invalid text in EMMA_CAMERA_MACS")?;
        let dirs = pool_dirs(list, buffer.as_deref().unwrap_or(scratch))?;
        if buffer.is_none() {
            for (mac, dir) in &dirs {
                std::fs::create_dir(dir)?;
                record(mac.clone(), dir.clone());
            }
        }
        Ok(Self::Pool(dirs))
    }

    pub fn source(&self, device: Option<&str>) -> Option<(&str, &Path)> {
        match self {
            Self::Single(dir) => Some(("default", dir)),
            Self::Pool(dirs) => {
                let mac = protect::normalise_mac(device?.trim());
                dirs.get_key_value(&mac)
                    .map(|(mac, dir)| (mac.as_str(), dir.as_path()))
            }
        }
    }

    pub fn warmup_buffer(&self) -> &Path {
        match self {
            Self::Single(dir) => dir,
            Self::Pool(dirs) => dirs.values().next().expect("nonempty camera pool"),
        }
    }
}

fn pool_dirs(list: &str, root: &Path) -> Result<BTreeMap<String, PathBuf>> {
    let mut dirs = BTreeMap::new();
    for entry in list.split(',') {
        let mac = protect::checked_mac(entry).context("invalid entry in EMMA_CAMERA_MACS")?;
        let path = root.join(&mac);
        ensure!(
            dirs.insert(mac, path).is_none(),
            "duplicate MAC in EMMA_CAMERA_MACS"
        );
    }
    Ok(dirs)
}

fn record(mac: String, dir: PathBuf) {
    tokio::spawn(async move {
        loop {
            if let Err(e) = protect::record(&mac, &dir).await {
                eprintln!("recorder {mac}: {e}");
            }
            // Discard timestamps from this stream before reconnecting.
            let _ = tokio::fs::remove_file(dir.join("live.m3u8")).await;
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pool_requires_unique_valid_macs() {
        let root = Path::new("/buffer");
        for bad in [
            "",
            "xyz",
            "aabbccddeeff,",
            "aa:bb:cc:dd:ee:ff, AA-BB-CC-DD-EE-FF",
        ] {
            assert!(pool_dirs(bad, root).is_err(), "{bad}");
        }
        let feeds = Feeds::Pool(pool_dirs("aabbccddeeff, 00-00-00-00-00-01", root).unwrap());
        assert_eq!(
            feeds.source(Some("aa:bb:cc:dd:ee:ff")).unwrap().1,
            root.join("AABBCCDDEEFF")
        );
        assert!(feeds.source(None).is_none());
        assert!(feeds.source(Some("000000000002")).is_none());
    }
}
