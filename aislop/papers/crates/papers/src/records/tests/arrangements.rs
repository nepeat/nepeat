use super::*;
use tokio::sync::{mpsc, oneshot};

#[tokio::test]
async fn arranged_answers_keep_the_lines_their_questions_and_their_identity() {
    let mut stack = Stack::start().await;
    let split = stack.split().await;
    let answer = |page| {
        let place = |y: f32| Place {
            page,
            quad: [[0., y], [1., y], [1., y + 0.02], [0., y + 0.02]],
        };
        let line = |name: &str, amount, y| BillLine {
            id: None,
            kind: LineKind::Item,
            name: name.into(),
            quantity: None,
            unit_price: None,
            amount,
            place: place(y),
            amount_place: place(y),
        };
        Tagged {
            choices: vec![],
            paystub: None,
            by: about("haiku", 1),
            retry: false,
            guesses: vec![Guess {
                field: Field::Amount,
                state: Found::Found,
                value: Some("USD30.00".into()),
                sure: 1.,
                place: Some(place(0.5)),
            }],
            bill: Some(Bill {
                currency: Some("USD".into()),
                lines: vec![line("Sky", 4000, 0.2), line("Roaming", 1000, 0.3)],
                total: Some(Printed {
                    amount: 3000,
                    place: place(0.5),
                }),
                difference: Some(2000),
                unread: vec![],
                sure: false,
            }),
        }
    };
    let task = stack.run(3);
    stack.request().await.send.send(answer(2)).unwrap();
    task.await.unwrap();
    let part = stack.paper(3).await;
    assert_eq!(part["lines"][1]["name"], "Roaming");
    let key = &part["lines"][1]["key"];
    assert_eq!(part["unsure"], json!([key]));
    let catalog: Value = stack
        .records
        .http
        .get(format!("{}/catalog", stack.api))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(
        catalog["queue"]
            .as_array()
            .unwrap()
            .iter()
            .any(|q| q["id"] == "3" && q["key"] == *key)
    );
    let search = stack.post("search", json!({"q":"Roaming"})).await;
    assert_eq!(
        search["found"][0]["lines"],
        json!([{"name":"Roaming","amount":"USD10.00"}])
    );
    let correct = async || {
        let body = json!({"action":"correct","key":key,"revision":stack.revision(3).await["revision"],
            "value":"USD-10.00","place":part["lines"][1]["amount"]["place"]});
        stack.post("papers/3/changes", body).await
    };
    let edit = correct().await;
    assert_eq!(stack.paper(3).await["lines"][0]["amount"]["unsure"], false);
    stack.undo(&edit, 204).await;
    assert_eq!(stack.paper(3).await["lines"], part["lines"]);
    correct().await;
    stack.join_last_page_first().await;
    let carried = stack.paper(4).await;
    assert_eq!(carried["lines"].as_array().unwrap().len(), 1);
    assert_eq!(&carried["lines"][0]["key"], key);
    assert_eq!(carried["lines"][0]["amount"]["place"]["page"], 1);
    let task = stack.run(4);
    stack.request().await.send.send(answer(1)).unwrap();
    task.await.unwrap();
    let joined = stack.paper(4).await;
    assert_eq!(joined["lines"].as_array().unwrap().len(), 2);
    assert_eq!(&joined["lines"][1]["key"], key);
    assert_eq!(joined["lines"][1]["amount"]["place"]["page"], 1);
    assert_eq!(joined["lines"][1]["amount"]["value"], "USD-10.00");
    assert_eq!(joined["lines"][0]["amount"]["unsure"], false);
    let parts = stack
        .post(
            "arrange",
            json!({"action":"split","paper":stack.revision(4).await,"starts":[2],"keep":2}),
        )
        .await;
    assert_eq!(stack.paper(5).await["lines"][0]["amount"]["value"], "USD-10.00");
    assert!(stack.paper(6).await.get("lines").is_none());
    stack.undo(&parts, 204).await;
    assert_eq!(stack.paper(4).await["lines"], joined["lines"]);
    stack.undo(&split, 409).await;
}

