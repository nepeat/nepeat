use super::*;
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const VERIFIER: &str = "a-verifier-that-is-long-enough-for-the-protocol";
const BACK: &str = "https://chat.example.com/back";
const MANUAL: &[u8] = include_bytes!("../../../../tests/papers/manual.pdf");

#[tokio::test]
async fn admin_can_end_a_connection_but_its_token_is_never_admin() {
    let visitor = Papers::with_admins("admin_connection", Arc::new(Local::default()), Some(DEMO))
        .await
        .start();
    let session = visitor.sign_in().await;
    let (program, Tokens { access, refresh }) = visitor.connect(&session).await;
    response(visitor.ask(Method::GET, "/api/v1/admin").bearer_auth(&access), 401).await;
    let panel = response(
        visitor.ask(Method::GET, "/api/v1/admin").header("cookie", &session),
        200,
    )
    .await;
    let connection = &panel["people"][0]["connections"][0];
    assert_eq!(connection["name"], "catbot");
    let end = visitor
        .ask(Method::POST, "/api/v1/admin/action")
        .header("cookie", &session)
        .json(&json!({"action":"connection","id":connection["id"]}));
    assert_eq!(response(end, 200).await["count"], 1);
    response(visitor.mcp(&access, "ping", json!({})), 401).await;
    response(visitor.refresh(&program, &refresh), 400).await;
}

fn challenge() -> String {
    BASE64.encode(Sha256::digest(VERIFIER))
}

struct Tokens {
    access: String,
    refresh: String,
}

impl Visitor {
    async fn register(&self) -> String {
        let program = json!({"client_name":"Chat","redirect_uris":[BACK],"token_endpoint_auth_method":"none"});
        let made = response(self.ask(Method::POST, "/oauth/register").json(&program), 201).await;
        assert!(made.get("client_secret").is_none());
        made["client_id"].as_str().unwrap().to_owned()
    }

    fn request(&self, program: &str) -> HashMap<&'static str, String> {
        [
            ("client_id", program.to_owned()),
            ("redirect_uri", BACK.into()),
            ("response_type", "code".into()),
            ("code_challenge", challenge()),
            ("code_challenge_method", "S256".into()),
            ("resource", format!("{}/mcp", self.origin)),
            ("scope", "papers offline_access".into()),
            ("state", "a \"state\"&<b>".into()),
        ]
        .into()
    }

    /// Says yes, and returns the address that the browser is led to.
    async fn answer(&self, session: &str, request: &HashMap<&str, String>, answer: &str) -> reqwest::Url {
        let mut form = request.clone();
        form.extend([("answer", answer.to_owned()), ("name", "cat\u{202e}bot".to_owned())]);
        let page = self
            .ask(Method::POST, "/oauth/authorize")
            .header("cookie", session)
            .form(&form);
        let page = page.send().await.unwrap();
        assert_eq!(page.status(), StatusCode::OK);
        let page = page.text().await.unwrap();
        let (_, to) = page.split_once("content=\"0;url=").unwrap();
        to.split('"').next().unwrap().replace("&amp;", "&").parse().unwrap()
    }

    async fn code(&self, session: &str, program: &str) -> String {
        let to = self.answer(session, &self.request(program), "allow").await;
        assert!(to.as_str().starts_with(BACK));
        let all: HashMap<_, _> = to.query_pairs().into_owned().collect();
        assert_eq!(all["state"], "a \"state\"&<b>");
        all["code"].clone()
    }

    fn exchange(&self, program: &str, more: &[(&str, &str)]) -> RequestBuilder {
        let resource = format!("{}/mcp", self.origin);
        let mut form = HashMap::from([("client_id", program), ("resource", &resource), ("redirect_uri", BACK)]);
        form.extend(more.iter().copied());
        self.client.post(format!("{}/oauth/token", self.origin)).form(&form)
    }

    fn redeem(&self, program: &str, code: &str) -> RequestBuilder {
        let form = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", VERIFIER),
        ];
        self.exchange(program, &form)
    }

    fn refresh(&self, program: &str, token: &str) -> RequestBuilder {
        self.exchange(program, &[("grant_type", "refresh_token"), ("refresh_token", token)])
    }

    async fn connect(&self, session: &str) -> (String, Tokens) {
        let program = self.register().await;
        let code = self.code(session, &program).await;
        let made = response(self.redeem(&program, &code), 200).await;
        assert_eq!(made["scope"], "papers");
        (program, tokens(&made))
    }

    fn mcp(&self, access: &str, method: &str, params: Value) -> RequestBuilder {
        let message = json!({"jsonrpc":"2.0","id":1,"method":method,"params":params});
        let request = self.client.post(format!("{}/mcp", self.origin)).bearer_auth(access);
        request.json(&message)
    }

    async fn call(&self, access: &str, tool: &str, arguments: Value) -> std::result::Result<Value, String> {
        let asked = self.mcp(access, "tools/call", json!({"name":tool,"arguments":arguments}));
        let result = &response(asked, 200).await["result"];
        let content = &result["content"][0];
        if content["type"] == "image" {
            return Ok(content.clone());
        }
        let text = content["text"].as_str().unwrap();
        if result["isError"] == true {
            return Err(text.to_owned());
        }
        Ok(serde_json::from_str(text).unwrap())
    }

    /// The ticket and the number of a new upload.
    async fn offer(&self, access: &str) -> (String, String) {
        let offer = self.call(access, "add_paper", json!({})).await.unwrap();
        (ticket(&offer["curl"]), offer["upload"].as_str().unwrap().to_owned())
    }

    fn send(&self, ticket: &str, files: &[&'static [u8]]) -> RequestBuilder {
        let mut form = Form::new();
        for file in files {
            form = form.part("file", Part::bytes(*file).file_name("a.pdf"));
        }
        let request = self.client.post(format!("{}/mcp/files", self.origin));
        request.bearer_auth(ticket).multipart(form)
    }
}

