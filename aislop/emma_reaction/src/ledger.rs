//! What an instance has posted, one JSON line per step (EMMA_DELIVERED). The listener and
//! backfills append to the same file, so neither repeats the other, across restarts.
use anyhow::{Context, Result, bail};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    env,
    fs::{File, OpenOptions, TryLockError},
    io::{ErrorKind, Write},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    /// Being clipped or sent. Left behind when the outcome of the upload is unknown.
    Posting,
    Delivered,
    /// Not in the channel.
    Failed,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    at: String,
    camera: String,
    event: String,
    state: State,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

pub struct Ledger {
    path: PathBuf,
}

impl Ledger {
    pub fn new(path: PathBuf) -> Ledger {
        Ledger { path }
    }

    pub fn from_env() -> Option<Ledger> {
        env::var_os("EMMA_DELIVERED")
            .filter(|p| !p.is_empty())
            .map(|p| Ledger::new(p.into()))
    }

    fn open(&self) -> Result<File> {
        OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .open(&self.path)
            .with_context(|| format!("cannot open {}", self.path.display()))
    }

    /// Keeps a second backfill out for as long as the file is held.
    pub fn lock(&self) -> Result<File> {
        let file = self.open()?;
        match file.try_lock() {
            Ok(()) => Ok(file),
            Err(TryLockError::WouldBlock) => bail!("another backfill is running"),
            Err(TryLockError::Error(e)) => Err(e).context("cannot lock the delivery record"),
        }
    }

    pub fn record(
        &self,
        camera: &str,
        event: &str,
        state: State,
        message: Option<&str>,
    ) -> Result<()> {
        let mut line = serde_json::to_vec(&Entry {
            at: Utc::now().to_rfc3339(),
            camera: camera.into(),
            event: event.into(),
            state,
            message: message.map(str::to_owned),
        })?;
        line.push(b'\n');
        self.open()?
            .write_all(&line)
            .with_context(|| format!("cannot write {}", self.path.display()))
    }

    /// The state of every recorded (camera, event). A delivery is final.
    pub fn states(&self) -> Result<HashMap<(String, String), State>> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(HashMap::new()),
            Err(e) => {
                return Err(e).with_context(|| format!("cannot read {}", self.path.display()));
            }
        };
        let mut states = HashMap::new();
        for (i, line) in text.lines().enumerate() {
            let e: Entry = serde_json::from_str(line)
                .with_context(|| format!("{} line {}", self.path.display(), i + 1))?;
            let state = states.entry((e.camera, e.event)).or_insert(e.state);
            if *state != State::Delivered {
                *state = e.state;
            }
        }
        Ok(states)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deliveries_are_final_and_failures_are_not() {
        let tmp = tempfile::tempdir().unwrap();
        let ledger = Ledger::new(tmp.path().join("delivered.jsonl"));
        assert!(ledger.states().unwrap().is_empty());
        let record = |event, state| ledger.record("cam", event, state, None).unwrap();
        record("a", State::Posting);
        record("a", State::Delivered);
        record("a", State::Posting);
        record("b", State::Posting);
        record("b", State::Failed);
        record("c", State::Failed);
        record("c", State::Posting);
        let states = ledger.states().unwrap();
        let state = |event: &str| states[&("cam".to_owned(), event.to_owned())];
        assert_eq!(state("a"), State::Delivered);
        assert_eq!(state("b"), State::Failed);
        assert_eq!(state("c"), State::Posting);
        assert_eq!(states.len(), 3);
    }

    #[test]
    fn one_backfill_at_a_time_and_no_guessing() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("delivered.jsonl");
        let ledger = Ledger::new(path.clone());
        let held = ledger.lock().unwrap();
        assert!(ledger.lock().is_err());
        ledger
            .record("cam", "a", State::Delivered, Some("1"))
            .unwrap();
        drop(held);
        assert!(ledger.lock().is_ok());
        std::fs::write(&path, "{\"camera\":").unwrap();
        assert!(ledger.states().is_err());
    }
}
