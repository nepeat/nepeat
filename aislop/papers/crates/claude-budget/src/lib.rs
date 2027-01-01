//! A Messages client. All workers using one PostgreSQL schema share one UTC monthly limit.
//! A reservation counts in full until the provider reports usage or definitively rejects the request.

mod auth;
mod budget;

use anyhow::{Result, anyhow, bail, ensure};
use auth::{Auth, setting};
use budget::Reservation;
pub use budget::{DEFAULT_CENTS, init};
use reqwest::{Response, Url};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::{
    error::Error,
    fmt,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};
use tokio::time::Instant;

pub const MODEL: &str = "claude-haiku-5-5";
pub const SONNET: &str = "claude-sonnet-5-6";

#[derive(Clone, Copy)]
enum Request<'a> {
    Haiku {
        id: Option<&'a str>,
        max_tokens: u32,
        search: bool,
        images: &'a [String],
    },
    Sonnet {
        id: &'a str,
        images: &'a [String],
    },
}

impl Request<'_> {
    fn max_tokens(self) -> u32 {
        match self {
            Self::Haiku { max_tokens, .. } => max_tokens,
            Self::Sonnet { .. } => 8192,
        }
    }

    fn body(self, system: &str, user: &str) -> Value {
        let mut body = json!({"system":system, "max_tokens":self.max_tokens()});
        let images = match self {
            Self::Haiku { images, .. } => {
                body["model"] = json!(MODEL);
                body["thinking"] = json!({"type":"disabled"});
                images
            }
            Self::Sonnet { images, .. } => {
                body["model"] = json!(SONNET);
                body["output_config"] = json!({"effort":"low"});
                images
            }
        };
        let content = if images.is_empty() {
            json!(user)
        } else {
            let mut blocks = Vec::with_capacity(images.len() + 1);
            for image in images {
                blocks.push(json!({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":image}}));
            }
            blocks.push(json!({"type":"text","text":user}));
            Value::Array(blocks)
        };
        body["messages"] = json!([{"role":"user","content":content}]);
        body
    }
}

#[derive(Debug)]
pub enum Unavailable {
    Budget,
    SignIn,
    Busy,
}

impl fmt::Display for Unavailable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Budget => "Claude monthly budget exhausted",
            Self::SignIn => "Claude sign-in failed",
            Self::Busy => "Claude is busy",
        })
    }
}

impl Error for Unavailable {}

/// Claude answered and that was paid for, but the answer is of no use. Asking the same again costs the same again.
#[derive(Debug)]
pub struct Unusable(pub &'static str);

impl fmt::Display for Unusable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}

impl Error for Unusable {}

/// This request was sent before. Unless `over`, Haiku can be asked once more after an hour.
#[derive(Debug)]
pub struct Sent {
    pub over: bool,
}

impl fmt::Display for Sent {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(if self.over {
            "This request cannot be sent again"
        } else {
            "This request was sent within the last hour"
        })
    }
}

impl Error for Sent {}

const LONGEST_PAUSE: Duration = Duration::from_secs(3600);

/// How often in a row Claude gave no answer, and until when nobody needs to try.
#[derive(Default)]
struct Away {
    failures: u32,
    until: Option<Instant>,
}

#[derive(Clone)]
pub struct Client {
    pool: PgPool,
    http: reqwest::Client,
    base: Url,
    auth: Auth,
    cents: u32,
    search: bool,
    request_id: Option<String>,
    away: Arc<Mutex<Away>>,
}

#[derive(Deserialize)]
struct Usage {
    input_tokens: u32,
    output_tokens: u32,
}

impl Client {
    pub async fn from_env() -> Result<Option<Self>> {
        let Some(auth) = Auth::configured(setting)? else {
            return Ok(None);
        };
        let base = setting("ANTHROPIC_BASE_URL").unwrap_or_else(|| "https://api.anthropic.com".into());
        let cents = Self::monthly_limit()?;
        let db = setting("DATABASE_URL").ok_or_else(|| anyhow!("Claude requires DATABASE_URL"))?;
        let pool = PgPoolOptions::new()
            .max_connections(4)
            .connect(&db)
            .await
            .map_err(|_| anyhow!("Cannot connect to the Claude budget database"))?;
        Self::open(pool, &base, auth, cents).await.map(Some)
    }

