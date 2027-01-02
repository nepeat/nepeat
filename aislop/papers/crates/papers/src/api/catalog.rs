use super::{GONE, Home, INVALID, Result, bills, place, rates};
use crate::date::Date;
use crate::wire::{Field, Place, SURE, ToTag, parse_money};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::NaiveDate;
use page_reader::Page;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, types::Json as DbJson};
use std::collections::HashMap;

#[derive(FromRow)]
struct Row {
    id: i64,
    revision: String,
    skipped: bool,
    total: i32,
    ready: i64,
    plain: bool,
    unreadable: Option<String>,
    description: Option<String>,
    paystub: Option<Value>,
    second: Option<Value>,
    #[sqlx(json)]
    fields: Vec<Reading>,
    #[sqlx(skip)]
    lines: Vec<bills::Line>,
    #[sqlx(skip)]
    came: Option<Came>,
    /// Days that the second reading of the digital version has for a date that the first did not find.
    #[sqlx(skip)]
    offered: Vec<String>,
    #[sqlx(skip)]
    digital: Option<(i64, i32)>,
}

#[derive(Deserialize)]
struct Reading {
    field: Field,
    state: String,
    value: Option<String>,
    place: Option<Place>,
    sure: f32,
    corrected: bool,
    guessed: Option<String>,
    guessed_place: Option<Place>,
    previous: Option<String>,
    previous_place: Option<Place>,
    #[serde(skip)]
    alternative: Option<String>,
}

fn agrees(field: Field, first: &str, second: &str) -> bool {
    match field {
        Field::Amount => parse_money(first).is_some_and(|amount| parse_money(second) == Some(amount)),
        Field::Date => first == second,
        Field::Sender => {
            let name = |s: &str| {
                s.chars()
                    .filter(|c| c.is_alphanumeric())
                    .flat_map(char::to_lowercase)
                    .collect::<String>()
            };
            let first = name(first);
            !first.is_empty() && first == name(second)
        }
        _ => false,
    }
}

impl Reading {
    fn unsure(&self) -> bool {
        self.sure < SURE || self.state == "missing"
    }
}

impl Row {
    fn compare(&mut self) {
        let Some(answer) = self.second.take() else {
            return;
        };
        for field in [Field::Amount, Field::Date, Field::Sender] {
            let Some(value) = answer.get(field.name()) else {
                continue;
            };
            let second = value.as_str().filter(|s| !s.trim().is_empty());
            let Some(first) = self.fields.iter_mut().find(|f| f.field == field) else {
                if field != Field::Sender
                    && let Some(other) = second
                {
                    self.fields.push(Reading {
                        field,
                        state: "missing".into(),
                        value: None,
                        place: None,
                        sure: 0.,
                        corrected: false,
                        guessed: None,
                        guessed_place: None,
                        previous: None,
                        previous_place: None,
                        alternative: Some(other.to_owned()),
                    });
                }
                continue;
            };
            if first.corrected || field == Field::Sender && !first.unsure() {
                continue;
            }
            let current = first.value.as_deref().filter(|s| !s.trim().is_empty());
            if current.zip(second).is_some_and(|(a, b)| agrees(field, a, b)) {
                first.sure = first.sure.max(SURE);
            } else if current.is_some() || second.is_some() {
                first.sure = first.sure.min(0.5);
                first.alternative = second.map(str::to_owned);
            }
        }
    }

