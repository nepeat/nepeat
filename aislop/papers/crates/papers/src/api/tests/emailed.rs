use super::*;
use crate::api::decisions::emailed::{Entry, fill, undo};

fn open_question(state: &str) -> Vec<crate::wire::Guess> {
    let guess = json!([{"field":"date","state":state,"value":null,"sure":0.5}]);
    serde_json::from_value(guess).unwrap()
}

fn dated(date: &str) -> Vec<crate::wire::Guess> {
    serde_json::from_value(json!([{"field":"date","state":"found","value":date,"sure":1.0}])).unwrap()
}

async fn email(pool: &PgPool, filing: i64, day: &str) {
    sqlx::query("INSERT INTO email_days(filing_id,day) VALUES($1,$2::date)")
        .bind(filing)
        .bind(day)
        .execute(pool)
        .await
        .unwrap();
}

async fn days(pool: &PgPool) -> Vec<(i64, String, bool)> {
    sqlx::query_as("SELECT filing_id,day::text,batch IS NOT NULL FROM email_days ORDER BY filing_id")
        .fetch_all(pool)
        .await
        .unwrap()
}

fn entries(all: &[(&str, &str)]) -> Vec<Entry> {
    let all: Vec<_> = all
        .iter()
        .map(|(sha, day)| json!({"sha256":sha,"emailed":day}))
        .collect();
    serde_json::from_value(json!(all)).unwrap()
}

impl Hands {
    async fn date(&self, id: i64, value: Option<&str>) {
        let paper = self.get(&format!("papers/{id}")).await;
        let change = json!({"action":"correct","key":"date","value":value,"place":null,"revision":paper["revision"]});
        let url = format!("{}/papers/{id}/changes", self.api);
        response(self.client.post(url).json(&change), 200).await;
    }
}

