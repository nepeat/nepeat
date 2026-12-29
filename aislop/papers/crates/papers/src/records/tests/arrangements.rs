use super::*;
use tokio::sync::{mpsc, oneshot};

struct Request {
    key: String,
    input: ToTag,
    send: oneshot::Sender<Tagged>,
}

impl Request {
    fn answer(self, value: &str, retry: bool) {
        self.send
            .send(Tagged {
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
