use super::{search_tests::listen, *};
use crate::wire::SONNET;
use base64::{Engine, prelude::BASE64_STANDARD};
use std::time::Duration;
use tokio::sync::{Notify, mpsc};

const PICTURE: &[u8] = include_bytes!("../../../tests/papers/fir-valley.jpg");
const OCR: &str = "FIR VALLEY KITCHEN\nDATE 11708/2026\n2 @ 1.49\n3 CORN MUFFIN 2.98\nSPICED TEA 4.00\nHERB QUICHE 7.90\nTOTAL $14.88";

struct Pictures;

#[async_trait]
impl Files for Pictures {
    async fn original(&self, _: &str) -> anyhow::Result<Option<Bytes>> {
        unreachable!()
    }
    async fn put(&self, _: Bytes) -> anyhow::Result<String> {
        unreachable!()
    }
    async fn picture(&self, _: &str, _: u32, thumb: bool, version: &str) -> anyhow::Result<Bytes> {
        assert!(
            !thumb && !matches!(version, "1" | "2"),
            "Sonnet sees what the places are on"
        );
        Ok(PICTURE.into())
    }
}

fn receipt(count: usize) -> Value {
    let mut text = vec![""; count];
    text[0] = "DATE 11/08/2026\nWIND LAKE OR";
    json!({
        "title":"Muffins and tea","sender":"FIR VALLEY KITCHEN","kind":"Receipt","date":"2026-11-08",
        "amount":"USD14.88","due":null,"ends":null,"maker":null,"model":null,
        "summary":"Lunch for $14.88.","words":["cafe","pastry"],"text":text,
        "bill":{"currency":"USD","total":"14.88","total_row":7,"lines":[
            {"name":"CORN MUFFIN","kind":"item","row":4,"quantity":"2","unit_price":"1.49","amount":"2.98"},
            {"name":"SPICED TEA","kind":"item","row":5,"amount":"4.00"},
            {"name":"HERB QUICHE","kind":"item","row":6,"amount":"7.90"}
        ]}
    })
}

struct Scan {
    home: Home,
    hands: Hands,
    calls: mpsc::UnboundedReceiver<usize>,
    resume: Arc<Notify>,
    pool: PgPool,
}

impl Scan {
    async fn new(name: &str, count: u32, answers: Vec<u16>) -> Self {
        let pool = database(name).await;
        let mut pages = vec![page(1, OCR)];
        pages.extend((2..=count).map(|n| page(n, "More")));
        let guesses = serde_json::from_value::<Vec<_>>(json!([
            {"field":"title","state":"found","value":"Obsolete","sure":0.9},
            {"field":"date","state":"missing","value":null,"sure":0.0}
        ]))
        .unwrap();
        seed(&pool, "valley", &pages, &guesses).await;
        let (tx, calls) = mpsc::unbounded_channel();
        let resume = Arc::new(Notify::new());
        let wait = resume.clone();
        let answers = Arc::new(Mutex::new(answers.into_iter()));
        let reply = move |Json(body): Json<Value>| {
            let tx = tx.clone();
            let wait = wait.clone();
            let status = answers.lock().unwrap().next();
            async move {
                assert_eq!(body["model"], SONNET);
                assert!(!body.to_string().contains("personal-reminder"));
                let blocks = body["messages"][0]["content"].as_array().unwrap();
                let images = blocks.iter().filter(|block| block["type"] == "image").count();
                assert_eq!(blocks[0]["source"]["data"], BASE64_STANDARD.encode(PICTURE));
                tx.send(images).unwrap();
                wait.notified().await;
                let status = status.unwrap();
                let text = if status == 200 {
                    receipt(images).to_string()
                } else {
                    "Not JSON".into()
                };
                (
                    StatusCode::from_u16(status).unwrap(),
                    Json(json!({
                        "usage":{"input_tokens":3000,"output_tokens":500}, "stop_reason":"end_turn",
                        "content":[{"type":"text","text":text}]
                    })),
                )
            }
        };
        let url = listen(Router::new().route("/v1/messages", post(reply))).await;
        let client = claude_budget::Client::for_test(pool.clone(), &url).await.unwrap();
        let tagger = listen(tagger::routes(Some(client))).await;
        let home = Home {
            name: "test".into(),
            pool: pool.clone(),
            zone: "UTC".into(),
            local: true,
            tagger: Some(search::Tagger::new(&tagger).unwrap()),
            inventory: None,
            files: Arc::new(Pictures),
        };
        let hands = Hands {
            api: serve(home.clone(), true).await,
            client: Client::new(),
        };
        Self {
            home,
            hands,
            calls,
            resume,
            pool,
        }
    }

