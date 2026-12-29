//! Starts the whole compose project with the pinned Paperless, puts papers in, and switches off one part after the other.
//!
//! It needs Docker and some minutes: `cargo test --package papers --test paperless -- --ignored --nocapture`

use reqwest::{
    StatusCode,
    blocking::{Client, multipart},
};
use serde_json::{Value, json};
use std::{
    net::TcpListener,
    process::Command,
    time::{Duration, Instant},
};

const SECRET: &str = "only-for-this-test";
const PATIENCE: Duration = Duration::from_secs(300);

struct Stack {
    http: Client,
    paperless: String,
    records: String,
    ports: [u16; 2],
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

impl Stack {
    fn start() -> Self {
        let ports = [free_port(), free_port()];
        let stack = Self {
            http: Client::builder().timeout(Duration::from_secs(60)).build().unwrap(),
            paperless: format!("http://127.0.0.1:{}/api", ports[0]),
            records: format!("http://127.0.0.1:{}", ports[1]),
            ports,
        };
        stack.compose(&["down", "--volumes"]);
        stack.compose(&["up", "--build", "--detach", "--wait", "--wait-timeout", "600"]);
        stack
    }

    fn compose(&self, args: &[&str]) {
        println!("compose {}", args.join(" "));
        let done = Command::new("docker")
            .args(["compose", "--project-name", "papers-check", "--env-file", "/dev/null"])
            .args(args)
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
            .env("PAPERLESS_PORT", self.ports[0].to_string())
            .env("PAPERS_PORT", self.ports[1].to_string())
            .envs(
                [
                    "DATABASE_PASSWORD",
                    "PAPERLESS_PASSWORD",
                    "PAPERLESS_SECRET_KEY",
                    "PAPERS_KEY",
                ]
                .map(|x| (x, SECRET)),
            )
            .status()
            .expect("Docker is installed");
        assert!(done.success(), "compose {args:?} failed");
    }

    fn without(&self, service: &str, work: impl FnOnce()) {
        self.compose(&["stop", service]);
        work();
        self.compose(&["up", "--detach", "--wait", "--wait-timeout", "300", service]);
    }

    fn get(&self, url: String) -> Option<Value> {
        let request = if url.starts_with(&self.records) {
            self.http.get(url).bearer_auth(SECRET)
        } else {
            self.http
                .get(url)
                .basic_auth("papers", Some(SECRET))
                .header("Accept", "application/json; version=10")
        };
        let answer = request.send().ok()?;
        answer.status().is_success().then(|| answer.json().unwrap())
    }

    fn try_upload(&self, name: &str, file: Vec<u8>) -> Option<StatusCode> {
        let form = multipart::Form::new().part("document", multipart::Part::bytes(file).file_name(name.to_owned()));
        let sent = self
            .http
            .post(format!("{}/documents/post_document/", self.paperless))
            .basic_auth("papers", Some(SECRET))
            .multipart(form)
            .send();
        sent.ok().map(|answer| answer.status())
    }

    /// Puts a paper in and waits until Paperless has it. Returns its number there.
    fn upload(&self, name: &str) -> i64 {
        let newest = || {
            self.get(format!("{}/documents/?ordering=-id&page_size=1", self.paperless))
                .map(|found| found["results"][0]["id"].as_i64().unwrap_or(0))
        };
        let before = newest().unwrap();
        assert_eq!(
            self.try_upload(name, paper(name)),
            Some(StatusCode::OK),
            "uploading {name}"
        );
        wait(&format!("{name} in Paperless"), || newest().filter(|id| *id > before))
    }

    /// What a person does in Paperless' own pages.
    fn rename(&self, id: i64, title: &str) {
        let url = format!("{}/documents/{id}/", self.paperless);
        let changed = self
            .http
            .patch(url)
            .basic_auth("papers", Some(SECRET))
            .json(&json!({ "title": title }))
            .send()
            .unwrap();
        assert!(changed.status().is_success());
    }

    fn document(&self, id: i64) -> Value {
        self.get(format!("{}/documents/{id}/", self.paperless))
            .expect("the document is there")
    }

    fn wait_for_text(&self, id: i64, text: &str) {
        wait(&format!("{text:?} in document {id}"), || {
            self.document(id)["content"]
                .as_str()
                .is_some_and(|c| c.contains(text))
                .then_some(())
        });
    }

    fn name(&self, list: &str, id: &Value) -> String {
        if id.is_null() {
            return String::new();
        }
        self.get(format!("{}/{list}/{id}/", self.paperless))
            .map_or(String::new(), |x| x["name"].as_str().unwrap().into())
    }

    /// The values of a document in Paperless: title, sender, kind, date, amount and due day.
    fn values(&self, id: i64) -> [String; 6] {
        let document = self.document(id);
        let fields = self.get(format!("{}/custom_fields/", self.paperless)).unwrap();
        let custom = |name: &str| {
            let field = fields["results"]
                .as_array()
                .unwrap()
                .iter()
                .find(|f| f["name"] == name)
                .map(|f| f["id"].clone());
            let found = document["custom_fields"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| Some(&c["field"]) == field.as_ref());
            found.and_then(|c| c["value"].as_str()).unwrap_or_default().to_owned()
        };
        [
            document["title"].as_str().unwrap().into(),
            self.name("correspondents", &document["correspondent"]),
            self.name("document_types", &document["document_type"]),
            document["created"].as_str().unwrap().into(),
            custom("Amount"),
            custom("Due"),
        ]
    }

