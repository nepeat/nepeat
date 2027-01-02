use super::{Failure, GONE, Home, INVALID, Result, bills};
use crate::{
    records,
    wire::{Field, KINDS, Place, money, parse_money},
};
use anyhow::{Context, anyhow, bail, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, types::Json as DbJson};

mod batch;
pub(super) mod emailed;

pub(super) const STALE: Failure = Failure(StatusCode::CONFLICT, "This paper has changed");

#[derive(Deserialize)]
pub(super) struct Change {
    revision: String,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    Skip,
    Describe {
        description: String,
    },
    Correct {
        key: String,
        #[serde(skip)]
        noncharge: Option<crate::wire::LineKind>,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        value: Option<String>,
        #[serde(deserialize_with = "Deserialize::deserialize")]
        place: Option<Location>,
    },
}

#[derive(Deserialize)]
struct Location {
    page: u32,
    #[serde(rename = "box")]
    bounds: [f32; 4],
}

impl Location {
    fn checked(self, total: i32) -> Result<Place> {
        let [x, y, w, h] = self.bounds;
        if self.page == 0
            || self.page > total as u32
            || x < 0.
            || y < 0.
            || w <= 0.
            || h <= 0.
            || x + w > 1.000001
            || y + h > 1.000001
        {
            return Err(INVALID);
        }
        Ok(Place {
            page: self.page,
            quad: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]],
        })
    }
}

fn checked(field: Field, value: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.contains('\0') {
        return Err(INVALID);
    }
    if matches!(field, Field::Amount | Field::Gross) {
        let (currency, minor) = parse_money(value).ok_or(INVALID)?;
        return Ok(money(currency, minor));
    }
    if field == Field::Kind {
        if let Some(kind) = crate::wire::receipt_kind(value) {
            return Ok(kind.to_owned());
        }
        if let Some(kind) = KINDS.into_iter().find(|kind| kind.eq_ignore_ascii_case(value)) {
            return Ok(kind.to_owned());
        }
        return checked(Field::Title, value);
    }
    records::check(field, value).map_err(|_| INVALID)?;
    Ok(value.to_owned())
}

pub(crate) async fn correct(args: &[&str]) -> anyhow::Result<()> {
    if let ["--inspect-page", paper, page] = args {
        use std::io::{IsTerminal, Write};
        ensure!(!std::io::stdout().is_terminal(), "Redirect the private JPEG to a file");
        let pool = sqlx::PgPool::connect(&crate::setting("DATABASE_URL")?).await?;
        let home = Home::with_pool(pool).await?;
        let image = super::files::picture(&home, paper.parse()?, page.parse()?, false, false)
            .await
            .map_err(|e| anyhow!(e.1))?;
        let mut out = std::io::stdout().lock();
        out.write_all(&image)?;
        out.flush()?;
        return Ok(());
    }
    if matches!(args.first(), Some(&"--emailed" | &"--undo-emailed")) {
        let pool = sqlx::PgPool::connect(&crate::setting("DATABASE_URL")?).await?;
        return emailed::run(&Home::with_pool(pool).await?, args).await;
    }
    if matches!(args.first(), Some(&"--batch" | &"--undo-batch" | &"--inspect-batch")) {
        let pool = sqlx::PgPool::connect(&crate::setting("DATABASE_URL")?).await?;
        return batch::run(&Home::with_pool(pool).await?, args).await;
    }
    let (fields, apply) = match args {
        [fields @ .., "--apply", token] => (fields, Some(*token)),
        _ => (args, None),
    };
    let &[paper, key, value] = fields else {
        bail!("Usage: papers correct PAPER amount|kind VALUE [--apply PREVIEW]");
    };
    let id: i64 = paper.parse().context("PAPER is a number")?;
    let field = match key {
        "amount" => Field::Amount,
        "kind" => Field::Kind,
        _ => bail!("Choose amount or kind"),
    };
    let value = checked(field, value).map_err(|_| anyhow!("Invalid {key}"))?;
    let pool = sqlx::PgPool::connect(&crate::setting("DATABASE_URL")?).await?;
    let home = Home::with_pool(pool).await?;
    let card = super::catalog::detail(&mut *home.pool.acquire().await?, &home, id)
        .await
        .map_err(|e| anyhow!(e.1))?;
    let revision = card["revision"].as_str().context("No revision for this paper")?;
    let preview = crate::files::sha256(&serde_json::to_vec(&(
        &home.name, id, revision, key, &card[key], &value,
    ))?);
    let Some(token) = apply else {
        println!("Paper {id}, {key}: {} -> {value:?}", card[key]);
        println!("To save this change, repeat the command with --apply {preview}");
        return Ok(());
    };
    ensure!(token == preview, "Paper or correction changed. Preview again.");
    let body = Change {
        revision: revision.to_owned(),
        action: Action::Correct {
            noncharge: None,
            key: key.to_owned(),
            value: Some(value),
            place: None,
        },
    };
    let Json(answer) = change(State(home), Path(id), Json(body))
        .await
        .map_err(|e| anyhow!(e.1))?;
    println!(
        "Corrected {key} on paper {id}. Undo: {}",
        answer["undo"].as_str().unwrap()
    );
    Ok(())
}

