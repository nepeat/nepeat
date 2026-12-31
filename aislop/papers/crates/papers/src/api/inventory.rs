//! Sends a bill or a receipt to the inventory of the person who asks for it. What became of it is known only there, so
//! nothing about it is kept here.

use super::{Failure, GONE, Home, INVALID, Result, UNAVAILABLE, catalog, files, photos};
use crate::wire::parse_money;
use axum::{
    Json,
    body::Bytes,
    extract::{Extension, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD};
use page_reader::Page;
use regex::Regex;
use reqwest::{
    Url,
    multipart::{Form, Part},
    redirect::Policy,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sign_in::SignedIn;
use sqlx::types::Json as DbJson;
use std::{
    collections::{BTreeSet, HashMap},
    path::PathBuf,
    sync::LazyLock,
    time::Duration,
};
use tokio::sync::Semaphore;

const DOWN: Failure = Failure(StatusCode::SERVICE_UNAVAILABLE, "Inventory does not answer. Try again.");
const TOO_LARGE: Failure = Failure(StatusCode::PAYLOAD_TOO_LARGE, "This paper is too large for inventory");
/// What inventory takes.
const LARGEST_FILE: usize = 15 << 20;
const MOST_LINES: usize = 200;
const MOST_PAGES: i64 = 60;
/// The first pages, on which the number of an invoice stands.
const NUMBERED_PAGES: i32 = 2;

pub(super) struct Inventory {
    /// Where it is for people.
    site: Url,
    /// Where its server is for this one.
    server: Url,
    /// What Kubernetes says about who this is. It is replaced every few minutes.
    token: PathBuf,
    client: reqwest::Client,
}

impl Inventory {
    /// Nothing without its settings. Half of them are a mistake.
    pub(super) fn read(get: impl Fn(&str) -> Option<String>) -> anyhow::Result<Option<Self>> {
        const NAMES: [&str; 3] = ["INVENTORY_URL", "INVENTORY_SERVER", "INVENTORY_TOKEN_FILE"];
        let values = NAMES.map(|name| get(name).filter(|value| !value.trim().is_empty()));
        let [Some(site), Some(server), Some(token)] = values else {
            anyhow::ensure!(
                values.iter().all(Option::is_none),
                "{} belong together",
                NAMES.join(", ")
            );
            return Ok(None);
        };
        let address = |value: &str| {
            let url = Url::parse(value.trim())?;
            anyhow::ensure!(matches!(url.scheme(), "http" | "https"), "the address of inventory");
            Ok(url)
        };
        Ok(Some(Self {
            site: address(&site)?,
            server: address(&server)?,
            token: token.trim().into(),
            client: reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(60))
                .redirect(Policy::none())
                .no_proxy()
                .build()?,
        }))
    }

    async fn ask(&self, id: i64, household: Option<i64>, person: &Value, form: Option<Form>) -> Result<Answer> {
        let failed = |error: &dyn std::fmt::Display| {
            eprintln!("inventory: {error}");
            DOWN
        };
        let token = tokio::fs::read_to_string(&self.token)
            .await
            .map_err(|error| failed(&error))?;
        let mut url = self.server.join(&format!("/invoices/{id}")).map_err(|_| DOWN)?;
        if let Some(household) = household {
            url.query_pairs_mut().append_pair("household", &household.to_string());
        }
        let request = match form {
            Some(form) => self.client.put(url).multipart(form),
            None => self.client.get(url).timeout(Duration::from_secs(5)),
        };
        let answer = request
            .bearer_auth(token.trim())
            .header("x-person", BASE64_URL_SAFE_NO_PAD.encode(person.to_string()))
            .send()
            .await
            .map_err(|error| failed(&error.without_url()))?;
        let status = answer.status();
        if status.is_server_error() || status == StatusCode::UNAUTHORIZED {
            return Err(failed(&status));
        }
        let body = answer.json().await.map_err(|error| failed(&error.without_url()))?;
        Ok(Answer { status, body })
    }

    /// Only what the screens need, with an address that a person can open.
    fn shown(&self, body: &Value) -> Result<Value> {
        let state = body["state"].as_str().ok_or(DOWN)?;
        let mut shown = json!({ "state": state });
        if let Some(path) = body["path"].as_str() {
            let url = self.site.join(path).map_err(|_| DOWN)?;
            if url.origin() != self.site.origin() {
                return Err(DOWN);
            }
            shown["url"] = json!(url.as_str());
        }
        if let Some(order) = body["order"].as_i64() {
            shown["order"] = json!(order);
        }
        Ok(shown)
    }
}

struct Answer {
    status: StatusCode,
    body: Value,
}

async fn person(signed: &SignedIn) -> Result<Value> {
    let person = signed
        .person()
        .await?
        .ok_or(Failure(StatusCode::UNAUTHORIZED, "Sign in to see papers"))?;
    Ok(json!({"issuer":person.issuer, "subject":person.subject, "email":person.address}))
}

fn asked<'a>(home: &'a Home, signed: &'a Option<Extension<SignedIn>>) -> Result<(&'a Inventory, &'a SignedIn)> {
    let signed = signed.as_ref().ok_or(GONE)?;
    Ok((home.inventory.as_deref().ok_or(GONE)?, signed))
}