    fn card(&self, detail: bool) -> Value {
        let mut card = json!({
            "id":self.id.to_string(),"pages":self.total,"ready":self.ready,"plain":self.plain,
            "title":"Untitled","date":null,"kind":"Paper"
        });
        if let Some(name) = &self.unreadable {
            card["title"] = json!(name);
            card["kind"] = json!("Unreadable");
        }
        if let Some((id, pages)) = self.digital {
            card["digital"] = json!(id.to_string());
            card["digitalPages"] = json!(pages);
        }
        let mut unsure = vec![];
        let mut fields = json!({});
        for f in &self.fields {
            let key = f.field.name();
            let ask = f.unsure();
            if ask {
                unsure.push(key.to_owned());
            }
            if let Some(value) = &f.value
                && (detail || f.field != Field::Message)
            {
                card[key] = json!(value);
            }
            if detail {
                let mut choices = vec![];
                if let Some(guess) = &f.guessed
                    && f.guessed != f.value
                {
                    choices.push(json!({"value":guess, "place":f.guessed_place.as_ref().map(place)}));
                }
                if let Some(old) = &f.previous
                    && f.previous != f.value
                    && f.previous != f.guessed
                {
                    choices.push(json!({"value":old, "place":f.previous_place.as_ref().map(place)}));
                }
                if let Some(other) = &f.alternative
                    && f.alternative != f.value
                    && !f.previous.as_deref().is_some_and(|old| agrees(f.field, old, other))
                {
                    choices.push(json!({"value":other, "place":null}));
                }
                fields[key] = json!({
                    "state": f.state, "value":f.value, "place":f.place.as_ref().map(place),
                    "corrected":f.corrected,"sure":f.sure,"unsure":ask,"choices":choices
                });
            }
        }
        if card["date"].is_null() {
            card["added"] = json!(self.came.map(|came| came.added));
            if let Some(day) = self.came.and_then(|came| came.emailed) {
                card["emailed"] = json!(day);
            }
        }
        if card["kind"] == "Paystub" {
            if detail && let Some(stub) = &self.paystub {
                card["paystub"] = stub.clone();
            }
            let priority = ["amount", "gross", "date", "sender"];
            unsure.sort_by_key(|key| priority.iter().position(|k| k == key).unwrap_or(priority.len()));
        } else {
            let said = |f: &Reading| f.field == Field::Amount && f.corrected;
            bills::add(
                &mut card,
                &self.lines,
                detail,
                self.fields.iter().any(said),
                &mut unsure,
            );
        }
        if detail && unsure.iter().any(|key| key == "amount") {
            fields["amount"]["unsure"] = json!(true);
        }
        card["unsure"] = json!(unsure);
        if detail {
            card["revision"] = json!(self.revision);
            card["fields"] = fields;
            if let Some(description) = &self.description {
                card["description"] = json!(description);
            }
        }
        card
    }
}

/// When a paper came. One without a date is placed by that, but not dated by it.
#[derive(Clone, Copy)]
pub(super) struct Came {
    added: NaiveDate,
    /// The day its email was sent.
    emailed: Option<NaiveDate>,
}

impl Came {
    pub(super) fn day(self) -> NaiveDate {
        self.emailed.unwrap_or(self.added)
    }

    pub(super) fn how(self) -> &'static str {
        if self.emailed.is_some() { "Emailed" } else { "Added" }
    }
}

/// What was split or joined came with the first of its files and with the first of their emails, and a scan with the email of
/// its digital version.
pub(super) async fn came(db: &mut PgConnection, home: &Home, ids: Option<&[i64]>) -> sqlx::Result<HashMap<i64, Came>> {
    let days: Vec<(i64, NaiveDate, Option<NaiveDate>)> = sqlx::query_as(
        "WITH own AS MATERIALIZED (
            SELECT e.filing_id,e.day FROM email_days e JOIN home_papers h ON h.id=e.filing_id WHERE h.home=$1
         ), filed AS MATERIALIZED (
            SELECT filing_id AS id,day FROM own
            UNION ALL SELECT p.filing_id,day FROM paper_pages p JOIN own ON own.filing_id=p.source_id
                WHERE p.source_id<>p.filing_id
         ), emailed AS MATERIALIZED (
            SELECT id,min(day) AS day FROM (
                SELECT id,day FROM filed
                UNION ALL SELECT v.scan,day FROM receipt_versions v JOIN filed ON filed.id=v.digital
            ) sent GROUP BY id
         )
         SELECT h.id, (coalesce(f.arrived_at, (
                SELECT min(o.arrived_at) FROM paper_pages p JOIN home_papers s ON s.id=p.source_id
                JOIN papers o ON o.id=s.paper_id WHERE p.filing_id=h.id
            )) AT TIME ZONE $2)::date, e.day
         FROM home_papers h LEFT JOIN papers f ON f.id=h.paper_id LEFT JOIN emailed e ON e.id=h.id
         WHERE h.home=$1 AND h.state='active' AND ($3::bigint[] IS NULL OR h.id=ANY($3))",
    )
    .bind(&home.name)
    .bind(&home.zone)
    .bind(ids)
    .fetch_all(db)
    .await?;
    let days = days.into_iter();
    Ok(days.map(|(id, added, emailed)| (id, Came { added, emailed })).collect())
}