fn tokens(made: &Value) -> Tokens {
    let get = |name: &str| made[name].as_str().unwrap().to_owned();
    Tokens {
        access: get("access_token"),
        refresh: get("refresh_token"),
    }
}

fn ticket(curl: &Value) -> String {
    let (_, ticket) = curl.as_str().unwrap().split_once("Bearer ").unwrap();
    ticket[..43].to_owned()
}

async fn count(pool: &PgPool, table: &'static str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn receipt_versions_offer_one_digital_reading_and_file() {
    let papers = Papers::new("mcp_versions").await;
    seed(&papers.pool, "scan", &[page(1, "Carbon"), page(2, "Copy")], &[]).await;
    seed(&papers.pool, "one", &[page(1, "Web receipt")], &[]).await;
    sqlx::query("INSERT INTO receipt_versions VALUES(1,2)")
        .execute(&papers.pool)
        .await
        .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let list = visitor.call(&access, "list", json!({})).await.unwrap();
    assert_eq!(list["total"], 1);
    assert_eq!(list["papers"][0]["pages"], 1);
    let read = visitor
        .call(&access, "read_paper", json!({"paper":"1","from_page":1}))
        .await
        .unwrap();
    assert_eq!(read["scan_available"], true);
    assert_eq!(read["version"], "Digital");
    assert_eq!(read["text"][0]["text"], "Web receipt");
    let download = visitor
        .call(&access, "original_file", json!({"paper":"1"}))
        .await
        .unwrap();
    let url = format!("{}/mcp/files", visitor.origin);
    let file = visitor
        .client
        .get(url)
        .bearer_auth(ticket(&download["curl"][0]))
        .send()
        .await
        .unwrap();
    assert_eq!(file.bytes().await.unwrap(), MANUAL);
}

#[tokio::test]
async fn listing_an_interval_keeps_the_precision_of_overlapping_dates() {
    let papers = Papers::new("mcp_periods").await;
    for date in ["2023", "2023-04", "2023-04-20", "2023-03"] {
        let guess = crate::wire::Guess {
            field: crate::wire::Field::Date,
            state: crate::wire::State::Found,
            value: Some(date.into()),
            sure: 1.,
            place: None,
        };
        seed(&papers.pool, date, &[page(1, "Manual")], &[guess]).await;
    }
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let list = visitor
        .call(&access, "list", json!({"from":"2023-04-15","to":"2023-04-25"}))
        .await
        .unwrap();
    let dates: Vec<_> = list["papers"].as_array().unwrap().iter().map(|p| &p["date"]).collect();
    assert_eq!(dates, ["2023-04-20", "2023-04", "2023"]);
    let read = visitor.call(&access, "read_paper", json!({"paper":"2"})).await.unwrap();
    assert_eq!(read["date"], "2023-04");
}

#[tokio::test]
async fn a_list_places_undated_papers_by_their_upload_and_does_not_call_that_their_date() {
    let papers = Papers::new("mcp_added").await;
    for n in 1..=40 {
        let guess = crate::wire::Guess {
            field: crate::wire::Field::Date,
            state: crate::wire::State::Found,
            value: Some(format!("2023-04-{:02}", n / 2 + 1)),
            sure: 1.,
            place: None,
        };
        let guesses = if n % 2 == 0 { vec![guess] } else { vec![] };
        let id = seed(&papers.pool, &n.to_string(), &[page(1, "Letter")], &guesses).await;
        sqlx::query("UPDATE papers SET arrived_at=make_timestamptz(2023,4,$2,20,0,0,'UTC') WHERE id=$1")
            .bind(id)
            .bind(n / 2 + 1)
            .execute(&papers.pool)
            .await
            .unwrap();
    }
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let list = async |arguments| visitor.call(&access, "list", arguments).await.unwrap();
    let mut days = vec![];
    for (page, size) in [(1, 25), (2, 15)] {
        let answer = list(json!({"page":page})).await;
        assert_eq!((&answer["total"], &answer["more"]), (&json!(40), &json!(page == 1)));
        let papers = answer["papers"].as_array().unwrap();
        assert_eq!(papers.len(), size);
        for paper in papers {
            assert!(paper.get("date").is_some() != paper.get("added").is_some(), "{paper}");
            days.push(
                paper
                    .get("date")
                    .unwrap_or(&paper["added"])
                    .as_str()
                    .unwrap()
                    .to_owned(),
            );
        }
    }
    assert!(days.is_sorted_by(|a, b| a >= b), "{days:?}");
    let some = list(json!({"from":"2023-04-05","to":"2023-04-06"})).await;
    assert_eq!(some["total"], 4);
    sqlx::raw_sql("INSERT INTO email_days(filing_id,day) VALUES(1,'2022-12-03'),(2,'2022-12-03')")
        .execute(&pool)
        .await
        .unwrap();
    let some = list(json!({"to":"2022-12-31"})).await;
    assert_eq!(some["total"], 1);
    let paper = &some["papers"][0];
    assert_eq!(
        (&paper["id"], &paper["emailed"], paper.get("date")),
        (&json!("1"), &json!("2022-12-03"), None)
    );
}

