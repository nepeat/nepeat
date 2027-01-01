use super::{ARRANGED, Records, TAGGED_PAGES, Trouble};
use crate::wire::{Bill, Tagged, ToTag};
use job_queue::{Outcome, Queue};
use page_reader::Page;
use sqlx::{Connection, PgConnection, PgPool, types::Json};
use std::time::Duration;

pub(super) async fn resume(pool: &PgPool, queue: &Queue) -> sqlx::Result<()> {
    let pending: Vec<i64> = sqlx::query_scalar(
        "SELECT a.filing_id FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
         WHERE h.state='active' AND (a.finished_at IS NULL OR a.line_tagging IS NULL)",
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
         WHERE h.id=ANY($1) AND h.state='active' AND (a.finished_at IS NULL OR a.line_tagging IS NULL) ORDER BY h.id",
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
        known: vec![],
        total: total as u32,
        arrived,
        home_currency,
        again: false,
        images: vec![],
        pages: layouts
            .into_iter()
            .map(|(n, Json(mut p))| {
                p.number = n as u32;
                p
            })
            .collect(),
    })
}

pub(crate) async fn save_lines(db: &mut PgConnection, id: i64, paper: &ToTag, answer: &Tagged) -> sqlx::Result<()> {
    let tagging = sqlx::query_scalar(
        "INSERT INTO taggings(filing_id,tagger,version,made_at) VALUES($1,$2,$3,clock_timestamp()) RETURNING id",
    )
    .bind(id)
    .bind(&answer.by.name)
    .bind(&answer.by.version)
    .fetch_one(&mut *db)
    .await?;
    if let Some(bill) = &answer.bill {
        super::store::save_bill(db, tagging, bill).await?;
    }
    let pages = match &answer.bill {
        None if answer.is_kind("Reference") || answer.is_kind("Photo") => paper.total,
        // None are missing, so those of later pages would be too many.
        Some(bill) if bill.adds_up() => paper.total,
        // The file may have some that the rules do not find here.
        None if answer.by.name == crate::tagger::about().name => 0,
        _ => crate::tagger::seen(paper, answer),
    };
    sqlx::query("UPDATE arranged_tagging SET line_tagging=$2,line_pages=$3 WHERE filing_id=$1")
        .bind(id)
        .bind(tagging)
        .bind(pages as i32)
        .execute(db)
        .await?;
    Ok(())
}

pub(crate) async fn save(db: &mut PgConnection, id: i64, paper: &ToTag, answer: Tagged) -> sqlx::Result<()> {
    save_lines(db, id, paper, &answer).await?;
    save_fields(db, id, answer).await
}

