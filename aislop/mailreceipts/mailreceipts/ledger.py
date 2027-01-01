"""The SQLite ledger: one row per message, and what became of it."""

import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path

OUTCOMES = {
    "pending": "scanned but not decided",
    "duplicate": "the same message is in the ledger already",
    "spam": "in Gmail's Spam, never filed",
    "not_receipt": "not a receipt",
    "uncertain": "waits for a verdict",
    "linked": "another message about the same order is filed instead",
    "needs_visit": "the receipt is only on the vendor's site",
    "needs_person": "locked, broken or unreadable",
    "in_papers": "papers had this receipt before",
    "ready": "to be filed",
    "filed": "in papers",
}
SCHEMA = f"""
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY, dump TEXT NOT NULL, path TEXT NOT NULL, member TEXT NOT NULL, size INTEGER NOT NULL,
  mtime INTEGER NOT NULL, counted INTEGER, stray INTEGER NOT NULL DEFAULT 0, scanned_to INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0, UNIQUE (path, member)
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, source INTEGER NOT NULL REFERENCES sources, offset INTEGER NOT NULL, length INTEGER NOT NULL,
  key TEXT NOT NULL, message_id TEXT NOT NULL, date TEXT NOT NULL, sender TEXT NOT NULL, address TEXT NOT NULL,
  subject TEXT NOT NULL, labels TEXT NOT NULL, files TEXT NOT NULL, excerpt TEXT NOT NULL, score INTEGER NOT NULL,
  found TEXT NOT NULL, outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ({",".join(f"'{o}'" for o in OUTCOMES)})),
  reason TEXT NOT NULL DEFAULT '', primary_id INTEGER REFERENCES messages, plan TEXT NOT NULL DEFAULT '{{}}',
  paper TEXT, UNIQUE (source, offset)
);
CREATE INDEX IF NOT EXISTS messages_key ON messages (key);
CREATE INDEX IF NOT EXISTS messages_outcome ON messages (outcome);
CREATE INDEX IF NOT EXISTS messages_primary ON messages (primary_id);
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY, sender TEXT NOT NULL, subject TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('receipt', 'not_receipt', 'needs_visit')), why TEXT NOT NULL,
  UNIQUE (sender, subject)
);
CREATE TABLE IF NOT EXISTS verdicts (
  key TEXT PRIMARY KEY, model TEXT NOT NULL, verdict TEXT NOT NULL, problem TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS checks (
  key TEXT PRIMARY KEY, model TEXT NOT NULL, verdict TEXT NOT NULL, problem TEXT NOT NULL,
  at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY, model TEXT NOT NULL, input INTEGER NOT NULL DEFAULT 0, output INTEGER NOT NULL DEFAULT 0,
  nanodollars INTEGER NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY, message INTEGER NOT NULL REFERENCES messages, part INTEGER NOT NULL, type TEXT NOT NULL,
  sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, amount TEXT NOT NULL, currency TEXT NOT NULL, number TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready', 'sending', 'filed')), upload TEXT, paper TEXT,
  UNIQUE (message, part)
);
CREATE TABLE IF NOT EXISTS papers (
  id TEXT PRIMARY KEY, sender TEXT NOT NULL, date TEXT NOT NULL, amount TEXT NOT NULL, number TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS samples (
  message INTEGER PRIMARY KEY REFERENCES messages, side TEXT NOT NULL, verdict TEXT, note TEXT NOT NULL DEFAULT ''
);
"""


def home() -> Path:
    path = Path(os.environ.get("MAILRECEIPTS_HOME", "~/.local/share/mailreceipts")).expanduser().resolve()
    if any((folder / ".git").exists() for folder in (path, *path.parents)):
        raise SystemExit("MAILRECEIPTS_HOME is inside a git repository. Choose a folder outside.")
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    path.chmod(0o700)
    return path


def connect() -> sqlite3.Connection:
    os.umask(0o077)
    db = sqlite3.connect(home() / "ledger.sqlite", timeout=60)
    db.row_factory = sqlite3.Row
    db.executescript("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;" + SCHEMA)
    return db


def reserve(model: str, nanodollars: int, limit: int) -> int:
    """Count the most a call can cost before it is sent, or refuse when that would pass the limit."""
    with closing(sqlite3.connect(home() / "ledger.sqlite", timeout=120)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT coalesce(sum(nanodollars), 0) FROM calls").fetchone()[0] + nanodollars > limit:
            raise SystemExit("The money for Claude is spent. Stopped.")
        return db.execute(
            "INSERT INTO calls (model, nanodollars) VALUES (?, ?)", (model, nanodollars)
        ).lastrowid


def charge(call: int, usage: tuple[str, int, int, int] | None) -> None:
    """Put the real cost of a call in place of the reserved one, or remove a call that cost nothing."""
    with closing(sqlite3.connect(home() / "ledger.sqlite", timeout=120)) as db, db:
        if usage is None:
            db.execute("DELETE FROM calls WHERE id = ?", (call,))
        else:
            db.execute(
                "UPDATE calls SET model = ?, input = ?, output = ?, nanodollars = ? WHERE id = ?",
                (*usage, call),
            )


def document_path(sha256: str, kind: str) -> Path:
    folder = home() / "documents" / sha256[:2]
    folder.mkdir(parents=True, exist_ok=True)
    return folder / f"{sha256}.{kind}"


def totals(db: sqlite3.Connection) -> dict:
    """Counts only, safe to report. Fails when a dump does not add up."""
    dumps = {}
    for row in db.execute(
        "SELECT dump, sum(counted) counted, sum(stray) stray, min(done) done, sum(size) bytes FROM sources GROUP BY dump"
    ):
        outcomes = dict(
            db.execute(
                "SELECT outcome, count(*) FROM messages JOIN sources s ON s.id = source WHERE dump = ? GROUP BY outcome",
                (row["dump"],),
            ).fetchall()
        )
        total = sum(outcomes.values())
        if row["done"] and row["counted"] is not None and total != row["counted"]:
            raise SystemExit(f"{row['dump']}: {total} messages in the ledger, {row['counted']} in the dump")
        dumps[row["dump"]] = {**dict(row), "in_ledger": total, "outcomes": outcomes}
    return {
        "dumps": dumps,
        "documents": {
            f"{kind} {state}": count
            for kind, state, count in db.execute(
                "SELECT type, state, count(*) FROM documents GROUP BY type, state"
            )
        },
        "dollars": round(
            db.execute("SELECT coalesce(sum(nanodollars), 0) FROM calls").fetchone()[0] / 1e9, 2
        ),
        "verdicts": {
            f"{model}{' invalid' if bad else ''}": count
            for model, bad, count in db.execute(
                "SELECT model, problem != '', count(*) FROM verdicts GROUP BY 1, 2"
            )
        },
    }


def dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
