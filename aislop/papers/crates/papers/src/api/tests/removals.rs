use super::*;
use crate::retention::requested;

#[tokio::test]
async fn removals_take_only_the_shown_deleted_revisions_and_their_paired_versions() -> anyhow::Result<()> {
    let pool = database("removal_api").await;
    let screen = hands(&pool).await;
    sqlx::raw_sql(
        "INSERT INTO home_papers(home,name,media_type,state,deleted_title,deleted_on,deleted_at)
         SELECT CASE WHEN i=7 THEN 'foreign' ELSE 'test' END,'a','application/pdf','deleted','Test',current_date,now()
         FROM generate_series(1,8) i;
         INSERT INTO receipt_versions VALUES(1,2);
         UPDATE home_papers SET state='active' WHERE id IN (5,6);",
    )
    .execute(&pool)
    .await?;
    let snapshot = screen.get("deleted").await;
    let mut papers: Vec<_> = snapshot
        .as_array()
        .unwrap()
        .iter()
        .map(|p| json!({"id":p["id"],"revision":p["revision"]}))
        .collect();
    assert_eq!(papers.len(), 4);
    let hidden: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',id::text,'revision',revision) FROM home_papers WHERE id IN (2,5,7)",
    )
    .fetch_all(&pool)
    .await?;
    papers.extend(hidden);
    response(
        screen
            .client
            .post(format!("{}/removals", screen.api))
            .json(&json!({"papers":[papers[0],papers[0]]})),
        400,
    )
    .await;
    sqlx::raw_sql(
        "UPDATE home_papers SET state='active',revision=gen_random_uuid()::text WHERE id=3;
         UPDATE home_papers SET state='deleted',revision=gen_random_uuid()::text WHERE id=6;
         INSERT INTO jobs(kind,key) VALUES('paper','9');",
    )
    .execute(&pool)
    .await?;
    let send = || {
        screen
            .client
            .post(format!("{}/removals", screen.api))
            .json(&json!({"papers":papers}))
    };
    let work = response(send(), 200).await;
    assert_eq!(work, json!({"pending":3,"failed":[],"files":0,"fileError":false}));
    assert_eq!(response(send(), 200).await, work);
    contract("removals.ts", &[("Removals", &work)]);
    sqlx::raw_sql(
        "UPDATE home_papers SET state='active',revision=gen_random_uuid()::text WHERE id=4;
         UPDATE home_papers SET state='deleted',revision=gen_random_uuid()::text WHERE id=4;",
    )
    .execute(&pool)
    .await?;
    assert_eq!(screen.get("removals").await["pending"], 2);
    while requested::step(&pool, "test").await? {}
    assert_eq!(screen.get("removals").await["pending"], 0);
    let removed: Vec<i64> = sqlx::query_scalar("SELECT filing_id FROM purged_papers ORDER BY filing_id")
        .fetch_all(&pool)
        .await?;
    assert_eq!(removed, [1, 2, 8]);
    assert_eq!(response(send(), 200).await["pending"], 0);
    Ok(())
}
