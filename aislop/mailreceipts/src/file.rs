//! From receipts that are ready to papers: write the files, send them one by one, and note what became of them.

use crate::{
    decide::match_papers,
    dumps::Copy,
    judge::{Document, Verdict},
    ledger::{self, Source, document_path, home},
    mail::{self, hash},
    order::in_order,
    pdf, print, process, say,
};
use anyhow::{Context, Result, bail, ensure};
use chrono::{DateTime, Datelike, Utc};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
    process::Command,
    sync::LazyLock,
    time::Duration,
};

/// Work on the bytes of some messages on many cores, in the order of their dumps.
pub fn fetch<R: Send>(
    db: &Connection,
    threads: usize,
    which: &str,
    work: impl Fn(i64, &str, &[u8]) -> R + Sync,
    mut sink: impl FnMut(i64, R) -> Result<()>,
) -> Result<()> {
    let wanted: Vec<(i64, i64, u64, u64, String)> = db
        .prepare(&format!(
            "SELECT source, id, offset, length, plan FROM messages WHERE {which} ORDER BY source, offset"
        ))?
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for messages in wanted.chunk_by(|a, b| a.0 == b.0) {
        let source = Source::get(db, messages[0].0)?;
        let paths: &[PathBuf] = std::slice::from_ref(&source.path);
        // Also finds out whether the dump changed since it was read.
        let copies = crate::dumps::copies(db, &source.dump, paths, threads, say)?;
        let copy: &Copy = &copies
            .iter()
            .find(|(one, _)| one.id == source.id)
            .context("An mbox is gone")?
            .1;
        let groups = messages.chunk_by(|a, b| copy.group_of(a.2) == copy.group_of(b.2));
        let single = groups.flat_map(|group| group.chunks(8)).map(Ok);
        in_order(
            threads,
            single,
            |messages| -> Result<Vec<(i64, R)>> {
                let Some(index) = copy.group_of(messages[0].2) else {
                    return Ok(Vec::new());
                };
                let group = &copy.index.groups[index];
                let data = copy.read(group)?;
                messages
                    .iter()
                    .map(|(_, id, offset, length, plan)| {
                        let at = (offset - group.offset) as usize;
                        let data = data
                            .get(at..at + *length as usize)
                            .context("An index does not fit the ledger")?;
                        Ok((*id, work(*id, plan, data)))
                    })
                    .collect()
            },
            |made| made?.into_iter().try_for_each(|(id, made)| sink(id, made)),
        )?;
    }
    Ok(())
}

/// Write the file of every receipt that is ready: the attachment as it came, or the message as a PDF.
pub fn prepare(db: &Connection, threads: usize) -> Result<()> {
    let which = "outcome = 'ready' AND id NOT IN (SELECT message FROM documents)";
    let count: i64 = db.query_row(&format!("SELECT count(*) FROM messages WHERE {which}"), [], |row| {
        row.get(0)
    })?;
    say(&format!("{count} receipts to prepare"));
    if count > 0 {
        print::chrome()?;
    }
    let mut done = 0;
    fetch(
        db,
        threads,
        which,
        |_, plan, data| produce(plan, data),
        |id, made| {
            keep(db, id, made?)?;
            done += 1;
            if done % 100 == 0 {
                ledger::space()?;
                say(&format!("{done} of {count} prepared"));
            }
            Ok(())
        },
    )?;
    match_papers(db)
}

type Made = (Verdict, std::result::Result<Vec<(Document, Vec<u8>)>, &'static str>);

fn produce(plan: &str, data: &[u8]) -> Result<Made> {
    let plan: Verdict = serde_json::from_str(plan)?;
    let mail = mail::parse(data);
    let mut made = Vec::new();
    for document in plan.documents.clone() {
        if document.part >= 0 {
            let file = mail.attachments.iter().find(|one| one.part == document.part);
            made.push((document, file.context("An attachment is gone")?.data.clone()));
            continue;
        }
        let Ok(content) = print::print(&mail) else {
            return Ok((plan, Err("printing: the message could not be printed")));
        };
        let shown: String = pdf::text(&content)
            .unwrap_or_default()
            .chars()
            .filter(char::is_ascii_digit)
            .collect();
        let whole = |amount: &str| amount.split('.').next().unwrap_or("").to_owned();
        let sums = std::iter::once(&plan.amount).chain(plan.also.iter().map(|order| &order.amount));
        if shown.is_empty() && !plan.amount.is_empty() || sums.into_iter().any(|sum| !shown.contains(&whole(sum))) {
            return Ok((plan, Err("printing: the total is missing from the printed page")));
        }
        let kind = "pdf".into();
        made.push((Document { kind, ..document }, content));
    }
    Ok((plan, Ok(made)))
}

fn keep(db: &Connection, id: i64, (plan, made): Made) -> Result<()> {
    let made = match made {
        Ok(made) => made,
        Err(problem) => {
            db.execute(
                "UPDATE messages SET outcome = 'needs_person', reason = ? WHERE id = ?",
                params![problem, id],
            )?;
            return Ok(());
        }
    };
    let change = db.unchecked_transaction()?;
    for (document, content) in made {
        let sha256 = hash(&content);
        let path = document_path(&sha256, &document.kind)?;
        let part = path.with_extension("part");
        std::io::Write::write_all(&mut ledger::private_file(&part)?, &content)?;
        std::fs::rename(&part, &path)?;
        let or = |own: &str, all: &str| if own.is_empty() { all.to_owned() } else { own.to_owned() };
        change.execute(
            "INSERT INTO documents (message, part, type, sha256, bytes, amount, currency, number) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                id,
                document.part,
                document.kind,
                sha256,
                content.len(),
                or(&document.amount, &plan.amount),
                or(&document.currency, &plan.currency),
                or(&document.number, &plan.number)
            ],
        )?;
    }
    change.commit()?;
    Ok(())
}

