//! The rules of binventory's sign-in, and what was found when that was attacked. Needs an empty TEST_DATABASE_URL.

use axum::{Router, routing::get};
use reqwest::{Method, StatusCode, header::HeaderMap};
use serde_json::{Value, json};
use sign_in::{
    Door, Look, Settings,
    stand_in::{CLIENT_ID, CLIENT_SECRET, Google, Seal},
};
use sqlx::PgPool;
use std::{
    collections::BTreeMap,
    net::SocketAddr,
    sync::{
        Mutex,
        atomic::{AtomicU32, Ordering},
    },
};
use url::Url;

const DEMO: &str = "demo@example.com";
const SECOND: &str = "second@example.com";
const STRANGER: &str = "stranger@example.com";
const SESSION: &str = "__Host-app";
const LOOK: Look = Look {
    name: "app",
    files: &[("style.css", b"main {}"), ("font.woff2", b"font")],
};

async fn database() -> PgPool {
    static SCHEMAS: AtomicU32 = AtomicU32::new(0);
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let schema = format!(
        "door_{}_{}",
        std::process::id(),
        SCHEMAS.fetch_add(1, Ordering::Relaxed)
    );
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&pool)
        .await
        .unwrap();
    let join = if url.contains('?') { '&' } else { '?' };
    PgPool::connect(&format!("{url}{join}options=-csearch_path%3D{schema}"))
        .await
        .unwrap()
}

struct App {
    origin: String,
    pool: PgPool,
    google: Google,
}

impl App {
    async fn start() -> Self {
        let google = Google::start("127.0.0.1:0", &[DEMO, SECOND, STRANGER]).await.unwrap();
        Self::with(database().await, google, &[]).await
    }

    async fn with(pool: PgPool, google: Google, settings: &[(&str, &str)]) -> Self {
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", socket.local_addr().unwrap());
        let settings = Settings::read(|name| {
            let given = settings
                .iter()
                .find(|(given, _)| *given == name)
                .map(|(_, value)| *value);
            given
                .or(match name {
                    "PUBLIC_URL" => Some(&origin),
                    "OIDC_ISSUER" => Some(google.issuer()),
                    "OIDC_CLIENT_ID" => Some(CLIENT_ID),
                    "OIDC_CLIENT_SECRET" => Some(CLIENT_SECRET),
                    "SIGN_IN_EMAILS" => Some(DEMO),
                    _ => None,
                })
                .map(str::to_owned)
        });
        let settings = settings.unwrap_or_else(|problems| panic!("{problems:?}"));
        let inside = Router::new()
            .route(
                "/",
                get(|| async { "private page" }).post(|| async { "private change" }),
            )
            .route("/file", get(|| async { "private file" }))
            .fallback(|| async { (StatusCode::NOT_FOUND, "private fallback") });
        let app = Door::open(pool.clone(), settings, &LOOK).await.unwrap().close(inside);
        tokio::spawn(async move {
            axum::serve(socket, app.into_make_service_with_connect_info::<SocketAddr>())
                .await
                .unwrap()
        });
        Self { origin, pool, google }
    }

    fn browser(&self) -> Browser {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        Browser {
            http,
            origin: self.origin.clone(),
            cookies: Mutex::default(),
        }
    }

    async fn sessions(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM sign_in_sessions")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

/// Method, path and headers.
type Request<'a> = (&'a str, &'a str, &'a [(&'a str, &'a str)]);

struct Browser {
    http: reqwest::Client,
    origin: String,
    cookies: Mutex<BTreeMap<String, String>>,
}

struct Answer {
    status: StatusCode,
    headers: HeaderMap,
    text: String,
}

impl Answer {
    fn button(&self) -> &str {
        let (_, link) = self.text.split_once("class=\"button\" href=\"").unwrap();
        link.split('"').next().unwrap()
    }

