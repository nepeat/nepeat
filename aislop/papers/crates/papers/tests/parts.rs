//! Starts the whole compose project, puts papers in, and switches off one part after the other.
//!
//! It needs Docker and some minutes: `cargo test --package papers --test parts -- --ignored --nocapture`

use reqwest::{StatusCode, blocking::Client};
use serde_json::{Value, json};
use std::{
    net::TcpListener,
    process::Command,
    time::{Duration, Instant},
};

const SECRET: &str = "only-for-this-test";
const PATIENCE: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_millis(250);

struct Stack {
    project: &'static str,
    http: Client,
    records: String,
    port: u16,
}

impl Stack {
    fn start(project: &'static str, build: &str) -> Self {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let stack = Self {
            project,
            http: Client::builder().timeout(Duration::from_secs(60)).build().unwrap(),
            records: format!("http://127.0.0.1:{port}"),
            port,
        };
        stack.compose(&["down", "--volumes"]);
        stack.compose(&["up", build, "--detach", "--wait", "--wait-timeout", "300"]);
        stack
    }

    fn compose(&self, args: &[&str]) {
        println!("{}: compose {}", self.project, args.join(" "));
        let done = Command::new("docker")
            .args(["compose", "--project-name", self.project, "--env-file", "/dev/null"])
            .args(args)
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../.."))
            .env("PAPERS_PORT", self.port.to_string())
            .env("PAPERS_API_PORT", "0")
            .envs(["DATABASE_PASSWORD", "PAPERS_KEY"].map(|x| (x, SECRET)))
            .status()
            .expect("Docker is installed");
        assert!(done.success(), "compose {args:?} failed");
    }

    fn up(&self, service: &str) {
        self.compose(&["up", "--detach", "--wait", "--wait-timeout", "300", service]);
    }

    fn without(&self, service: &str, work: impl FnOnce()) {
        self.compose(&["stop", service]);
        work();
        self.up(service);
    }

    fn without_files(&self, work: impl FnOnce()) {
        self.compose(&["exec", "records", "mv", "/files/originals", "/files/away"]);
        work();
        self.compose(&["exec", "records", "mv", "/files/away", "/files/originals"]);
    }

    fn get(&self, path: &str) -> Option<Value> {
        let request = self.http.get(format!("{}/{path}", self.records)).bearer_auth(SECRET);
        let answer = request.send().ok()?;
        answer.status().is_success().then(|| answer.json().unwrap())
    }

    fn try_put_in(&self, name: &str) -> Result<i64, Option<StatusCode>> {
        let file = std::fs::read(format!("{}/tests/papers/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let request = self.http.post(format!("{}/papers", self.records)).bearer_auth(SECRET);
        let answer = request.body(file).send().map_err(|_| None)?;
        if answer.status() != StatusCode::ACCEPTED {
            return Err(Some(answer.status()));
        }
        Ok(answer.json::<Value>().unwrap()["id"].as_i64().unwrap())
    }

    fn put_in(&self, name: &str) -> i64 {
        self.try_put_in(name).unwrap_or_else(|why| panic!("{name}: {why:?}"))
    }

    fn paper(&self, id: i64) -> Value {
        self.get(&format!("papers/{id}")).unwrap_or_default()
    }

    fn value(&self, id: i64, field: &str) -> Value {
        Self::field(&self.paper(id), field)
    }

    fn field(paper: &Value, field: &str) -> Value {
        let mut values = paper["values"].as_array().into_iter().flatten();
        values.find(|v| v["field"] == field).cloned().unwrap_or_default()
    }

    fn text(&self, id: i64, page: u32) -> String {
        let page = self.get(&format!("papers/{id}/pages/{page}")).unwrap_or_default();
        let lines = page["lines"].as_array().into_iter().flatten();
        lines
            .map(|l| l["text"].as_str().unwrap())
            .collect::<Vec<_>>()
            .join("\n")
    }

    fn wait_for_text(&self, id: i64, page: u32, text: &str) {
        wait(&format!("{text:?} in paper {id}"), || {
            self.text(id, page).contains(text).then_some(())
        });
    }

    /// Title, sender, kind, date, amount and due day.
    fn wait_for_values(&self, id: i64, wanted: [&str; 6]) {
        let start = Instant::now();
        loop {
            let paper = self.paper(id);
            let values = ["title", "sender", "kind", "date", "amount", "due"].map(|field| {
                Self::field(&paper, field)["value"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned()
            });
            if values == wanted {
                println!("the values of paper {id} after {:.0} s", start.elapsed().as_secs_f32());
                return;
            }
            assert!(
                start.elapsed() < PATIENCE,
                "paper {id} should have {wanted:?} and has {values:?}\n{}",
                self.problems()
            );
            std::thread::sleep(POLL);
        }
    }

    fn problems(&self) -> Value {
        self.get("problems").unwrap_or_default()
    }

    /// Waits until the service says that this paper waits, and for what.
    fn wait_for_trouble(&self, list: &str, id: i64, why: &str) {
        wait(&format!("a word about {why:?}"), || {
            let problems = self.problems();
            let mut troubles = problems["troubles"].as_array()?.iter();
            let known = problems[list].as_array()?.contains(&json!(id));
            let why = troubles.any(|t| t["paper"] == id && t["error"].as_str().unwrap().contains(why));
            (known && why).then_some(())
        });
    }

    fn wait_for_the_end(&self) {
        wait("the end of all work", || {
            (self.problems() == json!({ "unread": [], "untagged": [], "troubles": [] })).then_some(())
        });
    }
}

impl Drop for Stack {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.compose(&["logs", "--tail", "80"]);
        }
        if std::env::var_os("KEEP").is_none() {
            self.compose(&["down", "--volumes"]);
        }
    }
}

