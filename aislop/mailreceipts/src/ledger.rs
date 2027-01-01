//! The SQLite ledger: one row per message, and what became of it. The Python version wrote the same tables, so
//! either can go on where the other stopped.

use anyhow::{Result, bail, ensure};
use rusqlite::{Connection, Row, params};
use serde_json::{Map, Value, json};
use std::{
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
    time::Duration,
};

pub const OUTCOMES: &[(&str, &str)] = &[
    ("pending", "scanned but not decided"),
    ("duplicate", "the same message is in the ledger already"),
    ("spam", "in Gmail's Spam, never filed"),
    ("not_receipt", "not a receipt"),
    ("uncertain", "waits for a verdict"),
    ("linked", "another message about the same order is filed instead"),
    ("needs_visit", "the receipt is only on the vendor's site"),
    ("needs_person", "locked, broken or unreadable"),
    ("in_papers", "papers had this receipt before"),
    ("ready", "to be filed"),
    ("filed", "in papers"),
];

const FREE: u64 = 5 << 30;

/// `MAILRECEIPTS_HOME`, made private, and never inside a repository.
pub fn home() -> Result<PathBuf> {
    let path = match std::env::var_os("MAILRECEIPTS_HOME") {
        Some(path) => PathBuf::from(path),
        None => std::env::home_dir()
            .ok_or_else(|| anyhow::anyhow!("There is no home folder. Set MAILRECEIPTS_HOME."))?
            .join(".local/share/mailreceipts"),
    };
    let path = std::path::absolute(path)?;
    let mut real = path.as_path();
    while !real.exists() {
        real = real.parent().unwrap_or(Path::new("/"));
    }
    let real = real.canonicalize()?;
    ensure!(
        !real.ancestors().any(|folder| folder.join(".git").exists()),
        "MAILRECEIPTS_HOME is inside a git repository. Choose a folder outside."
    );
    private_folder(&path)?;
    Ok(path)
}

pub fn private_folder(path: &Path) -> Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    std::fs::DirBuilder::new().recursive(true).mode(0o700).create(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))?;
    Ok(())
}

pub fn private_file(path: &Path) -> Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    Ok(std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(path)?)
}

pub fn space() -> Result<()> {
    let disk = rustix::fs::statvfs(home()?)?;
    ensure!(
        disk.f_bavail * disk.f_frsize >= FREE,
        "Less than 5 GB is free. Stopped."
    );
    Ok(())
}

pub fn connect() -> Result<Connection> {
    connect_to(&home()?.join("ledger.sqlite"))
}

pub fn connect_to(path: &Path) -> Result<Connection> {
    if !path.exists() {
        private_file(path)?;
    }
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(60))?;
    let outcomes: Vec<String> = OUTCOMES.iter().map(|(name, _)| format!("'{name}'")).collect();
    db.execute_batch(&format!(
        "PRAGMA page_size = 16384; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA cache_size = -262144; {}",
        include_str!("schema.sql").replace("OUTCOMES", &outcomes.join(","))
    ))?;
    Ok(db)
}

pub fn document_path(sha256: &str, kind: &str) -> Result<PathBuf> {
    let folder = home()?.join("documents").join(&sha256[..2]);
    private_folder(&folder)?;
    Ok(folder.join(format!("{sha256}.{kind}")))
}

/// Counts only, safe to report. Fails when a dump does not add up.
pub fn totals(db: &Connection) -> Result<Value> {
    let mut dumps = Map::new();
    let mut query = db.prepare(
        "SELECT dump, sum(counted), sum(stray), min(done), sum(size) FROM sources GROUP BY dump ORDER BY dump",
    )?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, Option<i64>>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
        ))
    })?;
    for row in rows {
        let (dump, counted, stray, done, bytes) = row?;
        let outcomes = counts(
            db,
            "SELECT outcome, count(*) FROM messages JOIN sources s ON s.id = source WHERE dump = ? GROUP BY outcome",
            &[&dump],
        )?;
        let total: i64 = outcomes.values().filter_map(Value::as_i64).sum();
        if let Some(counted) = counted.filter(|&counted| done == 1 && counted != total) {
            bail!("{dump}: {total} messages in the ledger, {counted} in the dump");
        }
        let about = json!({"dump": dump, "counted": counted, "stray": stray, "done": done, "bytes": bytes,
            "in_ledger": total, "outcomes": outcomes});
        dumps.insert(dump, about);
    }
    let (calls, dollars): (i64, i64) =
        db.query_row("SELECT count(*), coalesce(sum(nanodollars), 0) FROM calls", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?;
    Ok(json!({
        "dumps": dumps,
        "documents": counts(db, "SELECT type || ' ' || state, count(*) FROM documents GROUP BY type, state", &[])?,
        "verdicts": counts(db, "SELECT model || iif(problem != '', ' invalid', ''), count(*) FROM verdicts GROUP BY 1", &[])?,
        "second_opinions": counts(db, "SELECT model || iif(problem != '', ' invalid', ''), count(*) FROM checks GROUP BY 1", &[])?,
        "api": {"calls": calls, "dollars": (dollars as f64 / 1e5).round() / 1e4},
    }))
}

