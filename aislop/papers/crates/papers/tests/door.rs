//! The real program with a sign-in, how it starts with wrong settings, and what it writes down. Needs TEST_DATABASE_URL.

use reqwest::{
    Client, RequestBuilder, StatusCode,
    multipart::{Form, Part},
    redirect::Policy,
};
use serde_json::json;
use sign_in::stand_in::{CLIENT_ID, CLIENT_SECRET, Google};
use sqlx::PgPool;
use std::{
    fs,
    process::{Child, Command, Output, Stdio},
    time::{Duration, Instant},
};

const DEMO: &str = "demo@example.com";
const STRANGER: &str = "stranger@example.com";

async fn database(name: &str) -> String {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL");
    let schema = format!("program_{name}_{}", std::process::id());
    let pool = PgPool::connect(&url).await.unwrap();
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
        .execute(&pool)
        .await
        .unwrap();
    let join = if url.contains('?') { '&' } else { '?' };
    format!("{url}{join}options=-csearch_path%3D{schema}")
}

struct Program {
    folder: tempfile::TempDir,
    database: String,
    port: u16,
}

impl Program {
    async fn new(name: &str) -> Self {
        let folder = tempfile::tempdir().unwrap();
        for part in ["originals", "site", "site/assets"] {
            fs::create_dir(folder.path().join(part)).unwrap();
        }
        fs::write(folder.path().join("site/index.html"), "the screens").unwrap();
        fs::write(folder.path().join("site/assets/app.js"), "the script").unwrap();
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        Self {
            folder,
            database: database(name).await,
            port,
        }
    }

    fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    fn run(&self, what: &str, settings: &[(&str, &str)]) -> Child {
        Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg(what)
            .env_clear()
            .env("DATABASE_URL", &self.database)
            .env("PAPERS_LISTEN", format!("127.0.0.1:{}", self.port))
            .env("PAPERS_FOLDER", self.folder.path().join("originals"))
            .env("PAPERS_WEB", self.folder.path().join("site"))
            .envs(settings.iter().copied())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap()
    }

    async fn start(&self, settings: &[(&str, &str)]) -> Child {
        let child = self.run("api", settings);
        let start = Instant::now();
        while reqwest::get(format!("{}/healthz", self.origin())).await.is_err() {
            assert!(start.elapsed() < Duration::from_secs(20), "it does not start");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        child
    }
}

/// Everything it wrote.
fn end(mut child: Child) -> String {
    let _ = child.kill();
    text(&child.wait_with_output().unwrap())
}

fn text(output: &Output) -> String {
    String::from_utf8_lossy(&[&*output.stdout, &*output.stderr].concat()).into_owned()
}

fn cookie(answer: &reqwest::Response) -> String {
    let cookie = answer.headers()["set-cookie"].to_str().unwrap();
    cookie.split(';').next().unwrap().to_owned()
}

fn location(answer: &reqwest::Response) -> String {
    answer.headers()["location"].to_str().unwrap().to_owned()
}

#[tokio::test]
async fn correct_needs_the_preview_and_the_screen_can_undo_it() {
    let program = Program::new("correct").await;
    let server = program.start(&[("PAPERS_LOCAL", "1")]).await;
    let pool = PgPool::connect(&program.database).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO papers(sha256) VALUES('sample');
         INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',1,'sample.pdf','application/pdf');
         INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','1',1,now());
         INSERT INTO pages(reading_id,number,text,layout) VALUES(1,1,'Example','{}');
         INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'test','1',now());
         INSERT INTO corrections(paper_id,home,field,value) VALUES(1,'home','amount','EUR6.30')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_papers"))
            .args(["correct", "1"])
            .args(args)
            .env_clear()
            .env("DATABASE_URL", &program.database)
            .env("PAPERS_FOLDER", program.folder.path().join("originals"))
            .output()
            .unwrap()
    };
    let api = format!("{}/api/v1", program.origin());
    let paper = || async {
        reqwest::get(format!("{api}/papers/1"))
            .await
            .unwrap()
            .json::<serde_json::Value>()
            .await
            .unwrap()
    };
    let before = paper().await;
    let preview = |field: &str, value: &str| {
        let output = run(&[field, value]);
        assert!(output.status.success(), "{}", text(&output));
        text(&output).split_once("--apply ").unwrap().1.trim().to_owned()
    };
    let amount = preview("amount", "GBP8.40");
    let kind = preview("kind", "Receipt");
    assert!(!run(&["amount", "8.40"]).status.success());
    assert!(!run(&["amount", "GBP8.41", "--apply", &amount]).status.success());
    assert!(!run(&["kind", "Receipt", "--apply", &amount]).status.success());
    assert_eq!(before, paper().await);
    let changed = run(&["amount", "GBP8.40", "--apply", &amount]);
    assert!(changed.status.success(), "{}", text(&changed));
    assert!(!run(&["kind", "Receipt", "--apply", &kind]).status.success());
    let after = paper().await;
    assert_eq!(after["amount"], "GBP8.40");
    assert_eq!(after["fields"]["amount"]["unsure"], false);
    assert_ne!(before["revision"], after["revision"]);
    let token = text(&changed).split_once("Undo: ").unwrap().1.trim().to_owned();
    let undone = Client::new().post(format!("{api}/undo/{token}")).send().await.unwrap();
    assert_eq!(undone.status(), StatusCode::NO_CONTENT);
    assert_eq!(paper().await["fields"], before["fields"]);
    assert!(
        run(&["kind", "Receipt", "--apply", &preview("kind", "Receipt")])
            .status
            .success()
    );
    assert_eq!(paper().await["kind"], "Receipt");
    end(server);
}

