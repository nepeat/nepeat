use super::{ARRANGED, Records, TAGGED_PAGES, Trouble};
use crate::wire::{Guess, ToTag};
use job_queue::{Outcome, Queue};
use page_reader::Page;
use sqlx::{PgConnection, PgPool, types::Json};
use std::time::Duration;

pub(super) async fn resume(pool: &PgPool, queue: &Queue) -> sqlx::Result<()> {
    let pending: Vec<i64> = sqlx::query_scalar(
        "SELECT a.filing_id FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
         WHERE h.state='active' AND a.finished_at IS NULL",
    )
    .fetch_all(pool)
    .await?;
    for id in pending {
        queue.ensure(ARRANGED, &id.to_string()).await?;
    }
    Ok(())
}

pub(crate) async fn enqueue(db: &mut PgConnection, ids: &[i64]) -> sqlx::Result<()> {
    let pending: Vec<i64> = sqlx::query_scalar(
        "SELECT a.filing_id FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
         WHERE h.id=ANY($1) AND h.state='active' AND a.finished_at IS NULL ORDER BY h.id",
    )
    .bind(ids)
    .fetch_all(&mut *db)
    .await?;
    for id in pending {
        Queue::add_in(db, ARRANGED, &id.to_string()).await?;
    }
    Ok(())
}

pub(crate) async fn input(db: &mut PgConnection, id: i64, home_currency: String) -> sqlx::Result<ToTag> {
    let (total, arrived): (i64, chrono::NaiveDate) = sqlx::query_as(
        "SELECT count(*),max(f.arrived_at)::date FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
         JOIN papers f ON f.id=s.paper_id WHERE p.filing_id=$1",
    )
    .bind(id)
    .fetch_one(&mut *db)
    .await?;
    let layouts:Vec<(i32,Json<Page>)>=sqlx::query_as(
        "SELECT v.number,p.layout FROM visible_pages v JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE v.id=$1 ORDER BY v.number LIMIT $2"
    ).bind(id).bind(TAGGED_PAGES as i32).fetch_all(db).await?;
    Ok(ToTag {
        total: total as u32,
        arrived,
        home_currency,
        again: false,
        pages: layouts
            .into_iter()
            .map(|(n, Json(mut p))| {
                p.number = n as u32;
                p
            })
            .collect(),
    })
}

pub(crate) async fn save(db: &mut PgConnection, id: i64, guesses: Vec<Guess>) -> sqlx::Result<bool> {
    let fields: Vec<_> = guesses.iter().map(|g| g.field.name()).collect();
    let mut changed = sqlx::query("DELETE FROM arranged_guesses WHERE filing_id=$1 AND field<>ALL($2)")
        .bind(id)
        .bind(fields)
        .execute(&mut *db)
        .await?
        .rows_affected();
    for g in guesses {
        changed += sqlx::query(
            "INSERT INTO arranged_guesses AS a(filing_id,field,state,value,place,sure) VALUES($1,$2,$3,$4,$5,$6)
            ON CONFLICT (filing_id,field) DO UPDATE SET state=$3,value=$4,place=$5,sure=$6
            WHERE (a.state,a.value,a.place,a.sure) IS DISTINCT FROM ($3,$4,$5,$6)",
        )
        .bind(id)
        .bind(g.field.name())
        .bind(serde_json::json!(g.state).as_str().unwrap())
        .bind(g.value)
        .bind(g.place.map(Json))
        .bind(g.sure)
        .execute(&mut *db)
        .await?
        .rows_affected();
    }
    Ok(changed > 0)
}

impl Records {
    pub(super) async fn tag_arranged(&self, id: i64) -> Result<Outcome, Trouble> {
        let pool = self.store.pool();
        let task: Option<(String, Option<f64>)> = sqlx::query_as(
            "SELECT a.request_id,extract(epoch FROM now()-a.retry_since)::float8
             FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
             WHERE h.id=$1 AND h.state='active' AND a.finished_at IS NULL",
        )
        .bind(id)
        .fetch_optional(&pool)
        .await?;
        let Some((request, age)) = task else {
            return Ok(Outcome::Done);
        };
        let mut paper = input(&mut *pool.acquire().await?, id, self.home_currency.clone()).await?;
        if paper.pages.len() != paper.total.min(TAGGED_PAGES) as usize
            || !paper.pages.iter().zip(1..).all(|(p, n)| p.number == n)
        {
            return Ok(Outcome::Later(Duration::from_secs(60)));
        }
        paper.again = age.is_some();
        let answer = self.tag(&paper, Some(&request)).await?;
        if answer.retry {
            sqlx::query("UPDATE arranged_tagging SET retry_since=coalesce(retry_since,now()) WHERE request_id=$1 AND finished_at IS NULL")
                .bind(request).execute(&pool).await?;
            return Ok(Outcome::Later(Duration::from_secs(
                age.map_or(60, |n| (n as u64).clamp(3600, 86400)),
            )));
        }

        let mut tx = pool.begin().await?;
        let (revision, active): (String, bool) =
            sqlx::query_as("SELECT revision,state='active' FROM home_papers WHERE id=$1 FOR UPDATE")
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
        let finished=sqlx::query(
            "UPDATE arranged_tagging SET finished_at=now(),tagger=$2,version=$3 WHERE request_id=$1 AND finished_at IS NULL"
        ).bind(request).bind(answer.by.name).bind(answer.by.version).execute(&mut *tx).await?;
        if finished.rows_affected() == 0 {
            return Ok(Outcome::Done);
        }
        if save(&mut tx, id, answer.guesses).await? && active {
            sqlx::query(
                "WITH changed AS (UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 RETURNING revision)
                 UPDATE arranged_papers SET revision=(SELECT revision FROM changed) WHERE filing_id=$1 AND revision=$2"
            ).bind(id).bind(revision).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(Outcome::Done)
    }
}