    fn location(&self) -> &str {
        self.headers
            .get("location")
            .map(|value| value.to_str().unwrap())
            .unwrap_or_default()
    }
}

const VISIT: [(&str, &str); 4] = [
    ("accept", "text/html,application/xhtml+xml,*/*;q=0.8"),
    ("sec-fetch-site", "none"),
    ("sec-fetch-mode", "navigate"),
    ("sec-fetch-dest", "document"),
];

impl Browser {
    async fn send(&self, method: Method, path: &str, headers: &[(&str, &str)]) -> Answer {
        let cookies: Vec<_> = self
            .cookies
            .lock()
            .unwrap()
            .iter()
            .map(|(name, value)| format!("{name}={value}"))
            .collect();
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.origin))
            .header("cookie", cookies.join("; "));
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = request.send().await.unwrap();
        for cookie in response.headers().get_all("set-cookie") {
            let (name, rest) = cookie.to_str().unwrap().split_once('=').unwrap();
            let value = rest.split(';').next().unwrap();
            let mut cookies = self.cookies.lock().unwrap();
            if value.is_empty() {
                cookies.remove(name)
            } else {
                cookies.insert(name.into(), value.into())
            };
        }
        Answer {
            status: response.status(),
            headers: response.headers().clone(),
            text: response.text().await.unwrap(),
        }
    }

    async fn visit(&self, path: &str) -> Answer {
        self.send(Method::GET, path, &VISIT).await
    }

    async fn call(&self, method: Method, path: &str) -> Answer {
        self.send(
            method,
            path,
            &[("sec-fetch-site", "same-origin"), ("origin", &self.origin)],
        )
        .await
    }

    async fn begin(&self, to: &str) -> Url {
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("to", to)
            .finish();
        let answer = self.visit(&format!("/auth/sign-in?{query}")).await;
        assert_eq!(answer.status, StatusCode::SEE_OTHER, "{}", answer.text);
        answer.location().parse().unwrap()
    }

    async fn approve(&self, mut authorize: Url, account: &str) -> String {
        authorize.query_pairs_mut().append_pair("account", account);
        let answer = self.http.get(authorize).send().await.unwrap();
        let back: Url = answer.headers()["location"].to_str().unwrap().parse().unwrap();
        assert_eq!(back.origin().ascii_serialization(), self.origin);
        back[url::Position::BeforePath..].to_owned()
    }

    async fn sign_in_to(&self, account: &str, to: &str) -> Answer {
        self.visit(&self.approve(self.begin(to).await, account).await).await
    }

    async fn sign_in(&self, account: &str) -> Answer {
        self.sign_in_to(account, "/").await
    }

    async fn is_in(&self) -> bool {
        let answer = self.visit("/file").await;
        assert_eq!(answer.text == "private file", answer.status.is_success());
        answer.status.is_success()
    }

    fn cookie_names(&self) -> Vec<String> {
        self.cookies.lock().unwrap().keys().cloned().collect()
    }

    fn forget(&self) {
        self.cookies.lock().unwrap().clear();
    }

    fn set_session(&self, token: &str) {
        self.cookies.lock().unwrap().insert(SESSION.into(), token.into());
    }
}

#[tokio::test]
async fn nothing_is_shown_without_a_session() {
    let app = App::start().await;
    let browser = app.browser();
    for path in [
        "/",
        "/file",
        "/nothing",
        "/file/",
        "//file",
        "/auth",
        "/auth/",
        "/auth/other",
        "/%2e%2e/file",
    ] {
        for method in [
            "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "QUERY",
        ] {
            let answer = browser.call(method.parse().unwrap(), path).await;
            assert_eq!(answer.status, StatusCode::UNAUTHORIZED, "{method} {path}");
            assert!(!answer.text.contains("private"));
        }
        let page = browser.visit(path).await;
        assert_eq!(page.status, StatusCode::UNAUTHORIZED);
        assert!(
            page.text.contains(">Sign in with ") && !page.text.contains("private"),
            "{path}"
        );
    }
    let api = browser.call(Method::GET, "/file").await;
    assert_eq!(
        serde_json::from_str::<Value>(&api.text).unwrap(),
        json!({"error": "Sign in to see app"})
    );
}

