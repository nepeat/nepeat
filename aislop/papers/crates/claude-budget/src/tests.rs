use super::*;
use axum::{
    Json, Router,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use std::sync::{
    Arc,
    atomic::{AtomicUsize, Ordering},
};
use tokio::net::TcpListener;

async fn serve(app: Router) -> String {
    let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", socket.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
    url
}

async fn database(schema: &str, connections: u32) -> PgPool {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL names a PostgreSQL for tests");
    let mark = if url.contains('?') { '&' } else { '?' };
    PgPoolOptions::new()
        .max_connections(connections)
        .connect(&format!("{url}{mark}options=-csearch_path%3D{schema}"))
        .await
        .unwrap()
}

async fn spent(pool: &PgPool) -> i64 {
    sqlx::query_scalar(
        "SELECT nanodollars FROM claude_budget WHERE utc_month = date_trunc('month', now() AT TIME ZONE 'UTC')::date",
    )
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn daily_costs_follow_reservations_including_cancellations_and_denials() {
    let pool = database("pg_temp", 1).await;
    init(&pool).await.unwrap();
    let haiku = |search| Request::Haiku {
        id: None,
        max_tokens: 4096,
        search,
        images: &[],
    };
    let tag = Reservation::reserve(&pool, 500, haiku(false)).await.unwrap();
    let search = Reservation::reserve(&pool, 250, haiku(true)).await.unwrap();
    let images = vec!["image".to_owned()];
    let sonnet = Request::Sonnet {
        id: "11111111-1111-4111-8111-111111111111",
        images: &images,
    };
    assert!(Reservation::reserve(&pool, 0, sonnet).await.is_err());
    let vision = Reservation::reserve(&pool, 500, sonnet).await.unwrap();
    tag.settle(13, 7).await.unwrap();
    search.cancel().await.unwrap();
    let rows: Vec<(String, i64, i64, i64)> =
        sqlx::query_as("SELECT purpose,spent,held,refused FROM claude_daily ORDER BY purpose")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(
        rows,
        vec![
            ("search".into(), 0, 0, 0),
            ("sonnet".into(), 0, 187_920_000, 1),
            ("tag".into(), 4_800, 0, 0)
        ]
    );
    assert_eq!(spent(&pool).await, 187_924_800);
    vision.settle(13, 7).await.unwrap();
    assert_eq!(spent(&pool).await, 100_800);
}

fn answer(reason: &str, text: &str) -> Value {
    json!({
        "stop_reason": reason,
        "usage": {"input_tokens": 13, "output_tokens": 7},
        "content": [{"type": "text", "text": text}]
    })
}

#[test]
fn optional_and_incomplete_configuration() {
    assert!(Auth::configured(|_| None).unwrap().is_none());
    assert!(Auth::configured(|name| (name == "ANTHROPIC_FEDERATION_RULE_ID").then(|| "rule".into())).is_err());
    assert!(matches!(
        Auth::configured(|_| Some("fake".into())).unwrap(),
        Some(Auth::Key(_))
    ));
}

#[tokio::test]
async fn federation_reads_rotated_identity_and_scopes_the_token_not_the_request() {
    let exchanges = Arc::new(AtomicUsize::new(0));
    let count = exchanges.clone();
    let app = Router::new()
        .route(
            "/v1/oauth/token",
            post(move |headers: HeaderMap, Json(body): Json<Value>| async move {
                count.fetch_add(1, Ordering::SeqCst);
                assert_eq!(headers["anthropic-beta"], "oauth-2025-04-20,oidc-federation-2026-04-01");
                assert!(!headers.contains_key("authorization"));
                let token = body["assertion"].as_str().unwrap();
                assert_eq!(
                    body,
                    json!({
                        "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                        "assertion": token, "federation_rule_id": "rule", "organization_id": "org",
                        "workspace_id": "space", "service_account_id": "bot"
                    })
                );
                if token == "rejected" {
                    return (StatusCode::UNAUTHORIZED, Json(json!({"error": "private rejection"})));
                }
                (
                    StatusCode::OK,
                    Json(json!({"access_token": format!("mock-{token}"), "expires_in": 60, "token_type": "Bearer"})),
                )
            }),
        )
        .route(
            "/v1/messages",
            post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                assert_eq!(headers["anthropic-beta"], "oauth-2025-04-20");
                assert_eq!(headers["anthropic-version"], "2026-10-21");
                assert!(!headers.contains_key("anthropic-workspace-id"));
                let user = &body["messages"][0]["content"];
                assert_eq!(
                    headers["authorization"],
                    format!("Bearer mock-{}", user.as_str().unwrap())
                );
                assert_eq!(body["model"], MODEL);
                assert_eq!(body["max_tokens"], 20);
                assert_eq!(body["thinking"], json!({"type":"disabled"}));
                assert_eq!(body["system"], "task");
                assert!(body.get("tools").is_none() && body.get("output_config").is_none());
                Json(answer("end_turn", "{\"ok\":true}"))
            }),
        );
    let base = serve(app).await;
    let pool = database("pg_temp", 1).await;
    let file = tempfile::NamedTempFile::new().unwrap();
    let auth = Auth::configured(|name| {
        Some(
            match name {
                "ANTHROPIC_FEDERATION_RULE_ID" => "rule",
                "ANTHROPIC_ORGANIZATION_ID" => "org",
                "ANTHROPIC_IDENTITY_TOKEN_FILE" => file.path().to_str().unwrap(),
                "ANTHROPIC_SERVICE_ACCOUNT_ID" => "bot",
                "ANTHROPIC_WORKSPACE_ID" => "space",
                _ => return None,
            }
            .to_owned(),
        )
    })
    .unwrap()
    .unwrap();
    let client = Client::open(pool.clone(), &base, auth, DEFAULT_CENTS).await.unwrap();
    std::fs::write(file.path(), "rejected").unwrap();
    let err = client.ask("private text", "rejected", 20).await.unwrap_err();
    assert_eq!(format!("{err:?}"), "Claude sign-in failed");
    assert_eq!(spent(&pool).await, 0);
    std::fs::write(file.path(), "first\n").unwrap();
    let other = client.clone();
    let (a, b) = tokio::join!(client.ask("task", "first", 20), other.ask("task", "first", 20));
    assert_eq!(a.unwrap(), "{\"ok\":true}");
    assert_eq!(b.unwrap(), "{\"ok\":true}");
    assert_eq!(exchanges.load(Ordering::SeqCst), 2);
    std::fs::write(file.path(), "second\n").unwrap();
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(55)).await;
    tokio::time::resume();
    assert_eq!(client.ask("task", "second", 20).await.unwrap(), "{\"ok\":true}");
    assert_eq!(exchanges.load(Ordering::SeqCst), 3);
    assert_eq!(spent(&pool).await, 3 * 4_800);
}

