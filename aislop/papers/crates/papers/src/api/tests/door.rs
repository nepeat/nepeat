use super::*;
use regex::Regex;
use reqwest::{Method, RequestBuilder, StatusCode, header::HeaderMap, redirect::Policy};
use sign_in::stand_in::{CLIENT_ID, CLIENT_SECRET, Google};
use std::{collections::BTreeSet, net::SocketAddr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::Notify,
};

mod admin;
mod connections;
mod inventory;

/// What somebody without a session gets an answer from. Everything else has to be behind the door.
const IN_FRONT: [&str; 11] = [
    "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/auth/callback",
    "/auth/look/{file}",
    "/auth/sign-in",
    "/auth/sign-out",
    "/auth/signed-out",
    "/healthz",
    "/oauth/register",
    "/oauth/token",
];
const DEMO: &str = "demo@example.com";
const OTHER: &str = "second@example.com";

struct Papers {
    app: Router,
    pool: PgPool,
    google: Google,
    socket: tokio::net::TcpListener,
    origin: String,
}

impl Papers {
    async fn new(name: &str) -> Self {
        Self::with_files(name, Arc::new(Local::default())).await
    }

    async fn with_files(name: &str, files: Arc<dyn Files>) -> Self {
        Self::with_admins(name, files, None).await
    }

    async fn with_admins(name: &str, files: Arc<dyn Files>, admins: Option<&str>) -> Self {
        Self::with_inventory(name, files, admins, None).await
    }

    async fn with_inventory(
        name: &str,
        files: Arc<dyn Files>,
        admins: Option<&str>,
        inventory: Option<super::super::inventory::Inventory>,
    ) -> Self {
        let pool = database(name).await;
        let google = Google::start("127.0.0.1:0", &[DEMO, OTHER]).await.unwrap();
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", socket.local_addr().unwrap());
        let settings = Settings::read(|name| {
            let value = match name {
                "PUBLIC_URL" => &origin,
                "OIDC_ISSUER" => google.issuer(),
                "OIDC_CLIENT_ID" => CLIENT_ID,
                "OIDC_CLIENT_SECRET" => CLIENT_SECRET,
                "SIGN_IN_EMAILS" => "demo@example.com,second@example.com",
                "SIGN_IN_ADMINS" => admins?,
                _ => return None,
            };
            Some(value.to_owned())
        });
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("assets")).unwrap();
        for (file, text) in [
            ("index.html", "private page"),
            ("assets/app-1.js", "private()"),
            ("assets/a.map", ""),
        ] {
            fs::write(folder.path().join(file), text).unwrap();
        }
        let home = Home {
            name: "test".into(),
            pool: pool.clone(),
            zone: "UTC".into(),
            local: false,
            tagger: None,
            inventory: inventory.map(Arc::new),
            files,
        };
        let app = app(home, site::routes(folder.path()).unwrap(), settings).await.unwrap();
        Self {
            app,
            pool,
            google,
            socket,
            origin,
        }
    }

    fn start(self) -> Visitor {
        let Self {
            app,
            google,
            socket,
            origin,
            ..
        } = self;
        tokio::spawn(async move { axum::serve(socket, app.into_make_service_with_connect_info::<SocketAddr>()).await });
        Visitor {
            origin,
            google,
            client: Client::builder().redirect(Policy::none()).build().unwrap(),
        }
    }
}

#[derive(Default)]
struct PausedFile {
    started: Notify,
    release: Notify,
}

#[async_trait]
impl Files for PausedFile {
    async fn original(&self, _: &str) -> anyhow::Result<Option<Bytes>> {
        self.started.notify_one();
        self.release.notified().await;
        Ok(Some(Bytes::from_static(include_bytes!(
            "../../../tests/papers/manual.pdf"
        ))))
    }

    async fn picture(&self, _: &str, _: u32, _: bool, _: &str) -> anyhow::Result<Bytes> {
        self.original("").await.map(Option::unwrap)
    }

    async fn put(&self, _: Bytes) -> anyhow::Result<String> {
        Ok("one".into())
    }
}

