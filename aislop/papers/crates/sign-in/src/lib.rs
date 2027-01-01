//! A door for the web app of one home. Google says who somebody is, a list in the settings says who may come in, and a
//! session of our own remembers it. Everything behind the door is closed, also what is added there later.
//!
//! ```no_run
//! # async fn example(pool: sqlx::PgPool, app: axum::Router, look: &'static sign_in::Look) -> sqlx::Result<()> {
//! let settings = sign_in::Settings::read(|name| std::env::var(name).ok()).expect("the settings");
//! let app = sign_in::Door::open(pool, settings, look).await?.close(app);
//! # Ok(()) }
//! ```

mod admin;
mod attempt;
mod headers;
mod limits;
mod page;
mod programs;
mod provider;
mod sessions;
mod settings;
#[cfg(feature = "stand-in")]
pub mod stand_in;

pub use headers::harden;
pub use limits::Issued;
pub use page::Look;
pub use programs::{Connection, Grant, bearer};
pub use sessions::{end_all, hash, secret};
pub use settings::Settings;

use attempt::{Attempt, attempt_cookie, local_path};
use axum::{
    Json, Router,
    extract::{ConnectInfo, Path, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts},
    middleware::{self, Next},
    response::{IntoResponse, Redirect, Response},
    routing::{get, post},
};
use limits::{Limit, Visitor, Visits};
use page::Notice;
use provider::{Failure, Provider};
use sessions::is_token;
use sqlx::PgPool;
use std::{
    net::{IpAddr, SocketAddr},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
};

/// Unfinished sign-ins that a browser may have, for example in several tabs.
const MOST_ATTEMPTS: usize = 5;
/// Made-up sessions that one visitor may try in a minute. Each costs a question to the database.
const MOST_UNKNOWN: u32 = 300;
/// Requests of one connection in a minute.
const MOST_CALLS: u32 = 600;

#[derive(Clone)]
pub struct Door(Arc<Inside>);

struct Inside {
    look: &'static Look,
    settings: Settings,
    provider: Provider,
    pool: PgPool,
    asks: Limit,
    answers: Limit,
    unknown: Visits,
    sessions: Issued,
    programs: Limit,
    deciding: programs::Deciding,
    unknown_tokens: Visits,
    access: Issued,
    calls: Visits,
    refused: AtomicU64,
}

/// What every request behind the door carries. Nothing else can make one.
#[derive(Clone)]
pub struct SignedIn {
    door: Door,
    token: String,
    login_id: i64,
    address: String,
}

/// For another service that knows people by the same provider.
pub struct Person {
    pub issuer: String,
    /// The permanent number of the account.
    pub subject: String,
    /// The verified address with which it first came in.
    pub address: String,
}

impl SignedIn {
    pub fn login_id(&self) -> i64 {
        self.login_id
    }

    /// Who this is at the provider. Nothing when the login is gone.
    pub async fn person(&self) -> sqlx::Result<Option<Person>> {
        let subject = sqlx::query_scalar("SELECT subject FROM sign_in_logins WHERE id=$1 AND issuer=$2 AND address=$3")
            .bind(self.login_id)
            .bind(&self.door.0.settings.issuer)
            .bind(&self.address)
            .fetch_optional(&self.door.0.pool)
            .await?;
        Ok(subject.map(|subject| Person {
            issuer: self.door.0.settings.issuer.clone(),
            subject,
            address: self.address.clone(),
        }))
    }

    pub fn is_admin(&self) -> bool {
        self.door.0.settings.admins.contains(&self.address)
    }

    pub async fn is_active(&self) -> sqlx::Result<bool> {
        Ok(
            sessions::active_login(&self.door.0.pool, &self.door.0.settings, &self.token)
                .await?
                .is_some(),
        )
    }

    pub async fn is_not_revoked(&self) -> sqlx::Result<bool> {
        sessions::is_not_revoked(&self.door.0.pool, &self.door.0.settings, &self.token).await
    }

    /// Hold the session until a write commits. A concurrent sign-out or allowlist removal waits
    /// for this transaction; if it already finished, the write is refused.
    pub async fn hold(&self, db: &mut sqlx::PgConnection) -> sqlx::Result<bool> {
        sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM sign_in_sessions s JOIN sign_in_logins l ON l.id=s.login_id
             WHERE s.token_hash=$1 AND l.issuer=$2 AND l.address=ANY($3)
             FOR SHARE OF s)",
        )
        .bind(sessions::hash(&self.token))
        .bind(&self.door.0.settings.issuer)
        .bind(&self.door.0.settings.people)
        .fetch_one(db)
        .await
    }
}

enum Refused {
    SignIn,
    TooMany,
    Unavailable,
}