#[tokio::test]
async fn bill_usage_before_reading_the_answer_and_keep_uncertain_charges() {
    let app = Router::new().route(
        "/v1/messages",
        post(|headers: HeaderMap, Json(body): Json<Value>| async move {
            assert_eq!(headers["authorization"], "Bearer test");
            assert!(!headers.contains_key("anthropic-beta"));
            let data = match body["messages"][0]["content"].as_str().unwrap() {
                "refusal" => answer("refusal", "{}"),
                "short" => answer("max_tokens", "{}"),
                "invalid" => answer("end_turn", "private text"),
                "busy" => return (StatusCode::TOO_MANY_REQUESTS, "private text".to_owned()),
                "broken" => return (StatusCode::OK, "private text".to_owned()),
                "missing" => json!(["private text"]),
                "slow" => {
                    tokio::time::sleep(Duration::from_secs(10)).await;
                    answer("end_turn", "{}")
                }
                _ => return (StatusCode::BAD_GATEWAY, "private text".to_owned()),
            };
            (StatusCode::OK, data.to_string())
        }),
    );
    let pool = database("pg_temp", 1).await;
    let mut client = Client::for_test(pool.clone(), &serve(app).await).await.unwrap();
    let mut total = 0;
    let reserved = 10_000_000 + 20 * 500;
    for (user, charge) in [
        ("refusal", 4_800),
        ("short", 4_800),
        ("invalid", 4_800),
        ("busy", 0),
        ("broken", reserved),
        ("missing", reserved),
        ("gateway", reserved),
        ("slow", reserved),
    ] {
        if user == "slow" {
            client.http = reqwest::Client::builder()
                .timeout(Duration::from_millis(100))
                .build()
                .unwrap();
        }
        let err = client.ask("private text", user, 20).await.unwrap_err();
        assert!(!format!("{err:?}").contains("private"));
        total += charge;
        assert_eq!(spent(&pool).await, total, "{user}: {err}");
    }
}

