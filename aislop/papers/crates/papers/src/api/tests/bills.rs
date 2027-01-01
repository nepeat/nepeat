use super::*;

#[test]
fn changing_the_currency_preserves_the_exact_line_price_or_asks() {
    use crate::api::bills::in_currency;
    for (code, price, expected) in [
        ("USD", "KWD12.340", Some("USD12.34")),
        ("KWD", "USD12.34", Some("KWD12.340")),
        ("BHD", "KWD12.345", Some("BHD12.345")),
        ("USD", "KWD12.345", None),
        ("JPY", "KWD12.000", Some("JPY12")),
    ] {
        assert_eq!(in_currency(code, price).as_deref(), expected);
    }
}

#[tokio::test]
async fn each_part_of_a_stack_has_its_own_bill() {
    let pool = database("stack_bills").await;
    let hands = hands(&pool).await;
    let vet = "Mossfoot Veterinary\nINVOICE\nYearly wellness exam $58.00\nRabies vaccine $24.00\nFVRCP booster $12.00\nTotal $94.00";
    let phone = "Skylark Mobile\nYour bill\nSky 20 GB $40.00\nRoaming $10.00\nTaxes and fees $5.00\nTotal $55.00";
    let pages = [phone, vet, "A", "B", "C", phone];
    let pages: Vec<_> = (1..).zip(pages).map(|(n, text)| page(n, text)).collect();
    seed(&pool, "stack", &pages, &[]).await;
    let split = hands
        .arrange(json!({
            "action":"split","paper":hands.revision(&json!("1")).await,"starts":[2,3,6],"keep":1
        }))
        .await;
    let [first, second, letters, last] = [0, 1, 2, 3].map(|i| split["papers"][i]["id"].clone());
    let get = async |id: &Value| hands.get(&format!("papers/{}", id.as_str().unwrap())).await;
    for (id, total) in [(&first, "USD55.00"), (&second, "USD94.00"), (&last, "USD55.00")] {
        let paper = get(id).await;
        assert_eq!(paper["amount"], total);
        let lines = paper["lines"].as_array().expect("the part has its own lines");
        assert_eq!(lines.len(), 3);
        assert!(
            lines
                .iter()
                .all(|l| l["amount"]["place"]["page"] == 1 && l["amount"]["unsure"] == false)
        );
    }
    assert!(get(&letters).await.get("lines").is_none());
    let phone = get(&last).await;
    let key = &phone["lines"][1]["key"];
    assert_ne!(key, &get(&first).await["lines"][1]["key"]);
    let edit = json!({"action":"correct","key":key,"revision":phone["revision"],
        "value":"USD9.00","place":phone["lines"][1]["amount"]["place"]});
    let url = format!("{}/papers/{}/changes", hands.api, last.as_str().unwrap());
    response(hands.client.post(url).json(&edit), 200).await;
    seed(&pool, "cover", &[page(1, "Cover")], &[]).await;
    let join = hands
        .arrange(json!({
            "action":"join","papers":[hands.revision(&last).await,hands.revision(&json!("6")).await],
            "order":[{"id":"6","page":1},{"id":last,"page":1}]
        }))
        .await;
    let joined = get(&join["papers"][0]["id"]).await;
    assert_eq!(joined["lines"].as_array().unwrap().len(), 3);
    assert_eq!(&joined["lines"][1]["key"], key);
    assert_eq!(joined["lines"][1]["amount"]["place"]["page"], 2);
    assert_eq!(joined["lines"][1]["amount"]["value"], "USD9.00");
    assert_eq!(joined["lines"][0]["amount"]["unsure"], true);
    hands.undo(&join, 204).await;
    assert_eq!(get(&last).await["lines"][1]["amount"]["value"], "USD9.00");
    assert_eq!(get(&first).await["lines"][1]["amount"]["value"], "USD10.00");
}