/// Remember what papers holds, from the answers of its list tool.
pub fn papers(db: &Connection, listed: &[Value]) -> Result<()> {
    let change = db.unchecked_transaction()?;
    for paper in listed {
        let text = |name: &str| match &paper[name] {
            Value::String(text) => text.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        change.execute(
            "INSERT OR REPLACE INTO papers VALUES (?, ?, ?, ?, ?)",
            params![text("id"), text("sender"), text("date"), text("amount"), text("number")],
        )?;
    }
    change.commit()?;
    match_papers(db)
}

/// The next files to send. A pilot takes as many vendors and kinds of file as it can.
pub fn following(db: &Connection, most: usize, varied: bool) -> Result<Value> {
    struct Next {
        id: i64,
        kind: String,
        bytes: i64,
        printed: bool,
        plan: Verdict,
    }
    let mut query = db.prepare(
        "SELECT d.id, d.type, d.bytes, d.part, plan FROM documents d JOIN messages m ON m.id = message \
         WHERE d.state = 'ready' ORDER BY m.date DESC, d.id",
    )?;
    let rows = query.query_map([], |row| {
        Ok((
            row.get(0)?,
            row.get(1)?,
            row.get(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;
    let mut rows = rows
        .map(|row| {
            let (id, kind, bytes, part, plan) = row?;
            let plan = serde_json::from_str(&plan)?;
            Ok(Next {
                id,
                kind,
                bytes,
                printed: part < 0,
                plan,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    if varied {
        rows.sort_by_cached_key(|row| hash(format!("pilot {}", row.id).as_bytes()));
        let mut kinds: BTreeMap<(String, bool, bool), Vec<Next>> = BTreeMap::new();
        let mut seen = HashSet::new();
        for row in rows {
            if seen.insert(row.plan.domain.clone()) {
                kinds
                    .entry((row.kind.clone(), row.printed, row.plan.refund))
                    .or_default()
                    .push(row);
            }
        }
        rows = Vec::new();
        while kinds.values().any(|group| !group.is_empty()) {
            rows.extend(kinds.values_mut().filter_map(Vec::pop));
        }
    }
    let next = rows.iter().take(most);
    Ok(next
        .map(|row| json!({"document": row.id, "type": row.kind, "bytes": row.bytes}))
        .collect())
}

/// Send one file to papers, with the address and the single-use header it gave for it, each on a line. This is noted before
/// the file leaves, so that a lost answer can be looked up.
pub fn send(db: &Connection, document: i64, upload: &str, ticket: &str) -> Result<()> {
    static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^https://[\w.-]+(:\d+)?/[\w./?=&%~-]+$").unwrap());
    static HEADER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^Authorization: Bearer [A-Za-z0-9_.~+/=-]+$").unwrap());
    let (address, header) = ticket.trim().split_once('\n').unwrap_or((ticket.trim(), ""));
    ensure!(ADDRESS.is_match(address), "This is not an upload address");
    ensure!(
        header.is_empty() || HEADER.is_match(header),
        "This is not the header of an upload"
    );
    let found: Option<(String, String, String)> = db
        .query_row(
            "SELECT sha256, type, date FROM documents d JOIN messages m ON m.id = message \
             WHERE d.id = ? AND state = 'ready'",
            [document],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let (sha256, kind, date) = found.context("This document is not waiting to be sent")?;
    let path = document_path(&sha256, &kind)?;
    ensure!(
        hash(&std::fs::read(&path)?) == sha256,
        "The file changed since it was prepared"
    );
    db.execute(
        "UPDATE documents SET state = 'sending', upload = ? WHERE id = ? AND state = 'ready'",
        params![upload, document],
    )?;
    // The ticket goes through standard input, where no other user of the machine can read it.
    let mut settings = format!("url = \"{address}\"\n");
    if !header.is_empty() {
        settings += &format!("header = \"{header}\"\n");
    }
    let mut curl = Command::new("curl");
    curl.args(["--fail-with-body", "--silent", "--max-time", "300", "-F"])
        .arg(format!("file=@{};filename=receipt.{kind}", path.display()))
        .args(["-K", "-"]);
    // Papers refuses a day that is still to come, and a wrong clock is no reason to leave a receipt out.
    if DateTime::parse_from_rfc3339(&date).is_ok_and(|sent| sent <= Utc::now() && sent.year() > 1971) {
        curl.arg("--form-string").arg(format!("emailed={date}"));
    }
    let done = process::run(&mut curl, settings.as_bytes(), Duration::from_secs(320))?;
    match done.code {
        Some(0) => Ok(()),
        code => bail!(
            "curl ended with {}. Ask papers about the upload before sending again.",
            code.unwrap_or(-1)
        ),
    }
}

/// Note the paper of an upload, or that nothing arrived.
pub fn settle(db: &Connection, document: i64, paper: Option<&str>) -> Result<()> {
    let Some(paper) = paper else {
        db.execute(
            "UPDATE documents SET state = 'ready', upload = NULL WHERE id = ? AND state = 'sending'",
            [document],
        )?;
        return Ok(());
    };
    let change = db.unchecked_transaction()?;
    change.execute(
        "UPDATE documents SET state = 'filed', paper = ? WHERE id = ?",
        params![paper, document],
    )?;
    change.execute(
        "UPDATE messages SET outcome = 'filed', \
         paper = (SELECT group_concat(paper) FROM documents WHERE message = messages.id) \
         WHERE id = (SELECT message FROM documents WHERE id = ?) \
         AND NOT EXISTS (SELECT 1 FROM documents WHERE message = messages.id AND state != 'filed')",
        [document],
    )?;
    change.commit()?;
    Ok(())
}

/// What the emails of sent files say, to compare with papers.
pub fn filed(db: &Connection) -> Result<Value> {
    let mut query = db.prepare(
        "SELECT d.id, d.paper, d.upload, d.state, d.type, d.part, d.currency || d.amount, d.number, m.date, m.plan \
         FROM documents d JOIN messages m ON m.id = message WHERE d.state != 'ready' ORDER BY d.id",
    )?;
    let mut rows = query.query([])?;
    let mut all = Vec::new();
    while let Some(row) = rows.next()? {
        let plan: Verdict = serde_json::from_str(row.get_ref(9)?.as_str()?)?;
        let mut one = json!({
            "document": row.get::<_, i64>(0)?, "paper": row.get::<_, Option<String>>(1)?,
            "upload": row.get::<_, Option<String>>(2)?, "state": row.get::<_, String>(3)?,
            "type": row.get::<_, String>(4)?, "printed": row.get::<_, i64>(5)? < 0, "vendor": plan.vendor,
            "date": row.get::<_, String>(8)?, "amount": row.get::<_, String>(6)?, "number": row.get::<_, String>(7)?,
        });
        if !plan.also.is_empty() {
            one["also"] = serde_json::to_value(plan.also)?;
        }
        all.push(one);
    }
    Ok(all.into())
}

/// The follow-up lists, as CSV files beside the ledger.
pub fn lists(db: &Connection) -> Result<Value> {
    let mut counts = json!({});
    for name in ["needs_visit", "needs_person", "in_papers"] {
        let file = ledger::private_file(&home()?.join(format!("{name}.csv")))?;
        let mut out = csv::WriterBuilder::new()
            .terminator(csv::Terminator::CRLF)
            .from_writer(file);
        out.write_record([
            "vendor",
            "date",
            "order number",
            "amount",
            "reason",
            "link",
            "subject",
            "paper",
            "dump",
            "message",
        ])?;
        let mut query = db.prepare(
            "SELECT plan, substr(date, 1, 10), reason, subject, coalesce(paper, ''), dump, message_id FROM messages m \
             JOIN sources s ON s.id = source WHERE outcome = ? ORDER BY date",
        )?;
        let mut rows = query.query([name])?;
        let mut count = 0;
        while let Some(row) = rows.next()? {
            let plan: Verdict = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
            let text = |index: usize| row.get::<_, String>(index);
            let amount = format!("{} {}", plan.currency, plan.amount).trim().to_owned();
            let cells = [
                plan.vendor,
                text(1)?,
                plan.number,
                amount,
                text(2)?,
                plan.visit,
                text(3)?,
                text(4)?,
                text(5)?,
                text(6)?,
            ];
            // A spreadsheet would run a cell that starts like a formula.
            out.write_record(cells.map(|cell| {
                if cell.starts_with(['=', '+', '-', '@', '\t']) {
                    format!("'{cell}")
                } else {
                    cell
                }
            }))?;
            count += 1;
        }
        out.flush()?;
        counts[name] = count.into();
    }
    Ok(counts)
}
