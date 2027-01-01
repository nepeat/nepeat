use super::{GONE, Home, INVALID, Result, UNAVAILABLE, catalog, decisions::STALE};
use crate::{records::arranged, tagger};
use axum::{Json, extract::State};
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::PgConnection;
use std::collections::{BTreeMap, BTreeSet};

pub(super) mod batch;

#[derive(Deserialize)]
pub(super) struct Revision {
    id: String,
    revision: String,
}

#[derive(Deserialize)]
pub(super) struct SourcePage {
    id: String,
    page: i32,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Arrange {
    Split {
        paper: Revision,
        starts: Vec<usize>,
        keep: usize,
    },
    Join {
        papers: [Revision; 2],
        order: Vec<SourcePage>,
    },
    Delete {
        paper: Revision,
    },
    Restore {
        paper: Revision,
    },
}

pub(super) async fn deleted(State(home): State<Home>) -> Result<Json<Value>> {
    let list: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',h.id::text,'revision',revision,'title',deleted_title,'deleted',deleted_on,
            'expires',deleted_on+30,'pages',(SELECT count(*) FROM paper_pages WHERE filing_id=h.id))
         FROM home_papers h WHERE home=$1 AND state='deleted'
         AND NOT EXISTS (SELECT FROM receipt_versions WHERE digital=h.id) ORDER BY deleted_at DESC,id DESC",
    )
    .bind(&home.name)
    .fetch_all(&home.pool)
    .await?;
    Ok(Json(json!(list)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Removal {
    papers: Vec<Revision>,
}

pub(super) async fn progress(State(home): State<Home>) -> Result<Json<Value>> {
    Ok(Json(
        crate::retention::requested::progress(&home.pool, &home.name).await?,
    ))
}

pub(super) async fn remove(State(home): State<Home>, Json(input): Json<Removal>, enabled: bool) -> Result<Json<Value>> {
    if !enabled {
        return Err(super::Failure(
            axum::http::StatusCode::CONFLICT,
            "Permanent deletion is paused",
        ));
    }
    if input.papers.is_empty() {
        return Err(INVALID);
    }
    let mut revisions = BTreeMap::new();
    for paper in input.papers {
        let id: i64 = paper.id.parse().map_err(|_| INVALID)?;
        if revisions.insert(id, paper.revision).is_some() {
            return Err(INVALID);
        }
    }
    let (ids, revisions): (Vec<_>, Vec<_>) = revisions.into_iter().unzip();
    crate::retention::requested::enqueue(&home.pool, &home.name, &ids, &revisions).await?;
    progress(State(home)).await
}

/// The lines of a bill belong to its file. Files come before papers, and in this order, because an upload takes them so.
pub(super) async fn hold_files(db: &mut PgConnection, home: &str, ids: &[i64]) -> Result<()> {
    sqlx::query(
        "SELECT FROM papers WHERE id IN (SELECT s.paper_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
            WHERE p.filing_id=ANY($1) AND s.home=$2) ORDER BY sha256 FOR KEY SHARE",
    )
    .bind(ids)
    .bind(home)
    .execute(db)
    .await?;
    Ok(())
}

type PageRef = (i64, i32);

pub(super) async fn arrange(State(home): State<Home>, Json(action): Json<Arrange>) -> Result<Json<Value>> {
    let today = home.today().await?;
    let mut tx = home.pool.begin().await?;
    let (token, active) = change(&mut tx, &home, today, action).await?;
    tx.commit().await?;
    let mut cards = catalog::cards(&home, &active, false).await?;
    let positions: BTreeMap<_, _> = active.iter().enumerate().map(|(i, id)| (id.to_string(), i)).collect();
    cards.sort_by_key(|c| positions[c["id"].as_str().unwrap()]);
    Ok(Json(json!({"undo":token,"papers":cards})))
}

async fn change(db: &mut PgConnection, home: &Home, today: NaiveDate, action: Arrange) -> Result<(String, Vec<i64>)> {
    let (kind, inputs): (&str, &[Revision]) = match &action {
        Arrange::Split { paper, .. } => ("split", std::slice::from_ref(paper)),
        Arrange::Join { papers, .. } => ("join", papers),
        Arrange::Delete { paper } => ("delete", std::slice::from_ref(paper)),
        Arrange::Restore { paper } => ("restore", std::slice::from_ref(paper)),
    };
    let mut ids: Vec<i64> = inputs
        .iter()
        .map(|p| p.id.parse().map_err(|_| INVALID))
        .collect::<Result<_>>()?;
    if ids.len() == 2 && ids[0] == ids[1] {
        return Err(INVALID);
    }
    let links = super::versions::links(db, &home.name).await?;
    if ids.iter().any(|id| links.contains_key(id)) {
        return Err(STALE);
    }
    if let Some((&digital, _)) = links.iter().find(|(_, scan)| ids.contains(scan)) {
        if !matches!(kind, "delete" | "restore") {
            return Err(STALE);
        }
        ids.push(digital);
    }
    hold_files(db, &home.name, &ids).await?;
    let locked: Vec<(i64, String, String, Option<NaiveDate>, bool)> = sqlx::query_as(
        "SELECT id,revision,state,deleted_on,skipped FROM home_papers
         WHERE home=$1 AND id=ANY($2) ORDER BY id FOR UPDATE",
    )
    .bind(&home.name)
    .bind(&ids)
    .fetch_all(&mut *db)
    .await?;
    if locked.len() != ids.len() {
        return Err(GONE);
    }
    for (id, revision, state, deleted, _) in &locked {
        if let Some(input) = inputs.get(ids.iter().position(|i| i == id).unwrap())
            && input.revision != *revision
        {
            return Err(STALE);
        }
        if kind == "restore" {
            if state != "deleted" || deleted.is_none() {
                return Err(GONE);
            }
        } else if state != "active" {
            return Err(STALE);
        }
    }
    let skipped = locked.iter().all(|row| row.4);
    let mut outputs: Vec<(Vec<PageRef>, bool)> = vec![];
    if matches!(kind, "join" | "split") {
        let counts: Vec<(i64, i32, i64)> = sqlx::query_as("SELECT id,total,ready FROM visible_papers WHERE id=ANY($1)")
            .bind(&ids)
            .fetch_all(&mut *db)
            .await?;
        if counts.len() != ids.len() || counts.iter().any(|(_, n, ready)| i64::from(*n) != *ready) {
            return Err(STALE);
        }
        let pages: Vec<_> = counts
            .iter()
            .flat_map(|&(id, total, _)| (1..=total).map(move |n| (id, n)))
            .collect();
        match action {
            Arrange::Split { starts, keep, .. } => {
                if starts.is_empty() || !(1..=starts.len() + 1).contains(&keep) {
                    return Err(INVALID);
                }
                let mut from = 1;
                for end in starts.into_iter().chain([pages.len() + 1]) {
                    if end <= from || end > pages.len() + 1 {
                        return Err(INVALID);
                    }
                    outputs.push((pages[from - 1..end - 1].to_vec(), outputs.len() + 1 == keep));
                    from = end;
                }
            }
            Arrange::Join { order, .. } => {
                let mut unused: BTreeSet<_> = pages.into_iter().collect();
                let mut joined = vec![];
                for page in order {
                    let key = (page.id.parse().map_err(|_| INVALID)?, page.page);
                    if !unused.remove(&key) {
                        return Err(INVALID);
                    }
                    joined.push(key);
                }
                if !unused.is_empty() {
                    return Err(INVALID);
                }
                outputs.push((joined, true));
            }
            _ => unreachable!(),
        }
    }
    let token: String = sqlx::query_scalar("INSERT INTO arrangements(home,action) VALUES($1,$2) RETURNING token")
        .bind(&home.name)
        .bind(kind)
        .fetch_one(&mut *db)
        .await?;
    let mut active = vec![];
    if kind == "delete" {
        let title = catalog::title(db, home, ids[0]).await?;
        sqlx::query("UPDATE home_papers SET deleted_title=$2 WHERE id=$1")
            .bind(ids[0])
            .bind(title)
            .execute(&mut *db)
            .await?;
    }
    if outputs.len() > 1 {
        sqlx::query(
            "SELECT pg_advisory_xact_lock(paper_id) FROM (
                SELECT DISTINCT s.paper_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
                WHERE p.filing_id=ANY($1)
             ) sources ORDER BY paper_id",
        )
        .bind(&ids)
        .execute(&mut *db)
        .await?;
    }
    for (pages, keep) in outputs {
        let id = derive(db, &home.name, &ids, &pages, keep, skipped).await?;
        sqlx::query(
            "INSERT INTO arranged_papers(token,filing_id,revision,prior_state)
            SELECT $1,id,revision,'superseded' FROM home_papers WHERE id=$2",
        )
        .bind(&token)
        .bind(id)
        .execute(&mut *db)
        .await?;
        active.push(id);
    }
    let state = match kind {
        "restore" => {
            active.push(ids[0]);
            "active"
        }
        "delete" => "deleted",
        _ => "superseded",
    };
    sqlx::query(
        "WITH prior AS MATERIALIZED (SELECT id,state,deleted_on,deleted_at FROM home_papers WHERE id=ANY($1)),
         changed AS (UPDATE home_papers SET state=$2,revision=gen_random_uuid()::text,decision=NULL,
            deleted_on=CASE WHEN $2='deleted' THEN $3::date END,
            deleted_at=CASE WHEN $2='deleted' THEN clock_timestamp() END
            WHERE id=ANY($1) RETURNING id,revision)
         INSERT INTO arranged_papers SELECT $4,id,revision,state,deleted_on,deleted_at FROM prior JOIN changed USING(id)"
    ).bind(&ids).bind(state).bind(today).bind(&token).execute(&mut *db).await?;
    arranged::enqueue(db, &active).await?;
    Ok((token, active))
}