#[tokio::test]
async fn pages_that_the_tagger_does_not_see_keep_their_lines() {
    let pool = database("long_bills").await;
    let hands = hands(&pool).await;
    let vet = |total| {
        format!("Mossfoot Veterinary\nINVOICE\nYearly wellness exam $58.00\nRabies vaccine $24.00\nTotal {total}")
    };
    for (first, second, lines) in [("one", "two", 3), ("three", "four", 2)] {
        // The lines come to the second total without the one of the other file.
        let total = if lines == 3 { "$94.00" } else { "$82.00" };
        let front: Vec<_> = (1..=4)
            .map(|n| page(n, if n == 1 { vet(total) } else { "Terms".into() }.as_str()))
            .collect();
        let front = seed(&pool, first, &front, &[]).await;
        let back = seed(&pool, second, &[page(1, "Terms"), page(2, "FVRCP booster $12.00")], &[]).await;
        sqlx::raw_sql(
            "INSERT INTO bills(tagging_id,currency,unread,sure) SELECT max(id),'USD','[]',false FROM taggings;
             INSERT INTO lines(paper_id,place,amount_place) SELECT max(id),p,p FROM papers,
                 (VALUES ('{\"page\":2,\"quad\":[[0,0],[1,0],[1,0.01],[0,0.01]]}'::jsonb)) boxes(p) GROUP BY p;
             INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
             SELECT (SELECT max(tagging_id) FROM bills),1,id,'item','FVRCP booster',1200,place,amount_place
             FROM lines ORDER BY id DESC LIMIT 1",
        )
        .execute(&pool)
        .await
        .unwrap();
        let ids: Vec<String> =
            sqlx::query_scalar("SELECT id::text FROM home_papers WHERE paper_id IN ($1,$2) ORDER BY id")
                .bind(front)
                .bind(back)
                .fetch_all(&pool)
                .await
                .unwrap();
        let (front, back) = (json!(ids[0]), json!(ids[1]));
        let order: Vec<_> = (1..=4).map(|n| json!({"id":front,"page":n})).collect();
        let order = [order, vec![json!({"id":back,"page":1}), json!({"id":back,"page":2})]].concat();
        let joined = hands
            .arrange(json!({"action":"join","papers":[hands.revision(&front).await,hands.revision(&back).await],"order":order}))
            .await;
        let id = joined["papers"][0]["id"].as_str().unwrap();
        let paper = hands.get(&format!("papers/{id}")).await;
        assert_eq!(paper["amount"], total.replace('$', "USD"));
        assert_eq!(paper["lines"].as_array().unwrap().len(), lines, "{paper}");
        if lines == 3 {
            assert_eq!(paper["lines"][2]["amount"]["place"]["page"], 6);
        }
        hands.undo(&joined, 204).await;
    }
}

#[tokio::test]
async fn a_stack_can_be_split_while_the_same_file_comes_again() {
    let pool = database("split_and_upload").await;
    let hands = hands(&pool).await;
    let bill = "Skylark Mobile\nYour bill\nSky 20 GB $40.00\nRoaming $10.00\nTotal $50.00";
    seed(&pool, "stack", &[page(1, bill), page(2, bill)], &[]).await;
    let paper = hands.revision(&json!("1")).await;
    let mut upload = pool.begin().await.unwrap();
    sqlx::query("INSERT INTO papers(sha256) VALUES('stack') ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256")
        .execute(&mut *upload)
        .await
        .unwrap();
    let split = hands.arrange(json!({"action":"split","paper":paper,"starts":[2],"keep":1}));
    let upload = async {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        sqlx::query(
            "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('test',1,'again.pdf','application/pdf')
             ON CONFLICT(home,paper_id) DO UPDATE SET home=excluded.home",
        )
        .execute(&mut *upload)
        .await
        .unwrap();
        upload.commit().await.unwrap();
    };
    let (split, ()) = tokio::join!(split, upload);
    assert_eq!(split["papers"].as_array().unwrap().len(), 2);
}

