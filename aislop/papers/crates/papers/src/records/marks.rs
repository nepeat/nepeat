//! Where a value or the line of a bill stands is kept in parts of the picture that was read. A photo that becomes a scan
//! is another picture, so what people and Sonnet found on the photo moves along, and the line of a bill stays the same
//! line. It happens together with the first guesses for the scan, because the photo is shown until then.

use super::{Records, Trouble, read::understood};
use crate::{reader, wire::About};
use axum::body::Bytes;
use page_reader::Quad;
use sqlx::{FromRow, PgConnection, types::Json};

#[derive(FromRow, serde::Serialize, PartialEq)]
pub(super) struct Mark {
    /// The table and the column.
    kind: String,
    id: i64,
    number: i32,
    field: String,
    pub page: i32,
    pub quad: Json<Quad>,
    /// Where it is on the scan, if the scan shows it.
    #[sqlx(skip)]
    #[serde(skip)]
    pub to: Option<Quad>,
}

impl Mark {
    pub fn belongs_to(&self, tagging: i64) -> bool {
        self.id == tagging && matches!(self.kind.split_once('.').unwrap().0, "guesses" | "bills" | "bill_lines")
    }

    pub fn copy_to(&mut self, tagging: i64) {
        self.id = tagging;
    }
}

pub(super) async fn all(db: &mut PgConnection, paper: i64, tagging: Option<i64>) -> sqlx::Result<Vec<Mark>> {
    sqlx::query_as(
            "WITH found AS (
                SELECT 'lines.place' AS kind,id,0 AS number,'' AS field,(place->>'page')::integer AS page,place
                FROM lines WHERE paper_id=$1
                UNION ALL SELECT 'guesses.place',tagging_id,0,field,(place->>'page')::integer,place FROM guesses WHERE tagging_id=$2
                UNION ALL SELECT 'bills.total_place',tagging_id,0,'',(total_place->>'page')::integer,total_place FROM bills WHERE tagging_id=$2
                UNION ALL SELECT 'bills.unread',tagging_id,(n-1)::integer,'',(place->>'page')::integer,place FROM bills
                CROSS JOIN LATERAL jsonb_array_elements(unread) WITH ORDINALITY AS u(place,n) WHERE tagging_id=$2
                UNION ALL SELECT 'lines.amount_place',id,0,'',(place->>'page')::integer,amount_place FROM lines WHERE paper_id=$1
                UNION ALL SELECT 'bill_lines.place',b.tagging_id,b.number,'',(l.place->>'page')::integer,b.place
                FROM bill_lines b JOIN lines l ON l.id=b.line_id WHERE l.paper_id=$1
                UNION ALL SELECT 'bill_lines.amount_place',b.tagging_id,b.number,'',(l.place->>'page')::integer,b.amount_place
                FROM bill_lines b JOIN lines l ON l.id=b.line_id WHERE l.paper_id=$1
                UNION ALL SELECT 'line_corrections.place',c.id,0,'',(l.place->>'page')::integer,c.place
                FROM line_corrections c JOIN lines l ON l.id=c.line_id WHERE l.paper_id=$1
                UNION ALL SELECT 'corrections.place',id,0,'',(place->>'page')::integer,place FROM corrections WHERE paper_id=$1
                UNION ALL SELECT 'corrections.place',c.id,0,'',p.source_page,c.place FROM corrections c
                JOIN paper_pages p ON p.filing_id=c.derived_id AND p.number=(c.place->>'page')::integer
                JOIN home_papers s ON s.id=p.source_id WHERE s.paper_id=$1
                UNION ALL SELECT 'arranged_guesses.place',g.filing_id,0,g.field,p.source_page,g.place FROM arranged_guesses g
                JOIN paper_pages p ON p.filing_id=g.filing_id AND p.number=(g.place->>'page')::integer
                JOIN home_papers s ON s.id=p.source_id WHERE s.paper_id=$1
                UNION ALL SELECT 'reread_choices.place',g.filing_id,0,g.field,p.source_page,g.place FROM reread_choices g
                JOIN paper_pages p ON p.filing_id=g.filing_id AND p.number=(g.place->>'page')::integer
                JOIN home_papers s ON s.id=p.source_id WHERE s.paper_id=$1
             )
             SELECT kind,id,number,field,page,place->'quad' AS quad FROM found
             WHERE place->'quad' IS NOT NULL ORDER BY page,kind,id,number,field",
        )
        .bind(paper)
        .bind(tagging)
        .fetch_all(db)
        .await
}

pub(super) async fn remap(
    http: &reqwest::Client,
    url: &str,
    file: &Bytes,
    page: u32,
    quads: &[Quad],
    from_scan: bool,
    saved: &str,
) -> Result<Vec<Quad>, Trouble> {
    let places = serde_json::to_vec(quads).map_err(|error| Trouble::Failed(error.to_string()))?;
    let layout = serde_json::to_vec(&(from_scan, saved)).map_err(|error| Trouble::Failed(error.to_string()))?;
    let body = reader::together(&[places.as_slice(), layout.as_slice(), file.as_ref()]);
    let sent = http.post(format!("{url}/remap?page={page}")).body(body).send().await;
    let (by, moved): (About, Vec<Option<Quad>>) = understood("the reader", sent).await?;
    if by != reader::about() || moved.len() != quads.len() {
        return Err(Trouble::Failed("Unexpected places or reader version".into()));
    }
    moved
        .into_iter()
        .map(|q| {
            q.filter(valid)
                .ok_or_else(|| Trouble::Failed("The scan would lose a saved place".into()))
        })
        .collect()
}