#[tokio::test]
async fn batch_checks_every_original_and_revision_and_undo_is_atomic() {
    let program = Program::new("correct_batch").await;
    let server = program.start(&[("PAPERS_LOCAL", "1")]).await;
    let pool = PgPool::connect(&program.database).await.unwrap();
    sqlx::raw_sql(
        "INSERT INTO papers(sha256) SELECT repeat(n::text,64) FROM generate_series(1,3) n;
         INSERT INTO home_papers(home,paper_id,name,media_type) SELECT 'home',id,'sample.pdf','application/pdf' FROM papers ORDER BY id;
         INSERT INTO readings(paper_id,reader,version,total,started_at) SELECT id,'test','1',1,now() FROM papers ORDER BY id;
         INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'Example','{}' FROM readings;
         INSERT INTO taggings(reading_id,tagger,version,made_at) SELECT id,'test','1',now() FROM readings ORDER BY id;
         INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT id,'kind','found','Receipt',0.5 FROM taggings;
         INSERT INTO corrections(paper_id,home,field,value) VALUES(1,'home','amount','EUR6.30')",
    )
    .execute(&pool)
    .await
    .unwrap();
    let run = |args: &[&str], list: &serde_json::Value| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg("correct")
            .args(args)
            .env_clear()
            .env("DATABASE_URL", &program.database)
            .env("PAPERS_FOLDER", program.folder.path().join("originals"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), list).unwrap();
        child.wait_with_output().unwrap()
    };
    let payment = json!({"field":"kind","present":"Receipt","value":"Payment"});
    let list = json!([
        {"paper":2,"sha256":"2".repeat(64),"changes":[payment]},
        {"paper":1,"sha256":"1".repeat(64),"changes":[payment,{"field":"amount","present":"EUR6.30","value":"EUR8.80"}]},
        {"paper":3,"sha256":"3".repeat(64),"changes":[{"field":"kind","present":"Letter","value":"Payment"}]}
    ]);
    let preview = || {
        let out = run(&["--batch"], &list);
        assert!(out.status.success(), "{}", text(&out));
        text(&out).split_once("--apply ").unwrap().1.trim().to_owned()
    };
    let stale = preview();
    let mut wrong = list.clone();
    wrong[2]["sha256"] = json!("1".repeat(64));
    assert!(!run(&["--batch"], &wrong).status.success());
    wrong[2] = list[0].clone();
    assert!(!run(&["--batch"], &wrong).status.success());
    wrong[2] = json!({"paper":3,"sha256":"3".repeat(64),"changes":[payment]});
    assert!(!run(&["--batch", "--apply", &stale], &wrong).status.success());
    sqlx::query("UPDATE home_papers SET revision='changed' WHERE id=2")
        .execute(&pool)
        .await
        .unwrap();
    assert!(!run(&["--batch", "--apply", &stale], &list).status.success());
    let kinds = || async {
        sqlx::query_scalar::<_, String>("SELECT value FROM effective_fields WHERE field='kind' ORDER BY filing_id")
            .fetch_all(&pool)
            .await
            .unwrap()
    };
    let before = ["Receipt", "Receipt", "Receipt"];
    assert_eq!(kinds().await, before);
    let token = preview();
    let apply = || run(&["--batch", "--apply", &token], &list);
    let out = apply();
    assert!(out.status.success(), "{}", text(&out));
    assert!(!apply().status.success());
    assert_eq!(kinds().await, ["Payment", "Payment", "Receipt"]);
    assert!(token.starts_with("2-"));
    let other = json!([{"paper":1,"sha256":"1".repeat(64),"changes":[
        {"field":"date","present":null,"value":"2026-09-20"},
        {"field":"sender","present":null,"value":"Larch Bank"}]}]);
    let planned = run(&["--batch"], &other);
    let second = text(&planned).split_once("--apply ").unwrap().1.trim().to_owned();
    assert!(second.starts_with("2-"));
    assert!(run(&["--batch", "--apply", &second], &other).status.success());
    assert_eq!(
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM taggings")
            .fetch_one(&pool)
            .await
            .unwrap(),
        3
    );
    let undo = || run(&["--undo-batch", &token], &json!([]));
    assert!(undo().status.success());
    assert!(undo().status.success());
    assert_eq!(kinds().await, before);
    let fields = || async {
        sqlx::query_scalar::<_, String>("SELECT value FROM current_corrections WHERE filing_id=1 ORDER BY field")
            .fetch_all(&pool)
            .await
            .unwrap()
    };
    assert_eq!(fields().await, ["EUR6.30", "2026-09-20", "Larch Bank"]);
    assert!(run(&["--undo-batch", &second], &json!([])).status.success());
    assert_eq!(fields().await, ["EUR6.30"]);
    let next = preview();
    assert!(run(&["--batch", "--apply", &next], &list).status.success());
    sqlx::query("INSERT INTO corrections(paper_id,home,field,value) VALUES(2,'home','kind','Payment')")
        .execute(&pool)
        .await
        .unwrap();
    assert!(!run(&["--undo-batch", &next], &json!([])).status.success());
    assert_eq!(kinds().await, ["Payment", "Payment", "Receipt"]);
    end(server);
}