/// The day of the email answers whether there is a date, unless the paper or its second reading has another day to offer.
async fn settle(db: &mut PgConnection, rows: &mut [Row]) -> Result<()> {
    let mut open = vec![];
    for row in rows.iter_mut() {
        let (id, digital) = (row.id, row.digital.map(|(id, _)| id));
        let Some(emailed) = row.came.and_then(|came| came.emailed).map(Date::from) else {
            continue;
        };
        let mut fields = row.fields.iter_mut();
        let Some(date) = fields.find(|f| f.field == Field::Date && f.value.is_none() && f.unsure()) else {
            continue;
        };
        let mut offered = date.alternative.iter().chain(&row.offered);
        if offered.all(|other| other.parse() == Ok(emailed)) {
            open.push(((id, digital), emailed, date));
        }
    }
    if open.is_empty() {
        return Ok(());
    }
    let ids: Vec<i64> = open
        .iter()
        .flat_map(|((id, digital), ..)| [Some(*id), *digital])
        .flatten()
        .collect();
    let pages: Vec<(i64, i32, DbJson<Page>, Option<String>)> = sqlx::query_as(
        "SELECT v.id,v.number,p.layout,r.text FROM visible_pages v
         JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         LEFT JOIN reread_text r ON r.filing_id=v.id AND r.number=v.number
         WHERE v.id=ANY($1) ORDER BY v.id,v.number",
    )
    .bind(ids)
    .fetch_all(db)
    .await?;
    let mut texts = HashMap::<i64, Vec<Page>>::new();
    for (id, number, DbJson(mut page), repaired) in pages {
        page.number = number as u32;
        let text = texts.entry(id).or_default();
        text.push(page);
        text.extend(repaired.map(|text| crate::tagger::plain_page(number as u32, &text)));
    }
    let home_currency = crate::home_currency().map_err(|_| super::UNAVAILABLE)?;
    for ((id, digital), emailed, date) in open {
        let only = [Some(id), digital].into_iter().flatten().all(|id| {
            let pages = texts.remove(&id).unwrap_or_default();
            let paper = ToTag {
                known: vec![],
                total: pages.len() as u32,
                pages,
                // Not the day it came, because a joined paper has pages that came later. In some zones it is tomorrow already.
                arrived: chrono::Utc::now().date_naive() + chrono::Days::new(1),
                home_currency: home_currency.clone(),
                again: false,
                images: vec![],
            };
            crate::tagger::possible_dates(&paper).iter().all(|day| *day == emailed)
        });
        if only {
            date.state = "none".into();
            date.sure = SURE;
            date.alternative = None;
        }
    }
    Ok(())
}

