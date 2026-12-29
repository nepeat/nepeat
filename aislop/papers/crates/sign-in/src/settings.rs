use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;
use std::collections::BTreeSet;
use url::{Host, Url};

const GOOGLE: &str = "https://accounts.google.com";

/// | Name | Value |
/// | --- | --- |
/// | `PUBLIC_URL` | Where the app is, such as `https://papers.example.com` |
/// | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | The client at Google, with the redirect address `PUBLIC_URL/auth/callback` |
/// | `SIGN_IN_EMAILS` | The addresses of the accounts that may come in, with commas between them |
/// | `SIGN_IN_ADMINS` | Optional comma-separated subset of `SIGN_IN_EMAILS`; grants no sign-in rights |
/// | `TRUST_TRAEFIK` | `1` when every request comes through a proxy that sets `X-Real-IP` |
/// | `OIDC_ISSUER`, `OIDC_NAME` | Another provider than Google, and what to call it |
pub struct Settings {
    pub(crate) origin: String,
    pub(crate) issuer: String,
    pub(crate) provider: String,
    pub(crate) client_id: String,
    pub(crate) client_secret: String,
    pub(crate) people: Vec<String>,
    pub(crate) admins: BTreeSet<String>,
    pub(crate) trust_traefik: bool,
    pub(crate) attempt_key: Hmac<Sha256>,
}

impl Settings {
    /// Or everything that is wrong with them. That names the settings, not their values.
    pub fn read(get: impl Fn(&str) -> Option<String>) -> Result<Self, Vec<String>> {
        let mut problems = vec![];
        let mut read = |name: &str| {
            let value = get(name).unwrap_or_default().trim().to_owned();
            if value.is_empty() {
                problems.push(format!("{name} is missing"));
            }
            value
        };
        let (address, client_id, client_secret) =
            (read("PUBLIC_URL"), read("OIDC_CLIENT_ID"), read("OIDC_CLIENT_SECRET"));
        let list = read("SIGN_IN_EMAILS");
        let other = |name: &str| {
            let value = get(name)?.trim().to_owned();
            (!value.is_empty()).then_some(value)
        };
        let issuer = other("OIDC_ISSUER").unwrap_or_else(|| GOOGLE.into());
        let host = Url::parse(&issuer)
            .ok()
            .and_then(|url| url.host_str().map(str::to_owned));
        let host = host.filter(|_| issuer != GOOGLE).unwrap_or_else(|| "Google".into());
        let origin = private(&address).filter(|url| url.path() == "/" && url.query().is_none());
        if origin.is_none() && !address.is_empty() {
            problems.push("PUBLIC_URL must be an https address without a path".into());
        }
        if private(&issuer).is_none() {
            problems.push("OIDC_ISSUER must be an https address".into());
        }
        let addresses = |list: &str| -> BTreeSet<String> {
            list.split(',').map(normal).filter(|email| !email.is_empty()).collect()
        };
        let people = addresses(&list);
        let is_address = |email: &String| email.contains('@') && !email.contains(char::is_whitespace);
        if !list.is_empty() && (people.is_empty() || !people.iter().all(is_address)) {
            problems.push("SIGN_IN_EMAILS must be addresses with commas between them".into());
        }
        let mut admins = addresses(&get("SIGN_IN_ADMINS").unwrap_or_default());
        if !admins.iter().all(is_address) {
            eprintln!("nobody is an admin: SIGN_IN_ADMINS must be addresses with commas between them");
            admins.clear();
        }
        admins.retain(|email| people.contains(email));
        let (Some(origin), true) = (origin, problems.is_empty()) else {
            return Err(problems);
        };
        let mut key = Hmac::<Sha256>::new_from_slice(client_secret.as_bytes()).expect("a key of any length");
        key.update(b"sign-in: an attempt");
        let key = key.finalize().into_bytes();
        Ok(Self {
            origin: origin.origin().ascii_serialization(),
            issuer,
            provider: other("OIDC_NAME").unwrap_or(host),
            client_id,
            client_secret,
            admins,
            people: people.into_iter().collect(),
            trust_traefik: get("TRUST_TRAEFIK").as_deref() == Some("1"),
            attempt_key: Hmac::new_from_slice(&key).expect("a key of any length"),
        })
    }

