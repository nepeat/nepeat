//! Stands in for Google in tests and while developing. It asks for no password, and can be told to lie.

use axum::{
    Json, Router,
    extract::{Form, Query, State},
    http::StatusCode,
    response::{Html, IntoResponse, Redirect, Response},
    routing::{get, post},
};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use hmac::{Hmac, KeyInit, Mac};
use rsa::{
    PrivateKey,
    pkcs1v15::SigningKey,
    signature::{SignatureEncoding, Signer},
    traits::PublicKeyParts,
};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, MutexGuard},
};
use tokio::net::TcpListener;
use url::Url;

pub const CLIENT_ID: &str = "stand-in-client";
pub const CLIENT_SECRET: &str = "stand-in-secret";

static KEYS: LazyLock<[PrivateKey; 2]> =
    LazyLock::new(|| [0, 1].map(|_| PrivateKey::new(&mut rand::rng(), 2048).expect("a key")));

/// What is not true. Nothing by default.
#[derive(Default)]
pub struct Lies {
    /// Replaces claims of the token. `null` leaves one out.
    pub claims: Map<String, Value>,
    pub seal: Seal,
    /// Has thrown away its first key and uses the second.
    pub has_new_key: bool,
    /// Does not answer as expected.
    pub is_down: bool,
}

#[derive(Clone, Copy, Default)]
pub enum Seal {
    #[default]
    Own,
    /// Another key under the name of the own one.
    Foreign,
    /// The client's secret, which more than one side knows.
    Secret,
    Nothing,
}

struct Grant {
    challenge: String,
    redirect: String,
    claims: Map<String, Value>,
}

struct Inside {
    issuer: String,
    accounts: Vec<String>,
    lies: Mutex<Lies>,
    grants: Mutex<HashMap<String, Grant>>,
    asked: Mutex<Vec<String>>,
}

#[derive(Clone)]
pub struct Google(Arc<Inside>);

impl Google {
    /// Starts on `address`, such as `127.0.0.1:0`.
    pub async fn start(address: &str, accounts: &[&str]) -> std::io::Result<Self> {
        let socket = TcpListener::bind(address).await?;
        let google = Self(Arc::new(Inside {
            issuer: format!("http://{}", socket.local_addr()?),
            accounts: accounts.iter().map(|&account| account.to_owned()).collect(),
            lies: Mutex::default(),
            grants: Mutex::default(),
            asked: Mutex::default(),
        }));
        let app = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/keys", get(keys))
            .route("/authorize", get(authorize))
            .route("/token", post(token))
            .with_state(google.clone());
        tokio::spawn(async move { axum::serve(socket, app).await });
        Ok(google)
    }

    pub fn issuer(&self) -> &str {
        &self.0.issuer
    }

    pub fn lies(&self) -> MutexGuard<'_, Lies> {
        self.0.lies.lock().expect("no test failed with it")
    }

    /// Everything the app asked for, without what a browser does.
    pub fn asked(&self) -> Vec<String> {
        self.0.asked.lock().expect("no test failed with it").clone()
    }

    fn note(&self, what: &str) -> Result<(), Response> {
        self.0.asked.lock().expect("no test failed with it").push(what.into());
        if self.lies().is_down {
            Err((StatusCode::BAD_GATEWAY, "<h1>Down</h1>").into_response())
        } else {
            Ok(())
        }
    }
}

async fn discovery(State(google): State<Google>) -> Result<Json<Value>, Response> {
    google.note("discovery")?;
    let issuer = google.issuer();
    Ok(Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/authorize"),
        "token_endpoint": format!("{issuer}/token"),
        "jwks_uri": format!("{issuer}/keys"),
        "response_types_supported": ["code"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["RS256"],
    })))
}

async fn keys(State(google): State<Google>) -> Result<Json<Value>, Response> {
    google.note("keys")?;
    let which = usize::from(google.lies().has_new_key);
    let key = &KEYS[which];
    let number = |number: Box<[u8]>| BASE64.encode(number);
    Ok(Json(json!({"keys": [{
        "kty": "RSA", "alg": "RS256", "use": "sig", "kid": which.to_string(),
        "n": number(key.n().to_be_bytes_trimmed_vartime()), "e": number(key.e().to_be_bytes_trimmed_vartime()),
    }]})))
}