#[tokio::test]
async fn an_assistant_finds_postcards_and_reads_the_full_message() {
    let papers = Papers::new("mcp_postcard").await;
    let input = crate::wire::ToTag {
        known: vec![],
        pages: vec![page(
            1,
            "Chaos Post\n40C3\n88MOONBEAM0000TEST99\nTo: Mira DECT 1234\nFrom: Robin\nMessage: Hi\nSee you there!",
        )],
        total: 1,
        arrived: "2026-12-29".parse().unwrap(),
        home_currency: "USD".into(),
        again: false,
        images: vec![],
    };
    let guesses = crate::tagger::answer(&input).guesses;
    seed(&papers.pool, "card", &[page(1, "Photo")], &guesses).await;
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let call = |tool, arguments| visitor.call(&access, tool, arguments);
    let listed = call("list", json!({"kind":"Postcard"})).await.unwrap();
    assert_eq!(listed["papers"][0]["recipient"], "Mira DECT 1234");
    assert_eq!(listed["papers"][0]["sender"], "Robin");
    let read = call("read_paper", json!({"paper":"1"})).await.unwrap();
    assert_eq!(read["message"], "Hi\nSee you there!");
    assert_eq!(read["tracking"], "88MOONBEAM0000TEST99");
    assert_eq!(read["event"], "40C3");
    for query in ["postcards", "88MOONBEAM0000TEST99", "Mira", "40C3"] {
        let hits = call("search", json!({"query":query})).await.unwrap();
        assert_eq!(hits["papers"][0]["id"], "1", "{query}: {hits}");
    }
}

#[tokio::test]
async fn an_assistant_gets_paystub_rows_only_on_the_paper() {
    let papers = Papers::new("mcp_paystub").await;
    let input = crate::wire::ToTag {
        known: vec![],
        pages: vec![page(
            1,
            "Paystub\nEmployer: Moon Station\nPay Date: 2026-03-20\nGross Pay $200.00\nNet Pay $165.00\nDirect Deposit $165.00",
        )],
        total: 1,
        arrived: "2026-12-29".parse().unwrap(),
        home_currency: "USD".into(),
        again: false,
        images: vec![],
    };
    let answer = crate::tagger::answer(&input);
    seed(&papers.pool, "paystub", &input.pages, &answer.guesses).await;
    let stub = json!({"start":"2026-03-01","end":"2026-03-14","adp":true,"failed":[],
        "rows":[{"group":"earnings","name":"Regular","hours":"8.00","rate":"25.00","current":"USD200.00"}]});
    sqlx::query("UPDATE taggings SET paystub=$1")
        .bind(&stub)
        .execute(&papers.pool)
        .await
        .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let call = |tool, arguments| visitor.call(&access, tool, arguments);
    let listed = call("list", json!({"kind":"Paystub"})).await.unwrap();
    let card = &listed["papers"][0];
    assert_eq!(card["date"], "2026-03-20");
    assert_eq!(card["gross"], "USD200.00");
    assert_eq!(card["amount"], "USD165.00");
    assert!(card.get("paystub").is_none());
    let read = call("read_paper", json!({"paper":"1"})).await.unwrap();
    assert_eq!(read["paystub"], stub);
    assert!(read.get("bill_lines").is_none());
}

#[tokio::test]
async fn an_assistant_finds_and_reads_the_papers_of_this_home() {
    let papers = Papers::new("mcp_read").await;
    let bill = "Dental cleaning\nTotal 286.40";
    let guess = |field, value: &str| crate::wire::Guess {
        field,
        state: crate::wire::State::Found,
        value: Some(value.into()),
        sure: 1.,
        place: None,
    };
    use crate::wire::Field;
    let guesses = [
        guess(Field::Title, "Dental bill"),
        guess(Field::Kind, "Bill"),
        guess(Field::Sender, "River Dental"),
        guess(Field::Date, "2026-12-01"),
    ];
    seed(&papers.pool, "one", &[page(1, bill), page(2, "Second page")], &guesses).await;
    sqlx::query("UPDATE home_papers SET description='**Reimbursed**' WHERE id=1")
        .execute(&papers.pool)
        .await
        .unwrap();
    seed(&papers.pool, "foreign", &[page(1, "Dental secret")], &guesses).await;
    sqlx::query("UPDATE home_papers SET home='other' WHERE id=2")
        .execute(&papers.pool)
        .await
        .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;

    let hello = visitor.mcp(&access, "initialize", json!({"protocolVersion":"2025-06-18"}));
    assert_eq!(response(hello, 200).await["result"]["protocolVersion"], "2025-06-18");
    let newer = visitor
        .mcp(&access, "server/discover", json!({}))
        .header("mcp-protocol-version", "2026-07-28");
    assert_eq!(newer.send().await.unwrap().status(), 400);
    let listed = response(visitor.mcp(&access, "tools/list", json!({})), 200).await;
    let names: Vec<_> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| &tool["name"])
        .collect();
    assert_eq!(
        names,
        [
            "search",
            "list",
            "read_paper",
            "page_picture",
            "original_file",
            "add_paper",
            "upload_status"
        ]
    );
    for tool in listed["result"]["tools"].as_array().unwrap() {
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }

    let call = |tool, arguments| visitor.call(&access, tool, arguments);
    let found = call("search", json!({"query":"dental cleaning"})).await.unwrap();
    assert_eq!((&found["total"], &found["more"]), (&json!(1), &json!(false)));
    let hit = &found["papers"][0];
    assert_eq!((&hit["id"], &hit["title"]), (&json!("1"), &json!("Dental bill")));
    assert_eq!(hit["passages"][0]["page"], 1);
    assert!(!found.to_string().contains("secret"));
    let by_description = call("search", json!({"query":"reimbursed"})).await.unwrap();
    assert_eq!(by_description["papers"][0]["in_description"], true);
    let close = call("search", json!({"query":"dental spaceship"})).await.unwrap();
    assert_eq!(close["papers"][0]["off"], "Missing: spaceship");

    for (filter, total) in [
        (json!({}), 1),
        (
            json!({"kind":"Bill","sender":"river","from":"2026-12-01","to":"2026-12-01"}),
            1,
        ),
        (json!({"kind":"Letter"}), 0),
        (json!({"sender":"ocean"}), 0),
        (json!({"from":"2026-12-02"}), 0),
        (json!({"to":"2026-11-30"}), 0),
    ] {
        let listed = call("list", filter.clone()).await.unwrap();
        assert_eq!(listed["total"], total, "{filter}");
    }
    assert_eq!(call("list", json!({"page":2})).await.unwrap()["papers"], json!([]));

    let read = call("read_paper", json!({"paper":"1"})).await.unwrap();
    assert_eq!(read["description"], "**Reimbursed**");
    assert_eq!((&read["sender"], read.get("text")), (&json!("River Dental"), None));
    let read = call("read_paper", json!({"paper":"1","from_page":1,"to_page":900}))
        .await
        .unwrap();
    assert_eq!(read["text"].as_array().unwrap().len(), 2);
    assert!(read["text"][0]["text"].as_str().unwrap().contains("286.40"));
    let picture = call("page_picture", json!({"paper":"1","page":2})).await.unwrap();
    assert_eq!(
        (&picture["mimeType"], &picture["data"]),
        (&json!("image/jpeg"), &json!("bGFyZ2U="))
    );

    for paper in ["2", "999", "one", ""] {
        for (tool, more) in [
            ("read_paper", json!({"from_page":1})),
            ("page_picture", json!({"page":1})),
            ("original_file", json!({})),
        ] {
            let mut arguments = more;
            arguments["paper"] = json!(paper);
            assert_eq!(
                call(tool, arguments).await.unwrap_err(),
                "No such paper, page or job",
                "{tool} {paper}"
            );
        }
    }
    for (tool, arguments) in [
        ("list", json!({"home":"other"})),
        ("search", json!({})),
        ("list", json!({"from":"yesterday"})),
        ("delete_paper", json!({"paper":"1"})),
    ] {
        call(tool, arguments).await.unwrap_err();
    }

    let original = ticket(&call("original_file", json!({"paper":"1"})).await.unwrap()["curl"][0]);
    let files = format!("{}/mcp/files", visitor.origin);
    let fetch = || visitor.client.get(&files).bearer_auth(&original);
    response(visitor.send(&original, &[MANUAL]), 401).await;
    let file = fetch().send().await.unwrap();
    assert_eq!(
        (file.status(), &file.headers()["content-type"]),
        (StatusCode::OK, &"application/pdf".parse().unwrap())
    );
    assert_eq!(file.bytes().await.unwrap(), MANUAL);
    response(fetch(), 401).await;
}