fn wait(what: &str, mut look: impl FnMut() -> Option<()>) {
    let start = Instant::now();
    while look().is_none() {
        assert!(start.elapsed() < PATIENCE, "no {what} after {PATIENCE:?}");
        std::thread::sleep(POLL);
    }
    println!("{what} after {:.0} s", start.elapsed().as_secs_f32());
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
    "JPY8642",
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
fn no_paper_is_lost_whatever_is_off() {
    if std::env::var_os("BUILT").is_some() {
        let recovery = Stack::start("papers-crash", "--no-build");
        std::thread::scope(|scope| {
            scope.spawn(|| crash(&recovery));
            outages(&Stack::start("papers-check", "--no-build"));
        });
    } else {
        let stack = Stack::start("papers-check", "--build");
        outages(&stack);
        crash(&stack);
    }
}

fn outages(stack: &Stack) {
    let vet = everything_is_on(stack);
    the_reader_is_off(stack);
    the_tagger_is_off(stack);
    the_database_is_off(stack);
    the_file_store_is_off(stack, vet);
    a_person_is_right_for_ever(stack, vet);
    stack.wait_for_the_end();
}

fn crash(stack: &Stack) {
    a_long_file_holds_up_nobody_and_survives_a_crash(stack);
    stack.wait_for_the_end();
}

fn everything_is_on(stack: &Stack) -> i64 {
    let id = stack.put_in("vet-bill.jpg");
    stack.wait_for_values(id, VET);
    assert!(stack.text(id, 1).contains("Dental cleaning under anesthesia"));
    let amount = stack.value(id, "amount");
    let place = &amount["place"]["quad"];
    // The total stands on the right of the photo, a bit above its middle.
    assert!(
        place[0][0].as_f64().unwrap() > 0.6 && (0.3..0.6).contains(&place[0][1].as_f64().unwrap()),
        "{amount}"
    );
    let bill = &stack.paper(id)["bill"];
    let lines = bill["lines"].as_array().unwrap().iter();
    let lines: Vec<_> = lines
        .map(|l| (l["name"].as_str().unwrap(), l["amount"].as_i64().unwrap()))
        .collect();
    let wanted = [
        ("Dental cleaning under anesthesia", 21500),
        ("Extraction, one premolar", 4800),
        ("Pain relief, 5 days", 2340),
    ];
    assert_eq!(
        (lines.as_slice(), &bill["unsure"]),
        (wanted.as_slice(), &json!(true)),
        "{bill}"
    );
    assert_eq!(bill["difference"], 0, "{bill}");
    assert_eq!(stack.put_in("vet-bill.jpg"), id, "the same file is the same paper");
    stack.wait_for_the_end();
    id
}

fn the_reader_is_off(stack: &Stack) {
    let mut id = 0;
    stack.without("reader", || {
        id = stack.put_in("jp-power.jpg");
        stack.wait_for_trouble("unread", id, "the reader");
    });
    stack.wait_for_values(id, POWER);
    assert!(stack.text(id, 1).contains("再生可能エネルギー発電促進賦課金"));
}

fn the_tagger_is_off(stack: &Stack) {
    let mut id = 0;
    stack.without("tagger", || {
        id = stack.put_in("cn-water.jpg");
        stack.wait_for_text(id, 1, "居民生活用水");
        stack.wait_for_trouble("untagged", id, "the tagger");
    });
    stack.wait_for_values(id, WATER);
}

/// Then nothing can be noted, and whoever brings a paper has to be told.
fn the_database_is_off(stack: &Stack) {
    stack.without("database", || {
        let answer = stack.try_put_in("rent-letter.pdf");
        assert_eq!(answer, Err(Some(StatusCode::SERVICE_UNAVAILABLE)));
    });
    let id = stack.put_in("rent-letter.pdf");
    stack.wait_for_values(id, RENT);
    assert!(
        stack
            .text(id, 1)
            .contains("the monthly rent for Apartment 4B will be $1,865.00")
    );
}

fn the_file_store_is_off(stack: &Stack, known: i64) {
    stack.without_files(|| {
        let answer = stack.try_put_in("manual.pdf");
        assert_eq!(answer, Err(Some(StatusCode::SERVICE_UNAVAILABLE)));
        stack.compose(&["exec", "records", "papers", "again", "reading"]);
        stack.wait_for_trouble("unread", known, "the file store");
    });
    stack.wait_for_the_end();
    stack.wait_for_values(known, VET);
}

fn a_person_is_right_for_ever(stack: &Stack, id: i64) {
    let url = format!("{}/papers/{id}/values/sender", stack.records);
    let request = stack.http.put(url).bearer_auth(SECRET);
    let said = request.json(&json!({ "value": "Dr. Fern" })).send().unwrap();
    assert_eq!(said.status(), StatusCode::NO_CONTENT);
    let corrected = [VET[0], "Dr. Fern", VET[2], VET[3], VET[4], VET[5]];
    stack.wait_for_values(id, corrected);
    for what in ["tagging", "reading"] {
        stack.compose(&["exec", "records", "papers", "again", what]);
        stack.wait_for_the_end();
    }
    assert_eq!(stack.put_in("vet-bill.jpg"), id);
    stack.wait_for_the_end();
    stack.wait_for_values(id, corrected);
    assert_eq!(stack.value(id, "sender")["guessed"], "Mossfoot Veterinary");
}

fn a_long_file_holds_up_nobody_and_survives_a_crash(stack: &Stack) {
    let long = stack.put_in("long-scan.pdf");
    let manual = stack.put_in("manual.pdf");
    // It has its own text, so nothing of it is read from pictures.
    stack.wait_for_text(manual, 40, "Norrvik Tide 8 · page 40");
    wait("the name of the manual", || {
        (stack.value(manual, "model")["state"] == "found").then_some(())
    });
    assert_eq!(stack.value(manual, "date")["state"], "none");
    assert_eq!(stack.value(manual, "maker")["value"], "Norrvik");
    let reading = &stack.paper(long)["reading"];
    assert_ne!(
        reading["finished"], true,
        "the manual came later and is done first: {reading}"
    );
    stack.compose(&["kill", "records"]);
    stack.up("records");
    // Numbers in the middle and on the last page.
    stack.wait_for_text(long, 9, "999");
    stack.wait_for_text(long, 14, "1554");
}