async fn authorize(State(google): State<Google>, Query(mut query): Query<HashMap<String, String>>) -> Response {
    let get = |name: &str| query.get(name).cloned().unwrap_or_default();
    let is_valid = get("client_id") == CLIENT_ID
        && get("response_type") == "code"
        && get("code_challenge_method") == "S256"
        && get("scope") == "openid email"
        && ["code_challenge", "state", "nonce"]
            .iter()
            .all(|name| !get(name).is_empty());
    let (Ok(mut target), true) = (Url::parse(&get("redirect_uri")), is_valid) else {
        return (StatusCode::BAD_REQUEST, "Invalid authorization request").into_response();
    };
    let account = get("account");
    if google.0.accounts.contains(&account) {
        let code = BASE64.encode(rand::random::<[u8; 16]>());
        let claims = json!({"nonce": get("nonce"), "email": account, "email_verified": true,
            "sub": BASE64.encode(Sha256::digest(&account))});
        let grant = Grant {
            challenge: get("code_challenge"),
            redirect: get("redirect_uri"),
            claims: claims.as_object().cloned().unwrap_or_default(),
        };
        google
            .0
            .grants
            .lock()
            .expect("no test failed with it")
            .insert(code.clone(), grant);
        let answer = [("code", &code), ("state", &get("state")), ("iss", &google.0.issuer)];
        target.query_pairs_mut().extend_pairs(answer);
        return Redirect::to(target.as_str()).into_response();
    }
    let links = google.0.accounts.iter().map(|account| {
        query.insert("account".into(), account.clone());
        let link = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(&query)
            .finish();
        format!("<p><a href=\"?{}\">{account}</a></p>", link.replace('&', "&amp;"))
    });
    let links: String = links.collect();
    Html(format!(
        "<!doctype html><title>Test sign-in</title><h1>This stands in for Google</h1>{links}"
    ))
    .into_response()
}

async fn token(
    State(google): State<Google>,
    Form(form): Form<HashMap<String, String>>,
) -> Result<Json<Value>, Response> {
    google.note("token")?;
    let get = |name: &str| form.get(name).map(String::as_str).unwrap_or_default();
    let grant = google
        .0
        .grants
        .lock()
        .expect("no test failed with it")
        .remove(get("code"));
    let grant = grant.filter(|grant| {
        get("grant_type") == "authorization_code"
            && get("client_id") == CLIENT_ID
            && get("client_secret") == CLIENT_SECRET
            && get("redirect_uri") == grant.redirect
            && BASE64.encode(Sha256::digest(get("code_verifier"))) == grant.challenge
    });
    let Some(grant) = grant else {
        return Err((StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_grant"}))).into_response());
    };
    let now = crate::attempt::now();
    let mut claims = grant.claims;
    claims.extend([
        ("iss".into(), json!(google.issuer())),
        ("aud".into(), json!(CLIENT_ID)),
        ("iat".into(), json!(now)),
        ("exp".into(), json!(now + 300)),
    ]);
    let lies = google.lies();
    claims.extend(lies.claims.clone());
    claims.retain(|_, value| !value.is_null());
    let which = usize::from(lies.has_new_key);
    let (algorithm, key) = match lies.seal {
        Seal::Own => ("RS256", which),
        Seal::Foreign => ("RS256", 1 - which),
        Seal::Secret => ("HS256", which),
        Seal::Nothing => ("none", which),
    };
    let head = json!({"alg": algorithm, "typ": "JWT", "kid": which.to_string()});
    let text = format!(
        "{}.{}",
        BASE64.encode(head.to_string()),
        BASE64.encode(Value::Object(claims).to_string())
    );
    let seal = match lies.seal {
        Seal::Own | Seal::Foreign => SigningKey::<Sha256>::new(KEYS[key].clone())
            .sign(text.as_bytes())
            .to_vec(),
        Seal::Secret => {
            let key = Hmac::<Sha256>::new_from_slice(CLIENT_SECRET.as_bytes()).expect("a key of any length");
            key.chain_update(&text).finalize().into_bytes().to_vec()
        }
        Seal::Nothing => vec![],
    };
    let token = format!("{text}.{}", BASE64.encode(seal));
    Ok(Json(
        json!({"access_token": "unused", "token_type": "Bearer", "expires_in": 300, "id_token": token}),
    ))
}
