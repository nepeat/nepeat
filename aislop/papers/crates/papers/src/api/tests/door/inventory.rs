use super::*;
use crate::api::inventory::Inventory;
use axum::extract::{Multipart, Path, RawQuery, State};
use axum::response::IntoResponse;
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use sha2::{Digest, Sha256};

/// With pictures that can be drawn into a PDF.
struct Drawn;

#[async_trait]
impl Files for Drawn {
    async fn original(&self, hash: &str) -> anyhow::Result<Option<Bytes>> {
        Local::default().original(hash).await
    }

    async fn picture(&self, _: &str, _: u32, _: bool, _: &str) -> anyhow::Result<Bytes> {
        Ok(Bytes::from_static(include_bytes!(
            "../../../../tests/papers/vet-bill.jpg"
        )))
    }

    async fn put(&self, _: Bytes) -> anyhow::Result<String> {
        anyhow::bail!("nothing is filed here")
    }
}

const MANUAL: &[u8] = include_bytes!("../../../../tests/papers/manual.pdf");

struct Sent {
    id: String,
    query: Option<String>,
    token: String,
    person: Value,
    invoice: Value,
    file: Bytes,
}

/// Stands in for inventory, and says what it is told to.
#[derive(Clone)]
struct StandIn {
    sent: Arc<Mutex<Vec<Sent>>>,
    says: Arc<Mutex<(u16, Value)>>,
}

impl StandIn {
    async fn start() -> (Self, String) {
        let inventory = Self {
            sent: Arc::default(),
            says: Arc::new(Mutex::new((200, json!({"state":"none"})))),
        };
        let app = Router::new()
            .route("/invoices/{id}", get(Self::state).put(Self::take))
            .with_state(inventory.clone());
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", socket.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(socket, app).await });
        (inventory, url)
    }

    fn say(&self, status: u16, body: Value) {
        *self.says.lock().unwrap() = (status, body);
    }

