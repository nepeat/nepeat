//! The Protect pieces: the integration API (API key) the service streams from, and the
//! session API (console login or cookie) emma-tool reads archived events and video from.
use anyhow::{Context, Result, ensure};
use reqwest::{
    Client, ClientBuilder, Response,
    header::{COOKIE, HeaderValue, SET_COOKIE},
    redirect::Policy,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

/// A MAC without separators, upper case: `AA:bb-CC...` -> `AABBCC...`.
pub fn normalise_mac(mac: &str) -> String {
    mac.replace([':', '-'], "").to_ascii_uppercase()
}

/// The camera's MAC from EMMA_CAMERA_MAC (colons or dashes optional, any case), normalised.
pub fn mac() -> Result<String> {
    parse_mac(env::var("EMMA_CAMERA_MAC").ok())
}

fn parse_mac(raw: Option<String>) -> Result<String> {
    let raw = raw
        .filter(|v| !v.trim().is_empty())
        .context("EMMA_CAMERA_MAC is not set")?;
    checked_mac(&raw).context("invalid EMMA_CAMERA_MAC")
}

pub fn checked_mac(raw: &str) -> Result<String> {
    let mac = normalise_mac(raw.trim());
    ensure!(
        mac.len() == 12 && mac.bytes().all(|c| c.is_ascii_hexdigit()),
        "expected a 12-digit MAC address"
    );
    Ok(mac)
}

/// The cameras in an EMMA_CAMERA_MACS list, normalised, in its order.
pub fn parse_pool(list: &str) -> Result<Vec<String>> {
    let mut macs = vec![];
    for entry in list.split(',') {
        let mac = checked_mac(entry).context("invalid entry in EMMA_CAMERA_MACS")?;
        ensure!(!macs.contains(&mac), "duplicate MAC in EMMA_CAMERA_MACS");
        macs.push(mac);
    }
    Ok(macs)
}

/// The instance's cameras: EMMA_CAMERA_MACS, else the one in EMMA_CAMERA_MAC.
pub fn macs() -> Result<Vec<String>> {
    match env::var("EMMA_CAMERA_MACS") {
        Ok(list) => parse_pool(&list),
        Err(env::VarError::NotPresent) => Ok(vec![mac()?]),
        Err(e) => Err(e).context("invalid text in EMMA_CAMERA_MACS"),
    }
}

/// Whether `mac` is the `wanted` one, whatever separators and case either uses.
pub fn target(mac: &str, wanted: &str) -> bool {
    normalise_mac(mac) == normalise_mac(wanted)
}

/// PROTECT_INSECURE=1: skip certificate checks for a trusted-LAN recorder.
pub fn insecure() -> bool {
    env::var("PROTECT_INSECURE").as_deref() == Ok("1")
}

fn var(name: &str) -> Result<String> {
    env::var(name).with_context(|| format!("{name} is not set"))
}

/// A client for the recorder: no redirects (credentials stay with the recorder).
pub fn builder() -> ClientBuilder {
    Client::builder()
        .redirect(Policy::none())
        .danger_accept_invalid_certs(insecure())
}

/// `https://PROTECT_IP`, or PROTECT_IP itself when it names a scheme (the loopback tests).
fn origin() -> Result<String> {
    let ip = var("PROTECT_IP")?;
    Ok(if ip.contains("://") {
        ip
    } else {
        format!("https://{ip}")
    })
}

/// `https://PROTECT_IP/proxy/protect`
pub fn base() -> Result<String> {
    Ok(format!("{}/proxy/protect", origin()?))
}

#[derive(Deserialize)]
pub struct Camera {
    pub id: String,
    pub mac: String,
}

/// Find one camera by MAC through the integration API (PROTECT_APIKEY).
pub async fn camera(client: &Client, wanted: &str) -> Result<Camera> {
    let cameras: Vec<Camera> = client
        .get(format!("{}/integration/v1/cameras", base()?))
        .header("X-API-Key", api_key()?)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    cameras
        .into_iter()
        .find(|c| target(&c.mac, wanted))
        .context("configured camera missing from Protect")
}

fn api_key() -> Result<HeaderValue> {
    let mut key = HeaderValue::from_str(&var("PROTECT_APIKEY")?)
        .context("PROTECT_APIKEY is not a header value")?;
    key.set_sensitive(true);
    Ok(key)
}

async fn stream(mac: &str) -> Result<String> {
    let client = builder().timeout(Duration::from_secs(15)).build()?;
    let cam = camera(&client, mac).await?;
    let url = format!("{}/integration/v1/cameras/{}/rtsps-stream", base()?, cam.id);
    let key = api_key()?;
    let mut streams: Value = client
        .get(&url)
        .header("X-API-Key", key.clone())
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    if !streams["high"].is_string() {
        streams = client
            .post(&url)
            .header("X-API-Key", key)
            .json(&json!({"qualities":["high"]}))
            .send()
            .await?
            .error_for_status()?
            .json()
            .await?;
    }
    let stream = streams["high"]
        .as_str()
        .context("Protect did not supply high stream")?;
    ensure!(
        stream.starts_with("rtsps://"),
        "expected secure camera stream"
    );
    Ok(stream.split_once('?').map_or(stream, |(url, _)| url).into())
}

/// A session on the recorder's private API (archived events, video export). The cookie
/// stays in memory: it is never printed, written or handed to a child process.
pub struct Session {
    cookie: HeaderValue,
}

impl Session {
    /// A Cookie header given by the user (PROTECT_COOKIE).
    pub fn from_cookie(cookie: &str) -> Result<Session> {
        let mut cookie =
            HeaderValue::from_str(cookie).context("PROTECT_COOKIE is not a header value")?;
        cookie.set_sensitive(true);
        Ok(Session { cookie })
    }

    /// One login as a local console user that may view recordings. A refused login is not
    /// retried: the console locks accounts out after repeated failures.
    pub async fn login(client: &Client, user: &str, pass: &str) -> Result<Session> {
        let res = client
            .post(format!("{}/api/auth/login", origin()?))
            .timeout(Duration::from_secs(30))
            .json(&json!({"username": user, "password": pass, "rememberMe": false}))
            .send()
            .await
            .context("Protect login request failed")?;
        let status = res.status();
        ensure!(status.is_success(), "Protect login refused (HTTP {status})");
        Self::from_cookie(&session_cookie(
            res.headers()
                .get_all(SET_COOKIE)
                .iter()
                .filter_map(|v| v.to_str().ok()),
        )?)
    }

    /// The IDs of the cameras this account may view. Protect answers searches about any other
    /// camera with an empty list instead of an error.
    pub async fn cameras(&self, client: &Client) -> Result<Vec<String>> {
        #[derive(Deserialize)]
        struct Bootstrap {
            cameras: Vec<Camera>,
        }
        let all: Bootstrap = self.get(client, "api/bootstrap", &[]).await?.json().await?;
        Ok(all.cameras.into_iter().map(|c| c.id).collect())
    }

    /// GET `base()/path` with the session cookie; non-success statuses are errors.
    pub async fn get(
        &self,
        client: &Client,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<Response> {
        let url = format!("{}/{path}", base()?);
        let res = client
            .get(&url)
            .query(query)
            .header(COOKIE, self.cookie.clone())
            .send()
            .await
            .with_context(|| format!("Protect request {path} failed"))?;
        res.error_for_status()
            .with_context(|| format!("Protect refused {path}"))
    }
}

/// The Cookie header for a login's Set-Cookie headers: their name=value parts.
fn session_cookie<'a>(set_cookies: impl Iterator<Item = &'a str>) -> Result<String> {
    let cookie = set_cookies
        .map(|c| c.split_once(';').map_or(c, |(pair, _)| pair).trim())
        .filter(|pair| !pair.is_empty())
        .collect::<Vec<_>>()
        .join("; ");
    ensure!(
        !cookie.is_empty(),
        "Protect login returned no session cookie"
    );
    Ok(cookie)
}

pub async fn record(mac: &str, dir: &Path) -> Result<()> {
    let url = stream(mac).await?;
    let verify = if insecure() { "0" } else { "1" };
    let status = Command::new("ffmpeg")
        .current_dir(dir)
        .kill_on_drop(true)
        .args([
            "-nostdin",
            "-loglevel",
            "quiet",
            "-rtsp_transport",
            "tcp",
            "-timeout",
            "15000000",
            "-tls_verify",
            verify,
            "-i",
            &url,
            "-map",
            "0:v:0",
            "-c",
            "copy",
            "-f",
            "hls",
            "-hls_time",
            "2",
            "-hls_list_size",
            "180",
            "-hls_flags",
            "delete_segments+program_date_time+temp_file",
            "-hls_segment_filename",
            "%09d.ts",
            "live.m3u8",
        ])
        .stderr(Stdio::null())
        .status()
        .await?;
    anyhow::bail!("camera stream ended ({status})")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn target_ignores_separators_and_case() {
        assert!(target("AA:BB:CC:DD:EE:FF", "AABBCCDDEEFF"));
        assert!(target("aa-bb-cc-dd-ee-ff", "AA:BB:CC:DD:EE:FF"));
        assert!(!target("AA:BB:CC:DD:EE:FE", "AABBCCDDEEFF"));
        assert_eq!(normalise_mac("aa:bb-cc:dd:ee:ff"), "AABBCCDDEEFF");
    }
    #[test]
    fn camera_mac_comes_checked_from_the_environment() {
        let mac = |s: &str| parse_mac(Some(s.to_owned()));
        assert_eq!(mac(" aa:bb:cc:dd:ee:ff\n").unwrap(), "AABBCCDDEEFF");
        assert_eq!(mac("AABBCCDDEEFF").unwrap(), "AABBCCDDEEFF");
        let unset = parse_mac(None).unwrap_err().to_string();
        assert_eq!(unset, "EMMA_CAMERA_MAC is not set");
        assert!(mac("").is_err());
        assert!(mac("AA:BB:CC:DD:EE").is_err());
        assert!(mac("GG:BB:CC:DD:EE:FF").is_err());
    }
    #[test]
    fn session_cookie_keeps_name_value_pairs() {
        let headers = [
            "TOKEN=abc; path=/; secure; httponly",
            "csrf=xyz",
            "; path=/",
        ];
        assert_eq!(
            session_cookie(headers.into_iter()).unwrap(),
            "TOKEN=abc; csrf=xyz"
        );
        assert!(session_cookie(std::iter::empty()).is_err());
    }
}