pub(super) async fn change(
    State(home): State<Home>,
    Path(id): Path<i64>,
    Json(body): Json<Change>,
) -> Result<Json<Value>> {
    let mut tx = home.pool.begin().await?;
    let (token, _) = decide(&mut tx, &home, id, body, None).await?;
    tx.commit().await?;
    Ok(Json(json!({"undo":token})))
}

async fn decide(
    db: &mut PgConnection,
    home: &Home,
    id: i64,
    body: Change,
    batch: Option<&str>,
) -> Result<(String, String)> {
    // In the order in which an upload takes them, or one would wait for the other when the same file comes again now.
    sqlx::query("SELECT FROM papers WHERE id=(SELECT paper_id FROM home_papers WHERE id=$1 AND home=$2) FOR KEY SHARE")
        .bind(id)
        .bind(&home.name)
        .execute(&mut *db)
        .await?;
    let describing = matches!(body.action, Action::Describe { .. });
    let (revision, skipped, total, paper, previous): (String, bool, i32, Option<i64>, Option<String>) = sqlx::query_as(
        "SELECT d.revision, d.skipped, coalesce(v.total,0), d.paper_id, CASE WHEN $3 THEN d.description END
         FROM home_papers d LEFT JOIN visible_papers v ON v.id=d.id
         WHERE d.id=$1 AND d.home=$2 AND d.state='active'
           AND NOT EXISTS (SELECT FROM receipt_versions WHERE digital=d.id)
           AND (v.id IS NOT NULL OR EXISTS (SELECT FROM receipt_versions WHERE scan=d.id) OR $3 AND EXISTS (
            SELECT FROM jobs WHERE kind IN ('paper','long') AND key=d.paper_id::text
            AND (given_up OR tries>1 AND error IS NOT NULL))) FOR UPDATE OF d",
    )
    .bind(id)
    .bind(&home.name)
    .bind(describing)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(GONE)?;
    if revision != body.revision {
        return Err(STALE);
    }
    let mut line_change = None;
    let mut description = None;
    let skipping = matches!(body.action, Action::Skip);
    let correction = match body.action {
        Action::Skip if skipped => return Err(STALE),
        Action::Skip => None,
        Action::Describe { description: text } => {
            let limit = previous
                .as_deref()
                .unwrap_or_default()
                .encode_utf16()
                .count()
                .max(20_000);
            if text.contains('\0') || text.encode_utf16().count() > limit {
                return Err(INVALID);
            }
            description = Some(if text.trim().is_empty() { String::new() } else { text });
            None
        }
        Action::Correct {
            key,
            value,
            place,
            noncharge,
        } => {
            if value.is_none() && place.is_some() {
                return Err(INVALID);
            }
            let place = place.map(|p| p.checked(total)).transpose()?;
            if let Some(line) = key.strip_prefix("line:") {
                let id = line.parse::<i64>().map_err(|_| INVALID)?;
                if id.to_string() != line {
                    return Err(INVALID);
                }
                line_change = Some(bills::Correction {
                    line: id,
                    value,
                    location: place,
                    noncharge,
                });
                None
            } else {
                let field = Field::ALL.into_iter().find(|f| f.name() == key).ok_or(INVALID)?;
                if field == Field::Number {
                    let paper = super::catalog::detail(db, home, id).await?;
                    if !super::versions::receipt(&paper) {
                        return Err(INVALID);
                    }
                }
                let value = value.map(|v| checked(field, &v)).transpose()?;
                let correction: i64 = sqlx::query_scalar(
                    "INSERT INTO corrections(paper_id, field, value, place, home, derived_id)
                     VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
                )
                .bind(paper)
                .bind(key)
                .bind(value)
                .bind(place.map(DbJson))
                .bind(&home.name)
                .bind(paper.is_none().then_some(id))
                .fetch_one(&mut *db)
                .await?;
                Some(correction)
            }
        }
    };
    let (token, next): (String, String) = sqlx::query_as(
        "INSERT INTO decisions(filing_id, correction_id, skipped_before, previous, description_before, batch)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING token, revision",
    )
    .bind(id)
    .bind(correction)
    .bind(skipped)
    .bind(revision)
    .bind(previous)
    .bind(batch)
    .fetch_one(&mut *db)
    .await?;
    if let Some(change) = line_change {
        bills::correct(db, &home.name, id, &token, change).await?;
    }
    sqlx::query(
        "UPDATE home_papers SET decision=$2, skipped=$3, revision=$4, description=coalesce($5,description) WHERE id=$1",
    )
    .bind(id)
    .bind(&token)
    .bind(skipped || skipping)
    .bind(&next)
    .bind(description)
    .execute(&mut *db)
    .await?;
    Ok((token, next))
}