#[tokio::test]
async fn an_assistant_can_get_one_uploaded_photo_once() {
    let folder = tempfile::tempdir().unwrap();
    let store = Arc::new(crate::files::Folder(folder.path().into()));
    let papers = Papers::with_files("mcp_photos", store).await;
    let front = include_bytes!("../../../../tests/papers/vet-bill.jpg");
    let back = include_bytes!("../../../../tests/papers/cn-water.jpg");
    let pdf = photos::from_pictures(&[front, back]).unwrap();
    seed(
        &papers.pool,
        &crate::files::sha256(&pdf),
        &[page(1, "A"), page(2, "B")],
        &[],
    )
    .await;
    let visitor = papers.start();
    let access = visitor.connect(&visitor.sign_in().await).await.1.access;
    let (upload, _) = visitor.offer(&access).await;
    response(visitor.send(&upload, &[front, back]), 202).await;
    let read = visitor.call(&access, "read_paper", json!({"paper":"1"})).await.unwrap();
    assert_eq!(read["photos"], json!([1, 2]));
    let ask = |page| visitor.call(&access, "original_file", json!({"paper":"1","page":page}));
    assert!(ask(3).await.is_err());
    let original = ticket(&ask(2).await.unwrap()["curl"][0]);
    let fetch = || {
        visitor
            .client
            .get(format!("{}/mcp/files", visitor.origin))
            .bearer_auth(&original)
    };
    assert_eq!(fetch().send().await.unwrap().bytes().await.unwrap().as_ref(), back);
    response(fetch(), 401).await;
}

#[tokio::test]
async fn an_assistant_can_request_one_long_page_and_see_when_it_was_kept_as_pages() {
    let folder = tempfile::tempdir().unwrap();
    let files = Arc::new(crate::files::Folder(folder.path().into()));
    let papers = Papers::with_files("mcp_long", files.clone()).await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let access = visitor.connect(&visitor.sign_in().await).await.1.access;
    let offer = visitor.call(&access, "add_paper", json!({})).await.unwrap();
    assert!(offer["long_page"].as_str().unwrap().contains("long_page=true"));
    let photo =
        || Part::bytes(include_bytes!("../../../../tests/papers/vet-bill.jpg").as_slice()).file_name("part.jpg");
    let form = Form::new()
        .text("long_page", "true")
        .part("file", photo())
        .part("file", photo());
    let send = visitor.client.post(format!("{}/mcp/files", visitor.origin));
    response(send.bearer_auth(ticket(&offer["curl"])).multipart(form), 202).await;
    let status = || visitor.call(&access, "upload_status", json!({"upload":offer["upload"]}));
    assert_eq!(status().await.unwrap(), json!({"state":"received","papers":[]}));
    let unsure = Router::new().route("/stitch", post(|| async { StatusCode::UNPROCESSABLE_ENTITY }));
    let reader = search_tests::listen(unsure).await;
    let upload = offer["upload"].as_str().unwrap();
    uploads::parts::make(&pool, files.as_ref(), Some((&Client::new(), &reader)), upload)
        .await
        .unwrap();
    assert_eq!(status().await.unwrap()["joined"], false);
}

