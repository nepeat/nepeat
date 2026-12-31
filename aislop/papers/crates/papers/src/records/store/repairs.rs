use super::*;
use crate::{records::arranged, wire::About};

#[derive(Default, Debug, PartialEq)]
pub(in crate::records) struct DateChanges {
    pub months: Vec<i64>,
    pub years: Vec<i64>,
    pub corrected: Vec<i64>,
}

#[derive(FromRow)]
struct Dated {
    id: i64,
    revision: String,
    reading: i64,
    tagging: Option<i64>,
    made: Option<DateTime<Utc>>,
    arranged: bool,
    tax_form: bool,
    value: Option<String>,
    corrected: bool,
    paystub: Option<Json<crate::wire::Paystub>>,
}

#[derive(Default)]
pub(in crate::records) struct PaySlips {
    pub recognized: usize,
    pub proved: usize,
    pub failed: BTreeMap<String, usize>,
    /// Papers whose corrected net pay is another than the proved one. The correction stays.
    pub differs: Vec<i64>,
}

impl Store {
    pub(in crate::records) async fn check_pay_slips(&self, currency: &str, apply: bool) -> sqlx::Result<PaySlips> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            reading: i64,
            tagging: Option<i64>,
            made_at: Option<DateTime<Utc>>,
            corrected: bool,
            net: Option<String>,
        }
        let candidates: Vec<Candidate> = sqlx::query_as(
            "SELECT v.id,v.revision,v.reading,t.id AS tagging,t.made_at,coalesce(n.corrected,false) AS corrected,n.value AS net
             FROM visible_papers v JOIN home_papers h ON h.id=v.id
             LEFT JOIN arranged_tagging a ON a.filing_id=v.id
             LEFT JOIN taggings t ON a.filing_id IS NULL AND t.id=v.tagging
             JOIN effective_fields k ON k.filing_id=v.id AND k.field='kind' AND k.value='Statement'
             LEFT JOIN effective_fields n ON n.filing_id=v.id AND n.field='amount'
             WHERE v.total=1 AND v.ready=1 AND (a.finished_at IS NOT NULL OR NOT t.retry)
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE (c.filing_id=v.id OR c.paper_id=h.paper_id) AND c.field='kind')
             -- New guesses for a file change the revision of all its papers, so those with their own come first.
             ORDER BY t.id IS NOT NULL,v.id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut report = PaySlips::default();
        // The homes that have the same file share its guesses.
        let mut saved = std::collections::HashSet::new();
        for candidate in candidates {
            let id = candidate.id;
            let paper = arranged::input(&mut *self.pool.acquire().await?, id, currency.to_owned()).await?;
            let Some((slip, stub)) = crate::tagger::pay_slip(&paper) else {
                continue;
            };
            let failed = stub.failed.clone();
            let net = slip.iter().find(|g| g.field == Field::Amount && !g.unsure());
            let differs = candidate.corrected && net.is_some_and(|g| g.value != candidate.net);
            if apply {
                let adp = stub.adp;
                let mut tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "pay-slip".into(),
                        version: "3".into(),
                    },
                    guesses: Vec::new(),
                    retry: false,
                    bill: None,
                    paystub: Some(stub),
                };
                if let Some((tagging, made_at)) = candidate.tagging.zip(candidate.made_at) {
                    if saved.insert(tagging) {
                        tagged.guesses = self.guesses_for(tagging).await?;
                        crate::tagger::merge_pay_slip(&mut tagged.guesses, slip.into_iter(), adp);
                        self.add_guesses(candidate.reading, &tagged, made_at).await?;
                    }
                } else {
                    let mut tx = self.pool.begin().await?;
                    let changed = sqlx::query(
                        "UPDATE home_papers SET revision=gen_random_uuid()::text
                         WHERE id=$1 AND revision=$2 AND state='active'",
                    )
                    .bind(id)
                    .bind(candidate.revision)
                    .execute(&mut *tx)
                    .await?;
                    if changed.rows_affected() == 0 {
                        continue;
                    }
                    let fields: Vec<Json<Guess>> =
                        sqlx::query_scalar("SELECT to_jsonb(g) FROM arranged_guesses g WHERE filing_id=$1")
                            .bind(id)
                            .fetch_all(&mut *tx)
                            .await?;
                    tagged.guesses = fields.into_iter().map(|g| g.0).collect();
                    crate::tagger::merge_pay_slip(&mut tagged.guesses, slip.into_iter(), adp);
                    arranged::save_fields(&mut tx, id, tagged).await?;
                    tx.commit().await?;
                }
            }
            report.recognized += 1;
            report.proved += usize::from(failed.is_empty());
            for check in failed {
                *report.failed.entry(check).or_default() += 1;
            }
            if differs {
                report.differs.push(id);
            }
        }
        report.differs.sort_unstable();
        Ok(report)
    }

    pub(in crate::records) async fn check_references(&self, currency: &str, apply: bool) -> sqlx::Result<Vec<i64>> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            reading: i64,
            made_at: Option<DateTime<Utc>>,
        }
        let candidates = sqlx::query_as::<_, Candidate>(
            "SELECT DISTINCT ON (v.reading,a.filing_id) v.id,v.revision,v.reading,t.made_at
             FROM visible_papers v JOIN home_papers h ON h.id=v.id
             LEFT JOIN arranged_tagging a ON a.filing_id=v.id
             LEFT JOIN taggings t ON a.filing_id IS NULL AND t.id=v.tagging
             JOIN effective_fields g ON g.filing_id=v.id AND g.field='kind' AND g.value NOT IN ('Reference','Postcard')
             WHERE (a.finished_at IS NOT NULL OR NOT t.retry AND t.tagger<>'pay-slip')
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE (c.filing_id=v.id OR c.paper_id=h.paper_id)
                               AND c.field IN ('kind','amount','due'))
               AND NOT EXISTS (SELECT FROM visible_bill_lines b WHERE b.filing_id=v.id AND b.corrected)
               AND NOT EXISTS (SELECT FROM lines b JOIN current_line_corrections c ON c.line_id=b.id WHERE b.paper_id=h.paper_id)
             ORDER BY v.reading,a.filing_id,v.id",
        ).fetch_all(&self.pool).await?;
        let mut references = vec![];
        for row in candidates {
            let mut db = self.pool.acquire().await?;
            let paper = arranged::input(&mut db, row.id, currency.to_owned()).await?;
            let Some(mut guesses) = crate::tagger::reference(&paper) else {
                continue;
            };
            if apply {
                let old: Vec<Json<Guess>> = sqlx::query_scalar(
                    "SELECT to_jsonb(e) FROM effective_fields e WHERE filing_id=$1
                     AND field IN ('date','sender') AND state='found' AND NOT corrected",
                )
                .bind(row.id)
                .fetch_all(&mut *db)
                .await?;
                drop(db);
                for Json(previous) in old {
                    if !guesses.iter().any(|g| g.field == previous.field && g.value.is_some()) {
                        guesses.retain(|g| g.field != previous.field);
                        guesses.push(previous);
                    }
                }
                let tagged = Tagged {
                    choices: vec![],
                    by: crate::tagger::about(),
                    guesses,
                    retry: false,
                    bill: None,
                    paystub: None,
                };
                if let Some(made) = row.made_at {
                    self.add_guesses(row.reading, &tagged, made).await?;
                } else {
                    let mut tx = self.pool.begin().await?;
                    let changed = sqlx::query(
                        "UPDATE home_papers SET revision=gen_random_uuid()::text
                         WHERE id=$1 AND revision=$2 AND state='active'",
                    )
                    .bind(row.id)
                    .bind(row.revision)
                    .execute(&mut *tx)
                    .await?;
                    if changed.rows_affected() == 0 {
                        continue;
                    }
                    arranged::save(&mut tx, row.id, &paper, tagged).await?;
                    tx.commit().await?;
                }
            }
            references.push(row.id);
        }
        Ok(references)
    }

    pub(in crate::records) async fn check_discounts(&self, currency: &str, apply: bool) -> sqlx::Result<Vec<i64>> {
        #[derive(FromRow)]
        struct Candidate {
            id: i64,
            revision: String,
            tagging: i64,
            reading: Option<i64>,
            made_at: DateTime<Utc>,
            value: String,
        }
        let candidates = sqlx::query_as::<_, Candidate>(
            "SELECT p.id,p.revision,t.id AS tagging,CASE WHEN a.filing_id IS NULL THEN t.reading_id END AS reading,
                    t.made_at,f.value
             FROM visible_papers p JOIN home_papers h ON h.id=p.id
             LEFT JOIN arranged_tagging a ON a.filing_id=p.id
             JOIN taggings t ON t.id=coalesce(a.line_tagging,p.tagging)
             JOIN bills b ON b.tagging_id=t.id
             JOIN effective_fields f ON f.filing_id=p.id AND f.field='amount' AND f.value IS NOT NULL AND NOT f.corrected
             WHERE p.ready=p.total AND NOT t.retry AND b.difference<>0 AND t.paystub IS NULL
               AND (a.filing_id IS NULL OR (a.finished_at IS NOT NULL AND a.line_pages>=p.total))
               AND NOT EXISTS (SELECT FROM current_corrections c WHERE c.paper_id=h.paper_id AND c.field='amount')
               AND NOT EXISTS (SELECT FROM visible_bill_lines l WHERE l.filing_id=p.id AND l.corrected)
               AND NOT EXISTS (SELECT FROM lines l JOIN current_line_corrections c ON c.line_id=l.id WHERE l.paper_id=h.paper_id)
             ORDER BY p.id",
        ).fetch_all(&self.pool).await?;
        let mut changed = vec![];
        for c in candidates {
            let mut tx = self.pool.begin().await?;
            let paper = arranged::input(&mut tx, c.id, currency.to_owned()).await?;
            let Some(bill) = self
                .bill(c.tagging)
                .await?
                .filter(|b| b.told().as_ref() == Some(&c.value))
            else {
                continue;
            };
            let Some(bill) = crate::tagger::repair_discounts(&paper, bill) else {
                continue;
            };
            if apply {
                let locked = sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 AND revision=$2 AND state='active'")
                    .bind(c.id).bind(c.revision).execute(&mut *tx).await?;
                if locked.rows_affected() == 0 {
                    continue;
                }
                let mut tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "discounts".into(),
                        version: "1".into(),
                    },
                    guesses: vec![],
                    retry: false,
                    bill: Some(bill),
                    paystub: None,
                };
                if let Some(reading) = c.reading {
                    tagged.guesses = self.guesses_for(c.tagging).await?;
                    Self::save_guesses(&mut tx, reading, &tagged, c.made_at, None).await?;
                } else {
                    arranged::save_lines(&mut tx, c.id, &paper, &tagged).await?;
                }
                tx.commit().await?;
            }
            changed.push(c.id);
        }
        Ok(changed)
    }

    pub(in crate::records) async fn check_dates(&self, currency: &str, apply: bool) -> sqlx::Result<DateChanges> {
        let papers: Vec<Dated> = sqlx::query_as(
            "SELECT p.id,p.revision,p.reading,p.tagging,t.made_at AS made,a.filing_id IS NOT NULL AS arranged,
                    f.value,coalesce(f.corrected,false) AS corrected,t.paystub,
                    EXISTS (SELECT FROM effective_fields k WHERE k.filing_id=p.id AND k.field='kind' AND k.value='Tax form') AS tax_form
             FROM visible_papers p LEFT JOIN taggings t ON t.id=p.tagging
             LEFT JOIN arranged_tagging a ON a.filing_id=p.id
             LEFT JOIN effective_fields f ON f.filing_id=p.id AND f.field='date'
             WHERE p.ready=p.total AND (a.finished_at IS NOT NULL OR (a.filing_id IS NULL AND NOT t.retry))
               AND ((f.value IS NULL AND NOT coalesce(f.corrected,false)) OR f.value LIKE '____-__-01')
             ORDER BY p.id",
        )
        .fetch_all(&self.pool)
        .await?;
        let mut changes = DateChanges::default();
        for p in papers {
            let input = arranged::input(&mut *self.pool.acquire().await?, p.id, currency.to_owned()).await?;
            let Some(date) = crate::tagger::printed_date(&input) else {
                continue;
            };
            let Some(value) = date.value.as_deref().filter(|s| s.len() < 10 && !date.unsure()) else {
                continue;
            };
            if p.tax_form && value.len() == 4 {
                continue;
            }
            if let Some(old) = &p.value {
                if !old.starts_with(value) || (value.len() == 4 && !old.ends_with("-01-01")) {
                    continue;
                }
                if p.corrected {
                    if value.len() == 7 {
                        changes.corrected.push(p.id);
                    }
                    continue;
                }
            }
            if value.len() == 7 {
                changes.months.push(p.id);
            } else {
                changes.years.push(p.id);
            }
            if !apply {
                continue;
            }
            if p.arranged {
                let mut tx = self.pool.begin().await?;
                let locked = sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1 AND revision=$2 AND state='active'")
                    .bind(p.id).bind(p.revision).execute(&mut *tx).await?;
                if locked.rows_affected() == 1 {
                    sqlx::query(
                        "INSERT INTO arranged_guesses(filing_id,field,state,value,place,sure)
                        VALUES($1,'date','found',$2,$3,$4) ON CONFLICT(filing_id,field) DO UPDATE SET
                        state='found',value=excluded.value,place=excluded.place,sure=excluded.sure",
                    )
                    .bind(p.id)
                    .bind(value)
                    .bind(date.place.map(Json))
                    .bind(date.sure)
                    .execute(&mut *tx)
                    .await?;
                }
                tx.commit().await?;
            } else if let (Some(tagging), Some(made)) = (p.tagging, p.made) {
                let mut guesses = self.guesses_for(tagging).await?;
                guesses.retain(|g| g.field != Field::Date);
                guesses.push(date);
                let tagged = Tagged {
                    choices: vec![],
                    by: About {
                        name: "printed-date".into(),
                        version: "1".into(),
                    },
                    guesses,
                    retry: false,
                    bill: self.bill(tagging).await?,
                    paystub: p.paystub.map(|s| s.0),
                };
                self.add_guesses(p.reading, &tagged, made).await?;
            }
        }
        Ok(changes)
    }
}