impl Door {
    /// Makes its tables when they are missing, and ends the sessions of everybody who is no longer on the list.
    pub async fn open(pool: PgPool, settings: Settings, look: &'static Look) -> sqlx::Result<Self> {
        sessions::prepare(&pool, &settings).await?;
        Ok(Self(Arc::new(Inside {
            look,
            provider: Provider::new(&settings),
            settings,
            pool,
            asks: Limit::new(),
            answers: Limit::new(),
            unknown: Visits::new(MOST_UNKNOWN),
            sessions: Issued::default(),
            programs: Limit::new(),
            deciding: programs::Deciding::default(),
            unknown_tokens: Visits::new(MOST_UNKNOWN),
            access: Issued::default(),
            calls: Visits::new(MOST_CALLS),
            refused: AtomicU64::new(0),
        })))
    }

    /// Puts everything in `app` behind the door, with its fallback, and adds the few addresses in front of it.
    pub fn close(&self, app: Router) -> Router {
        self.close_beside(app, Router::new())
    }

    /// As [`Self::close`], with a way in for programs that a signed-in person has said yes to. What is in `programs` needs
    /// the token of a connection and carries a [`Connection`]. What is in `tickets` has to check for itself who asks.
    pub fn connect(&self, app: Router, grant: &'static Grant, programs: Router, tickets: Router) -> Router {
        let (front, inside) = programs::routes(self, grant);
        let guard = middleware::from_fn_with_state((self.clone(), grant), programs::guard);
        self.close_beside(app.merge(inside), front.merge(programs.layer(guard)).merge(tickets))
    }

    fn close_beside(&self, app: Router, open: Router) -> Router {
        let front = Router::new()
            .route("/auth/sign-in", get(begin))
            .route("/auth/callback", get(finish))
            .route("/auth/sign-out", post(sign_out))
            .route("/auth/signed-out", get(signed_out))
            .with_state(self.clone())
            .merge(self.0.look.routes())
            .merge(open);
        // In this order, because the fallback of the second one is kept, and only that one is behind the door.
        let app = front.merge(app.layer(middleware::from_fn_with_state(self.clone(), guard)));
        harden(app, self.0.settings.is_live())
    }

    fn visitor(&self, parts: &Parts) -> Visitor {
        let address = if self.0.settings.trust_traefik {
            parts
                .headers
                .get("x-real-ip")
                .and_then(|value| value.to_str().ok()?.trim().parse().ok())
        } else {
            parts
                .extensions
                .get::<ConnectInfo<SocketAddr>>()
                .map(|from| from.0.ip())
        };
        address.map_or(Visitor::Unknown, |address: IpAddr| address.into())
    }

    async fn check(&self, parts: &Parts) -> Result<(i64, String), Refused> {
        let Inside {
            settings,
            pool,
            look,
            unknown,
            ..
        } = &*self.0;
        let Some(token) = session_token(&parts.headers, look) else {
            return Err(Refused::SignIn);
        };
        let visitor = self.visitor(parts);
        if unknown.is_full(visitor)
            && !self.0.sessions.contains(
                &hash(token), pool,
                "SELECT token_hash FROM sign_in_sessions WHERE expires_at > now() ORDER BY expires_at DESC LIMIT $1",
            ).await.map_err(|error| unavailable(&error))?
        {
            return Err(Refused::TooMany);
        }
        match sessions::active_login(pool, settings, token).await {
            Ok(Some(login)) => Ok(login),
            Ok(None) => {
                unknown.enter(visitor);
                Err(Refused::SignIn)
            }
            Err(error) => Err(unavailable(&error)),
        }
    }

    fn page(&self, status: StatusCode, notice: Option<Notice>, to: &str) -> Response {
        let Inside { look, provider, .. } = &*self.0;
        page::sign_in(look, &provider.name, status, notice, to)
    }

    fn refuse(&self, refused: Refused, parts: &Parts) -> Response {
        let name = self.0.look.name;
        let wants_page = parts.method == Method::GET
            && parts
                .headers
                .get(header::ACCEPT)
                .is_some_and(|value| value.to_str().is_ok_and(|v| v.contains("text/html")));
        match refused {
            Refused::SignIn if wants_page => {
                let asked = parts.uri.path_and_query().map(|path| path.as_str());
                self.page(StatusCode::UNAUTHORIZED, None, &local_path(asked))
            }
            Refused::SignIn => failure(StatusCode::UNAUTHORIZED, &format!("Sign in to see {name}")),
            Refused::TooMany => wait_a_minute(failure(StatusCode::TOO_MANY_REQUESTS, "Too many tries. Wait a minute.")),
            Refused::Unavailable => failure(
                StatusCode::SERVICE_UNAVAILABLE,
                &format!("{name} is not available right now"),
            ),
        }
    }