#[tokio::test]
async fn a_download_waiting_for_storage_is_refused_after_sign_out() {
    let files = Arc::new(PausedFile::default());
    let papers = Papers::with_files("revoked_download", files.clone()).await;
    seed(&papers.pool, "one", &[page(1, "Private")], &[]).await;
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let download = visitor
        .ask(Method::GET, "/api/v1/papers/1/original")
        .header("cookie", &session);
    let waiting = tokio::spawn(async move { download.send().await.unwrap() });
    files.started.notified().await;
    response(
        visitor.ask(Method::POST, "/auth/sign-out").header("cookie", &session),
        204,
    )
    .await;
    files.release.notify_one();
    assert_eq!(waiting.await.unwrap().status(), StatusCode::UNAUTHORIZED);
}

struct Visitor {
    origin: String,
    google: Google,
    client: Client,
}

impl Visitor {
    fn ask(&self, method: Method, path: &str) -> RequestBuilder {
        self.client
            .request(method, format!("{}{path}", self.origin))
            .header("origin", &self.origin)
    }

    /// Through the stand-in for Google, and returns the cookie.
    async fn sign_in(&self) -> String {
        self.sign_in_to("/").await
    }

    /// From the page that asks for it, and back to what was asked for.
    async fn sign_in_to(&self, to: &str) -> String {
        self.sign_in_as(to, DEMO).await
    }

    async fn sign_in_as(&self, to: &str, account: &str) -> String {
        let page = self
            .ask(Method::GET, to)
            .header("accept", "text/html")
            .send()
            .await
            .unwrap();
        assert_eq!(page.status(), StatusCode::UNAUTHORIZED);
        let page = page.text().await.unwrap();
        let (_, link) = page.split_once("class=\"button\" href=\"").unwrap();
        let begun = self
            .ask(Method::GET, link.split('"').next().unwrap())
            .send()
            .await
            .unwrap();
        let attempt = begun.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let google = format!("{}&account={account}", begun.headers()["location"].to_str().unwrap());
        let approved = self.client.get(google).send().await.unwrap();
        let back = approved.headers()["location"].to_str().unwrap().to_owned();
        let landed = self.client.get(back).header("cookie", attempt).send().await.unwrap();
        assert_eq!(
            (landed.status(), &landed.headers()["location"]),
            (StatusCode::SEE_OTHER, &to.parse().unwrap())
        );
        landed.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    }

    /// The addresses of the app that answer somebody without a session with anything but "sign in".
    async fn open(&self, paths: &BTreeSet<String>) -> BTreeSet<String> {
        let mut open = BTreeSet::new();
        let part = Regex::new(r"\{[^}]*\}").unwrap();
        for path in paths {
            let address = part.replace_all(path, "1");
            for method in ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] {
                for accept in ["*/*", "text/html"] {
                    let request = self.ask(method.parse().unwrap(), &address).header("accept", accept);
                    if request.send().await.unwrap().status() != StatusCode::UNAUTHORIZED {
                        open.insert(path.clone());
                    }
                }
            }
        }
        open
    }
}

#[tokio::test]
async fn redaction_follows_the_login_not_the_home_or_session() {
    let papers = Papers::new("redaction").await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let first = visitor.sign_in_to("/unlock/15").await;
    let second = visitor.sign_in_as("/", OTHER).await;
    let ask = |method, cookie: &str| visitor.ask(method, "/api/v1/redaction").header("cookie", cookie);
    let mut edit = response(ask(Method::GET, &first), 200).await;
    assert!(edit["rules"].is_null());
    edit["rules"] = json!([{"kind":"name","text":"Morgan Example","label":"Post","enabled":true}]);
    edit["appearance"] = json!({"look":"Paws","amount":80,"speed":130,"blur":7,"back":2});
    // PostgreSQL would refuse it too, but writes the rule into its log then.
    for key in ["text", "label", "replacement"] {
        let mut broken = edit.clone();
        broken["appearance"] = Value::Null;
        broken["rules"][0][key] = json!("Morgan\0Example");
        response(ask(Method::PUT, &first).json(&broken), 400).await;
    }
    let old = visitor.ask(Method::GET, "/unlock/15").header("cookie", &first);
    let old = old.send().await.unwrap();
    assert_eq!(old.status(), StatusCode::SEE_OTHER);
    assert_eq!(old.headers()["location"], "/");
    let saved = response(ask(Method::PUT, &first).json(&edit), 200).await;
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["appearance"], edit["appearance"]);
    response(ask(Method::PUT, &first).json(&edit), 409).await;
    let again = visitor.sign_in().await;
    assert_eq!(response(ask(Method::GET, &again), 200).await, saved);
    let fresh = response(ask(Method::GET, &second), 200).await;
    assert_ne!(fresh["profile"], saved["profile"]);
    assert!(fresh["rules"].is_null());
    response(ask(Method::PUT, &second).json(&edit), 409).await;
    let mut removed = saved;
    removed["rules"] = json!([]);
    response(ask(Method::PUT, &first).json(&removed), 200).await;
    assert_eq!(response(ask(Method::GET, &again), 200).await["rules"], json!([]));
    edit["profile"] = fresh["profile"].clone();
    // What a tab from before the update sends.
    edit["gamification"] = json!(true);
    for (revision, look) in ["Plain blur", "Paws", "Stardust", "Twinkle", "Fog", "Glitter"]
        .into_iter()
        .enumerate()
    {
        edit["revision"] = json!(revision);
        edit["appearance"]["look"] = json!(look);
        let saved = response(ask(Method::PUT, &second).json(&edit), 200).await;
        assert_eq!(saved["appearance"]["look"], look);
    }
    edit["revision"] = json!(6);
    edit["appearance"]["look"] = json!("Confetti");
    response(ask(Method::PUT, &second).json(&edit), 400).await;
    let kept: bool = sqlx::query_scalar("SELECT bool_or(gamification) FROM redaction_rules")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(!kept, "the version before would refuse a look");
}

