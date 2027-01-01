use super::*;

async fn receipt(pool: &PgPool, text: &str, sender: &str, number: &str, total: &str) {
    let guesses = [
        ("kind", "Receipt"),
        ("sender", sender),
        ("number", number),
        ("date", "2026-02-14"),
        ("amount", total),
    ]
    .map(|(key, value)| {
        serde_json::from_value(json!({
            "field":key,"value":value,"state":"found","sure":1.0
        }))
        .unwrap()
    });
    seed(pool, text, &[page(1, text)], &guesses).await;
}

impl Hands {
    fn version(&self, scan: i64, body: Value) -> reqwest::RequestBuilder {
        self.client
            .post(format!("{}/papers/{scan}/versions", self.api))
            .json(&body)
    }

    async fn compare(&self, digital: &str) -> Value {
        response(self.version(1, json!({"action":"compare","digital":digital})), 200).await
    }

    fn join_copy(&self, comparison: &Value, anyway: bool) -> reqwest::RequestBuilder {
        self.version(
            1,
            json!({"action":"join","digital":comparison["digital"]["id"],"token":comparison["token"],"anyway":anyway}),
        )
    }
}

#[tokio::test]
async fn an_invoice_accepts_a_number_and_a_digital_copy() {
    let pool = database("invoice").await;
    receipt(&pool, "scan", "Maple", "old", "USD16.00").await;
    receipt(&pool, "email", "Maple", "AB25", "USD16.00").await;
    let h = hands(&pool).await;
    for (key, value) in [("kind", "Invoice"), ("number", "AB25")] {
        let paper = h.get("papers/1").await;
        let edit = json!({"revision":paper["revision"],"action":"correct","key":key,"value":value,"place":null});
        response(h.client.post(format!("{}/papers/1/changes", h.api)).json(&edit), 200).await;
    }
    let comparison = h.compare("2").await;
    assert_eq!(comparison["paper"]["kind"], "Bill");
    assert_eq!(comparison["differences"], json!([]));
}

#[tokio::test]
async fn three_decimal_payments_keep_their_smallest_unit() {
    let pool = database("dinars").await;
    receipt(&pool, "invoice", "Maple", "AB25", "USD16.00").await;
    let h = hands(&pool).await;
    for (value, expected) in [
        ("KWD12.345", "KWD12.345"),
        ("BHD10.000", "BHD10.000"),
        ("OMR-0.001", "OMR-0.001"),
    ] {
        let paper = h.get("papers/1").await;
        let edit = json!({"revision":paper["revision"],"action":"correct","key":"amount","value":value,"place":null});
        response(h.client.post(format!("{}/papers/1/changes", h.api)).json(&edit), 200).await;
        assert_eq!(h.get("papers/1").await["amount"], expected);
    }
}