    fn busy(&self, again: &str) -> Response {
        let Inside { look, .. } = &*self.0;
        wait_a_minute(page::try_again(
            look,
            StatusCode::TOO_MANY_REQUESTS,
            "Too many sign-ins at once",
            again,
        ))
    }
}

/// For an app whose sign-in is not set up: it answers, and shows nothing.
pub fn shut(name: &'static str) -> Router {
    let answer = move || async move {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            &format!("Sign-in is not set up, so {name} is closed"),
        )
    };
    harden(Router::new().fallback(answer), false)
}

async fn guard(State(door): State<Door>, request: Request, next: Next) -> Response {
    let (mut parts, body) = request.into_parts();
    let (login_id, address) = match door.check(&parts).await {
        Ok(login) => login,
        Err(refused) => return door.refuse(refused, &parts),
    };
    if is_from_elsewhere(&parts, &door.0.settings.origin) {
        return failure(StatusCode::FORBIDDEN, "This request came from another site");
    }
    let token = session_token(&parts.headers, door.0.look)
        .expect("checked session")
        .to_owned();
    parts.extensions.insert(SignedIn {
        door,
        token,
        login_id,
        address,
    });
    next.run(Request::from_parts(parts, body)).await
}

/// Browsers say where a request comes from, and no page can change that. Another site may only lead somebody here.
fn is_from_elsewhere(parts: &Parts, origin: &str) -> bool {
    let header = |name: &str| parts.headers.get(name).map(HeaderValue::as_bytes);
    let site = header("sec-fetch-site");
    if matches!(parts.method, Method::GET | Method::HEAD) {
        let is_visit = header("sec-fetch-mode") == Some(b"navigate") && header("sec-fetch-dest") == Some(b"document");
        return site.is_some_and(|site| site != b"same-origin" && site != b"none") && !is_visit;
    }
    let from = header("origin");
    (site.is_none() && from.is_none())
        || site.is_some_and(|site| site != b"same-origin")
        || from.is_some_and(|from| from != origin.as_bytes())
}

async fn begin(State(door): State<Door>, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let Inside {
        settings,
        provider,
        look,
        asks,
        ..
    } = &*door.0;
    let to = local_path(query(&parts, "to").as_deref());
    let Some(_place) = asks.turn(door.visitor(&parts)).await else {
        return door.busy(&page::sign_in_link(&to));
    };
    let (target, attempt) = match provider.begin(to).await {
        Ok(begun) => begun,
        Err(failure) => return door.failed(failure, "/"),
    };
    let mut response = Redirect::to(&target).into_response();
    let unfinished: Vec<&str> = cookies(&parts.headers)
        .map(|(name, _)| name)
        .filter(|name| name.starts_with(&attempt_cookie(look, "")))
        .collect();
    if unfinished.len() >= MOST_ATTEMPTS {
        unfinished.iter().for_each(|name| forget(&mut response, name));
    }
    let name = attempt_cookie(look, &attempt.state);
    keep(
        &mut response,
        &name,
        &attempt.seal(&settings.attempt_key),
        attempt::SECONDS,
    );
    response
}

async fn finish(State(door): State<Door>, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let Inside { answers, look, .. } = &*door.0;
    let Some(_place) = answers.turn(door.visitor(&parts)).await else {
        return door.busy(&format!("/auth/callback?{}", parts.uri.query().unwrap_or_default()));
    };
    let state = query(&parts, "state").unwrap_or_default();
    let name = attempt_cookie(look, &state);
    let mut response = door.answer(&parts, &state, &name).await;
    forget(&mut response, &name);
    response
}

impl Door {
    async fn answer(&self, parts: &Parts, state: &str, cookie: &str) -> Response {
        let Inside {
            settings,
            provider,
            look,
            pool,
            ..
        } = &*self.0;
        let sealed = cookies(&parts.headers)
            .find(|(name, _)| *name == cookie)
            .map(|(_, value)| value);
        let Some(attempt) = sealed.and_then(|value| Attempt::open(&settings.attempt_key, value, state)) else {
            return match self.check(parts).await {
                Ok(_) => Redirect::to("/").into_response(),
                Err(_) => {
                    let notice = Notice {
                        title: "That sign-in took too long",
                        detail: "Please start again.",
                    };
                    self.page(StatusCode::BAD_REQUEST, Some(notice), "/")
                }
            };
        };
        if query(parts, "error").is_some() {
            return self.page(StatusCode::OK, None, &attempt.to);
        }
        let identity = match provider
            .finish(&attempt, query(parts, "code"), query(parts, "iss"))
            .await
        {
            Ok(identity) => identity,
            Err(failure) => return self.failed(failure, &attempt.to),
        };
        match sessions::admit(pool, settings, &identity, session_token(&parts.headers, look)).await {
            Ok(Some(admitted)) => {
                self.0.sessions.add(&admitted.token).await;
                println!("security event=signed-in login={}", admitted.login);
                let mut response = Redirect::to(&attempt.to).into_response();
                keep(&mut response, &session_cookie(look), &admitted.token, sessions::SECONDS);
                response
            }
            Ok(None) => {
                self.0.refused.fetch_add(1, Ordering::Relaxed);
                println!("sign-in refused: not on the list");
                self.not_listed(&attempt.to)
            }
            Err(error) => self.refuse(unavailable(&error), parts),
        }
    }

