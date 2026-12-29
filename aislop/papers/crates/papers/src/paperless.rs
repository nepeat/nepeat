//! Paperless-ngx through its REST API, version 10. Nothing else in this program knows Paperless.

use crate::wire::{Field, amount};
use anyhow::{Context, Result};
use reqwest::{Client, Method, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fmt, time::Duration};
use tokio::sync::{Mutex, OnceCell};

/// Why something did not work. An outage is waited for, a failure is tried a few times.
#[derive(Debug)]
pub enum Trouble {
    Outage(String),
    Failed(String),
}

impl fmt::Display for Trouble {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (Self::Outage(text) | Self::Failed(text)) = self;
        f.write_str(text)
    }
}

impl From<sqlx::Error> for Trouble {
    fn from(error: sqlx::Error) -> Self {
        Self::Outage(format!("the database: {error}"))
    }
}

/// An answer of a service of ours or of Paperless.
pub async fn answer(who: &str, sent: reqwest::Result<Response>) -> Result<Response, Trouble> {
    let answer = sent.map_err(|error| {
        let off = error.is_connect();
        let text = format!("{who}: {:#}", anyhow::Error::from(error.without_url()));
        // One that was reached and then fell silent may have stumbled over this very paper.
        if off {
            Trouble::Outage(text)
        } else {
            Trouble::Failed(text)
        }
    })?;
    let status = answer.status();
    if status.is_success() {
        return Ok(answer);
    }
    let text = answer.text().await.unwrap_or_default();
    let text = format!("{who} said {status}: {}", text.chars().take(300).collect::<String>());
    Err(if status.is_server_error() || status == StatusCode::UNAUTHORIZED {
        Trouble::Outage(text)
    } else {
        Trouble::Failed(text)
    })
}

/// A document as Paperless tells it. The values are in the form the rest of the program uses.
#[derive(Debug)]
pub struct Document {
    pub modified: String,
    pub text: String,
    pub values: BTreeMap<Field, String>,
    /// What Paperless put in by itself when the paper came.
    pub first: BTreeMap<Field, String>,
    came_in: String,
    /// Its custom fields that are not ours, to be sent back unchanged.
    others: Vec<Value>,
}

#[derive(Deserialize)]
struct Raw {
    title: String,
    content: String,
    created: Option<String>,
    added: String,
    modified: String,
    correspondent: Option<i64>,
    document_type: Option<i64>,
    original_file_name: Option<String>,
    #[serde(default)]
    custom_fields: Vec<RawField>,
}

#[derive(Deserialize)]
struct RawField {
    field: i64,
    value: Value,
}

#[derive(Deserialize)]
struct List<T> {
    results: Vec<T>,
    next: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    id: i64,
    name: String,
}

#[derive(Debug, Deserialize)]
pub struct Metadata {
    pub original_checksum: String,
    pub original_mime_type: String,
}

#[derive(Debug, Deserialize)]
pub struct Listed {
    pub id: i32,
    pub modified: String,
}

const CORRESPONDENTS: &str = "correspondents";
const KINDS: &str = "document_types";
/// The values that Paperless has no place of its own for.
const CUSTOM: [(Field, &str, &str); 5] = [
    (Field::Amount, "Amount", "monetary"),
    (Field::Due, "Due", "date"),
    (Field::Maker, "Maker", "string"),
    (Field::Model, "Model", "string"),
    (Field::Summary, "Summary", "longtext"),
];
/// Paperless gives every document a date. This says that the one it shows is only the day the paper came in.
const UNDATED: (&str, &str) = ("Undated", "boolean");
const WORKFLOW: &str = "Papers: tell the records service about a new paper";

pub struct Paperless {
    http: Client,
    url: String,
    login: Login,
    token: Mutex<Option<String>>,
    fields: OnceCell<Fields>,
}

/// The numbers of our custom fields.
struct Fields {
    values: BTreeMap<Field, i64>,
    undated: i64,
}

pub enum Login {
    Token(String),
    Password { user: String, password: String },
}

impl Paperless {
    pub fn new(url: &str, login: Login) -> Result<Self> {
        let http = Client::builder()
            .timeout(Duration::from_secs(120))
            .connect_timeout(Duration::from_secs(5))
            .build()?;
        let url = url.trim_end_matches('/').to_owned();
        Ok(Self {
            http,
            url,
            login,
            token: Mutex::default(),
            fields: OnceCell::new(),
        })
    }

