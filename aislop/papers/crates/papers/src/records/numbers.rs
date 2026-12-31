use crate::tagger;
use sqlx::{FromRow, PgPool, types::Json};

#[derive(Debug, Default, PartialEq)]
pub(super) struct Counts {
    pub checked: usize,
    pub existing: usize,
    pub corrected: usize,
    pub found: usize,
}

#[derive(FromRow)]
struct Paper {
    id: i64,
    revision: String,
    tagging: Option<i64>,
    arranged: bool,
    existing: bool,
    corrected: bool,
}

pub(super) async fn check(pool: &PgPool, apply: bool) -> sqlx::Result<Counts> {
    let papers: Vec<Paper> = sqlx::query_as(
        "SELECT p.id,p.revision,p.tagging,a.filing_id IS NOT NULL AS arranged,
                n.field IS NOT NULL AS existing,coalesce(n.corrected,false) AS corrected
         FROM visible_papers p JOIN effective_fields k ON k.filing_id=p.id AND k.field='kind'
         LEFT JOIN effective_fields n ON n.filing_id=p.id AND n.field='number'
         LEFT JOIN taggings t ON t.id=p.tagging LEFT JOIN arranged_tagging a ON a.filing_id=p.id
         WHERE k.value IN ('Bill','Receipt') AND p.ready=p.total
           AND (a.finished_at IS NOT NULL OR (a.filing_id IS NULL AND NOT t.retry))
           AND NOT EXISTS (SELECT FROM home_papers h JOIN home_papers o ON o.paper_id=h.paper_id AND o.id<>h.id WHERE h.id=p.id)
         ORDER BY p.id",
    )
    .fetch_all(pool)
    .await?;
    let mut counts = Counts::default();
    for paper in papers {
        counts.checked += 1;
        if paper.corrected {
            counts.corrected += 1;
            continue;
        }
        if paper.existing {
            counts.existing += 1;
            continue;
        }
        let input = super::arranged::input(&mut *pool.acquire().await?, paper.id, crate::wire::dollars()).await?;
        let Some(number) = tagger::printed_number(&input.pages, None) else {
            continue;
        };
        if apply {
            let mut tx = pool.begin().await?;
            let locked = sqlx::query(
                "UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 AND revision=$2 AND state='active'",
            )
            .bind(paper.id)
            .bind(paper.revision)
            .execute(&mut *tx)
            .await?;
            if locked.rows_affected() == 0 {
                continue;
            }
            let insert = if paper.arranged {
                sqlx::query(
                    "INSERT INTO arranged_guesses(filing_id,field,state,value,place,sure)
                     VALUES($1,'number','found',$2,$3,$4) ON CONFLICT DO NOTHING",
                )
                .bind(paper.id)
            } else {
                sqlx::query(
                    "INSERT INTO guesses(tagging_id,field,state,value,place,sure)
                     VALUES($1,'number','found',$2,$3,$4) ON CONFLICT DO NOTHING",
                )
                .bind(paper.tagging)
            };
            let saved = insert
                .bind(number.value)
                .bind(number.place.map(Json))
                .bind(number.sure)
                .execute(&mut *tx)
                .await?;
            if saved.rows_affected() == 0 {
                continue;
            }
            tx.commit().await?;
        }
        counts.found += 1;
    }
    Ok(counts)
}