    fn not_listed(&self, to: &str) -> Response {
        let title = format!("This {} account is not on the list", self.0.provider.name);
        self.page(
            StatusCode::FORBIDDEN,
            Some(Notice {
                title: &title,
                detail: "",
            }),
            to,
        )
    }

    fn failed(&self, failure: Failure, to: &str) -> Response {
        if matches!(failure, Failure::Invalid) {
            self.0.refused.fetch_add(1, Ordering::Relaxed);
        }
        let name = &self.0.provider.name;
        let (status, title) = match failure {
            Failure::Unanswered => (StatusCode::BAD_GATEWAY, format!("{name} did not answer as expected")),
            Failure::Invalid => (StatusCode::FORBIDDEN, "That sign-in could not be verified".into()),
        };
        println!(
            "sign-in refused: {}",
            if status == StatusCode::FORBIDDEN {
                "invalid"
            } else {
                "no answer"
            }
        );
        self.page(
            status,
            Some(Notice {
                title: &title,
                detail: "Please try again.",
            }),
            to,
        )
    }
}

async fn sign_out(State(door): State<Door>, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let Inside {
        settings, look, pool, ..
    } = &*door.0;
    if is_from_elsewhere(&parts, &settings.origin) {
        return failure(StatusCode::FORBIDDEN, "This request came from another site");
    }
    if let Some(token) = session_token(&parts.headers, look) {
        match sessions::end(pool, token).await {
            Ok(Some(login)) => println!("security event=signed-out login={login}"),
            Ok(None) => (),
            Err(error) => return door.refuse(unavailable(&error), &parts),
        }
    }
    let mut response = StatusCode::NO_CONTENT.into_response();
    forget(&mut response, &session_cookie(look));
    response
}

async fn signed_out(State(door): State<Door>, request: Request) -> Response {
    let (parts, _) = request.into_parts();
    let to = local_path(query(&parts, "to").as_deref());
    door.page(
        StatusCode::OK,
        Some(Notice {
            title: "Signed out",
            detail: "",
        }),
        &to,
    )
}

impl Look {
    /// The same public files with or without a sign-in door.
    pub fn routes(&'static self) -> Router {
        Router::new().route(
            "/auth/look/{file}",
            get(move |Path(file): Path<String>| async move {
                page::file(self, &file).unwrap_or_else(|| failure(StatusCode::NOT_FOUND, "Not found"))
            }),
        )
    }
}

fn failure(status: StatusCode, text: &str) -> Response {
    (status, Json(serde_json::json!({ "error": text }))).into_response()
}

fn wait_a_minute(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
    response
}

/// Says what kind of error it was. Its text could hold values.
fn unavailable(error: &sqlx::Error) -> Refused {
    let code = error
        .as_database_error()
        .and_then(|error| error.code())
        .unwrap_or("no answer".into());
    eprintln!("sign-in: the database failed: {code}");
    Refused::Unavailable
}

fn query_of(parts: &Parts) -> &[u8] {
    parts.uri.query().unwrap_or_default().as_bytes()
}

fn query(parts: &Parts, name: &str) -> Option<String> {
    let mut all = url::form_urlencoded::parse(query_of(parts));
    all.find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
}

fn cookies(headers: &HeaderMap) -> impl Iterator<Item = (&str, &str)> {
    let all = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok());
    all.flat_map(|value| value.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
}

/// The prefix makes browsers refuse a cookie that another address of the same domain wants to set.
fn session_cookie(look: &Look) -> String {
    format!("__Host-{}", look.name)
}

fn session_token<'a>(headers: &'a HeaderMap, look: &Look) -> Option<&'a str> {
    let name = session_cookie(look);
    cookies(headers)
        .find(|(key, value)| *key == name && is_token(value))
        .map(|(_, value)| value)
}

fn keep(response: &mut Response, name: &str, value: &str, seconds: i64) {
    let cookie = format!("{name}={value}; Path=/; Max-Age={seconds}; HttpOnly; Secure; SameSite=Lax");
    if let Ok(cookie) = HeaderValue::from_str(&cookie) {
        response.headers_mut().append(header::SET_COOKIE, cookie);
    }
}

fn forget(response: &mut Response, name: &str) {
    keep(response, name, "", 0);
}