#[tokio::test]
async fn concurrent_workers_cannot_spend_more_than_the_monthly_limit() {
    let admin = database("public", 1).await;
    let schema: String = sqlx::query_scalar("SELECT 'test_claude_' || txid_current()")
        .fetch_one(&admin)
        .await
        .unwrap();
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&admin)
        .await
        .unwrap();
    let pool = database(&schema, 8).await;
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let check = pool.clone();
    let app = Router::new().route(
        "/v1/messages",
        post(move || async move {
            count.fetch_add(1, Ordering::SeqCst);
            assert_eq!(spent(&check).await, 20_000_000);
            let mut full = answer("end_turn", "{}");
            full["usage"] = json!({"input_tokens": 100_000, "output_tokens": 20_000});
            Json(full)
        }),
    );
    let url = serve(app).await;
    let mut client = Client::for_test(pool.clone(), &url).await.unwrap();
    client.cents = 2;
    assert!(client.ask("task", "too expensive", 20_001).await.is_err());
    assert!(client.ask("task", &"x".repeat(96_001), 20).await.is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    sqlx::query("INSERT INTO claude_budget VALUES ('2000-01-01', 20000000)")
        .execute(&pool)
        .await
        .unwrap();
    let mut workers = tokio::task::JoinSet::new();
    for _ in 0..16 {
        let worker = client.clone();
        workers.spawn(async move { worker.ask("task", "test", 20_000).await });
    }
    let mut successes = 0;
    while let Some(result) = workers.join_next().await {
        match result.unwrap() {
            Ok(_) => successes += 1,
            Err(err) => assert_eq!(err.to_string(), "Claude monthly budget exhausted"),
        }
    }
    assert_eq!(successes, 1);
    let restarted = Client::open(pool.clone(), &url, Auth::Key("test".into()), 2)
        .await
        .unwrap();
    assert!(restarted.ask("task", "test", 20_000).await.is_err());
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(spent(&pool).await, 20_000_000);
    sqlx::query(sqlx::AssertSqlSafe(format!("DROP SCHEMA {schema} CASCADE")))
        .execute(&admin)
        .await
        .unwrap();
}

async fn later(seconds: u64) {
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(seconds)).await;
    tokio::time::resume();
}