#[tokio::test]
async fn an_assistant_adds_papers_and_no_more_than_the_limits() {
    let papers = Papers::new("mcp_add").await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let other = visitor.connect(&session).await.1.access;
    let mut uploads = vec![];
    for _ in 0..2 {
        let (ticket, upload) = visitor.offer(&access).await;
        let status = || visitor.call(&access, "upload_status", json!({"upload":upload}));
        assert_eq!(status().await.unwrap()["state"], "waiting for the file");
        let sent = response(visitor.send(&ticket, &[MANUAL]), 202).await;
        assert_eq!(sent, json!({"upload":upload,"state":"received"}));
        assert_eq!(status().await.unwrap()["state"], "received");
        response(visitor.send(&ticket, &[MANUAL]), 401).await;
        visitor
            .call(&other, "upload_status", json!({"upload":upload}))
            .await
            .unwrap_err();
        uploads.push(upload);
    }
    assert_eq!(
        (count(&pool, "home_papers").await, count(&pool, "uploads").await),
        (1, 2)
    );

    let (ticket, upload) = visitor.offer(&access).await;
    response(visitor.send(&ticket, &[MANUAL, MANUAL]), 400).await;
    let status = visitor
        .call(&access, "upload_status", json!({"upload":upload}))
        .await
        .unwrap();
    assert_eq!(status["papers"], Value::Null);
    let (ticket, _) = visitor.offer(&access).await;
    response(visitor.send(&ticket, &[b"<script>alert(1)</script>"]), 415).await;
    assert_eq!(count(&pool, "uploads").await, 2);

    let (late, _) = visitor.offer(&access).await;
    sqlx::query("UPDATE tickets SET made_at=now()-interval '16 minutes' WHERE taken_at IS NULL")
        .execute(&pool)
        .await
        .unwrap();
    response(visitor.send(&late, &[MANUAL]), 401).await;

    let (ticket, _) = visitor.offer(&access).await;
    sqlx::query("UPDATE tickets SET bytes=200000000 WHERE job=$1")
        .bind(&uploads[0])
        .execute(&pool)
        .await
        .unwrap();
    response(visitor.send(&ticket, &[MANUAL]), 202).await;
    let (ticket, _) = visitor.offer(&access).await;
    sqlx::query("UPDATE tickets SET bytes=$1 WHERE job=$2")
        .bind(3_000_000_000_i64 - MANUAL.len() as i64)
        .bind(&uploads[0])
        .execute(&pool)
        .await
        .unwrap();
    let refused = response(visitor.send(&ticket, &[MANUAL]), 429).await;
    assert_eq!(refused["error"], "3 GB an hour are the most. Go on later");
    let made = count(&pool, "tickets").await;
    sqlx::query(
        "INSERT INTO tickets(home,connection,ticket_hash)
         SELECT home,connection,sha256(n::text::bytea) FROM tickets,generate_series($1,599) AS n WHERE job=$2",
    )
    .bind(made + 1)
    .bind(&uploads[0])
    .execute(&pool)
    .await
    .unwrap();
    visitor.offer(&access).await;
    assert_eq!(count(&pool, "tickets").await, 600);
    let refused = visitor.call(&access, "add_paper", json!({})).await.unwrap_err();
    assert_eq!(refused, "600 papers an hour are the most. Go on later");
    visitor.offer(&other).await;

    let paper = visitor
        .ask(Method::GET, &format!("/api/v1/uploads/{}", uploads[0]))
        .header("cookie", &session);
    assert_eq!(response(paper, 200).await["state"], "waiting");
}

#[tokio::test]
async fn screen_uploads_are_read_before_an_assistants_backlog() {
    let folder = tempfile::tempdir().unwrap();
    let papers = Papers::with_files("mcp_priority", Arc::new(crate::files::Folder(folder.path().into()))).await;
    let queue = job_queue::Queue::new(papers.pool.clone());
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let (ticket, _) = visitor.offer(&access).await;
    response(visitor.send(&ticket, &[MANUAL]), 202).await;
    for i in 1..=2 {
        let mut pdf = MANUAL.to_vec();
        pdf.push(i);
        let form = Form::new().part("file", Part::bytes(pdf).file_name("desk.pdf"));
        let send = visitor.ask(Method::POST, "/api/v1/uploads").header("cookie", &session);
        response(send.multipart(form), 202).await;
    }
    for expected in ["2", "3", "1"] {
        let job = queue
            .take(&["paper"], std::time::Duration::from_secs(60))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(job.key, expected);
    }
    let photos = || {
        let photo =
            || Part::bytes(include_bytes!("../../../../tests/papers/vet-bill.jpg").as_slice()).file_name("part.jpg");
        Form::new()
            .text("long_page", "true")
            .part("file", photo())
            .part("file", photo())
    };
    let (ticket, _) = visitor.offer(&access).await;
    let send = visitor.client.post(format!("{}/mcp/files", visitor.origin));
    response(send.bearer_auth(ticket).multipart(photos()), 202).await;
    let send = visitor.ask(Method::POST, "/api/v1/uploads").header("cookie", &session);
    let desk = response(send.multipart(photos()), 202).await;
    let job = queue
        .take(&["join"], std::time::Duration::from_secs(60))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(desk["job"], job.key);
}

#[tokio::test]
async fn a_paper_says_through_which_connection_it_came_first() {
    let papers = Papers::new("mcp_through").await;
    seed(&papers.pool, "one", &[page(1, "By a person")], &[]).await;
    seed(&papers.pool, "two", &[page(1, "By an assistant")], &[]).await;
    sqlx::raw_sql(
        "INSERT INTO uploads(job,home,created,through) VALUES
            ('a','test',now()-interval '1 day',NULL),('b','test',now(),'catbot');
         INSERT INTO upload_parts VALUES('a',0,1),('b',0,1),('b',1,2)",
    )
    .execute(&papers.pool)
    .await
    .unwrap();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    for (id, through) in [(1, Value::Null), (2, json!("catbot"))] {
        let paper = visitor
            .ask(Method::GET, &format!("/api/v1/papers/{id}"))
            .header("cookie", &session);
        assert_eq!(response(paper, 200).await["through"], through);
    }
}

