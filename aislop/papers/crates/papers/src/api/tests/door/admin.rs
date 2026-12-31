use super::*;

async fn admins(name: &str) -> Papers {
    Papers::with_admins(
        name,
        Arc::new(Local::default()),
        Some(" DEMO@example.com, other@example.com"),
    )
    .await
}

#[tokio::test]
async fn no_admin_list_means_no_admin_routes() {
    let visitor = Papers::new("admin_closed").await.start();
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| visitor.ask(method, path).header("cookie", &session);
    assert_eq!(response(ask(Method::GET, "/api/v1/catalog"), 200).await["admin"], false);
    for method in [Method::GET, Method::POST, Method::OPTIONS] {
        for (path, unknown) in [
            ("/admin", "/elsewhere"),
            ("/api/v1/admin", "/api/v1/elsewhere"),
            ("/api/v1/admin/action", "/api/v1/elsewhere"),
        ] {
            let absent = ask(method.clone(), unknown).send().await.unwrap();
            let denied = ask(method.clone(), path).send().await.unwrap();
            assert_eq!(denied.status(), StatusCode::NOT_FOUND, "{method} {path}");
            assert_eq!(denied.headers().get("allow"), absent.headers().get("allow"));
            assert_eq!(denied.bytes().await.unwrap(), absent.bytes().await.unwrap());
        }
    }
}

#[tokio::test]
async fn no_header_tells_that_there_is_an_admin_page() {
    let visitor = Papers::new("admin_headers").await.start();
    let session = visitor.sign_in().await;
    for method in ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "QUERY"] {
        for (path, unknown) in [
            ("/admin", "/elsewhere"),
            ("/api/v1/admin", "/api/v1/elsewhere"),
            ("/api/v1/admin/action", "/api/v1/elsewhere"),
        ] {
            let ask = async |path| {
                let request = visitor.ask(method.parse().unwrap(), path).header("cookie", &session);
                let answer = request.send().await.unwrap();
                let mut headers = answer.headers().clone();
                headers.remove("date");
                (answer.status(), headers, answer.bytes().await.unwrap())
            };
            let denied = ask(path).await;
            assert_eq!(denied.0, StatusCode::NOT_FOUND);
            assert_eq!(denied, ask(unknown).await, "{method} {path}");
        }
    }
}

#[tokio::test]
async fn pages_that_were_given_up_can_be_retried_while_the_tagging_waits() {
    let papers = admins("admin_retry").await;
    let pool = papers.pool.clone();
    seed(&pool, "one", &[page(1, "The first pages")], &[]).await;
    sqlx::raw_sql(
        "INSERT INTO jobs(kind,key,tries,given_up,error) VALUES('long','1',5,true,'failed');
         INSERT INTO jobs(kind,key,due_at) VALUES('paper','1',now()+interval '1 hour');",
    )
    .execute(&pool)
    .await
    .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let panel = visitor.ask(Method::GET, "/api/v1/admin").header("cookie", &session);
    assert_eq!(response(panel, 200).await["failed"][0]["retrying"], false);
    let retry = |expected: Value| {
        visitor
            .ask(Method::POST, "/api/v1/admin/action")
            .header("cookie", &session)
            .json(&json!({"action":"retry","id":"1","expected":expected}))
    };
    assert_eq!(response(retry(Value::Null), 200).await["count"], 1);
    assert_eq!(response(retry(json!(1)), 200).await["count"], 1);
    response(retry(json!(1)), 409).await;
    let jobs: Vec<(String, bool, bool)> =
        sqlx::query_as("SELECT kind,given_up,due_at>now()+interval '30 minutes' FROM jobs ORDER BY kind")
            .fetch_all(&pool)
            .await
            .unwrap();
    assert_eq!(jobs, [("long".into(), false, false), ("paper".into(), false, true)]);
}