pub(crate) async fn save_fields(db: &mut PgConnection, id: i64, answer: Tagged) -> sqlx::Result<()> {
    sqlx::query("UPDATE arranged_tagging SET paystub=$2 WHERE filing_id=$1")
        .bind(id)
        .bind(answer.paystub.as_ref().map(Json))
        .execute(&mut *db)
        .await?;
    super::names::save_choices(db, id, &answer).await?;
    sqlx::query("DELETE FROM arranged_guesses WHERE filing_id=$1")
        .bind(id)
        .execute(&mut *db)
        .await?;
    for g in answer.guesses {
        sqlx::query("INSERT INTO arranged_guesses(filing_id,field,state,value,place,sure) VALUES($1,$2,$3,$4,$5,$6)")
            .bind(id)
            .bind(g.field.name())
            .bind(serde_json::json!(g.state).as_str().unwrap())
            .bind(g.value)
            .bind(g.place.map(Json))
            .bind(g.sure)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}

impl Records {
    async fn recover_lines(&self, id: i64, request: &str, paper: &ToTag) -> sqlx::Result<Outcome> {
        let mut local = crate::tagger::answer(paper);
        let mut tx = self.store.pool().begin().await?;
        type Found = (bool, Option<bool>, bool, Option<String>, String);
        let found: Option<Found> = sqlx::query_as(
            "SELECT coalesce(a.tagger<>$2,false) AND EXISTS (SELECT FROM arranged_guesses WHERE filing_id=a.filing_id
                 AND field='kind' AND value IN ('Bill','Receipt','Statement'))
                 AND NOT EXISTS (SELECT FROM visible_bill_lines WHERE filing_id=a.filing_id),
                (SELECT bool_and(l.sure) FROM visible_bill_lines l JOIN taggings t ON t.id=l.tagging_id
                 WHERE l.filing_id=a.filing_id AND t.tagger<>$2),
                EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=a.filing_id AND r.changes IS NOT NULL),
                (SELECT value FROM effective_fields f WHERE f.filing_id=a.filing_id AND f.field='amount'),h.home
             FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
             WHERE a.request_id=$1 AND h.state='active' AND a.finished_at IS NOT NULL AND a.line_tagging IS NULL
             FOR UPDATE OF a",
        )
        .bind(request)
        .bind(&local.by.name)
        .fetch_optional(&mut *tx)
        .await?;
        let Some((missing, better, reread, amount, home)) = found else {
            return Ok(Outcome::Done);
        };
        // What somebody better read in the file stays, unless only the lines of the rules come to a total.
        if !reread && better.is_some_and(|sure| sure || !local.bill.as_ref().is_some_and(Bill::adds_up)) {
            local.bill = None;
        }
        // An answer that was paid for is not asked for again. Without lines that fit it, those of the file are shown.
        if reread {
            local.bill = local.bill.filter(|bill| bill.adds_up() && bill.told() == amount);
        }
        let mut lines = tx.begin().await?;
        save_lines(&mut lines, id, paper, &local).await?;
        // What a person corrected stays beside the new lines, and may be one of them.
        if reread && local.bill.is_some() && crate::api::lines_miss_the_total(&mut lines, &home, id).await? {
            lines.rollback().await?;
            local.bill = None;
            save_lines(&mut tx, id, paper, &local).await?;
        } else {
            lines.commit().await?;
        }
        let ask = missing && !reread && local.bill.is_none();
        if ask {
            sqlx::query("UPDATE arranged_tagging SET request_id=gen_random_uuid()::text,retry_since=NULL,finished_at=NULL WHERE filing_id=$1")
                .bind(id).execute(&mut *tx).await?;
        }
        tx.commit().await?;
        Ok(if ask {
            Outcome::Later(Duration::ZERO)
        } else {
            Outcome::Done
        })
    }

    /// Whether one of its pages is about to get a newer text.
    async fn is_read_again(&self, id: i64) -> sqlx::Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM visible_pages v JOIN readings r ON r.id=v.reading JOIN papers p ON p.id=r.paper_id
             WHERE v.id=$1 AND r.started_at<p.read_after)",
        )
        .bind(id)
        .fetch_one(&self.store.pool())
        .await
    }

    pub(super) async fn tag_arranged(&self, id: i64) -> Result<Outcome, Trouble> {
        let pool = self.store.pool();
        let task: Option<(String, Option<f64>, Option<String>, bool)> = sqlx::query_as(
            "SELECT a.request_id,extract(epoch FROM now()-a.retry_since)::float8,a.tagger,a.finished_at IS NOT NULL
             FROM arranged_tagging a JOIN home_papers h ON h.id=a.filing_id
             WHERE h.id=$1 AND h.state='active' AND (a.finished_at IS NULL OR a.line_tagging IS NULL)",
        )
        .bind(id)
        .fetch_optional(&pool)
        .await?;
        let Some((request, age, before, recover)) = task else {
            return Ok(Outcome::Done);
        };
        let mut paper = input(&mut *pool.acquire().await?, id, self.home_currency.clone()).await?;
        if paper.pages.len() != paper.total.min(TAGGED_PAGES) as usize
            || !paper.pages.iter().zip(1..).all(|(p, n)| p.number == n)
            || self.is_read_again(id).await?
        {
            return Ok(Outcome::Later(Duration::from_secs(60)));
        }
        if recover {
            return Ok(self.recover_lines(id, &request, &paper).await?);
        }
        paper.again = age.is_some();
        let home: String = sqlx::query_scalar("SELECT home FROM home_papers WHERE id=$1")
            .bind(id)
            .fetch_one(&pool)
            .await?;
        paper.known = super::names::known(&mut *pool.acquire().await?, &home, id).await?;
        if paper.is_wordless() {
            let pages: Vec<(String, i32, String)> = sqlx::query_as(
                "SELECT f.sha256,v.source_page,coalesce(p.layout->>'scan',r.version) FROM visible_pages v JOIN readings r ON r.id=v.reading
                 LEFT JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
                 JOIN papers f ON f.id=r.paper_id WHERE v.id=$1 ORDER BY v.number",
            )
            .bind(id)
            .fetch_all(&pool)
            .await?;
            let pages: Vec<_> = pages
                .into_iter()
                .map(|(name, page, version)| (name, page as u32, version))
                .collect();
            paper.images = self.pictures(&pages).await?;
        }
        let answer = self.tag(&paper, Some(&request)).await?;
        if answer.retry {
            sqlx::query("UPDATE arranged_tagging SET retry_since=coalesce(retry_since,now()) WHERE request_id=$1 AND finished_at IS NULL")
                .bind(request).execute(&pool).await?;
            return Ok(Outcome::Later(Duration::from_secs(
                age.map_or(60, |n| (n as u64).clamp(3600, 86400)),
            )));
        }

        // The rules only help out, so what somebody better said earlier stays.
        let rules = crate::tagger::about().name;
        let first = before.is_none();
        let better = answer.by.name != rules || before.is_none_or(|name| name == rules);
        // The revision stays: a person who is changing this paper meanwhile is right, whatever the tagger says now.
        let mut tx = pool.begin().await?;
        let missing: Option<bool> = sqlx::query_scalar(
            "UPDATE arranged_tagging SET finished_at=now(),tagger=CASE WHEN $4 THEN $2 ELSE tagger END,
             version=CASE WHEN $4 THEN $3 ELSE version END WHERE request_id=$1 AND finished_at IS NULL
             RETURNING line_tagging IS NULL",
        )
        .bind(request)
        .bind(&answer.by.name)
        .bind(&answer.by.version)
        .bind(better)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(missing) = missing {
            if better {
                let check = first && super::second::automatic(&answer);
                save(&mut tx, id, &paper, answer).await?;
                if check {
                    let tagging = sqlx::query_scalar("SELECT line_tagging FROM arranged_tagging WHERE filing_id=$1")
                        .bind(id)
                        .fetch_one(&mut *tx)
                        .await?;
                    super::second::enqueue(&mut tx, id, tagging).await?;
                }
            } else if missing {
                save_lines(&mut tx, id, &paper, &answer).await?;
            }
        }
        tx.commit().await?;
        Ok(Outcome::Done)
    }
}
