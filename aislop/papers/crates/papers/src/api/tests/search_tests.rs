use super::*;
use std::time::Duration;
use tokio::sync::{Notify, mpsc};

async fn listen(app: Router) -> String {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    url
}

struct Setup {
    url: String,
    plain: String,
    calls: mpsc::UnboundedReceiver<String>,
    resume: Arc<Notify>,
    client: claude_budget::Client,
    pool: PgPool,
}

async fn start(name: &str) -> Setup {
    let pool = database(name).await;
    let fields: Vec<crate::wire::Guess> = serde_json::from_value(json!([
        {"field":"kind","state":"found","value":"Receipt","sure":0.9},
        {"field":"sender","state":"found","value":"River Market","sure":0.9},
        {"field":"title","state":"found","value":"Summer outing","sure":0.9},
        {"field":"date","state":"found","value":"2026-03-21","sure":0.9}
    ]))
    .unwrap();
    seed(&pool, "one", &[page(1, "Private vessel purchase")], &fields).await;
    seed(&pool, "two", &[page(1, "Vessel")], &[]).await;
    seed(&pool, "three", &[page(1, "Blue boat")], &[]).await;
    let (tx, calls) = mpsc::unbounded_channel();
    let resume = Arc::new(Notify::new());
    let wait = resume.clone();
    let reply = move |Json(body): Json<Value>| {
        let tx = tx.clone();
        let wait = wait.clone();
        async move {
            let message: Value = serde_json::from_str(body["messages"][0]["content"].as_str().unwrap()).unwrap();
            assert_eq!(body["messages"].as_array().unwrap().len(), 1);
            assert!(!body.to_string().contains("River Market"));
            assert!(!body.to_string().contains("Private vessel"));
            let q = message["query"].as_str().unwrap();
            tx.send(q.to_owned()).unwrap();
            if q == "slow boat" {
                wait.notified().await;
            }
            let text = if q == "broken boat" {
                "Not JSON".to_owned()
            } else {
                let answer = json!({
                    "words":["vessel"], "senders":["River"], "kinds":["Receipt"],
                    "from":"2026-03-01", "to":"2026-05-31"
                });
                format!("```json\n{answer}\n```")
            };
            Json(json!({
                "usage":{"input_tokens":200,"output_tokens":40},
                "stop_reason":if q == "refuse boat" { "refusal" } else { "end_turn" },
                "content":[{"type":"text","text":text}]
            }))
        }
    };
    let mock = Router::new().route("/v1/messages", post(reply));
    let client = claude_budget::Client::for_test(pool.clone(), &listen(mock).await)
        .await
        .unwrap();
    let tagger = listen(tagger::routes(Some(client.clone()))).await;
    let home = Home {
        name: "test".into(),
        pool: pool.clone(),
        zone: "UTC".into(),
        local: true,
        files: Arc::new(Local::default()),
    };
    let plain = listen(routes(home.clone())).await;
    let url = listen(routes(home).layer(axum::Extension(search::Tagger::new(&tagger).unwrap()))).await;
    Setup {
        url,
        plain,
        calls,
        resume,
        client,
        pool,
    }
}

async fn get(url: &str, q: &str) -> Value {
    response(Client::new().get(format!("{url}/search")).query(&[("q", q)]), 200).await
}

#[tokio::test]
async fn search_lifts_matches_without_losing_local_hits_or_sharing_the_papers() {
    let mut setup = start("lifts").await;
    for q in ["boat", "123 456", "2026-01-01", "river MARKET", "Summer outing"] {
        assert_eq!(get(&setup.url, q).await, get(&setup.plain, q).await);
    }
    assert!(setup.calls.try_recv().is_err());
    let (one, two) = tokio::join!(get(&setup.url, "blue boat"), get(&setup.url, "blue   boat"));
    assert_eq!(one, two);
    let ids: Vec<_> = one["found"]
        .as_array()
        .unwrap()
        .iter()
        .map(|h| h["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["1", "2", "3"]);
    assert_eq!(setup.calls.try_recv().unwrap(), "blue boat");
    sqlx::query("UPDATE home_papers SET home='other' WHERE id=1")
        .execute(&setup.pool)
        .await
        .unwrap();
    let later = get(&setup.url, "BLUE boat").await;
    assert_eq!(later["found"][0]["id"], "2");
    assert!(setup.calls.try_recv().is_err());
}

#[tokio::test]
async fn late_search_finishes_the_charge_and_only_helps_a_repeat() {
    let mut setup = start("late").await;
    let local = get(&setup.plain, "slow boat").await;
    let result = tokio::time::timeout(Duration::from_secs(2), get(&setup.url, "slow boat"))
        .await
        .unwrap();
    assert_eq!(result, local);
    assert_eq!(setup.calls.try_recv().unwrap(), "slow boat");
    setup.resume.notify_one();
    let later = get(&setup.url, "slow boat").await;
    assert_eq!(later["found"][0]["id"], "1");
    assert!(setup.calls.try_recv().is_err());
    let cost: i64 = sqlx::query_scalar("SELECT nanodollars FROM claude_budget")
        .fetch_one(&setup.pool)
        .await
        .unwrap();
    assert_eq!(cost, 40_000);
}

#[tokio::test]
async fn failed_search_or_exhausted_budget_leaves_the_local_result_alone() {
    let mut setup = start("exhausted").await;
    for q in ["broken boat", "refuse boat"] {
        assert_eq!(get(&setup.url, q).await, get(&setup.plain, q).await);
        assert_eq!(setup.calls.try_recv().unwrap(), q);
    }
    sqlx::query("UPDATE claude_budget SET nanodollars=5000000000")
        .execute(&setup.pool)
        .await
        .unwrap();
    assert_eq!(get(&setup.url, "old boat").await, get(&setup.plain, "old boat").await);
    assert!(setup.client.is_away());
    sqlx::query("UPDATE claude_budget SET nanodollars=0")
        .execute(&setup.pool)
        .await
        .unwrap();
    assert_eq!(
        get(&setup.url, "another boat").await,
        get(&setup.plain, "another boat").await
    );
    assert!(setup.calls.try_recv().is_err());
}