#[tokio::test]
async fn what_an_assistant_has_opens_nothing_else() {
    let papers = Papers::new("mcp_walls").await;
    seed(&papers.pool, "one", &[page(1, "Private")], &[]).await;
    let all = paths(&papers.app);
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let (_, Tokens { access, refresh }) = visitor.connect(&session).await;
    let (ticket, _) = visitor.offer(&access).await;
    let part = Regex::new(r"\{[^}]*\}").unwrap();
    for path in &all {
        if IN_FRONT.contains(&path.as_str()) {
            continue;
        }
        let address = part.replace_all(path, "1");
        for secret in [&access, &refresh, &ticket] {
            for method in [Method::GET, Method::POST] {
                let is_own = path == "/mcp" && *secret == access || path == "/mcp/files" && *secret == ticket;
                if is_own {
                    continue;
                }
                let bearer = visitor.ask(method.clone(), &address).bearer_auth(secret);
                assert_eq!(bearer.send().await.unwrap().status(), 401, "{method} {path}");
                let cookie = format!("__Host-papers={secret}");
                let cookie = visitor.ask(method.clone(), &address).header("cookie", cookie);
                assert_eq!(cookie.send().await.unwrap().status(), 401, "{method} {path}");
            }
        }
    }
    for path in ["/mcp", "/mcp/files"] {
        for method in [Method::GET, Method::POST, Method::PUT] {
            response(visitor.ask(method, path).header("cookie", &session), 401).await;
        }
    }
    let asked = visitor
        .client
        .post(format!("{}/mcp", visitor.origin))
        .send()
        .await
        .unwrap();
    assert_eq!(
        asked.headers()["www-authenticate"],
        *format!(
            "Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\", scope=\"papers\"",
            visitor.origin
        )
    );
    let elsewhere = visitor
        .mcp(&access, "ping", json!({}))
        .header("origin", "https://other.example.com");
    response(elsewhere, 403).await;
    response(visitor.mcp(&access, "ping", json!({})), 200).await;
}

#[tokio::test]
async fn only_a_person_who_says_yes_here_makes_a_connection() {
    let papers = Papers::new("oauth").await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let program = visitor.register().await;
    let good = visitor.request(&program);
    let address = |request: &HashMap<&str, String>| {
        let url = reqwest::Url::parse_with_params(&format!("{}/oauth/authorize", visitor.origin), request).unwrap();
        format!("{}?{}", url.path(), url.query().unwrap())
    };
    // Whoever is not signed in does that first, and comes back to the question.
    let session = visitor.sign_in_to(&address(&good)).await;
    let ask = |path: String| visitor.ask(Method::GET, &path).header("cookie", &session);
    let page = ask(address(&good)).send().await.unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    let policy = page.headers()["content-security-policy"].to_str().unwrap().to_owned();
    assert!(policy.contains("frame-ancestors 'none'") && !policy.contains("script-src"));
    assert!(policy.contains("form-action 'self'"));
    let page = page.text().await.unwrap();
    for text in [
        "Can read and add papers",
        "Can’t change or delete them",
        "Connect chat.example.com?",
        BACK,
    ] {
        assert!(page.contains(text), "{text} is not in {page}");
    }
    assert!(page.contains("a &quot;state&quot;&amp;&lt;b&gt;") && !page.contains("<b>"));

    for (name, value) in [
        ("client_id", "a".repeat(43)),
        ("client_id", String::new()),
        ("redirect_uri", format!("{BACK}/more")),
        ("redirect_uri", "https://evil.example.com/".into()),
        ("response_type", "token".into()),
        ("code_challenge", String::new()),
        ("code_challenge_method", "plain".into()),
        ("resource", format!("{}/api", visitor.origin)),
        ("scope", "everything".into()),
    ] {
        let mut bad = good.clone();
        bad.insert(name, value);
        let page = ask(address(&bad)).send().await.unwrap();
        assert_eq!(page.status(), StatusCode::BAD_REQUEST, "{name}");
        assert!(!page.text().await.unwrap().contains("evil"));
        bad.insert("answer", "allow".into());
        let sent = visitor
            .ask(Method::POST, "/oauth/authorize")
            .header("cookie", &session)
            .form(&bad);
        assert_eq!(sent.send().await.unwrap().status(), StatusCode::BAD_REQUEST, "{name}");
    }
    let twice = format!("{}&state=2", address(&good));
    assert_eq!(ask(twice).send().await.unwrap().status(), StatusCode::BAD_REQUEST);
    let mut allow = good.clone();
    allow.insert("answer", "allow".into());
    let post = || {
        visitor
            .client
            .post(format!("{}/oauth/authorize", visitor.origin))
            .form(&allow)
    };
    response(post().header("cookie", &session), 403).await;
    response(
        post()
            .header("cookie", &session)
            .header("origin", "https://chat.example.com"),
        403,
    )
    .await;
    response(post().header("origin", &visitor.origin), 401).await;
    assert_eq!(count(&pool, "sign_in_codes").await, 0);
    let cancelled = visitor.answer(&session, &good, "cancel").await;
    assert!(
        cancelled
            .as_str()
            .starts_with("https://chat.example.com/back?error=access_denied&state=")
    );
    assert_eq!(count(&pool, "sign_in_codes").await, 0);

    let invalid = json!({"error":"invalid_grant"});
    let other = visitor.register().await;
    for wrong in [
        ("code_verifier", "b".repeat(50)),
        ("redirect_uri", format!("{BACK}/more")),
    ] {
        let code = visitor.code(&session, &program).await;
        let mut form = vec![
            ("grant_type", "authorization_code"),
            ("code", &*code),
            ("code_verifier", VERIFIER),
        ];
        form.push((wrong.0, &wrong.1));
        assert_eq!(response(visitor.exchange(&program, &form), 400).await, invalid);
        assert_eq!(
            response(visitor.redeem(&program, &code), 400).await,
            invalid,
            "after a wrong try"
        );
    }
    let code = visitor.code(&session, &program).await;
    assert_eq!(response(visitor.redeem(&other, &code), 400).await, invalid);
    let elsewhere = visitor.exchange(&program, &[("resource", "https://other.example.com/mcp")]);
    assert_eq!(response(elsewhere, 400).await["error"], "invalid_target");
    response(visitor.redeem(&program, &code), 200).await;
    assert_eq!(response(visitor.redeem(&program, &code), 400).await, invalid);

    let code = visitor.code(&session, &program).await;
    sqlx::query("UPDATE sign_in_codes SET expires_at=now()")
        .execute(&pool)
        .await
        .unwrap();
    response(visitor.redeem(&program, &code), 400).await;
    let code = visitor.code(&session, &program).await;
    response(
        visitor.ask(Method::POST, "/auth/sign-out").header("cookie", &session),
        204,
    )
    .await;
    response(visitor.redeem(&program, &code), 400).await;
    assert_eq!(count(&pool, "sign_in_connections").await, 1);
}