    async fn ask(
        &self,
        method: Method,
        path: &str,
        with: impl FnOnce(RequestBuilder) -> RequestBuilder,
    ) -> Result<Response, Trouble> {
        let request = self
            .http
            .request(method, format!("{}/api/{path}", self.url))
            .header("Authorization", format!("Token {}", self.token().await?))
            .header("Accept", "application/json; version=10");
        let sent = with(request).send().await;
        if sent.as_ref().is_ok_and(|x| x.status() == StatusCode::UNAUTHORIZED) {
            // The next try logs in again.
            self.token.lock().await.take();
        }
        answer("Paperless", sent).await
    }

    async fn token(&self) -> Result<String, Trouble> {
        let (user, password) = match &self.login {
            Login::Token(token) => return Ok(token.clone()),
            Login::Password { user, password } => (user, password),
        };
        let mut token = self.token.lock().await;
        if let Some(token) = &*token {
            return Ok(token.clone());
        }
        let login = json!({ "username": user, "password": password });
        let sent = self
            .http
            .post(format!("{}/api/token/", self.url))
            .json(&login)
            .send()
            .await;
        let given: Value = body(answer("Paperless", sent).await?).await?;
        let given = given["token"]
            .as_str()
            .ok_or_else(|| Trouble::Failed("Paperless gave no token".into()))?;
        Ok(token.insert(given.to_owned()).clone())
    }

    async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T, Trouble> {
        body(self.ask(Method::GET, path, |r| r).await?).await
    }

    async fn post<T: DeserializeOwned>(&self, path: &str, value: &Value) -> Result<T, Trouble> {
        body(self.ask(Method::POST, path, |r| r.json(value)).await?).await
    }

    /// Nothing when the document is gone.
    pub async fn document(&self, id: i32) -> Result<Option<Document>, Trouble> {
        match self.get(&format!("documents/{id}/")).await {
            Ok(raw) => Ok(Some(self.understand(raw).await?)),
            Err(Trouble::Failed(text)) if text.starts_with("Paperless said 404") => Ok(None),
            Err(trouble) => Err(trouble),
        }
    }

    async fn understand(&self, raw: Raw) -> Result<Document, Trouble> {
        let fields = self.fields().await?;
        let mut values = BTreeMap::from([(Field::Title, raw.title)]);
        let came_in: String = raw.added.chars().take(10).collect();
        let undated = raw
            .custom_fields
            .iter()
            .any(|c| c.field == fields.undated && c.value == true);
        // A person who enters a date in Paperless does not think of our mark.
        values.extend(
            raw.created
                .filter(|date| !undated || *date != came_in)
                .map(|date| (Field::Date, date)),
        );
        for (field, list, id) in [
            (Field::Sender, CORRESPONDENTS, raw.correspondent),
            (Field::Kind, KINDS, raw.document_type),
        ] {
            if let Some(id) = id {
                values.insert(field, self.get::<Named>(&format!("{list}/{id}/")).await?.name);
            }
        }
        let mut others = vec![];
        for custom in raw.custom_fields {
            let ours = fields.values.iter().find(|f| *f.1 == custom.field);
            match (ours, custom.value) {
                (Some((field, _)), Value::String(value)) if !value.is_empty() => {
                    let value = match value.split_at_checked(3) {
                        Some((currency, number)) if *field == Field::Amount => amount(currency, number),
                        _ => value,
                    };
                    values.insert(*field, value);
                }
                (Some(_), _) => (),
                (None, _) if custom.field == fields.undated => (),
                (None, value) => others.push(json!({ "field": custom.field, "value": value })),
            }
        }
        let file = raw.original_file_name.unwrap_or_default();
        let stem = file.rsplit_once('.').map_or(file.as_str(), |x| x.0);
        let first = BTreeMap::from([
            (Field::Title, stem.chars().take(127).collect()),
            (Field::Date, came_in.clone()),
        ]);
        Ok(Document {
            came_in,
            modified: raw.modified,
            text: raw.content,
            values,
            first,
            others,
        })
    }

