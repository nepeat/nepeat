use anyhow::{Result, anyhow, ensure};
use reqwest::{RequestBuilder, Url};
use serde::Deserialize;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{io::AsyncReadExt, sync::Mutex, time::Instant};

use crate::read_json;

pub fn setting(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty())
}

#[derive(Clone)]
pub enum Auth {
    Key(String),
    Federation(Arc<Federation>),
}

pub struct Federation {
    rule: String,
    organization: String,
    file: String,
    service_account: Option<String>,
    workspace: Option<String>,
    cache: Mutex<Option<Cached>>,
}

struct Cached {
    access_token: String,
    refresh_at: Instant,
}

#[derive(Deserialize)]
struct Token {
    access_token: String,
    token_type: Option<String>,
    expires_in: u64,
}

impl Auth {
    pub fn configured(get: impl Fn(&str) -> Option<String>) -> Result<Option<Self>> {
        if let Some(key) = get("ANTHROPIC_API_KEY") {
            return Ok(Some(Self::Key(key)));
        }
        let rule = get("ANTHROPIC_FEDERATION_RULE_ID");
        let organization = get("ANTHROPIC_ORGANIZATION_ID");
        let file = get("ANTHROPIC_IDENTITY_TOKEN_FILE");
        if rule.is_none() && organization.is_none() && file.is_none() {
            return Ok(None);
        }
        Ok(Some(Self::Federation(Arc::new(Federation {
            rule: rule.ok_or_else(|| anyhow!("missing ANTHROPIC_FEDERATION_RULE_ID"))?,
            organization: organization.ok_or_else(|| anyhow!("missing ANTHROPIC_ORGANIZATION_ID"))?,
            file: file.ok_or_else(|| anyhow!("missing ANTHROPIC_IDENTITY_TOKEN_FILE"))?,
            service_account: get("ANTHROPIC_SERVICE_ACCOUNT_ID"),
            workspace: get("ANTHROPIC_WORKSPACE_ID"),
            cache: Mutex::new(None),
        }))))
    }

    pub async fn messages(&self, http: &reqwest::Client, base: &Url) -> Result<RequestBuilder> {
        let request = http
            .post(base.join("v1/messages")?)
            .header("anthropic-version", "2026-10-21");
        match self {
            Self::Key(key) => Ok(request.bearer_auth(key)),
            Self::Federation(federation) => Ok(request
                .bearer_auth(federation.token(http, base).await?)
                .header("anthropic-beta", "oauth-2025-04-20")),
        }
    }
}

impl Auth {
    /// The access token was refused before its time was over. The next request signs in anew.
    pub async fn forget(&self) {
        if let Self::Federation(federation) = self {
            federation.cache.lock().await.take();
        }
    }
}

impl Federation {
    async fn token(&self, http: &reqwest::Client, base: &Url) -> Result<String> {
        let mut cache = self.cache.lock().await;
        let now = Instant::now();
        if let Some(token) = cache.as_ref().filter(|token| now < token.refresh_at) {
            return Ok(token.access_token.clone());
        }
        let mut raw = String::new();
        tokio::fs::File::open(&self.file)
            .await?
            .take(16 * 1024 + 2)
            .read_to_string(&mut raw)
            .await?;
        let assertion = raw.trim();
        ensure!(
            !assertion.is_empty() && assertion.len() <= 16 * 1024,
            "Invalid identity token"
        );
        let mut body = json!({
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion,
            "federation_rule_id": self.rule,
            "organization_id": self.organization,
        });
        if let Some(id) = &self.service_account {
            body["service_account_id"] = json!(id);
        }
        if let Some(id) = &self.workspace {
            body["workspace_id"] = json!(id);
        }
        let response = http
            .post(base.join("v1/oauth/token")?)
            .header("anthropic-beta", "oauth-2025-04-20,oidc-federation-2026-04-01")
            .json(&body)
            .send()
            .await?;
        ensure!(response.status().is_success(), "Token exchange rejected");
        let token: Token = read_json(response).await?;
        ensure!(
            !token.access_token.is_empty()
                && token.expires_in > 0
                && token.token_type.is_none_or(|t| t.eq_ignore_ascii_case("bearer")),
            "Invalid token response"
        );
        let margin = 30.min(token.expires_in / 10);
        let refresh_at = now
            .checked_add(Duration::from_secs(token.expires_in - margin))
            .ok_or_else(|| anyhow!("Invalid token lifetime"))?;
        *cache = Some(Cached {
            access_token: token.access_token.clone(),
            refresh_at,
        });
        Ok(token.access_token)
    }
}
