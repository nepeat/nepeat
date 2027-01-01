//! Questions to Claude, with stand-ins for the API and for Claude Code.

mod common;
use common::*;
use mailreceipts::{
    ledger::Costs,
    sonnet::{
        Item, Options, Side,
        api::{Api, Credential},
        ask, check, check_side,
        claude_code::subscription,
    },
};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{Arc, Mutex},
};

const UNSURE: &str = "<p>Your plan renews. Amount $9.00.</p>";

fn verdict(id: i64, changes: Value) -> Value {
    let mut base = json!({"id": id, "outcome": "receipt", "document": "email", "vendor": "Lamp Shop", "date": "2024-03-05",
        "total": "9.00", "currency": "USD", "order_number": "", "reason": "renewal charge"});
    for (name, value) in changes.as_object().unwrap() {
        base[name] = value.clone();
    }
    base
}

type Seen = Arc<Mutex<Vec<(String, Value)>>>;

/// Answers each request with what `reply` makes of its number and its body: a status, headers and a body.
fn server(reply: impl Fn(usize, &Value) -> (u16, String, Value) + Send + 'static) -> (String, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (mut head, mut length) = (String::new(), 0);
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                head += &line;
                if line.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            let number = {
                let mut log = log.lock().unwrap();
                log.push((head, body.clone()));
                log.len()
            };
            let (status, headers, answer) = reply(number, &body);
            let answer = answer.to_string();
            write!(
                stream,
                "HTTP/1.1 {status} x\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n{headers}\r\n{answer}",
                answer.len()
            )
            .unwrap();
        }
    });
    (address, seen)
}

fn said(verdicts: Vec<Value>) -> Value {
    json!({"model": "claude-sonnet-test", "usage": {"input_tokens": 1000, "output_tokens": 100}, "stop_reason": "end_turn",
        "content": [{"type": "text", "text": json!({"verdicts": verdicts}).to_string()}]})
}

/// The messages a question is about.
fn ids(body: &Value) -> Vec<i64> {
    let question = body["messages"][0]["content"].as_str().unwrap();
    let marks = question
        .lines()
        .filter(|line| line.starts_with("=== ") && line.contains(" message "));
    marks
        .map(|line| line.split(' ').nth(3).unwrap().parse().unwrap())
        .collect()
}

fn options() -> Options {
    Options {
        batch: 10,
        wait: 0,
        most: None,
        workers: 1,
        limit: None,
    }
}

fn api(desk: &Desk, address: &str) -> Api {
    Api::at(
        address,
        Credential::Key("secret-key".into()),
        Costs::of(&desk.db()).unwrap(),
    )
}

#[test]
fn verdicts_are_checked_saved_and_never_asked_for_twice() {
    let desk = Desk::new();
    let letters: Vec<_> = (0..4)
        .map(|n| letter(&format!("Order {n}"), UNSURE).id(&n.to_string()))
        .collect();
    desk.scan("one", &letters);
    assert_eq!(desk.outcomes(), ["uncertain"; 4]);
    let (address, seen) = server(|_, body| {
        let changes = |id| match id {
            2 => json!({"total": "99.00"}),
            3 => json!({"outcome": "not_receipt"}),
            4 => json!({"outcome": "needs_visit"}),
            _ => json!({}),
        };
        (
            200,
            String::new(),
            said(ids(body).into_iter().map(|id| verdict(id, changes(id))).collect()),
        )
    });
    let (db, api) = (desk.db(), api(&desk, &address));
    ask(&db, &api, &options()).unwrap();
    ask(&db, &api, &options()).unwrap();
    assert_eq!(desk.outcomes(), ["ready", "needs_person", "not_receipt", "needs_visit"]);
    let seen = seen.lock().unwrap();
    assert_eq!(
        seen.iter().map(|(_, body)| ids(body)).collect::<Vec<_>>(),
        [vec![1, 2, 3, 4], vec![2]]
    );
    let (head, body) = &seen[0];
    assert!(head.to_lowercase().contains("x-api-key: secret-key"));
    assert!(body.get("tools").is_none() && body["output_config"]["format"]["type"] == "json_schema");
    let status = desk.run(&["status"]);
    assert_eq!(
        status["verdicts"],
        json!({"claude-sonnet-test": 3, "claude-sonnet-test invalid": 1})
    );
    assert_eq!(status["api"], json!({"calls": 2, "dollars": 0.006}));
}

#[test]
fn a_busy_api_is_asked_again_and_a_refusal_is_not() {
    let desk = Desk::new();
    desk.scan("one", &[letter("Order 1", UNSURE).id("a")]);
    let (address, seen) = server(|number, body| match number {
        1 => (429, "retry-after: 1\r\n".into(), json!({})),
        2 => (529, "retry-after: 0\r\n".into(), json!({})),
        _ => (
            200,
            String::new(),
            said(ids(body).into_iter().map(|id| verdict(id, json!({}))).collect()),
        ),
    });
    let begun = std::time::Instant::now();
    ask(&desk.db(), &api(&desk, &address), &options()).unwrap();
    assert!(begun.elapsed().as_secs_f64() > 1.0);
    assert_eq!(
        (desk.outcomes(), seen.lock().unwrap().len()),
        (vec!["ready".to_owned()], 3)
    );
    // Calls that were turned away cost nothing.
    assert_eq!(desk.run(&["status"])["api"]["calls"], 1);

    let desk = Desk::new();
    desk.scan("one", &[letter("Order 1", UNSURE).id("a")]);
    let limit = Options {
        limit: Some(0.0),
        ..options()
    };
    let (address, seen) = server(|_, _| (400, String::new(), json!({"error": {"type": "invalid_request_error"}})));
    assert!(ask(&desk.db(), &api(&desk, &address), &limit).is_err());
    assert_eq!(seen.lock().unwrap().len(), 0);
    let error = ask(&desk.db(), &api(&desk, &address), &options())
        .unwrap_err()
        .to_string();
    assert!(error.contains("400, invalid_request_error"), "{error}");
    assert_eq!(seen.lock().unwrap().len(), 3);
    assert_eq!(desk.outcomes(), ["uncertain"]);
}