async fn fixture(name: &str) -> (Home, String) {
    let pool = database(name).await;
    let guesses = serde_json::from_value::<Vec<_>>(json!([
        {"field":"amount","state":"found","value":"USD461.63","sure":0.95}
    ]))
    .unwrap();
    seed(&pool, "hotel", &[page(1, "Hotel"), page(2, "Guest folio")], &guesses).await;
    sqlx::raw_sql(
        "INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'USD',46163,0,'[]',true);
         INSERT INTO lines(paper_id,place,amount_place)
         SELECT 1,p,p FROM (VALUES
           ('{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb),
           ('{\"page\":2,\"quad\":[[0,0.1],[1,0.1],[1,0.2],[0,0.2]]}'::jsonb),
           ('{\"page\":2,\"quad\":[[0,0.3],[1,0.3],[1,0.4],[0,0.4]]}'::jsonb)
         ) AS boxes(p);
         INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,quantity,unit_price,amount,place,amount_place)
         SELECT 1,id::integer,id,kind,name,quantity,unit,amount,place,amount_place FROM lines
         JOIN (VALUES (1,'item','MÜLLER Towels','2 x 230',23000,46000),
                      (2,'discount','Guest discount',NULL,NULL,-1500),
                      (3,'tax','宿泊税',NULL,NULL,1663)) rows(id,kind,name,quantity,unit,amount) USING(id)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let home = Home {
        name: "test".into(),
        pool,
        zone: "UTC".into(),
        local: true,
        tagger: None,
        inventory: None,
        files: Arc::new(Local::default()),
    };
    let api = serve(home.clone(), true).await;
    (home, api)
}

#[tokio::test]
async fn extended_amounts_and_adjustments_follow_the_effective_total() {
    let (home, api) = fixture("bill_sums").await;
    let client = Client::new();
    let paper = || response(client.get(format!("{api}/papers/1")), 200);
    let before = paper().await;
    let lines = before["lines"].as_array().expect("the bill has a breakdown");
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0]["amount"]["value"], "USD460.00");
    assert_eq!(lines[0]["quantity"], "2 x 230");
    assert_eq!(lines[1]["kind"], "discount");
    assert_eq!(lines[1]["amount"]["value"], "USD-15.00");
    assert_eq!(lines[2]["kind"], "tax");
    assert_eq!(lines[2]["amount"]["place"]["page"], 2);
    assert_eq!(before["unsure"], json!([]));
    let total =
        json!({"action":"correct","key":"amount","revision":before["revision"],"value":"USD460.00","place":null});
    let correction = response(client.post(format!("{api}/papers/1/changes")).json(&total), 200).await;
    let off = paper().await;
    assert_eq!(off["amount"], "USD460.00");
    assert_eq!(off["fields"]["amount"]["unsure"], false);
    // Nobody can tell which line is wrong, so none is asked for. All of them have the mark when the bill is open.
    assert_eq!(off["unsure"], json!([]));
    assert!(
        off["lines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|line| line["amount"]["unsure"] == true)
    );
    let catalog = response(client.get(format!("{api}/catalog")), 200).await;
    assert_eq!(catalog["papers"][0]["unsure"], off["unsure"]);
    assert_eq!(catalog["queue"], json!([]));
    assert!(catalog["papers"][0].get("lines").is_none());
    response(
        client.post(format!("{api}/undo/{}", correction["undo"].as_str().unwrap())),
        204,
    )
    .await;
    assert_eq!(paper().await["lines"], before["lines"]);
    let original = paper().await;
    let line =
        json!({"action":"correct","key":"line:1","revision":original["revision"],"value":"USD458.37","place":null});
    response(client.post(format!("{api}/papers/1/changes")).json(&line), 200).await;
    let corrected = paper().await;
    let marks = |paper: &Value| {
        let lines = paper["lines"].as_array().unwrap().iter();
        lines
            .map(|line| line["amount"]["unsure"].as_bool().unwrap())
            .collect::<Vec<_>>()
    };
    assert_eq!(marks(&corrected), [false, true, true]);
    let total =
        json!({"action":"correct","key":"amount","revision":corrected["revision"],"value":"USD460.00","place":null});
    response(client.post(format!("{api}/papers/1/changes")).json(&total), 200).await;
    assert_eq!(marks(&paper().await), [false; 3]);
    sqlx::query("UPDATE bills SET sure=false")
        .execute(&home.pool)
        .await
        .unwrap();
    // The person who gave the total has answered for the lines that come to it.
    assert_eq!(paper().await["unsure"], json!([]));
    sqlx::query("UPDATE bills SET currency=NULL")
        .execute(&home.pool)
        .await
        .unwrap();
    let unknown = paper().await;
    assert_eq!(unknown["lines"].as_array().unwrap().len(), 1);
    assert_eq!(unknown["lines"][0]["amount"]["value"], "USD458.37");
}

