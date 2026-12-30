//! The real records service and tagger with a reader and a Claude that are made up. Needs TEST_DATABASE_URL.

use axum::{Json, Router, extract::State, routing::post};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sqlx::PgPool;
use std::{
    io::Cursor,
    process::{Child, Command},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const KEY: &str = "only-for-this-test";
const TEXT: &str = "Dear Robin, the meeting moved to Tuesday.";

struct Killed(Child);

impl Drop for Killed {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn jpeg(side: u32) -> Vec<u8> {
    let mut file = Cursor::new(vec![]);
    let image = image::RgbImage::from_pixel(side, side, image::Rgb([180, 120, 60]));
    image.write_to(&mut file, image::ImageFormat::Jpeg).unwrap();
    file.into_inner()
}

async fn serve(app: Router) -> String {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    url
}

/// The file with the longer side is a letter, and the other one has nothing to read.
async fn reader() -> String {
    let read = |file: axum::body::Bytes| async move {
        let text = if file == jpeg(900) { TEXT } else { "l1" };
        let end = text.len() as f32;
        let edges: Vec<f32> = (0..=text.len()).map(|n| n as f32 / end).collect();
        let line =
            json!({"text":text,"sure":1.0,"quad":[[0.1,0.1],[0.9,0.1],[0.9,0.2],[0.1,0.2]],"row":0,"edges":edges});
        Json(json!({"name":"made-up","version":"1","total":1,"pages":[
            {"number":1,"width":800.0,"height":800.0,"source":"picture","lines":[line]}
        ]}))
    };
    let picture = || async { Json(json!({"image":STANDARD.encode(jpeg(1800)),"geometry":"Stored"})) };
    serve(
        Router::new()
            .route("/look", post(|| async { Json(json!({"pages":1,"pictures":[1]})) }))
            .route("/read", post(read))
            .route("/picture", post(picture)),
    )
    .await
}

type Asked = Arc<Mutex<Vec<Value>>>;

async fn claude(State(asked): State<Asked>, Json(request): Json<Value>) -> Json<Value> {
    let content = request["messages"][0]["content"].clone();
    let mut answer =
        json!({"kind":"Letter","title":"Meeting on Tuesday","summary":"A meeting moved.","words":["appointment"]});
    if content.is_array() {
        answer = json!({"kind":"Photo","title":"Calico cat on a blanket","summary":"A cat sleeps.","words":["pet","animal"]});
    } else {
        for key in ["sender", "date", "due", "ends", "amount", "maker", "model", "bill"] {
            answer[key] = Value::Null;
        }
    }
    asked.lock().unwrap().push(content);
    Json(
        json!({"stop_reason":"end_turn","usage":{"input_tokens":2000,"output_tokens":100},
        "content":[{"type":"text","text":answer.to_string()}]}),
    )
}

#[tokio::test]
async fn a_paper_without_text_is_known_by_its_picture() {
    let base = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let schema = format!("photo_{}", std::process::id());
    let join = if base.contains('?') { '&' } else { '?' };
    let database = format!("{base}{join}options=-csearch_path%3D{schema}");
    let db = PgPool::connect(&base).await.unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&db)
        .await
        .unwrap();
    let db = PgPool::connect(&database).await.unwrap();
    let asked = Asked::default();
    let claude = serve(
        Router::new()
            .route("/v1/messages", post(claude))
            .with_state(asked.clone()),
    )
    .await;
    let reader = reader().await;
    let folder = tempfile::tempdir().unwrap();
    let ports = [0; 2].map(|_| std::net::TcpListener::bind("127.0.0.1:0").unwrap());
    let [tagger, records] = ports.map(|p| format!("127.0.0.1:{}", p.local_addr().unwrap().port()));
    let (tagger_url, url) = (format!("http://{tagger}"), format!("http://{records}"));
    let command = |args: &[&str], listen: &str| {
        let mut command = Command::new(env!("CARGO_BIN_EXE_papers"));
        command.args(args).env_clear().envs([
            ("DATABASE_URL", &*database),
            ("PAPERS_LISTEN", listen),
            ("PAPERS_FOLDER", folder.path().to_str().unwrap()),
            ("PAPERS_KEY", KEY),
            ("READER_URL", &reader),
            ("TAGGER_URL", &tagger_url),
            ("ANTHROPIC_BASE_URL", &claude),
            ("ANTHROPIC_API_KEY", "none"),
        ]);
        command
    };
    let mut running = vec![];
    for (what, listen) in [("tagger", &tagger), ("records", &records)] {
        running.push(Killed(command(&[what], listen).spawn().unwrap()));
        let start = Instant::now();
        while reqwest::get(format!("http://{listen}/healthz")).await.is_err() {
            assert!(start.elapsed() < Duration::from_secs(20), "the {what} does not start");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    let http = reqwest::Client::new();
    let add = async |file: Vec<u8>| {
        let sent = http
            .post(format!("{url}/papers"))
            .bearer_auth(KEY)
            .body(file)
            .send()
            .await;
        sent.unwrap().json::<Value>().await.unwrap()["id"].as_i64().unwrap()
    };
    let paper = async |id: i64| {
        let got = http.get(format!("{url}/papers/{id}")).bearer_auth(KEY).send().await;
        got.unwrap().json::<Value>().await.unwrap()
    };
    let value = async |id: i64, field: &str| {
        let paper = paper(id).await;
        let values = paper["values"].as_array().unwrap().iter();
        values
            .clone()
            .find(|v| v["field"] == field)
            .cloned()
            .unwrap_or_default()
    };
    let calls = async |count: usize| {
        let start = Instant::now();
        loop {
            let done: i64 = sqlx::query_scalar("SELECT count(*) FROM taggings")
                .fetch_one(&db)
                .await
                .unwrap();
            if done == count as i64 {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(30),
                "{done} of {count} are tagged"
            );
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(asked.lock().unwrap().len(), count);
    };

    let letter = add(jpeg(900)).await;
    calls(1).await;
    let sent = asked.lock().unwrap()[0].clone();
    assert!(sent.as_str().unwrap().contains(TEXT), "a paper with text goes as text");
    assert_eq!(value(letter, "kind").await["value"], "Letter");

    let photo = add(jpeg(800)).await;
    calls(2).await;
    let sent = asked.lock().unwrap()[1].clone();
    assert_eq!(sent.as_array().unwrap().len(), 2, "one picture and the words");
    let picture = STANDARD.decode(sent[0]["source"]["data"].as_str().unwrap()).unwrap();
    let picture = image::load_from_memory(&picture).unwrap();
    assert!(picture.width() * picture.height() <= 1_150_000);
    for (field, wanted) in [
        ("kind", "Photo"),
        ("title", "Calico cat on a blanket"),
        ("summary", "A cat sleeps."),
    ] {
        assert_eq!(value(photo, field).await["value"], wanted);
    }
    let shown = paper(photo).await;
    assert!(
        shown["values"].as_array().unwrap().iter().all(|v| v["unsure"] == false),
        "{shown}"
    );
    for field in ["sender", "date", "amount", "due"] {
        assert_eq!(value(photo, field).await["state"], "none");
    }
    let spent: i64 = sqlx::query_scalar("SELECT spent FROM claude_daily WHERE purpose='tag'")
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(spent, 2 * (2000 + 5 * 100) * 100);

    // A person is right, also when this one paper is tagged again.
    let said = http.put(format!("{url}/papers/{photo}/values/title")).bearer_auth(KEY);
    said.json(&json!({"value":"Pumpkin asleep"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    let again = |filing: &str| command(&["again", "tagging", filing], "").status().unwrap().success();
    let filing: i64 = sqlx::query_scalar(
        "INSERT INTO home_papers(id,home,paper_id,state,name,media_type)
         OVERRIDING SYSTEM VALUE VALUES(207,'home',$1,'active','cat.jpg','image/jpeg') RETURNING id",
    )
    .bind(photo)
    .fetch_one(&db)
    .await
    .unwrap();
    assert!(!again("208"), "there is no such paper");
    assert!(again(&filing.to_string()));
    calls(3).await;
    assert!(
        asked.lock().unwrap()[2].is_array(),
        "only the photo is asked about again"
    );
    let title = value(photo, "title").await;
    assert_eq!(
        (&title["value"], &title["guessed"]),
        (&json!("Pumpkin asleep"), &json!("Calico cat on a blanket"))
    );
}