    fn answer(&self) -> axum::response::Response {
        let (status, body) = self.says.lock().unwrap().clone();
        (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
    }

    async fn state(State(inventory): State<Self>) -> axum::response::Response {
        inventory.answer()
    }

    async fn take(
        State(inventory): State<Self>,
        Path(id): Path<String>,
        RawQuery(query): RawQuery,
        headers: HeaderMap,
        mut form: Multipart,
    ) -> axum::response::Response {
        let invoice = form.next_field().await.unwrap().unwrap();
        assert_eq!(invoice.name(), Some("invoice"));
        let invoice = serde_json::from_slice(&invoice.bytes().await.unwrap()).unwrap();
        let file = form.next_field().await.unwrap().unwrap();
        assert_eq!(file.name(), Some("file"));
        let file = file.bytes().await.unwrap();
        let person = BASE64.decode(headers["x-person"].as_bytes()).unwrap();
        inventory.sent.lock().unwrap().push(Sent {
            id,
            query,
            token: headers["authorization"].to_str().unwrap().to_owned(),
            person: serde_json::from_slice(&person).unwrap(),
            invoice,
            file,
        });
        inventory.answer()
    }
}

fn guesses(kind: &str) -> Vec<crate::wire::Guess> {
    serde_json::from_value(json!([
        {"field":"title","state":"found","value":"Network cards","sure":0.95},
        {"field":"kind","state":"found","value":kind,"sure":0.95},
        {"field":"sender","state":"found","value":"Example Surplus","sure":0.95},
        {"field":"date","state":"found","value":"2026-04-02","sure":0.95},
        {"field":"amount","state":"found","value":"USD461.63","sure":0.95}
    ]))
    .unwrap()
}

/// The visitor, the one who stands in for inventory, and the file with the token.
async fn setup(name: &str) -> (Visitor, StandIn, tempfile::NamedTempFile, PgPool) {
    let (inventory, server) = StandIn::start().await;
    let token = tempfile::NamedTempFile::new().unwrap();
    fs::write(token.path(), "first\n").unwrap();
    let path = token.path().to_str().unwrap().to_owned();
    let settings = Inventory::read(|name| {
        Some(match name {
            "INVENTORY_URL" => "https://inventory.example.com".into(),
            "INVENTORY_SERVER" => server.clone(),
            _ => path.clone(),
        })
    })
    .unwrap();
    let papers = Papers::with_inventory(name, Arc::new(Drawn), None, settings).await;
    let pool = papers.pool.clone();
    let pages = [
        page(1, "Example Surplus\nInvoice number: EX-1001"),
        page(2, "Thank you"),
    ];
    seed(&pool, "one", &pages, &guesses("Bill")).await;
    seed(&pool, "two", &[page(1, "Dear customer")], &guesses("Letter")).await;
    sqlx::raw_sql(
        "INSERT INTO bills(tagging_id,currency,total,difference,unread,sure) VALUES(1,'USD',46163,0,'[]',true);
         INSERT INTO lines(paper_id,place,amount_place)
         SELECT 1,p,p FROM (VALUES
           ('{\"page\":1,\"quad\":[[0,0],[1,0],[1,0.1],[0,0.1]]}'::jsonb),
           ('{\"page\":2,\"quad\":[[0,0.1],[1,0.1],[1,0.2],[0,0.2]]}'::jsonb)
         ) AS boxes(p);
         INSERT INTO bill_lines(tagging_id,number,line_id,kind,name,quantity,unit_price,amount,place,amount_place)
         SELECT 1,id::integer,id,kind,name,quantity,unit,amount,place,amount_place FROM lines
         JOIN (VALUES (1,'item','NC-2 network card','2 x',22250,44500),
                      (2,'tax','Sales tax',NULL,NULL,1663)) rows(id,kind,name,quantity,unit,amount) USING(id)",
    )
    .execute(&pool)
    .await
    .unwrap();
    (papers.start(), inventory, token, pool)
}

#[tokio::test]
async fn a_payment_is_not_an_invoice() {
    let (visitor, inventory, _token, pool) = setup("inventory_payment").await;
    seed(&pool, "payment", &[page(1, "Transfer completed")], &guesses("Payment")).await;
    let session = visitor.sign_in().await;
    let send = visitor
        .ask(Method::POST, "/api/v1/papers/3/inventory")
        .header("cookie", &session)
        .json(&json!({}));
    response(send, 400).await;
    assert!(inventory.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn receipt_versions_send_the_digital_file_only_on_request() {
    let (visitor, inventory, _token, pool) = setup("inventory_versions").await;
    seed(&pool, "scan", &[page(1, "Receipt")], &guesses("Receipt")).await;
    let session = visitor.sign_in().await;
    let send = |path: &str, body: Value| visitor.ask(Method::POST, path).header("cookie", &session).json(&body);
    let path = "/api/v1/papers/3/versions";
    let preview = response(send(path, json!({"action":"compare","digital":"1"})), 200).await;
    response(
        send(
            path,
            json!({"action":"join","digital":"1","token":preview["token"],"anyway":true}),
        ),
        204,
    )
    .await;
    assert!(inventory.sent.lock().unwrap().is_empty());
    inventory.say(200, json!({"state":"waiting","path":"/orders/invoices/3?household=1"}));
    response(send("/api/v1/papers/3/inventory", json!({})), 200).await;
    let sent = inventory.sent.lock().unwrap();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].id, "3");
    assert_eq!(sent[0].file, MANUAL);
}

#[tokio::test]
async fn a_negative_correction_stops_the_invoice_before_it_leaves_papers() {
    let (visitor, inventory, _token, _) = setup("inventory_refund").await;
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .ask(method, &format!("/api/v1/papers/1{path}"))
            .header("cookie", &session)
    };
    let paper = response(ask(Method::GET, ""), 200).await;
    let change =
        json!({"action":"correct","key":"amount","revision":paper["revision"],"value":"USD-461.63","place":null});
    response(ask(Method::POST, "/changes").json(&change), 200).await;
    response(ask(Method::POST, "/inventory").json(&json!({})), 400).await;
    assert!(inventory.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_bill_is_sent_with_its_corrections_and_who_asked() {
    let (visitor, inventory, token, _) = setup("inventory_send").await;
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .ask(method, &format!("/api/v1/{path}"))
            .header("cookie", &session)
    };
    let send = || ask(Method::POST, "papers/1/inventory").json(&json!({}));
    assert_eq!(response(ask(Method::GET, "catalog"), 200).await["inventory"], true);
    let none = response(ask(Method::GET, "papers/1/inventory"), 200).await;
    assert_eq!(none, json!({"state":"none"}));

    inventory.say(200, json!({"state":"waiting","path":"/orders/invoices/1?household=1"}));
    let waiting = json!({"state":"waiting","url":"https://inventory.example.com/orders/invoices/1?household=1"});
    assert_eq!(response(send(), 200).await, waiting);
    {
        let sent = inventory.sent.lock().unwrap();
        let [first] = &sent[..] else { panic!("sent once") };
        assert_eq!((first.id.as_str(), first.query.as_deref()), ("1", None));
        assert_eq!(first.token, "Bearer first");
        assert_eq!(
            first.person,
            json!({"issuer":visitor.google.issuer(),"subject":BASE64.encode(Sha256::digest(DEMO)),"email":DEMO})
        );
        assert_eq!(first.file, MANUAL);
        let hash: String = Sha256::digest(MANUAL)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        assert_eq!(
            first.invoice,
            json!({
                "title":"Network cards","kind":"Bill","seller":"Example Surplus","number":"EX-1001",
                "date":"2026-04-02","currency":"USD","total":"461.63",
                "lines":[
                    {"kind":"item","name":"NC-2 network card","quantity":"2 x","unit":"222.50","amount":"445.00"},
                    {"kind":"tax","name":"Sales tax","quantity":null,"unit":null,"amount":"16.63"},
                ],
                "file":{"name":"領収書.pdf","type":"application/pdf","sha256":hash},
            })
        );
    }

    // Kubernetes replaces the token, and a person the total.
    fs::write(token.path(), "second").unwrap();
    let paper = response(ask(Method::GET, "papers/1"), 200).await;
    let change =
        json!({"action":"correct","key":"amount","revision":paper["revision"],"value":"USD460.00","place":null});
    response(ask(Method::POST, "papers/1/changes").json(&change), 200).await;
    let chosen = json!({"household":2});
    response(ask(Method::POST, "papers/1/inventory").json(&chosen), 200).await;
    let sent = inventory.sent.lock().unwrap();
    let last = sent.last().unwrap();
    assert_eq!(last.invoice["total"], "460.00");
    assert_eq!(last.token, "Bearer second");
    assert_eq!(last.query.as_deref(), Some("household=2"));
}

#[tokio::test]
async fn what_inventory_says_is_passed_on_and_nothing_else() {
    let (visitor, inventory, token, pool) = setup("inventory_says").await;
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .ask(method, &format!("/api/v1/{path}"))
            .header("cookie", &session)
    };
    let send = |id: &str| ask(Method::POST, &format!("papers/{id}/inventory")).json(&json!({}));
    let state = || ask(Method::GET, "papers/1/inventory");

