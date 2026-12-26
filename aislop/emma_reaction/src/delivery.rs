//! Posting a finished clip to the Discord webhook, for the listener and for backfills.
use anyhow::{Context, Result, anyhow, ensure};
use chrono::DateTime;
use reqwest::{Client, Response, StatusCode, header::RETRY_AFTER, multipart};
use serde_json::{Value, json};
use std::{env, fmt, time::Duration};
use tokio::time::sleep;

const ATTEMPTS: usize = 5;
const LONGEST_WAIT_S: f64 = 300.0;

/// How clips are cut and encoded, from the instance's environment.
pub struct Settings {
    pub limit: u64,
    pub max_post_ms: i64,
    pub extend_quality: u32,
}

impl Settings {
    pub fn from_env() -> Result<Settings> {
        Ok(Settings {
            limit: env::var("DISCORD_UPLOAD_BYTES")
                .unwrap_or_else(|_| "10485760".into())
                .parse()?,
            max_post_ms: env::var("EMMA_MAX_POST_MS")
                .unwrap_or_else(|_| "15000".into())
                .parse()?,
            extend_quality: env::var("EMMA_EXTEND_QUALITY")
                .unwrap_or_else(|_| "75".into())
                .parse()?,
        })
    }
}

/// The webhook of the instance named by EMMA_DEPLOYMENT.
pub fn webhook_url() -> Result<String> {
    let name = match env::var("EMMA_DEPLOYMENT").as_deref() {
        Ok("prod") => "DISCORD_WEBHOOK_PROD",
        Ok("test") => "DISCORD_WEBHOOK_TEST",
        Err(env::VarError::NotPresent) => "DISCORD_WEBHOOK",
        _ => anyhow::bail!("EMMA_DEPLOYMENT must be prod or test"),
    };
    let url = env::var(name).with_context(|| format!("missing {name}"))?;
    ensure!(!url.trim().is_empty(), "{name} is empty");
    Ok(url)
}

pub struct Post<'a> {
    pub name: &'a str,
    pub color: u32,
    /// When the animal was seen, epoch ms.
    pub event: i64,
    pub content: Option<&'a str>,
    pub footer: Option<&'a str>,
}

impl Post<'_> {
    fn payload(&self) -> Result<Value> {
        let seen = DateTime::from_timestamp_millis(self.event).context("bad event time")?;
        let mut body = json!({"username":self.name,"allowed_mentions":{"parse":[]},
            "embeds":[{"title":format!("{}!", self.name),"color":self.color,"timestamp":seen.to_rfc3339(),
            "image":{"url":"attachment://emma.webp"}}],
            "attachments":[{"id":0,"filename":"emma.webp"}]});
        if let Some(content) = self.content {
            body["content"] = json!(content);
        }
        if let Some(footer) = self.footer {
            body["embeds"][0]["footer"] = json!({"text": footer});
        }
        Ok(body)
    }
}

/// Why a post has no receipt.
#[derive(Debug)]
pub enum SendError {
    /// Discord did not take it, so it can be sent again.
    Refused(anyhow::Error),
    /// The connection broke or the answer was unusable: the message may be in the channel.
    Unknown(anyhow::Error),
}

impl fmt::Display for SendError {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            SendError::Refused(e) => write!(f, "{e:#}"),
            SendError::Unknown(e) => write!(f, "{e:#} (it may have been posted)"),
        }
    }
}

impl std::error::Error for SendError {}

/// Post the clip and return the message ID. Waits as long as Discord asks when rate limited.
pub async fn send(
    client: &Client,
    url: &str,
    post: &Post<'_>,
    bytes: Vec<u8>,
) -> Result<String, SendError> {
    let payload = post.payload().map_err(SendError::Refused)?.to_string();
    for _ in 0..ATTEMPTS {
        let part = multipart::Part::bytes(bytes.clone())
            .file_name("emma.webp")
            .mime_str("image/webp")
            .map_err(|e| SendError::Refused(e.into()))?;
        let form = multipart::Form::new()
            .text("payload_json", payload.clone())
            .part("files[0]", part);
        let res = client
            .post(url)
            .query(&[("wait", "true")])
            .multipart(form)
            .send()
            .await
            .map_err(|e| {
                let connected = !e.is_connect();
                let e = e.without_url().into();
                if connected {
                    SendError::Unknown(e)
                } else {
                    SendError::Refused(e)
                }
            })?;
        let status = res.status();
        if status == StatusCode::TOO_MANY_REQUESTS {
            let seconds = retry_after(res).await;
            if !(0.0..=LONGEST_WAIT_S).contains(&seconds) {
                return Err(SendError::Refused(anyhow!(
                    "Discord asked for a {seconds:.0} s wait"
                )));
            }
            eprintln!("Discord rate limit: waiting {seconds:.1} s");
            sleep(Duration::from_secs_f64(seconds)).await;
            continue;
        }
        if !status.is_success() {
            let e = anyhow!("Discord returned {status}");
            return Err(if status.is_client_error() {
                SendError::Refused(e)
            } else {
                SendError::Unknown(e)
            });
        }
        let message: Value = res
            .json()
            .await
            .map_err(|e| SendError::Unknown(e.without_url().into()))?;
        return message["id"]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| SendError::Unknown(anyhow!("Discord omitted receipt")));
    }
    Err(SendError::Refused(anyhow!(
        "still rate limited after {ATTEMPTS} attempts"
    )))
}

/// Seconds to wait: the JSON body's precise value, else the header's.
async fn retry_after(res: Response) -> f64 {
    let header = res
        .headers()
        .get(RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok());
    let body: Option<Value> = res.json().await.ok();
    body.and_then(|b| b["retry_after"].as_f64())
        .or(header)
        .unwrap_or(5.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_post_has_no_note() {
        let mut post = Post {
            name: "live emma reaction",
            color: 0x0066cc,
            event: 1_764_200_401_234,
            content: None,
            footer: None,
        };
        let plain = post.payload().unwrap();
        assert_eq!(plain["embeds"][0]["title"], "live emma reaction!");
        assert_eq!(
            plain["embeds"][0]["timestamp"],
            "2025-11-26T23:40:01.234+00:00"
        );
        assert!(plain.get("content").is_none());
        assert!(plain["embeds"][0].get("footer").is_none());
        post.footer = Some("backfill");
        assert_eq!(
            post.payload().unwrap()["embeds"][0]["footer"]["text"],
            "backfill"
        );
    }
}
