use super::*;
use job_queue::{Outcome, Queue};
use serde_json::Value;

pub(crate) async fn enqueue(pool: &PgPool, home: &str, ids: &[i64], revisions: &[String]) -> sqlx::Result<()> {
    sqlx::query(concat!(include_str!("targets.sql"),
        "INSERT INTO jobs(kind,key)
         SELECT DISTINCT 'remove',key FROM targets JOIN unnest($2::bigint[],$3::text[]) t(id,revision) USING(id,revision)
         ORDER BY key ON CONFLICT(kind,key) DO UPDATE SET given_up=false,tries=0,error=NULL,due_at=now()
         WHERE jobs.given_up"))
        .bind(home).bind(ids).bind(revisions).execute(pool).await?;
    Ok(())
}

pub(crate) async fn progress(pool: &PgPool, home: &str) -> sqlx::Result<Value> {
    sqlx::query_scalar(concat!(include_str!("targets.sql"),
        ", work AS MATERIALIZED (SELECT * FROM jobs WHERE kind IN ('remove','unlink'))
         SELECT jsonb_build_object(
            'pending',count(*) FILTER (WHERE kind='remove' AND NOT given_up AND id IS NOT NULL),
            'failed',coalesce(jsonb_agg(id::text ORDER BY id) FILTER (WHERE kind='remove' AND given_up AND id IS NOT NULL),'[]'),
            'files',count(*) FILTER (WHERE kind='unlink'),
            'fileError',count(*) FILTER (WHERE kind='unlink' AND error IS NOT NULL)>0)
         FROM work LEFT JOIN targets USING(key) WHERE work.key::jsonb->>0=$1"))
        .bind(home).fetch_one(pool).await
}

async fn batch(pool: &PgPool, home: &str, keys: &[String]) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("SET LOCAL lock_timeout='100ms'").execute(&mut *tx).await?;
    let ready: bool = sqlx::query_scalar("SELECT pg_try_advisory_xact_lock(445,30)")
        .fetch_one(&mut *tx)
        .await?;
    if !ready {
        return Ok(());
    }
    lock_references(&mut tx).await?;
    let ids: Vec<i64> = sqlx::query_scalar(concat!(
        include_str!("targets.sql"),
        "SELECT unnest(array_remove(ARRAY[id,digital],NULL)) FROM targets WHERE key=ANY($2)"
    ))
    .bind(home)
    .bind(keys)
    .fetch_all(&mut *tx)
    .await?;
    if !ids.is_empty() {
        let rows = selected(&mut tx, Some(&ids)).await?;
        ensure!(
            rows.iter().filter(|r| !r.source).count() == ids.len(),
            "Receipt versions changed"
        );
        remove(&mut tx, &rows, Some(home)).await?;
    }
    sqlx::query("DELETE FROM jobs WHERE kind='remove' AND key=ANY($1)")
        .bind(keys)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn step(pool: &PgPool, home: &str) -> Result<bool> {
    let keys: Vec<String> = sqlx::query_scalar(
        "WITH work AS MATERIALIZED (SELECT key,due_at,given_up FROM jobs WHERE kind='remove' AND due_at<=now()),
         stale AS (DELETE FROM jobs j USING work w WHERE j.kind='remove' AND j.key=w.key AND j.given_up
            AND w.key::jsonb->>0=$1 AND NOT EXISTS (
                SELECT FROM home_papers h WHERE id=(w.key::jsonb->>1)::bigint AND state='deleted'
                AND revision=w.key::jsonb->>2 AND home=$1))
         SELECT key FROM work WHERE NOT given_up AND key::jsonb->>0=$1 ORDER BY due_at,key LIMIT 24",
    )
    .bind(home)
    .fetch_all(pool)
    .await?;
    if keys.is_empty() {
        return Ok(false);
    }
    let mut group = keys.as_slice();
    while let Err(error) = batch(pool, home, group).await {
        if let Some(err) = error.downcast_ref::<sqlx::Error>() {
            match err.as_database_error().and_then(|e| e.code()).as_deref() {
                Some("55P03" | "40P01") => break,
                None => return Err(error),
                _ => (),
            }
        }
        if group.len() > 1 {
            group = &group[..group.len() / 2];
            continue;
        }
        if error.is::<Busy>() {
            sqlx::query("UPDATE jobs SET due_at=now()+interval '15 seconds' WHERE kind='remove' AND key=$1")
                .bind(&group[0])
                .execute(pool)
                .await?;
            break;
        }
        sqlx::query(
            "UPDATE jobs SET tries=tries+1,given_up=tries>=4,error='Could not remove paper',
                     due_at=now()+interval '15 seconds' WHERE kind='remove' AND key=$1",
        )
        .bind(&group[0])
        .execute(pool)
        .await?;
        break;
    }
    Ok(true)
}

pub(crate) async fn run(pool: PgPool, home: &str, file: &Mutex<Option<(i64, Bytes)>>) {
    let mut cleaning = false;
    loop {
        let pause = match step(&pool, home).await {
            Ok(true) => {
                cleaning = true;
                Duration::from_millis(50)
            }
            Ok(false) => {
                if cleaning {
                    file.lock().await.take();
                    files::clear_pictures().await;
                    cleaning = false;
                }
                Duration::from_secs(1)
            }
            Err(_) => {
                eprintln!("Paper removal waiting for the database");
                Duration::from_secs(5)
            }
        };
        sleep(pause).await;
    }
}

async fn unlink_job(pool: &PgPool, store: &dyn Files, key: &str) -> Result<()> {
    let (_, hash, generation): (String, String, i64) = serde_json::from_str(key)?;
    let mut tx = pool.begin().await?;
    if sqlx::query("SELECT FROM retired_originals WHERE sha256=$1 AND generation=$2 FOR UPDATE")
        .bind(&hash)
        .bind(generation)
        .fetch_optional(&mut *tx)
        .await?
        .is_some()
    {
        unlink_retired(&mut tx, store, &hash, generation).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn unlinks(queue: &Queue, pool: PgPool, store: &dyn Files) {
    queue
        .work(&["unlink"], Duration::from_secs(60), |job| {
            let pool = &pool;
            async move {
                match unlink_job(pool, store, &job.key).await {
                    Ok(()) => Outcome::Done,
                    Err(_) => Outcome::Outage("File removal will retry".into()),
                }
            }
        })
        .await;
}