    pub fn monthly_limit() -> Result<u32> {
        setting("CLAUDE_MONTHLY_BUDGET_CENTS")
            .map(|s| s.parse())
            .transpose()
            .map_err(|_| anyhow!("Invalid CLAUDE_MONTHLY_BUDGET_CENTS"))
            .map(|cents| cents.unwrap_or(DEFAULT_CENTS))
    }

    /// Uses a dummy credential and the normal monthly limit against a mock server.
    pub async fn for_test(pool: PgPool, base_url: &str) -> Result<Self> {
        Self::open(pool, base_url, Auth::Key("test".into()), DEFAULT_CENTS).await
    }

    async fn open(pool: PgPool, base: &str, auth: Auth, cents: u32) -> Result<Self> {
        let base = Url::parse(&format!("{}/", base.trim_end_matches('/')))?;
        let local = matches!(base.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
        ensure!(
            (base.scheme() == "https" || local && base.scheme() == "http")
                && base.username().is_empty()
                && base.password().is_none()
                && base.query().is_none()
                && base.fragment().is_none(),
            "Invalid or insecure ANTHROPIC_BASE_URL"
        );
        let http = reqwest::Client::builder()
            .user_agent(concat!("claude-budget/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .build()?;
        budget::init(&pool).await?;
        Ok(Self {
            pool,
            http,
            base,
            auth,
            cents,
            search: false,
            request_id: None,
            away: Arc::default(),
        })
    }

    /// The same Claude for work that can be left out: it may use the first half of the monthly limit, whoever spent it, and
    /// its failures do not make the others pause.
    pub fn spare(&self) -> Self {
        Self {
            cents: self.cents / 2,
            search: true,
            away: Arc::default(),
            ..self.clone()
        }
    }

    /// Every later one with the same ID is the same request, also from another process. See [`Sent`].
    pub fn once(mut self, request_id: String) -> Self {
        self.request_id = Some(request_id);
        self
    }

    /// Whether Claude gave no answer lately, for a minute after the first time and up to an hour after more. Whoever can do
    /// without it need not wait for the next failure, which may also hold back a part of the budget.
    pub fn is_away(&self) -> bool {
        let away = self.away.lock().unwrap_or_else(PoisonError::into_inner);
        away.until.is_some_and(|until| Instant::now() < until)
    }

    /// Ask for JSON. The caller supplies the desired shape in the prompt and validates the result. An answer that was paid
    /// for and is of no use is the error [`Unusable`].
    pub async fn ask(&self, system: &str, user: &str, max_tokens: u32) -> Result<String> {
        ensure!(system.len() + user.len() <= 96_000, "Claude prompt too large");
        self.ask_haiku(system, user, &[], max_tokens).await
    }

    /// The same with one to three JPEGs in base64 before the text.
    pub async fn look(&self, system: &str, user: &str, images: &[String], max_tokens: u32) -> Result<String> {
        ensure!((1..=3).contains(&images.len()), "Invalid image count");
        ensure!(system.len() + user.len() <= 44_000, "Claude prompt too large");
        self.ask_haiku(system, user, images, max_tokens).await
    }

    async fn ask_haiku(&self, system: &str, user: &str, images: &[String], max_tokens: u32) -> Result<String> {
        ensure!(max_tokens > 0, "Claude needs a positive output limit");
        let request = Request::Haiku {
            id: self.request_id.as_deref(),
            max_tokens,
            search: self.search,
            images,
        };
        let answer = self.send(system, user, request).await;
        if answer.as_ref().is_err_and(|error| error.is::<Sent>()) {
            // Nobody asked Claude, so this does not say whether it is there.
            return answer;
        }
        let mut away = self.away.lock().unwrap_or_else(PoisonError::into_inner);
        *away = match &answer {
            Err(error) if !error.is::<Unusable>() => Away {
                failures: away.failures + 1,
                until: Some(Instant::now() + Duration::from_secs(60 << away.failures.min(6)).min(LONGEST_PAUSE)),
            },
            _ => Away::default(),
        };
        answer
    }

    /// Ask Sonnet once per request ID, without changing the automatic Haiku workers' backoff.
    pub async fn vision(&self, id: &str, system: &str, user: &str, images: &[String]) -> Result<String> {
        ensure!((1..=3).contains(&images.len()), "Invalid image count");
        ensure!(system.len() + user.len() <= 44_000, "Claude prompt too large");
        self.send(system, user, Request::Sonnet { id, images }).await
    }

    pub async fn sonnet_text(&self, id: &str, system: &str, user: &str) -> Result<String> {
        ensure!(system.len() + user.len() <= 44_000, "Claude prompt too large");
        self.send(system, user, Request::Sonnet { id, images: &[] }).await
    }

    async fn exchange<'a>(&'a self, system: &str, user: &str, model: Request<'a>) -> Result<(Reservation<'a>, Value)> {
        let ticket = Reservation::reserve(&self.pool, self.cents, model).await?;
        let sign_in = self.auth.messages(&self.http, &self.base);
        let Ok(Ok(request)) = tokio::time::timeout(Duration::from_secs(5), sign_in).await else {
            ticket.cancel().await?;
            bail!(Unavailable::SignIn);
        };
        let request = match model {
            Request::Sonnet { .. } => request.timeout(Duration::from_secs(150)),
            Request::Haiku { .. } => request,
        };
        let sent = request.json(&model.body(system, user)).send().await;
        let response = match sent {
            Ok(response) => response,
            Err(error) => {
                if error.is_builder() || error.is_connect() {
                    ticket.cancel().await?;
                }
                bail!(if error.is_timeout() {
                    "Claude timed out"
                } else {
                    "Claude request failed"
                });
            }
        };
        let status = response.status();
        if !status.is_success() {
            // Requests that were turned away before the model saw them, also because it has too much to do (529).
            if matches!(status.as_u16(), 400..=404 | 409 | 413 | 422 | 429 | 529) {
                ticket.cancel().await?;
            }
            if status.as_u16() == 401 {
                self.auth.forget().await;
            }
            match status.as_u16() {
                401 | 403 => bail!(Unavailable::SignIn),
                429 | 529 => bail!(Unavailable::Busy),
                _ => {}
            }
            bail!("Claude returned HTTP {}", status.as_u16());
        }
        Ok((ticket, read_json(response).await?))
    }

    async fn send(&self, system: &str, user: &str, model: Request<'_>) -> Result<String> {
        let exchange = self.exchange(system, user, model);
        let (ticket, message) = match model {
            Request::Sonnet { .. } => tokio::time::timeout(Duration::from_secs(170), exchange)
                .await
                .map_err(|_| anyhow!("Claude timed out"))??,
            Request::Haiku { .. } => exchange.await?,
        };
        let usage = Usage::deserialize(&message["usage"]).map_err(|_| {
            if message["stop_reason"].is_string() || message["type"] == "message" {
                anyhow!(Unusable("Invalid Claude usage"))
            } else {
                anyhow!("Invalid Claude response")
            }
        })?;
        let settle = ticket.settle(usage.input_tokens, usage.output_tokens);
        match model {
            Request::Sonnet { .. } => tokio::time::timeout(Duration::from_secs(10), settle)
                .await
                .map_err(|_| Unusable("Claude usage settlement timed out"))?,
            Request::Haiku { .. } => settle.await,
        }
        .map_err(|_| Unusable("Could not settle Claude usage"))?;
        ensure!(message["stop_reason"] != "refusal", Unusable("Claude refused"));
        ensure!(
            message["stop_reason"] == "end_turn",
            Unusable("Incomplete Claude answer")
        );
        let block = message["content"]
            .as_array()
            .and_then(|blocks| blocks.iter().find(|block| block["type"] == "text"))
            .ok_or(Unusable("Expected Claude text"))?;
        let text = block["text"].as_str().ok_or(Unusable("Missing Claude text"))?;
        let text = text.trim();
        let text = text
            .strip_prefix("```json\n")
            .and_then(|inner| inner.strip_suffix("\n```"))
            .unwrap_or(text);
        ensure!(
            serde_json::from_str::<Value>(text).is_ok(),
            Unusable("Invalid Claude JSON")
        );
        Ok(text.to_owned())
    }
}

async fn read_json<T: DeserializeOwned>(mut response: Response) -> Result<T> {
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow!("Incomplete Claude response"))?
    {
        ensure!(body.len() + chunk.len() <= 1024 * 1024, "Claude response too large");
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| anyhow!("Invalid Claude response"))
}

#[cfg(test)]
mod tests;
