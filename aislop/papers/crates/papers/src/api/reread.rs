use super::{Failure, GONE, Home, Result, UNAVAILABLE, arrange, bills, catalog, files};
use crate::{
    records::{arranged, names},
    wire::{Bill, Field, Guess, Reread, RereadResult, SONNET, Tagged, VISION_PAGES, money, parse_money},
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::StatusCode,
};
use base64::{Engine, prelude::BASE64_STANDARD};
use chrono::{DateTime, Utc};
use serde_json::Value;
use sqlx::{Connection, PgConnection, types::Json as DbJson};
use std::time::Duration;
use tokio::{sync::Semaphore, time::timeout};

/// How long a scan can wait for its turn and its pictures. With the 200 seconds that the tagger has, it ends before a tap
/// takes it for interrupted.
const PATIENCE: Duration = Duration::from_secs(150);

pub(super) async fn status(home: &Home, id: i64) -> Result<Option<Value>> {
    Ok(sqlx::query_scalar(
        "SELECT jsonb_strip_nulls(jsonb_build_object(
            'state', CASE WHEN error IS NOT NULL THEN 'failed' WHEN finished_at IS NOT NULL THEN 'done'
                          WHEN started_at < now()-interval '7 minutes' THEN 'failed' ELSE 'running' END,
            'used',used, 'day',(coalesce(finished_at,started_at) AT TIME ZONE $3)::date,
            'error',CASE WHEN finished_at IS NULL AND started_at < now()-interval '7 minutes'
                         THEN 'The scan was interrupted. Try again.' ELSE error END, 'changes',changes))
         FROM paper_rereads r JOIN home_papers h ON h.id=r.filing_id
         WHERE h.id=$1 AND h.home=$2 AND h.state='active' AND r.model=$4",
    )
    .bind(id)
    .bind(&home.name)
    .bind(&home.zone)
    .bind(SONNET)
    .fetch_optional(&home.pool)
    .await?)
}

pub(super) async fn start(State(home): State<Home>, Path(id): Path<i64>) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = home.pool.begin().await?;
    let ready: bool = sqlx::query_scalar(
        "SELECT p.total>0 AND p.total=p.ready FROM visible_papers p JOIN home_papers h ON h.id=p.id
         WHERE h.id=$1 AND h.home=$2 AND h.state='active' FOR UPDATE OF h",
    )
    .bind(id)
    .bind(&home.name)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(GONE)?;
    if !ready {
        return Err(Failure(StatusCode::CONFLICT, "Wait for the first scan to finish."));
    }
    let claim: Option<(String, DateTime<Utc>)> = sqlx::query_as(
        "INSERT INTO paper_rereads AS r(filing_id,model) VALUES($1,$2)
         ON CONFLICT (filing_id,model) DO UPDATE SET started_at=now(),finished_at=NULL,error=NULL
         WHERE NOT r.used AND (r.finished_at IS NOT NULL OR r.started_at < now()-interval '7 minutes')
         RETURNING request_id,started_at",
    )
    .bind(id)
    .bind(SONNET)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    if let Some((request_id, started)) = claim {
        let job = Job {
            home: home.clone(),
            id,
            request_id,
            started,
        };
        tokio::spawn(job.run(PATIENCE));
    }
    Ok((StatusCode::ACCEPTED, Json(status(&home, id).await?.ok_or(GONE)?)))
}

pub(super) struct Job {
    pub(super) home: Home,
    pub(super) id: i64,
    pub(super) request_id: String,
    pub(super) started: DateTime<Utc>,
}

fn jpeg(image: &image::RgbImage) -> Option<String> {
    let (w, h) = (image.width(), image.height());
    let scale = (1_150_000. / (f64::from(w) * f64::from(h)))
        .sqrt()
        .min(1568. / f64::from(w.max(h)));
    let side = |n: u32| ((scale.min(1.) * f64::from(n)) as u32).max(1);
    let image = image::imageops::thumbnail(image, side(w), side(h));
    let mut bytes = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 90)
        .encode_image(&image)
        .ok()?;
    Some(BASE64_STANDARD.encode(bytes))
}

pub(crate) fn pictures(bytes: Bytes, single: bool) -> Option<Vec<String>> {
    let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg)
        .ok()?
        .into_rgb8();
    let (w, h) = image.dimensions();
    if w.max(h) <= 1568 && w * h <= 1_150_000 {
        return Some(vec![BASE64_STANDARD.encode(bytes)]);
    }
    if !single || h <= 2 * w {
        return Some(vec![jpeg(&image)?]);
    }
    let count = h.div_ceil(2 * w).min(VISION_PAGES);
    page_reader::sections(&image, count)
        .into_iter()
        .map(|band| {
            let part = image::imageops::crop_imm(&image, 0, band.start, w, band.len() as u32).to_image();
            jpeg(&part)
        })
        .collect()
}

