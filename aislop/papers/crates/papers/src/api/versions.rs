use super::{GONE, Home, INVALID, Result, arrange, catalog, decisions::STALE};
use crate::wire::parse_money;
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgConnection;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Action {
    Compare {
        digital: String,
        replace: Option<String>,
    },
    Join {
        digital: String,
        replace: Option<String>,
        token: String,
        anyway: bool,
    },
    Remove {
        digital: String,
        revision: String,
    },
}

pub(super) async fn links(db: &mut PgConnection, home: &str) -> sqlx::Result<HashMap<i64, i64>> {
    let links: Vec<(i64, i64)> = sqlx::query_as(
        "SELECT digital,scan FROM receipt_versions v
         JOIN home_papers s ON s.id=v.scan JOIN home_papers d ON d.id=v.digital
         WHERE s.home=$1 AND d.home=s.home",
    )
    .bind(home)
    .fetch_all(db)
    .await?;
    Ok(links.into_iter().collect())
}

pub(super) fn receipt(card: &Value) -> bool {
    card["kind"].as_str().and_then(crate::wire::receipt_kind).is_some()
}

fn normalized(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn identity(card: &Value) -> Option<(String, String)> {
    let sender = normalized(card["sender"].as_str()?);
    let number = card["number"].as_str()?.trim();
    (receipt(card) && !sender.is_empty() && !number.is_empty()).then(|| (sender, number.to_owned()))
}

pub(super) async fn suggestions(home: &Home, papers: &mut [Value]) -> Result<()> {
    if !papers.iter().any(|p| identity(p).is_some()) {
        return Ok(());
    }
    let mut by_number = HashMap::<_, Vec<Value>>::new();
    for card in catalog::every(home).await? {
        if let Some(key) = identity(&card)
            && card["digital"].is_null()
        {
            by_number.entry(key).or_default().push(card["id"].clone());
        }
    }
    let batch: Vec<_> = papers.iter().map(|p| p["id"].clone()).collect();
    for paper in papers {
        if let Some(key) = identity(paper)
            && let Some(ids) = by_number.get(&key)
            && ids.contains(&paper["id"])
            && ids.len() > 1
        {
            let matches: Vec<_> = ids.iter().filter(|id| !batch.contains(id)).collect();
            if !matches.is_empty() {
                paper["matches"] = json!(matches);
            }
        }
    }
    Ok(())
}

fn differences(paper: &Value, digital: &Value) -> Vec<&'static str> {
    let mut differences = vec![];
    let unsure = |key: &str| {
        [paper, digital]
            .iter()
            .any(|card| card["fields"][key]["unsure"] == true)
    };
    for key in ["number", "sender", "date"] {
        let agrees = paper[key].as_str().zip(digital[key].as_str()).is_some_and(|(a, b)| {
            !a.trim().is_empty()
                && match key {
                    "sender" => normalized(a) == normalized(b),
                    "date" => a.len() == 10 && a == b,
                    _ => a == b,
                }
        });
        if !agrees || unsure(key) {
            differences.push(key);
        }
    }
    let totals = paper["amount"]
        .as_str()
        .and_then(parse_money)
        .zip(digital["amount"].as_str().and_then(parse_money));
    if totals.is_none_or(|((_, a), (_, b))| a != b) || unsure("amount") {
        differences.push("amount");
    }
    if totals.is_none_or(|((a, _), (b, _))| a != b) {
        differences.push("currency");
    }
    let items = |card: &Value| {
        let mut rows: Vec<_> = card["lines"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|line| line["amount"]["state"] != "none")
            .map(|line| {
                (
                    normalized(line["name"].as_str().unwrap_or_default()),
                    line["kind"].to_string(),
                    line["quantity"].to_string(),
                    line["amount"]["value"].to_string(),
                )
            })
            .collect();
        rows.sort();
        rows
    };
    let (a, b) = (items(paper), items(digital));
    if !a.is_empty() && !b.is_empty() && (a != b || a.iter().any(|row| row.3 == "null")) {
        differences.push("lines");
    }
    differences
}