#[test]
fn a_second_opinion_overrules_the_rules_but_not_an_attached_invoice() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Your order confirmation", RECEIPT).id("a"),
            letter("Your order confirmation", &RECEIPT.replace("20441", "20442")).id("b"),
            letter("Your invoice", "").id("c").file(
                "invoice.pdf",
                "application/pdf",
                pdf("Invoice 99123 Total $44.10"),
            ),
        ],
    );
    let (address, seen) = server(|_, body| {
        let changes = |id| {
            if id == 1 {
                json!({"total": "40.00"})
            } else {
                json!({"outcome": "not_receipt"})
            }
        };
        (
            200,
            String::new(),
            said(ids(body).into_iter().map(|id| verdict(id, changes(id))).collect()),
        )
    });
    let (db, api) = (desk.db(), api(&desk, &address));
    check_side(&db, &api, &options(), Side::Accepted).unwrap();
    check_side(&db, &api, &options(), Side::Accepted).unwrap();
    assert_eq!(
        (desk.outcomes(), seen.lock().unwrap().len()),
        (vec!["ready".to_owned(); 3], 1)
    );
    desk.run(&["decide"]);
    assert_eq!(desk.outcomes(), ["ready", "not_receipt", "ready"]);
    assert!(desk.column("SELECT plan FROM messages WHERE id = 1")[0].contains(r#""amount":"40.00""#));
}

#[test]
fn a_verdict_must_fit_the_message() {
    let item = Item {
        subject: "Order".into(),
        text: "Amount $9.00".into(),
        ..Item::default()
    };
    assert_eq!(check(Some(&verdict(1, json!({}))), &item), "");
    assert_eq!(check(Some(&verdict(1, json!({"total": "9"}))), &item), "");
    assert!(!check(None, &item).is_empty());
    for changes in [
        json!({"total": "9.01"}),
        json!({"total": "nine"}),
        json!({"order_number": "A-1"}),
        json!({"outcome": "file it"}),
        json!({"date": "yesterday"}),
        json!({"currency": "dollars"}),
        json!({"reason": 5}),
        json!({"vendor": "x".repeat(301)}),
    ] {
        assert!(
            !check(Some(&verdict(1, changes.clone())), &item).is_empty(),
            "{changes}"
        );
    }
}

#[test]
fn claude_code_must_use_a_subscription() {
    let good =
        json!({"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": "max"});
    assert_eq!(subscription(&good).unwrap(), "max");
    for (name, value) in [
        ("loggedIn", json!(false)),
        ("authMethod", json!("api_key")),
        ("apiProvider", json!("bedrock")),
        ("subscriptionType", json!(null)),
        ("apiKeySource", json!("ANTHROPIC_API_KEY")),
    ] {
        let mut status = good.clone();
        status[name] = value;
        assert!(subscription(&status).is_err(), "{name}");
    }
}

#[test]
fn claude_code_gets_no_tools_and_no_keys() {
    use std::os::unix::fs::PermissionsExt;
    let desk = Desk::new();
    desk.scan("one", &[letter("Order 1", UNSURE).id("a")]);
    let answer = json!({"is_error": false, "modelUsage": {"claude-sonnet-test": {}},
        "structured_output": {"verdicts": [verdict(1, json!({}))]}});
    let status =
        json!({"loggedIn": true, "authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": "max"});
    let script = format!(
        "#!/bin/sh\nif [ \"$1\" = auth ]; then echo '{status}'; exit; fi\n(env; pwd; echo \"$@\") > {}\ncat > /dev/null\necho '{answer}'\n",
        desk.path("seen").display()
    );
    std::fs::create_dir(desk.path("tools")).unwrap();
    std::fs::write(desk.path("tools/claude"), script).unwrap();
    std::fs::set_permissions(desk.path("tools/claude"), std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut command = desk.command(&["ask", "--by", "claude-code"]);
    command
        .env(
            "PATH",
            format!("{}:{}", desk.path("tools").display(), std::env::var("PATH").unwrap()),
        )
        .env("ANTHROPIC_API_KEY", "secret-key");
    common::answer(finish(command, ""));
    assert_eq!(desk.outcomes(), ["ready"]);
    let seen = std::fs::read_to_string(desk.path("seen")).unwrap();
    assert!(
        !seen.contains("secret-key")
            && seen.contains("--tools  --strict-mcp-config")
            && seen.contains("mailreceipts-claude-")
    );
}