async fn derive(
    db: &mut PgConnection,
    home: &str,
    inputs: &[i64],
    pages: &[PageRef],
    keep: bool,
    skipped: bool,
) -> Result<i64> {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO home_papers(home,name,media_type,skipped,description)
         SELECT $1,'paper.pdf','application/pdf',$2,coalesce(string_agg(description,E'\\n\\n' ORDER BY array_position($3,id)),'')
         FROM home_papers WHERE $4 AND id=ANY($3) AND description<>'' RETURNING id",
    )
    .bind(home)
    .bind(skipped)
    .bind(inputs)
    .bind(keep)
    .fetch_one(&mut *db)
    .await?;
    let (old, numbers): (Vec<_>, Vec<_>) = pages.iter().copied().unzip();
    let copied=sqlx::query(
        "INSERT INTO paper_pages(filing_id,number,source_id,source_page)
         SELECT $1,u.n,p.source_id,p.source_page FROM unnest($2::bigint[],$3::int[]) WITH ORDINALITY u(filing_id,number,n)
         JOIN paper_pages p USING(filing_id,number)"
    ).bind(id).bind(&old).bind(&numbers).execute(&mut *db).await?;
    if copied.rows_affected() != pages.len() as u64 {
        return Err(STALE);
    }
    sqlx::query(
        "INSERT INTO reread_text(filing_id,number,text)
         SELECT $1,u.n,r.text FROM unnest($2::bigint[],$3::int[]) WITH ORDINALITY u(filing_id,number,n)
         JOIN reread_text r USING(filing_id,number)",
    )
    .bind(id)
    .bind(&old)
    .bind(&numbers)
    .execute(&mut *db)
    .await?;
    sqlx::query(
        "INSERT INTO corrections(derived_id,home,field,value,place)
         SELECT DISTINCT ON (c.field) $1,$2,c.field,c.value,
            CASE WHEN c.place IS NOT NULL THEN jsonb_set(c.place,'{page}',to_jsonb(u.n)) END
         FROM current_corrections c
         LEFT JOIN unnest($3::bigint[],$4::int[]) WITH ORDINALITY u(filing_id,number,n)
            ON u.filing_id=c.filing_id AND (c.place->>'page')::integer=u.number
         WHERE c.filing_id=ANY($5) AND ((c.place IS NULL AND $6) OR u.n IS NOT NULL)
         ORDER BY c.field,array_position($5,c.filing_id)",
    )
    .bind(id)
    .bind(home)
    .bind(old)
    .bind(numbers)
    .bind(inputs)
    .bind(keep)
    .execute(&mut *db)
    .await?;
    let source = arranged::input(db, id, crate::home_currency().map_err(|_| UNAVAILABLE)?).await?;
    sqlx::query("INSERT INTO arranged_tagging(filing_id) VALUES($1)")
        .bind(id)
        .execute(&mut *db)
        .await?;
    arranged::save(db, id, &source, tagger::answer(&source)).await?;
    Ok(id)
}