#[tokio::test]
async fn a_program_with_a_secret_has_to_show_it() {
    let papers = Papers::new("oauth_secret").await;
    let kept = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    for redirect in ["http://chat.example.com/", "javascript:alert(1)"] {
        let program = json!({"redirect_uris":[redirect]});
        response(visitor.ask(Method::POST, "/oauth/register").json(&program), 400).await;
    }
    let made = response(
        visitor
            .ask(Method::POST, "/oauth/register")
            .json(&json!({"redirect_uris":[BACK]})),
        201,
    )
    .await;
    let get = |name: &str| made[name].as_str().unwrap().to_owned();
    let (program, secret) = (get("client_id"), get("client_secret"));
    let code = visitor.code(&session, &program).await;
    response(visitor.redeem(&program, &code), 401).await;
    response(visitor.redeem(&program, &code).basic_auth(&program, Some("wrong")), 401).await;
    let first = response(visitor.redeem(&program, &code).basic_auth(&program, Some(&secret)), 200).await;
    let refresh = first["refresh_token"].as_str().unwrap();
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh),
        ("client_secret", &*secret),
    ];
    let second = response(visitor.exchange(&program, &form), 200).await;
    for text in [
        &secret,
        &code,
        refresh,
        first["access_token"].as_str().unwrap(),
        second["refresh_token"].as_str().unwrap(),
    ] {
        for table in [
            "sign_in_programs",
            "sign_in_codes",
            "sign_in_connections",
            "sign_in_tokens",
        ] {
            let found: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
                "SELECT count(*) FROM {table} t WHERE strpos(t::text,$1) > 0"
            )))
            .bind(text)
            .fetch_one(&kept)
            .await
            .unwrap();
            assert_eq!(found, 0, "{table}");
        }
    }
}

#[tokio::test]
async fn a_refresh_token_is_good_once_and_a_copy_ends_the_connection() {
    let papers = Papers::new("oauth_refresh").await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let (program, first) = visitor.connect(&session).await;
    let other = visitor.register().await;
    response(visitor.refresh(&other, &first.refresh), 400).await;
    let (a, b) = tokio::join!(
        visitor.refresh(&program, &first.refresh).send(),
        visitor.refresh(&program, &first.refresh).send()
    );
    let mut both = [a.unwrap(), b.unwrap()];
    both.sort_by_key(|answer| answer.status());
    assert_eq!(both.each_ref().map(|answer| answer.status().as_u16()), [200, 400]);
    let [good, _] = both;
    let second = tokens(&good.json().await.unwrap());
    let ping = |access: &str| visitor.mcp(access, "ping", json!({}));
    response(ping(&second.access), 200).await;
    sqlx::query("UPDATE sign_in_tokens SET access_until=now() WHERE replaced_at IS NOT NULL")
        .execute(&pool)
        .await
        .unwrap();
    response(ping(&first.access), 401).await;
    sqlx::query("UPDATE sign_in_tokens SET replaced_at=replaced_at-interval '1 minute'")
        .execute(&pool)
        .await
        .unwrap();
    response(visitor.refresh(&program, &first.refresh), 400).await;
    response(ping(&second.access), 401).await;
    response(visitor.refresh(&program, &second.refresh), 400).await;
}

