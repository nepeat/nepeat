//! The real program with a sign-in, how it starts with wrong settings, and what it writes down. Needs TEST_DATABASE_URL.

use reqwest::{
    Client, RequestBuilder, StatusCode,
    multipart::{Form, Part},
    redirect::Policy,
};
use serde_json::json;
use sign_in::stand_in::{CLIENT_ID, CLIENT_SECRET, Google};
use sqlx::PgPool;
use std::{
    fs,
    process::{Child, Command, Output, Stdio},
    time::{Duration, Instant},
};

const DEMO: &str = "demo@example.com";
const STRANGER: &str = "stranger@example.com";

async fn database(name: &str) -> String {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let schema = format!("program_{name}_{}", std::process::id());
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&pool)
        .await
        .unwrap();
    let join = if url.contains('?') { '&' } else { '?' };
    format!("{url}{join}options=-csearch_path%3D{schema}")
}

struct Program {
    folder: tempfile::TempDir,
    database: String,
    port: u16,
}

impl Program {
    async fn new(name: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        for part in ["originals", "site", "site/assets"] {
            fs::create_dir(folder.path().join(part)).unwrap();
        }
        fs::write(folder.path().join("site/index.html"), "the screens").unwrap();
        fs::write(folder.path().join("site/assets/app.js"), "the script").unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        Self {
            folder,
            database: database(name).await,
            port,
        }
    }

    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn run(&self, what: &str, settings: &[(&str, &str)]) -> Child {
        Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg(what)
            .env_clear()
            .env("DATABASE_URL", &self.database)
            .env("PAPERS_LISTEN", format!("127.0.0.1:{}", self.port))
            .env("PAPERS_FOLDER", self.folder.path().join("originals"))
            .env("PAPERS_WEB", self.folder.path().join("site"))
            .envs(settings.iter().copied())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    }