#[tokio::test]
async fn only_current_lines_with_known_currency_can_be_confirmed() {
    let (home, api) = fixture("bill_scope").await;
    let client = Client::new();
    seed(&home.pool, "unrelated", &[page(1, "A letter")], &[]).await;
    let other = response(client.get(format!("{api}/papers/2")), 200).await;
    let edit = json!({"action":"correct","key":"line:1","revision":other["revision"],"value":"USD460.00","place":null});
    response(client.post(format!("{api}/papers/2/changes")).json(&edit), 400).await;
    assert_eq!(response(client.get(format!("{api}/papers/2")), 200).await, other);
    sqlx::query("UPDATE bills SET currency=NULL")
        .execute(&home.pool)
        .await
        .unwrap();
    let hidden = response(client.get(format!("{api}/papers/1")), 200).await;
    assert!(hidden.get("lines").is_none());
    sqlx::raw_sql("UPDATE bills SET currency='JPY'; UPDATE guesses SET value='JPY46163' WHERE field='amount';")
        .execute(&home.pool)
        .await
        .unwrap();
    let yen = response(client.get(format!("{api}/papers/1")), 200).await;
    assert_eq!(yen["lines"][0]["amount"]["value"], "JPY46000");
    assert_eq!(yen["lines"][1]["amount"]["value"], "JPY-1500");
    assert_eq!(yen["unsure"], json!([]));
    let total =
        json!({"action":"correct","key":"amount","revision":yen["revision"],"value":"CAD46163.00","place":null});
    response(client.post(format!("{api}/papers/1/changes")).json(&total), 200).await;
    let canadian = response(client.get(format!("{api}/papers/1")), 200).await;
    assert_eq!(canadian["lines"][1]["amount"]["value"], "CAD-1500.00");
    let hit = response(question(&api, "discount"), 200).await;
    assert_eq!(hit["found"][0]["lines"][0]["amount"], "CAD-1500.00");
    let prefix = response(question(&api, "disco"), 200).await;
    assert_eq!(prefix["found"][0]["lines"], hit["found"][0]["lines"]);
    assert!(prefix["words"].as_array().unwrap().contains(&json!("discount")));
}

