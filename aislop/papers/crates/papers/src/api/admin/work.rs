use crate::{
    api::{Failure, GONE, Home, INVALID, Result},
    records::store::Store,
};
use axum::http::StatusCode;
use job_queue::Queue;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection};
use std::collections::BTreeSet;

const CHANGED: Failure = Failure(StatusCode::CONFLICT, "The work changed. Check the count again.");
const HAIKU_MICRODOLLARS_PER_SEND: i64 = 12_048;

pub(super) async fn retry_photos(
    db: &mut PgConnection,
    home: &Home,
    job: &str,
    expected: Option<i64>,
) -> Result<Value> {
    let kind: Option<String> = sqlx::query_scalar(
        "SELECT j.kind FROM jobs j JOIN uploads u ON u.job=j.key WHERE u.job=$1 AND u.home=$2
         AND j.kind IN ('join','letter') AND j.given_up AND j.taken_until IS NULL
         AND EXISTS (SELECT FROM upload_photos WHERE job=u.job) FOR UPDATE OF j",
    )
    .bind(job)
    .bind(&home.name)
    .fetch_optional(&mut *db)
    .await?;
    let kind = kind.ok_or(if expected.is_some() { CHANGED } else { GONE })?;
    if let Some(count) = expected {
        if count != 1 {
            return Err(CHANGED);
        }
        sqlx::query("UPDATE jobs SET due_at=now(),tries=0,given_up=false,error=NULL WHERE kind=$1 AND key=$2")
            .bind(kind)
            .bind(job)
            .execute(db)
            .await?;
    }
    Ok(json!({"count":1, "usd":HAIKU_MICRODOLLARS_PER_SEND as f64 / 1_000_000.0}))
}

#[derive(FromRow)]
struct Filing {
    id: i64,
    arranged: bool,
    files: Vec<i64>,
}