fn is_invoice(paper: &Value) -> bool {
    matches!(paper["kind"].as_str(), Some("Bill" | "Receipt"))
}

/// What became of a paper that was sent.
pub(super) async fn state(
    State(home): State<Home>,
    Path(id): Path<i64>,
    signed: Option<Extension<SignedIn>>,
) -> Result<Json<Value>> {
    let (inventory, signed) = asked(&home, &signed)?;
    exists(&home, id).await?;
    let answer = inventory.ask(id, None, &person(signed).await?, None).await?;
    match answer.status {
        StatusCode::OK => Ok(Json(inventory.shown(&answer.body)?)),
        // Whoever has no inventory is told so when they send something.
        StatusCode::FORBIDDEN => Ok(Json(json!({"state":"none"}))),
        _ => Err(DOWN),
    }
}

async fn exists(home: &Home, id: i64) -> Result<()> {
    sqlx::query_scalar::<_, i32>("SELECT 1 FROM visible_papers WHERE id=$1 AND home=$2")
        .bind(id)
        .bind(&home.name)
        .fetch_optional(&home.pool)
        .await?
        .map(drop)
        .ok_or(GONE)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Send {
    /// For somebody with several, after inventory has asked which.
    household: Option<i64>,
}

/// Sends the paper as it is now, with every correction. Sending it again corrects what still waits there.
pub(super) async fn send(
    State(home): State<Home>,
    Path(id): Path<i64>,
    signed: Option<Extension<SignedIn>>,
    Json(Send { household }): Json<Send>,
) -> Result<Response> {
    // Each has a whole file in memory.
    static PLACES: Semaphore = Semaphore::const_new(2);
    let (inventory, signed) = asked(&home, &signed)?;
    exists(&home, id).await?;
    let _place = PLACES.acquire().await.map_err(|_| UNAVAILABLE)?;
    let paper = catalog::cards(&home, &[id], true).await?.pop().ok_or(GONE)?;
    if !is_invoice(&paper) {
        return Err(INVALID);
    }
    let mut invoice = invoice(&home, id, &paper).await?;
    let file = file(&home, id, &paper).await?;
    invoice["file"] = json!({
        "name": file.name, "type": file.media,
        "sha256": Sha256::digest(&file.content).iter().map(|byte| format!("{byte:02x}")).collect::<String>(),
    });
    // Reading all of it takes a while, and somebody can have signed out since.
    if !signed.is_active().await? {
        return Err(Failure(StatusCode::UNAUTHORIZED, "Sign in to see papers"));
    }
    let form = Form::new()
        .text("invoice", invoice.to_string())
        .part("file", Part::stream(file.content).file_name("file"));
    let answer = inventory.ask(id, household, &person(signed).await?, Some(form)).await?;
    if answer.status == StatusCode::OK {
        return Ok(Json(inventory.shown(&answer.body)?).into_response());
    }
    let said: String = answer.body["error"]
        .as_str()
        .unwrap_or(DOWN.1)
        .chars()
        .take(200)
        .collect();
    let mut body = json!({ "error": said });
    if answer.body["households"].is_array() {
        body["households"] = answer.body["households"].clone();
    }
    Ok((answer.status, Json(body)).into_response())
}

/// An amount as `28.40`, when it is in this currency.
fn decimal(value: Option<&str>, currency: Option<&str>) -> Option<String> {
    let value = value?;
    let (code, _) = parse_money(value)?;
    (Some(code) == currency).then(|| value[3..].to_owned())
}

async fn invoice(home: &Home, id: i64, paper: &Value) -> Result<Value> {
    let lines = paper["lines"].as_array().map(Vec::as_slice).unwrap_or_default();
    if lines.len() > MOST_LINES {
        return Err(Failure(
            StatusCode::PAYLOAD_TOO_LARGE,
            "This paper has too many lines for inventory",
        ));
    }
    let total = paper["amount"].as_str();
    let currency = total
        .or_else(|| lines.iter().find_map(|line| line["amount"]["value"].as_str()))
        .and_then(|value| Some(parse_money(value)?.0.to_owned()));
    let units: HashMap<String, String> = sqlx::query_as::<_, (i64, String, i64)>(
        "SELECT v.line_id, v.printed_currency, b.unit_price
         FROM visible_bill_lines v JOIN bill_lines b ON b.tagging_id=v.tagging_id AND b.line_id=v.line_id
         WHERE v.home=$1 AND v.filing_id=$2 AND NOT v.corrected AND v.printed_currency IS NOT NULL AND b.unit_price IS NOT NULL",
    )
    .bind(&home.name)
    .bind(id)
    .fetch_all(&home.pool)
    .await?
    .into_iter()
    .map(|(line, currency, unit)| (format!("line:{line}"), crate::wire::money(&currency, unit)))
    .collect();
    let lines: Vec<Value> = lines
        .iter()
        .map(|line| {
            let unit = line["key"].as_str().and_then(|key| units.get(key)).map(String::as_str);
            json!({
                "kind":line["kind"], "name":line["name"], "quantity":line["quantity"],
                "unit":decimal(unit, currency.as_deref()),
                "amount":decimal(line["amount"]["value"].as_str(), currency.as_deref()),
            })
        })
        .collect();
    let first: Vec<DbJson<Page>> = sqlx::query_scalar(
        "SELECT p.layout FROM visible_pages v JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page
         WHERE v.id=$1 AND v.home=$2 AND v.number<=$3 ORDER BY v.number",
    )
    .bind(id)
    .bind(&home.name)
    .bind(NUMBERED_PAGES)
    .fetch_all(&home.pool)
    .await?;
    let text: Vec<String> = first.iter().map(|DbJson(page)| crate::records::text(page)).collect();
    // Only a whole day. A month or a year would be a made-up one.
    let date = paper["date"].as_str().filter(|date| date.len() == 10);
    Ok(json!({
        "title":paper["title"], "kind":paper["kind"], "seller":paper["sender"], "number":number(&text.join("\n")),
        "date":date, "currency":currency, "total":decimal(total, currency.as_deref()), "lines":lines,
    }))
}

/// The number that the paper gives itself: of the order, or else of the invoice or the receipt. Nothing when there are
/// several, because then only a person can tell.
fn number(text: &str) -> Option<String> {
    static LABELLED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\b(order|invoice|receipt)\s*(?:(?:number|num|no|nr)\b\s*\.?\s*[:#]?|id\s*[:#]|[#№:]{1,2})\s*#?\s*([a-z\d][a-z\d/-]{2,39})(?:[\s,;|)]|\.?$|\.\s)",
        )
        .unwrap()
    });
    static DAY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d{1,4}[/-]\d{1,2}[/-]\d{1,4}$").unwrap());
    let mut found: HashMap<String, BTreeSet<String>> = HashMap::new();
    for line in text.lines() {
        for label in LABELLED.captures_iter(line) {
            let value = &label[2];
            if value.contains(|c: char| c.is_ascii_digit()) && !DAY.is_match(value) {
                found
                    .entry(label[1].to_lowercase())
                    .or_default()
                    .insert(value.trim_end_matches(['/', '-']).to_owned());
            }
        }
    }
    let best = ["order", "invoice", "receipt"]
        .iter()
        .find_map(|kind| found.get(*kind))?;
    best.first().filter(|_| best.len() == 1).cloned()
}

