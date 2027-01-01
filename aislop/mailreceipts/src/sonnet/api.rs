//! The Messages API, with many calls at the same time.
//!
//! The credential is a short-lived token of the `ant` command line tool, or a key from `ANTHROPIC_API_KEY`. It stays in
//! memory: it is never printed, saved or given to another program.

use super::{Failure, Item, Reply, SYSTEM, question, schema};
use crate::{
    ledger::{Cost, Costs},
    say,
};
use anyhow::{Context, Result, bail, ensure};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use std::{
    process::{Command, Stdio},
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};
use ureq::{Agent, http::HeaderMap};

pub const MODEL: &str = "claude-sonnet-5-6";
const ADDRESS: &str = "https://api.anthropic.com";
/// Nanodollars for one token: $2 for a million in, $10 for a million out.
const PRICE: (u64, u64) = (2_000, 10_000);
const TRIES: u32 = 8;
const RENEW: Duration = Duration::from_secs(600);

pub enum Credential {
    Key(String),
    /// A profile of `ant`, which renews its token by itself when it is asked for it.
    Profile(String),
}

impl Credential {
    /// A named profile comes first, then a key, then the profile made for this tool.
    pub fn choose(profile: Option<String>) -> Self {
        let key = std::env::var("ANTHROPIC_API_KEY")
            .ok()
            .filter(|key| !key.trim().is_empty());
        match (profile, key) {
            (Some(profile), _) => Self::Profile(profile),
            (None, Some(key)) => Self::Key(key.trim().to_owned()),
            (None, None) => Self::Profile("mailreceipts".into()),
        }
    }
}

pub struct Api {
    agent: Agent,
    address: String,
    credential: Credential,
    token: Mutex<Option<(String, Instant)>>,
    /// Nobody calls before this moment.
    open_at: Mutex<Instant>,
    costs: Costs,
}

fn ant(profile: &str, arguments: &[&str]) -> Result<String> {
    let mut command = Command::new("ant");
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("ANTHROPIC_") {
            command.env_remove(name);
        }
    }
    let done = command
        .args(["auth"])
        .args(arguments)
        .args(["--profile", profile])
        .stdin(Stdio::null())
        .output()
        .context("The ant command line tool is not installed")?;
    // Its words could hold a part of the token, so they are not repeated.
    ensure!(
        done.status.success(),
        "ant has no sign-in for the profile {profile}. Run: ant auth login --profile {profile}"
    );
    Ok(String::from_utf8(done.stdout)?)
}

impl Api {
    pub fn new(credential: Credential, costs: Costs) -> Self {
        Self::at(ADDRESS, credential, costs)
    }

    pub fn at(address: &str, credential: Credential, costs: Costs) -> Self {
        let config = Agent::config_builder()
            .http_status_as_error(false)
            .max_redirects(0)
            .timeout_connect(Some(Duration::from_secs(10)))
            .timeout_global(Some(Duration::from_secs(180)))
            .max_idle_connections_per_host(64)
            .build();
        Self {
            agent: config.into(),
            address: address.into(),
            credential,
            token: Mutex::default(),
            open_at: Mutex::new(Instant::now()),
            costs,
        }
    }

    /// Which credential pays, or an error when it is not the expected one.
    pub fn signed_in(&self) -> Result<String> {
        Ok(match &self.credential {
            Credential::Key(_) => "The API is paid with ANTHROPIC_API_KEY".into(),
            Credential::Profile(profile) => {
                let status = ant(profile, &["status"])?;
                let active = status
                    .lines()
                    .map(str::trim)
                    .any(|line| line.starts_with("(active) * Profile (") && line.contains("sk-ant-oat"));
                ensure!(active, "ant would not use the sign-in of the profile {profile}");
                self.header(false)?;
                format!("The API is paid through the ant profile {profile}")
            }
        })
    }

    fn header(&self, renew: bool) -> Result<(&'static str, String)> {
        let profile = match &self.credential {
            Credential::Key(key) => return Ok(("x-api-key", key.clone())),
            Credential::Profile(profile) => profile,
        };
        let mut token = self.token.lock().unwrap_or_else(PoisonError::into_inner);
        // Others may have renewed it while this call was under way.
        let fresh = if renew { Duration::from_secs(5) } else { RENEW };
        if let Some((token, since)) = &*token
            && since.elapsed() < fresh
        {
            return Ok(("authorization", format!("Bearer {token}")));
        }
        let new = ant(profile, &["print-credentials", "--access-token"])?
            .trim()
            .to_owned();
        ensure!(
            !new.is_empty() && !new.contains(char::is_whitespace),
            "ant gave no token"
        );
        *token = Some((new.clone(), Instant::now()));
        Ok(("authorization", format!("Bearer {new}")))
    }

    fn pause(&self, until: Instant) {
        let mut open_at = self.open_at.lock().unwrap_or_else(PoisonError::into_inner);
        *open_at = (*open_at).max(until);
    }