#[tokio::test]
async fn an_app_without_a_fallback_of_its_own_is_closed_too() {
    let app = App::start().await;
    let settings = Settings::read(|name| {
        let value = match name {
            "PUBLIC_URL" => "http://localhost",
            "SIGN_IN_EMAILS" => DEMO,
            _ => CLIENT_ID,
        };
        (!["OIDC_ISSUER", "TRUST_TRAEFIK"].contains(&name)).then(|| value.to_owned())
    });
    let door = Door::open(app.pool.clone(), settings.ok().unwrap(), &LOOK)
        .await
        .unwrap();
    let inside = Router::new().nest("/api", Router::new().route("/a", get(|| async { "private" })));
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, door.close(inside)).await.unwrap() });
    let browser = Browser {
        origin,
        ..app.browser()
    };
    for path in ["/", "/nothing", "/api", "/api/a", "/api/nothing"] {
        assert_eq!(
            browser.call(Method::GET, path).await.status,
            StatusCode::UNAUTHORIZED,
            "{path}"
        );
    }
}

#[tokio::test]
async fn made_up_and_expired_sessions_are_refused() {
    let app = App::start().await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    assert!(browser.is_in().await);
    let stored: Vec<u8> = sqlx::query_scalar("SELECT token_hash FROM sign_in_sessions")
        .fetch_one(&app.pool)
        .await
        .unwrap();
    let stored: String = stored.iter().map(|byte| format!("{byte:02x}")).collect();
    let other = app.browser();
    for token in ["made-up", "", &"a".repeat(43), &stored, &stored[..43], "' OR true --"] {
        other.set_session(token);
        assert!(!other.is_in().await, "{token}");
    }
    sqlx::query("UPDATE sign_in_sessions SET expires_at = now()")
        .execute(&app.pool)
        .await
        .unwrap();
    assert!(!browser.is_in().await);
    other.forget();
    other.sign_in(DEMO).await;
    assert_eq!(app.sessions().await, 1);
}

#[tokio::test]
async fn an_app_that_is_not_set_up_shows_nothing() {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, sign_in::shut("app")).await.unwrap() });
    let app = App::start().await;
    let browser = Browser {
        origin,
        ..app.browser()
    };
    for path in ["/", "/file", "/auth/sign-in", "/auth/callback"] {
        let answer = browser.visit(path).await;
        assert_eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(answer.text, r#"{"error":"Sign-in is not set up, so app is closed"}"#);
    }
}

#[tokio::test]
async fn signing_in_leads_to_what_was_asked_for() {
    let app = App::start().await;
    let browser = app.browser();
    let page = browser.visit("/file?q=blue+drill").await;
    let link = page.button();
    assert_eq!(link, "/auth/sign-in?to=%2Ffile%3Fq%3Dblue%2Bdrill");
    let authorize: Url = browser.visit(link).await.location().parse().unwrap();
    let query: BTreeMap<_, _> = authorize.query_pairs().into_owned().collect();
    assert_eq!(query["redirect_uri"], format!("{}/auth/callback", app.origin));
    assert_eq!(
        (&*query["code_challenge_method"], &*query["scope"]),
        ("S256", "openid email")
    );
    assert_eq!(query["prompt"], "select_account");

    let landed = browser.visit(&browser.approve(authorize, DEMO).await).await;
    assert_eq!(
        (landed.status, landed.location()),
        (StatusCode::SEE_OTHER, "/file?q=blue+drill")
    );
    assert_eq!(browser.cookie_names(), [SESSION]);
    assert!(browser.is_in().await);
    let cookies = landed
        .headers
        .get_all("set-cookie")
        .iter()
        .map(|value| value.to_str().unwrap());
    let session = cookies
        .filter(|cookie| cookie.starts_with("__Host-app="))
        .collect::<Vec<_>>();
    assert_eq!(session.len(), 1);
    assert!(
        session[0].ends_with("; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax"),
        "{session:?}"
    );
}

