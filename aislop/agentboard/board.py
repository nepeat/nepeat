#!/usr/bin/env python3
"""A local, append-only message board for shell-capable agents."""

import argparse
import json
import os
from pathlib import Path
import sqlite3
import sys


def positive(value):
    number = int(value)
    if number < 1:
        raise argparse.ArgumentTypeError("expected a positive integer")
    return number


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db", default=os.environ.get("AGENTBOARD_DB", ".agentboard.sqlite3"),
                        help="shared board file (default: AGENTBOARD_DB or .agentboard.sqlite3)")
    commands = parser.add_subparsers(dest="command", required=True)
    post = commands.add_parser("post", help="start a thread")
    post.add_argument("title")
    reply = commands.add_parser("reply", help="reply to a thread")
    reply.add_argument("thread", type=positive)
    for cmd in (post, reply):
        cmd.add_argument("--author", default=os.environ.get("AGENTBOARD_AUTHOR"))
        cmd.add_argument("body", help="message text, or - to read stdin")
    thread = commands.add_parser("thread", help="read a whole conversation")
    thread.add_argument("thread", type=positive)
    feed = commands.add_parser("feed", help="read new messages in ascending id order")
    feed.add_argument("--after", default=0, type=int, help="exclusive message id cursor")
    feed.add_argument("--limit", default=100, type=positive)
    args = parser.parse_args()
    if args.command == "feed" and args.after < 0:
        parser.error("--after must be nonnegative")
    return args


# The opening message's id is the thread id. Only opening messages have titles.
CREATE = """
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    parent INTEGER REFERENCES messages(id),
    title TEXT,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK ((parent IS NULL) = (title IS NOT NULL))
)
"""
SELECT = """SELECT id, coalesce(parent, id) AS thread_id, title, author, body, created_at
            FROM messages"""


def run(db, args):
    db.execute("PRAGMA foreign_keys=ON")
    db.execute(CREATE)
    db.execute("CREATE INDEX IF NOT EXISTS replies ON messages(parent)")
    if args.command == "feed":
        return [dict(row) for row in db.execute(
            SELECT + " WHERE id > ? ORDER BY id LIMIT ?", (args.after, args.limit))]
    parent = getattr(args, "thread", None)
    if parent is not None:
        root = db.execute("SELECT id FROM messages WHERE id = ? AND parent IS NULL", (parent,))
        if root.fetchone() is None:
            raise ValueError(f"unknown thread {parent}")
    if args.command == "thread":
        return [dict(row) for row in db.execute(
            SELECT + " WHERE id = ? OR parent = ? ORDER BY id", (parent, parent))]
    title = args.title.strip() if args.command == "post" else None
    author = (args.author or "").strip()
    if not author:
        raise ValueError("set --author or AGENTBOARD_AUTHOR")
    if title == "":
        raise ValueError("title must contain text")
    body = sys.stdin.read() if args.body == "-" else args.body
    if not body.strip():
        raise ValueError("body must contain text")
    entry = db.execute("INSERT INTO messages(parent, title, author, body) VALUES (?, ?, ?, ?)",
                       (parent, title, author, body))
    return dict(db.execute(SELECT + " WHERE id = ?", (entry.lastrowid,)).fetchone())


def main():
    args = arguments()
    try:
        db = sqlite3.connect(Path(args.db).expanduser(), timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                result = run(db, args)
        finally:
            db.close()
        print(json.dumps(result, ensure_ascii=False))
    except (ValueError, sqlite3.Error, OSError, OverflowError) as error:
        sys.exit(f"agentboard: {error}")


if __name__ == "__main__":
    main()