#[tokio::test]
async fn admin_shows_stuck_photos_without_filenames_and_can_retry_a_failed_assembly_in_this_home() {
    let papers = admins("admin_photos").await;
    let pool = papers.pool.clone();
    sqlx::raw_sql(
        "INSERT INTO uploads(job,home) VALUES('legacy','test'),('failed','test'),('private','other'),('old','test');
         INSERT INTO upload_photos SELECT job,n,'hash','private name','image/png',4 FROM uploads,generate_series(1,2) n;
         INSERT INTO jobs(kind,key,tries,given_up,error,added_at) VALUES
         ('letter','legacy',0,false,'private error',now()-interval '1 day'),
         ('letter','old',0,false,NULL,now()-interval '3 hours'),
         ('join','failed',5,true,'private error',now()),('join','private',5,true,'private error',now());",
    )
    .execute(&pool)
    .await
    .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| visitor.ask(method, path).header("cookie", &session);
    let dashboard = || ask(Method::GET, "/api/v1/admin");
    let panel = response(dashboard(), 200).await;
    assert!(!panel.to_string().contains("private"));
    assert_eq!(panel["failed"][0]["photos"], 2);
    assert_eq!(panel["failed"][0]["id"], "legacy");
    assert_eq!(panel["failed"][0]["retrying"], true);
    assert_eq!(panel["failed"][0]["state"], "retrying");
    assert_eq!(panel["failed"][1]["id"], "old");
    assert_eq!(panel["failed"][1]["state"], "waiting");
    assert_eq!(panel["failed"][2]["id"], "failed");
    assert_eq!(panel["failed"][2]["state"], "failed");
    let retry = |id: &str, expected: Value| {
        ask(Method::POST, "/api/v1/admin/action").json(&json!({"action":"retryPhotos","id":id,"expected":expected}))
    };
    for id in ["legacy", "private"] {
        response(retry(id, Value::Null), 404).await;
    }
    assert_eq!(response(retry("failed", Value::Null), 200).await["count"], 1);
    response(retry("failed", json!(2)), 409).await;
    response(retry("failed", json!(1)), 200).await;
    response(retry("failed", json!(1)), 409).await;
    assert_eq!(response(dashboard(), 200).await["failed"][2]["state"], "waiting");
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM upload_photos")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 8);
}

