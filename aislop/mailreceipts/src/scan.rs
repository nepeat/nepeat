//! Read every message of a dump into the ledger.

use crate::{
    dumps::{self, LARGEST},
    judge::{self, ACCEPT, Verdict},
    ledger,
    mail::{self, hash},
    order::in_order,
    say,
};
use anyhow::Result;
use rusqlite::{Connection, params};
use std::{path::PathBuf, time::Instant};

/// Characters kept from the start and the end of a message.
const KEPT: (usize, usize) = (4000, 2000);

pub fn trim(text: &str, head: usize, tail: usize) -> String {
    let count = text.chars().count();
    if count <= head + tail {
        return text.into();
    }
    let at = |n: usize| text.char_indices().nth(n).map_or(text.len(), |(at, _)| at);
    format!("{}\n[...]\n{}", &text[..at(head)], &text[at(count - tail)..])
}

struct Row {
    offset: u64,
    length: u64,
    key: String,
    message_id: String,
    date: String,
    sender: String,
    address: String,
    subject: String,
    labels: String,
    files: String,
    excerpt: String,
    found: Verdict,
}

fn unreadable(offset: u64, length: u64, data: Option<&[u8]>, problem: &str) -> Row {
    let key = match data {
        Some(data) => hash(data),
        None => hash(format!("{offset}:{length}").as_bytes()),
    };
    Row {
        offset,
        length,
        key: format!("content:{key}"),
        message_id: String::new(),
        date: String::new(),
        sender: String::new(),
        address: String::new(),
        subject: String::new(),
        labels: "[]".into(),
        files: String::new(),
        excerpt: String::new(),
        found: Verdict {
            score: ACCEPT,
            problem: problem.into(),
            ..Verdict::default()
        },
    }
}

fn analyse(offset: u64, length: u64, data: &[u8]) -> Row {
    if data.len() > LARGEST {
        return unreadable(offset, length, None, "the message is too large");
    }
    std::panic::catch_unwind(|| {
        let mail = mail::parse(data);
        let files = judge::read_files(&mail);
        let found = judge::judge(&mail, &files);
        let mut text = mail.text().to_owned();
        for file in files.iter().flatten().flatten().filter(|text| !text.is_empty()).take(3) {
            text += "\n[Attached PDF]\n";
            text.extend(file.chars().take(2500));
        }
        let names: Vec<&str> = mail
            .attachments
            .iter()
            .filter(|item| !item.inline)
            .map(|item| {
                if item.name.is_empty() {
                    item.kind.as_str()
                } else {
                    &item.name
                }
            })
            .collect();
        Row {
            offset,
            length,
            excerpt: trim(&text, KEPT.0, KEPT.1),
            labels: serde_json::to_string(&mail.labels).unwrap_or_default(),
            files: names.join(", ").chars().take(500).collect(),
            key: mail.key,
            message_id: mail.message_id,
            date: mail.date,
            sender: mail.sender,
            address: mail.address,
            subject: mail.subject,
            found,
        }
    })
    .unwrap_or_else(|_| unreadable(offset, length, Some(data), "the message could not be read"))
}

const FIXED: &str =
    "(SELECT message FROM documents WHERE state != 'ready' UNION SELECT id FROM messages WHERE outcome = 'filed')";

/// Look at a dump again with other rules. What was sent to papers keeps its row, and verdicts stay.
pub fn again(db: &Connection, dump: &str) -> Result<()> {
    let mine = "(SELECT m.id FROM messages m JOIN sources s ON s.id = source WHERE dump = ?)";
    let change = db.unchecked_transaction()?;
    for table in ["documents", "samples"] {
        change.execute(
            &format!("DELETE FROM {table} WHERE message IN {mine} AND message NOT IN {FIXED}"),
            [dump],
        )?;
    }
    change.execute("UPDATE sources SET scanned_to = 0, done = 0 WHERE dump = ?", [dump])?;
    change.commit()?;
    Ok(())
}

pub fn count(db: &Connection, dump: &str, paths: &[PathBuf], threads: usize) -> Result<()> {
    dumps::copies(db, dump, paths, threads, say).map(|_| ())
}

