use super::{
    marks::{self, Mark},
    text,
};
use crate::{
    files::{self, Files},
    reader, setting,
    wire::Read,
};
use anyhow::{Context, Result, ensure};
use page_reader::{Page, Quad, Source};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgConnection, PgPool, types::Json};
use std::time::Duration;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Action {
    Preview,
    Apply,
    Undo,
}

pub(super) fn selection(args: &[&str]) -> Result<(Vec<i64>, Action)> {
    let (args, action) = match args {
        [papers @ .., "--apply"] => (papers, Action::Apply),
        [papers @ .., "--undo"] => (papers, Action::Undo),
        _ => (args, Action::Preview),
    };
    let mut ids = args.iter().map(|id| id.parse::<i64>()).collect::<Result<Vec<_>, _>>()?;
    ids.sort_unstable();
    ensure!(
        !ids.is_empty() && ids[0] > 0 && ids.windows(2).all(|w| w[0] != w[1]),
        "Choose distinct positive paper IDs"
    );
    Ok((ids, action))
}

pub(crate) async fn run(args: &[&str]) -> Result<()> {
    let (ids, action) = selection(args)?;
    let pool = PgPool::connect(&setting("DATABASE_URL")?).await?;
    let reader = if action == Action::Undo {
        None
    } else {
        Some((files::open(pool.clone())?, super::upgraded_reader().await?))
    };
    change(
        &pool,
        &ids,
        action,
        reader.as_ref().map(|(files, url)| (files.as_ref(), url.as_str())),
    )
    .await
}

#[derive(FromRow, PartialEq)]
struct Scan {
    id: i64,
    revision: String,
    paper_id: i64,
    sha256: String,
    reading: i64,
    version: String,
    total: i32,
    tagging: i64,
}