#[tokio::test]
async fn undoing_a_join_restores_the_corrected_part() {
    let mut stack = Stack::start().await;
    stack.phone_bill_on(3).await;
    stack.split().await;
    let part = stack.paper(3).await;
    stack
        .post(
            "papers/3/changes",
            json!({"action":"correct","key":part["lines"][1]["key"],"revision":part["revision"],
        "value":"USD-10.00","place":part["lines"][1]["amount"]["place"]}),
        )
        .await;
    let join = stack.join_last_page_first().await;
    let task = stack.run(4);
    stack.request().await.answer("No breakdown", false);
    task.await.unwrap();
    assert_eq!(stack.paper(4).await["lines"][0]["amount"]["value"], "USD-10.00");
    stack.undo(&join, 204).await;
    assert_eq!(stack.paper(3).await["lines"][1]["amount"]["place"]["page"], 2);
    assert_eq!(stack.paper(3).await["lines"][1]["amount"]["value"], "USD-10.00");
}

#[tokio::test]
async fn old_parts_reuse_stored_pages_before_asking_again() {
    let mut stack = Stack::start().await;
    let pool = stack.records.store.pool();
    stack.split().await;
    stack.phone_bill_on(1).await;
    sqlx::raw_sql(
        "UPDATE arranged_tagging SET finished_at=now(),tagger='haiku',line_tagging=NULL,line_pages=NULL;
         UPDATE arranged_guesses SET value='Bill' WHERE field='kind';
         UPDATE arranged_guesses SET value='Earlier title' WHERE field='title';
         DELETE FROM jobs WHERE kind='arranged';",
    )
    .execute(&pool)
    .await
    .unwrap();
    let requests = async || {
        sqlx::query_scalar::<_, String>("SELECT request_id FROM arranged_tagging ORDER BY filing_id")
            .fetch_all(&pool)
            .await
            .unwrap()
    };
    let before = requests().await;
    arranged::resume(&pool, &stack.records.queue).await.unwrap();
    let jobs = sqlx::query_scalar::<_, String>("SELECT key FROM jobs WHERE kind='arranged' ORDER BY key")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(jobs, ["2", "3"]);
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Done));
    assert_eq!(stack.paper(2).await["lines"].as_array().unwrap().len(), 3);
    assert_eq!(stack.paper(2).await["title"], "Earlier title");
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Done));
    assert!(matches!(stack.run(3).await.unwrap(), Outcome::Later(_)));
    assert!(stack.calls.try_recv().is_err());
    let after = requests().await;
    assert_eq!(before[0], after[0]);
    assert_ne!(before[1], after[1]);
    let task = stack.run(3);
    let call = stack.request().await;
    assert_eq!(call.key, after[1]);
    call.answer("No lines", false);
    task.await.unwrap();
    assert!(matches!(stack.run(3).await.unwrap(), Outcome::Done));
    assert!(stack.calls.try_recv().is_err());
}

/// An answer of Claude that takes a bill in dollars apart. Each line is a name, an amount, and the page and row it is on.
fn itemized(lines: &[(&str, i64, u32, u32)], total: i64) -> Tagged {
    let place = |page, row: u32| Place {
        page,
        quad: [[0., 0.], [1., 0.], [1., 0.01], [0., 0.01]].map(|[x, y]| [x, y + row as f32 / 90.]),
    };
    let lines = lines.iter().map(|&(name, amount, page, row)| BillLine {
        id: None,
        kind: LineKind::Item,
        name: name.into(),
        quantity: None,
        unit_price: None,
        amount,
        place: place(page, row),
        amount_place: place(page, row),
    });
    let lines: Vec<_> = lines.collect();
    let difference = lines.iter().map(|line| line.amount).sum::<i64>() - total;
    Tagged {
        choices: vec![],
        paystub: None,
        by: about("haiku", 1),
        retry: false,
        guesses: vec![title("A bill")],
        bill: Some(Bill {
            currency: Some("USD".into()),
            total: Some(Printed {
                amount: total,
                place: lines[0].amount_place.clone(),
            }),
            lines,
            difference: Some(difference),
            unread: vec![],
            sure: difference == 0,
        }),
    }
}