async fn raw_rows(db: &mut PgConnection, home: &Home, ids: Option<&[i64]>) -> Result<Vec<Row>> {
    let mut rows: Vec<Row> = sqlx::query_as(
        "SELECT p.id, p.revision, p.skipped, p.total,
            p.ready,
            coalesce(r.plain, false) AS plain, NULL::text AS unreadable,
            coalesce(f.fields, '[]'::json) AS fields,
            s.answer AS second,
            CASE WHEN $1 IS NOT NULL THEN CASE WHEN a.filing_id IS NULL THEN t.paystub ELSE a.paystub END END AS paystub,
            CASE WHEN $1 IS NOT NULL THEN (SELECT nullif(description,'') FROM home_papers WHERE id=p.id) END AS description
         FROM visible_papers p JOIN readings r ON r.id = p.reading
         LEFT JOIN taggings t ON t.id=p.tagging
         LEFT JOIN arranged_tagging a ON a.filing_id=p.id
         LEFT JOIN second_readings s ON s.filing_id=p.id
            AND s.tagging_id=CASE WHEN a.filing_id IS NULL THEN p.tagging ELSE a.line_tagging END
            AND (a.filing_id IS NULL OR (a.finished_at IS NOT NULL AND a.tagger=$3))
         LEFT JOIN (
            SELECT filing_id, json_agg(to_json(f) ORDER BY field) AS fields
            FROM (
                SELECT e.filing_id, e.field, e.state, e.value, e.sure, e.corrected,
                    -- Only one paper shows these. For all of them they take longer than the rest.
                    CASE WHEN $1 IS NOT NULL THEN e.place END AS place,
                    CASE WHEN $1 IS NOT NULL THEN e.guessed END AS guessed,
                    CASE WHEN $1 IS NOT NULL THEN e.guessed_place END AS guessed_place,
                    c.value AS previous, c.place AS previous_place
                FROM effective_fields e LEFT JOIN reread_choices c
                  ON $1::bigint[] IS NOT NULL AND c.filing_id=e.filing_id AND c.field=e.field
                WHERE $1 IS NULL OR e.filing_id = ANY($1)
            ) f
            GROUP BY filing_id
         ) f ON f.filing_id = p.id
         WHERE p.home=$2 AND ($1 IS NULL OR p.id = ANY($1))
         UNION ALL
         SELECT h.id,h.revision,true,0,0::bigint,false,h.name,
            coalesce((SELECT json_agg(to_json(e)) FROM effective_fields e WHERE e.filing_id=h.id),'[]'::json),
            NULL::jsonb,NULL::jsonb,
            CASE WHEN $1 IS NOT NULL THEN nullif(h.description,'') END
         FROM home_papers h
         WHERE h.home=$2 AND h.state='active' AND ($1 IS NULL OR h.id=ANY($1))
            AND (EXISTS (SELECT FROM receipt_versions WHERE scan=h.id)
                 OR EXISTS (SELECT FROM jobs WHERE kind IN ('paper','long') AND key=h.paper_id::text
                        AND (given_up OR tries>1 AND error IS NOT NULL)))
            AND NOT EXISTS (SELECT FROM visible_papers WHERE id=h.id)
         ORDER BY id DESC",
    )
    .bind(ids)
    .bind(&home.name)
    .bind(claude_budget::MODEL)
    // All of them are planned each time. The plan that is kept is for one paper.
    .persistent(ids.is_some())
    .fetch_all(&mut *db)
    .await?;
    let mut lines = bills::lines(db, &home.name, ids).await?;
    let came = came(db, home, ids).await?;
    for row in &mut rows {
        row.compare();
        row.came = came.get(&row.id).copied();
        row.lines = lines.remove(&row.id).unwrap_or_default();
    }
    Ok(rows)
}

pub(super) async fn unpaired(db: &mut PgConnection, home: &Home, id: i64) -> Result<Value> {
    let mut rows = raw_rows(db, home, Some(&[id])).await?;
    settle(db, &mut rows).await?;
    Ok(rows.pop().ok_or(GONE)?.card(true))
}

async fn rows(db: &mut PgConnection, home: &Home, ids: Option<&[i64]>) -> Result<Vec<Row>> {
    let mut rows = paired_rows(db, home, ids).await?;
    settle(db, &mut rows).await?;
    Ok(rows)
}

async fn paired_rows(db: &mut PgConnection, home: &Home, ids: Option<&[i64]>) -> Result<Vec<Row>> {
    let links = super::versions::links(db, &home.name).await?;
    let expanded = ids.map(|ids| {
        let mut all = ids.to_vec();
        all.extend(links.iter().filter_map(|(&d, s)| ids.contains(s).then_some(d)));
        all
    });
    let mut rows = raw_rows(db, home, expanded.as_deref()).await?;
    if links.is_empty() {
        return Ok(rows);
    }
    let mut copies = HashMap::new();
    rows.retain_mut(|row| {
        if let Some(scan) = links.get(&row.id)
            && ids.is_none_or(|ids| !ids.contains(&row.id))
        {
            copies.insert(*scan, (row.id, row.total, std::mem::take(&mut row.fields)));
            return false;
        }
        true
    });
    for row in &mut rows {
        let Some((id, pages, fields)) = copies.remove(&row.id) else {
            continue;
        };
        row.digital = Some((id, pages));
        for mut field in fields {
            if !matches!(
                field.field.name(),
                "number" | "date" | "sender" | "amount" | "kind" | "title"
            ) {
                continue;
            }
            if field.field == Field::Date && field.value.is_none() && !field.corrected {
                row.offered.extend(field.alternative.take());
            }
            let existing = row.fields.iter_mut().find(|f| f.field == field.field);
            if existing
                .as_ref()
                .is_some_and(|f| f.corrected || f.value.is_some() && !field.corrected)
                || field.value.is_none() && !field.corrected
            {
                continue;
            }
            field.place = None;
            field.guessed_place = None;
            field.previous_place = None;
            if let Some(old) = existing {
                *old = field;
            } else {
                row.fields.push(field);
            }
        }
    }
    Ok(rows)
}