pub(super) async fn bring_back(db: &mut PgConnection, filing: i64) -> Result<()> {
    let back: Vec<i64> = sqlx::query_scalar(
        "WITH missing AS (
            SELECT source_id,source_page FROM paper_pages own WHERE filing_id=$1 AND NOT EXISTS (
                SELECT FROM paper_pages p JOIN home_papers h ON h.id=p.filing_id
                WHERE h.state='active' AND p.source_id=own.source_id AND p.source_page=own.source_page)
         ), by_page AS (
            SELECT DISTINCT ON (source_page) p.filing_id FROM missing JOIN paper_pages p USING(source_id,source_page)
            JOIN home_papers h ON h.id=p.filing_id WHERE h.state='deleted' ORDER BY source_page,h.deleted_at DESC
         ), back AS (
            SELECT filing_id FROM by_page
            UNION ALL SELECT $1 WHERE NOT EXISTS (SELECT FROM paper_pages WHERE filing_id=$1)
         )
         UPDATE home_papers SET state='active',revision=gen_random_uuid()::text,decision=NULL,
            deleted_title=NULL,deleted_on=NULL,deleted_at=NULL
         WHERE state='deleted' AND id IN (
            SELECT filing_id FROM back
            UNION SELECT scan FROM receipt_versions WHERE digital IN (SELECT filing_id FROM back)
            UNION SELECT digital FROM receipt_versions WHERE scan IN (SELECT filing_id FROM back)
         ) RETURNING id",
    )
    .bind(filing)
    .fetch_all(&mut *db)
    .await?;
    arranged::enqueue(db, &back).await?;
    let missing: Vec<(String, i32)> = sqlx::query_as(
        "SELECT h.home,p.number FROM home_papers h JOIN paper_pages p ON p.filing_id=h.id
         WHERE h.id=$1 AND h.state='superseded' AND EXISTS (SELECT FROM purged_papers)
           AND NOT EXISTS (SELECT FROM paper_pages v JOIN home_papers live ON v.filing_id=live.id
             WHERE v.source_id=h.id AND v.source_page=p.source_page AND live.state IN ('active','deleted'))
         ORDER BY p.number",
    )
    .bind(filing)
    .fetch_all(&mut *db)
    .await?;
    if let Some((home, _)) = missing.first() {
        let pages: Vec<_> = missing.iter().map(|(_, number)| (filing, *number)).collect();
        let id = derive(db, home, &[], &pages, false, false).await?;
        arranged::enqueue(db, &[id]).await?;
    }
    Ok(())
}