    let households = json!([{"id":1,"name":"Maple Lodge"},{"id":2,"name":"Elm Street"}]);
    inventory.say(
        409,
        json!({"error":"Choose a space","households":households,"more":"private"}),
    );
    assert_eq!(
        response(send("1"), 409).await,
        json!({"error":"Choose a space","households":households})
    );
    inventory.say(
        403,
        json!({"error":"This account is not a member of any space in inventory"}),
    );
    assert_eq!(
        response(send("1"), 403).await["error"],
        "This account is not a member of any space in inventory"
    );
    assert_eq!(response(state(), 200).await, json!({"state":"none"}));
    inventory.say(
        200,
        json!({"state":"paired","order":17,"path":"/orders/17?household=1","more":"private"}),
    );
    assert_eq!(
        response(state(), 200).await,
        json!({"state":"paired","order":17,"url":"https://inventory.example.com/orders/17?household=1"})
    );
    // An address elsewhere is not one of inventory.
    inventory.say(200, json!({"state":"waiting","path":"//elsewhere.example.com/"}));
    response(state(), 503).await;
    for status in [401, 500, 503] {
        inventory.say(status, json!({"error":"private"}));
        for request in [send("1"), state()] {
            assert_eq!(
                response(request, 503).await["error"],
                "Inventory does not answer. Try again."
            );
        }
    }

    let before = inventory.sent.lock().unwrap().len();
    inventory.say(200, json!({"state":"waiting","path":"/orders/invoices/1"}));
    response(send("2"), 400).await;
    response(send("3"), 404).await;
    let home = "INSERT INTO home_papers(home,paper_id,name,media_type) VALUES('other',1,'other.pdf','application/pdf') RETURNING id";
    let other: i64 = sqlx::query_scalar(home).fetch_one(&pool).await.unwrap();
    response(send(&other.to_string()), 404).await;
    response(ask(Method::GET, &format!("papers/{other}/inventory")), 404).await;
    let foreign = visitor
        .client
        .post(format!("{}/api/v1/papers/1/inventory", visitor.origin))
        .header("cookie", &session)
        .header("origin", "https://elsewhere.example.com")
        .json(&json!({}));
    assert!(foreign.send().await.unwrap().status().is_client_error());
    fs::remove_file(token.path()).unwrap();
    response(send("1"), 503).await;
    assert_eq!(inventory.sent.lock().unwrap().len(), before);
}

#[tokio::test]
async fn a_part_of_a_file_is_sent_without_the_other_letters() {
    let (visitor, inventory, _token, _) = setup("inventory_part").await;
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .ask(method, &format!("/api/v1/{path}"))
            .header("cookie", &session)
    };
    inventory.say(200, json!({"state":"waiting","path":"/orders/invoices/1"}));
    let paper = response(ask(Method::GET, "papers/1"), 200).await;
    let split = json!({"action":"split","paper":{"id":"1","revision":paper["revision"]},"starts":[2],"keep":1});
    let split = response(ask(Method::POST, "arrange").json(&split), 200).await;
    let id = split["papers"][0]["id"].as_str().unwrap();
    let path = format!("papers/{id}/inventory");
    response(ask(Method::POST, &path).json(&json!({})), 200).await;
    let sent = inventory.sent.lock().unwrap();
    assert!(sent[0].file.starts_with(b"%PDF-") && sent[0].file != MANUAL);
    assert_eq!(sent[0].invoice["file"]["type"], "application/pdf");
}

#[tokio::test]
async fn without_an_inventory_nobody_is_offered_one() {
    let papers = Papers::new("inventory_none").await;
    seed(&papers.pool, "one", &[page(1, "Bill")], &guesses("Bill")).await;
    let visitor = papers.start();
    let session = visitor.sign_in().await;
    let ask = |method, path: &str| {
        visitor
            .ask(method, &format!("/api/v1/{path}"))
            .header("cookie", &session)
    };
    assert_eq!(response(ask(Method::GET, "catalog"), 200).await["inventory"], false);
    response(ask(Method::GET, "papers/1/inventory"), 404).await;
    response(ask(Method::POST, "papers/1/inventory").json(&json!({})), 404).await;
}