fn names(paper: &Value) -> Vec<&str> {
    let lines = paper["lines"].as_array().into_iter().flatten();
    lines.map(|line| line["name"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn a_part_that_is_no_bill_takes_no_lines_from_the_stack() {
    let mut stack = Stack::start().await;
    let split = stack.split().await;
    let task = stack.run(3);
    stack.request().await.answer("A letter about prices", false);
    task.await.unwrap();
    assert!(names(&stack.paper(3).await).is_empty());
    // The answer for the whole stack comes last. It took the prices in the letter for lines.
    let whole = itemized(&[("Wellness exam", 5800, 1, 3), ("Rabies vaccine", 2400, 2, 3)], 8200);
    let now = stack.records.store.now().await.unwrap();
    stack.records.store.add_guesses(1, &whole, now).await.unwrap();
    assert!(names(&stack.paper(3).await).is_empty());
    assert_eq!(names(&stack.paper(2).await), ["Wellness exam"]);
    stack.undo(&split, 204).await;
    assert_eq!(names(&stack.paper(1).await), ["Wellness exam", "Rabies vaccine"]);
}

#[tokio::test]
async fn old_parts_keep_the_lines_that_claude_has_read() {
    let stack = Stack::start().await;
    let pool = stack.records.store.pool();
    stack.phone_bill_on(1).await;
    let whole = itemized(
        &[
            ("20 GB plan", 4000, 1, 2),
            ("Day passes", 1000, 1, 3),
            ("Tax", 500, 1, 4),
        ],
        5500,
    );
    let now = stack.records.store.now().await.unwrap();
    stack.records.store.add_guesses(1, &whole, now).await.unwrap();
    stack.split().await;
    sqlx::raw_sql(
        "UPDATE arranged_tagging SET finished_at=now(),tagger='haiku',line_tagging=NULL,line_pages=NULL;
         UPDATE arranged_guesses SET sure=0.9;",
    )
    .execute(&pool)
    .await
    .unwrap();
    let before = stack.paper(2).await;
    assert_eq!(names(&before), ["20 GB plan", "Day passes", "Tax"]);
    assert_eq!(before["lines"][0]["amount"]["unsure"], false);
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Done));
    assert_eq!(stack.paper(2).await, before);
}

#[tokio::test]
async fn a_line_that_the_answer_left_out_cannot_be_corrected_any_more() {
    let mut stack = Stack::start().await;
    stack.phone_bill_on(1).await;
    stack.split().await;
    let seen = stack.paper(2).await;
    assert_eq!(names(&seen), ["Sky", "Roaming", "Taxes"]);
    let task = stack.run(2);
    let request = stack.request().await;
    let answer = itemized(&[("Sky", 4000, 1, 2), ("Roaming and taxes", 1500, 1, 3)], 5500);
    request.send.send(answer).unwrap();
    task.await.unwrap();
    let correct = async |line: usize, status: u16| {
        let body = json!({"action":"correct","key":seen["lines"][line]["key"],"revision":seen["revision"],
            "value":"USD6.00","place":null});
        let url = format!("{}/papers/2/changes", stack.api);
        let sent = stack.records.http.post(url).json(&body).send().await.unwrap();
        assert_eq!(sent.status(), status);
    };
    correct(2, 409).await;
    correct(0, 200).await;
    let paper = stack.paper(2).await;
    assert_eq!(names(&paper), ["Sky", "Roaming and taxes"]);
    assert_eq!(paper["lines"][0]["amount"]["value"], "USD6.00");
}

#[tokio::test]
async fn a_part_becomes_a_paystub_under_its_correction_which_can_be_undone() {
    let stack = Stack::start().await;
    let pool = stack.records.store.pool();
    let slip = "Pay Stub\nPay Date: 2026-03-02\nGross Pay $12.00\nNet Pay $10.00\nDirect Deposit $10.00";
    sqlx::query("UPDATE pages SET layout=$1 WHERE number=1")
        .bind(sqlx::types::Json(crate::api::tests::page(1, slip)))
        .execute(&pool)
        .await
        .unwrap();
    stack.split().await;
    sqlx::raw_sql(
        "UPDATE arranged_tagging SET finished_at=now(),tagger='haiku';
         DELETE FROM arranged_guesses;
         INSERT INTO arranged_guesses(filing_id,field,state,value,sure) VALUES
         (2,'kind','found','Statement',0.9),(2,'amount','found','USD8.00',0.5)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let change = |revision: &Value| json!({"action":"correct","key":"amount","revision":revision["revision"],"value":"USD9.00","place":null});
    let corrected = stack.post("papers/2/changes", change(&stack.revision(2).await)).await;
    for apply in [false, true] {
        let report = stack.records.store.check_pay_slips("USD", apply).await.unwrap();
        assert_eq!((report.recognized, report.proved, report.differs), (1, 1, vec![2]));
    }
    let paper = stack.paper(2).await;
    assert_eq!(
        (&paper["kind"], &paper["amount"]),
        (&json!("Paystub"), &json!("USD9.00"))
    );
    assert_eq!(paper["gross"], "USD12.00");
    assert!(paper["paystub"].is_object());
    stack.undo(&corrected, 204).await;
    assert_eq!(stack.paper(2).await["amount"], "USD10.00");
}

struct Request {
    key: String,
    input: ToTag,
    send: oneshot::Sender<Tagged>,
}

impl Request {
    fn answer(self, value: &str, retry: bool) {
        self.send
            .send(Tagged {
                choices: vec![],
                paystub: None,
                by: about(if retry { "rules" } else { "haiku" }, 1),
                guesses: vec![title(value)],
                retry,
                bill: None,
            })
            .unwrap();
    }
}

struct Stack {
    records: Shared,
    api: String,
    calls: mpsc::Receiver<Request>,
}

impl Stack {
    async fn phone_bill_on(&self, page: u32) {
        let layout = crate::api::tests::page(
            page,
            "Skylark Mobile\nYour bill\nSky $40.00\nRoaming $10.00\nTaxes $5.00\nTotal $55.00",
        );
        sqlx::query("UPDATE pages SET layout=$1 WHERE number=$2")
            .bind(sqlx::types::Json(layout))
            .bind(page as i32)
            .execute(&self.records.store.pool())
            .await
            .unwrap();
    }

    async fn join_last_page_first(&self) -> Value {
        self.post(
            "arrange",
            json!({
                "action":"join","papers":[self.revision(2).await,self.revision(3).await],
                "order":[{"id":"3","page":2},{"id":"2","page":1},{"id":"3","page":1}]
            }),
        )
        .await
    }

    async fn start() -> Self {
        let (mut records, _) = start().await;
        let (requests, calls) = mpsc::channel(4);
        let app = Router::new().route(
            "/tag",
            post(move |headers: axum::http::HeaderMap, Json(input): Json<ToTag>| {
                let requests = requests.clone();
                async move {
                    let key = headers["x-papers-tag-request"].to_str().unwrap().to_owned();
                    let (send, receive) = oneshot::channel();
                    requests.send(Request { key, input, send }).await.unwrap();
                    Json(receive.await.unwrap())
                }
            }),
        );
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        Arc::get_mut(&mut records).unwrap().tagger = format!("http://{}", socket.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
        let api = crate::api::tests::stack_to_split(&records.store.pool()).await;
        Self { records, api, calls }
    }

    async fn paper(&self, id: i64) -> Value {
        self.records
            .http
            .get(format!("{}/papers/{id}", self.api))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    async fn revision(&self, id: i64) -> Value {
        let doc = self.paper(id).await;
        json!({"id":doc["id"],"revision":doc["revision"]})
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        self.records
            .http
            .post(format!("{}/{path}", self.api))
            .json(&body)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap()
    }

    async fn split(&self) -> Value {
        self.post(
            "arrange",
            json!({"action":"split","paper":self.revision(1).await,"starts":[2],"keep":2}),
        )
        .await
    }

    async fn correct(&self, id: i64, value: &str) -> Value {
        self.post(
            &format!("papers/{id}/changes"),
            json!({"action":"correct","key":"title",
            "revision":self.revision(id).await["revision"],"value":value,"place":null}),
        )
        .await
    }

    async fn undo(&self, event: &Value, status: u16) {
        let url = format!("{}/undo/{}", self.api, event["undo"].as_str().unwrap());
        assert_eq!(self.records.http.post(url).send().await.unwrap().status(), status);
    }

    fn run(&self, id: i64) -> tokio::task::JoinHandle<Outcome> {
        let records = self.records.clone();
        tokio::spawn(async move { records.tag_arranged(id).await.unwrap() })
    }

    async fn request(&mut self) -> Request {
        tokio::time::timeout(Duration::from_secs(5), self.calls.recv())
            .await
            .unwrap()
            .unwrap()
    }
}

#[tokio::test]
async fn undo_before_during_or_after_an_answer_keeps_the_original_decision() {
    for when in ["before", "during", "after"] {
        let mut stack = Stack::start().await;
        stack.correct(1, "My title").await;
        let split = stack.split().await;
        assert_eq!(split["papers"][1]["title"], "My title");
        if when == "before" {
            stack.undo(&split, 204).await;
        }
        let task = stack.run(3);
        if when != "before" {
            let call = stack.request().await;
            assert_eq!(call.input.total, 2);
            assert_eq!(call.input.pages[0].lines[0].text, "Second");
            assert_eq!(call.input.pages[0].number, 1);
            if when == "during" {
                stack.undo(&split, 204).await;
            }
            call.answer("Machine title", false);
        }
        assert!(matches!(task.await.unwrap(), Outcome::Done));
        if when == "after" {
            assert_eq!(stack.paper(3).await["title"], "My title");
            stack.undo(&split, 204).await;
        }
        assert!(stack.calls.try_recv().is_err());
        assert_eq!(stack.paper(1).await["title"], "My title");
        stack.undo(&split, 204).await;
    }
}

#[tokio::test]
async fn a_join_is_tagged_in_display_order_and_a_person_always_wins() {
    let mut stack = Stack::start().await;
    let split = stack.split().await;
    let join = stack
        .post(
            "arrange",
            json!({"action":"join","papers":[stack.revision(2).await,stack.revision(3).await],
        "order":[{"id":"3","page":2},{"id":"2","page":1},{"id":"3","page":1}]}),
        )
        .await;
    let task = stack.run(4);
    let call = stack.request().await;
    let words: Vec<_> = call
        .input
        .pages
        .iter()
        .map(|p| (p.number, p.lines[0].text.as_str()))
        .collect();
    assert_eq!(words, [(1, "Third"), (2, "First"), (3, "Second")]);
    let edit = stack.correct(4, "My title").await;
    call.answer("Better title", false);
    task.await.unwrap();
    assert_eq!(stack.paper(4).await["title"], "My title");
    stack.undo(&join, 409).await;
    stack.undo(&edit, 204).await;
    assert_eq!(stack.paper(4).await["title"], "Better title");
    stack.undo(&split, 409).await;
}

#[tokio::test]
async fn restoring_a_pending_part_requeues_it_without_replacing_the_request() {
    let mut stack = Stack::start().await;
    stack.split().await;
    let pool = stack.records.store.pool();
    let key = async || {
        sqlx::query_scalar::<_, String>("SELECT request_id FROM arranged_tagging WHERE filing_id=2")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let before = key().await;
    let removed = stack
        .post("arrange", json!({"action":"delete","paper":stack.revision(2).await}))
        .await;
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Done));
    assert!(stack.calls.try_recv().is_err());
    sqlx::query("DELETE FROM jobs WHERE kind='arranged' AND key='2'")
        .execute(&pool)
        .await
        .unwrap();
    stack.undo(&removed, 204).await;
    let jobs: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs WHERE kind='arranged' AND key='2'")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(jobs, 1);
    assert_eq!(key().await, before);
    let task = stack.run(2);
    let call = stack.request().await;
    let edit = stack.correct(2, "An edit").await;
    stack.undo(&edit, 204).await;
    call.answer("Now tagged", false);
    task.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "Now tagged");
}

#[tokio::test]
async fn retries_reuse_one_key_and_an_explicit_retag_issues_another() {
    let mut stack = Stack::start().await;
    let parts = stack.split().await;
    let task = stack.run(2);
    let first = stack.request().await;
    let key = first.key.clone();
    assert!(!first.input.again);
    first.answer("Temporary", true);
    assert!(matches!(task.await.unwrap(), Outcome::Later(_)));
    assert_eq!(stack.paper(2).await["title"], parts["papers"][0]["title"]);
    let retry = stack.run(2);
    let call = stack.request().await;
    assert!(call.input.again);
    assert_eq!(call.key, key);
    call.answer("Claude", false);
    retry.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "Claude");
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Done));
    assert!(stack.calls.try_recv().is_err());
    let slow = stack.run(3);
    let old = stack.request().await;
    let count = stack.records.store.outdate(false).await.unwrap();
    assert_eq!(count, 3);
    let task = stack.run(2);
    let fresh = stack.request().await;
    assert_ne!(fresh.key, key);
    fresh.answer("Away", true);
    task.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "Claude");
    let task = stack.run(2);
    let given_up = stack.request().await;
    given_up
        .send
        .send(Tagged {
            choices: vec![],
            paystub: None,
            by: crate::tagger::about(),
            guesses: vec![title("Rules")],
            retry: false,
            bill: None,
        })
        .unwrap();
    task.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "Claude");
    let task = stack.run(3);
    stack.request().await.answer("Newer", false);
    task.await.unwrap();
    old.answer("Late", false);
    slow.await.unwrap();
    assert_eq!(stack.paper(3).await["title"], "Newer");
}