#[test]
fn one_long_scan_keeps_three_legible_sections_in_order_within_the_picture_budget() {
    let image = image::RgbImage::from_fn(600, 3600, |_, y| image::Rgb([50 + (y / 1200) as u8 * 70; 3]));
    let mut data = vec![];
    image::codecs::jpeg::JpegEncoder::new(&mut data)
        .encode_image(&image)
        .unwrap();
    let parts = pictures(data.clone().into(), true).unwrap();
    assert_eq!(parts.len(), 3);
    for (i, data) in parts.iter().enumerate() {
        let part = image::load_from_memory(&BASE64_STANDARD.decode(data).unwrap())
            .unwrap()
            .into_rgb8();
        assert_eq!(part.width(), 600);
        assert!(part.height() <= 1568 && part.height() * part.width() <= 1_150_000);
        assert!(part.get_pixel(300, 600)[0].abs_diff(50 + i as u8 * 70) < 3);
    }
    assert_eq!(pictures(data.into(), false).unwrap().len(), 1);
}

impl Job {
    async fn request(&self) -> std::result::Result<Reread, &'static str> {
        let currency = crate::home_currency().map_err(|_| "Check the home currency.")?;
        let mut paper = {
            let mut db = self.home.pool.acquire().await.map_err(|_| "Papers is unavailable.")?;
            let mut paper = arranged::input(&mut db, self.id, currency)
                .await
                .map_err(|_| "Couldn’t load the paper.")?;
            paper.known = names::known(&mut db, &self.home.name, self.id)
                .await
                .map_err(|_| "Couldn’t load the names on the other papers.")?;
            paper
        };
        paper.pages.truncate(VISION_PAGES as usize);
        if paper.pages.len() != paper.total.min(VISION_PAGES) as usize {
            return Err("Some pages are unavailable.");
        }
        let mut images = vec![];
        for page in &paper.pages {
            let drawing = files::picture(&self.home, self.id, page.number as i32, false, false);
            let bytes = crate::files::BACKGROUND
                .scope((), drawing)
                .await
                .map_err(|_| "Couldn’t load the page picture.")?;
            let single = paper.total == 1;
            images.extend(
                tokio::task::spawn_blocking(move || pictures(bytes, single))
                    .await
                    .ok()
                    .flatten()
                    .ok_or("Couldn’t prepare the page picture.")?,
            );
        }
        Ok(Reread {
            paper,
            images,
            request_id: self.request_id.clone(),
        })
    }

    async fn ask(&self, request: &Reread) -> std::result::Result<RereadResult, &'static str> {
        let tagger = self.home.tagger.as_ref().ok_or("Sonnet isn’t configured.")?;
        let response = tagger
            .reread()
            .json(request)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| "Couldn’t reach the tagger. Try again.")?;
        response
            .json()
            .await
            .map_err(|_| "The tagger’s reply was interrupted. Try again.")
    }

    pub(super) async fn run(self, patience: Duration) {
        static TURNS: Semaphore = Semaphore::const_new(2);
        let ready = timeout(patience, async {
            let turn = TURNS.acquire().await.unwrap();
            Ok((turn, self.request().await?))
        })
        .await
        .unwrap_or(Err("Papers is busy with other scans. Try again."));
        // What is sent can be paid for, so from here on nothing but the tagger's own limit ends the wait.
        let result = match ready {
            Ok((_turn, request)) => self.ask(&request).await.map(|answer| (request, answer)),
            Err(error) => Err(error),
        };
        let (used, message, reset) = match result {
            Err(error) => (false, error.to_owned(), false),
            Ok((_, RereadResult::Failed { used, error })) => (used, error, !used),
            Ok((request, RereadResult::Answer { tagged, text })) => {
                if self.save(request, *tagged, text).await.is_ok() {
                    return;
                }
                (
                    true,
                    "Sonnet replied, but Papers couldn’t save its answer.".to_owned(),
                    false,
                )
            }
        };
        if sqlx::query(
            "UPDATE paper_rereads SET finished_at=now(),used=$4,error=$5,
                request_id=CASE WHEN $6 THEN gen_random_uuid()::text ELSE request_id END
             WHERE filing_id=$1 AND model=$2 AND started_at=$3 AND finished_at IS NULL",
        )
        .bind(self.id)
        .bind(SONNET)
        .bind(self.started)
        .bind(used)
        .bind(message)
        .bind(reset)
        .execute(&self.home.pool)
        .await
        .is_err()
        {
            eprintln!("Could not save the scan status");
        }
    }

    async fn save(&self, request: Reread, mut tagged: Tagged, text: Vec<String>) -> Result<()> {
        if tagged.by.name != SONNET || text.len() != request.paper.pages.len() {
            return Err(UNAVAILABLE);
        }
        let mut tx = self.home.pool.begin().await?;
        let id = self.id;
        arrange::hold_files(&mut tx, &self.home.name, &[id]).await?;
        // The tagger of split and joined papers comes to this row later than to the others, and must not wait for it.
        let state: String =
            sqlx::query_scalar("SELECT state FROM home_papers WHERE id=$1 AND home=$2 FOR NO KEY UPDATE")
                .bind(id)
                .bind(&self.home.name)
                .fetch_optional(&mut *tx)
                .await?
                .ok_or(GONE)?;
        // The answer is paid for, so a paper that was deleted, split or joined meanwhile has it when it comes back.
        set_state(&mut tx, id, "active").await?;
        let before = catalog::detail(&mut tx, &self.home, id).await?;
        // What the tagger was not sure about is asked anew.
        sqlx::query("DELETE FROM reread_choices WHERE filing_id=$1 AND field IN ('sender','maker','model')")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        sqlx::query(
            "INSERT INTO reread_choices(filing_id,field,value,place)
             SELECT filing_id,field,guessed,guessed_place FROM effective_fields
             WHERE filing_id=$1 AND guessed IS NOT NULL AND field NOT IN ('words','summary')
             ON CONFLICT DO NOTHING",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        keep_behind(&mut tx, id, &mut tagged).await?;
        sqlx::query(
            "INSERT INTO arranged_tagging(filing_id,finished_at,tagger,version,line_tagging,line_pages)
             SELECT id,now(),$2,$3,tagging,total FROM visible_papers WHERE id=$1
             ON CONFLICT (filing_id) DO UPDATE SET finished_at=now(),tagger=$2,version=$3,request_id=gen_random_uuid()::text",
        )
        .bind(id).bind(SONNET).bind(&tagged.by.version).execute(&mut *tx).await?;
        if !keep_lines(&before, &tagged) {
            let mut lines = tx.begin().await?;
            arranged::save_lines(&mut lines, id, &request.paper, &tagged).await?;
            // A line that a person corrected stays beside the new ones, and may be one of them.
            if before["lines"].is_null()
                || before["fields"]["amount"]["corrected"] != true
                || !bills::lines_miss_the_total(&mut lines, &self.home.name, id).await?
            {
                lines.commit().await?;
            } else {
                lines.rollback().await?;
            }
        }
        arranged::save_fields(&mut tx, id, tagged).await?;
        let repaired = add_text(&mut tx, id, text).await?;
        let after = catalog::detail(&mut tx, &self.home, id).await?;
        let mut changes = changes(&before, &after);
        if repaired {
            changes.push("Search text".to_owned());
        }
        sqlx::query(
            "UPDATE paper_rereads SET used=true,finished_at=now(),changes=$4
             WHERE filing_id=$1 AND model=$2 AND started_at=$3 AND finished_at IS NULL RETURNING filing_id",
        )
        .bind(id)
        .bind(SONNET)
        .bind(self.started)
        .bind(changes)
        .fetch_one(&mut *tx)
        .await?;
        set_state(&mut tx, id, &state).await?;
        tx.commit().await?;
        Ok(())
    }
}