#[tokio::test]
async fn a_request_that_may_have_cost_something_is_sent_once_more_after_an_hour() {
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    let app = Router::new().route(
        "/v1/messages",
        post(move || {
            let count = counted.fetch_add(1, Ordering::SeqCst);
            async move {
                match count {
                    0 => Err(StatusCode::TOO_MANY_REQUESTS),
                    1 => Ok(Json(answer("end_turn", "{}"))),
                    _ => Err(StatusCode::BAD_GATEWAY),
                }
            }
        }),
    );
    let pool = database("pg_temp", 1).await;
    let url = serve(app).await;
    let client = async || {
        let client = Client::for_test(pool.clone(), &url).await.unwrap();
        client.once("e5046776-41db-44a5-8eec-e301494caba8".into())
    };
    let over = async |client: &Client| {
        let error = client.ask("task", "text", 40).await.unwrap_err();
        error.downcast_ref::<Sent>().expect("it is not sent").over
    };
    let an_hour_later = async || {
        sqlx::query("UPDATE claude_requests SET sent_at=sent_at-interval '1 hour'")
            .execute(&pool)
            .await
            .unwrap();
    };
    let (first, other) = (client().await, client().await);
    assert!(first.ask("task", "text", 40).await.is_err());
    assert_eq!(spent(&pool).await, 0);
    let (a, b) = tokio::join!(first.ask("task", "text", 40), other.ask("task", "text", 40));
    assert_ne!(a.is_ok(), b.is_ok());
    let paid = spent(&pool).await;
    assert!(paid > 0);
    assert!(!over(&client().await).await);
    assert_eq!((spent(&pool).await, calls.load(Ordering::SeqCst)), (paid, 2));
    an_hour_later().await;
    let last = client().await;
    assert!(!last.ask("task", "text", 40).await.unwrap_err().is::<Sent>());
    an_hour_later().await;
    assert!(over(&last).await);
    assert!(last.is_away(), "nobody asked, so nobody knows that Claude is back");
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn no_answer_costs_nothing_when_it_was_turned_away_and_is_no_useless_answer() {
    let app = Router::new().route(
        "/v1/messages",
        post(|Json(body): Json<Value>| async move {
            let user = body["messages"][0]["content"].as_str().unwrap();
            match user.parse() {
                Ok(status) => (StatusCode::from_u16(status).unwrap(), "private text".to_owned()),
                Err(_) => (StatusCode::OK, answer(user, "{}").to_string()),
            }
        }),
    );
    let pool = database("pg_temp", 1).await;
    let client = Client::for_test(pool.clone(), &serve(app).await).await.unwrap();
    for reason in ["refusal", "max_tokens"] {
        assert!(client.ask("task", reason, 20).await.unwrap_err().is::<Unusable>());
        assert!(!client.is_away());
    }
    let paid = spent(&pool).await;
    // A minute, two, four, and at most an hour.
    for (status, pause) in [
        (529, 60),
        (402, 120),
        (409, 240),
        (429, 480),
        (529, 960),
        (529, 1920),
        (529, 3600),
        (529, 3600),
    ] {
        assert!(!client.is_away());
        assert!(
            !client
                .ask("task", &status.to_string(), 20)
                .await
                .unwrap_err()
                .is::<Unusable>()
        );
        later(pause - 5).await;
        assert!(client.is_away(), "{status}");
        later(10).await;
    }
    assert_eq!(spent(&pool).await, paid);
    client.ask("task", "529", 20).await.unwrap_err();
    client.ask("task", "end_turn", 20).await.unwrap();
    assert!(!client.is_away());
}

#[tokio::test]
async fn an_access_token_that_was_refused_is_not_used_again() {
    let exchanges = Arc::new(AtomicUsize::new(0));
    let count = exchanges.clone();
    let app = Router::new()
        .route(
            "/v1/oauth/token",
            post(move || async move {
                let number = count.fetch_add(1, Ordering::SeqCst);
                Json(json!({"access_token": format!("mock-{number}"), "expires_in": 3600, "token_type": "Bearer"}))
            }),
        )
        .route(
            "/v1/messages",
            post(|headers: HeaderMap| async move {
                match headers["authorization"].to_str().unwrap() {
                    "Bearer mock-0" => Err(StatusCode::UNAUTHORIZED),
                    _ => Ok(Json(answer("end_turn", "{}"))),
                }
            }),
        );
    let file = tempfile::NamedTempFile::new().unwrap();
    std::fs::write(file.path(), "identity").unwrap();
    let auth = Auth::configured(|name| match name {
        "ANTHROPIC_FEDERATION_RULE_ID" | "ANTHROPIC_ORGANIZATION_ID" => Some("mock".into()),
        "ANTHROPIC_IDENTITY_TOKEN_FILE" => file.path().to_str().map(str::to_owned),
        _ => None,
    });
    let pool = database("pg_temp", 1).await;
    let client = Client::open(pool, &serve(app).await, auth.unwrap().unwrap(), DEFAULT_CENTS)
        .await
        .unwrap();
    assert!(client.ask("task", "first", 20).await.is_err());
    client.ask("task", "second", 20).await.unwrap();
    client.ask("task", "third", 20).await.unwrap();
    assert_eq!(exchanges.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn what_can_be_left_out_leaves_half_of_the_limit_and_stops_nobody_else() {
    let app = Router::new().route(
        "/v1/messages",
        post(|Json(body): Json<Value>| async move {
            match body["messages"][0]["content"].as_str().unwrap() {
                "busy" => Err(StatusCode::TOO_MANY_REQUESTS),
                _ => Ok(Json(answer("end_turn", "{}"))),
            }
        }),
    );
    let pool = database("pg_temp", 1).await;
    let client = Client::for_test(pool.clone(), &serve(app).await).await.unwrap();
    let spare = client.spare();
    spare.ask("task", "busy", 20).await.unwrap_err();
    assert!(spare.is_away() && !client.is_away());
    spare.ask("task", "fine", 20).await.unwrap();
    sqlx::query("UPDATE claude_budget SET nanodollars = 2_500_000_000")
        .execute(&pool)
        .await
        .unwrap();
    let error = spare.ask("task", "fine", 20).await.unwrap_err();
    assert_eq!(error.to_string(), "Claude monthly budget exhausted");
    client.ask("task", "fine", 20).await.unwrap();
}

#[tokio::test]
async fn text_only_sonnet_reserves_without_pages_and_sends_once() {
    let pool = database("pg_temp", 1).await;
    let check = pool.clone();
    let url = serve(Router::new().route(
        "/v1/messages",
        post(move |Json(body): Json<Value>| async move {
            assert_eq!(spent(&check).await, 177_920_000);
            assert_eq!(body["model"], SONNET);
            assert_eq!(body["output_config"]["effort"], "low");
            assert_eq!(body["messages"], json!([{"role":"user","content":"Tea $3"}]));
            Json(answer("end_turn", "{}"))
        }),
    ))
    .await;
    let mut client = Client::for_test(pool.clone(), &url).await.unwrap();
    let id = "c9037a44-c540-40e7-8af2-5a71f245b23e";
    client.cents = 17;
    let error = client.sonnet_text(id, "task", "Tea $3").await.unwrap_err();
    assert!(matches!(error.downcast_ref(), Some(Unavailable::Budget)));
    client.cents = 18;
    assert_eq!(client.sonnet_text(id, "task", "Tea $3").await.unwrap(), "{}");
    let error = client.sonnet_text(id, "task", "Tea $3").await.unwrap_err();
    assert!(error.downcast_ref::<Sent>().unwrap().over);
    assert_eq!(spent(&pool).await, 96_000);
    assert!(!client.is_away());
}

#[tokio::test]
async fn sonnet_reserves_in_the_same_month_and_never_sends_an_id_twice() {
    let pool = database("pg_temp", 1).await;
    let check = pool.clone();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let url = serve(Router::new().route(
        "/v1/messages",
        post(move |Json(body): Json<Value>| async move {
            let spent = spent(&check).await;
            match count.fetch_add(1, Ordering::SeqCst) {
                0 => {
                    assert_eq!(body["model"], MODEL);
                    Ok(Json(answer("end_turn", "{}")))
                }
                1 => {
                    assert_eq!(spent, 4_800 + 187_920_000);
                    assert_eq!(body["model"], "claude-sonnet-5-6");
                    assert_eq!(body["max_tokens"], 8192);
                    assert!(body.get("thinking").is_none() && body.get("tools").is_none());
                    assert_eq!(body["output_config"]["effort"], "low");
                    let mut response = answer("end_turn", "{}");
                    response["content"]
                        .as_array_mut()
                        .unwrap()
                        .insert(0, json!({"type":"thinking"}));
                    Ok(Json(response))
                }
                2 => {
                    assert_eq!(spent, 4_800 + 96_000 + 207_920_000);
                    Err(StatusCode::BAD_GATEWAY)
                }
                _ => panic!("unexpected request"),
            }
        }),
    ))
    .await;
    let mut client = Client::for_test(pool.clone(), &url).await.unwrap();
    client.ask("task", "paper", 20).await.unwrap();
    let first = "02c9ece4-aacf-4335-baad-fa3bb7473696";
    let second = "0575bdda-5a25-4b32-a587-cb9721c71c4c";
    let pages = ["one".to_owned(), "two".to_owned(), "three".to_owned()];
    client.cents = 18;
    let error = client.vision(first, "task", "text", &pages[..1]).await.unwrap_err();
    assert!(matches!(error.downcast_ref(), Some(Unavailable::Budget)));
    client.cents = 21;
    let a = client.vision(first, "task", "text", &pages[..1]);
    let b = client.vision(first, "task", "text", &pages[..1]);
    let (a, b) = tokio::join!(a, b);
    assert_ne!(a.is_ok(), b.is_ok());
    assert_eq!(spent(&pool).await, 4_800 + 96_000);
    assert!(client.vision(second, "task", "text", &pages).await.is_err());
    assert!(!client.is_away());
    assert_eq!(spent(&pool).await, 4_800 + 96_000 + 207_920_000);
    assert!(client.ask("task", "paper", 20).await.unwrap_err().is::<Unavailable>());
    sqlx::query("UPDATE claude_requests SET sent_at=sent_at-interval '2 months'")
        .execute(&pool)
        .await
        .unwrap();
    let restarted = Client::for_test(pool, &url).await.unwrap();
    for id in [first, second] {
        let err = restarted.vision(id, "task", "text", &pages).await.unwrap_err();
        assert!(err.downcast_ref::<Sent>().unwrap().over);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}