#[tokio::test]
async fn an_ended_connection_opens_nothing_and_keeps_nothing() {
    let files = Arc::new(PausedPut::default());
    let papers = Papers::with_files("mcp_end", files.clone()).await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let (program, Tokens { access, refresh }) = visitor.connect(&session).await;
    let (_, stays) = visitor.connect(&session).await;
    let ask = |method, path: &str| visitor.ask(method, path).header("cookie", &session);
    let listed = response(ask(Method::GET, "/auth/connections"), 200).await;
    assert_eq!(listed.as_array().unwrap().len(), 2);
    assert_eq!((&listed[1]["name"], &listed[1]["id"]), (&json!("catbot"), &json!("1")));
    let (unused, _) = visitor.offer(&access).await;
    let (ticket, _) = visitor.offer(&access).await;
    let sent = visitor.send(&ticket, &[MANUAL]);
    let waiting = tokio::spawn(async move { sent.send().await.unwrap() });
    files.started.notified().await;
    response(visitor.send(&unused, &[MANUAL]), 429).await;
    response(ask(Method::POST, "/auth/connections/1/end"), 204).await;
    response(ask(Method::POST, "/auth/connections/1/end"), 404).await;
    files.release.notify_one();
    assert_eq!(waiting.await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(count(&pool, "home_papers").await, 0);
    response(visitor.mcp(&access, "ping", json!({})), 401).await;
    response(visitor.refresh(&program, &refresh), 400).await;
    response(visitor.send(&unused, &[MANUAL]), 401).await;
    response(visitor.mcp(&stays.access, "ping", json!({})), 200).await;

    // Signing out leaves it, and taking the person off the list or leaving it unused ends it.
    response(ask(Method::POST, "/auth/sign-out"), 204).await;
    response(visitor.mcp(&stays.access, "ping", json!({})), 200).await;
    for (change, back) in [
        (
            "UPDATE sign_in_logins SET address='other@example.com'",
            "UPDATE sign_in_logins SET address='demo@example.com'",
        ),
        (
            "UPDATE sign_in_connections SET used_at=now()-interval '91 days'",
            "UPDATE sign_in_connections SET used_at=now()",
        ),
        (
            "UPDATE sign_in_connections SET scope='another'",
            "UPDATE sign_in_connections SET scope='papers'",
        ),
    ] {
        sqlx::query(change).execute(&pool).await.unwrap();
        response(visitor.mcp(&stays.access, "ping", json!({})), 401).await;
        sqlx::query(back).execute(&pool).await.unwrap();
        response(visitor.mcp(&stays.access, "ping", json!({})), 200).await;
    }
    sign_in::end_all(&pool).await.unwrap();
    response(visitor.mcp(&stays.access, "ping", json!({})), 401).await;
}

#[tokio::test]
async fn only_complete_assistant_forms_use_a_turn() {
    use tower::ServiceExt;
    let papers = Papers::new("oauth_deadline").await;
    tokio::time::pause();
    for (path, kind) in [
        ("/oauth/register", "application/json"),
        ("/oauth/token", "application/x-www-form-urlencoded"),
    ] {
        let waiting = futures_util::stream::pending::<std::io::Result<axum::body::Bytes>>();
        let request = axum::http::Request::post(path)
            .header("content-type", kind)
            .body(axum::body::Body::from_stream(waiting))
            .unwrap();
        let answer = tokio::time::timeout(std::time::Duration::from_secs(12), papers.app.clone().oneshot(request))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(answer.status(), StatusCode::BAD_REQUEST);
    }
    for _ in 0..30 {
        let request = axum::http::Request::post("/oauth/register")
            .header("content-type", "application/json")
            .body(axum::body::Body::from("{}"))
            .unwrap();
        let answer = papers.app.clone().oneshot(request).await.unwrap();
        assert_eq!(answer.status(), StatusCode::BAD_REQUEST);
    }
}

#[tokio::test]
async fn registrations_stay_while_deciding_and_while_exchanging_a_code() {
    let papers = Papers::new("oauth_deciding").await;
    let pool = papers.pool.clone();
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let deciding = visitor.register().await;
    let approved = visitor.register().await;
    let unused = visitor.register().await;
    let page = visitor
        .ask(Method::GET, "/oauth/authorize")
        .query(&visitor.request(&deciding))
        .header("cookie", &session)
        .send()
        .await
        .unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    let code = visitor.code(&session, &approved).await;
    sqlx::query("UPDATE sign_in_programs SET registered_at = now() - interval '2 days'")
        .execute(&pool)
        .await
        .unwrap();
    visitor.register().await;
    assert!(
        !sqlx::query_scalar::<_, bool>("SELECT EXISTS (SELECT FROM sign_in_programs WHERE id = $1)")
            .bind(unused)
            .fetch_one(&pool)
            .await
            .unwrap()
    );
    response(visitor.redeem(&approved, &code), 200).await;
    let code = visitor.code(&session, &deciding).await;
    response(visitor.redeem(&deciding, &code), 200).await;
}

#[tokio::test]
async fn made_up_tokens_and_a_busy_assistant_are_stopped_soon() {
    let visitor = Papers::new("mcp_flood").await.start();
    let session = visitor.sign_in().await;
    let access = visitor.connect(&session).await.1.access;
    let (other, tokens) = visitor.connect(&session).await;
    let (ticket, _) = visitor.offer(&tokens.access).await;
    for _ in 0..600 {
        response(visitor.mcp(&access, "ping", json!({})), 200).await;
    }
    response(visitor.mcp(&access, "ping", json!({})), 429).await;
    for i in 0..300 {
        let made_up = format!("{i:043}");
        let asked = if i % 2 == 0 {
            visitor.mcp(&made_up, "ping", json!({}))
        } else {
            visitor.send(&made_up, &[])
        };
        response(asked, 401).await;
    }
    response(visitor.mcp(&"a".repeat(43), "ping", json!({})), 429).await;
    response(visitor.send(&"a".repeat(43), &[]), 429).await;
    response(visitor.mcp(&tokens.access, "ping", json!({})), 200).await;
    response(visitor.send(&ticket, &[MANUAL]), 202).await;
    let renewed = response(visitor.refresh(&other, &tokens.refresh), 200).await;
    let access = renewed["access_token"].as_str().unwrap();
    response(visitor.mcp(access, "ping", json!({})), 200).await;
    let (ticket, _) = visitor.offer(access).await;
    response(visitor.send(&ticket, &[MANUAL]), 202).await;
    response(
        visitor.ask(Method::GET, "/api/v1/catalog").header("cookie", &session),
        200,
    )
    .await;
}