pub(super) async fn work(
    db: &mut PgConnection,
    home: &Home,
    action: &str,
    paper: Option<i64>,
    expected: Option<i64>,
) -> Result<Value> {
    let retry = action == "retry";
    if !matches!(action, "read" | "tag" | "retry") || retry && paper.is_none() || expected.is_some_and(|n| n < 0) {
        return Err(INVALID);
    }
    let filings: Vec<Filing> = sqlx::query_as(
        "SELECT h.id,h.paper_id IS NULL AS arranged,
            CASE WHEN h.paper_id IS NOT NULL THEN ARRAY[h.paper_id]
                 ELSE ARRAY(SELECT DISTINCT s.paper_id FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
                     WHERE p.filing_id=h.id AND s.home=h.home AND s.paper_id IS NOT NULL) END AS files
         FROM home_papers h WHERE h.home=$1 AND h.state='active' AND ($2::bigint IS NULL OR h.id=$2)",
    )
    .bind(&home.name)
    .bind(paper)
    .fetch_all(&mut *db)
    .await?;
    if paper.is_some() && filings.is_empty() {
        return Err(GONE);
    }
    let ids: Vec<_> = filings.iter().map(|h| h.id).collect();
    let sources: Vec<_> = filings.iter().flat_map(|h| h.files.iter().copied()).collect();
    if expected.is_some() {
        sqlx::query(
            "SELECT FROM papers p WHERE p.id=ANY($1)
             AND NOT EXISTS (SELECT FROM home_papers h WHERE h.paper_id=p.id AND h.home<>$2)
             ORDER BY p.sha256 FOR UPDATE",
        )
        .bind(&sources)
        .bind(&home.name)
        .execute(&mut *db)
        .await?;
        sqlx::query("SELECT FROM home_papers WHERE id=ANY($1) AND home=$2 ORDER BY id FOR NO KEY UPDATE")
            .bind(&ids)
            .bind(&home.name)
            .execute(&mut *db)
            .await?;
    }
    let active: BTreeSet<i64> = sqlx::query_scalar(
        "SELECT h.id FROM home_papers h LEFT JOIN arranged_tagging a ON a.filing_id=h.id
         WHERE h.home=$1 AND h.id=ANY($2) AND h.state='active'
         AND (h.paper_id IS NOT NULL OR a.filing_id IS NOT NULL
              AND (NOT $3 OR a.finished_at IS NULL OR a.line_tagging IS NULL)
              AND NOT EXISTS (SELECT FROM jobs j WHERE j.kind='arranged' AND j.key=h.id::text
                  AND (NOT j.given_up OR j.taken_until IS NOT NULL)))
         AND NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=h.id
             AND (r.changes IS NOT NULL OR r.finished_at IS NULL AND r.started_at>=now()-interval '7 minutes'))",
    )
    .bind(&home.name)
    .bind(&ids)
    .bind(retry)
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .collect();
    let available: BTreeSet<i64> = sqlx::query_scalar(
        "SELECT p.id FROM papers p WHERE p.id=ANY($1)
         AND NOT EXISTS (SELECT FROM home_papers h WHERE h.paper_id=p.id AND h.home<>$2)
         AND ($3 OR NOT EXISTS (SELECT FROM jobs j WHERE j.kind IN ('paper','long') AND j.key=p.id::text
             AND (NOT j.given_up OR j.taken_until IS NOT NULL)))",
    )
    .bind(&sources)
    .bind(&home.name)
    .bind(retry)
    .fetch_all(&mut *db)
    .await?
    .into_iter()
    .collect();
    let mut files = BTreeSet::new();
    let mut arranged = Vec::new();
    for h in filings {
        if !active.contains(&h.id) {
            continue;
        }
        if action == "read" && (h.files.is_empty() || !h.files.iter().all(|id| available.contains(id))) {
            continue;
        }
        if h.arranged {
            arranged.push(h.id);
        }
        if !h.arranged || action == "read" || paper.is_none() {
            files.extend(h.files.into_iter().filter(|id| available.contains(id)));
        }
    }
    let files: Vec<_> = files.into_iter().collect();
    let failed: Vec<(String, String)> = if retry {
        let lock = if expected.is_some() { "FOR UPDATE" } else { "" };
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT kind,key FROM jobs WHERE given_up AND taken_until IS NULL
             AND (kind IN ('paper','long') AND key=$1::bigint::text OR kind='arranged' AND key=$2::bigint::text) {lock}"
        )))
        .bind(files.first())
        .bind(arranged.first())
        .fetch_all(&mut *db)
        .await?
    } else {
        vec![]
    };
    let count = if retry {
        i64::from(!failed.is_empty())
    } else {
        (files.len() + arranged.len()) as i64
    };
    if let Some(expected) = expected {
        if expected != count {
            return Err(CHANGED);
        }
        if retry {
            for (kind, key) in failed {
                Queue::retry_in(db, &kind, &key).await?;
            }
        } else if Store::outdate_in(db, action == "read", Some((&files, &arranged))).await? as i64 != count {
            return Err(CHANGED);
        }
    }
    Ok(json!({"count":count, "usd": (count * HAIKU_MICRODOLLARS_PER_SEND) as f64 / 1_000_000.0}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::PgPool;
    use std::{env, sync::Arc};

    #[tokio::test]
    async fn work_only_requeues_the_previewed_work_of_this_home() {
        let home = Home {
            name: "test".into(),
            pool: PgPool::connect(&env::var("TEST_DATABASE_URL").unwrap()).await.unwrap(),
            zone: "UTC".into(),
            local: true,
            tagger: None,
            inventory: None,
            files: Arc::new(crate::files::Folder(Default::default())),
        };
        let mut tx = home.pool.begin().await.unwrap();
        let db = &mut *tx;
        sqlx::raw_sql("CREATE SCHEMA work_test; SET LOCAL search_path TO work_test")
            .execute(&mut *db)
            .await
            .unwrap();
        sqlx::migrate!().run(&mut *db).await.unwrap();
        sqlx::raw_sql(job_queue::SCHEMA).execute(&mut *db).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO papers(sha256) VALUES('file'),('shared'),('deleted'),('split'),('other'),('busy');
             INSERT INTO home_papers(home,paper_id,state,name,media_type) SELECT owner,n,state,'sheet','application/pdf'
             FROM (VALUES ('other',5,'active'),('test',1,'active'),('test',2,'active'),('other',2,'active'),
                          ('test',3,'deleted'),('test',4,'superseded'),('test',NULL,'active'),('test',NULL,'active'),
                          ('test',NULL,'active'),('test',6,'active')) v(owner,n,state);
             INSERT INTO paper_pages VALUES(7,1,6,1),(8,1,6,2),(9,1,6,3);
             INSERT INTO arranged_tagging(filing_id,request_id,finished_at) VALUES(7,'part',now()),(8,'next',now()),(9,'paid',now());
             INSERT INTO paper_rereads(filing_id,model,finished_at,used,changes) VALUES(9,'vision',now(),true,'{}');
             INSERT INTO corrections(home,paper_id,field,value) VALUES('test',1,'title','Keep');
             INSERT INTO jobs(kind,key,tries,given_up,error) VALUES ('long','1',5,true,'failed'),
                ('paper','2',5,true,'failed'),('paper','3',5,true,'failed'),('paper','5',5,true,'failed');
             INSERT INTO jobs(kind,key,taken_until) VALUES ('paper','6',now()+interval '1 minute');",
        )
        .execute(&mut *db)
        .await
        .unwrap();
        for id in [1, 5, 6] {
            assert_eq!(
                work(db, &home, "read", Some(id), None).await.unwrap_err().0,
                StatusCode::NOT_FOUND
            );
        }
        for id in [3, 9, 10] {
            assert_eq!(work(db, &home, "read", Some(id), None).await.unwrap()["count"], 0);
        }
        assert!(work(db, &home, "retry", None, None).await.is_err());
        assert!(work(db, &home, "reread", Some(2), None).await.is_err());
        assert_eq!(
            work(db, &home, "retry", Some(2), None).await.unwrap(),
            json!({"count":1,"usd":0.012048})
        );
        work(db, &home, "retry", Some(2), Some(1)).await.unwrap();
        assert_eq!(work(db, &home, "retry", Some(2), None).await.unwrap()["count"], 0);
        let retried: Vec<(String, String, i32)> =
            sqlx::query_as("SELECT kind,key,tries FROM jobs WHERE NOT given_up AND taken_until IS NULL")
                .fetch_all(&mut *db)
                .await
                .unwrap();
        assert_eq!(retried, [("long".to_owned(), "1".to_owned(), 0)]);
        assert_eq!(work(db, &home, "tag", Some(7), None).await.unwrap()["count"], 1);
        assert_eq!(work(db, &home, "read", Some(7), None).await.unwrap()["count"], 2);
        assert_eq!(work(db, &home, "read", None, None).await.unwrap()["count"], 3);
        sqlx::query("DELETE FROM jobs WHERE kind='long'")
            .execute(&mut *db)
            .await
            .unwrap();
        assert_eq!(
            work(db, &home, "read", None, Some(3)).await.unwrap_err().0,
            StatusCode::CONFLICT
        );
        let untouched: bool = sqlx::query_scalar(
            "SELECT NOT EXISTS (SELECT FROM papers WHERE isfinite(read_after) OR isfinite(tag_after))
             AND NOT EXISTS (SELECT FROM arranged_tagging WHERE finished_at IS NULL)",
        )
        .fetch_one(&mut *db)
        .await
        .unwrap();
        assert!(untouched);
        assert_eq!(
            work(db, &home, "read", None, Some(4)).await.unwrap(),
            json!({"count":4,"usd":0.048192})
        );
        let done: bool = sqlx::query_scalar(
            "SELECT (SELECT array_agg(id ORDER BY id) FROM papers WHERE isfinite(read_after))=ARRAY[1,4]::bigint[]
             AND NOT EXISTS (SELECT FROM papers WHERE isfinite(tag_after))
             AND (SELECT count(*) FROM jobs WHERE kind='paper' AND key IN ('1','4'))=2
             AND (SELECT count(*) FROM jobs WHERE kind='arranged' AND key IN ('7','8'))=2
             AND (SELECT count(*) FROM jobs WHERE given_up AND tries=5)=3
             AND (SELECT count(*) FROM arranged_tagging WHERE finished_at IS NULL AND request_id NOT IN ('part','next'))=2
             AND (SELECT request_id FROM arranged_tagging WHERE filing_id=9)='paid'
             AND (SELECT value FROM current_corrections WHERE filing_id=2 AND field='title')='Keep'",
        )
        .fetch_one(&mut *db)
        .await
        .unwrap();
        assert!(done);
        sqlx::raw_sql(
            "UPDATE jobs SET given_up=true,error='failed',tries=5 WHERE kind='arranged' AND key='7';
             DELETE FROM jobs WHERE kind='paper' AND key='1';",
        )
        .execute(&mut *db)
        .await
        .unwrap();
        let request = "SELECT request_id FROM arranged_tagging WHERE filing_id=7";
        let before: String = sqlx::query_scalar(request).fetch_one(&mut *db).await.unwrap();
        work(db, &home, "retry", Some(7), Some(1)).await.unwrap();
        let after: String = sqlx::query_scalar(request).fetch_one(&mut *db).await.unwrap();
        assert_eq!(before, after);
        work(db, &home, "tag", Some(2), Some(1)).await.unwrap();
        let tagged: Vec<i64> = sqlx::query_scalar("SELECT id FROM papers WHERE isfinite(tag_after)")
            .fetch_all(&mut *db)
            .await
            .unwrap();
        assert_eq!(tagged, [1]);
        tx.rollback().await.unwrap();
    }
}