async fn set_state(db: &mut PgConnection, id: i64, state: &str) -> Result<()> {
    sqlx::query("UPDATE home_papers SET state=$2 WHERE id=$1 AND state<>$2")
        .bind(id)
        .bind(state)
        .execute(db)
        .await?;
    Ok(())
}

/// Sonnet sees the first pages only. What was found behind them stays where it finds nothing, and makes another day or
/// amount doubtful.
async fn keep_behind(db: &mut PgConnection, id: i64, tagged: &mut Tagged) -> Result<()> {
    let behind: Vec<DbJson<Guess>> = sqlx::query_scalar(
        "SELECT to_jsonb(g) FROM (
            SELECT * FROM arranged_guesses UNION ALL
            SELECT p.id,g.field,g.state,g.value,g.place,g.sure FROM visible_papers p JOIN guesses g ON g.tagging_id=p.tagging
            WHERE NOT EXISTS (SELECT FROM arranged_tagging a WHERE a.filing_id=p.id)
         ) g WHERE filing_id=$1 AND state='found' AND (place->>'page')::integer>$2",
    )
    .bind(id)
    .bind(VISION_PAGES as i32)
    .fetch_all(db)
    .await?;
    for DbJson(old) in behind {
        if tagged.is_kind("Photo")
            || tagged.is_kind("Reference") && matches!(old.field, Field::Amount | Field::Due)
            || old.field == Field::Number && !tagged.is_kind("Bill") && !tagged.is_kind("Receipt")
        {
            continue;
        }
        let Some(new) = tagged.guesses.iter_mut().find(|g| g.field == old.field) else {
            tagged.guesses.push(old);
            continue;
        };
        if new.value.is_none() {
            *new = old;
        } else if new.value != old.value
            && !old.unsure()
            && matches!(
                old.field,
                Field::Date | Field::Due | Field::Ends | Field::Amount | Field::Gross
            )
        {
            new.sure = 0.5;
        }
    }
    Ok(())
}

