use super::*;
use regex::Regex;
use reqwest::{Method, RequestBuilder, StatusCode, header::HeaderMap, redirect::Policy};
use sign_in::stand_in::{CLIENT_ID, CLIENT_SECRET, Google};
use std::{collections::BTreeSet, net::SocketAddr};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

/// What somebody without a session gets an answer from. Everything else has to be behind the door.
const IN_FRONT: [&str; 6] = [
    "/auth/callback",
    "/auth/look/{file}",
    "/auth/sign-in",
    "/auth/sign-out",
    "/auth/signed-out",
    "/healthz",
];
const DEMO: &str = "demo@example.com";

struct Papers {
    app: Router,
    pool: PgPool,
    google: Google,
    socket: tokio::net::TcpListener,
    origin: String,
}

impl Papers {
    async fn new(name: &str) -> Self {
        let pool = database(name).await;
        let google = Google::start("127.0.0.1:0", &[DEMO]).await.unwrap();
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", socket.local_addr().unwrap());
        let settings = Settings::read(|name| {
            let value = match name {
                "PUBLIC_URL" => &origin,
                "OIDC_ISSUER" => google.issuer(),
                "OIDC_CLIENT_ID" => CLIENT_ID,
                "OIDC_CLIENT_SECRET" => CLIENT_SECRET,
                "SIGN_IN_EMAILS" => DEMO,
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
            files: Arc::new(Local::default()),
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
        let google = format!("{}&account={DEMO}", begun.headers()["location"].to_str().unwrap());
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

/// Asks the router itself, so that a route is found wherever it was added.
fn paths(app: &Router) -> BTreeSet<String> {
    let known = Regex::new(r#"RouteId\(\d+\): "(/[^"]*)""#).unwrap();
    known
        .captures_iter(&format!("{app:?}"))
        .map(|found| found[1].to_owned())
        .collect()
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
        "/api/v1/search?q=dental",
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