/// Asks the router itself, so that a route is found wherever it was added.
fn paths(app: &Router) -> BTreeSet<String> {
    let known = Regex::new(r#"RouteId\(\d+\): "(/[^"]*)""#).unwrap();
    known
        .captures_iter(&format!("{app:?}"))
        .map(|found| found[1].to_owned())
        .collect()
}

#[tokio::test]
async fn install_files_are_available_without_a_session() {
    let visitor = Papers::new("install").await.start();
    let page = visitor
        .ask(Method::GET, "/")
        .header("accept", "text/html")
        .send()
        .await
        .unwrap();
    assert_eq!(page.status(), StatusCode::UNAUTHORIZED);
    assert!(
        page.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("manifest-src 'self'")
    );
    let page = page.text().await.unwrap();
    for (file, kind) in [
        ("manifest.webmanifest", "application/manifest+json"),
        ("icon.svg", "image/svg+xml"),
        ("apple-touch-icon.png", "image/png"),
    ] {
        let path = format!("/auth/look/{file}");
        assert!(page.contains(&path));
        let answer = visitor.ask(Method::GET, &path).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::OK);
        assert_eq!(answer.headers()["content-type"], kind);
        assert!(!answer.bytes().await.unwrap().is_empty());
    }
    let other = visitor.ask(Method::GET, "/auth/look/other.png").send().await.unwrap();
    assert_eq!(other.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn every_route_is_behind_the_door() {
    let papers = Papers::new("walk").await;
    let all = paths(&papers.app);
    for path in [
        "/",
        "/papers/{id}",
        "/assets/app-1.js",
        "/api/v1/catalog",
        "/api/v1/papers/{id}/original",
        "/api/v1/uploads/{job}",
        "/auth/connections",
        "/mcp",
        "/mcp/files",
        "/oauth/authorize",
    ] {
        assert!(all.contains(path), "{path} is not among {all:?}");
    }
    let visitor = papers.start();
    assert_eq!(visitor.open(&all).await, IN_FRONT.map(str::to_owned).into());
    let others = [
        "/nothing",
        "/assets/a.map",
        "/assets/",
        "/assets/../index.html",
        "/api/v1",
        "/api/v2/catalog",
        "/index.html",
    ];
    assert_eq!(visitor.open(&others.map(str::to_owned).into()).await, BTreeSet::new());
}

#[tokio::test]
async fn a_new_route_in_front_of_the_door_is_noticed() {
    let mut papers = Papers::new("notice").await;
    let more = Router::new().route("/covers/{id}", get(|| async { "private" }).delete(|| async {}));
    papers.app = papers
        .app
        .nest("/api/v2", more)
        .route("/new", post(|| async { "private" }));
    let all = paths(&papers.app);
    let mut open = papers.start().open(&all).await;
    open.retain(|path| !IN_FRONT.contains(&path.as_str()));
    assert_eq!(open, ["/api/v2/covers/{id}", "/new"].map(str::to_owned).into());
}

#[tokio::test]
async fn every_page_has_an_address_that_signing_in_leads_back_to() {
    let visitor = Papers::new("pages").await.start();
    for page in [
        "/",
        "/library",
        "/unsure",
        "/papers/12",
        "/papers/12?page=43",
        "/papers/nobody-knows?page=1&q=a%20b",
    ] {
        let session = visitor.sign_in_to(page).await;
        let answer = visitor
            .ask(Method::GET, page)
            .header("cookie", &session)
            .send()
            .await
            .unwrap();
        assert_eq!(answer.headers()["content-type"], "text/html; charset=utf-8");
        assert!(
            answer.headers()["permissions-policy"]
                .to_str()
                .unwrap()
                .contains("camera=(self)")
        );
        assert_eq!(answer.headers()["cache-control"], "private, no-store");
        assert_eq!(answer.text().await.unwrap(), "private page", "{page}");
    }
    let session = visitor.sign_in().await;
    for path in [
        "/papers",
        "/papers/",
        "/papers/12/pages",
        "/library/",
        "/library/a",
        "/index.html",
        "/assets",
        "/nothing",
    ] {
        let answer = visitor
            .ask(Method::GET, path)
            .header("cookie", &session)
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), StatusCode::NOT_FOUND, "{path}");
        assert!(!answer.text().await.unwrap().contains("private"));
    }
}

