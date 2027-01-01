use super::*;
use crate::records::second::import::process;

async fn line(pool: &PgPool, id: i64, tagging: i64, text: &str) -> Result<String> {
    let revision: String = sqlx::query_scalar("SELECT revision FROM home_papers WHERE id=$1")
        .bind(id)
        .fetch_one(pool)
        .await?;
    Ok(json!({
        "id":id, "tagging":tagging, "revision":revision, "sha256":files::sha256(text.as_bytes()),
        "policy":"sonnet-text-v2", "currency":"USD",
        "answer":{"amount":"USD4","date":"2024-02","sender":"  Café Kite  "}
    })
    .to_string())
}

#[tokio::test]
async fn import_checks_the_whole_input_before_writing_and_never_echoes_values() -> Result<()> {
    let (records, _) = start().await;
    let pool = records.store.pool();
    seed(&records.store, "bill", &["Café Kite", "Paid $4"]).await;
    let row = line(&pool, 1, 1, "Café Kite\nPaid $4").await?;
    let preview = process(&pool, HOME, "USD", &row, None).await?;
    assert_eq!(preview.ready, [1]);
    let mut array: Value = serde_json::from_str(&row)?;
    array["answer"] = json!([null, null, null]);
    for bad in [
        array.to_string(),
        row.replace("sonnet-text-v2", "sonnet-text-v1"),
        row.replace("\"USD\"", "\"CAD\""),
        row.replace("2024-02", "2024-02-31"),
        row.replace("\"amount\":", "\"other\":null,\"amount\":"),
        row.replace("\"amount\":", "\"amount\":null,\"amount\":"),
        row.replace("\"answer\":", "\"text\":\"private\",\"answer\":"),
        format!("{row}\n{row}"),
        format!("{row}\nprivate"),
    ] {
        let err = process(&pool, HOME, "USD", &bad, None).await.err().unwrap();
        assert!(!format!("{err:?}").contains("private"));
        assert!(!format!("{err:?}").contains("Kite"));
    }
    for changed in [
        row.replace("USD4", "USD3"),
        row.replace("USD4", "USD4.00"),
        row.replace("\"id\":1", "\"id\":2"),
    ] {
        assert!(
            process(&pool, HOME, "USD", &changed, Some(&preview.token))
                .await
                .is_err()
        );
    }
    assert!(
        process(&pool, "other", "USD", &row, Some(&preview.token))
            .await
            .is_err()
    );
    assert!(process(&pool, HOME, "CAD", &row, Some(&preview.token)).await.is_err());
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 1);
    let done = process(&pool, HOME, "USD", &row, Some(&preview.token)).await?;
    assert_eq!(done.ready, [1]);
    let again = process(&pool, HOME, "USD", &row, Some(&preview.token)).await?;
    assert_eq!(again.existing, [1]);
    let answer: Value = sqlx::query_scalar(
        "SELECT answer FROM second_readings WHERE filing_id=1 AND tagging_id=1 AND due_at IS NULL
         AND length(request_id)=36",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(
        answer,
        json!({"amount":"USD4.00","date":"2024-02","sender":"Café Kite",
                              "source":"claude-code","policy":"sonnet-text-v2"})
    );
    assert_eq!(plan(&pool, HOME, false, None).await?.0, 0);
    Ok(())
}

#[tokio::test]
async fn import_only_saves_rows_eligible_at_both_preview_and_apply() -> Result<()> {
    let (records, _) = start().await;
    let pool = records.store.pool();
    for i in 1..=10 {
        seed(&records.store, &format!("bill{i}"), &["Paid $4"]).await;
    }
    records.store.correct(8, HOME, "amount", None, None).await?;
    sqlx::raw_sql(
        "UPDATE home_papers SET state='deleted' WHERE id=9;
         INSERT INTO home_papers(home,name,media_type) VALUES('home','Split','application/pdf');
         INSERT INTO paper_pages VALUES(11,1,10,1);
         INSERT INTO taggings(filing_id,tagger,version,made_at) SELECT 11,tagger,version,now() FROM taggings WHERE id=10;
         INSERT INTO arranged_tagging(filing_id,line_tagging,tagger,finished_at)
         SELECT 11,id,tagger,now() FROM taggings WHERE id=11",
    ).execute(&pool).await?;
    let mut rows = Vec::new();
    for id in 1..=11 {
        rows.push(line(&pool, id, id, "Paid $4").await?);
    }
    let pair = rows[9..].join("\n");
    let pair_preview = process(&pool, HOME, "USD", &pair, None).await?;
    assert_eq!(pair_preview.ready, [10, 11]);
    let mut writing = pool.begin().await?;
    sqlx::raw_sql(
        "SELECT FROM arranged_tagging WHERE filing_id=11 FOR UPDATE;
         SELECT FROM home_papers WHERE id=10 FOR NO KEY UPDATE",
    )
    .execute(&mut *writing)
    .await?;
    let busy = tokio::time::timeout(
        Duration::from_secs(2),
        process(&pool, HOME, "USD", &pair, Some(&pair_preview.token)),
    )
    .await??;
    assert_eq!(busy.stale, [10, 11]);
    writing.rollback().await?;

    let input = rows.join("\n");
    let preview = process(&pool, HOME, "USD", &input, None).await?;
    assert_eq!(preview.stale, [9]);
    assert_eq!(preview.ready.len(), 10);
    records.store.correct(2, HOME, "amount", Some("USD5.00"), None).await?;
    sqlx::raw_sql(
        "INSERT INTO paper_rereads(filing_id,model,changes) VALUES(1,'sonnet','{}'), (3,'sonnet',NULL);
         UPDATE pages SET text='Different' WHERE reading_id=4;
         UPDATE home_papers SET revision=gen_random_uuid()::text WHERE id=5;
         INSERT INTO second_readings(filing_id,tagging_id,request_id,due_at) VALUES(6,6,'pending',now());
         UPDATE taggings SET retry=true WHERE id=7;
         UPDATE home_papers SET state='active' WHERE id=9",
    )
    .execute(&pool)
    .await?;
    let done = process(&pool, HOME, "USD", &input, Some(&preview.token)).await?;
    assert_eq!(done.ready, [3, 8, 10, 11]);
    assert_eq!(done.existing, [6]);
    assert_eq!(done.stale, [1, 2, 4, 5, 7, 9]);
    assert!(
        records.store.corrections(8, HOME).await?[&Field::Amount]
            .value
            .is_none()
    );
    let saved: (i64, i64) = sqlx::query_as(
        "SELECT count(DISTINCT request_id) FILTER (WHERE due_at IS NULL),
                count(*) FILTER (WHERE request_id='pending' AND due_at IS NOT NULL AND answer IS NULL)
         FROM second_readings",
    )
    .fetch_one(&pool)
    .await?;
    assert_eq!(saved, (4, 1));
    Ok(())
}