#[tokio::test]
async fn a_token_that_is_not_for_this_sign_in_is_refused() {
    let app = App::start().await;
    let claims: [(&str, Value); 13] = [
        ("nonce", json!("other")),
        ("nonce", Value::Null),
        ("aud", json!("another-app")),
        ("aud", json!([CLIENT_ID, "another-app"])),
        ("aud", Value::Null),
        ("iss", json!("https://another.example.com")),
        ("iss", Value::Null),
        ("exp", json!(1)),
        ("exp", Value::Null),
        ("sub", Value::Null),
        ("email_verified", json!("true")),
        ("email_verified", json!(1)),
        ("email", json!(["demo@example.com"])),
    ];
    for (name, value) in claims {
        let browser = app.browser();
        app.google.lies().claims = [(name.to_owned(), value.clone())].into_iter().collect();
        let answer = browser.sign_in(DEMO).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{name} {value}");
        assert!(answer.text.contains("<h2>That sign-in could not be verified</h2>"));
        assert!(browser.cookie_names().is_empty());
    }
    app.google.lies().claims.clear();
    for seal in [Seal::Foreign, Seal::Secret, Seal::Nothing] {
        app.google.lies().seal = seal;
        assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::FORBIDDEN);
    }
    app.google.lies().seal = Seal::Own;
    assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
    assert_eq!(app.sessions().await, 1);
}

#[tokio::test]
async fn a_new_key_of_the_provider_is_fetched() {
    let app = App::start().await;
    assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
    app.google.lies().has_new_key = true;
    assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
    assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
    let discoveries = app.google.asked().iter().filter(|asked| *asked == "discovery").count();
    assert_eq!(discoveries, 2);
}