pub(super) async fn undo(home: &Home, token: &str) -> Result<bool> {
    let today = home.today().await?;
    let mut tx = home.pool.begin().await?;
    let found = sqlx::query("SELECT FROM arrangements WHERE token=$1 AND home=$2 AND reverses IS NULL FOR UPDATE")
        .bind(token)
        .bind(&home.name)
        .fetch_optional(&mut *tx)
        .await?;
    if found.is_none() {
        return Ok(false);
    }
    let done: bool = sqlx::query_scalar("SELECT EXISTS (SELECT FROM arrangements WHERE reverses=$1)")
        .bind(token)
        .fetch_one(&mut *tx)
        .await?;
    if done {
        return Ok(true);
    }
    let rows: Vec<(bool, bool)> = sqlx::query_as(
        "SELECT p.revision=a.revision,coalesce(coalesce(p.deleted_on,a.prior_deleted)+30<=$2,false)
         FROM arranged_papers a JOIN home_papers p ON p.id=a.filing_id WHERE a.token=$1 ORDER BY p.id FOR UPDATE OF p",
    )
    .bind(token)
    .bind(today)
    .fetch_all(&mut *tx)
    .await?;
    if rows.is_empty() || rows.iter().any(|&(current, expired)| !current || expired) {
        return Err(STALE);
    }
    sqlx::query("INSERT INTO arrangements(home,action,reverses) VALUES($1,'undo',$2)")
        .bind(&home.name)
        .bind(token)
        .execute(&mut *tx)
        .await?;
    let restored:Vec<i64>=sqlx::query_scalar(
        "UPDATE home_papers p SET state=a.prior_state, deleted_on=a.prior_deleted, deleted_at=a.prior_deleted_at,
        revision=gen_random_uuid()::text,decision=NULL FROM arranged_papers a WHERE a.filing_id=p.id AND a.token=$1 RETURNING p.id",
    )
    .bind(token)
    .fetch_all(&mut *tx)
    .await?;
    arranged::enqueue(&mut tx, &restored).await?;
    tx.commit().await?;
    Ok(true)
}