pub(super) async fn title(db: &mut PgConnection, home: &Home, id: i64) -> Result<String> {
    let row = rows(db, home, Some(&[id])).await?.pop().ok_or(GONE)?;
    Ok(row.card(false)["title"].as_str().ok_or(GONE)?.to_owned())
}

pub(super) async fn detail(db: &mut PgConnection, home: &Home, id: i64) -> Result<Value> {
    Ok(rows(db, home, Some(&[id])).await?.pop().ok_or(GONE)?.card(true))
}

pub(super) async fn details(db: &mut PgConnection, home: &Home, ids: &[i64]) -> Result<HashMap<i64, Value>> {
    Ok(rows(db, home, Some(ids))
        .await?
        .into_iter()
        .map(|row| (row.id, row.card(true)))
        .collect())
}

pub(super) async fn review_summary(db: &mut PgConnection, home: &Home, selected: Option<&[i64]>) -> Result<Value> {
    let mut papers = 0;
    let mut questions = 0;
    let mut other = vec![];
    for row in rows(db, home, None).await? {
        let check = selected.is_some_and(|ids| !ids.contains(&row.id));
        let card = row.card(check);
        if !row.skipped
            && let Some(keys) = card["unsure"].as_array().filter(|keys| !keys.is_empty())
        {
            papers += 1;
            questions += keys.len();
        }
        if check {
            other.push(crate::files::sha256(&serde_json::to_vec(&(row.skipped, card)).unwrap()));
        }
    }
    Ok(json!({"unsure":papers,"questions":questions,"other":crate::files::sha256(&other.concat().into_bytes())}))
}

pub(super) async fn catalog_transaction(home: &Home) -> sqlx::Result<sqlx::Transaction<'static, sqlx::Postgres>> {
    let mut tx = home.pool.begin().await?;
    sqlx::query("SET LOCAL jit = off").execute(&mut *tx).await?;
    Ok(tx)
}

pub(super) async fn cards(home: &Home, ids: &[i64], detail: bool) -> Result<Vec<Value>> {
    let today = home.today().await?;
    let mut tx = catalog_transaction(home).await?;
    let mut cards: Vec<_> = rows(&mut tx, home, Some(ids))
        .await?
        .iter()
        .map(|row| row.card(detail))
        .collect();
    rates::estimate(&mut tx, &mut cards, today).await?;
    tx.commit().await?;
    Ok(cards)
}

/// All papers of the home, as short as in the catalog.
pub(super) async fn every(home: &Home) -> Result<Vec<Value>> {
    let mut tx = catalog_transaction(home).await?;
    let cards = every_in(&mut tx, home).await?;
    tx.commit().await?;
    Ok(cards)
}

pub(super) async fn every_in(db: &mut PgConnection, home: &Home) -> Result<Vec<Value>> {
    Ok(rows(db, home, None).await?.iter().map(|row| row.card(false)).collect())
}

pub(super) async fn paper(State(home): State<Home>, Path(id): Path<i64>) -> Result<Json<Value>> {
    let reread = super::reread::status(&home, id).await?;
    let mut paper = cards(&home, &[id], true).await?.pop().ok_or(GONE)?;
    if let Some(reread) = reread {
        paper["reread"] = reread;
    }
    let sources: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',s.id::text,'name',s.name)
         FROM visible_pages v JOIN home_papers s ON v.source_id=s.id
         WHERE v.home=$1 AND v.id=$2 AND v.source_id<>v.id GROUP BY s.id ORDER BY min(v.number)",
    )
    .bind(&home.name)
    .bind(id)
    .fetch_all(&home.pool)
    .await?;
    if !sources.is_empty() {
        paper["sources"] = json!(sources);
    }
    let photos: Vec<(i32, i32)> =
        sqlx::query_as("SELECT number,page FROM visible_photos WHERE home=$1 AND id=$2 ORDER BY page,number")
            .bind(&home.name)
            .bind(id)
            .fetch_all(&home.pool)
            .await?;
    if !photos.is_empty() {
        let (photos, pages): (Vec<_>, Vec<_>) = photos.into_iter().unzip();
        if photos != pages {
            paper["joined"] = json!(true);
            paper["photoPages"] = json!(pages);
        }
        paper["photos"] = json!(photos);
    }
    let through: Option<Option<String>> = sqlx::query_scalar(
        "SELECT u.through FROM uploads u JOIN upload_parts p USING(job) WHERE u.home=$1 AND p.filing_id=$2
         ORDER BY u.created,u.job LIMIT 1",
    )
    .bind(&home.name)
    .bind(id)
    .fetch_optional(&home.pool)
    .await?;
    if let Some(Some(through)) = through {
        paper["through"] = json!(through);
    }
    Ok(Json(paper))
}