#[tokio::test]
async fn links_end_with_the_session_and_nothing_is_kept() {
    let papers = Papers::new("links").await;
    seed(&papers.pool, "one", &[page(1, "Dental cleaning")], &[]).await;
    sqlx::raw_sql("INSERT INTO uploads(job,home) VALUES('job','test'); INSERT INTO upload_parts VALUES('job',0,1)")
        .execute(&papers.pool)
        .await
        .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let links = [
        "/",
        "/papers/1",
        "/assets/app-1.js",
        "/api/v1/catalog",
        "/api/v1/deleted",
        "/api/v1/papers/1",
        "/api/v1/papers/1/original",
        "/api/v1/papers/1/pages/1?size=thumb",
        "/api/v1/papers/1/pages/1?size=full",
        "/api/v1/papers/1/pages/1/layout?size=full",
        "/api/v1/uploads/job",
    ];
    for link in links {
        let answer = visitor
            .ask(Method::GET, link)
            .header("cookie", &session)
            .send()
            .await
            .unwrap();
        assert_eq!(answer.status(), 200, "{link}");
        let headers: &HeaderMap = answer.headers();
        let kept = if link.starts_with("/assets") {
            "private, max-age=31536000, immutable"
        } else {
            "private, no-store"
        };
        assert_eq!(headers["cache-control"], kept);
        assert_eq!(headers["x-content-type-options"], "nosniff");
        assert_eq!(headers["cross-origin-resource-policy"], "same-origin");
        let policy = headers["content-security-policy"].to_str().unwrap();
        assert!(policy.contains("frame-ancestors 'none'") && !policy.contains("script-src 'self' 'unsafe"));
        assert_eq!(
            policy.ends_with("; sandbox"),
            !["/", "/papers/1"].contains(&link),
            "{link}"
        );
    }
    let asked = visitor
        .ask(Method::POST, "/api/v1/search")
        .header("cookie", &session)
        .json(&json!({"q": "dental"}));
    assert_eq!(response(asked, 200).await["found"][0]["id"], "1");
    let elsewhere = visitor
        .client
        .post(format!("{}/api/v1/seen", visitor.origin))
        .header("cookie", &session);
    let elsewhere = elsewhere
        .header("origin", "https://other.example.com")
        .json(&json!({"through": "0"}));
    response(elsewhere, 403).await;

    let out = visitor
        .ask(Method::POST, "/auth/sign-out")
        .header("cookie", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(out.status(), 204);
    for link in links {
        let answer = visitor.ask(Method::GET, link).header("cookie", &session);
        assert_eq!(
            response(answer, 401).await,
            json!({"error": "Sign in to see papers"}),
            "{link}"
        );
    }
    assert_eq!(visitor.google.asked().len(), 3);
}

#[tokio::test]
async fn an_original_never_opens_as_a_page_of_ours() {
    let papers = Papers::new("originals").await;
    seed(&papers.pool, "one", &[page(1, "A script")], &[]).await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    for (kind, told) in [
        ("application/pdf", "application/pdf"),
        ("image/png", "image/png"),
        ("image/svg+xml", "application/octet-stream"),
        ("text/html", "application/octet-stream"),
        ("application/xhtml+xml", "application/octet-stream"),
        ("", "application/octet-stream"),
    ] {
        sqlx::query("UPDATE home_papers SET media_type = $1, name = 'a\".svg\r\nX: y'")
            .bind(kind)
            .execute(&pool)
            .await
            .unwrap();
        let original = visitor
            .ask(Method::GET, "/api/v1/papers/1/original")
            .header("cookie", &session);
        let original = original.header("accept", "text/html").send().await.unwrap();
        assert_eq!(original.headers()["content-type"], told);
        let disposition = original.headers()["content-disposition"].to_str().unwrap();
        assert!(
            disposition.starts_with("attachment; filename=\"a.svgX y\";"),
            "{disposition}"
        );
        assert!(
            original.headers()["content-security-policy"]
                .to_str()
                .unwrap()
                .ends_with("; sandbox")
        );
    }
    for (kind, content) in [
        (
            "image/svg+xml",
            "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        ),
        ("text/html", "<script>alert(1)</script>"),
        (
            "image/png",
            "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
        ),
    ] {
        let file = Part::text(content).file_name("a.svg").mime_str(kind).unwrap();
        let upload = visitor.ask(Method::POST, "/api/v1/uploads").header("cookie", &session);
        response(upload.multipart(Form::new().part("file", file)), 415).await;
    }
}

/// Sends the head of a large upload and a little of its body, and stays.
async fn begin_upload(visitor: &Visitor, headers: &str) -> TcpStream {
    let host = visitor.origin.strip_prefix("http://").unwrap();
    let mut stream = TcpStream::connect(host).await.unwrap();
    let head = format!(
        "POST /api/v1/uploads HTTP/1.1\r\nHost: {host}\r\nOrigin: {}\r\nContent-Length: 100000000\r\n\
         Content-Type: multipart/form-data; boundary=x\r\n{headers}\r\n--x\r\n",
        visitor.origin
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream
}

async fn status(stream: &mut TcpStream) -> Option<String> {
    let mut answer = [0; 12];
    let read = tokio::time::timeout(std::time::Duration::from_millis(500), stream.read_exact(&mut answer)).await;
    read.ok()?.unwrap();
    Some(String::from_utf8_lossy(&answer[9..]).into_owned())
}

#[tokio::test]
async fn a_few_uploads_at_a_time_and_none_without_a_session() {
    let visitor = Papers::new("uploads").await.start();
    let mut stranger = begin_upload(&visitor, "").await;
    assert_eq!(status(&mut stranger).await.as_deref(), Some("401"));
    let mut stranger = begin_upload(&visitor, &format!("Cookie: __Host-papers={}\r\n", "a".repeat(43))).await;
    assert_eq!(status(&mut stranger).await.as_deref(), Some("401"));

    let session = format!("Cookie: {}\r\n", visitor.sign_in().await);
    let mut running = vec![];
    for _ in 0..uploads::AT_ONCE {
        let mut upload = begin_upload(&visitor, &session).await;
        assert_eq!(status(&mut upload).await, None);
        running.push(upload);
    }
    assert_eq!(
        status(&mut begin_upload(&visitor, &session).await).await.as_deref(),
        Some("429")
    );
    let catalog = visitor
        .ask(Method::GET, "/api/v1/catalog")
        .header("cookie", session.trim()[8..].to_owned());
    response(catalog, 200).await;
    running.pop();
    let start = Instant::now();
    loop {
        if status(&mut begin_upload(&visitor, &session).await).await.is_none() {
            break;
        }
        assert!(
            start.elapsed().as_secs() < 5,
            "the place of an upload that broke off stays taken"
        );
    }
}

#[tokio::test]
async fn a_session_cannot_use_another_homes_ids_on_any_api_route() {
    let inventory = super::super::inventory::Inventory::read(|name| {
        let is_file = name == "INVENTORY_TOKEN_FILE";
        Some(if is_file { "/none" } else { "http://127.0.0.1:9" }.to_owned())
    });
    let papers = Papers::with_inventory(
        "cross_home_routes",
        Arc::new(Local::default()),
        None,
        inventory.unwrap(),
    )
    .await;
    seed(&papers.pool, "own", &[page(1, "Private to the signed-in home")], &[]).await;
    seed(&papers.pool, "foreign", &[page(1, "Foreign-secret document")], &[]).await;
    sqlx::query("UPDATE home_papers SET home='other' WHERE id=2")
        .execute(&papers.pool)
        .await
        .unwrap();
    let job: String = sqlx::query_scalar("INSERT INTO uploads(home) VALUES('other') RETURNING job")
        .fetch_one(&papers.pool)
        .await
        .unwrap();
    sqlx::query("INSERT INTO upload_parts(job,position,filing_id) VALUES($1,0,2)")
        .bind(&job)
        .execute(&papers.pool)
        .await
        .unwrap();
    let token: String =
        sqlx::query_scalar("INSERT INTO arrangements(home,action) VALUES('other','delete') RETURNING token")
            .fetch_one(&papers.pool)
            .await
            .unwrap();
    let known: BTreeSet<String> = [
        "/api/v1/admin",
        "/api/v1/admin/action",
        "/api/v1/catalog",
        "/api/v1/redaction",
        "/api/v1/arrange",
        "/api/v1/deleted",
        "/api/v1/removals",
        "/api/v1/papers/{id}",
        "/api/v1/papers/{id}/pages",
        "/api/v1/papers/{id}/pages/{number}",
        "/api/v1/papers/{id}/pages/{number}/original",
        "/api/v1/papers/{id}/pages/{number}/layout",
        "/api/v1/papers/{id}/original",
        "/api/v1/search",
        "/api/v1/seen",
        "/api/v1/papers/{id}/changes",
        "/api/v1/papers/{id}/reread",
        "/api/v1/papers/{id}/inventory",
        "/api/v1/papers/{id}/versions",
        "/api/v1/undo/{token}",
        "/api/v1/uploads",
        "/api/v1/uploads/{job}",
    ]
    .map(str::to_owned)
    .into();
    let actual: BTreeSet<_> = paths(&papers.app)
        .into_iter()
        .filter(|path| path.starts_with("/api/v1/") && !path.contains("__private__axum_fallback"))
        .collect();
    assert_eq!(actual, known, "a new API route needs a cross-home probe");
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .client
            .request(method, format!("{}{path}", visitor.origin))
            .header("origin", &visitor.origin)
            .header("cookie", &session)
    };
    let mut timings = [Vec::new(), Vec::new()];
    for (scan, digital) in [(1, "2"), (2, "1")] {
        for body in [
            json!({"action":"compare","digital":digital}),
            json!({"action":"join","digital":digital,"token":"stale","anyway":true}),
            json!({"action":"remove","digital":digital,"revision":"stale"}),
        ] {
            response(
                ask(Method::POST, &format!("/api/v1/papers/{scan}/versions")).json(&body),
                404,
            )
            .await;
        }
    }
    response(ask(Method::GET, "/api/v1/admin"), 404).await;
    response(
        ask(Method::POST, "/api/v1/admin/action").json(&json!({"action":"read","id":"2","expected":1})),
        404,
    )
    .await;
    let settings = response(ask(Method::GET, "/api/v1/redaction"), 200).await;
    assert!(settings["rules"].is_null());
    let foreign = json!({"profile":"999999","revision":0,"rules":[]});
    response(ask(Method::PUT, "/api/v1/redaction").json(&foreign), 409).await;
    for _ in 0..16 {
        for (index, id) in [2, 999_999].into_iter().enumerate() {
            let start = Instant::now();
            let body = response(ask(Method::GET, &format!("/api/v1/papers/{id}")), 404).await;
            assert_eq!(body, json!({"error":"No such paper, page or job"}));
            timings[index].push(start.elapsed().as_micros());
        }
    }
    for samples in &mut timings {
        samples.sort_unstable();
    }
    eprintln!(
        "foreign/guessed paper lookup median: {} / {} us",
        timings[0][8], timings[1][8]
    );
    for id in [2, 999_999] {
        for path in [
            format!("/api/v1/papers/{id}"),
            format!("/api/v1/papers/{id}/pages"),
            format!("/api/v1/papers/{id}/pages?text=true"),
            format!("/api/v1/papers/{id}/pages/1/layout?size=full&image=false"),
            format!("/api/v1/papers/{id}/pages/1?size=thumb"),
            format!("/api/v1/papers/{id}/pages/1?size=full"),
            format!("/api/v1/papers/{id}/pages/1/original"),
            format!("/api/v1/papers/{id}/pages/1/layout?size=thumb"),
            format!("/api/v1/papers/{id}/pages/1/layout?size=full&original=true"),
            format!("/api/v1/papers/{id}/original"),
            format!("/api/v1/papers/{id}/inventory"),
        ] {
            assert_eq!(
                response(ask(Method::GET, &path), 404).await,
                json!({"error":"No such paper, page or job"})
            );
        }
        response(ask(Method::POST, &format!("/api/v1/papers/{id}/reread")), 404).await;
        let send = ask(Method::POST, &format!("/api/v1/papers/{id}/inventory"));
        response(send.json(&json!({})), 404).await;
        for key in ["title", "line:1"] {
            response(
                ask(Method::POST, &format!("/api/v1/papers/{id}/changes"))
                    .json(&json!({"revision":"guessed","action":"correct","key":key,"value":"changed","place":null})),
                404,
            )
            .await;
        }
        for action in [
            json!({"action":"split","paper":{"id":id.to_string(),"revision":"guessed"},"starts":[2],"keep":1}),
            json!({"action":"delete","paper":{"id":id.to_string(),"revision":"guessed"}}),
            json!({"action":"restore","paper":{"id":id.to_string(),"revision":"guessed"}}),
            json!({"action":"join","papers":[{"id":"1","revision":"guessed"},{"id":id.to_string(),"revision":"guessed"}],"order":[{"id":"1","page":1},{"id":id.to_string(),"page":1}]}),
        ] {
            response(ask(Method::POST, "/api/v1/arrange").json(&action), 404).await;
        }
    }
    response(ask(Method::POST, &format!("/api/v1/undo/{token}")), 404).await;
    response(ask(Method::GET, &format!("/api/v1/uploads/{job}")), 404).await;
    let catalog = response(ask(Method::GET, "/api/v1/catalog"), 200).await;
    assert_eq!(catalog["papers"].as_array().unwrap().len(), 1);
    assert_eq!(catalog["papers"][0]["id"], "1");
    assert_eq!(response(ask(Method::GET, "/api/v1/deleted"), 200).await, json!([]));
    let search = response(
        ask(Method::POST, "/api/v1/search").json(&json!({"q":"Foreign-secret"})),
        200,
    )
    .await;
    assert_eq!(search["found"], json!([]));
    assert_eq!(search["almost"], json!([]));
    response(
        ask(Method::POST, "/api/v1/seen").json(&json!({"through":"999999"})),
        400,
    )
    .await;
    let file = Part::bytes(include_bytes!("../../../tests/papers/manual.pdf").to_vec()).file_name("own.pdf");
    response(
        ask(Method::POST, "/api/v1/uploads").multipart(Form::new().text("starts", "[2]").part("file", file)),
        400,
    )
    .await;
    let foreign: (String, String) = sqlx::query_as("SELECT home,state FROM home_papers WHERE id=2")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(foreign, ("other".into(), "active".into()));
    let revision: String = sqlx::query_scalar(
        "UPDATE home_papers SET state='deleted',deleted_at=now(),deleted_on=current_date WHERE id=2 RETURNING revision",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    response(
        ask(Method::POST, "/api/v1/removals").json(&json!({"papers":[{"id":"2","revision":revision}]})),
        if crate::retention::enabled() { 200 } else { 409 },
    )
    .await;
    assert_eq!(response(ask(Method::GET, "/api/v1/removals"), 200).await["pending"], 0);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM jobs WHERE kind='remove'")
            .fetch_one(&pool)
            .await
            .unwrap(),
        0
    );
}

#[derive(Clone, Copy)]
enum DuringUpload {
    SignedOut,
    Removed,
    Expired,
}

async fn upload_after_revocation(change: DuringUpload) {
    let name = match change {
        DuringUpload::SignedOut => "revoked_upload",
        DuringUpload::Removed => "removed_upload",
        DuringUpload::Expired => "expired_upload",
    };
    let papers = Papers::new(name).await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let host = visitor.origin.strip_prefix("http://").unwrap();
    let pdf = include_bytes!("../../../tests/papers/manual.pdf");
    let mut body = b"--boundary\r\nContent-Disposition: form-data; name=\"file\"; filename=\"paper.pdf\"\r\n\
         Content-Type: application/pdf\r\n\r\n"
        .to_vec();
    body.extend(pdf);
    body.extend(b"\r\n--boundary--\r\n");
    let split = body.len() - pdf.len() / 2;
    let mut stream = TcpStream::connect(host).await.unwrap();
    let head = format!(
        "POST /api/v1/uploads HTTP/1.1\r\nHost: {host}\r\nOrigin: {}\r\n\
         Cookie: {session}\r\nContent-Length: {}\r\n\
         Content-Type: multipart/form-data; boundary=boundary\r\nConnection: close\r\n\r\n",
        visitor.origin,
        body.len()
    );
    stream.write_all(head.as_bytes()).await.unwrap();
    stream.write_all(&body[..split]).await.unwrap();
    assert_eq!(status(&mut stream).await, None);
    match change {
        DuringUpload::Removed => {
            let settings = Settings::read(|name| {
                Some(match name {
                    "PUBLIC_URL" => visitor.origin.clone(),
                    "OIDC_ISSUER" => visitor.google.issuer().to_owned(),
                    "OIDC_CLIENT_ID" => CLIENT_ID.into(),
                    "OIDC_CLIENT_SECRET" => CLIENT_SECRET.into(),
                    "SIGN_IN_EMAILS" => "other@example.com".into(),
                    _ => return None,
                })
            })
            .unwrap();
            Door::open(pool.clone(), settings, &LOOK).await.unwrap();
        }
        DuringUpload::SignedOut => {
            response(
                visitor.ask(Method::POST, "/auth/sign-out").header("cookie", &session),
                204,
            )
            .await;
        }
        DuringUpload::Expired => {
            sqlx::query("UPDATE sign_in_sessions SET expires_at=now()-interval '1 second'")
                .execute(&pool)
                .await
                .unwrap();
            response(
                visitor.ask(Method::GET, "/api/v1/catalog").header("cookie", &session),
                401,
            )
            .await;
        }
    }
    stream.write_all(&body[split..]).await.unwrap();
    let mut answer = Vec::new();
    stream.read_to_end(&mut answer).await.unwrap();
    let expected = if matches!(change, DuringUpload::Expired) {
        "HTTP/1.1 202"
    } else {
        "HTTP/1.1 401"
    };
    assert!(String::from_utf8_lossy(&answer).starts_with(expected), "{answer:?}");
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM home_papers")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, i64::from(matches!(change, DuringUpload::Expired)));
}

#[tokio::test]
async fn ending_a_session_during_an_upload_prevents_its_commit() {
    upload_after_revocation(DuringUpload::SignedOut).await;
}

#[tokio::test]
async fn removing_an_address_during_an_upload_prevents_its_commit() {
    upload_after_revocation(DuringUpload::Removed).await;
}

#[tokio::test]
async fn a_session_expiring_during_an_upload_keeps_the_paper() {
    upload_after_revocation(DuringUpload::Expired).await;
}

#[derive(Default)]
struct PausedPut {
    started: Notify,
    release: Notify,
}

#[async_trait]
impl Files for PausedPut {
    async fn original(&self, _: &str) -> anyhow::Result<Option<Bytes>> {
        Ok(None)
    }

    async fn put(&self, _: Bytes) -> anyhow::Result<String> {
        self.started.notify_one();
        self.release.notified().await;
        Ok("one".into())
    }
}

#[tokio::test]
async fn sign_out_does_not_wait_for_a_slow_file_store() {
    let files = Arc::new(PausedPut::default());
    let papers = Papers::with_files("slow_storage_signout", files.clone()).await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let file = Part::bytes(include_bytes!("../../../tests/papers/manual.pdf").to_vec()).file_name("manual.pdf");
    let upload = visitor
        .ask(Method::POST, "/api/v1/uploads")
        .header("cookie", &session)
        .multipart(Form::new().part("file", file));
    let waiting = tokio::spawn(async move { upload.send().await.unwrap() });
    files.started.notified().await;
    let sign_out = visitor.ask(Method::POST, "/auth/sign-out").header("cookie", &session);
    let answer = tokio::time::timeout(std::time::Duration::from_secs(2), sign_out.send())
        .await
        .expect("sign-out must not wait for file storage")
        .unwrap();
    assert_eq!(answer.status(), StatusCode::NO_CONTENT);
    files.release.notify_one();
    assert_eq!(waiting.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM home_papers")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0);
}
