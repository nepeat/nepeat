use crate::Look;
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

/// How long somebody may take at the provider.
pub(crate) const SECONDS: i64 = 10 * 60;
/// Enough for a program that asks for a yes with a long state of its own. The cookie of an attempt still fits into 4096 bytes.
const LONGEST_PATH: usize = 2048;

/// A sign-in that is under way. The browser keeps it, sealed, so that nobody can fill a table here without signing in.
#[derive(Deserialize, Serialize)]
pub(crate) struct Attempt {
    pub state: String,
    pub nonce: String,
    pub verifier: String,
    pub to: String,
    pub until: i64,
}

impl Attempt {
    pub fn seal(&self, key: &Hmac<Sha256>) -> String {
        let text = BASE64.encode(serde_json::to_vec(self).expect("an attempt is JSON"));
        let seal = key.clone().chain_update(&text).finalize().into_bytes();
        format!("{text}.{}", BASE64.encode(seal))
    }

    pub fn open(key: &Hmac<Sha256>, value: &str, state: &str) -> Option<Self> {
        let (text, seal) = value.split_once('.')?;
        key.clone()
            .chain_update(text)
            .verify_slice(&BASE64.decode(seal).ok()?)
            .ok()?;
        let attempt: Self = serde_json::from_slice(&BASE64.decode(text).ok()?).ok()?;
        (attempt.state == state && attempt.until > now()).then(|| Self {
            to: local_path(Some(&attempt.to)),
            ..attempt
        })
    }
}

pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(i64::MAX, |time| time.as_secs() as i64)
}

/// Each attempt has a cookie of its own, so that two tabs do not disturb each other. Without a state, how all of them begin.
pub(crate) fn attempt_cookie(look: &Look, state: &str) -> String {
    let which = if state.is_empty() {
        String::new()
    } else {
        BASE64.encode(&Sha256::digest(state)[..9])
    };
    format!("__Host-{}-attempt-{which}", look.name)
}

/// Where to go after the sign-in, or the first page when that is not a path in this app.
pub(crate) fn local_path(path: Option<&str>) -> String {
    let base = Url::parse("https://app.invalid").expect("an address");
    let path = path.filter(|path| path.starts_with('/') && path.len() <= LONGEST_PATH);
    path.and_then(|path| base.join(path).ok())
        .filter(|url| url.origin() == base.origin())
        .map(|url| url[url::Position::BeforePath..url::Position::AfterQuery].to_owned())
        .filter(|path| !path.starts_with("//") && path.len() <= LONGEST_PATH)
        .unwrap_or_else(|| "/".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use hmac::KeyInit;

    #[test]
    fn only_a_path_in_this_app_is_followed() {
        for (path, local) in [
            ("/", "/"),
            ("/a?q=blue+drill", "/a?q=blue+drill"),
            ("/a#b", "/a"),
            ("https://evil.example.com/", "/"),
            ("//evil.example.com", "/"),
            ("//evil.example.com/a", "/"),
            ("/\\evil.example.com", "/"),
            ("/\t/evil.example.com", "/"),
            ("\\\\evil.example.com", "/"),
            ("javascript:alert(1)", "/"),
            ("/.//evil.example.com", "/"),
            ("/a/..//evil.example.com", "/"),
            ("/%2e//evil.example.com", "/"),
            ("/.\\/evil.example.com", "/"),
            ("/a\r\nSet-Cookie: b=c", "/aSet-Cookie:%20b=c"),
            ("", "/"),
        ] {
            assert_eq!(local_path(Some(path)), local, "{path:?}");
        }
        assert_eq!(local_path(None), "/");
        assert_eq!(local_path(Some(&format!("/{}", "a".repeat(5000)))), "/");
        assert_eq!(local_path(Some(&format!("/{}", "\u{e9}".repeat(400)))), "/");
    }

    #[test]
    fn an_attempt_opens_only_unchanged_in_time_and_for_its_state() {
        let key = Hmac::new_from_slice(b"key").unwrap();
        let attempt = |until| Attempt {
            state: "state".into(),
            nonce: "nonce".into(),
            verifier: "verifier".into(),
            to: "//evil.example.com".into(),
            until,
        };
        let sealed = attempt(now() + 5).seal(&key);
        assert_eq!(Attempt::open(&key, &sealed, "state").unwrap().to, "/");
        assert!(Attempt::open(&key, &sealed, "other").is_none());
        assert!(Attempt::open(&key, &attempt(now()).seal(&key), "state").is_none());
        assert!(Attempt::open(&Hmac::new_from_slice(b"other").unwrap(), &sealed, "state").is_none());
        let (text, seal) = sealed.split_once('.').unwrap();
        let forged = BASE64.encode(
            BASE64
                .decode(text)
                .unwrap()
                .escape_ascii()
                .to_string()
                .replace("verifier", "mine"),
        );
        for value in ["", ".", "a.b", text, &format!("{text}."), &format!("{forged}.{seal}")] {
            assert!(Attempt::open(&key, value, "state").is_none(), "{value}");
        }
    }
}