pub fn scan(db: &Connection, dump: &str, paths: &[PathBuf], threads: usize) -> Result<()> {
    db.execute_batch("PRAGMA synchronous = NORMAL")?;
    for (source, copy) in dumps::copies(db, dump, paths, threads, say)? {
        if source.done {
            continue;
        }
        let begun = Instant::now();
        let groups = copy
            .index
            .groups
            .iter()
            .filter(|group| group.offset + group.length > source.scanned_to)
            .map(Ok);
        let packed = |offset| copy.group_of(offset).is_some();
        // Messages that were too large to keep have no group, and come first.
        let mut lost: Vec<Row> = copy
            .index
            .messages
            .iter()
            .filter(|(offset, _)| *offset >= source.scanned_to && !packed(*offset))
            .map(|&(offset, length)| unreadable(offset, length, None, "the message is too large"))
            .collect();
        let (mut seen, mut told, mut last) = (0, 0, source.scanned_to);
        let store = |rows: &[Row], to: u64| -> Result<()> {
            let change = db.unchecked_transaction()?;
            let mut insert = change.prepare_cached(&format!(
                "INSERT INTO messages (source, offset, length, key, message_id, date, sender, address, subject, labels, \
                 files, excerpt, score, found) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) \
                 ON CONFLICT (source, offset) DO UPDATE SET length = excluded.length, key = excluded.key, \
                 message_id = excluded.message_id, date = excluded.date, sender = excluded.sender, \
                 address = excluded.address, subject = excluded.subject, labels = excluded.labels, \
                 files = excluded.files, excerpt = excluded.excerpt, score = excluded.score, found = excluded.found, \
                 outcome = 'pending', reason = '', primary_id = NULL, plan = '{{}}', paper = NULL \
                 WHERE id NOT IN {FIXED}"
            ))?;
            // A receipt that is filed stays as it is, but later messages must still find it by what is known now.
            let mut known = change.prepare_cached("UPDATE messages SET found = ? WHERE source = ? AND offset = ?")?;
            for row in rows {
                let found = serde_json::to_string(&row.found)?;
                let stored = insert.execute(params![
                    source.id,
                    row.offset,
                    row.length,
                    row.key,
                    row.message_id,
                    row.date,
                    row.sender,
                    row.address,
                    row.subject,
                    row.labels,
                    row.files,
                    row.excerpt,
                    row.found.score,
                    found,
                ])?;
                if stored == 0 {
                    known.execute(params![found, source.id, row.offset])?;
                }
            }
            drop((insert, known));
            change.execute("UPDATE sources SET scanned_to = ? WHERE id = ?", params![to, source.id])?;
            change.commit()?;
            Ok(())
        };
        if !lost.is_empty() {
            store(&std::mem::take(&mut lost), source.scanned_to)?;
        }
        in_order(
            threads,
            groups,
            |group| -> Result<(u64, Vec<Row>)> {
                let data = copy.read(group)?;
                let rows = copy
                    .messages(group, &data)
                    .filter(|(offset, ..)| *offset >= source.scanned_to)
                    .map(|(offset, length, data)| analyse(offset, length, data))
                    .collect();
                Ok((group.offset + group.length, rows))
            },
            |rows| {
                let (to, rows) = rows?;
                if told == 0 || seen - told >= 10_000 {
                    ledger::space()?;
                    told = seen.max(1);
                    say(&format!(
                        "{dump}: {seen} messages, {}%",
                        100 * last / source.size.max(1)
                    ));
                }
                store(&rows, to)?;
                (seen, last) = (seen + rows.len(), to);
                Ok(())
            },
        )?;
        db.execute("UPDATE sources SET done = 1 WHERE id = ?", [source.id])?;
        let seconds = begun.elapsed().as_secs_f64();
        say(&format!(
            "{dump}: {seen} messages in {seconds:.1} s, {:.0} messages and {:.0} MB a second",
            seen as f64 / seconds,
            (source.size - source.scanned_to) as f64 / 1e6 / seconds
        ));
    }
    Ok(())
}
