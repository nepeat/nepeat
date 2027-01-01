use super::*;
use crate::records::second::{plan, work};

mod import;

async fn seed(store: &Store, name: &str, pages: &[&str]) -> i64 {
    let id = store.take_in(name).await.unwrap();
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES($1,$2,'example.pdf','application/pdf')")
        .bind(HOME)
        .bind(id)
        .execute(&store.pool())
        .await
        .unwrap();
    let now = store.now().await.unwrap();
    let read = Read {
        by: about("reader", 1),
        plain: false,
        total: pages.len() as u32,
        pages: pages
            .iter()
            .enumerate()
            .map(|(n, s)| crate::api::tests::page(n as u32 + 1, s))
            .collect(),
    };
    let reading = store.add_pages(id, None, &read, now).await.unwrap().unwrap();
    let tagged = Tagged {
        by: about(claude_budget::MODEL, 1),
        retry: false,
        paystub: None,
        bill: None,
        choices: vec![],
        guesses: vec![Guess {
            field: Field::Amount,
            sure: 0.5,
            ..title("USD4.00")
        }],
    };
    store.add_guesses(reading, &tagged, now).await.unwrap();
    id
}

#[tokio::test]
async fn second_readings_need_the_whole_paper_and_a_current_preview() -> Result<()> {
    let (records, _) = start().await;
    let store = &records.store;
    let pool = store.pool();
    let mut long = vec!["Partial total $4"; 24];
    long[23] = "Final total $28";
    seed(store, "long", &long).await;
    seed(store, "missing", &["Partial total $4", "  "]).await;
    seed(
        store,
        "too much",
        &["Partial total $4", &"x".repeat(6000), "Final total $28"],
    )
    .await;
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 0);
    let paper = seed(store, "short", &["Paper shop", "Paid $4"]).await;
    let (count, token) = plan(&pool, HOME, true, None).await?;
    assert_eq!(count, 1);
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 1);
    assert_eq!(plan(&pool, "other", false, None).await?.0, 0);
    assert!(plan(&pool, HOME, false, Some(&token)).await.is_err());
    store.correct(paper, HOME, "amount", Some("USD9.00"), None).await?;
    assert!(plan(&pool, HOME, true, Some(&token)).await.is_err());
    assert_eq!(plan(&pool, HOME, true, None).await?.0, 0);
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM second_readings")
            .fetch_one(&pool)
            .await?,
        0
    );
    Ok(())
}

#[tokio::test]
async fn a_retag_does_not_buy_another_reading_and_deleted_papers_wait() -> Result<()> {
    let (records, _) = start().await;
    let pool = records.store.pool();
    seed(&records.store, "bill", &["Kite Shop $4"]).await;
    let mut db = pool.acquire().await?;
    crate::records::second::enqueue(&mut db, 1, 1).await?;
    sqlx::raw_sql(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES (1,'claude-haiku-5-5','2',now());
         DELETE FROM jobs;
         UPDATE home_papers SET state='deleted' WHERE id=1",
    )
    .execute(&mut *db)
    .await?;
    assert_eq!(work(&records).await?, Duration::from_secs(5));
    sqlx::query("UPDATE home_papers SET state='active' WHERE id=1")
        .execute(&mut *db)
        .await?;
    crate::records::second::enqueue(&mut db, 1, 2).await?;
    let pending: Vec<i64> = sqlx::query_scalar("SELECT tagging_id FROM second_readings WHERE due_at IS NOT NULL")
        .fetch_all(&mut *db)
        .await?;
    assert_eq!(pending, vec![1]);
    assert_eq!(work(&records).await?, Duration::from_secs(1));
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 1);
    Ok(())
}

#[tokio::test]
async fn a_second_read_yields_to_imports_then_resumes_the_same_request_after_budget_exhaustion() -> Result<()> {
    let (mut records, _) = start().await;
    let pool = records.store.pool();
    seed(&records.store, "bill", &["Kite Shop", "Paid $4"]).await;
    let (_, token) = plan(&pool, HOME, false, None).await?;
    assert_eq!(plan(&pool, HOME, false, Some(&token)).await?.0, 1);
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 0);
    let calls = Arc::new(Mutex::new(Vec::new()));
    let seen = calls.clone();
    let mock = Router::new().route(
        "/second",
        post(move |Json(body): Json<Value>| async move {
            assert_eq!(body.as_object().unwrap().len(), 3);
            assert_eq!(body["home_currency"], "USD");
            assert_eq!(body["text"], "Kite Shop\nPaid $4");
            let mut sent = seen.lock().unwrap();
            sent.push(body["request_id"].clone());
            if sent.len() == 1 {
                return Err(StatusCode::PAYMENT_REQUIRED);
            }
            Ok(Json(json!({"amount":"USD4.00","date":null,"sender":"Kite Shop"})))
        }),
    );
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    Arc::get_mut(&mut records).unwrap().tagger = format!("http://{}", socket.local_addr()?);
    tokio::spawn(async move { axum::serve(socket, mock).await.unwrap() });
    assert_eq!(work(&records).await?, Duration::from_secs(5));
    assert!(calls.lock().unwrap().is_empty());
    sqlx::query("DELETE FROM jobs").execute(&pool).await?;
    assert_eq!(work(&records).await?, Duration::from_secs(1800));
    sqlx::query("UPDATE second_readings SET due_at=now()")
        .execute(&pool)
        .await?;
    work(&records).await?;
    work(&records).await?;
    let (id, total): (String, String) =
        sqlx::query_as("SELECT request_id,answer->>'amount' FROM second_readings WHERE due_at IS NULL")
            .fetch_one(&pool)
            .await?;
    assert_eq!(total, "USD4.00");
    assert_eq!(*calls.lock().unwrap(), [json!(id), json!(id)]);
    Ok(())
}