pub(super) async fn undo(State(home): State<Home>, Path(token): Path<String>) -> Result<StatusCode> {
    if super::arrange::undo(&home, &token).await? {
        return Ok(StatusCode::NO_CONTENT);
    }
    let mut tx = home.pool.begin().await?;
    reverse(&mut tx, &home, &token, false).await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn reverse(db: &mut PgConnection, home: &Home, token: &str, batch: bool) -> Result<()> {
    let (id, skipped, description): (i64, bool, Option<String>) = sqlx::query_as(
        "SELECT d.id, x.skipped_before, x.description_before FROM decisions x JOIN home_papers d ON d.id=x.filing_id
            WHERE x.token=$1 AND d.home=$2",
    )
    .bind(token)
    .bind(&home.name)
    .fetch_optional(&mut *db)
    .await?
    .ok_or(GONE)?;
    let next: Option<String> = sqlx::query_scalar(
        "INSERT INTO decisions(filing_id, skipped_before, previous, reverses)
         SELECT id, skipped, revision, $2 FROM home_papers WHERE id=$1 AND state='active'
           AND (CASE WHEN $3 THEN (EXISTS (
               SELECT FROM decisions x JOIN current_corrections c ON c.id=x.correction_id
               WHERE x.token=$2 AND c.filing_id=$1 AND x.batch IS NOT NULL
           ) OR EXISTS (
               SELECT FROM decisions x JOIN current_line_corrections c ON c.decision=x.token
               WHERE x.token=$2 AND x.filing_id=$1 AND x.batch IS NOT NULL AND c.home=home_papers.home
           )) AND NOT EXISTS (SELECT FROM receipt_versions WHERE scan=$1 OR digital=$1)
           ELSE decision=$2 END)
         FOR UPDATE ON CONFLICT DO NOTHING RETURNING revision",
    )
    .bind(id)
    .bind(token)
    .bind(batch)
    .fetch_optional(&mut *db)
    .await?;
    let Some(next) = next else {
        // The answer to the first undo can get lost. Asking for it again is not a new wish.
        let done: bool = sqlx::query_scalar("SELECT EXISTS (SELECT FROM decisions WHERE reverses=$1)")
            .bind(token)
            .fetch_one(&mut *db)
            .await?;
        return if done { Ok(()) } else { Err(STALE) };
    };
    sqlx::query(
        "UPDATE home_papers SET decision=nullif(decision,$5), skipped=CASE WHEN $6 THEN skipped ELSE $2 END,
                 revision=$3, description=coalesce($4,description) WHERE id=$1",
    )
    .bind(id)
    .bind(skipped)
    .bind(next)
    .bind(description)
    .bind(token)
    .bind(batch)
    .execute(&mut *db)
    .await?;
    Ok(())
}