#[tokio::test]
async fn a_correction_begun_before_the_answer_is_taken() {
    let mut stack = Stack::start().await;
    let split = stack.split().await;
    let seen = stack.revision(2).await["revision"].clone();
    let task = stack.run(2);
    stack.request().await.answer("Machine title", false);
    task.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "Machine title");
    let change = json!({"action":"correct","key":"title","revision":seen,"value":"My title","place":null});
    let said = stack.post("papers/2/changes", change).await;
    assert_eq!(stack.paper(2).await["title"], "My title");
    stack.undo(&said, 204).await;
    assert_eq!(stack.paper(2).await["title"], "Machine title");
    stack.undo(&split, 409).await;
}

#[tokio::test]
async fn a_part_waits_for_the_new_text_of_its_pages() {
    let mut stack = Stack::start().await;
    stack.split().await;
    let task = stack.run(2);
    stack.request().await.answer("Old text", false);
    task.await.unwrap();
    let pool = stack.records.store.pool();
    assert_eq!(stack.records.store.outdate(true).await.unwrap(), 3);
    assert!(matches!(stack.run(2).await.unwrap(), Outcome::Later(_)));
    assert!(stack.calls.try_recv().is_err());
    sqlx::raw_sql(
        "INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'new','2',3,now(),now());
         INSERT INTO pages(reading_id,number,text,layout)
            SELECT 2,number,'New',jsonb_set(layout,'{lines,0,text}','\"New\"') FROM pages WHERE reading_id=1;
         INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(2,'new','2',now());",
    )
    .execute(&pool)
    .await
    .unwrap();
    let task = stack.run(2);
    let call = stack.request().await;
    assert_eq!(call.input.pages[0].lines[0].text, "New");
    call.answer("New text", false);
    task.await.unwrap();
    assert_eq!(stack.paper(2).await["title"], "New text");
}