#[tokio::test]
async fn file_in_does_not_ask_for_matches_across_the_library() {
    let pool = database("file_in_matches").await;
    for text in ["scan", "email"] {
        receipt(&pool, text, "Maple", "AB25", "USD16.00").await;
    }
    sqlx::raw_sql(
        "INSERT INTO uploads(home,job) VALUES('test','batch');
         INSERT INTO upload_parts(job,position,filing_id) VALUES('batch',1,2)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let home = home_of(&pool, "test");
    let job = axum::extract::Path("batch".to_owned());
    let mode = Some(axum::Extension(uploads::FileIn));
    let Json(result) = uploads::status(axum::extract::State(home), job, mode)
        .await
        .ok()
        .unwrap();
    assert_eq!(result["state"], "done");
    assert_eq!(result["papers"][0]["id"], "2");
    assert!(result["papers"][0].get("matches").is_none());
    let h = hands(&pool).await;
    assert_eq!(h.get("uploads/batch").await["papers"][0]["matches"], json!(["1"]));
}

#[tokio::test]
async fn one_purchase_two_originals_and_two_independent_histories() {
    let pool = database("versions").await;
    receipt(&pool, "violet carbon", "Polaris Goods", "Q-2024-009", "USD16.00").await;
    receipt(&pool, "amber attachment", "POLARIS  GOODS", "Q-2024-009", "USD16.00").await;
    receipt(&pool, "different shop", "Moon Cafe", "Q-2024-009", "USD16.00").await;
    let h = hands(&pool).await;
    sqlx::raw_sql(
        "INSERT INTO uploads(home,job) VALUES('test','batch');
        INSERT INTO upload_parts(job,position,filing_id) VALUES('batch',1,2)",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert_eq!(h.get("uploads/batch").await["papers"][0]["matches"], json!(["1"]));
    sqlx::raw_sql(
        "INSERT INTO uploads(home,job) VALUES('test','both');
        INSERT INTO upload_parts(job,position,filing_id) VALUES('both',1,1),('both',2,2)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let batch = h.get("uploads/both").await;
    assert!(
        batch["papers"]
            .as_array()
            .unwrap()
            .iter()
            .all(|card| card.get("matches").is_none())
    );
    assert_eq!(h.shown().await.len(), 3);
    h.describe("2", "Hiddenmarigold").await;
    assert_eq!(
        response(question(&h.api, "hiddenmarigold"), 200).await["found"][0]["id"],
        "2"
    );
    let comparison = h.compare("2").await;
    assert_eq!(comparison["differences"], json!([]));
    response(h.join_copy(&comparison, false), 204).await;
    assert_eq!(
        response(question(&h.api, "hiddenmarigold"), 200).await["found"],
        json!([])
    );
    response(h.join_copy(&comparison, true), 409).await;
    let pair = h.get("papers/1").await;
    assert_eq!(pair["digital"], "2");
    assert_eq!(h.get("uploads/batch").await["papers"][0]["id"], "1");
    let catalog = h.get("catalog").await;
    let cards = catalog["papers"].as_array().unwrap();
    assert_eq!(
        cards
            .iter()
            .map(|c| crate::wire::parse_money(c["amount"].as_str().unwrap()).unwrap().1)
            .sum::<i64>(),
        3200
    );
    for q in ["violet", "amber", "carbon attachment"] {
        let hits = response(question(&h.api, q), 200).await;
        assert_eq!(hits["found"].as_array().unwrap().len(), 1, "{hits}");
        assert_eq!(hits["found"][0]["id"], "1");
    }
    assert_eq!(
        response(question(&h.api, "Q-2024-009"), 200).await["found"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let stranger = serve(home_of(&pool, "another"), true).await;
    for path in ["papers/1", "papers/2", "papers/2/pages", "papers/2/original"] {
        response(h.client.get(format!("{stranger}/{path}")), 404).await;
    }
    response(
        h.client
            .post(format!("{stranger}/papers/1/versions"))
            .json(&json!({"action":"compare","digital":"2"})),
        404,
    )
    .await;
    response(h.version(2, json!({"action":"compare","digital":"3"})), 409).await;
    let deleted = h
        .arrange(json!({"action":"delete","paper":h.revision(&json!("1")).await}))
        .await;
    assert_eq!(h.shown().await, vec![json!("3")]);
    assert_eq!(h.get("deleted").await.as_array().unwrap().len(), 1);
    for path in ["papers/1", "papers/2", "papers/2/pages/1?size=full"] {
        response(h.client.get(format!("{}/{path}", h.api)), 404).await;
    }
    h.undo(&deleted, 204).await;
    h.arrange(json!({"action":"delete","paper":h.revision(&json!("1")).await}))
        .await;
    let trash = h.get("deleted").await;
    h.arrange(json!({"action":"restore","paper":{"id":"1","revision":trash[0]["revision"]}}))
        .await;
    assert_eq!(h.get("papers/1").await["digital"], "2");
    h.arrange(json!({"action":"delete","paper":h.revision(&json!("1")).await}))
        .await;
    arrange::bring_back(&mut pool.acquire().await.unwrap(), 2)
        .await
        .unwrap();
    assert_eq!(h.get("papers/1").await["digital"], "2");
    assert_eq!(h.shown().await.len(), 2);
    let revision = h.get("papers/1").await["revision"].clone();
    response(
        h.version(1, json!({"action":"remove","digital":"2","revision":revision})),
        204,
    )
    .await;
    assert_eq!(h.shown().await.len(), 3);
    assert_eq!(h.get("papers/1").await["sender"], "Polaris Goods");
    assert_eq!(h.get("papers/2").await["sender"], "POLARIS  GOODS");
    response(h.join_copy(&comparison, true), 409).await;
}

#[tokio::test]
async fn compare_again_at_write_even_with_two_uploads_or_an_override() {
    let pool = database("conflicts").await;
    for (text, number, total) in [
        ("counter", "B-042", "USD16.00"),
        ("first", "B-042", "USD18.00"),
        ("second", "B-043", "USD16.00"),
        ("third", "B-042", "CAD16.00"),
    ] {
        receipt(&pool, text, "Maple", number, total).await;
    }
    let h = hands(&pool).await;
    let a = h.compare("2").await;
    let b = h.compare("3").await;
    assert_eq!(a["differences"], json!(["amount"]));
    assert_eq!(b["differences"], json!(["number"]));
    assert_eq!(h.compare("4").await["differences"], json!(["currency"]));
    response(h.join_copy(&a, false), 409).await;
    response(h.join_copy(&b, false), 409).await;
    let correct =
        json!({"revision":a["paper"]["revision"],"action":"correct","key":"number","value":"B-044","place":null});
    response(h.client.post(format!("{}/papers/1/changes", h.api)).json(&correct), 200).await;
    response(h.join_copy(&a, true), 409).await;
    let (a, b) = tokio::join!(h.compare("2"), h.compare("3"));
    let (a, b) = tokio::join!(h.join_copy(&a, true).send(), h.join_copy(&b, true).send());
    let mut codes = [a.unwrap().status().as_u16(), b.unwrap().status().as_u16()];
    codes.sort();
    assert_eq!(codes, [204, 409]);
    let pair = h.get("papers/1").await;
    assert_eq!(pair["number"], "B-044");
    assert_eq!(response(question(&h.api, "B-044"), 200).await["found"][0]["id"], "1");
    let replace = pair["digital"].clone();
    let replacement = response(
        h.version(1, json!({"action":"compare","digital":"4","replace":replace})),
        200,
    )
    .await;
    let mut join = json!({"action":"join","digital":"4","replace":replace,"token":replacement["token"],"anyway":false});
    response(h.version(1, join.clone()), 409).await;
    join["anyway"] = json!(true);
    response(h.version(1, join), 204).await;
    assert_eq!(h.get("papers/1").await["digital"], "4");
    assert!(h.shown().await.contains(&replace));
}

#[tokio::test]
async fn a_scan_without_a_reading_needs_a_deliberate_override() {
    let pool = database("unreadable_copy").await;
    sqlx::raw_sql(
        "INSERT INTO papers(sha256) VALUES('unreadable');
        INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',1,'scan.pdf','application/pdf');
        INSERT INTO jobs(kind,key,tries,given_up,error) VALUES('paper','1',5,true,'locked')",
    )
    .execute(&pool)
    .await
    .unwrap();
    receipt(&pool, "email", "Elm", "M-3025", "USD42.00").await;
    let h = hands(&pool).await;
    let review = h.compare("2").await;
    assert_eq!(
        review["differences"],
        json!(["number", "sender", "date", "amount", "currency"])
    );
    response(h.join_copy(&review, false), 409).await;
    response(h.join_copy(&review, true), 204).await;
    assert_eq!(h.shown().await, vec![json!("1")]);
    assert_eq!(h.get("papers/1").await["amount"], "USD42.00");
    sqlx::query("UPDATE jobs SET tries=0,given_up=false,error=NULL")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(h.shown().await, vec![json!("1")]);
    assert_eq!(h.get("papers/1").await["amount"], "USD42.00");
}