#[tokio::test]
async fn a_line_is_a_home_decision_even_when_read_again() {
    let (home, api) = fixture("bill_edits").await;
    let client = Client::new();
    let paper = || response(client.get(format!("{api}/papers/1")), 200);
    let edit = |body: &Value| client.post(format!("{api}/papers/1/changes")).json(body);
    let search = |q: &str| response(question(&api, q), 200);
    let before = paper().await;
    for (key, value) in [
        ("line:4", "USD1.00"),
        ("line:1", "JPY20"),
        ("line:2", "USD1.2."),
        ("line:abc", "USD1.00"),
    ] {
        let invalid = json!({"action":"correct","revision":before["revision"],"key":key,"value":value,"place":null});
        response(edit(&invalid), 400).await;
    }
    let change =
        json!({"action":"correct","revision":before["revision"],"key":"line:1","value":"USD458.37","place":null});
    let changed = response(edit(&change), 200).await;
    response(edit(&change), 409).await;
    let edited = paper().await;
    assert_eq!(edited["lines"][1]["amount"]["unsure"], true);
    assert_eq!(edited["lines"][0]["amount"]["corrected"], true);
    assert!(edited["lines"][0]["amount"]["place"].is_null());
    let hits = search("müller towel").await;
    assert_eq!(
        hits["found"][0]["lines"],
        json!([{"name":"MÜLLER Towels","amount":"USD458.37"}])
    );
    assert_eq!(search("230").await["found"][0]["lines"][0]["amount"], "USD458.37");
    assert_eq!(search("discount").await["found"][0]["lines"][0]["amount"], "USD-15.00");
    assert_eq!(search("宿泊").await["found"][0]["lines"][0]["amount"], "USD16.63");
    assert_eq!(search("458.37").await["found"][0]["lines"][0]["amount"], "USD458.37");
    sqlx::raw_sql(
        "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'other.pdf','application/pdf');
         INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'new','2',2,now(),now());
         INSERT INTO pages(reading_id,number,text,layout) SELECT 2,number,text,layout FROM pages WHERE reading_id=1;
         INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'new','2',now());
         INSERT INTO guesses SELECT 2,field,state,value,sure,place FROM guesses WHERE tagging_id=1;
         INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(2,'USD',46163,0,'[]',true);
         INSERT INTO bill_lines SELECT 2,number+1,line_id,kind,name,quantity,unit_price,amount,place,amount_place
            FROM bill_lines WHERE tagging_id=1",
    )
    .execute(&home.pool)
    .await
    .unwrap();
    assert_eq!(paper().await["lines"], edited["lines"]);
    let other = serve(
        Home {
            name: "other".into(),
            ..home.clone()
        },
        true,
    )
    .await;
    let untouched = response(client.get(format!("{other}/papers/2")), 200).await;
    assert_eq!(untouched["lines"], before["lines"]);
    for (q, found) in [("458.37", 0), ("towels", 1)] {
        let hits = response(question(&other, q), 200).await;
        assert_eq!(hits["found"].as_array().unwrap().len(), found);
    }
    let token = changed["undo"].as_str().unwrap();
    response(client.post(format!("{other}/undo/{token}")), 404).await;
    response(client.post(format!("{api}/undo/{token}")), 204).await;
    response(client.post(format!("{api}/undo/{token}")), 204).await;
    let restored = paper().await;
    assert_eq!(restored["lines"], before["lines"]);
    let accept = json!({"action":"correct","revision":restored["revision"],"key":"line:2","value":"USD-15.00","place":restored["lines"][1]["amount"]["place"]});
    response(edit(&accept), 200).await;
    sqlx::query("INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'empty','3',now())")
        .execute(&home.pool)
        .await
        .unwrap();
    let kept = paper().await;
    assert_eq!(kept["lines"].as_array().unwrap().len(), 1);
    assert_eq!(kept["lines"][0]["key"], "line:2");
    assert_eq!(kept["lines"][0]["amount"]["place"]["page"], 2);
    contract(
        "bill-answers.ts",
        &[("Paper", &edited), ("Results", &hits), ("Change", &accept)],
    );
}