#[tokio::test]
async fn a_new_text_repairs_the_lines_beside_an_answer_of_sonnet_and_nothing_else() {
    for (text, repaired) in [
        (
            "Corner Shop\nReceipt\nGarden hose $19.90\nSales Tax $2.07\nTotal $21.97",
            true,
        ),
        // Two lines can be the one that a person said yes to, so it would count twice.
        (
            "Corner Shop\nReceipt\nGarden hose $17.83\nTwine $2.07\nSales Tax $2.07\nTotal $21.97",
            false,
        ),
        ("Corner Shop\nJATOT", false),
    ] {
        let mut stack = Stack::start().await;
        let pool = stack.records.store.pool();
        let now = stack.records.store.now().await.unwrap();
        // The bad text had the tax on another row.
        let tax = itemized(&[("Sales Tax", 207, 1, 60)], 2197);
        stack.records.store.add_guesses(1, &tax, now).await.unwrap();
        sqlx::raw_sql(
            "INSERT INTO arranged_tagging(filing_id,finished_at,tagger,version,line_tagging,line_pages)
             SELECT id,now(),'sonnet','1',tagging,total FROM visible_papers WHERE id=1;
             INSERT INTO arranged_guesses VALUES(1,'title','found','By Sonnet',NULL,0.9),
                (1,'kind','found','Receipt',NULL,0.9),(1,'amount','found','USD21.97',NULL,0.9);
             INSERT INTO paper_rereads(filing_id,model,finished_at,used,changes) VALUES(1,'sonnet',now(),true,'{}')",
        )
        .execute(&pool)
        .await
        .unwrap();
        let yes = json!({"action":"correct","key":"line:1","value":"USD2.07","place":null,
            "revision":stack.revision(1).await["revision"]});
        stack.post("papers/1/changes", yes).await;
        stack.records.store.read_again(&[1]).await.unwrap();
        assert!(
            matches!(stack.run(1).await.unwrap(), Outcome::Later(_)),
            "the text is not there yet"
        );
        assert_eq!(names(&stack.paper(1).await), ["Sales Tax"]);
        sqlx::raw_sql(
            "INSERT INTO readings(paper_id,reader,version,total,started_at,finished_at) VALUES(1,'new','2',3,now(),now());
             INSERT INTO pages(reading_id,number,text,layout) SELECT 2,number,text,layout FROM pages WHERE reading_id=1",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("UPDATE pages SET layout=$1 WHERE reading_id=2 AND number=1")
            .bind(sqlx::types::Json(crate::api::tests::page(1, text)))
            .execute(&pool)
            .await
            .unwrap();
        assert!(matches!(stack.run(1).await.unwrap(), Outcome::Done));
        assert!(stack.calls.try_recv().is_err(), "Claude is not asked");
        let paper = stack.paper(1).await;
        assert_eq!(
            (&paper["title"], &paper["amount"]),
            (&json!("By Sonnet"), &json!("USD21.97"))
        );
        if repaired {
            assert_eq!(names(&paper), ["Garden hose", "Sales Tax"]);
        } else {
            assert_eq!(names(&paper), ["Sales Tax"], "what a person said stays");
        }
        let tax = paper["lines"].as_array().unwrap().last().unwrap();
        assert_eq!(
            (&tax["key"], &tax["amount"]["corrected"]),
            (&json!("line:1"), &json!(true))
        );
        assert!(matches!(stack.run(1).await.unwrap(), Outcome::Done));
        assert!(stack.calls.try_recv().is_err());
    }
}

#[tokio::test]
async fn a_page_that_claude_does_not_see_keeps_its_lines() {
    let mut stack = Stack::start().await;
    let whole = itemized(&[("Wellness exam", 5800, 1, 3), ("Rabies vaccine", 2400, 3, 3)], 8200);
    let now = stack.records.store.now().await.unwrap();
    stack.records.store.add_guesses(1, &whole, now).await.unwrap();
    let small_print = crate::api::tests::page(2, &vec!["Terms and conditions ".repeat(5); 60].join("\n"));
    sqlx::query("UPDATE pages SET layout=$1 WHERE number=2")
        .bind(sqlx::types::Json(small_print))
        .execute(&stack.records.store.pool())
        .await
        .unwrap();
    stack.split().await;
    stack
        .post(
            "arrange",
            json!({
                "action":"join","papers":[stack.revision(2).await,stack.revision(3).await],
                "order":[{"id":"2","page":1},{"id":"3","page":1},{"id":"3","page":2}]
            }),
        )
        .await;
    for (total, lines) in [(8200, 2), (5800, 1)] {
        let task = stack.run(4);
        let request = stack.request().await;
        request.send.send(itemized(&[("Exam", 5800, 1, 3)], total)).unwrap();
        task.await.unwrap();
        assert_eq!(names(&stack.paper(4).await), ["Exam", "Rabies vaccine"][..lines]);
        stack.records.store.outdate(false).await.unwrap();
    }
}