struct File {
    name: String,
    media: String,
    content: Bytes,
}

/// The original, when it has nothing but this paper and inventory takes it. Otherwise the pages of this paper as a PDF:
/// the file of a split paper has other letters in it.
async fn file(home: &Home, id: i64, paper: &Value) -> Result<File> {
    let original: Option<(String, String, String)> = sqlx::query_as(
        "SELECT p.sha256,h.name,h.media_type FROM home_papers h JOIN papers p ON p.id=h.paper_id
         WHERE h.id=$1 AND h.home=$2 AND h.state='active'
           AND NOT EXISTS (SELECT FROM visible_pages v WHERE v.id=h.id AND v.home=h.home AND v.source_id<>h.id)",
    )
    .bind(id)
    .bind(&home.name)
    .fetch_optional(&home.pool)
    .await?;
    if let Some((hash, name, media)) = original
        && matches!(
            media.as_str(),
            "application/pdf" | "image/jpeg" | "image/png" | "image/webp"
        )
    {
        let content = home.files.original(&hash).await.map_err(|_| UNAVAILABLE)?.ok_or(GONE)?;
        if content.len() <= LARGEST_FILE {
            return Ok(File {
                name: files::filename(&name),
                media,
                content,
            });
        }
    }
    let pages: i64 = paper["pages"].as_i64().unwrap_or_default();
    if !(1..=MOST_PAGES).contains(&pages) {
        return Err(TOO_LARGE);
    }
    let mut pictures = vec![];
    let mut size = 0;
    for number in 1..=pages as i32 {
        let picture = files::picture(home, id, number, false, false).await?;
        size += picture.len();
        if size > LARGEST_FILE {
            return Err(TOO_LARGE);
        }
        pictures.push(picture);
    }
    let content = photos::document(&pictures, None).map_err(|_| UNAVAILABLE)?;
    if content.len() > LARGEST_FILE {
        return Err(TOO_LARGE);
    }
    let title = files::filename(paper["title"].as_str().unwrap_or_default());
    Ok(File {
        name: format!("{title}.pdf"),
        media: "application/pdf".into(),
        content: content.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_counts_only_when_there_is_one_of_its_kind() {
        for (text, expected) in [
            ("INVOICE\nInvoice #: EX-1001\nInvoice date: 2026-04-02", Some("EX-1001")),
            ("Order No. 00-24680-13579\nInvoice number 881", Some("00-24680-13579")),
            ("Order date: 04/02/2026\nInvoice 881", None),
            ("Invoice number: 2026-04-02", None),
            ("Invoice no: 881\nInvoice no: 882", None),
            ("Invoice no: 881\nYour invoice no. 881.", Some("881")),
            ("Order number: 113-4456 Placed on May 2", Some("113-4456")),
            ("Receipt # A123", Some("A123")),
            ("In order: nothing", None),
            ("Orders: 12345 a day", None),
            ("Order total: $12.50", None),
            ("Receipt: 12.50", None),
            ("", None),
        ] {
            assert_eq!(number(text).as_deref(), expected, "{text}");
        }
    }

    #[test]
    fn settings_belong_together() {
        let all = |name: &str| {
            Some(
                match name {
                    "INVENTORY_URL" => "https://inventory.example.com",
                    "INVENTORY_SERVER" => "http://binventory.example.com:8081",
                    _ => "/token",
                }
                .to_owned(),
            )
        };
        assert!(Inventory::read(|_| None).unwrap().is_none());
        assert!(Inventory::read(|_| Some(String::new())).unwrap().is_none());
        assert!(Inventory::read(|name| all(name).filter(|_| name != "INVENTORY_SERVER")).is_err());
        let inventory = Inventory::read(all).unwrap().unwrap();
        let shown = |path: &str| inventory.shown(&json!({"state":"waiting","path":path}));
        assert_eq!(
            shown("/orders/invoices/7?household=1").unwrap()["url"],
            "https://inventory.example.com/orders/invoices/7?household=1"
        );
        for path in [
            "//elsewhere.example.com/",
            "https://elsewhere.example.com/",
            "javascript:x",
        ] {
            assert!(shown(path).is_err(), "{path}");
        }
    }
}