    fn wait_for_values(&self, id: i64, wanted: [&str; 6]) {
        let mut last = None;
        let ended = try_wait(|| {
            last = Some(self.values(id));
            (last.as_ref().unwrap() == &wanted).then_some(())
        });
        assert!(
            ended.is_some(),
            "document {id} should have {wanted:?} and has {last:?}\n{}",
            self.problems()
        );
    }

    fn problems(&self) -> Value {
        self.get(format!("{}/problems", self.records)).unwrap_or_default()
    }

    /// Nothing until the records service has looked at the paper.
    fn value(&self, id: i64, field: &str) -> Value {
        let paper = self.get(format!("{}/papers/{id}", self.records)).unwrap_or_default();
        let mut values = paper["values"].as_array().into_iter().flatten();
        values.find(|v| v["field"] == field).cloned().unwrap_or_default()
    }
}

impl Drop for Stack {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.compose(&["logs", "--tail", "80", "paperless", "records", "reader", "tagger"]);
        }
        if std::env::var_os("KEEP").is_none() {
            self.compose(&["down", "--volumes"]);
        }
    }
}

fn paper(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/tests/papers/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn try_wait<T>(mut look: impl FnMut() -> Option<T>) -> Option<T> {
    let start = Instant::now();
    while start.elapsed() < PATIENCE {
        if let Some(found) = look() {
            return Some(found);
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    None
}

fn wait<T>(what: &str, look: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    let found = try_wait(look).unwrap_or_else(|| panic!("no {what} after {PATIENCE:?}"));
    println!("{what} after {:.0} s", start.elapsed().as_secs_f32());
    found
}

/// The service looks through Paperless every minute, and must not find work that it made itself.
fn everything_comes_to_rest(stack: &Stack) {
    let state = || {
        stack
            .get(format!(
                "{}/documents/?fields=id,modified&page_size=100",
                stack.paperless
            ))
            .unwrap()
    };
    std::thread::sleep(Duration::from_secs(75));
    let before = state();
    std::thread::sleep(Duration::from_secs(75));
    assert_eq!(before, state(), "something writes to Paperless again and again");
}

const VET: [&str; 6] = [
    "Dental cleaning, Biscuit",
    "Mossfoot Veterinary",
    "Bill",
    "2026-12-17",
    "USD286.40",
    "2027-01-16",
];
const POWER: [&str; 6] = [
    "電気料金請求書(2026年11月分)",
    "あおば電力株式会社",
    "Bill",
    "2026-12-10",
    "JPY8642.00",
    "2027-01-08",
];
const WATER: [&str; 6] = [
    "水费账单(2026年第三季度)",
    "海城市清源水务有限公司",
    "Bill",
    "2026-10-15",
    "CNY155.52",
    "2026-11-05",
];
const RENT: [&str; 6] = [
    "Rent from March 2027",
    "Alderfinch Property",
    "Letter",
    "2026-12-14",
    "",
    "",
];

#[test]
#[ignore = "starts the whole compose project"]
fn paperless_gets_our_text_and_values_whatever_is_off() {
    let stack = Stack::start();
    everything_is_on(&stack);
    the_reader_is_off(&stack);
    the_tagger_is_off(&stack);
    the_records_service_is_off(&stack);
    the_database_or_the_broker_is_off(&stack);
    a_person_is_right_for_ever(&stack);
    a_long_file_does_not_hold_up_a_letter(&stack);
    everything_comes_to_rest(&stack);
    let problems = stack.problems();
    for list in ["unread", "untagged", "troubles", "refused_by_paperless"] {
        assert_eq!(problems[list], json!([]), "{problems}");
    }
}

fn everything_is_on(stack: &Stack) {
    let id = stack.upload("vet-bill.jpg");
    stack.wait_for_values(id, VET);
    let document = stack.document(id);
    assert!(
        document["content"]
            .as_str()
            .unwrap()
            .contains("Dental cleaning under anesthesia $215.00"),
        "{document}"
    );
    let file = |original: bool| {
        let url = format!("{}/documents/{id}/download/?original={original}", stack.paperless);
        stack
            .http
            .get(url)
            .basic_auth("papers", Some(SECRET))
            .send()
            .unwrap()
            .bytes()
            .unwrap()
    };
    assert_eq!(file(true), paper("vet-bill.jpg"), "the original stays as it was");
    assert!(file(false).starts_with(b"%PDF-"), "there is a searchable PDF beside it");
    let amount = stack.value(id, "amount");
    let place = &amount["place"]["quad"];
    // The total stands on the right of the photo, a bit above its middle.
    assert!(
        place[0][0].as_f64().unwrap() > 0.6 && (0.3..0.6).contains(&place[0][1].as_f64().unwrap()),
        "{amount}"
    );
    assert_eq!(stack.problems()["unread"], json!([]));
}

fn the_reader_is_off(stack: &Stack) {
    let mut id = 0;
    stack.without("reader", || {
        id = stack.upload("jp-power.jpg");
        assert_eq!(stack.document(id)["content"], "");
        wait("a word about the unread paper", || {
            let problems = stack.problems();
            let known = problems["unread"].as_array()?.contains(&json!(id));
            let why = problems["troubles"]
                .as_array()?
                .iter()
                .any(|t| t["document"] == id && t["error"].as_str().unwrap().contains("the reader"));
            (known && why).then_some(())
        });
    });
    stack.wait_for_text(id, "再生可能エネルギー発電促進賦課金");
    stack.wait_for_values(id, POWER);
}

fn the_tagger_is_off(stack: &Stack) {
    let mut id = 0;
    stack.without("tagger", || {
        id = stack.upload("cn-water.jpg");
        stack.wait_for_text(id, "居民生活用水");
        wait("a word about the untagged paper", || {
            stack.problems()["untagged"]
                .as_array()?
                .contains(&json!(id))
                .then_some(())
        });
    });
    stack.wait_for_values(id, WATER);
}

fn the_records_service_is_off(stack: &Stack) {
    let mut id = 0;
    stack.without("records", || {
        id = stack.upload("rent-letter.pdf");
        assert_eq!(stack.document(id)["content"], "");
    });
    stack.wait_for_text(id, "the monthly rent for Apartment 4B will be $1,865.00");
    stack.wait_for_values(id, RENT);
}

/// Then Paperless itself cannot take a paper, and it has to say so.
fn the_database_or_the_broker_is_off(stack: &Stack) {
    for service in ["database", "broker"] {
        stack.without(service, || {
            let answer = stack.try_upload("late.pdf", paper("rent-letter.pdf"));
            assert!(
                answer.is_none_or(|status| !status.is_success()),
                "{service}: {answer:?}"
            );
        });
    }
    wait("Paperless back at work", || {
        stack.get(format!("{}/documents/?page_size=1", stack.paperless))
    });
}

fn a_person_is_right_for_ever(stack: &Stack) {
    let id = stack.upload("vet-bill.jpg");
    stack.wait_for_values(id, VET);
    // In Paperless' own pages, and in the app.
    stack.rename(id, "Biscuit's teeth");
    let url = format!("{}/papers/{id}/values/sender", stack.records);
    let said = stack
        .http
        .put(url)
        .bearer_auth(SECRET)
        .json(&json!({ "value": "Dr. Fern" }))
        .send()
        .unwrap();
    assert_eq!(said.status(), StatusCode::NO_CONTENT);
    let corrected = [
        "Biscuit's teeth",
        "Dr. Fern",
        "Bill",
        "2026-12-17",
        "USD286.40",
        "2027-01-16",
    ];
    stack.wait_for_values(id, corrected);
    wait("the correction from Paperless in the records", || {
        (stack.value(id, "title")["corrected"] == "paperless").then_some(())
    });

    for what in ["tagging", "reading"] {
        stack.compose(&["exec", "records", "papers", "again", what]);
        wait("the end of doing all again", || {
            (stack.problems()["troubles"] == json!([])).then_some(())
        });
    }
    std::thread::sleep(Duration::from_secs(20));
    stack.wait_for_values(id, corrected);
    assert_eq!(stack.value(id, "sender")["guessed"], "Mossfoot Veterinary");
}

fn a_long_file_does_not_hold_up_a_letter(stack: &Stack) {
    let manual = stack.upload("manual.pdf");
    // It has its own text, so nothing of it is read from pictures and Paperless has it at once.
    stack.wait_for_text(manual, "Norrvik Tide 8 · page 40");
    wait("the name of the manual", || {
        (stack.value(manual, "model")["state"] == "found").then_some(())
    });
    assert_eq!(stack.value(manual, "date")["state"], "none");
    assert_eq!(stack.value(manual, "maker")["value"], "Norrvik");
    let undated = stack
        .get(format!(
            "{}/documents/?custom_field_query=[\"Undated\",\"exact\",true]",
            stack.paperless
        ))
        .unwrap();
    assert_eq!(
        undated["results"][0]["id"], manual,
        "Paperless shows the day it came in, and our mark says so"
    );

    let long = stack.upload("long-scan.pdf");
    assert_eq!(
        stack.document(long)["content"],
        "",
        "14 pictures are too many to wait for"
    );
    // While it is read.
    stack.rename(long, "What we decided");
    // A number on the last page.
    stack.wait_for_text(long, "1554");
    wait("the name that a person gave", || {
        (stack.value(long, "title")["corrected"] == "paperless").then_some(())
    });
    assert_eq!(stack.document(long)["title"], "What we decided");
    let page = stack.get(format!("{}/papers/{long}/pages/9", stack.records)).unwrap();
    assert!(
        page["lines"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["text"].as_str().unwrap().contains("999")),
        "{page}"
    );
}
