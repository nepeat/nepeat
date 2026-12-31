//! A way in for programs, such as an assistant in a chat: OAuth with PKCE, as the Model Context Protocol asks for it. A
//! program registers itself, a signed-in person says yes on a page of ours, and the program gets tokens for one address and
//! one permission. They open nothing else, and a session does not open what is for programs.

use crate::{
    Door, Refused, SignedIn, failure, is_token,
    limits::Visitor,
    page, query_of,
    sessions::{hash, secret},
    unavailable, wait_a_minute,
};
use axum::{
    Extension, Json, Router,
    body::{Body, Bytes, to_bytes},
    extract::{Path, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header, request::Parts},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, prelude::BASE64_STANDARD, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use url::{Host, Url, form_urlencoded};

const ACCESS_SECONDS: i64 = 60 * 60;
const CODE_SECONDS: i64 = 60;
/// Registering needs no sign-in, so what nobody said yes to is only kept for a day and up to this number.
const MOST_UNUSED: i64 = 5000;
const LARGEST_BODY: usize = 16 * 1024;
const BODY_TIME: Duration = Duration::from_secs(10);
pub(crate) type Deciding = tokio::sync::Mutex<HashMap<String, Instant>>;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sign_in_programs (
    id text PRIMARY KEY,
    -- What it calls itself.
    name text NOT NULL,
    redirects text[] NOT NULL,
    secret_hash bytea,
    registered_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sign_in_codes (
    code_hash bytea PRIMARY KEY,
    session_hash bytea NOT NULL REFERENCES sign_in_sessions ON DELETE CASCADE,
    program_id text NOT NULL REFERENCES sign_in_programs ON DELETE CASCADE,
    name text NOT NULL,
    scope text NOT NULL,
    redirect text NOT NULL,
    challenge text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sign_in_connections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    login_id bigint NOT NULL REFERENCES sign_in_logins ON DELETE CASCADE,
    program_id text NOT NULL REFERENCES sign_in_programs,
    name text NOT NULL,
    scope text NOT NULL,
    made_at timestamptz NOT NULL DEFAULT now(),
    used_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz
);
CREATE TABLE IF NOT EXISTS sign_in_tokens (
    access_hash bytea PRIMARY KEY,
    access_until timestamptz NOT NULL,
    refresh_hash bytea NOT NULL UNIQUE,
    replaced_at timestamptz,
    connection_id bigint NOT NULL REFERENCES sign_in_connections ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS sign_in_tokens_of ON sign_in_tokens (connection_id);
";

/// A connection counts while nobody ended it, it was used in the last 90 days, and its person is still on the list.
macro_rules! valid {
    ($rest:literal) => {
        concat!(
            "FROM sign_in_connections c JOIN sign_in_logins l ON l.id = c.login_id
             WHERE c.ended_at IS NULL AND c.used_at > now() - interval '90 days'
               AND l.issuer = $1 AND l.address = ANY($2) ",
            $rest
        )
    };
}

/// What a program gets when somebody says yes.
pub struct Grant {
    /// Where programs go, such as `/mcp`.
    pub path: &'static str,
    /// Its name in the protocol. Another permission needs another one.
    pub scope: &'static str,
    /// For the person who decides.
    pub can: &'static str,
    pub cannot: &'static str,
}

/// What every request of a program carries. Nothing else can make one.
#[derive(Clone)]
pub struct Connection {
    door: Door,
    pub id: i64,
    /// As the person called it.
    pub name: String,
}

impl Connection {
    /// Holds it until a write commits, one write at a time. Ending it waits for that; when it has ended, this is false.
    pub async fn hold(&self, db: &mut PgConnection) -> sqlx::Result<bool> {
        let settings = &self.door.0.settings;
        let held: Option<i64> = sqlx::query_scalar(concat!("SELECT c.id ", valid!("AND c.id = $3 FOR UPDATE OF c")))
            .bind(&settings.issuer)
            .bind(&settings.people)
            .bind(self.id)
            .fetch_optional(db)
            .await?;
        Ok(held.is_some())
    }

    pub async fn is_active(&self) -> sqlx::Result<bool> {
        Ok(self.door.connection(self.id).await?.is_some())
    }
}

/// The token of an `Authorization` header, when it looks like one of ours.
pub fn bearer(headers: &HeaderMap) -> Option<&str> {
    let (kind, token) = headers.get(header::AUTHORIZATION)?.to_str().ok()?.split_once(' ')?;
    (kind.eq_ignore_ascii_case("bearer") && is_token(token)).then_some(token)
}

type Shared = State<(Door, &'static Grant)>;

/// The addresses in front of the door, and those for a signed-in person.
pub(crate) fn routes(door: &Door, grant: &'static Grant) -> (Router, Router) {
    let front = Router::new()
        .route("/.well-known/oauth-protected-resource", get(resource))
        .route(
            &format!("/.well-known/oauth-protected-resource{}", grant.path),
            get(resource),
        )
        .route("/.well-known/oauth-authorization-server", get(server))
        .route("/oauth/register", post(register))
        .route("/oauth/token", post(token))
        .with_state((door.clone(), grant));
    let inside = Router::new()
        .route("/oauth/authorize", get(ask).post(answer))
        .route("/auth/connections", get(list))
        .route("/auth/connections/{id}/end", post(end))
        .with_state((door.clone(), grant));
    (front, inside)
}

impl Door {
    /// The connection with this number while it counts, for what is not asked with a token of its own.
    pub async fn connection(&self, id: i64) -> sqlx::Result<Option<Connection>> {
        let settings = &self.0.settings;
        let name: Option<String> = sqlx::query_scalar(concat!("SELECT c.name ", valid!("AND c.id = $3")))
            .bind(&settings.issuer)
            .bind(&settings.people)
            .bind(id)
            .fetch_optional(&self.0.pool)
            .await?;
        Ok(name.map(|name| Connection {
            door: self.clone(),
            id,
            name,
        }))
    }

    pub fn origin(&self) -> &str {
        &self.0.settings.origin
    }

    /// Whether this visitor has tried too many made-up tokens in the last minute.
    pub fn is_guessing(&self, parts: &Parts) -> bool {
        self.0.unknown_tokens.is_full(self.visitor(parts))
    }

    pub fn note_guess(&self, parts: &Parts) {
        self.0.unknown_tokens.enter(self.visitor(parts));
    }

    async fn program(&self, parts: &Parts, grant: &Grant) -> Result<Connection, Refused> {
        let token = bearer(&parts.headers).ok_or(Refused::SignIn)?;
        if self.is_guessing(parts)
            && !self.0.access.contains(
                &hash(token), &self.0.pool,
                "SELECT access_hash FROM sign_in_tokens WHERE access_until > now() ORDER BY access_until DESC LIMIT $1",
            ).await.map_err(|error| unavailable(&error))?
        {
            return Err(Refused::TooMany);
        }
        let settings = &self.0.settings;
        let found: Option<(i64, String)> = sqlx::query_as(concat!(
            "SELECT c.id, c.name ",
            valid!(
                "AND c.scope = $4 AND c.id =
                 (SELECT connection_id FROM sign_in_tokens WHERE access_hash = $3 AND access_until > now())"
            )
        ))
        .bind(&settings.issuer)
        .bind(&settings.people)
        .bind(hash(token))
        .bind(grant.scope)
        .fetch_optional(&self.0.pool)
        .await
        .map_err(|error| unavailable(&error))?;
        let Some((id, name)) = found else {
            self.note_guess(parts);
            return Err(Refused::SignIn);
        };
        if !self.0.calls.enter(Visitor::Program(id)) {
            return Err(Refused::TooMany);
        }
        sqlx::query(
            "UPDATE sign_in_connections SET used_at = now() WHERE id = $1 AND used_at < now() - interval '1 minute'",
        )
        .bind(id)
        .execute(&self.0.pool)
        .await
        .map_err(|error| unavailable(&error))?;
        Ok(Connection {
            door: self.clone(),
            id,
            name,
        })
    }
}

/// In front of what is for programs.
pub(crate) async fn guard(State((door, grant)): Shared, request: Request, next: Next) -> Response {
    let (mut parts, body) = request.into_parts();
    let origin = door.origin();
    if parts
        .headers
        .get(header::ORIGIN)
        .is_some_and(|from| from.as_bytes() != origin.as_bytes())
    {
        return failure(StatusCode::FORBIDDEN, "This request came from another site");
    }
    let connection = match door.program(&parts, grant).await {
        Ok(connection) => connection,
        Err(Refused::SignIn) => {
            let invalid = if parts.headers.contains_key(header::AUTHORIZATION) {
                ", error=\"invalid_token\""
            } else {
                ""
            };
            let ask = format!(
                "Bearer resource_metadata=\"{origin}/.well-known/oauth-protected-resource{}\", scope=\"{}\"{invalid}",
                grant.path, grant.scope
            );
            let mut response = failure(StatusCode::UNAUTHORIZED, "This needs a connection");
            if let Ok(ask) = HeaderValue::from_str(&ask) {
                response.headers_mut().insert(header::WWW_AUTHENTICATE, ask);
            }
            return response;
        }
        Err(refused) => return door.refuse(refused, &parts),
    };
    parts.extensions.insert(connection);
    next.run(Request::from_parts(parts, body)).await
}

async fn resource(State((door, grant)): Shared) -> Json<Value> {
    let origin = door.origin();
    Json(json!({
        "resource": format!("{origin}{}", grant.path),
        "resource_name": door.0.look.name,
        "authorization_servers": [origin],
        "scopes_supported": [grant.scope],
        "bearer_methods_supported": ["header"],
    }))
}

async fn server(State((door, grant)): Shared) -> Json<Value> {
    let origin = door.origin();
    Json(json!({
        "issuer": origin,
        "authorization_endpoint": format!("{origin}/oauth/authorize"),
        "token_endpoint": format!("{origin}/oauth/token"),
        "registration_endpoint": format!("{origin}/oauth/register"),
        "scopes_supported": [grant.scope],
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "token_endpoint_auth_methods_supported": ["none", "client_secret_post", "client_secret_basic"],
        "code_challenge_methods_supported": ["S256"],
    }))
}

/// An error of the protocol.
fn wrong(status: StatusCode, error: &str) -> Response {
    (status, Json(json!({ "error": error }))).into_response()
}

fn is_kind(parts: &Parts, kind: &str) -> bool {
    parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .unwrap_or_default()
                .trim()
                .eq_ignore_ascii_case(kind)
        })
}

/// Of a query or a form. Nothing when a name is there twice, because then two readers could see two different requests.
fn parameters(text: &[u8]) -> Option<HashMap<String, String>> {
    let mut all = HashMap::new();
    form_urlencoded::parse(text)
        .into_owned()
        .all(|(name, value)| all.insert(name, value).is_none())
        .then_some(all)
}

/// A name without what could make it look like something else.
fn plain(name: &str) -> String {
    let is_hidden = |c: char| {
        c.is_control()
            || matches!(c, '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
    };
    let name: String = name.chars().filter(|&c| !is_hidden(c)).take(60).collect();
    name.trim().to_owned()
}

/// https, or a program on the person's own computer.
fn is_redirect(address: &str) -> bool {
    let Ok(url) = Url::parse(address) else { return false };
    let is_here = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => return false,
    };
    address.len() <= 512
        && address.bytes().all(|byte| byte.is_ascii_graphic() && byte != b'\\')
        && (url.scheme() == "https" || url.scheme() == "http" && is_here)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && !url
            .query_pairs()
            .any(|(name, _)| ["code", "state", "error", "iss"].contains(&&*name))
}

#[derive(Deserialize)]
struct Registration {
    redirect_uris: Vec<String>,
    #[serde(default)]
    client_name: String,
    token_endpoint_auth_method: Option<String>,
}

async fn read_form(body: Body) -> Option<Bytes> {
    tokio::time::timeout(BODY_TIME, to_bytes(body, LARGEST_BODY))
        .await
        .ok()?
        .ok()
}

async fn register(State((door, grant)): Shared, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if !is_kind(&parts, "application/json") {
        return wrong(StatusCode::UNSUPPORTED_MEDIA_TYPE, "invalid_request");
    }
    let Some(body) = read_form(body).await else {
        return wrong(StatusCode::BAD_REQUEST, "invalid_client_metadata");
    };
    let Some(_place) = door.0.programs.turn(door.visitor(&parts)).await else {
        return wait_a_minute(wrong(StatusCode::TOO_MANY_REQUESTS, "temporarily_unavailable"));
    };
    let Ok(asked) = serde_json::from_slice::<Registration>(&body) else {
        return wrong(StatusCode::BAD_REQUEST, "invalid_client_metadata");
    };
    if !(1..=8).contains(&asked.redirect_uris.len()) || !asked.redirect_uris.iter().all(|address| is_redirect(address))
    {
        return wrong(StatusCode::BAD_REQUEST, "invalid_redirect_uri");
    }
    let method = asked.token_endpoint_auth_method.unwrap_or("client_secret_basic".into());
    if !["none", "client_secret_post", "client_secret_basic"].contains(&&*method) {
        return wrong(StatusCode::BAD_REQUEST, "invalid_client_metadata");
    }
    let mut name = plain(&asked.client_name);
    if name.is_empty() {
        name = "Assistant".into();
    }
    let id = secret();
    let key = (method != "none").then(secret);
    let added = async {
        let mut deciding = door.0.deciding.lock().await;
        let now = Instant::now();
        deciding.retain(|_, until| *until > now);
        sqlx::query("INSERT INTO sign_in_programs (id, name, redirects, secret_hash) VALUES ($1, $2, $3, $4)")
            .bind(&id)
            .bind(&name)
            .bind(&asked.redirect_uris)
            .bind(key.as_deref().map(hash))
            .execute(&door.0.pool)
            .await?;
        sqlx::query(
            "DELETE FROM sign_in_programs WHERE id IN (
                SELECT id FROM (
                    SELECT id, registered_at, row_number() OVER (ORDER BY registered_at DESC) AS place
                    FROM sign_in_programs p
                    WHERE NOT EXISTS (SELECT FROM sign_in_connections WHERE program_id = p.id)
                      AND NOT EXISTS (SELECT FROM sign_in_codes WHERE program_id = p.id AND expires_at > now())
                      AND p.id <> ALL($2)
                ) unused WHERE place > $1 OR registered_at < now() - interval '1 day')",
        )
        .bind(MOST_UNUSED)
        .bind(deciding.keys().collect::<Vec<_>>())
        .execute(&door.0.pool)
        .await
    };
    if let Err(error) = added.await {
        return door.refuse(unavailable(&error), &parts);
    }
    let mut answer = json!({
        "client_id": id,
        "client_name": name,
        "redirect_uris": asked.redirect_uris,
        "token_endpoint_auth_method": method,
        "grant_types": ["authorization_code", "refresh_token"],
        "response_types": ["code"],
        "scope": grant.scope,
    });
    if let Some(key) = key {
        answer["client_secret"] = json!(key);
        answer["client_secret_expires_at"] = json!(0);
    }
    (StatusCode::CREATED, Json(answer)).into_response()
}

/// A request for a yes that is in order.
struct Asked {
    program: String,
    name: String,
    redirect: Url,
}

impl Door {
    async fn asked(&self, grant: &Grant, all: &HashMap<String, String>) -> Result<Option<Asked>, Refused> {
        let get = |name: &str| all.get(name).map_or("", String::as_str);
        let (program, redirect) = (get("client_id"), get("redirect_uri"));
        let scope = get("scope");
        if !is_token(program)
            || get("response_type") != "code"
            || get("code_challenge_method") != "S256"
            || !is_token(get("code_challenge"))
            || get("resource") != format!("{}{}", self.origin(), grant.path)
            || !(scope.is_empty() || scope.split(' ').any(|one| one == grant.scope))
            || get("state").len() > 1024
        {
            return Ok(None);
        }
        let known: Option<(String, Vec<String>)> =
            sqlx::query_as("SELECT name, redirects FROM sign_in_programs WHERE id = $1")
                .bind(program)
                .fetch_optional(&self.0.pool)
                .await
                .map_err(|error| unavailable(&error))?;
        Ok(known
            .filter(|(_, redirects)| redirects.iter().any(|address| address == redirect))
            .and_then(|(name, _)| {
                Some(Asked {
                    program: program.to_owned(),
                    name,
                    redirect: Url::parse(redirect).ok()?,
                })
            }))
    }
}

/// The form sends the whole request again. Keep the registration while the person decides.
async fn ask(State((door, grant)): Shared, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let Some(all) = parameters(query_of(&parts)) else {
        return page::not_valid(door.0.look);
    };
    let mut deciding = door.0.deciding.lock().await;
    match door.asked(grant, &all).await {
        Ok(Some(asked)) => {
            let now = Instant::now();
            deciding.retain(|_, until| *until > now);
            if deciding.len() >= MOST_UNUSED as usize && !deciding.contains_key(&asked.program) {
                return door.refuse(Refused::TooMany, &parts);
            }
            deciding.insert(asked.program, now + Duration::from_secs(600));
            page::consent(door.0.look, grant, &asked.name, &asked.redirect, &all)
        }
        Ok(None) => page::not_valid(door.0.look),
        Err(refused) => door.refuse(refused, &parts),
    }
}

/// The guard has made sure that this comes from our own page.
async fn answer(State((door, grant)): Shared, Extension(person): Extension<SignedIn>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let all = to_bytes(body, LARGEST_BODY).await.ok();
    let Some(all) = all.and_then(|body| parameters(&body)) else {
        return page::not_valid(door.0.look);
    };
    let asked = match door.asked(grant, &all).await {
        Ok(Some(asked)) => asked,
        Ok(None) => return page::not_valid(door.0.look),
        Err(refused) => return door.refuse(refused, &parts),
    };
    let mut back = asked.redirect;
    let is_allowed = all.get("answer").is_some_and(|answer| answer == "allow");
    if is_allowed {
        let name = all.get("name").map(|name| plain(name)).filter(|name| !name.is_empty());
        let code = secret();
        let kept = sqlx::query(
            "WITH old AS (DELETE FROM sign_in_codes WHERE expires_at <= now())
             INSERT INTO sign_in_codes (code_hash, session_hash, program_id, name, scope, redirect, challenge, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(secs => $8::float8))",
        )
        .bind(hash(&code))
        .bind(hash(&person.token))
        .bind(&asked.program)
        .bind(name.unwrap_or(asked.name))
        .bind(grant.scope)
        .bind(&all["redirect_uri"])
        .bind(&all["code_challenge"])
        .bind(CODE_SECONDS)
        .execute(&door.0.pool)
        .await;
        if let Err(error) = kept {
            return door.refuse(unavailable(&error), &parts);
        }
        back.query_pairs_mut().append_pair("code", &code);
    } else {
        back.query_pairs_mut().append_pair("error", "access_denied");
    }
    if let Some(state) = all.get("state") {
        back.query_pairs_mut().append_pair("state", state);
    }
    page::lead_back(door.0.look, &back, is_allowed)
}

async fn token(State((door, grant)): Shared, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if !is_kind(&parts, "application/x-www-form-urlencoded") {
        return wrong(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let Some(body) = read_form(body).await else {
        return wrong(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let Some(_place) = door.0.programs.turn(door.visitor(&parts)).await else {
        return wait_a_minute(wrong(StatusCode::TOO_MANY_REQUESTS, "temporarily_unavailable"));
    };
    let Some(form) = parameters(&body) else {
        return wrong(StatusCode::BAD_REQUEST, "invalid_request");
    };
    let get = |name: &str| form.get(name).map_or("", String::as_str);
    if get("resource") != format!("{}{}", door.origin(), grant.path) {
        return wrong(StatusCode::BAD_REQUEST, "invalid_target");
    }
    let made = async {
        let Some(program) = authenticate(&door.0.pool, &parts.headers, &form).await? else {
            return Ok(Err((StatusCode::UNAUTHORIZED, "invalid_client")));
        };
        let tokens = match get("grant_type") {
            "authorization_code" => door.redeem(&program, &form).await?,
            "refresh_token" => door.refresh(&program, get("refresh_token")).await?,
            _ => return Ok(Err((StatusCode::BAD_REQUEST, "unsupported_grant_type"))),
        };
        Ok(tokens.ok_or((StatusCode::BAD_REQUEST, "invalid_grant")))
    };
    let made = made.await;
    if let Ok(Ok(tokens)) = &made {
        door.0.access.add(&tokens.access).await;
    }
    match made {
        Ok(Ok(Tokens { access, refresh })) => Json(json!({
            "token_type": "Bearer",
            "access_token": access,
            "refresh_token": refresh,
            "expires_in": ACCESS_SECONDS,
            "scope": grant.scope,
        }))
        .into_response(),
        Ok(Err((status, error))) => wrong(status, error),
        Err(error) => door.refuse(unavailable(&error), &parts),
    }
}

/// The number of the program, when it shows the secret that it got, or shows none and got none.
async fn authenticate(
    pool: &PgPool,
    headers: &HeaderMap,
    form: &HashMap<String, String>,
) -> sqlx::Result<Option<String>> {
    let mut id = form.get("client_id").cloned();
    let mut key = form.get("client_secret").cloned();
    if let Some(basic) = headers.get(header::AUTHORIZATION) {
        let pair = basic
            .to_str()
            .ok()
            .and_then(|basic| basic.split_once(' '))
            .filter(|(kind, _)| kind.eq_ignore_ascii_case("basic"))
            .and_then(|(_, pair)| String::from_utf8(BASE64_STANDARD.decode(pair).ok()?).ok());
        let Some((name, secret)) = pair.as_deref().and_then(|pair| pair.split_once(':')) else {
            return Ok(None);
        };
        if key.is_some() || id.is_some_and(|id| id != name) {
            return Ok(None);
        }
        (id, key) = (Some(name.to_owned()), Some(secret.to_owned()));
    }
    let Some(id) = id.filter(|id| is_token(id)) else {
        return Ok(None);
    };
    sqlx::query_scalar("SELECT id FROM sign_in_programs WHERE id = $1 AND secret_hash IS NOT DISTINCT FROM $2")
        .bind(id)
        .bind(key.as_deref().map(hash))
        .fetch_optional(pool)
        .await
}

struct Tokens {
    access: String,
    refresh: String,
}

async fn issue(db: &mut PgConnection, connection: i64) -> sqlx::Result<Tokens> {
    let (access, refresh) = (secret(), secret());
    sqlx::query(
        "INSERT INTO sign_in_tokens (access_hash, access_until, refresh_hash, connection_id)
         VALUES ($1, now() + make_interval(secs => $2::float8), $3, $4)",
    )
    .bind(hash(&access))
    .bind(ACCESS_SECONDS)
    .bind(hash(&refresh))
    .bind(connection)
    .execute(db)
    .await?;
    Ok(Tokens { access, refresh })
}

impl Door {
    /// A code is gone after the first try with it, also when that was wrong. It counts only while the person who said yes is
    /// signed in.
    async fn redeem(&self, program: &str, form: &HashMap<String, String>) -> sqlx::Result<Option<Tokens>> {
        let get = |name: &str| form.get(name).map_or("", String::as_str);
        let settings = &self.0.settings;
        let mut tx = self.0.pool.begin().await?;
        let found: Option<(i64, String, String, String, String)> = sqlx::query_as(
            "DELETE FROM sign_in_codes c USING sign_in_sessions s, sign_in_logins l
             WHERE c.code_hash = $1 AND c.program_id = $2 AND c.expires_at > now()
               AND s.token_hash = c.session_hash AND s.expires_at > now()
               AND l.id = s.login_id AND l.issuer = $3 AND l.address = ANY($4)
             RETURNING l.id, c.name, c.scope, c.redirect, c.challenge",
        )
        .bind(hash(get("code")))
        .bind(program)
        .bind(&settings.issuer)
        .bind(&settings.people)
        .fetch_optional(&mut *tx)
        .await?;
        let made = BASE64.encode(Sha256::digest(get("code_verifier")));
        let tokens = match found {
            Some((login, name, scope, redirect, challenge))
                if redirect == get("redirect_uri") && challenge == made && get("code_verifier").len() >= 43 =>
            {
                let connection: i64 = sqlx::query_scalar(
                    "INSERT INTO sign_in_connections (login_id, program_id, name, scope) VALUES ($1, $2, $3, $4) RETURNING id",
                )
                .bind(login)
                .bind(program)
                .bind(name)
                .bind(scope)
                .fetch_one(&mut *tx)
                .await?;
                println!("security event=connected login={login} connection={connection}");
                Some(issue(&mut tx, connection).await?)
            }
            _ => None,
        };
        tx.commit().await?;
        Ok(tokens)
    }

    /// Each refresh token is good for one time. When one comes back later, somebody else has a copy, so the connection ends.
    async fn refresh(&self, program: &str, token: &str) -> sqlx::Result<Option<Tokens>> {
        let settings = &self.0.settings;
        let mut tx = self.0.pool.begin().await?;
        let connection: Option<i64> = sqlx::query_scalar(concat!(
            "SELECT c.id ",
            valid!(
                "AND c.program_id = $3 AND c.id = (SELECT connection_id FROM sign_in_tokens WHERE refresh_hash = $4)
                 FOR UPDATE OF c"
            )
        ))
        .bind(&settings.issuer)
        .bind(&settings.people)
        .bind(program)
        .bind(hash(token))
        .fetch_optional(&mut *tx)
        .await?;
        let Some(connection) = connection else { return Ok(None) };
        // Whoever was sent the answer and did not get it asks again at once. That is no copy, but it gets nothing either.
        let replaced: Option<bool> = sqlx::query_scalar(
            "SELECT replaced_at < now() - interval '15 seconds' FROM sign_in_tokens WHERE refresh_hash = $1",
        )
        .bind(hash(token))
        .fetch_one(&mut *tx)
        .await?;
        let tokens = match replaced {
            Some(true) => {
                finish(&mut tx, connection).await?;
                None
            }
            Some(false) => None,
            None => {
                sqlx::query("UPDATE sign_in_tokens SET replaced_at = now() WHERE refresh_hash = $1")
                    .bind(hash(token))
                    .execute(&mut *tx)
                    .await?;
                sqlx::query(
                    "DELETE FROM sign_in_tokens WHERE connection_id = $1 AND replaced_at < now() - interval '30 days'",
                )
                .bind(connection)
                .execute(&mut *tx)
                .await?;
                Some(issue(&mut tx, connection).await?)
            }
        };
        tx.commit().await?;
        Ok(tokens)
    }
}

/// Its name stays, for what came in through it.
pub(crate) async fn finish(db: &mut PgConnection, connection: i64) -> sqlx::Result<()> {
    sqlx::query("UPDATE sign_in_connections SET ended_at = now() WHERE id = $1")
        .bind(connection)
        .execute(&mut *db)
        .await?;
    sqlx::query("DELETE FROM sign_in_tokens WHERE connection_id = $1")
        .bind(connection)
        .execute(db)
        .await?;
    println!("security event=disconnected connection={connection}");
    Ok(())
}

/// Everybody of the home sees all of them and can end each.
async fn list(State((door, _)): Shared, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let settings = &door.0.settings;
    let found: sqlx::Result<Vec<(i64, String, String, String)>> = sqlx::query_as(concat!(
        "SELECT c.id, c.name, to_json(c.made_at) #>> '{}', to_json(c.used_at) #>> '{}' ",
        valid!("ORDER BY c.id DESC")
    ))
    .bind(&settings.issuer)
    .bind(&settings.people)
    .fetch_all(&door.0.pool)
    .await;
    match found {
        Ok(all) => {
            let all = all
                .into_iter()
                .map(|(id, name, made, used)| json!({"id":id.to_string(),"name":name,"made":made,"used":used}));
            Json(all.collect::<Vec<Value>>()).into_response()
        }
        Err(error) => door.refuse(unavailable(&error), &parts),
    }
}

async fn end(State((door, _)): Shared, Path(id): Path<i64>, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let ended = async {
        let mut tx = door.0.pool.begin().await?;
        let found: Option<i64> =
            sqlx::query_scalar("SELECT id FROM sign_in_connections WHERE id = $1 AND ended_at IS NULL FOR UPDATE")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(id) = found {
            finish(&mut tx, id).await?;
        }
        tx.commit().await?;
        Ok(found)
    };
    match ended.await {
        Ok(Some(_)) => StatusCode::NO_CONTENT.into_response(),
        Ok(None) => failure(StatusCode::NOT_FOUND, "This connection has ended"),
        Err(error) => door.refuse(unavailable(&error), &parts),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_program_is_answered_over_https_or_on_the_same_computer() {
        for good in [
            "https://capy.example.com/web/callbacks/mcp",
            "https://example.com/back?for=papers",
            "http://localhost:4000/callback",
            "http://127.0.0.1:4000/callback",
            "http://[::1]:4000/callback",
        ] {
            assert!(is_redirect(good), "{good}");
        }
        for bad in [
            "http://example.com/",
            "http://localhost.example.com/",
            "http://127.0.0.1.example.com/",
            "https://user@example.com/",
            "https://example.com/#a",
            "https://example.com/?code=1",
            "https://example.com/?st%61te=1",
            "https://example.com\\@evil.example.com/",
            "https://example.com/a b",
            "javascript:alert(1)",
            "data:text/html,a",
            "app://callback",
            "/callback",
            "",
        ] {
            assert!(!is_redirect(bad), "{bad}");
        }
        assert!(!is_redirect(&format!("https://example.com/{}", "a".repeat(600))));
    }

    #[test]
    fn a_name_shows_all_of_itself() {
        assert_eq!(plain(" cat\u{202e}bot\r\n\u{200b} "), "catbot");
        assert_eq!(plain(&"a".repeat(100)).len(), 60);
    }

    #[test]
    fn a_parameter_that_is_there_twice_is_refused() {
        assert_eq!(parameters(b"a=1&b=2%20").unwrap()["b"], "2 ");
        assert!(parameters(b"a=1&a=2").is_none());
    }
}
