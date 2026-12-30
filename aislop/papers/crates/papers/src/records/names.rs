//! The senders, makers and models that papers already has, and which of them are one and the same.

use super::store::Store;
use crate::{
    tagger::names::{self, Likeness},
    wire::{About, Field, Guess, Known, SURE, Tagged},
};
use chrono::{DateTime, Utc};
use sqlx::{FromRow, PgConnection, types::Json};
use std::collections::BTreeMap;

const FIELDS: [&str; 3] = ["sender", "maker", "model"];

fn field(name: &str) -> Option<Field> {
    names::FIELDS.into_iter().find(|f| f.name() == name)
}

/// The names on the papers of a home, without those of the paper that asks. Doubtful ones would only spread.
pub(crate) async fn known(db: &mut PgConnection, home: &str, asks: i64) -> sqlx::Result<Vec<Known>> {
    let rows: Vec<(String, String, i64, bool, Vec<String>)> = sqlx::query_as(
        "WITH f AS MATERIALIZED (
            SELECT e.filing_id,e.field,e.value,e.corrected,e.sure FROM effective_fields e JOIN home_papers h ON h.id=e.filing_id
            WHERE h.home=$1 AND h.state='active' AND h.id<>$2 AND e.value IS NOT NULL AND e.field=ANY($3))
         SELECT f.field,f.value,count(*),bool_or(f.corrected),
            coalesce(array_agg(DISTINCT k.value) FILTER (WHERE k.value IS NOT NULL),'{}')
         FROM f LEFT JOIN f k ON k.filing_id=f.filing_id AND k.field='kind'
         WHERE f.field<>'kind' AND (f.corrected OR f.sure>=$4)
         GROUP BY f.field,f.value ORDER BY f.field,f.value",
    )
    .bind(home)
    .bind(asks)
    .bind([&FIELDS[..], &["kind"]].concat())
    .bind(SURE)
    .fetch_all(db)
    .await?;
    let known = rows.into_iter().filter_map(|(name, value, papers, confirmed, kinds)| {
        Some(Known {
            field: field(&name)?,
            name: value,
            papers: papers as u32,
            confirmed,
            kinds,
        })
    });
    Ok(known.collect())
}

/// Offers what else a value can be, next to the guess itself. After a reread its earlier guesses are there already.
pub(super) async fn save_choices(db: &mut PgConnection, filing: i64, tagged: &Tagged) -> sqlx::Result<()> {
    // A question that is answered needs none of them any more.
    let sure = tagged.guesses.iter().filter(|g| !g.unsure()).map(|g| g.field.name());
    let sure: Vec<&str> = sure.filter(|name| FIELDS.contains(name)).collect();
    sqlx::query(
        "DELETE FROM reread_choices c WHERE filing_id=$1 AND field=ANY($2)
         AND NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=c.filing_id AND r.error IS NULL
                AND (r.finished_at IS NOT NULL OR r.started_at>now()-interval '7 minutes'))",
    )
    .bind(filing)
    .bind(sure)
    .execute(&mut *db)
    .await?;
    for (field, value) in &tagged.choices {
        let guess = tagged.guesses.iter().find(|g| g.field == *field);
        sqlx::query(
            "INSERT INTO reread_choices(filing_id,field,value,place) VALUES($1,$2,$3,$4)
             ON CONFLICT(filing_id,field) DO UPDATE SET value=excluded.value,place=excluded.place
             WHERE reread_choices.value=$5
                OR NOT EXISTS (SELECT FROM paper_rereads r WHERE r.filing_id=excluded.filing_id AND r.error IS NULL
                AND (r.finished_at IS NOT NULL OR r.started_at>now()-interval '7 minutes'))",
        )
        .bind(filing)
        .bind(field.name())
        .bind(value)
        .bind(guess.and_then(|g| g.place.as_ref()).map(Json))
        .bind(guess.and_then(|g| g.value.as_ref()))
        .execute(&mut *db)
        .await?;
    }
    Ok(())
}

/// One spelling that another one takes the place of.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Join {
    pub field: Field,
    pub from: String,
    pub to: String,
    pub papers: Vec<i64>,
    /// Papers on which a person wrote it. They keep it.
    pub kept: usize,
}

type Counted = (String, u32);

#[derive(Debug, Default, PartialEq)]
pub(super) struct Joins {
    pub joins: Vec<Join>,
    /// Names that only look alike, with how many papers have each.
    pub alike: Vec<(Field, Counted, Counted)>,
}

#[derive(FromRow)]
struct Row {
    id: i64,
    home: String,
    field: String,
    value: String,
    corrected: bool,
    sure: f32,
    reading: i64,
    tagging: Option<i64>,
    made: Option<DateTime<Utc>>,
    arranged: bool,
}

impl Store {
    /// The names for a file, when only one home has it. Its guesses are for every home that does.
    pub(super) async fn known_for(&self, paper: i64) -> sqlx::Result<Vec<Known>> {
        let homes: Vec<(String, i64)> = sqlx::query_as("SELECT home,id FROM home_papers WHERE paper_id=$1")
            .bind(paper)
            .fetch_all(&self.pool())
            .await?;
        match &homes[..] {
            [(home, id)] => known(&mut *self.pool().acquire().await?, home, *id).await,
            _ => Ok(vec![]),
        }
    }