#[tokio::test]
async fn admin_only_sees_counts_across_homes_and_writes_with_a_current_session_from_here() {
    let papers = admins("admin_access").await;
    let pool = papers.pool.clone();
    seed(&pool, "one", &[page(1, "private words")], &[]).await;
    seed(&pool, "two", &[page(1, "private foreign words")], &[]).await;
    sqlx::raw_sql(
        "UPDATE home_papers SET home='other',name='private file',description='private description' WHERE id=2;
         INSERT INTO guesses VALUES(2,'sender','found','private sender',0.1,NULL),(2,'title','found','private title',1,NULL),
            (2,'kind','found','Bill',1,NULL),(2,'date','found','2025-03-27',1,NULL);
         INSERT INTO corrections(home,paper_id,field,value) VALUES('other',2,'title','private title');
         INSERT INTO jobs(kind,key,given_up,error) VALUES('paper','2',true,'private job'),('long','1',true,'private problem');
         INSERT INTO jobs(kind,key) VALUES('paper','123');
         INSERT INTO claude_budget VALUES(date_trunc('month',now() AT TIME ZONE 'UTC')::date,800000000);
         INSERT INTO claude_daily(day,purpose,spent,held,refused) VALUES((now() AT TIME ZONE 'UTC')::date,'search',250000000,100000000,2);"
    ).execute(&pool).await.unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in_to("/admin").await;
    let second = visitor.sign_in().await;
    let ask = |method, path: &str| visitor.ask(method, path).header("cookie", &session);
    let page = ask(Method::GET, "/admin").send().await.unwrap();
    assert_eq!(page.headers()["cache-control"], "private, no-store");
    assert_eq!(page.text().await.unwrap(), "private page");
    let catalog = response(ask(Method::GET, "/api/v1/catalog"), 200).await;
    assert_eq!(catalog["admin"], true);
    assert_eq!(catalog["profile"], "1");
    let panel = response(ask(Method::GET, "/api/v1/admin"), 200).await;
    assert!(!panel.to_string().contains("private"));
    assert_eq!(panel["papers"]["count"], 2);
    assert_eq!(panel["papers"]["year"]["2025"], 1);
    assert_eq!(panel["papers"]["kind"]["Bill"], 1);
    assert_eq!(panel["papers"]["questions"]["sender"], 1);
    assert_eq!(panel["papers"]["accuracy"][0]["right"], 1);
    assert_eq!(panel["queue"]["givenUp"], 2);
    assert_eq!(panel["queue"]["waiting"], 1);
    assert_eq!(
        panel["failed"],
        json!([{"id":"1","stage":"Reading pages","retrying":false}])
    );
    assert_eq!(panel["budget"]["used"], 0.8);
    assert_eq!(panel["budget"]["days"][0]["search"], 0.25);
    assert_eq!(panel["budget"]["held"], 0.1);
    assert_eq!(panel["budget"]["refused"], 2);
    let sessions = panel["people"][0]["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 2);
    let id = &sessions.iter().find(|s| s["current"] == false).unwrap()["id"];
    let end = || ask(Method::POST, "/api/v1/admin/action").json(&json!({"action":"session","id":id}));
    response(end().header("sec-fetch-site", "cross-site"), 403).await;
    response(
        visitor
            .client
            .post(format!("{}/api/v1/admin/action", visitor.origin))
            .header("cookie", &session)
            .header("origin", "https://another.example.com")
            .json(&json!({"action":"session","id":id})),
        403,
    )
    .await;
    for id in ["2", "9999"] {
        for action in ["retry", "read", "tag"] {
            response(
                ask(Method::POST, "/api/v1/admin/action").json(&json!({"action":action,"id":id,"expected":1})),
                404,
            )
            .await;
        }
    }
    assert_eq!(response(end(), 200).await["count"], 1);
    response(visitor.ask(Method::GET, "/api/v1/admin").header("cookie", &second), 401).await;
    assert_eq!(response(end(), 200).await["count"], 0);
}

#[tokio::test]
#[ignore = "Times the admin HTTP request against a disposable PostgreSQL"]
async fn admin_with_five_thousand_papers() {
    let papers = admins("admin_measure").await;
    sqlx::raw_sql(
        "INSERT INTO papers(sha256,bytes) SELECT i::text,123456 FROM generate_series(1,5000) i;
         INSERT INTO home_papers(home,paper_id,name,media_type,origin) SELECT 'test',id,'copy.pdf','application/pdf','Screen' FROM papers ORDER BY id;
         INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) SELECT id,'reader','1',1,now(),now() FROM papers ORDER BY id;
         INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'An invented paper','{}' FROM readings;
         INSERT INTO taggings(reading_id,tagger,version,made_at) SELECT id,'tagger','1',now() FROM readings;
         INSERT INTO guesses SELECT id,field,'found',CASE field WHEN 'kind' THEN 'Letter' WHEN 'date' THEN '2025-05-06' ELSE 'Invented' END,0.2,NULL
             FROM taggings CROSS JOIN unnest(ARRAY['title','sender','kind','date','summary','amount']) field;
         INSERT INTO corrections(paper_id,home,field,value) SELECT id,'test','sender','Invented' FROM papers WHERE id%5=0;
         ANALYZE papers,home_papers,paper_pages,readings,pages,taggings,guesses,corrections;"
    ).execute(&papers.pool).await.unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    for _ in 0..5 {
        let start = Instant::now();
        let panel = response(
            visitor.ask(Method::GET, "/api/v1/admin").header("cookie", &session),
            200,
        )
        .await;
        eprintln!("5,000 papers: {:?}", start.elapsed());
        assert_eq!(panel["papers"]["count"], 5000);
        assert_eq!(panel["papers"]["questions"]["sender"], 4000);
        assert_eq!(panel["papers"]["bytes"], 617280000);
        assert!(start.elapsed().as_secs_f64() < 1.);
    }
}