    async fn start(&self, id: i64) -> Value {
        response(
            self.hands.client.post(format!("{}/papers/{id}/reread", self.hands.api)),
            202,
        )
        .await
    }

    async fn pictures(&mut self) -> usize {
        tokio::time::timeout(Duration::from_secs(10), self.calls.recv())
            .await
            .unwrap()
            .unwrap()
    }

    async fn finish(&self, id: i64) -> Value {
        self.resume.notify_one();
        tokio::time::timeout(Duration::from_secs(10), async {
            loop {
                let paper = self.hands.get(&format!("papers/{id}")).await;
                if paper["reread"]["state"] != "running" {
                    return paper;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn two_taps_cost_once_and_a_decision_during_the_scan_wins() {
    let mut scan = Scan::new("vision", 1, vec![200]).await;
    scan.hands.describe("1", "**personal-reminder**").await;
    let (first, second) = tokio::join!(scan.start(1), scan.start(1));
    assert_eq!(first, second);
    assert_eq!(first["state"], "running");
    assert_eq!(scan.pictures().await, 1);
    let hands = &scan.hands;
    let paper = hands.get("papers/1").await;
    let change =
        json!({"revision":paper["revision"],"action":"correct","key":"sender","value":"The Bakery","place":null});
    let said = response(
        hands
            .client
            .post(format!("{}/papers/1/changes", hands.api))
            .json(&change),
        200,
    )
    .await;
    let done = scan.finish(1).await;
    assert_eq!(done["reread"]["state"], "done", "{done}");
    assert_eq!(done["reread"]["used"], true);
    assert_eq!(done["sender"], "The Bakery");
    assert_eq!(done["description"], "**personal-reminder**");
    assert_eq!(done["fields"]["sender"]["corrected"], true);
    assert_eq!(done["fields"]["sender"]["choices"][0]["value"], "FIR VALLEY KITCHEN");
    assert_eq!(done["date"], "2026-11-08");
    assert_eq!(done["fields"]["date"]["unsure"], true);
    assert_eq!(done["lines"][0]["quantity"], "2");
    assert_eq!(done["amount"], "USD14.88");
    assert_eq!(done["lines"].as_array().unwrap().len(), 3);
    assert!(
        done["reread"]["changes"]
            .as_array()
            .unwrap()
            .contains(&json!("Bill lines"))
    );
    assert!(!done["reread"]["changes"].as_array().unwrap().contains(&json!("Sender")));
    assert_eq!(scan.start(1).await, done["reread"]);
    assert!(scan.calls.try_recv().is_err());
    let hits = response(question(&hands.api, "wind"), 200).await;
    let passage = &hits["found"][0]["passages"][0];
    assert_eq!(passage["text"], "WIND LAKE OR");
    assert_eq!(passage["page"], 1);
    assert_eq!(passage["places"], json!([]));
    assert_eq!(
        response(question(&hands.api, "obsolete"), 200).await["found"],
        json!([])
    );
    hands.undo(&said, 204).await;
    assert_eq!(hands.get("papers/1").await["sender"], "FIR VALLEY KITCHEN");
    sqlx::query("INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'old','image/jpeg')")
        .execute(&scan.pool)
        .await
        .unwrap();
    response(hands.client.post(format!("{}/papers/2/reread", hands.api)), 404).await;
    let other: String = sqlx::query_scalar("SELECT value FROM effective_fields WHERE filing_id=2 AND field='title'")
        .fetch_one(&scan.pool)
        .await
        .unwrap();
    assert_eq!(other, "Obsolete");
}

#[tokio::test]
async fn earlier_choices_survive_a_different_or_empty_reading() {
    let mut scan = Scan::new("choices", 1, vec![200]).await;
    sqlx::query(
        "INSERT INTO guesses VALUES
            (1,'amount','found','USD13.88',0.5,NULL),
            (1,'due','found','2026-12-08',0.5,'{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}')",
    )
    .execute(&scan.pool)
    .await
    .unwrap();
    scan.start(1).await;
    scan.pictures().await;
    let done = scan.finish(1).await;
    assert_eq!(done["reread"]["state"], "done", "{done}");
    assert_eq!(done["amount"], "USD14.88");
    assert_eq!(
        done["fields"]["amount"]["choices"],
        json!([{"value":"USD13.88","place":null}])
    );
    assert_eq!(done["fields"]["due"]["choices"][0]["value"], "2026-12-08");
    assert_eq!(done["fields"]["due"]["choices"][0]["place"]["page"], 1);
}

#[tokio::test]
async fn a_confirmed_total_keeps_the_accepted_breakdown() {
    let mut scan = Scan::new("vision_confirmed", 1, vec![200]).await;
    sqlx::raw_sql(
        "INSERT INTO guesses VALUES(1,'amount','found','USD14.88',0.5,NULL);
         INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'USD',1488,0,'[]',false);
         INSERT INTO lines(paper_id,place,amount_place)
         SELECT 1,p,p FROM (VALUES ('{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p);
         INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
         SELECT 1,1,id,'item','Lunch',1488,place,amount_place FROM lines",
    )
    .execute(&scan.pool)
    .await
    .unwrap();
    let paper = scan.hands.get("papers/1").await;
    let yes =
        json!({"action":"correct","key":"amount","value":paper["amount"],"revision":paper["revision"],"place":null});
    response(
        scan.hands
            .client
            .post(format!("{}/papers/1/changes", scan.hands.api))
            .json(&yes),
        200,
    )
    .await;
    scan.start(1).await;
    scan.pictures().await;
    let done = scan.finish(1).await;
    assert_eq!(done["reread"]["state"], "done");
    assert_eq!(done["fields"]["amount"]["corrected"], true);
    assert_eq!(done["lines"], paper["lines"]);
    assert_eq!(done["date"], "2026-11-08");
}

#[tokio::test]
async fn lines_from_the_picture_replace_those_that_miss_a_confirmed_total() {
    for (name, amount, replaced) in [
        ("vision_garbled", "USD14.88", true),
        ("vision_other", "USD15.88", false),
    ] {
        let mut scan = Scan::new(name, 1, vec![200]).await;
        let useless = page(1, "5m 88.41\nJATOT");
        sqlx::query("UPDATE pages SET layout=$1")
            .bind(sqlx::types::Json(&useless))
            .execute(&scan.pool)
            .await
            .unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "INSERT INTO guesses VALUES(1,'amount','found','{amount}',0.5,NULL),(1,'kind','found','Receipt',0.9,NULL);
             INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'USD',1488,-1290,'[]',false);
             INSERT INTO lines(paper_id,place,amount_place)
             SELECT 1,p,p FROM (VALUES ('{{\"page\":1,\"quad\":[[0,0.5],[1,0.5],[1,0.6],[0,0.6]]}}'::jsonb)) boxes(p);
             INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
             SELECT 1,1,id,'tax','Tax',198,place,amount_place FROM lines",
        )))
        .execute(&scan.pool)
        .await
        .unwrap();
        let paper = scan.hands.get("papers/1").await;
        assert_eq!(
            paper["unsure"],
            json!(["amount", "date"]),
            "much of the total is missing"
        );
        let yes = json!({"action":"correct","key":"amount","value":amount,"revision":paper["revision"],"place":null});
        let changes = format!("{}/papers/1/changes", scan.hands.api);
        response(scan.hands.client.post(changes).json(&yes), 200).await;
        assert_eq!(
            scan.hands.get("papers/1").await["unsure"],
            json!(["date"]),
            "a person decided"
        );
        scan.start(1).await;
        scan.pictures().await;
        let done = scan.finish(1).await;
        assert_eq!(done["reread"]["state"], "done", "{done}");
        assert_eq!(done["amount"], amount);
        assert_eq!(done["fields"]["amount"]["corrected"], true);
        let changes = done["reread"]["changes"].as_array().unwrap();
        assert_eq!(changes.contains(&json!("Bill lines")), replaced);
        if replaced {
            let names: Vec<_> = done["lines"].as_array().unwrap().iter().map(|l| &l["name"]).collect();
            assert_eq!(names, ["CORN MUFFIN", "SPICED TEA", "HERB QUICHE"]);
        } else {
            assert_eq!(done["lines"], paper["lines"]);
        }
        let (tagger, sure): (String, bool) = sqlx::query_as(
            "SELECT t.tagger,b.sure FROM arranged_tagging a JOIN taggings t ON t.id=a.line_tagging
             JOIN bills b ON b.tagging_id=t.id WHERE a.filing_id=1",
        )
        .fetch_one(&scan.pool)
        .await
        .unwrap();
        assert_eq!((tagger == SONNET, sure), (replaced, false));
    }
}

#[tokio::test]
async fn the_limit_follows_the_paper_and_model_not_the_pages() {
    let mut scan = Scan::new("vision_long", 20, vec![200, 200]).await;
    sqlx::query("INSERT INTO paper_rereads(filing_id,model,used,finished_at) VALUES(1,'another',true,now())")
        .execute(&scan.pool)
        .await
        .unwrap();
    scan.start(1).await;
    assert_eq!(scan.pictures().await, 3);
    let done = scan.finish(1).await;
    assert_eq!(done["reread"]["state"], "done");
    let split = scan
        .hands
        .arrange(json!({"action":"split","paper":{"id":"1","revision":done["revision"]},"starts":[2],"keep":1}))
        .await;
    assert!(scan.hands.get("papers/2").await.get("reread").is_none());
    assert_eq!(
        response(question(&scan.hands.api, "wind"), 200).await["found"][0]["id"],
        "2"
    );
    scan.start(2).await;
    assert_eq!(scan.pictures().await, 1);
    let part = scan.finish(2).await;
    assert_eq!(part["reread"]["state"], "done");
    assert_eq!(part["lines"][0]["quantity"], "2");
    scan.hands.undo(&split, 204).await;
    assert_eq!(scan.start(1).await, done["reread"]);
}

#[tokio::test]
async fn no_budget_and_overload_leave_a_try_but_an_unusable_answer_consumes_it() {
    let mut scan = Scan::new("vision_errors", 1, vec![529, 201]).await;
    sqlx::query("INSERT INTO claude_budget VALUES(date_trunc('month',now() AT TIME ZONE 'UTC')::date,5000000000)")
        .execute(&scan.pool)
        .await
        .unwrap();
    scan.start(1).await;
    let empty = scan.finish(1).await;
    assert_eq!(empty["reread"]["used"], false);
    assert!(empty["reread"]["error"].as_str().unwrap().contains("budget"));
    assert!(scan.calls.try_recv().is_err());
    sqlx::query("DELETE FROM claude_budget")
        .execute(&scan.pool)
        .await
        .unwrap();
    scan.start(1).await;
    scan.pictures().await;
    let busy = scan.finish(1).await;
    assert_eq!(busy["reread"]["used"], false);
    assert_eq!(busy["reread"]["state"], "failed");
    scan.start(1).await;
    scan.pictures().await;
    let failed = scan.finish(1).await;
    assert_eq!(failed["reread"]["state"], "failed");
    assert_eq!(failed["reread"]["used"], true);
    assert_eq!(failed["title"], "Obsolete");
    assert_eq!(scan.start(1).await, failed["reread"]);
}

#[tokio::test]
async fn a_reference_reread_drops_example_charges_beyond_the_pictures() {
    let mut scan = Scan::new("vision_reference", 5, vec![200]).await;
    sqlx::query("UPDATE pages SET layout=$1 WHERE reading_id=1 AND number=1")
        .bind(DbJson(page(1, "Residential rate sheet\nRates effective 2026-10-01")))
        .execute(&scan.pool)
        .await
        .unwrap();
    sqlx::raw_sql(
        "INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'USD',2200,0,'[]',false);
         INSERT INTO lines(paper_id,place,amount_place)
         SELECT 1,p,p FROM (VALUES ('{\"page\":4,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p);
         INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
         SELECT 1,1,id,'item','Energy',2200,place,amount_place FROM lines;
         INSERT INTO guesses SELECT 1,field,'found',value,0.9,place FROM lines
         CROSS JOIN (VALUES ('due','2026-12-01'),('amount','USD22.00')) v(field,value)",
    )
    .execute(&scan.pool)
    .await
    .unwrap();
    scan.start(1).await;
    assert_eq!(scan.pictures().await, 3);
    let done = scan.finish(1).await;
    assert_eq!(done["kind"], "Reference");
    assert_eq!(done["date"], "2026-10-01");
    for key in ["lines", "amount", "due"] {
        assert!(done[key].is_null(), "{key}");
    }
    assert_eq!(done["unsure"], json!([]));
}

#[tokio::test]
async fn what_stands_behind_the_pages_that_sonnet_sees_stays() {
    let mut scan = Scan::new("vision_behind", 5, vec![200]).await;
    sqlx::raw_sql(
        "INSERT INTO guesses SELECT 1,field,'found',value,sure,'{\"page\":4,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'
         FROM (VALUES ('due','2026-12-01',0.9),('ends','2027-11-30',0.5),('amount','USD99.00',0.9)) v(field,value,sure)",
    )
    .execute(&scan.pool)
    .await
    .unwrap();
    let before = scan.hands.get("papers/1").await;
    scan.start(1).await;
    assert_eq!(scan.pictures().await, 3);
    let done = scan.finish(1).await;
    assert_eq!(done["reread"]["state"], "done");
    for field in ["due", "ends"] {
        assert_eq!(done["fields"][field], before["fields"][field], "{field}");
    }
    assert_eq!(done["amount"], "USD14.88");
    assert_eq!(done["fields"]["amount"]["unsure"], true);
}

#[tokio::test]
async fn a_paid_answer_is_kept_for_a_paper_that_is_in_the_trash_when_it_comes() {
    let mut scan = Scan::new("vision_trash", 1, vec![200]).await;
    let paper = scan.hands.get("papers/1").await;
    scan.start(1).await;
    scan.pictures().await;
    let trash = scan
        .hands
        .arrange(json!({"action":"delete","paper":{"id":"1","revision":paper["revision"]}}))
        .await;
    scan.resume.notify_one();
    tokio::time::timeout(Duration::from_secs(10), async {
        while !sqlx::query_scalar::<_, bool>("SELECT finished_at IS NOT NULL FROM paper_rereads")
            .fetch_one(&scan.pool)
            .await
            .unwrap()
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
    response(scan.hands.client.get(format!("{}/papers/1", scan.hands.api)), 404).await;
    assert_eq!(scan.hands.get("deleted").await[0]["title"], "Obsolete");
    scan.hands.undo(&trash, 204).await;
    let back = scan.hands.get("papers/1").await;
    assert_eq!(back["reread"]["state"], "done", "{back}");
    assert_eq!(back["title"], "Muffins and tea");
}

/// Waits until somebody waits for this connection.
async fn is_waited_for(pool: &PgPool, me: i32) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while !sqlx::query_scalar::<_, bool>(
            "SELECT EXISTS (SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid)))",
        )
        .bind(me)
        .fetch_one(pool)
        .await
        .unwrap()
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn an_answer_an_upload_and_another_tagger_let_each_other_pass() {
    let mut scan = Scan::new("vision_locks", 2, vec![200, 200]).await;
    // The order of an upload of the same file, and then that of the tagger of split and joined papers.
    let orders = [
        [
            "INSERT INTO papers(sha256) VALUES('valley') ON CONFLICT(sha256) DO UPDATE SET sha256=excluded.sha256",
            "UPDATE home_papers SET home=home WHERE id=1",
        ],
        [
            "UPDATE arranged_tagging SET tagger=tagger WHERE filing_id=2",
            "SELECT FROM home_papers WHERE id=2 FOR KEY SHARE",
        ],
    ];
    for (id, [first, second]) in (1..).zip(orders) {
        scan.start(id).await;
        scan.pictures().await;
        let mut other = scan.pool.begin().await.unwrap();
        let me: i32 = sqlx::query_scalar("SELECT pg_backend_pid()")
            .fetch_one(&mut *other)
            .await
            .unwrap();
        sqlx::query(first).execute(&mut *other).await.unwrap();
        scan.resume.notify_one();
        is_waited_for(&scan.pool, me).await;
        sqlx::query(second).execute(&mut *other).await.unwrap();
        other.commit().await.unwrap();
        let done = scan.finish(id).await;
        assert_eq!(done["reread"]["state"], "done", "{done}");
        if id == 1 {
            scan.hands
                .arrange(json!({"action":"split","paper":{"id":"1","revision":done["revision"]},"starts":[2],"keep":1}))
                .await;
        }
    }
}

#[tokio::test]
async fn an_overload_that_nobody_heard_of_leaves_the_try() {
    let mut scan = Scan::new("vision_restart", 1, vec![529, 200]).await;
    let request: String = sqlx::query_scalar(
        "INSERT INTO paper_rereads(filing_id,model,started_at) VALUES(1,$1,now()-interval '1 hour') RETURNING request_id",
    )
    .bind(SONNET)
    .fetch_one(&scan.pool)
    .await
    .unwrap();
    scan.start(1).await;
    scan.pictures().await;
    // The API stops here. Claude turns the request away, and the tagger has nobody to tell.
    sqlx::query("UPDATE paper_rereads SET started_at=now()-interval '1 hour'")
        .execute(&scan.pool)
        .await
        .unwrap();
    let interrupted = scan.finish(1).await;
    assert_eq!(interrupted["reread"]["state"], "failed");
    assert_eq!(interrupted["reread"]["used"], false);
    tokio::time::sleep(Duration::from_millis(300)).await;
    let kept: String = sqlx::query_scalar("SELECT request_id FROM paper_rereads")
        .fetch_one(&scan.pool)
        .await
        .unwrap();
    assert_eq!(kept, request);
    scan.start(1).await;
    scan.pictures().await;
    assert_eq!(scan.finish(1).await["reread"]["state"], "done");
}

#[tokio::test]
async fn an_answer_that_was_sent_for_is_waited_for_longer_than_a_turn() {
    let mut scan = Scan::new("vision_patience", 1, vec![200]).await;
    let (request_id, started) =
        sqlx::query_as("INSERT INTO paper_rereads(filing_id,model) VALUES(1,$1) RETURNING request_id,started_at")
            .bind(SONNET)
            .fetch_one(&scan.pool)
            .await
            .unwrap();
    let job = crate::api::reread::Job {
        home: scan.home.clone(),
        id: 1,
        request_id,
        started,
    };
    let patience = Duration::from_secs(8);
    tokio::spawn(job.run(patience));
    scan.pictures().await;
    tokio::time::sleep(patience + Duration::from_millis(500)).await;
    assert_eq!(scan.finish(1).await["reread"]["state"], "done");
}