    /// Joins the values that are written in more than one way, or the one that is asked for. What a person wrote stays.
    pub(super) async fn check_names(&self, chosen: Option<(Field, &str, &str)>, apply: bool) -> sqlx::Result<Joins> {
        let rows: Vec<Row> = sqlx::query_as(
            "SELECT p.id,p.home,f.field,f.value,f.corrected,f.sure,p.reading,p.tagging,t.made_at AS made,
                    a.filing_id IS NOT NULL AS arranged
             FROM visible_papers p JOIN effective_fields f ON f.filing_id=p.id
             LEFT JOIN taggings t ON t.id=p.tagging LEFT JOIN arranged_tagging a ON a.filing_id=p.id
             WHERE f.field=ANY($1) AND f.value IS NOT NULL
               AND (a.finished_at IS NOT NULL OR (a.filing_id IS NULL AND (t.id IS NULL OR NOT t.retry)))
               AND NOT EXISTS (SELECT FROM home_papers h JOIN home_papers o ON o.paper_id=h.paper_id AND o.id<>h.id WHERE h.id=p.id)
             ORDER BY p.id",
        )
        .bind(FIELDS)
        .fetch_all(&self.pool())
        .await?;
        let mut homes = BTreeMap::<String, Vec<(Field, Row)>>::new();
        for row in rows {
            if let Some(field) = field(&row.field) {
                homes.entry(row.home.clone()).or_default().push((field, row));
            }
        }
        let mut found = Joins::default();
        for rows in homes.values() {
            let known = spellings(rows);
            let groups = names::groups(&known);
            let has = |field, name: &str| known.iter().any(|k| k.field == field && k.name == name);
            let target = |field: Field, value: &str| -> Option<String> {
                let to = match chosen {
                    Some((of, from, to)) => (of == field && from == value && has(field, to)).then(|| to.to_owned()),
                    None => groups
                        .iter()
                        .find(|g| g.field == field && names::compare(field, value, &g.name) == Likeness::Same)
                        .map(|g| g.name.clone()),
                };
                to.filter(|to| to != value)
            };
            for one in &known {
                let Some(to) = target(one.field, &one.name) else {
                    continue;
                };
                let these = rows.iter().filter(|(f, r)| *f == one.field && r.value == one.name);
                let (kept, free): (Vec<_>, Vec<_>) = these.partition(|(_, r)| r.corrected);
                if !free.is_empty() {
                    found.joins.push(Join {
                        field: one.field,
                        from: one.name.clone(),
                        to,
                        papers: free.iter().map(|(_, r)| r.id).collect(),
                        kept: kept.len(),
                    });
                }
            }
            if chosen.is_none() {
                for (i, a) in groups.iter().enumerate() {
                    for b in groups[i + 1..].iter().filter(|b| b.field == a.field) {
                        if names::compare(a.field, &a.name, &b.name) != Likeness::Other {
                            let of = |k: &Known| (k.name.clone(), k.papers);
                            found.alike.push((a.field, of(a), of(b)));
                        }
                    }
                }
            }
            if apply {
                let mut papers = BTreeMap::<i64, Vec<(&Row, Field, String)>>::new();
                for (field, row) in rows.iter().filter(|(_, r)| !r.corrected) {
                    if let Some(to) = target(*field, &row.value) {
                        papers.entry(row.id).or_default().push((row, *field, to));
                    }
                }
                for changes in papers.values() {
                    self.rename(changes).await?;
                }
            }
        }
        Ok(found)
    }

    async fn rename(&self, changes: &[(&Row, Field, String)]) -> sqlx::Result<()> {
        let Some((row, ..)) = changes.first() else {
            return Ok(());
        };
        if row.arranged {
            let mut tx = self.pool().begin().await?;
            for (row, field, to) in changes {
                sqlx::query("UPDATE arranged_guesses SET value=$4 WHERE filing_id=$1 AND field=$2 AND value=$3")
                    .bind(row.id)
                    .bind(field.name())
                    .bind(&row.value)
                    .bind(to)
                    .execute(&mut *tx)
                    .await?;
            }
            sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=$1")
                .bind(row.id)
                .execute(&mut *tx)
                .await?;
            return tx.commit().await;
        }
        let (Some(tagging), Some(made)) = (row.tagging, row.made) else {
            return Ok(());
        };
        let mut guesses = self.guesses_for(tagging).await?;
        let is = |g: &&mut Guess, field: Field, from: &str| g.field == field && g.value.as_deref() == Some(from);
        for (row, field, to) in changes {
            if let Some(guess) = guesses.iter_mut().find(|g| is(g, *field, &row.value)) {
                guess.value = Some(to.clone());
            }
        }
        let paystub: Option<Json<crate::wire::Paystub>> =
            sqlx::query_scalar("SELECT paystub FROM taggings WHERE id=$1")
                .bind(tagging)
                .fetch_one(&self.pool())
                .await?;
        let tagged = Tagged {
            by: About {
                name: "names".into(),
                version: "1".into(),
            },
            guesses,
            retry: false,
            bill: self.bill(tagging).await?,
            paystub: paystub.map(|stub| stub.0),
            choices: vec![],
        };
        self.add_guesses(row.reading, &tagged, made).await
    }
}

/// How often each spelling is there. A doubtful one is joined to others, and does not count for how they are written.
fn spellings(rows: &[(Field, Row)]) -> Vec<Known> {
    let mut known = BTreeMap::<(Field, &str), Known>::new();
    for (field, row) in rows {
        let one = known.entry((*field, &row.value)).or_insert_with(|| Known {
            field: *field,
            name: row.value.clone(),
            papers: 0,
            confirmed: false,
            kinds: vec![],
        });
        one.papers += u32::from(row.corrected || row.sure >= SURE);
        one.confirmed |= row.corrected;
    }
    known.into_values().collect()
}