fn counts(db: &Connection, query: &str, with: &[&dyn rusqlite::ToSql]) -> Result<Map<String, Value>> {
    let mut query = db.prepare(query)?;
    let rows = query.query_map(with, |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?.into())))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

/// One mbox of a dump.
#[derive(Clone, Debug)]
pub struct Source {
    pub id: i64,
    pub dump: String,
    pub path: PathBuf,
    pub member: String,
    pub size: u64,
    pub mtime: i64,
    pub counted: Option<u64>,
    pub scanned_to: u64,
    pub done: bool,
}

impl Source {
    const COLUMNS: &str = "id, dump, path, member, size, mtime, counted, scanned_to, done";

    fn read(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            dump: row.get(1)?,
            path: row.get::<_, String>(2)?.into(),
            member: row.get(3)?,
            size: row.get(4)?,
            mtime: row.get(5)?,
            counted: row.get(6)?,
            scanned_to: row.get(7)?,
            done: row.get(8)?,
        })
    }

    pub fn get(db: &Connection, id: i64) -> Result<Self> {
        let query = format!("SELECT {} FROM sources WHERE id = ?", Self::COLUMNS);
        Ok(db.query_row(&query, [id], Self::read)?)
    }

    /// The row of an mbox, made on first sight. A dump that changed since is another dump.
    pub fn note(db: &Connection, dump: &str, path: &Path, member: &str, size: u64, mtime: i64) -> Result<Self> {
        let name = path
            .to_str()
            .ok_or_else(|| anyhow::anyhow!("The path of the dump is not text"))?;
        db.execute(
            "INSERT OR IGNORE INTO sources (dump, path, member, size, mtime) VALUES (?, ?, ?, ?, ?)",
            params![dump, name, member, size, mtime],
        )?;
        let query = format!("SELECT {} FROM sources WHERE path = ? AND member = ?", Self::COLUMNS);
        let found = db.query_row(&query, [name, member], Self::read)?;
        ensure!(
            (found.size, found.mtime) == (size, mtime) && found.dump == dump,
            "A dump changed since it was first read. Start a new ledger for it."
        );
        Ok(found)
    }
}

/// What the calls to the API cost, shared by everybody who makes them.
pub struct Costs(Mutex<Connection>);

impl Costs {
    /// Another connection to the same ledger, for the threads that make the calls.
    pub fn of(db: &Connection) -> Result<Self> {
        let path = db.path().ok_or_else(|| anyhow::anyhow!("The ledger is not a file"))?;
        Ok(Self(Mutex::new(connect_to(Path::new(path))?)))
    }

    fn db(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn nanodollars(&self) -> Result<u64> {
        Ok(self
            .db()
            .query_row("SELECT coalesce(sum(nanodollars), 0) FROM calls", [], |row| row.get(0))?)
    }

    /// Note the most a call can cost before it is sent, so that a lost answer is not forgotten.
    pub fn reserve(&self, model: &str, nanodollars: u64) -> Result<i64> {
        let db = self.db();
        db.execute(
            "INSERT INTO calls (model, nanodollars) VALUES (?, ?)",
            params![model, nanodollars],
        )?;
        Ok(db.last_insert_rowid())
    }

    /// The real cost in place of the reserved one.
    pub fn charge(&self, call: i64, model: &str, cost: Cost) -> Result<()> {
        self.db().execute(
            "UPDATE calls SET model = ?, input = ?, output = ?, nanodollars = ? WHERE id = ?",
            params![model, cost.input, cost.output, cost.nanodollars, call],
        )?;
        Ok(())
    }

    /// The call was turned away and cost nothing.
    pub fn release(&self, call: i64) -> Result<()> {
        self.db().execute("DELETE FROM calls WHERE id = ?", [call])?;
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Cost {
    pub input: u64,
    pub output: u64,
    pub nanodollars: u64,
}