    /// An https address of its own, which browsers may remember as one that is never reached without https.
    pub(crate) fn is_live(&self) -> bool {
        Url::parse(&self.origin).is_ok_and(|url| url.scheme() == "https" && url.port().is_none())
    }
}

/// Addresses are compared without case.
pub(crate) fn normal(email: &str) -> String {
    email.trim().to_lowercase()
}

fn private(address: &str) -> Option<Url> {
    let url = Url::parse(address).ok()?;
    let is_here = match url.host()? {
        Host::Domain(name) => name == "localhost",
        Host::Ipv4(address) => address.is_loopback(),
        Host::Ipv6(address) => address.is_loopback(),
    };
    (url.scheme() == "https" || (url.scheme() == "http" && is_here)).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMPLETE: [(&str, &str); 4] = [
        ("PUBLIC_URL", "https://app.example.com/"),
        ("OIDC_CLIENT_ID", "id"),
        ("OIDC_CLIENT_SECRET", "secret"),
        ("SIGN_IN_EMAILS", " Demo@example.com,, second@example.com "),
    ];

    fn read(name: &str, value: Option<&str>) -> Result<Settings, Vec<String>> {
        Settings::read(|asked| {
            let complete = COMPLETE
                .iter()
                .find(|(name, _)| *name == asked)
                .map(|(_, value)| *value);
            if asked == name { value } else { complete }.map(str::to_owned)
        })
    }

    #[test]
    fn complete_settings_name_google_and_the_people() {
        let settings = read("", None).ok().unwrap();
        assert_eq!(settings.origin, "https://app.example.com");
        assert_eq!((&*settings.issuer, &*settings.provider), (GOOGLE, "Google"));
        assert_eq!(settings.people, ["demo@example.com", "second@example.com"]);
        assert!(!settings.trust_traefik);
        let other = read("OIDC_ISSUER", Some("https://auth.example.com/o/")).ok().unwrap();
        assert_eq!(other.provider, "auth.example.com");
        assert_eq!(read("OIDC_NAME", Some("Home")).ok().unwrap().provider, "Home");
        assert!(settings.is_live());
        assert!(
            !read("PUBLIC_URL", Some("https://app.example.com:8443"))
                .ok()
                .unwrap()
                .is_live()
        );
        assert!(
            !read("PUBLIC_URL", Some("http://localhost:8080"))
                .ok()
                .unwrap()
                .is_live()
        );
    }

    #[test]
    fn only_a_well_written_list_makes_an_admin() {
        let admins = |list| read("SIGN_IN_ADMINS", list).ok().unwrap().admins;
        for list in [
            None,
            Some(""),
            Some(" , "),
            Some("other@example.com"),
            Some("demo@example.com;second@example.com"),
            Some("\"demo@example.com\""),
            Some("demo@example.com second@example.com"),
            Some("demo@example.com, somebody"),
            Some("demo@example.com, *"),
        ] {
            assert!(admins(list).is_empty(), "{list:?}");
        }
        let both = admins(Some(" DEMO@example.com, other@example.com,"));
        assert_eq!(both.into_iter().collect::<Vec<_>>(), ["demo@example.com"]);
    }

    #[test]
    fn every_problem_is_told_without_its_value() {
        for (name, _) in COMPLETE {
            for value in [None, Some(" ")] {
                assert_eq!(read(name, value).err().unwrap(), [format!("{name} is missing")]);
            }
        }
        for (name, value) in [
            ("PUBLIC_URL", "http://app.example.com"),
            ("PUBLIC_URL", "app.example.com"),
            ("PUBLIC_URL", "https://app.example.com/papers"),
            ("PUBLIC_URL", "http://127.0.0.1.example.com"),
            ("OIDC_ISSUER", "http://accounts.example.com"),
            ("OIDC_ISSUER", "http://localhost.example.com"),
            ("SIGN_IN_EMAILS", "demo@example.com second"),
            ("SIGN_IN_EMAILS", "demo@example.com, somebody"),
            ("SIGN_IN_EMAILS", ","),
        ] {
            let problems = read(name, Some(value)).err();
            let problems = problems.unwrap_or_else(|| panic!("{name}={value} was taken"));
            assert_eq!(problems.len(), 1);
            assert!(
                problems[0].starts_with(name) && !problems[0].contains(value),
                "{problems:?}"
            );
        }
    }
}
