use super::*;

async fn paper(name: &str, guesses: Value) -> (PgPool, Hands) {
    let pool = database(name).await;
    let guesses: Vec<_> = serde_json::from_value(guesses).unwrap();
    seed(&pool, name, &[page(1, "Juniper Workshop")], &guesses).await;
    let hands = hands(&pool).await;
    (pool, hands)
}

async fn answer(pool: &PgPool, second: Value) {
    sqlx::query(
        "INSERT INTO second_readings(filing_id,tagging_id,request_id,answer) VALUES(1,1,gen_random_uuid()::text,$1)",
    )
    .bind(second)
    .execute(pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn agreement_settles_only_the_fields_read_twice() {
    let (pool, hands) = paper(
        "second_agrees",
        json!([
            {"field":"amount","state":"found","value":"JPY500.00","sure":0.5},
            {"field":"date","state":"found","value":"2025-04","sure":0.5},
            {"field":"sender","state":"found","value":"Élan, Co.","sure":0.5},
            {"field":"due","state":"missing","sure":0.5}
        ]),
    )
    .await;
    let before = hands.get("papers/1").await;
    assert_eq!(before["unsure"], json!(["amount", "date", "due", "sender"]));
    answer(&pool, json!({"amount":"JPY500","date":"2025-04","sender":"ÉLAN CO"})).await;
    let after = hands.get("papers/1").await;
    assert_eq!(after["unsure"], json!(["due"]));
    for key in ["amount", "date", "sender"] {
        assert_eq!(after[key], before[key]);
        assert_eq!(after["fields"][key]["unsure"], false);
        assert_eq!(after["fields"][key]["choices"], json!([]));
    }
    assert_eq!(hands.get("catalog").await["queue"], json!([{"id":"1","key":"due"}]));
    sqlx::raw_sql(
        "INSERT INTO guesses VALUES(1,'kind','found','Receipt',1,NULL);
         INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'JPY',500,-200,'[]',false);
         INSERT INTO lines(paper_id,place,amount_place)
         SELECT 1,p,p FROM (VALUES ('{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p);
         INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
         SELECT 1,1,id,'item','Ribbon',300,place,amount_place FROM lines",
    )
    .execute(&pool)
    .await
    .unwrap();
    let short = hands.get("papers/1").await;
    assert_eq!(short["unsure"], json!(["due", "amount"]));
    assert_eq!(short["fields"]["amount"]["unsure"], true);
    assert_eq!(short["lines"][0]["amount"]["unsure"], true);
}

#[tokio::test]
async fn a_disagreement_offers_choices_but_a_person_has_the_last_word() {
    let (pool, hands) = paper(
        "second_disagrees",
        json!([
            {"field":"amount","state":"found","value":"USD12.00","sure":0.9},
            {"field":"date","state":"found","value":"2025-04-02","sure":0.9},
            {"field":"sender","state":"found","value":"Juniper","sure":0.9}
        ]),
    )
    .await;
    answer(&pool, json!({"amount":"EUR12.00","date":"2025-04","sender":"Cedar"})).await;
    let paper = hands.get("papers/1").await;
    assert_eq!(paper["unsure"], json!(["amount", "date"]));
    assert_eq!(paper["amount"], "USD12.00");
    assert_eq!(paper["date"], "2025-04-02");
    assert_eq!(paper["sender"], "Juniper");
    assert_eq!(
        paper["fields"]["amount"]["choices"],
        json!([{"value":"EUR12.00","place":null}])
    );
    assert_eq!(
        paper["fields"]["date"]["choices"],
        json!([{"value":"2025-04","place":null}])
    );
    assert_eq!(paper["fields"]["sender"]["choices"], json!([]));
    let edit = json!({"action":"correct","key":"amount","value":"USD15.00","place":null,"revision":paper["revision"]});
    let event = response(
        hands.client.post(format!("{}/papers/1/changes", hands.api)).json(&edit),
        200,
    )
    .await;
    let corrected = hands.get("papers/1").await;
    assert_eq!(corrected["amount"], "USD15.00");
    assert_eq!(corrected["unsure"], json!(["date"]));
    assert_eq!(
        corrected["fields"]["amount"]["choices"],
        json!([{"value":"USD12.00","place":null}])
    );
    hands.undo(&event, 204).await;
    assert_eq!(hands.get("papers/1").await["fields"], paper["fields"]);
    sqlx::raw_sql(
        "INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'test','2',clock_timestamp());
         INSERT INTO guesses SELECT 2,field,state,value,sure,place FROM guesses WHERE tagging_id=1",
    )
    .execute(&pool)
    .await
    .unwrap();
    let newer = hands.get("papers/1").await;
    assert_eq!(newer["unsure"], json!([]));
    assert_eq!(newer["fields"]["amount"]["choices"], json!([]));
}

#[tokio::test]
async fn a_letter_can_have_a_total_and_date_to_ask_about_without_first_guesses() {
    let (pool, hands) = paper(
        "second_letter",
        json!([
            {"field":"kind","state":"found","value":"Letter","sure":1.0}
        ]),
    )
    .await;
    answer(
        &pool,
        json!({"amount":"USD16.50","date":"2025-04-03","sender":"Juniper"}),
    )
    .await;
    let paper = hands.get("papers/1").await;
    assert_eq!(paper["kind"], "Letter");
    assert!(paper.get("amount").is_none() && paper["date"].is_null());
    assert_eq!(paper["unsure"], json!(["amount", "date"]));
    for (key, value) in [("amount", "USD16.50"), ("date", "2025-04-03")] {
        assert_eq!(paper["fields"][key]["state"], "missing");
        assert_eq!(paper["fields"][key]["choices"], json!([{"value":value,"place":null}]));
    }
    let catalog = hands.get("catalog").await;
    assert_eq!(catalog["papers"][0]["unsure"], paper["unsure"]);
    assert_eq!(
        catalog["queue"],
        json!([{"id":"1","key":"amount"},{"id":"1","key":"date"}])
    );
    let edit = json!({"action":"correct","key":"date","value":null,"place":null,"revision":paper["revision"]});
    response(
        hands.client.post(format!("{}/papers/1/changes", hands.api)).json(&edit),
        200,
    )
    .await;
    let corrected = hands.get("papers/1").await;
    assert_eq!(corrected["unsure"], json!(["amount"]));
    assert_eq!(corrected["fields"]["date"]["choices"], json!([]));
}

#[tokio::test]
async fn null_can_disagree_but_cannot_confirm_a_missing_value() {
    let (pool, hands) = paper(
        "second_null",
        json!([
            {"field":"amount","state":"found","value":"USD12.00","sure":0.9},
            {"field":"date","state":"missing","sure":0.5},
            {"field":"sender","state":"found","value":"Juniper","sure":0.5}
        ]),
    )
    .await;
    answer(&pool, json!({"amount":null,"date":null,"sender":"Cedar"})).await;
    let paper = hands.get("papers/1").await;
    assert_eq!(paper["unsure"], json!(["amount", "date", "sender"]));
    assert_eq!(paper["amount"], "USD12.00");
    assert_eq!(paper["fields"]["amount"]["choices"], json!([]));
    assert_eq!(paper["fields"]["date"]["choices"], json!([]));
    assert_eq!(
        paper["fields"]["sender"]["choices"],
        json!([{"value":"Cedar","place":null}])
    );
    sqlx::query("UPDATE second_readings SET answer=NULL")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(hands.get("papers/1").await["unsure"], json!(["date", "sender"]));
}

#[tokio::test]
async fn a_split_needs_the_finished_automatic_tagging_even_when_reparse_keeps_the_lines() {
    let pool = database("second_split").await;
    let hands = hands(&pool).await;
    seed(&pool, "stack", &[page(1, "First"), page(2, "Second")], &[]).await;
    hands
        .arrange(json!({"action":"split","paper":hands.revision(&json!("1")).await,"starts":[2],"keep":1}))
        .await;
    sqlx::raw_sql(
        "DELETE FROM arranged_guesses WHERE filing_id=2;
         INSERT INTO arranged_guesses(filing_id,field,state,value,sure) VALUES(2,'amount','found','USD25.00',1);
         INSERT INTO second_readings(filing_id,tagging_id,request_id,answer)
         SELECT filing_id,line_tagging,gen_random_uuid()::text,'{\"amount\":\"USD35.00\",\"date\":null,\"sender\":null}'
         FROM arranged_tagging WHERE filing_id=2",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE arranged_tagging SET tagger=$1 WHERE filing_id=2")
        .bind(claude_budget::MODEL)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(hands.get("papers/2").await["unsure"], json!([]));
    sqlx::query("UPDATE arranged_tagging SET finished_at=now() WHERE filing_id=2")
        .execute(&pool)
        .await
        .unwrap();
    let automatic = hands.get("papers/2").await;
    assert_eq!(automatic["unsure"], json!(["amount"]));
    assert_eq!(automatic["fields"]["amount"]["choices"][0]["value"], "USD35.00");
    sqlx::query("UPDATE arranged_tagging SET tagger=$1 WHERE filing_id=2")
        .bind(claude_budget::SONNET)
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(hands.get("papers/2").await["unsure"], json!([]));
}