    async fn start(&self, settings: &[(&str, &str)]) -> Child {
        let child = self.run("api", settings);
        let start = Instant::now();
        while reqwest::get(format!("{}/healthz", self.origin())).await.is_err() {
            assert!(start.elapsed() < Duration::from_secs(20), "it does not start");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        child
    }
}

/// Everything it wrote.
fn end(mut child: Child) -> String {
    let _ = child.kill();
    text(&child.wait_with_output().unwrap())
}

fn text(output: &Output) -> String {
    String::from_utf8_lossy(&[&*output.stdout, &*output.stderr].concat()).into_owned()
}

fn cookie(answer: &reqwest::Response) -> String {
    let cookie = answer.headers()["set-cookie"].to_str().unwrap();
    cookie.split(';').next().unwrap().to_owned()
}

fn location(answer: &reqwest::Response) -> String {
    answer.headers()["location"].to_str().unwrap().to_owned()
}

#[tokio::test]
async fn nothing_private_is_written_down() {
    let program = Program::new("log").await;
    let origin = program.origin();
    let google = Google::start("127.0.0.1:0", &[DEMO, STRANGER]).await.unwrap();
    let settings = [
        ("PUBLIC_URL", &*origin),
        ("OIDC_ISSUER", google.issuer()),
        ("OIDC_CLIENT_ID", CLIENT_ID),
        ("OIDC_CLIENT_SECRET", CLIENT_SECRET),
        ("SIGN_IN_EMAILS", DEMO),
    ];
    let running = program.start(&settings).await;
    let client = Client::builder().redirect(Policy::none()).build().unwrap();
    for path in [
        "/",
        "/index.html",
        "/library",
        "/assets/app.js",
        "/assets/",
        "/nothing",
        "/api/v1/catalog",
    ] {
        let answer = client.get(format!("{origin}{path}")).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{path}");
        assert!(answer.headers().contains_key("content-security-policy"));
        assert_eq!(answer.text().await.unwrap(), r#"{"error":"Sign in to see papers"}"#);
    }
    let mut secrets: Vec<String> = [DEMO, STRANGER, CLIENT_SECRET, "Xylotherapy"].map(str::to_owned).into();
    let mut session = String::new();
    for (account, status) in [(STRANGER, 403), (DEMO, 303)] {
        let begun = client.get(format!("{origin}/auth/sign-in")).send().await.unwrap();
        let approved = client
            .get(format!("{}&account={account}", location(&begun)))
            .send()
            .await
            .unwrap();
        let back = location(&approved);
        let landed = client.get(&back).header("cookie", cookie(&begun)).send().await.unwrap();
        assert_eq!(landed.status(), status);
        secrets.extend(
            back.split(['?', '&'])
                .skip(1)
                .take(2)
                .map(|pair| pair.split_once('=').unwrap().1.to_owned()),
        );
        session = cookie(&landed);
    }
    let with = |request: RequestBuilder| request.header("cookie", &session).header("origin", &origin).send();
    let api = |path: &str| format!("{origin}/api/v1/{path}");
    assert_eq!(
        with(client.get(&origin)).await.unwrap().text().await.unwrap(),
        "the screens"
    );
    let letter = fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/papers/rent-letter.pdf")).unwrap();
    let letter = Part::bytes(letter)
        .file_name("Xylotherapy.pdf")
        .mime_str("application/pdf")
        .unwrap();
    let sent = with(client.post(api("uploads")).multipart(Form::new().part("file", letter)))
        .await
        .unwrap();
    assert_eq!(sent.status(), 202);
    for (request, status) in [
        (client.get(api("search?q=Xylotherapy")), 405),
        (client.post(api("search")).json(&json!({"q": "Xylotherapy bill"})), 200),
        (client.post(api("search")).json(&json!({"Xylotherapy": 1})), 400),
        (client.get(api("papers/Xylotherapy")), 400),
        (client.post(api("undo/Xylotherapy%00")), 503),
        (client.post(format!("{origin}/auth/sign-out")), 204),
        (client.get(api("search?q=Xylotherapy")), 401),
    ] {
        let answer = with(request).await.unwrap();
        assert_eq!(answer.status(), status);
        if status >= 400 {
            assert!(!answer.text().await.unwrap().contains("Xylotherapy"));
        }
    }
    let written = end(running);
    secrets.push(session.split_once('=').unwrap().1.to_owned());
    assert_eq!(secrets.len(), 9);
    for secret in secrets {
        assert!(
            secret.len() > 10 && !written.contains(&secret),
            "{secret} is in:\n{written}"
        );
    }
    for event in [
        "event=signed-in login=1",
        "event=signed-out login=1",
        "refused: not on the list",
        "failed: 22021",
    ] {
        assert!(written.contains(event), "{event} is not in:\n{written}");
    }
}

#[tokio::test]
async fn it_stays_closed_when_the_settings_are_wrong() {
    let program = Program::new("settings").await;
    let origin = program.origin();
    let half = [
        ("PUBLIC_URL", "https://papers.example.com"),
        ("SIGN_IN_EMAILS", "somebody"),
        ("OIDC_CLIENT_ID", "id"),
    ];
    let empty = [("PUBLIC_URL", ""), ("PAPERS_LOCAL", ""), ("SIGN_IN_EMAILS", "")];
    for settings in [&half[..], &empty, &[("PAPERS_LOCAL", "true")]] {
        let running = program.start(settings).await;
        for path in ["/", "/api/v1/catalog", "/auth/sign-in", "/nothing"] {
            let answer = reqwest::get(format!("{origin}{path}")).await.unwrap();
            assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(
                answer.text().await.unwrap(),
                r#"{"error":"Sign-in is not set up, so papers is closed"}"#
            );
        }
        let written = end(running);
        assert!(written.contains("closed to everybody: OIDC_CLIENT_SECRET is missing"));
        assert!(!written.contains("somebody\n"));
    }

    let open = program
        .run("api", &[("PAPERS_LOCAL", "1"), half[0]])
        .wait_with_output()
        .unwrap();
    assert!(!open.status.success() && text(&open).contains("cannot be used together with PUBLIC_URL"));
    let local = program.start(&[("PAPERS_LOCAL", "1")]).await;
    assert_eq!(
        reqwest::get(format!("{origin}/api/v1/catalog")).await.unwrap().status(),
        StatusCode::OK
    );
    end(local);
    let ended = program.run("sign-out", &[]).wait_with_output().unwrap();
    assert!(ended.status.success() && text(&ended).contains("0 sessions ended"));
}