#[tokio::test]
async fn noncharges_keep_printed_prices_and_undo_together() {
    let program = Program::new("noncharges").await;
    let server = program.start(&[("PAPERS_LOCAL", "1")]).await;
    let pool = PgPool::connect(&program.database).await.unwrap();
    sqlx::raw_sql(
        r#"INSERT INTO papers(sha256) VALUES(repeat('a',64));
        INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',1,'tea.pdf','application/pdf');
        INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','1',1,now());
        INSERT INTO pages(reading_id,number,text,layout) VALUES(1,1,'Tea 8.00 Subtotal 8.00 Tax 1.00 Paid by card -7.00 Total 9.00','{}');
        INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'test','1',now());
        INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES
          (1,'kind','found','Receipt',1),(1,'amount','found','EUR9.00',1);
        INSERT INTO bills(tagging_id,currency,unread,sure) VALUES(1,'EUR','[]',true);
        INSERT INTO lines(paper_id,place,amount_place)
          SELECT 1,p,p FROM generate_series(1,4),
          (VALUES ('{"page":1,"quad":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p);
        INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
          SELECT 1,id,id,'item',n,a,place,amount_place FROM lines JOIN
          (VALUES (1,'Tea',800),(2,'Subtotal',800),(3,'Tax',100),(4,'Paid by card',-700)) t(id,n,a) USING(id)"#,
    ).execute(&pool).await.unwrap();
    let run = |args: &[&str], entry: &serde_json::Value| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg("correct")
            .args(args)
            .env_clear()
            .env("DATABASE_URL", &program.database)
            .env("PAPERS_FOLDER", program.folder.path().join("originals"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), &json!([entry])).unwrap();
        child.wait_with_output().unwrap()
    };
    let inspect = || {
        let out = run(&["--inspect-batch"], &json!(1));
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()["papers"]["1"].clone()
    };
    let before = inspect();
    let mut entry = json!({"paper":1,"sha256":"a".repeat(64),"changes":[],"noncharges":[
        {"key":"line:2","present":"EUR8.00","kind":"subtotal","quote":"Subtotal 8.00"},
        {"key":"line:4","present":"EUR-7.00","kind":"payment","quote":"Paid by card -7.00"}
    ]});
    let preview = run(&["--batch"], &entry);
    assert!(preview.status.success(), "{}", text(&preview));
    let token = text(&preview).split_once("--apply ").unwrap().1.trim().to_owned();
    assert!(token.starts_with("2-"));
    entry["noncharges"][1]["quote"] = json!("Not printed");
    assert!(!run(&["--batch", "--apply", &token], &entry).status.success());
    entry["noncharges"][1]["quote"] = json!("Paid by card -7.00");
    assert!(run(&["--batch", "--apply", &token], &entry).status.success());
    let after = inspect();
    assert_eq!(after["unsure"], json!([]));
    assert_eq!(after["lines"], before["lines"]);
    assert_eq!(after["amount"], before["amount"]);
    assert_eq!(after["noncharges"], json!({"line:2":"subtotal","line:4":"payment"}));
    assert!(!run(&["--batch", "--apply", &token], &entry).status.success());
    assert!(run(&["--undo-batch", &token], &entry).status.success());
    assert_eq!(inspect()["unsure"], before["unsure"]);
    entry["noncharges"].as_array_mut().unwrap().pop();
    assert!(text(&run(&["--batch"], &entry)).contains("does not add up"));
    end(server);
}