    /// Writes the values, and takes away those that are nothing. The others stay as they are. Returns nothing, and writes
    /// nothing, when the document is not the same any more.
    pub async fn write(
        &self,
        id: i32,
        document: &Document,
        values: &BTreeMap<Field, Option<String>>,
    ) -> Result<Option<Document>, Trouble> {
        let fields = self.fields().await?;
        let mut change = serde_json::Map::new();
        let mut custom: BTreeMap<Field, String> = document.values.iter().map(|(f, v)| (*f, v.clone())).collect();
        custom.retain(|f, _| fields.values.contains_key(f));
        let dated = values
            .get(&Field::Date)
            .map_or(document.values.contains_key(&Field::Date), Option::is_some);
        for (field, value) in values {
            match (field, value) {
                (Field::Title, Some(title)) => {
                    drop(change.insert("title".into(), title.chars().take(127).collect::<String>().into()))
                }
                (Field::Date, Some(date)) => drop(change.insert("created".into(), date.as_str().into())),
                // Paperless cannot do without a title and a date. A missing date gets our mark.
                (Field::Date, None) => drop(change.insert("created".into(), document.came_in.as_str().into())),
                (Field::Title, None) => (),
                (Field::Sender, name) => {
                    drop(change.insert("correspondent".into(), self.named(CORRESPONDENTS, name).await?))
                }
                (Field::Kind, name) => drop(change.insert("document_type".into(), self.named(KINDS, name).await?)),
                (field, Some(value)) => drop(custom.insert(*field, value.clone())),
                (field, None) => drop(custom.remove(field)),
            }
        }
        let ours = custom
            .iter()
            .filter_map(|(f, v)| Some(json!({ "field": fields.values.get(f)?, "value": as_paperless_wants(*f, v) })));
        let ours = ours.chain((!dated).then(|| json!({ "field": fields.undated, "value": true })));
        change.insert(
            "custom_fields".into(),
            document.others.iter().cloned().chain(ours).collect(),
        );
        // Paperless takes every change, also one that was made from an old state. So this looks as late as it can.
        let now: Listed = self.get(&format!("documents/{id}/?fields=id,modified")).await?;
        if now.modified != document.modified {
            return Ok(None);
        }
        let answer = self
            .ask(Method::PATCH, &format!("documents/{id}/"), |r| r.json(&change))
            .await?;
        self.understand(body(answer).await?).await.map(Some)
    }

    pub async fn write_text(&self, id: i32, text: &str) -> Result<(), Trouble> {
        self.ask(Method::PATCH, &format!("documents/{id}/"), |r| {
            r.json(&json!({ "content": text }))
        })
        .await
        .map(drop)
    }

    /// The number of the sender or kind of this name, which is made when there is none.
    async fn named(&self, list: &str, name: &Option<String>) -> Result<Value, Trouble> {
        let Some(name) = name else { return Ok(Value::Null) };
        let name: String = name.chars().take(128).collect();
        let query = [("name__iexact", name.as_str())];
        let known: List<Named> = body(self.ask(Method::GET, &format!("{list}/"), |r| r.query(&query)).await?).await?;
        if let Some(known) = known.results.first() {
            return Ok(known.id.into());
        }
        // 0 is "none": Paperless must not hand this name to other papers by itself.
        let made: Named = self
            .post(&format!("{list}/"), &json!({ "name": name, "matching_algorithm": 0 }))
            .await?;
        Ok(made.id.into())
    }

    pub async fn metadata(&self, id: i32) -> Result<Metadata, Trouble> {
        self.get(&format!("documents/{id}/metadata/")).await
    }

    /// The original, or else the PDF that Paperless made of it.
    pub async fn file(&self, id: i32, original: bool) -> Result<Vec<u8>, Trouble> {
        let answer = self
            .ask(
                Method::GET,
                &format!("documents/{id}/download/?original={original}"),
                |r| r,
            )
            .await?;
        let file = answer
            .bytes()
            .await
            .map_err(|error| Trouble::Outage(format!("Paperless: {error}")))?;
        Ok(file.into())
    }

    /// Has Paperless call our plugin again, which gives it the newest text, PDF and thumbnail.
    pub async fn reprocess(&self, id: i32) -> Result<(), Trouble> {
        self.post::<Value>("documents/reprocess/", &json!({ "documents": [id] }))
            .await
            .map(drop)
    }