fn adds_up(paper: &Value) -> bool {
    let money = |value: &Value| {
        let (currency, minor) = parse_money(value.as_str()?)?;
        Some((currency.to_owned(), i128::from(minor)))
    };
    let Some((currency, total)) = money(&paper["amount"]) else {
        return false;
    };
    let amounts = paper["lines"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| bills::charge(l))
        .map(|line| {
            money(&line["amount"]["value"])
                .filter(|(code, _)| *code == currency)
                .map(|(_, minor)| minor)
        });
    amounts.sum::<Option<i128>>() == Some(total)
}

/// Lines that come to the total a person has confirmed are part of what was confirmed. Others give way to better ones.
fn keep_lines(before: &Value, tagged: &Tagged) -> bool {
    let Some(lines) = before["lines"].as_array() else {
        return false;
    };
    let currency = tagged.bill.as_ref().and_then(|b| b.currency.as_deref());
    // The total can stand on a page that Sonnet did not see.
    let fits = |bill: &Bill| {
        let sum = bill
            .lines
            .iter()
            .filter(|line| line.kind.noncharge().is_none())
            .map(|line| line.amount)
            .sum();
        let told = bill.currency.as_deref().map(|currency| money(currency, sum));
        told.is_some() && told.as_deref() == before["amount"].as_str()
    };
    let better = !adds_up(before) && tagged.bill.as_ref().is_some_and(fits);
    tagged.bill.is_none() && !tagged.is_kind("Reference") && !tagged.is_kind("Photo")
        || before["fields"]["amount"]["corrected"] == true && !better
        || lines.iter().any(|line| {
            let amount = &line["amount"];
            amount["corrected"] == true && amount["value"].as_str().and_then(|v| v.get(..3)) != currency
        })
}

async fn add_text(db: &mut PgConnection, id: i64, text: Vec<String>) -> Result<bool> {
    let mut added = false;
    for (number, page) in (1i32..).zip(text) {
        if !page.trim().is_empty() {
            sqlx::query(
                "INSERT INTO reread_text(filing_id,number,text) VALUES($1,$2,$3)
                         ON CONFLICT (filing_id,number) DO UPDATE SET text=excluded.text",
            )
            .bind(id)
            .bind(number)
            .bind(page)
            .execute(&mut *db)
            .await?;
            added = true;
        }
    }
    Ok(added)
}

fn changes(before: &Value, after: &Value) -> Vec<String> {
    let mut changed = vec![];
    for field in Field::ALL {
        let key = field.name();
        let old = &before["fields"][key];
        let new = &after["fields"][key];
        if old["value"] != new["value"] || (old["unsure"] == true) != (new["unsure"] == true) {
            let mut label = key.to_owned();
            label[..1].make_ascii_uppercase();
            if let Some(value) = new["value"].as_str()
                && !matches!(field, Field::Summary | Field::Words | Field::Title | Field::Message)
                && value.chars().count() <= 48
            {
                label.push_str(&format!(": {value}"));
            }
            if new["unsure"] == true {
                label.push('?');
            }
            changed.push(label);
        }
    }
    if before["lines"] != after["lines"] {
        let mut quantities = after["lines"].as_array().into_iter().flatten().filter_map(|line| {
            let old = before["lines"]
                .as_array()?
                .iter()
                .find(|old| old["key"] == line["key"])?;
            let from = old["quantity"].as_str()?;
            let to = line["quantity"].as_str()?;
            let name = line["name"].as_str()?;
            (from != to && name.len() + from.len() + to.len() <= 48).then(|| format!("{name}: {from} → {to}"))
        });
        changed.push(match (quantities.next(), quantities.next()) {
            (Some(change), None) => change,
            _ => "Bill lines".to_owned(),
        });
    }
    changed
}