#[tokio::test]
async fn the_day_of_the_email_stands_in_for_a_date_and_never_replaces_one() {
    let pool = database("emailed").await;
    seed(&pool, "tip", &[page(1, "Tip 2.00")], &[]).await;
    seed(&pool, "bill", &[page(1, "Letter")], &dated("2023-04-20")).await;
    seed(&pool, "two", &[page(1, "Letter"), page(2, "Letter")], &[]).await;
    sqlx::raw_sql("UPDATE papers SET arrived_at='2027-01-01 12:00Z'")
        .execute(&pool)
        .await
        .unwrap();
    for id in 1..=3 {
        email(&pool, id, "2022-07-18").await;
    }
    // Another home has the same file from another email.
    sqlx::raw_sql(
        "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'a.pdf','application/pdf');
         INSERT INTO email_days(filing_id,day) VALUES(4,'2020-02-02')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let hands = hands(&pool).await;
    let paper = hands.get("papers/1").await;
    assert_eq!(
        (&paper["date"], &paper["emailed"], &paper["added"]),
        (&Value::Null, &json!("2022-07-18"), &json!("2027-01-01"))
    );
    let bill = hands.get("papers/2").await;
    assert_eq!((&bill["date"], bill.get("emailed")), (&json!("2023-04-20"), None));
    assert_eq!(detail_of(&pool, "other", 4).await["emailed"], "2020-02-02");

    let found = async |q: &str| {
        let hits = response(question(&hands.api, q), 200).await;
        let ids = hits["found"].as_array().unwrap().iter();
        (
            ids.map(|hit| hit["id"].as_str().unwrap().to_owned())
                .collect::<Vec<_>>(),
            hits["almost"].clone(),
        )
    };
    assert_eq!(found("july 2022").await.0, ["3", "1"]);
    assert!(found("january 2027").await.0.is_empty());
    assert_eq!(found("tip january 2027").await.1[0]["off"], "Emailed July 18, 2022");

    hands.date(1, Some("2022-07-01")).await;
    let paper = hands.get("papers/1").await;
    assert_eq!((&paper["date"], paper.get("emailed")), (&json!("2022-07-01"), None));
    hands.date(1, None).await;
    let paper = hands.get("papers/1").await;
    assert_eq!(
        (&paper["date"], &paper["emailed"]),
        (&Value::Null, &json!("2022-07-18"))
    );

    let split = json!({"action":"split","paper":hands.revision(&json!("3")).await,"starts":[2],"keep":1});
    for part in hands.arrange(split).await["papers"].as_array().unwrap() {
        assert_eq!(part["emailed"], "2022-07-18");
    }
}

#[tokio::test]
async fn a_joined_paper_has_the_first_of_its_emails_and_a_scan_that_of_its_digital_version() {
    let pool = database("emailed_join").await;
    for name in ["one", "two", "scan", "digital"] {
        seed(&pool, name, &[page(1, "Letter")], &[]).await;
    }
    email(&pool, 1, "2024-09-13").await;
    email(&pool, 2, "2024-09-10").await;
    email(&pool, 4, "2024-05-01").await;
    sqlx::raw_sql("INSERT INTO receipt_versions VALUES(3,4)")
        .execute(&pool)
        .await
        .unwrap();
    let hands = hands(&pool).await;
    let papers = [hands.revision(&json!("1")).await, hands.revision(&json!("2")).await];
    let order = json!([{"id":"1","page":1},{"id":"2","page":1}]);
    let joined = hands
        .arrange(json!({"action":"join","papers":papers,"order":order}))
        .await;
    assert_eq!(joined["papers"][0]["emailed"], "2024-09-10");
    assert_eq!(hands.get("papers/3").await["emailed"], "2024-05-01");
    // The digital version can be a part of what came in the email.
    sqlx::raw_sql("DELETE FROM email_days WHERE filing_id=4; UPDATE paper_pages SET source_id=1 WHERE filing_id=4")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(hands.get("papers/3").await["emailed"], "2024-09-13");
}

#[tokio::test]
async fn the_email_settles_a_question_only_when_nothing_offers_another_day() {
    let pool = database("emailed_question").await;
    let texts = [
        "Payment total $89.23",
        "USA Rail Pass\nValid through MAY 19, 2026",
        "Sent: 2019-11-30",
        "Order date: 2019-11-28\nInvoice date: 2019-11-29",
        "Payment total $12.00",
        "Payment total $13.00",
        "Payment total $14.00",
    ];
    for text in texts {
        seed(&pool, text, &[page(1, text)], &open_question("missing")).await;
    }
    for id in 1..=6 {
        email(&pool, id, "2019-11-30").await;
    }
    for (id, other) in [(1, json!(null)), (5, json!("2019-11-30")), (6, json!("2019-12-02"))] {
        sqlx::query("INSERT INTO second_readings(filing_id,tagging_id,request_id,answer) SELECT $1,tagging,'a',$2 FROM visible_papers WHERE id=$1")
            .bind(id)
            .bind(json!({"date":other}))
            .execute(&pool)
            .await
            .unwrap();
    }
    let hands = hands(&pool).await;
    let catalog = hands.get("catalog").await;
    let mut asked: Vec<_> = catalog["queue"]
        .as_array()
        .unwrap()
        .iter()
        .map(|one| one["id"].clone())
        .collect();
    asked.sort_by_key(Value::to_string);
    assert_eq!(asked, ["4", "6", "7"]);
    for id in [4, 6] {
        let paper = hands.get(&format!("papers/{id}")).await;
        assert_eq!(
            (&paper["emailed"], &paper["unsure"]),
            (&json!("2019-11-30"), &json!(["date"]))
        );
    }
    assert_eq!(
        hands.get("papers/6").await["fields"]["date"]["choices"][0]["value"],
        "2019-12-02"
    );
    assert_eq!(hands.get("papers/1").await["fields"]["date"]["state"], "none");

    // A page that the tagger never saw, a repaired text, and the second reading of a digital version count as well.
    let mut long: Vec<_> = (1..=6).map(|n| page(n, "Payment")).collect();
    long.push(page(7, "Invoice date: 2019-11-02"));
    seed(&pool, "long", &long, &open_question("missing")).await;
    for name in ["repaired", "scan", "digital"] {
        seed(&pool, name, &[page(1, "Payment")], &open_question("missing")).await;
    }
    for id in 8..=11 {
        email(&pool, id, "2019-11-30").await;
    }
    for id in [8, 9, 10] {
        let asked = hands.get(&format!("papers/{id}")).await["unsure"].clone();
        assert_eq!(asked, if id == 8 { json!(["date"]) } else { json!([]) }, "{id}");
    }
    sqlx::raw_sql(
        "INSERT INTO reread_text VALUES(9,1,'Invoice date: 2019-11-02');
         INSERT INTO receipt_versions VALUES(10,11);
         INSERT INTO second_readings(filing_id,tagging_id,request_id,answer)
             SELECT 11,tagging,'a','{\"date\":\"2019-12-02\"}' FROM visible_papers WHERE id=11",
    )
    .execute(&pool)
    .await
    .unwrap();
    for id in [9, 10] {
        assert_eq!(
            hands.get(&format!("papers/{id}")).await["unsure"],
            json!(["date"]),
            "{id}"
        );
    }
}

#[tokio::test]
async fn a_hint_goes_by_the_date_that_a_scan_has_from_its_digital_version() {
    let pool = database("emailed_hint").await;
    seed(&pool, "scan", &[page(1, "Letter")], &[]).await;
    seed(&pool, "digital", &[page(1, "Letter")], &dated("2023-04-20")).await;
    sqlx::raw_sql("INSERT INTO receipt_versions VALUES(1,2)")
        .execute(&pool)
        .await
        .unwrap();
    email(&pool, 2, "2024-05-01").await;
    let home = home_of(&pool, "test");
    let boosts = async |year: i32| {
        let hints: crate::wire::Hints = serde_json::from_value(json!({
            "words":["letter"],"kinds":[],"senders":[],"from":format!("{year}-01-01"),"to":format!("{year}-12-31")
        }))
        .unwrap();
        search::boosts_of(&home, &hints, 1).await
    };
    assert_eq!((boosts(2023).await, boosts(2024).await), (Some(1.7), None));
    hands(&pool).await.date(1, None).await;
    assert_eq!((boosts(2023).await, boosts(2024).await), (None, Some(1.7)));
}

#[tokio::test]
async fn days_are_filled_in_after_a_preview_and_taken_out_again() {
    let pool = database("emailed_fill").await;
    for name in ["a", "b", "c"] {
        seed(
            &pool,
            name,
            &[page(1, "Letter")],
            &if name == "b" { dated("2023-04-20") } else { vec![] },
        )
        .await;
    }
    sqlx::raw_sql(
        "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'a.pdf','application/pdf');
         INSERT INTO email_days(filing_id,day) VALUES(3,'2021-01-01')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let revisions = || async {
        let all: Vec<String> = sqlx::query_scalar("SELECT revision FROM home_papers ORDER BY id")
            .fetch_all(&pool)
            .await
            .unwrap();
        all
    };
    let before = (days(&pool).await, revisions().await);
    let home = Home {
        zone: "America/Los_Angeles".into(),
        ..home_of(&pool, "test")
    };
    // In Los Angeles it is still the evening of the 18th.
    let given = entries(&[
        ("a", "2022-07-19T06:53:31+00:00"),
        ("b", "2022-07-19"),
        ("c", "2022-07-19"),
        ("gone", "2022-07-19"),
    ]);
    let shown = fill(&home, &given, None).await.unwrap();
    assert_eq!(shown.len(), 3, "{shown:?}");
    assert!(
        shown[0].contains("\"paper\":\"1\"") && shown[0].contains("2022-07-18"),
        "{shown:?}"
    );
    assert!(
        shown[1].starts_with("2 days to fill in, 1 papers look different. 0 have"),
        "{shown:?}"
    );
    assert!(
        shown[1].ends_with("1 another one that stays. 1 of 4 files are not here."),
        "{shown:?}"
    );
    assert_eq!((days(&pool).await, revisions().await), before);

    let token = shown[2].rsplit(' ').next().unwrap();
    let error = fill(&home, &given[..1], Some(token)).await.unwrap_err();
    assert_eq!(error.to_string(), "Selection changed. Preview again.");
    let saved = fill(&home, &given, Some(token)).await.unwrap();
    let batch = saved[2].rsplit(' ').next().unwrap();
    assert!(fill(&home, &given, Some(token)).await.is_err());
    let day = |id, day: &str, batch| (id, day.to_owned(), batch);
    let filled = [
        day(1, "2022-07-18", true),
        day(2, "2022-07-19", true),
        day(3, "2021-01-01", false),
    ];
    assert_eq!(days(&pool).await, filled);
    assert_eq!(revisions().await, before.1);

    assert!(undo(&home_of(&pool, "other"), batch).await.is_err());
    undo(&home, batch).await.unwrap();
    assert_eq!(days(&pool).await, before.0);
    assert!(undo(&home, batch).await.is_err());

    // Saved again, it is another batch, and a day that an upload brought meanwhile outlives it.
    let again = fill(&home, &given, Some(token)).await.unwrap();
    assert!(undo(&home, batch).await.is_err());
    sqlx::raw_sql(
        "INSERT INTO uploads(job,home) VALUES('later','test');
         INSERT INTO upload_parts(job,position,filing_id) VALUES('later',0,1);
         INSERT INTO upload_emails VALUES('later','2022-08-01')",
    )
    .execute(&pool)
    .await
    .unwrap();
    undo(&home, again[2].rsplit(' ').next().unwrap()).await.unwrap();
    assert_eq!(days(&pool).await, [day(1, "2022-08-01", false), before.0[0].clone()]);

    for wrong in [
        "2022-7-19",
        "yesterday",
        "2022-07-19T06:53:31",
        "2999-01-01",
        "1900-01-01",
    ] {
        assert!(fill(&home, &entries(&[("a", wrong)]), None).await.is_err(), "{wrong}");
    }
    assert!(
        fill(&home, &entries(&[("a", "2022-07-19"), ("A", "2022-07-18")]), None)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn an_upload_brings_the_day_of_its_email() {
    let pool = database("emailed_upload").await;
    let folder = tempfile::tempdir().unwrap();
    let home = Home {
        zone: "America/Los_Angeles".into(),
        files: Arc::new(crate::files::Folder(folder.path().into())),
        ..home_of(&pool, "test")
    };
    let hands = Hands {
        api: serve(home, true).await,
        client: Client::new(),
    };
    let pdf = || Part::bytes(include_bytes!("../../../tests/papers/rent-letter.pdf").as_slice()).file_name("a.pdf");
    let send = async |emailed: Option<&str>, status| {
        let form = Form::new().part("file", pdf());
        let form = match emailed {
            Some(when) => form.text("emailed", when.to_owned()),
            None => form,
        };
        response(
            hands.client.post(format!("{}/uploads", hands.api)).multipart(form),
            status,
        )
        .await
    };
    let refused = send(Some("3 December"), 400).await;
    assert_eq!(
        refused["error"],
        "emailed is the day an email was sent, or the time with its zone"
    );
    send(None, 202).await;
    assert_eq!(days(&pool).await, []);
    for (when, kept) in [
        ("2026-04-02T05:00:00Z", "2026-04-01"),
        ("2026-05-01", "2026-04-01"),
        ("2026-03-31T23:00:00-04:00", "2026-03-31"),
    ] {
        send(Some(when), 202).await;
        assert_eq!(days(&pool).await, [(1, kept.to_owned(), false)], "{when}");
    }

    let said: Vec<String> = sqlx::query_scalar("SELECT day::text FROM upload_emails ORDER BY day")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(said, ["2026-03-31", "2026-04-01", "2026-05-01"]);

    let photo = || Part::bytes(include_bytes!("../../../tests/papers/vet-bill.jpg").as_slice()).file_name("a.jpg");
    let form = Form::new()
        .text("long_page", "true")
        .text("emailed", "2026-02-03")
        .part("file", photo())
        .part("file", photo());
    let sent = response(hands.client.post(format!("{}/uploads", hands.api)).multipart(form), 202).await;
    let unsure = Router::new().route("/stitch", post(|| async { StatusCode::UNPROCESSABLE_ENTITY }));
    let reader = search_tests::listen(unsure).await;
    let files = crate::files::Folder(folder.path().into());
    uploads::parts::make(
        &pool,
        &files,
        Some((&Client::new(), &reader)),
        sent["job"].as_str().unwrap(),
    )
    .await
    .unwrap();
    assert_eq!(days(&pool).await[1].1, "2026-02-03");
}