async fn current(db: &mut PgConnection, id: i64) -> Result<Scan> {
    sqlx::query_as(
        "SELECT h.id,h.revision,h.paper_id,p.sha256,r.id AS reading,r.version,r.total,t.id AS tagging
         FROM home_papers h JOIN papers p ON p.id=h.paper_id JOIN source_readings s ON s.paper_id=p.id
         JOIN readings r ON r.id=s.id JOIN latest_taggings l ON l.reading_id=r.id JOIN taggings t ON t.id=l.id
         WHERE h.id=$1 AND h.state='active' AND r.reader='pp-ocrv6-small' AND r.finished_at IS NOT NULL
           AND r.started_at>=p.read_after AND t.made_at>=p.tag_after AND NOT t.retry
           AND NOT EXISTS (SELECT FROM readings n WHERE n.paper_id=p.id AND NOT n.abandoned AND n.id>r.id)
           AND NOT EXISTS (SELECT FROM home_papers other WHERE other.paper_id=p.id AND other.id<>h.id)
           AND NOT EXISTS (SELECT FROM paper_pages WHERE source_id=h.id AND filing_id<>h.id)
           AND r.total=(SELECT count(*) FROM paper_pages WHERE filing_id=h.id AND source_id=h.id AND number=source_page)
           AND NOT EXISTS (SELECT FROM jobs WHERE kind IN ('paper','long') AND key=p.id::text OR kind='arranged' AND key=h.id::text)
           AND NOT EXISTS (SELECT FROM paper_rereads WHERE filing_id=h.id AND finished_at IS NULL)
           AND NOT EXISTS (SELECT FROM arranged_tagging WHERE filing_id=h.id AND finished_at IS NULL)",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .with_context(|| format!("Paper {id} must be an active, fully read original that is not shared, arranged or busy"))
}

#[derive(Serialize, Deserialize)]
struct Previous {
    reading: i64,
    tagging: i64,
    revision: String,
    quads: Vec<Quad>,
    mapped: String,
}

struct Plan {
    scan: Scan,
    pages: Vec<Page>,
    marks: Vec<Mark>,
}

async fn prepare(pool: &PgPool, id: i64, files: &dyn Files, url: &str, http: &reqwest::Client) -> Result<Plan> {
    let mut db = pool.acquire().await?;
    let scan = current(&mut db, id).await?;
    ensure!(
        matches!(scan.version.as_str(), "3" | "4"),
        "Paper {id} is not a previous scan"
    );
    let mut marks = marks::all(&mut db, scan.paper_id, Some(scan.tagging)).await?;
    let old: Vec<(String, Json<Page>)> =
        sqlx::query_as("SELECT text,layout FROM pages WHERE reading_id=$1 ORDER BY number")
            .bind(scan.reading)
            .fetch_all(&mut *db)
            .await?;
    drop(db);
    ensure!(old.len() == scan.total as usize, "Paper {id} is incomplete");
    let file = files.original(&scan.sha256).await?.context("Missing original")?;
    ensure!(files::sha256(&file) == scan.sha256, "Damaged original for paper {id}");
    ensure!(
        matches!(
            page_reader::media_type(&file),
            Some("image/jpeg" | "image/png" | "image/webp")
        ) || page_reader::photo_group(&file),
        "Paper {id} is not a photo scan"
    );
    let mut pages = vec![];
    for (saved, Json(previous)) in old {
        let n = pages.len() as u32 + 1;
        ensure!(
            previous.number == n && previous.source == Source::Picture && text(&previous) == saved,
            "Unexpected text or layout for paper {id} page {n}"
        );
        let mut read: Read = http
            .post(format!("{url}/read?from={n}&to={n}"))
            .body(file.clone())
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
        ensure!(
            read.by == reader::about() && read.total == scan.total as u32 && read.pages.len() == 1,
            "Unexpected reader version or page count"
        );
        let mut page = read.pages.pop().unwrap();
        ensure!(
            page.number == n && page.source == Source::Picture && page.width > 0. && page.height > 0.,
            "Invalid scan for paper {id} page {n}"
        );
        let (before, sure) = page_reader::legibility(&previous.lines);
        let (after, surer) = page_reader::legibility(&page.lines);
        let keep = surer < sure && before > 0
            || !text(&page).contains(&saved)
            || page.lines.iter().any(|line| !marks::valid(&line.quad));
        let mut quads: Vec<_> = marks.iter().filter(|m| m.page == n as i32).map(|m| m.quad.0).collect();
        if keep {
            quads.extend(previous.lines.iter().map(|line| line.quad));
        }
        if !quads.is_empty() {
            let mut moved = marks::remap(http, url, &file, n, &quads, true, page.scan.as_deref().unwrap_or(""))
                .await
                .with_context(|| format!("Paper {id} page {n}"))?
                .into_iter();
            for mark in marks.iter_mut().filter(|m| m.page == n as i32) {
                mark.to = moved.next();
            }
            if keep {
                page.lines = previous.lines;
                for (line, quad) in page.lines.iter_mut().zip(moved) {
                    line.quad = quad;
                }
            }
        }
        let choice = if keep { "keep previous text" } else { "use new text" };
        println!("paper {id} page {n}: {before} letters ({sure:.2}) -> {after} ({surer:.2}); {choice}");
        pages.push(page);
    }
    ensure!(marks.iter().all(|m| m.to.is_some()), "Unplaced mark on paper {id}");
    Ok(Plan { scan, pages, marks })
}

pub(super) async fn change(
    pool: &PgPool,
    ids: &[i64],
    action: Action,
    reader: Option<(&dyn Files, &str)>,
) -> Result<()> {
    let mut plans = vec![];
    if action != Action::Undo {
        let (files, url) = reader.context("Missing reader")?;
        let http = reqwest::Client::builder().timeout(Duration::from_secs(320)).build()?;
        for &id in ids {
            plans.push(prepare(pool, id, files, url, &http).await?);
        }
    }
    if action == Action::Preview {
        println!("Preview only. Use --apply to save these scans.");
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT h.id FROM home_papers h JOIN papers p ON p.id=h.paper_id WHERE h.id=ANY($1) ORDER BY h.id FOR UPDATE OF h,p NOWAIT")
        .bind(ids).execute(&mut *tx).await?;
    for (index, &id) in ids.iter().enumerate() {
        let scan = current(&mut tx, id).await?;
        if action == Action::Undo {
            restore(&mut tx, &scan)
                .await
                .with_context(|| format!("Cannot undo paper {id}"))?;
        } else {
            let plan = &mut plans[index];
            ensure!(scan == plan.scan, "Paper {id} changed during preview");
            apply(&mut tx, plan).await?;
        }
    }
    tx.commit().await?;
    let changed = if action == Action::Undo {
        "Restored"
    } else {
        "Rescanned"
    };
    println!("{changed} papers {ids:?}");
    Ok(())
}

fn fingerprint(marks: &[Mark]) -> Result<String> {
    Ok(files::sha256(&serde_json::to_vec(marks)?))
}

async fn apply(db: &mut PgConnection, plan: &mut Plan) -> Result<()> {
    let scan = &plan.scan;
    let current = marks::all(db, scan.paper_id, Some(scan.tagging)).await?;
    ensure!(
        fingerprint(&current)? == fingerprint(&plan.marks)?,
        "Saved places changed during preview"
    );
    let reading: i64 = sqlx::query_scalar(
        "INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at,plain)
         SELECT paper_id,reader,$2,total,clock_timestamp(),clock_timestamp(),plain FROM readings WHERE id=$1 RETURNING id")
        .bind(scan.reading).bind(reader::about().version).fetch_one(&mut *db).await?;
    let tagging: i64 = sqlx::query_scalar(
        "INSERT INTO taggings(reading_id,tagger,version,made_at,paystub)
         SELECT $1,tagger,version,made_at,paystub FROM taggings WHERE id=$2 RETURNING id",
    )
    .bind(reading)
    .bind(scan.tagging)
    .fetch_one(&mut *db)
    .await?;
    for sql in [
        "INSERT INTO guesses SELECT $1,field,state,value,sure,place FROM guesses WHERE tagging_id=$2",
        "INSERT INTO bills SELECT $1,currency,total,total_place,difference,unread,sure FROM bills WHERE tagging_id=$2",
        "INSERT INTO bill_lines SELECT $1,number,line_id,kind,name,quantity,unit_price,amount,place,amount_place,noncharge
         FROM bill_lines WHERE tagging_id=$2",
    ] {
        sqlx::query(sql)
            .bind(tagging)
            .bind(scan.tagging)
            .execute(&mut *db)
            .await?;
    }
    for mark in &mut plan.marks {
        if mark.belongs_to(scan.tagging) {
            mark.copy_to(tagging);
        }
    }
    ensure!(
        marks::save(db, &plan.marks).await? == plan.marks.len() as u64,
        "A saved place changed"
    );
    plan.marks.retain(|m| !m.belongs_to(tagging));
    let quads = plan.marks.iter().map(|m| m.quad.0).collect();
    for mark in &mut plan.marks {
        mark.quad = Json(mark.to.context("Missing place")?);
    }
    let previous = Previous {
        reading: scan.reading,
        tagging: scan.tagging,
        revision: sqlx::query_scalar("SELECT revision FROM home_papers WHERE id=$1")
            .bind(scan.id)
            .fetch_one(&mut *db)
            .await?,
        quads,
        mapped: fingerprint(&plan.marks)?,
    };
    for page in &plan.pages {
        let mut layout = serde_json::to_value(page)?;
        if page.number == 1 {
            layout["previous_scan"] = serde_json::to_value(&previous)?;
        }
        sqlx::query("INSERT INTO pages(reading_id,number,text,layout) VALUES($1,$2,$3,$4)")
            .bind(reading)
            .bind(page.number as i32)
            .bind(text(page))
            .bind(layout)
            .execute(&mut *db)
            .await?;
    }
    ensure!(
        current_reading(db, scan.paper_id).await? == reading,
        "New scan did not take effect"
    );
    Ok(())
}

async fn current_reading(db: &mut PgConnection, paper: i64) -> Result<i64> {
    Ok(sqlx::query_scalar("SELECT id FROM source_readings WHERE paper_id=$1")
        .bind(paper)
        .fetch_one(db)
        .await?)
}

async fn restore(db: &mut PgConnection, scan: &Scan) -> Result<()> {
    let Json(previous): Json<Previous> = sqlx::query_scalar(
        "SELECT layout->'previous_scan' FROM pages WHERE reading_id=$1 AND number=1 AND layout ? 'previous_scan'",
    )
    .bind(scan.reading)
    .fetch_optional(&mut *db)
    .await?
    .context("Not a selected rescan")?;
    ensure!(scan.revision == previous.revision, "Paper changed after rescan");
    let mut marks = marks::all(db, scan.paper_id, None).await?;
    marks.retain(|m| !m.belongs_to(scan.tagging) && !m.belongs_to(previous.tagging));
    ensure!(
        fingerprint(&marks)? == previous.mapped && previous.quads.len() == marks.len(),
        "Saved places changed after rescan"
    );
    for (mark, quad) in marks.iter_mut().zip(previous.quads) {
        mark.to = Some(quad);
    }
    ensure!(
        marks::save(db, &marks).await? == marks.len() as u64,
        "A saved place changed"
    );
    sqlx::query("UPDATE readings SET abandoned=true WHERE id=$1")
        .bind(scan.reading)
        .execute(&mut *db)
        .await?;
    sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1")
        .bind(scan.id)
        .execute(&mut *db)
        .await?;
    let restored = current(db, scan.id).await?;
    ensure!(
        restored.reading == previous.reading && restored.tagging == previous.tagging,
        "Previous reading changed"
    );
    Ok(())
}