#[test]
fn compare_items_with_quantities_and_duplicates_in_any_order() {
    let a = json!({"name":"pear","quantity":"2","amount":{"value":"USD4.00"}});
    let b = json!({"name":"bread","amount":{"value":"USD5.00"}});
    let scan = json!({"lines":[a,b,a]});
    assert!(!differences(&scan, &json!({"lines":[b,a,a]})).contains(&"lines"));
    assert!(differences(&scan, &json!({"lines":[b,a]})).contains(&"lines"));
    let mut digital = scan.clone();
    digital["lines"][0]["quantity"] = json!("1");
    assert!(differences(&scan, &digital).contains(&"lines"));
}

pub(super) async fn change(
    State(home): State<Home>,
    Path(scan): Path<i64>,
    Json(action): Json<Action>,
) -> Result<Response> {
    let parse = |value: &String| value.parse::<i64>().map_err(|_| INVALID);
    let (digital, replace) = match &action {
        Action::Compare { digital, replace } | Action::Join { digital, replace, .. } => {
            (parse(digital)?, replace.as_ref().map(parse).transpose()?)
        }
        Action::Remove { digital, .. } => (parse(digital)?, Some(parse(digital)?)),
    };
    let removing = matches!(action, Action::Remove { .. });
    if scan == digital || replace == Some(scan) || !removing && replace == Some(digital) {
        return Err(INVALID);
    }
    let mut ids = vec![scan, digital];
    if !removing {
        ids.extend(replace);
    }
    let mut tx = home.pool.begin().await?;
    arrange::hold_files(&mut tx, &home.name, &ids).await?;
    let locked: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id,revision FROM home_papers WHERE home=$1 AND state='active' AND id=ANY($2) ORDER BY id FOR UPDATE",
    )
    .bind(&home.name)
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    if locked.len() != ids.len() {
        return Err(GONE);
    }
    let links = links(&mut tx, &home.name).await?;
    let current = links.iter().find_map(|(&d, &s)| (s == scan).then_some(d));
    if current != replace
        || links.contains_key(&scan)
        || !removing && (links.contains_key(&digital) || links.values().any(|&s| s == digital))
    {
        return Err(STALE);
    }
    if let Action::Remove { revision, .. } = action {
        if !locked.contains(&(scan, revision)) {
            return Err(STALE);
        }
        sqlx::query("DELETE FROM receipt_versions WHERE scan=$1")
            .bind(scan)
            .execute(&mut *tx)
            .await?;
    } else {
        let paper = catalog::unpaired(&mut tx, &home, scan).await?;
        let candidate = catalog::unpaired(&mut tx, &home, digital).await?;
        if !(receipt(&paper) && (receipt(&candidate) || candidate["kind"] == "Paper")
            || matches!(paper["kind"].as_str(), Some("Paper" | "Unreadable")) && receipt(&candidate))
        {
            return Err(INVALID);
        }
        if paper["ready"] != paper["pages"] || candidate["ready"] != candidate["pages"] || candidate["pages"] == 0 {
            return Err(STALE);
        }
        let differences = differences(&paper, &candidate);
        let check = json!([locked, paper, candidate, differences]);
        let token = BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(check.to_string()));
        match action {
            Action::Compare { .. } => {
                return Ok(
                    Json(json!({"paper":paper,"digital":candidate,"differences":differences,"token":token}))
                        .into_response(),
                );
            }
            Action::Join {
                token: shown, anyway, ..
            } if shown == token && (differences.is_empty() || anyway) => (),
            _ => return Err(STALE),
        }
        sqlx::query("INSERT INTO receipt_versions(scan,digital) VALUES($1,$2) ON CONFLICT(scan) DO UPDATE SET digital=excluded.digital")
            .bind(scan).bind(digital).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE home_papers SET revision=gen_random_uuid()::text,decision=NULL WHERE id=ANY($1)")
        .bind(ids)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