    /// The documents that changed last, page by page.
    pub async fn changed(&self, page: u32) -> Result<(Vec<Listed>, bool), Trouble> {
        let list: List<Listed> = self
            .get(&format!(
                "documents/?fields=id,modified&ordering=-modified&page_size=250&page={page}"
            ))
            .await?;
        Ok((list.results, list.next.is_some()))
    }

    /// Files that Paperless could not take in, as it tells them, and those it began with and never finished. Its limit
    /// for one task is 30 minutes, so an older one ended with a crash.
    pub async fn refused(&self) -> Result<Vec<Value>, Trouble> {
        let tasks = "tasks/?task_type=consume_file&acknowledged=false&page_size=100";
        let mut refused = self
            .get::<List<Value>>(&format!("{tasks}&status=failure"))
            .await?
            .results;
        let old = chrono::Utc::now() - chrono::Duration::minutes(35);
        for status in ["pending", "started"] {
            let open = self
                .get::<List<Value>>(&format!("{tasks}&status={status}"))
                .await?
                .results;
            refused.extend(open.into_iter().filter(|task| {
                let made = task["date_created"]
                    .as_str()
                    .and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok());
                made.is_some_and(|made| made < old)
            }));
        }
        Ok(refused)
    }

    async fn fields(&self) -> Result<&Fields, Trouble> {
        self.fields
            .get_or_try_init(|| async {
                let known: List<Named> = self.get("custom_fields/?page_size=1000").await?;
                let field = async |name: &str, kind: &str| match known.results.iter().find(|k| k.name == name) {
                    Some(known) => Ok(known.id),
                    None => {
                        let made: Named = self
                            .post("custom_fields/", &json!({ "name": name, "data_type": kind }))
                            .await?;
                        Ok::<_, Trouble>(made.id)
                    }
                };
                let mut values = BTreeMap::new();
                for (what, name, kind) in CUSTOM {
                    values.insert(what, field(name, kind).await?);
                }
                Ok(Fields {
                    values,
                    undated: field(UNDATED.0, UNDATED.1).await?,
                })
            })
            .await
    }

    /// Makes the fields and the workflow that calls `hook` for each new document, or brings them up to date.
    pub async fn prepare(&self, hook: &str, key: &str) -> Result<(), Trouble> {
        self.fields().await?;
        let workflow = json!({
            "name": WORKFLOW,
            "enabled": true,
            "triggers": [{ "type": 2 }],
            "actions": [{ "type": 4, "webhook": {
                "url": hook,
                "use_params": true,
                "as_json": true,
                "params": { "id": "{{ doc_id }}" },
                "headers": { "Authorization": format!("Bearer {key}") },
                "include_document": false,
            } }],
        });
        let known: List<Named> = self.get("workflows/?page_size=1000").await?;
        match known.results.iter().find(|w| w.name == WORKFLOW) {
            Some(known) => self
                .ask(Method::PUT, &format!("workflows/{}/", known.id), |r| r.json(&workflow))
                .await
                .map(drop),
            None => self.post::<Value>("workflows/", &workflow).await.map(drop),
        }
    }
}

/// Paperless refuses an amount without cents, also in a currency that has none.
fn as_paperless_wants(field: Field, value: &str) -> String {
    if field == Field::Amount && !value.contains('.') {
        format!("{value}.00")
    } else {
        value.into()
    }
}

async fn body<T: DeserializeOwned>(answer: Response) -> Result<T, Trouble> {
    let text = answer
        .text()
        .await
        .map_err(|error| Trouble::Outage(format!("Paperless: {error}")))?;
    let read =
        serde_json::from_str(&text).with_context(|| format!("in {}", text.chars().take(200).collect::<String>()));
    read.map_err(|error| Trouble::Failed(format!("an answer of Paperless was not understood: {error:#}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_amount_in_yen_goes_to_paperless_with_cents() {
        for (field, value, sent) in [
            (Field::Amount, "JPY8642", "JPY8642.00"),
            (Field::Amount, "USD286.40", "USD286.40"),
            (Field::Model, "8642", "8642"),
        ] {
            assert_eq!(as_paperless_wants(field, value), sent);
        }
    }
}