#[tokio::test]
async fn a_bill_that_adds_up_is_one_question() {
    let (home, api) = fixture("bill_one_question").await;
    let client = Client::new();
    let paper = || response(client.get(format!("{api}/papers/1")), 200);
    let queue = async || {
        let catalog = response(client.get(format!("{api}/catalog")), 200).await;
        catalog["queue"]
            .as_array()
            .unwrap()
            .iter()
            .map(|q| q["key"].clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(queue().await, [] as [&str; 0]);
    sqlx::query("UPDATE bills SET sure=false")
        .execute(&home.pool)
        .await
        .unwrap();
    assert_eq!(queue().await, [] as [&str; 0]);
    assert_eq!(paper().await["fields"]["amount"]["unsure"], false);
    sqlx::query("UPDATE guesses SET sure=0.5 WHERE field='amount'")
        .execute(&home.pool)
        .await
        .unwrap();
    assert_eq!(queue().await, ["amount"]);
    let read = paper().await;
    assert_eq!(read["fields"]["amount"]["unsure"], true);
    assert!(
        read["lines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|line| line["amount"]["unsure"] == false)
    );
    let yes = json!({"action":"correct","key":"amount","revision":read["revision"],
        "value":read["amount"],"place":read["fields"]["amount"]["place"]});
    let said = response(client.post(format!("{api}/papers/1/changes")).json(&yes), 200).await;
    assert_eq!(queue().await, [] as [&str; 0]);
    assert_eq!(paper().await["fields"]["amount"]["unsure"], false);
    let undo = client.post(format!("{api}/undo/{}", said["undo"].as_str().unwrap()));
    response(undo, 204).await;
    assert_eq!(queue().await, ["amount"]);

    // One line was read twice, or a discount was added: then this one line is the question.
    for (line, amount) in [(3, 1663), (2, 1500)] {
        let before: i64 = sqlx::query_scalar("SELECT amount FROM bill_lines WHERE number=$1")
            .bind(line)
            .fetch_one(&home.pool)
            .await
            .unwrap();
        let total = 46163 - if line == 3 { before } else { 0 };
        sqlx::query("UPDATE guesses SET value=$1,sure=0.95 WHERE field='amount'")
            .bind(crate::wire::money("USD", total))
            .execute(&home.pool)
            .await
            .unwrap();
        sqlx::query("UPDATE bill_lines SET amount=$1 WHERE number=$2")
            .bind(amount)
            .bind(line)
            .execute(&home.pool)
            .await
            .unwrap();
        assert_eq!(queue().await, [format!("line:{line}")]);
    }
}

#[tokio::test]
async fn one_matching_line_neither_proves_nor_disputes_a_total() {
    let (home, api) = fixture("bill_one_line").await;
    sqlx::raw_sql(
        "UPDATE bills SET sure=false;
         DELETE FROM bill_lines WHERE number<>1;
         UPDATE bill_lines SET amount=46163",
    )
    .execute(&home.pool)
    .await
    .unwrap();
    let client = Client::new();
    let paper = || response(client.get(format!("{api}/papers/1")), 200);
    assert_eq!(paper().await["unsure"], json!([]));
    sqlx::query("UPDATE guesses SET sure=0.5 WHERE field='amount'")
        .execute(&home.pool)
        .await
        .unwrap();
    assert_eq!(paper().await["unsure"], json!(["amount"]));
}

#[tokio::test]
async fn an_itemized_refund_has_the_same_checks_as_a_charge() {
    let (home, api) = fixture("bill_refund").await;
    sqlx::raw_sql(
        "INSERT INTO guesses VALUES(1,'kind','found','Receipt',0.9,NULL);
                  UPDATE bill_lines SET amount=-amount;
                  UPDATE guesses SET value='USD-' || substring(value FROM 4) WHERE field='amount'",
    )
    .execute(&home.pool)
    .await
    .unwrap();
    let client = Client::new();
    let paper = async || response(client.get(format!("{api}/papers/1")), 200).await;
    let refund = paper().await;
    assert_eq!(refund["unsure"], json!([]));
    assert!(
        refund["lines"][0]["amount"]["value"]
            .as_str()
            .unwrap()
            .starts_with("USD-")
    );
    sqlx::query("UPDATE guesses SET value='USD-9999.00' WHERE field='amount'")
        .execute(&home.pool)
        .await
        .unwrap();
    assert_eq!(paper().await["unsure"], json!(["amount"]));
}

#[tokio::test]
async fn a_receipt_that_misses_much_of_its_total_is_a_question() {
    let (home, api) = fixture("bill_missing").await;
    sqlx::query("INSERT INTO guesses VALUES(1,'kind','found','Receipt',0.9,NULL)")
        .execute(&home.pool)
        .await
        .unwrap();
    let client = Client::new();
    let unsure = async || response(client.get(format!("{api}/papers/1")), 200).await["unsure"].clone();
    let set = async |total: i64, kind: &str| {
        for (field, value) in [("amount", crate::wire::money("USD", total)), ("kind", kind.to_owned())] {
            sqlx::query("UPDATE guesses SET value=$2 WHERE field=$1")
                .bind(field)
                .bind(value)
                .execute(&home.pool)
                .await
                .unwrap();
        }
    };
    let sum: i64 = sqlx::query_scalar("SELECT sum(amount)::bigint FROM bill_lines")
        .fetch_one(&home.pool)
        .await
        .unwrap();
    for (total, kind, asked) in [
        (sum * 2, "Receipt", json!(["amount"])),
        (sum * 2, "Bill", json!(["amount"])),
        (sum * 2, "Statement", json!([])),
        (sum * 5 / 4, "Receipt", json!([])),
    ] {
        set(total, kind).await;
        assert_eq!(unsure().await, asked, "{total} {kind}");
    }
}

#[tokio::test]
async fn lines_follow_their_pages() {
    let (home, _) = fixture("bill_pages").await;
    let hands = hands(&home.pool).await;
    let lines = async |id: &Value| {
        let paper = hands.get(&format!("papers/{}", id.as_str().unwrap())).await;
        let lines = paper["lines"].as_array().unwrap().iter();
        lines
            .map(|line| json!([line["key"], line["amount"]["value"], line["amount"]["place"]["page"]]))
            .collect::<Vec<_>>()
    };
    let correct = async |id: &Value, key: &str, value: &str| {
        let revision = hands.revision(id).await["revision"].clone();
        let change = json!({"action":"correct","key":key,"value":value,"place":null,"revision":revision});
        let url = format!("{}/papers/{}/changes", hands.api, id.as_str().unwrap());
        response(hands.client.post(url).json(&change), 200).await
    };
    let whole = json!("1");
    let discount = correct(&whole, "line:2", "USD-20.00").await;
    let split = json!({"action":"split","paper":hands.revision(&whole).await,"starts":[2],"keep":1});
    let split = hands.arrange(split).await;
    let [first, second] = [0, 1].map(|n| split["papers"][n]["id"].clone());
    assert_eq!(lines(&first).await, [json!(["line:1", "USD460.00", 1])]);
    let rest = [json!(["line:2", "USD-20.00", null]), json!(["line:3", "USD16.63", 1])];
    assert_eq!(lines(&second).await, rest);
    hands.undo(&discount, 409).await;
    let tax = correct(&second, "line:3", "USD10.00").await;
    hands.undo(&tax, 204).await;
    assert_eq!(lines(&second).await, rest);
    correct(&second, "line:3", "USD11.00").await;
    let order = json!([{"id":second,"page":1},{"id":first,"page":1}]);
    let papers = json!([hands.revision(&first).await, hands.revision(&second).await]);
    let joined = hands
        .arrange(json!({"action":"join","papers":papers,"order":order}))
        .await;
    let id = &joined["papers"][0]["id"];
    let all = [
        json!(["line:2", "USD-20.00", null]),
        json!(["line:3", "USD11.00", null]),
        json!(["line:1", "USD460.00", 2]),
    ];
    assert_eq!(lines(id).await, all);
    let paper = hands.revision(id).await;
    hands.arrange(json!({"action":"delete","paper":paper})).await;
    assert_eq!(response(question(&hands.api, "towel"), 200).await["found"], json!([]));
}