    fn wait(&self) {
        loop {
            let open_at = *self.open_at.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(left) = open_at
                .checked_duration_since(Instant::now())
                .filter(|left| !left.is_zero())
            else {
                return;
            };
            std::thread::sleep(left);
        }
    }

    fn call(&self, body: &Value) -> Result<Value> {
        // A token is at least a byte, so this is more than the question can cost.
        let most = body.to_string().len() as u64 * PRICE.0 + body["max_tokens"].as_u64().unwrap_or(0) * PRICE.1;
        let mut renew = false;
        for attempt in 0..TRIES {
            self.wait();
            let (name, value) = self.header(renew)?;
            renew = false;
            let mut request = self
                .agent
                .post(format!("{}/v1/messages", self.address))
                .header("anthropic-version", "2023-06-01")
                .header(name, value);
            if name == "authorization" {
                request = request.header("anthropic-beta", "oauth-2025-04-20");
            }
            let backoff = Duration::from_secs(1 << attempt.min(5));
            let call = self.costs.reserve(MODEL, most)?;
            let mut response = match request.send_json(body) {
                Ok(response) => response,
                // Without an answer nobody knows what it cost. The reserved sum stays, and there are few of these tries.
                Err(_) if attempt < 2 => {
                    std::thread::sleep(backoff);
                    continue;
                }
                Err(_) => bail!("The API did not answer"),
            };
            if let Some(until) = exhausted(response.headers()) {
                self.pause(Instant::now() + until);
            }
            match response.status().as_u16() {
                200 => {
                    let answer: Value = response.body_mut().read_json()?;
                    self.costs
                        .charge(call, answer["model"].as_str().unwrap_or(MODEL), cost(&answer["usage"]))?;
                    return Ok(answer);
                }
                _ => self.costs.release(call)?,
            }
            say(&format!(
                "The API answered {}, try {}",
                response.status().as_u16(),
                attempt + 1
            ));
            match response.status().as_u16() {
                401 if attempt == 0 => renew = true,
                429 | 529 => self.pause(Instant::now() + after(response.headers()).unwrap_or(backoff)),
                500..=599 => std::thread::sleep(backoff),
                status => {
                    let kind = response.body_mut().read_json::<Value>().unwrap_or_default()["error"]["type"]
                        .as_str()
                        .filter(|kind| kind.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'_'))
                        .unwrap_or("no reason")
                        .to_owned();
                    bail!("The API refused with {status}, {kind}");
                }
            }
        }
        bail!("The API was too busy {TRIES} times")
    }
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

fn after(headers: &HeaderMap) -> Option<Duration> {
    let seconds: f64 = header(headers, "retry-after")?.parse().ok()?;
    Some(Duration::from_secs_f64(seconds.clamp(0.5, 600.0)))
}

/// How long to hold back when the answer says that the next call would be too many.
fn exhausted(headers: &HeaderMap) -> Option<Duration> {
    ["requests", "input-tokens", "output-tokens"]
        .into_iter()
        .filter_map(|what| {
            let value = |end: &str| header(headers, &format!("anthropic-ratelimit-{what}-{end}"));
            let left: u64 = value("remaining")?.parse().ok()?;
            let reset = DateTime::parse_from_rfc3339(value("reset")?).ok()?;
            (left == 0).then(|| (reset.to_utc() - Utc::now()).to_std().unwrap_or_default())
        })
        .max()
        .map(|wait| wait.min(Duration::from_secs(120)))
}

pub fn cost(usage: &Value) -> Cost {
    let count = |name: &str| usage[name].as_u64().unwrap_or(0);
    let (written, cached) = (count("cache_creation_input_tokens"), count("cache_read_input_tokens"));
    let (fresh, output) = (count("input_tokens"), count("output_tokens"));
    Cost {
        input: fresh + written + cached,
        output,
        nanodollars: fresh * PRICE.0 + written * PRICE.0 * 5 / 4 + cached * PRICE.0 / 10 + output * PRICE.1,
    }
}

impl super::Route for Api {
    fn ask(&self, batch: &[Item]) -> Result<Reply, Failure> {
        let fail = |error: anyhow::Error| Failure::Unavailable(error.to_string());
        let body = json!({
            "model": MODEL,
            "max_tokens": 1024 + 400 * batch.len(),
            "system": SYSTEM,
            "messages": [{"role": "user", "content": question(batch).map_err(fail)?}],
            "output_config": {"effort": "low", "format": {"type": "json_schema", "schema": schema()}},
        });
        let answer = self.call(&body).map_err(fail)?;
        let model = answer["model"].as_str().unwrap_or(MODEL).to_owned();
        let text = answer["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<String>();
        // A refusal or a cut answer has no verdicts, so each message is asked about once more by itself.
        Ok(Reply::new(&serde_json::from_str(&text).unwrap_or_default(), model))
    }
}
