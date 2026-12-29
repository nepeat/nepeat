//! Where a value or the line of a bill stands is kept in parts of the picture that was read. A photo that becomes a scan
//! is another picture, so what people and Sonnet found on the photo moves along, and the line of a bill stays the same
//! line. It happens together with the first guesses for the scan, because the photo is shown until then.

use super::{Records, Trouble, read::understood};
use page_reader::Quad;
use sqlx::{FromRow, PgConnection, types::Json};

#[derive(FromRow)]
pub(super) struct Mark {
    /// The table and the column.
    kind: String,
    id: i64,
    number: i32,
    field: String,
    page: i32,
    quad: Json<Quad>,
    /// Where it is on the scan, if the scan shows it.
    #[sqlx(skip)]
    to: Option<Quad>,
}

impl Records {
    /// What has to move when this reading takes the place of the one that is shown.
    pub(super) async fn moved(&self, paper: i64, reading: i64) -> Result<Vec<Mark>, Trouble> {
        let mut marks: Vec<Mark> = sqlx::query_as(
            "WITH found AS (
                SELECT 'lines.place' AS kind,id,0 AS number,'' AS field,(place->>'page')::integer AS page,place
                FROM lines WHERE paper_id=$1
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
             WHERE place->'quad' IS NOT NULL AND EXISTS (
                SELECT FROM source_readings s JOIN readings shown ON shown.id=s.id JOIN readings new ON new.id=$2
                WHERE s.paper_id=$1 AND shown.reader=new.reader AND shown.reader='pp-ocrv6-small'
                  AND shown.version IN ('1','2') AND new.version NOT IN ('1','2')
             ) ORDER BY page",
        )
        .bind(paper)
        .bind(reading)
        .fetch_all(&self.store.pool())
        .await?;
        if marks.is_empty() {
            return Ok(marks);
        }
        let file = self.fetch(paper).await?;
        for marks in marks.chunk_by_mut(|a, b| a.page == b.page) {
            let quads: Vec<Quad> = marks.iter().map(|m| m.quad.0).collect();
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

pub(super) async fn save(db: &mut PgConnection, marks: &[Mark]) -> sqlx::Result<()> {
    for mark in marks {
        let (table, column) = mark.kind.split_once('.').expect("a table and a column");
        let to = match (mark.to, table) {
            (Some(_), _) => format!("jsonb_set({column},'{{quad}}',$1)"),
            // The line of a bill always has a place.
            (None, "lines" | "bill_lines") => continue,
            (None, _) => "NULLIF($1::jsonb,$1)".to_owned(),
        };
        let which = match table {
            "bill_lines" => "tagging_id=$2 AND number=$3 AND $4=''",
            "arranged_guesses" | "reread_choices" => "filing_id=$2 AND $3=0 AND field=$4",
            _ => "id=$2 AND $3=0 AND $4=''",
        };
        // What somebody changed meanwhile stays as it is.
        let sql = format!("UPDATE {table} SET {column}={to} WHERE {which} AND {column}->'quad'=$5");
        sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(mark.to.map(Json))
            .bind(mark.id)
            .bind(mark.number)
            .bind(&mark.field)
            .bind(mark.quad)
            .execute(&mut *db)
            .await?;
    }
    Ok(())
}