pub(super) fn valid(quad: &Quad) -> bool {
    let [a, b, c, d] = quad;
    quad.iter().flatten().all(|x| (0.0..=1.0).contains(x))
        && (c[0] - a[0]) * (d[1] - b[1]) > (c[1] - a[1]) * (d[0] - b[0])
}

impl Records {
    /// What has to move when this reading takes the place of the one that is shown.
    pub(super) async fn moved(&self, paper: i64, reading: i64) -> Result<Vec<Mark>, Trouble> {
        let versions: Option<(String,String)> = sqlx::query_as(
            "SELECT shown.version,new.version FROM source_readings s JOIN readings shown ON shown.id=s.id JOIN readings new ON new.id=$2
             WHERE s.paper_id=$1 AND shown.reader=new.reader AND shown.reader='pp-ocrv6-small'
               AND (shown.version IN ('1','2') AND new.version NOT IN ('1','2')
                    OR shown.version IN ('3','4') AND new.version='5'
                    OR shown.version='5' AND EXISTS (
                        SELECT FROM pages a LEFT JOIN pages b ON b.reading_id=new.id AND b.number=a.number
                        WHERE a.reading_id=shown.id AND a.layout ? 'scan'
                          AND a.layout->>'scan' IS DISTINCT FROM b.layout->>'scan'))"
        )
        .bind(paper)
        .bind(reading)
        .fetch_optional(&self.store.pool())
        .await?;
        let Some((from, to)) = versions else { return Ok(vec![]) };
        if from == "5" {
            return Err(Trouble::Failed(
                "The new reading would replace a saved scan with a different view".into(),
            ));
        }
        let mut marks = all(&mut *self.store.pool().acquire().await?, paper, None).await?;
        if marks.is_empty() {
            return Ok(marks);
        }
        let file = self.fetch(paper).await?;
        if page_reader::media_type(&file) == Some("application/pdf") && !page_reader::photo_group(&file) {
            return Ok(vec![]);
        }
        for marks in marks.chunk_by_mut(|a, b| a.page == b.page) {
            let quads: Vec<Quad> = marks.iter().map(|m| m.quad.0).collect();
            if to == "5" {
                let saved: String = sqlx::query_scalar(
                    "SELECT coalesce(layout->>'scan','') FROM pages WHERE reading_id=$1 AND number=$2",
                )
                .bind(reading)
                .bind(marks[0].page)
                .fetch_one(&self.store.pool())
                .await?;
                let moved = remap(
                    &self.http,
                    &self.reader,
                    &file,
                    marks[0].page as u32,
                    &quads,
                    matches!(from.as_str(), "3" | "4"),
                    &saved,
                )
                .await?;
                for (mark, to) in marks.iter_mut().zip(moved) {
                    mark.to = Some(to);
                }
                continue;
            }
            let quads = serde_json::to_string(&quads).map_err(|error| Trouble::Failed(error.to_string()))?;
            let ask = self.http.post(format!("{}/marks", self.reader));
            let ask = ask.query(&[("page", marks[0].page.to_string()), ("quads", quads)]);
            let moved: Vec<Option<Quad>> = understood("the reader", ask.body(file.clone()).send().await).await?;
            if moved.len() != marks.len() {
                return Err(Trouble::Failed("the reader lost some places".into()));
            }
            for (mark, to) in marks.iter_mut().zip(moved) {
                mark.to = to;
            }
        }
        Ok(marks)
    }
}

pub(super) async fn save(db: &mut PgConnection, marks: &[Mark]) -> sqlx::Result<u64> {
    let mut changed = 0;
    for mark in marks {
        let (table, column) = mark.kind.split_once('.').expect("a table and a column");
        let path = if column == "unread" {
            "ARRAY[$3::integer::text,'quad']"
        } else {
            "'{quad}'"
        };
        let to = match (mark.to, table) {
            (Some(_), _) => format!("jsonb_set({column},{path},$1)"),
            // The line of a bill always has a place.
            (None, "lines" | "bill_lines") => continue,
            (None, _) => "NULLIF($1::jsonb,$1)".to_owned(),
        };
        let which = match table {
            "bill_lines" => "tagging_id=$2 AND number=$3 AND $4=''",
            "guesses" => "tagging_id=$2 AND $3=0 AND field=$4",
            "bills" => "tagging_id=$2 AND $3>=0 AND $4=''",
            "arranged_guesses" | "reread_choices" => "filing_id=$2 AND $3=0 AND field=$4",
            _ => "id=$2 AND $3=0 AND $4=''",
        };
        // What somebody changed meanwhile stays as it is.
        let sql = format!("UPDATE {table} SET {column}={to} WHERE {which} AND {column}#>{path}=$5");
        changed += sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(mark.to.map(Json))
            .bind(mark.id)
            .bind(mark.number)
            .bind(&mark.field)
            .bind(mark.quad)
            .execute(&mut *db)
            .await?
            .rows_affected();
    }
    Ok(changed)
}