#[tokio::test]
async fn batch_confirms_only_open_questions_and_checks_a_line_against_the_whole_bill() {
    let program = Program::new("confirm_field").await;
    let server = program.start(&[("PAPERS_LOCAL", "1")]).await;
    let pool = PgPool::connect(&program.database).await.unwrap();
    sqlx::raw_sql(
        r#"INSERT INTO papers(sha256) VALUES(repeat('a',64));
        INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('home',1,'widget.pdf','application/pdf');
        INSERT INTO readings(paper_id,reader,version,total,started_at) VALUES(1,'test','1',1,now());
        INSERT INTO pages(reading_id,number,text,layout) VALUES(1,1,'Larch Widget','{}');
        INSERT INTO taggings(reading_id,tagger,version,made_at) VALUES(1,'test','1',now());
        INSERT INTO guesses(tagging_id,field,state,value,sure) VALUES
          (1,'kind','found','Receipt',1),(1,'amount','found','EUR7.00',1),
          (1,'due','found','2026-11-10',0.2),(1,'maker','found','Larch',0.2),(1,'title','missing',NULL,0);
        INSERT INTO bills(tagging_id,currency,unread,sure) VALUES(1,'EUR','[]',true);
        INSERT INTO lines(paper_id,place,amount_place)
          SELECT 1,p,p FROM generate_series(1,2),
          (VALUES ('{"page":1,"quad":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p);
        UPDATE guesses SET place=(SELECT place FROM lines WHERE id=1) WHERE field='maker';
        INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
          SELECT 1,id,id,'item','Widget',CASE WHEN id=1 THEN 800 ELSE 100 END,place,amount_place FROM lines"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let run = |args: &[&str], entry: &serde_json::Value| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg("correct")
            .args(args)
            .env_clear()
            .env("DATABASE_URL", &program.database)
            .env("PAPERS_FOLDER", program.folder.path().join("originals"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), &json!([entry])).unwrap();
        child.wait_with_output().unwrap()
    };
    let save = |entry: &serde_json::Value| {
        let preview = run(&["--batch"], entry);
        assert!(preview.status.success(), "{}", text(&preview));
        let token = text(&preview).split_once("--apply ").unwrap().1.trim().to_owned();
        let result = run(&["--batch", "--apply", &token], entry);
        assert!(result.status.success(), "{}", text(&result));
        token
    };
    let mut entry = json!({"paper":1,"sha256":"a".repeat(64),"changes":[
        {"field":"maker","present":"Larch","value":"Larch","confirm":true},
        {"field":"kind","present":"Receipt","value":"Receipt","confirm":true},
        {"field":"title","present":"Untitled","value":"Untitled","confirm":true},
        {"field":"due","present":"2026-11-10","value":"2026-11-11"},
        {"field":"ends","present":null,"value":"2027-05"},
        {"field":"model","present":null,"value":"LX"}
    ]});
    assert!(text(&run(&["--batch"], &entry)).contains("not asked"));
    assert!(text(&run(&["--batch"], &entry)).contains("present value changed"));
    let fields = save(&entry);
    assert!(fields.starts_with("4-"));
    assert!(!text(&run(&["--batch"], &entry)).contains("--apply"));
    assert!(
        sqlx::query_scalar::<_, bool>("SELECT place IS NOT NULL FROM current_corrections WHERE field='maker'")
            .fetch_one(&pool)
            .await
            .unwrap()
    );
    entry["changes"][0]["value"] = json!("Beech");
    assert!(!run(&["--batch"], &entry).status.success());
    entry["changes"] = json!([]);
    entry["line"] = json!({"key":"line:2","present":"EUR1.00","value":"EUR-0.99"});
    assert!(text(&run(&["--batch"], &entry)).contains("does not add up"));
    entry["line"]["value"] = json!("USD-1.00");
    assert!(text(&run(&["--batch"], &entry)).contains("different currencies"));
    entry["line"]["value"] = json!("EUR-1.00");
    let line = save(&entry);
    assert!(run(&["--undo-batch", &fields], &entry).status.success());
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT value FROM current_line_corrections")
            .fetch_one(&pool)
            .await
            .unwrap(),
        "EUR-1.00"
    );
    assert!(run(&["--undo-batch", &line], &entry).status.success());
    assert!(!run(&["--inspect-page", "1", "2"], &entry).status.success());
    end(server);
}

#[tokio::test]
async fn batch_flips_only_whole_bills_and_undo_respects_newer_line_decisions() {
    let program = Program::new("flip_lines").await;
    let server = program.start(&[("PAPERS_LOCAL", "1")]).await;
    let pool = PgPool::connect(&program.database).await.unwrap();
    sqlx::raw_sql(
        r#"INSERT INTO papers(sha256) SELECT repeat(n::text,64) FROM generate_series(1,5) n;
        INSERT INTO home_papers(home,paper_id,name,media_type) SELECT 'home',id,'sample.pdf','application/pdf' FROM papers ORDER BY id;
        INSERT INTO readings(paper_id,reader,version,total,started_at) SELECT id,'test','1',1,now() FROM papers ORDER BY id;
        INSERT INTO pages(reading_id,number,text,layout) SELECT id,1,'Example','{}' FROM readings;
        INSERT INTO taggings(reading_id,tagger,version,made_at) SELECT id,'test','1',now() FROM readings ORDER BY id;
        INSERT INTO guesses(tagging_id,field,state,value,sure) SELECT id,'kind','found','Receipt',1 FROM taggings;
        INSERT INTO bills(tagging_id,currency,unread,sure) SELECT id,'EUR','[]',true FROM taggings;
        INSERT INTO lines(paper_id,place,amount_place)
          SELECT id,p,p FROM papers,generate_series(1,4) n,
          (VALUES ('{"page":1,"quad":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb)) boxes(p) ORDER BY id,n;
        INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,amount,place,amount_place)
          SELECT paper_id,n,id,k,k,price,place,amount_place FROM lines
          JOIN (VALUES(1,'item',800),(2,'tax',75),(3,'discount',-100),(4,'fee',25)) t(n,k,price)
          ON n=(id-1)%4+1"#,
    )
    .execute(&pool)
    .await
    .unwrap();
    let run = |args: &[&str], input: &serde_json::Value| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_papers"))
            .arg("correct")
            .args(args)
            .env_clear()
            .env("DATABASE_URL", &program.database)
            .env("PAPERS_FOLDER", program.folder.path().join("originals"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(child.stdin.take().unwrap(), input).unwrap();
        child.wait_with_output().unwrap()
    };
    let entries = |flip: bool| {
        json!(
            (1..=4)
                .map(|id| {
                    let total = ["EUR-8.00", "EUR8.00", "EUR-8.01", "EUR-8.00"][id - 1];
                    let changes = if flip {
                        json!([])
                    } else {
                        json!([{"field":"amount","present":null,"value":total}])
                    };
                    json!({"paper":id,"sha256":id.to_string().repeat(64),"changes":changes,"flip_lines":flip})
                })
                .collect::<Vec<_>>()
        )
    };
    let preview = |input: &serde_json::Value| {
        let out = run(&["--batch"], input);
        assert!(out.status.success(), "{}", text(&out));
        text(&out).split_once("--apply ").unwrap().1.trim().to_owned()
    };
    let inspect = || {
        let out = run(&["--inspect-batch"], &json!([1, 2, 3, 4]));
        assert!(out.status.success(), "{}", text(&out));
        serde_json::from_slice::<serde_json::Value>(&out.stdout).unwrap()
    };
    let totals = entries(false);
    assert!(
        run(&["--batch", "--apply", &preview(&totals)], &totals)
            .status
            .success()
    );
    let before = inspect();
    let list = entries(true);
    let mut mixed = list.clone();
    mixed[0]["changes"] = json!([{"field":"sender","present":null,"value":"Larch"}]);
    assert!(!run(&["--batch"], &mixed).status.success());
    let token = preview(&list);
    assert!(token.starts_with("8-"));
    let apply = || run(&["--batch", "--apply", &token], &list);
    assert!(apply().status.success());
    assert!(!apply().status.success());
    let after = inspect();
    assert_eq!(before["other"], after["other"]);
    for key in ["unsure", "questions"] {
        assert_eq!(before[key].as_u64().unwrap(), after[key].as_u64().unwrap() + 2);
    }
    for id in ["1", "4"] {
        assert_eq!(before["papers"][id]["fields"], after["papers"][id]["fields"]);
    }
    let repeated = run(&["--batch"], &list);
    assert!(repeated.status.success());
    assert_eq!(text(&repeated).matches("already corrected").count(), 2);
    assert!(!text(&repeated).contains("--apply"));
    let first = &after["papers"]["1"];
    assert_eq!(first["amount"], "EUR-8.00");
    assert_eq!(first["lines"]["line:1"], "EUR-8.00");
    assert_eq!(first["lines"]["line:2"], "EUR-0.75");
    assert_eq!(first["lines"]["line:3"], "EUR1.00");
    assert_eq!(first["lines"]["line:4"], "EUR-0.25");
    assert_ne!(first["amount_at"], serde_json::Value::Null);
    assert_ne!(first["last_edit"], before["papers"]["1"]["last_edit"]);
    for id in ["2", "3"] {
        assert_eq!(before["papers"][id], after["papers"][id]);
    }
    let undo = |token: &str| run(&["--undo-batch", token], &json!([])).status.success();
    assert!(undo(&token));
    assert!(undo(&token));
    assert_eq!(inspect()["papers"]["1"]["lines"], before["papers"]["1"]["lines"]);
    assert!(!apply().status.success());
    let next = preview(&list);
    assert!(run(&["--batch", "--apply", &next], &list).status.success());
    sqlx::raw_sql(
        "WITH d AS (INSERT INTO decisions(filing_id,skipped_before,previous)
         SELECT id,skipped,revision FROM home_papers WHERE id=4 RETURNING token)
         INSERT INTO line_corrections(home,line_id,decision,value,printed) SELECT 'home',16,token,'EUR0.01',4 FROM d",
    )
    .execute(&pool)
    .await
    .unwrap();
    assert!(!undo(&next));
    assert_eq!(inspect()["papers"]["1"]["lines"], first["lines"]);
    end(server);
}

#[tokio::test]
async fn nothing_private_is_written_down() {
    let program = Program::new("log").await;
    let origin = program.origin();
    let google = Google::start("127.0.0.1:0", &[DEMO, STRANGER]).await.unwrap();
    let settings = [
        ("PUBLIC_URL", &*origin),
        ("OIDC_ISSUER", google.issuer()),
        ("OIDC_CLIENT_ID", CLIENT_ID),
        ("OIDC_CLIENT_SECRET", CLIENT_SECRET),
        ("SIGN_IN_EMAILS", DEMO),
    ];
    let running = program.start(&settings).await;
    let client = Client::builder().redirect(Policy::none()).build().unwrap();
    for path in [
        "/",
        "/index.html",
        "/library",
        "/assets/app.js",
        "/assets/",
        "/nothing",
        "/api/v1/catalog",
    ] {
        let answer = client.get(format!("{origin}{path}")).send().await.unwrap();
        assert_eq!(answer.status(), StatusCode::UNAUTHORIZED, "{path}");
        assert!(answer.headers().contains_key("content-security-policy"));
        assert_eq!(answer.text().await.unwrap(), r#"{"error":"Sign in to see papers"}"#);
    }
    let mut secrets: Vec<String> = [DEMO, STRANGER, CLIENT_SECRET, "Xylotherapy"].map(str::to_owned).into();
    let mut session = String::new();
    for (account, status) in [(STRANGER, 403), (DEMO, 303)] {
        let begun = client.get(format!("{origin}/auth/sign-in")).send().await.unwrap();
        let approved = client
            .get(format!("{}&account={account}", location(&begun)))
            .send()
            .await
            .unwrap();
        let back = location(&approved);
        let landed = client.get(&back).header("cookie", cookie(&begun)).send().await.unwrap();
        assert_eq!(landed.status(), status);
        secrets.extend(
            back.split(['?', '&'])
                .skip(1)
                .take(2)
                .map(|pair| pair.split_once('=').unwrap().1.to_owned()),
        );
        session = cookie(&landed);
    }
    let with = |request: RequestBuilder| request.header("cookie", &session).header("origin", &origin).send();
    let api = |path: &str| format!("{origin}/api/v1/{path}");
    assert_eq!(
        with(client.get(&origin)).await.unwrap().text().await.unwrap(),
        "the screens"
    );
    let letter = fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/papers/rent-letter.pdf")).unwrap();
    let letter = Part::bytes(letter)
        .file_name("Xylotherapy.pdf")
        .mime_str("application/pdf")
        .unwrap();
    let sent = with(client.post(api("uploads")).multipart(Form::new().part("file", letter)))
        .await
        .unwrap();
    assert_eq!(sent.status(), 202);
    for (request, status) in [
        (client.get(api("search?q=Xylotherapy")), 405),
        (client.post(api("search")).json(&json!({"q": "Xylotherapy bill"})), 200),
        (client.post(api("search")).json(&json!({"Xylotherapy": 1})), 400),
        (client.get(api("papers/Xylotherapy")), 400),
        (client.post(api("undo/Xylotherapy%00")), 503),
        (client.post(format!("{origin}/auth/sign-out")), 204),
        (client.get(api("search?q=Xylotherapy")), 401),
    ] {
        let answer = with(request).await.unwrap();
        assert_eq!(answer.status(), status);
        if status >= 400 {
            assert!(!answer.text().await.unwrap().contains("Xylotherapy"));
        }
    }
    let written = end(running);
    secrets.push(session.split_once('=').unwrap().1.to_owned());
    assert_eq!(secrets.len(), 9);
    for secret in secrets {
        assert!(
            secret.len() > 10 && !written.contains(&secret),
            "{secret} is in:\n{written}"
        );
    }
    for event in [
        "event=signed-in login=1",
        "event=signed-out login=1",
        "refused: not on the list",
        "failed: 22021",
    ] {
        assert!(written.contains(event), "{event} is not in:\n{written}");
    }
}

#[tokio::test]
async fn it_stays_closed_when_the_settings_are_wrong() {
    let program = Program::new("settings").await;
    let origin = program.origin();
    let half = [
        ("PUBLIC_URL", "https://papers.example.com"),
        ("SIGN_IN_EMAILS", "somebody"),
        ("OIDC_CLIENT_ID", "id"),
    ];
    let empty = [("PUBLIC_URL", ""), ("PAPERS_LOCAL", ""), ("SIGN_IN_EMAILS", "")];
    for settings in [&half[..], &empty, &[("PAPERS_LOCAL", "true")]] {
        let running = program.start(settings).await;
        for path in ["/", "/api/v1/catalog", "/auth/sign-in", "/nothing"] {
            let answer = reqwest::get(format!("{origin}{path}")).await.unwrap();
            assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(
                answer.text().await.unwrap(),
                r#"{"error":"Sign-in is not set up, so papers is closed"}"#
            );
        }
        let written = end(running);
        assert!(written.contains("closed to everybody: OIDC_CLIENT_SECRET is missing"));
        assert!(!written.contains("somebody\n"));
    }

    let open = program
        .run("api", &[("PAPERS_LOCAL", "1"), half[0]])
        .wait_with_output()
        .unwrap();
    assert!(!open.status.success() && text(&open).contains("cannot be used together with PUBLIC_URL"));
    let local = program.start(&[("PAPERS_LOCAL", "1")]).await;
    assert_eq!(
        reqwest::get(format!("{origin}/api/v1/catalog")).await.unwrap().status(),
        StatusCode::OK
    );
    end(local);
    let ended = program.run("sign-out", &[]).wait_with_output().unwrap();
    assert!(ended.status.success() && text(&ended).contains("0 sessions ended"));
}
