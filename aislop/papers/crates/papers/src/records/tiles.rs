use super::{Files, Store, files, setting};
use anyhow::{Context, Result, ensure};
use sqlx::{PgPool, postgres::PgConnectOptions};
use std::collections::BTreeSet;

pub(crate) async fn run(papers: &[&str]) -> Result<()> {
    let selected = papers
        .iter()
        .map(|id| id.parse::<i64>())
        .collect::<Result<BTreeSet<_>, _>>()?;
    let url = setting("DATABASE_URL")?;
    let options = url
        .parse::<PgConnectOptions>()?
        .options([("default_transaction_read_only", "on")]);
    let pool = PgPool::connect_with(options).await?;
    let files = files::open(pool.clone())?;
    let (mut found, sources) = find(&pool, files.as_ref(), &setting("READER_URL")?).await?;
    let numbers = |ids: &BTreeSet<i64>| ids.iter().map(i64::to_string).collect::<Vec<_>>().join(" ");
    println!("{} affected: {}", found.len(), numbers(&found));
    let shared: Vec<i64> = sqlx::query_scalar(
        "SELECT DISTINCT p.filing_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
         JOIN home_papers h ON h.id=p.filing_id WHERE s.paper_id=ANY($1) AND h.state='active'",
    )
    .bind(&sources)
    .fetch_all(&pool)
    .await?;
    let others = shared
        .into_iter()
        .filter(|id| !found.contains(id))
        .collect::<BTreeSet<_>>();
    if !others.is_empty() {
        println!("{} sharing files: {}", others.len(), numbers(&others));
        found.extend(others);
    }
    if !found.is_empty() && selected.is_empty() {
        println!("papers again tiles --apply {}", numbers(&found));
    }
    if !selected.is_empty() {
        ensure!(selected == found, "The selection must match the preview");
        let store = Store::open(&url).await?;
        store.read_files_again(&sources, &Vec::from_iter(selected)).await?;
    }
    Ok(())
}

pub(super) async fn find(pool: &PgPool, files: &dyn Files, reader: &str) -> Result<(BTreeSet<i64>, Vec<i64>)> {
    let pages: Vec<(i64, String, i64, i32)> = sqlx::query_as(
        "SELECT f.id,f.sha256,v.id,v.source_page FROM visible_pages v
         JOIN home_papers s ON s.id=v.source_id JOIN papers f ON f.id=s.paper_id
         JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE p.layout->>'source'='text' ORDER BY f.id",
    )
    .fetch_all(pool)
    .await?;
    let http = reqwest::Client::new();
    let mut found = BTreeSet::new();
    let mut sources = vec![];
    for group in pages.chunk_by(|a, b| a.0 == b.0) {
        let paper = || format!("checking paper {}", group[0].2);
        let file = files
            .original(&group[0].1)
            .await
            .with_context(paper)?
            .with_context(paper)?;
        let tiles: BTreeSet<u32> = http
            .post(format!("{reader}/tiles"))
            .body(file)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .with_context(paper)?
            .json()
            .await
            .with_context(paper)?;
        for &(source, _, filing, page) in group {
            if tiles.contains(&(page as u32)) {
                found.insert(filing);
                if sources.last() != Some(&source) {
                    sources.push(source);
                }
            }
        }
    }
    Ok((found, sources))
}