pub(super) async fn catalog(
    State(home): State<Home>,
    signed: Option<axum::Extension<sign_in::SignedIn>>,
    headers: HeaderMap,
) -> Result<Response> {
    let admin = signed.as_ref().is_some_and(|person| person.is_admin());
    let inventory = signed.is_some() && home.inventory.is_some();
    let profile = signed.map_or_else(|| "local".to_owned(), |person| person.login_id().to_string());
    let today: NaiveDate = home.today().await?;
    let mut tx = catalog_transaction(&home).await?;
    let mut papers = vec![];
    let mut queue = vec![];
    let mut ids = vec![];
    let mut keys = vec![];
    for row in rows(&mut tx, &home, None).await? {
        let card = row.card(false);
        if !row.skipped {
            // The queue asks about one thing on a paystub at a time.
            let most = if card["kind"] == "Paystub" { 1 } else { usize::MAX };
            for key in card["unsure"].as_array().unwrap().iter().take(most) {
                queue.push(json!({"id":card["id"], "key":key}));
                ids.push(row.id);
                keys.push(key.as_str().unwrap().to_owned());
            }
        }
        papers.push(card);
    }
    sqlx::query("INSERT INTO review(home) VALUES($1) ON CONFLICT DO NOTHING")
        .bind(&home.name)
        .execute(&mut *tx)
        .await?;
    let (through, seen): (i64, i64) = sqlx::query_as("SELECT through, seen FROM review WHERE home=$1 FOR UPDATE")
        .bind(&home.name)
        .fetch_one(&mut *tx)
        .await?;
    let newest: i64 = sqlx::query_scalar(
        "WITH pending AS (SELECT * FROM unnest($1::bigint[], $2::text[]) AS q(filing_id, field)),
         fresh AS (INSERT INTO questions SELECT *, $3::bigint FROM pending ON CONFLICT DO NOTHING RETURNING watermark)
         SELECT greatest(coalesce((SELECT max(watermark) FROM fresh),0),
                coalesce((SELECT max(watermark) FROM pending JOIN questions USING(filing_id,field)),0))",
    )
    .bind(ids)
    .bind(keys)
    .bind(through + 1)
    .fetch_one(&mut *tx)
    .await?;
    if newest > through {
        sqlx::query("UPDATE review SET through = $1 WHERE home=$2")
            .bind(newest)
            .bind(&home.name)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let mut db = home.pool.acquire().await?;
    rates::estimate(&mut db, &mut papers, today).await?;
    let body = serde_json::to_vec(&json!({
        "today":today,"through":newest.to_string(),"unseen":newest>seen,"papers":papers,"queue":queue,
        "admin":admin,"inventory":inventory,"profile":profile,"purgeEnabled":crate::retention::enabled()
    }))
    .map_err(|_| super::UNAVAILABLE)?;
    let tag = format!("W/\"{}\"", crate::files::sha256(&body));
    if headers.get(header::IF_NONE_MATCH).is_some_and(|v| v == tag.as_str()) {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response());
    }
    Ok(([(header::CONTENT_TYPE, "application/json"), (header::ETAG, &tag)], body).into_response())
}

#[derive(Deserialize)]
pub(super) struct Seen {
    through: String,
}

pub(super) async fn seen(State(home): State<Home>, Json(body): Json<Seen>) -> Result<StatusCode> {
    let through = body.through.parse::<i64>().map_err(|_| INVALID)?;
    let updated = sqlx::query("UPDATE review SET seen = greatest(seen, $1) WHERE $1 BETWEEN 0 AND through AND home=$2")
        .bind(through)
        .bind(&home.name)
        .execute(&home.pool)
        .await?;
    if updated.rows_affected() == 0 {
        return Err(INVALID);
    }
    Ok(StatusCode::NO_CONTENT)
}