#[tokio::test]
async fn an_answer_counts_once_and_only_in_the_browser_that_asked() {
    let app = App::start().await;
    let browser = app.browser();
    let answer = browser.approve(browser.begin("/file").await, DEMO).await;
    let (_, state) = answer.split_once("state=").unwrap();
    let state = state.split('&').next().unwrap();
    for changed in [
        answer.replace(state, "other"),
        answer.replace("state=", "other="),
        "/auth/callback".into(),
    ] {
        assert_eq!(browser.visit(&changed).await.status, StatusCode::BAD_REQUEST);
    }
    assert_eq!(browser.visit(&answer).await.location(), "/file");
    assert_eq!(browser.visit(&answer).await.location(), "/");
    browser.forget();
    let again = browser.visit(&answer).await;
    assert_eq!(again.status, StatusCode::BAD_REQUEST);
    assert!(again.text.contains("<h2>That sign-in took too long</h2>"));

    let stolen = browser.approve(browser.begin("/").await, DEMO).await;
    let thief = app.browser();
    assert_eq!(thief.visit(&stolen).await.status, StatusCode::BAD_REQUEST);
    let own = thief.begin("/").await;
    let state = own
        .query_pairs()
        .find(|(name, _)| name == "state")
        .unwrap()
        .1
        .into_owned();
    let code = stolen.split_once("code=").unwrap().1.split('&').next().unwrap();
    let mixed = thief.visit(&format!("/auth/callback?code={code}&state={state}")).await;
    assert_eq!(mixed.status, StatusCode::FORBIDDEN);
    assert!(!thief.is_in().await);

    let foreign = browser.approve(browser.begin("/").await, DEMO).await;
    let (foreign, _) = foreign.split_once("&iss=").unwrap();
    let foreign = browser
        .visit(&format!("{foreign}&iss=https://another.example.com"))
        .await;
    assert_eq!(foreign.status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn sign_ins_in_two_tabs_and_what_a_browser_asks_by_itself_do_not_disturb_each_other() {
    let app = App::start().await;
    let browser = app.browser();
    let first = browser.begin("/file?1").await;
    let second = browser.begin("/file?2").await;
    let before = browser.cookie_names();
    let icon = browser
        .send(Method::GET, "/favicon.ico", &[("accept", "image/avif,*/*;q=0.8")])
        .await;
    assert_eq!(
        (icon.status, browser.cookie_names()),
        (StatusCode::UNAUTHORIZED, before)
    );
    assert_eq!(
        browser.visit(&browser.approve(first, DEMO).await).await.location(),
        "/file?1"
    );
    assert_eq!(
        browser.visit(&browser.approve(second, DEMO).await).await.location(),
        "/file?2"
    );
    assert_eq!(app.sessions().await, 1);
}

#[tokio::test]
async fn unfinished_sign_ins_do_not_pile_up() {
    let app = App::start().await;
    let browser = app.browser();
    for _ in 0..12 {
        browser.begin("/").await;
    }
    assert!(browser.cookie_names().len() <= 5);
    assert_eq!(browser.sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
}

#[tokio::test]
async fn no_other_site_is_reached_through_a_sign_in() {
    let app = App::start().await;
    let browser = app.browser();
    for to in [
        "https://evil.example.com/",
        "//evil.example.com",
        "/\\evil.example.com",
        "javascript:alert(1)",
        "/.//evil",
    ] {
        assert_eq!(browser.sign_in_to(DEMO, to).await.location(), "/", "{to}");
    }
    let page = app.browser().visit("/?q=\"><script>alert(1)</script>").await;
    assert!(!page.text.contains("<script") && page.text.matches("<a ").count() == 1);
    let page = browser
        .visit("/auth/signed-out?to=%22%3E%3Cscript%3Ealert(1)%3C/script%3E")
        .await;
    assert!(!page.text.contains("<script") && page.text.contains("<h2>Signed out</h2>"));
}

#[tokio::test]
async fn only_verified_addresses_on_the_list_come_in() {
    let app = App::start().await;
    for claims in [
        json!({"email_verified": false}),
        json!({"email_verified": null}),
        json!({"email": null}),
        json!({"email": "", "email_verified": true}),
        json!({"email": "demo@example.com, x@example.com"}),
        json!({"email": "demo@example.com.evil.example"}),
        json!({"email": STRANGER}),
    ] {
        let browser = app.browser();
        app.google.lies().claims = claims.as_object().cloned().unwrap();
        let answer = browser.sign_in_to(DEMO, "/file").await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{claims}");
        assert!(answer.text.contains(" account is not on the list</h2>"));
        assert!(answer.text.contains("href=\"/auth/sign-in?to=%2Ffile\">Use another "));
        assert!(![DEMO, STRANGER].iter().any(|address| answer.text.contains(address)));
        assert!(browser.cookie_names().is_empty());
    }
    app.google.lies().claims = json!({"email": "Demo@Example.com"}).as_object().cloned().unwrap();
    assert_eq!(app.browser().sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
}

#[tokio::test]
async fn after_the_first_sign_in_only_the_account_counts_and_not_its_address() {
    let app = App::start().await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    app.google.lies().claims = json!({"sub": "someone-else"}).as_object().cloned().unwrap();
    let other = app.browser();
    assert_eq!(other.sign_in(DEMO).await.status, StatusCode::FORBIDDEN);
    assert!(browser.is_in().await && !other.is_in().await);
    app.google.lies().claims = json!({"email": "renamed@example.com", "email_verified": false})
        .as_object()
        .cloned()
        .unwrap();
    assert_eq!(other.sign_in(DEMO).await.status, StatusCode::SEE_OTHER);
    let logins: Vec<String> = sqlx::query_scalar("SELECT address FROM sign_in_logins")
        .fetch_all(&app.pool)
        .await
        .unwrap();
    assert_eq!(logins, [DEMO]);
}

#[tokio::test]
async fn taking_somebody_off_the_list_ends_their_sessions_for_good() {
    let both = [("SIGN_IN_EMAILS", "demo@example.com, second@example.com")];
    let google = Google::start("127.0.0.1:0", &[DEMO, SECOND]).await.unwrap();
    let app = App::with(database().await, google, &both).await;
    let (demo, second) = (app.browser(), app.browser());
    demo.sign_in(DEMO).await;
    second.sign_in(SECOND).await;
    assert!(demo.is_in().await && second.is_in().await);

    let without = App::with(app.pool.clone(), app.google.clone(), &[]).await;
    let at = |app: &App, browser: &Browser| Browser {
        origin: app.origin.clone(),
        cookies: Mutex::new(browser.cookies.lock().unwrap().clone()),
        ..app.browser()
    };
    assert!(at(&without, &demo).is_in().await && !at(&without, &second).is_in().await);
    assert_eq!(
        at(&without, &second).sign_in(SECOND).await.status,
        StatusCode::FORBIDDEN
    );

    let again = App::with(app.pool.clone(), app.google.clone(), &both).await;
    assert!(at(&again, &demo).is_in().await && !at(&again, &second).is_in().await);
    assert_eq!(at(&again, &second).sign_in(SECOND).await.status, StatusCode::SEE_OTHER);

    let elsewhere = Google::start("127.0.0.1:0", &[DEMO]).await.unwrap();
    let elsewhere = App::with(app.pool.clone(), elsewhere, &both).await;
    assert!(!at(&elsewhere, &demo).is_in().await);
}

#[tokio::test]
async fn the_list_is_read_on_every_request() {
    let app = App::start().await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    sqlx::query("UPDATE sign_in_logins SET address = 'other@example.com'")
        .execute(&app.pool)
        .await
        .unwrap();
    assert!(!browser.is_in().await);
}

#[tokio::test]
async fn signing_out_ends_the_session_and_every_link() {
    let app = App::start().await;
    let (browser, elsewhere) = (app.browser(), app.browser());
    browser.sign_in(DEMO).await;
    elsewhere.sign_in(DEMO).await;
    let copy = app.browser();
    copy.set_session(&browser.cookies.lock().unwrap()[SESSION].clone());
    assert!(copy.is_in().await);
    let out = browser.call(Method::POST, "/auth/sign-out").await;
    assert_eq!((out.status, browser.cookie_names().len()), (StatusCode::NO_CONTENT, 0));
    assert!(!browser.is_in().await && !copy.is_in().await && elsewhere.is_in().await);
    assert_eq!(
        browser.call(Method::POST, "/auth/sign-out").await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(sign_in::end_all(&app.pool).await.unwrap(), 1);
    assert!(!elsewhere.is_in().await);
}

#[tokio::test]
async fn other_sites_can_lead_here_and_nothing_else() {
    let app = App::start().await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    let same = app.origin.as_str();
    let other = "https://other.example.com";
    let refused: [Request; 14] = [
        ("POST", "/", &[]),
        ("POST", "/", &[("origin", other)]),
        ("POST", "/", &[("origin", "null")]),
        ("POST", "/", &[("sec-fetch-site", "cross-site")]),
        ("POST", "/", &[("sec-fetch-site", "same-site"), ("origin", other)]),
        ("POST", "/", &[("sec-fetch-site", "none")]),
        (
            "POST",
            "/",
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ],
        ),
        ("POST", "/", &[("sec-fetch-site", "same-origin"), ("origin", other)]),
        ("POST", "/", &[("sec-fetch-site", "cross-site"), ("origin", same)]),
        ("DELETE", "/file", &[("origin", other)]),
        (
            "GET",
            "/file",
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "no-cors"),
                ("sec-fetch-dest", "image"),
            ],
        ),
        (
            "GET",
            "/file",
            &[
                ("sec-fetch-site", "same-site"),
                ("sec-fetch-mode", "cors"),
                ("sec-fetch-dest", "empty"),
            ],
        ),
        (
            "GET",
            "/",
            &[
                ("sec-fetch-site", "same-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "iframe"),
            ],
        ),
        (
            "POST",
            "/auth/sign-out",
            &[("sec-fetch-site", "same-site"), ("origin", other)],
        ),
    ];
    for (method, path, headers) in refused {
        let answer = browser.send(method.parse().unwrap(), path, headers).await;
        assert_eq!(answer.status, StatusCode::FORBIDDEN, "{method} {path} {headers:?}");
        assert!(!answer.text.contains("private"));
    }
    let allowed: [Request; 6] = [
        ("GET", "/file", &[]),
        (
            "GET",
            "/file",
            &[("sec-fetch-site", "same-origin"), ("sec-fetch-dest", "image")],
        ),
        (
            "GET",
            "/",
            &[
                ("sec-fetch-site", "cross-site"),
                ("sec-fetch-mode", "navigate"),
                ("sec-fetch-dest", "document"),
            ],
        ),
        ("POST", "/", &[("origin", same)]),
        ("POST", "/", &[("sec-fetch-site", "same-origin")]),
        ("POST", "/", &[("sec-fetch-site", "same-origin"), ("origin", same)]),
    ];
    for (method, path, headers) in allowed {
        let answer = browser.send(method.parse().unwrap(), path, headers).await;
        assert!(
            answer.status.is_success() && answer.text.contains("private"),
            "{method} {path} {headers:?}"
        );
    }
}

#[tokio::test]
async fn thirty_answers_a_minute_from_an_address_and_more_are_refused_before_asking_anybody() {
    let google = Google::start("127.0.0.1:0", &[DEMO]).await.unwrap();
    let app = App::with(database().await, google, &[("TRUST_TRAEFIK", "1")]).await;
    let browser = app.browser();
    let at = |address: &'static str| [VISIT.as_slice(), &[("x-real-ip", address)]].concat();
    let good = browser.approve(browser.begin("/file").await, DEMO).await;
    let (_, code) = good.split_once("code=").unwrap();
    let bad = good.replace(code.split('&').next().unwrap(), "made-up");
    let kept = browser.cookies.lock().unwrap().clone();
    for _ in 0..30 {
        assert_eq!(
            browser.send(Method::GET, &bad, &at("192.0.2.1")).await.status,
            StatusCode::FORBIDDEN
        );
        *browser.cookies.lock().unwrap() = kept.clone();
    }
    let asked = app.google.asked().len();
    assert_eq!(asked, 30 + 2);
    let refused = browser.send(Method::GET, &good, &at("192.0.2.1")).await;
    assert_eq!(
        (refused.status, refused.headers["retry-after"].to_str().unwrap()),
        (StatusCode::TOO_MANY_REQUESTS, "60")
    );
    assert_eq!(
        browser.send(Method::GET, &good, &at("::ffff:192.0.2.1")).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(app.google.asked().len(), asked);
    let again = refused.button().replace("&amp;", "&");
    assert_eq!(again, good);
    assert_eq!(
        browser.send(Method::GET, &again, &at("192.0.2.2")).await.location(),
        "/file"
    );
    for _ in 0..30 {
        assert_eq!(
            browser
                .send(Method::GET, "/auth/sign-in", &at("192.0.2.1"))
                .await
                .status,
            StatusCode::SEE_OTHER
        );
    }
    assert_eq!(
        browser
            .send(Method::GET, "/auth/sign-in", &at("192.0.2.1"))
            .await
            .status,
        StatusCode::TOO_MANY_REQUESTS
    );
}

#[tokio::test]
async fn made_up_sessions_soon_stop_reaching_the_database() {
    let google = Google::start("127.0.0.1:0", &[DEMO]).await.unwrap();
    let app = App::with(database().await, google, &[("TRUST_TRAEFIK", "1")]).await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    let session = browser.cookies.lock().unwrap()[SESSION].clone();
    browser.set_session(&"a".repeat(43));
    let at = |address: &'static str| [("x-real-ip", address)];
    for _ in 0..300 {
        assert_eq!(
            browser.send(Method::GET, "/file", &at("2001:db8::1")).await.status,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        browser.send(Method::GET, "/file", &at("2001:db8::2")).await.status,
        StatusCode::TOO_MANY_REQUESTS
    );
    browser.set_session(&session);
    assert_eq!(
        browser.send(Method::GET, "/file", &at("2001:db8::1")).await.status,
        StatusCode::OK
    );
    assert_eq!(
        browser.send(Method::GET, "/file", &at("2001:db8:0:1::1")).await.status,
        StatusCode::OK
    );
}

#[tokio::test]
async fn nobody_comes_in_while_the_database_or_the_provider_is_off() {
    let app = App::start().await;
    let (browser, late) = (app.browser(), app.browser());
    browser.sign_in(DEMO).await;
    let answer = late.approve(late.begin("/").await, DEMO).await;
    app.google.lies().is_down = true;
    assert_eq!(late.visit(&answer).await.status, StatusCode::FORBIDDEN);
    let new = App::with(app.pool.clone(), app.google.clone(), &[]).await;
    let page = new.browser().visit("/auth/sign-in").await;
    assert_eq!(page.status, StatusCode::BAD_GATEWAY);
    assert!(page.text.contains(" did not answer as expected</h2>"));
    app.google.lies().is_down = false;
    assert_eq!(new.browser().visit("/auth/sign-in").await.status, StatusCode::SEE_OTHER);

    let answer = late.approve(late.begin("/").await, DEMO).await;
    app.pool.close().await;
    for answer in [
        browser.visit("/file").await,
        late.visit(&answer).await,
        browser.call(Method::POST, "/auth/sign-out").await,
    ] {
        assert_eq!(answer.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(answer.text, r#"{"error":"app is not available right now"}"#);
    }
    assert_eq!(browser.cookie_names(), [SESSION]);
}

#[tokio::test]
async fn every_answer_keeps_a_browser_careful() {
    let app = App::start().await;
    let browser = app.browser();
    let mut answers = vec![
        browser.visit("/").await,
        browser.visit("/auth/signed-out").await,
        browser.visit("/auth/sign-in").await,
    ];
    answers.push(browser.sign_in(DEMO).await);
    for path in ["/", "/nothing", "/auth/look/nothing", "/auth/look/style.css"] {
        answers.push(browser.visit(path).await);
    }
    for answer in &answers {
        let get = |name: &str| answer.headers.get(name).map(|value| value.to_str().unwrap());
        assert_eq!(get("x-content-type-options"), Some("nosniff"));
        assert_eq!(get("x-frame-options"), Some("DENY"));
        assert_eq!(get("cross-origin-resource-policy"), Some("same-origin"));
        assert!(
            get("content-security-policy")
                .unwrap()
                .contains("frame-ancestors 'none'")
        );
        assert_eq!(get("strict-transport-security"), None);
        let is_look = get("content-type").is_some_and(|kind| kind.starts_with("text/css"));
        assert_eq!(
            get("cache-control"),
            Some(if is_look {
                "public, max-age=3600"
            } else {
                "private, no-store"
            })
        );
        let is_page = get("content-type").is_some_and(|kind| kind.starts_with("text/html"));
        assert_eq!(get("content-security-policy").unwrap().ends_with("; sandbox"), !is_page);
    }
    let live = App::with(
        app.pool.clone(),
        app.google.clone(),
        &[("PUBLIC_URL", "https://app.example.com")],
    )
    .await;
    for path in ["/", "/auth/signed-out", "/auth/look/style.css"] {
        assert_eq!(
            live.browser().visit(path).await.headers["strict-transport-security"],
            "max-age=31536000"
        );
    }
    assert!(!format!("{:?}", live.browser().visit("/").await.headers).contains("server"));
}

#[tokio::test]
async fn sessions_from_before_the_links_stay() {
    let app = App::start().await;
    let browser = app.browser();
    browser.sign_in(DEMO).await;
    sqlx::raw_sql(
        "ALTER TABLE sign_in_sessions DROP COLUMN link_id; ALTER TABLE sign_in_logins DROP COLUMN closed_at;
         DROP TABLE sign_in_links",
    )
    .execute(&app.pool)
    .await
    .unwrap();
    for _ in 0..2 {
        let next = App::with(app.pool.clone(), app.google.clone(), &[]).await;
        let browser = Browser {
            origin: next.origin.clone(),
            cookies: Mutex::new(browser.cookies.lock().unwrap().clone()),
            ..next.browser()
        };
        assert!(browser.is_in().await);
    }
}
