//! Whole runs over invented dumps.

mod common;
use common::*;
use serde_json::json;
use std::{fs, io::Write, process::Command};

const UNSURE: &str = "<p>Your plan renews. Amount $9.00.</p>";

fn other(number: &str) -> String {
    RECEIPT.replace("LAMP-20441", number)
}

#[test]
fn every_kind_of_file_has_the_same_messages() {
    let desk = Desk::new();
    let data = mbox(&[
        letter("One", "").bytes(),
        letter("Two", "")
            .text("From here on\n\nFrom a friend\n\nFrom a@b Tue Mar 05 10:00:00 2024\n\nbye")
            .bytes(),
        letter("Three", "").bytes(),
    ]);
    fs::write(desk.path("plain.mbox"), &data).unwrap();
    tgz(&desk.path("packed.tgz"), &data);
    let mut zip = zip::ZipWriter::new(fs::File::create(desk.path("zipped.zip")).unwrap());
    zip.start_file("Takeout/archive_browser.html", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.start_file("Takeout/Mail/All mail.mbox", zip::write::SimpleFileOptions::default())
        .unwrap();
    zip.write_all(&data).unwrap();
    zip.finish().unwrap();
    for (dump, name) in [("a", "plain.mbox"), ("b", "packed.tgz"), ("c", "zipped.zip")] {
        let counts = desk.run(&["scan", dump, desk.path(name).to_str().unwrap()]);
        assert_eq!(counts["dumps"][dump]["counted"], 3);
    }
    let places = |source: u8| {
        desk.column(&format!(
            "SELECT offset || ' ' || length FROM messages WHERE source = {source} ORDER BY id"
        ))
    };
    assert_eq!(places(1), places(2));
    assert_eq!(places(1), places(3));
}

#[test]
fn an_mbox_of_another_program_needs_a_blank_line_before_each_message() {
    let desk = Desk::new();
    let line = "From a@b.example Tue Mar  5 10:00:00 2024\n";
    let text = format!("stray\n{line}Subject: One\n\ntext\n{line}still the first\n\n{line}Subject: Two\n\ntext\n");
    fs::write(desk.path("a.mbox"), text).unwrap();
    let counts = desk.run(&["count", "a", desk.path("a.mbox").to_str().unwrap()]);
    assert_eq!(
        (&counts["dumps"]["a"]["counted"], &counts["dumps"]["a"]["stray"]),
        (&json!(2), &json!(6))
    );
}

#[test]
fn a_scan_goes_on_where_it_stopped_and_leaves_the_dump_alone() {
    let desk = Desk::new();
    // Large enough for several groups.
    let mails: Vec<_> = (0..30)
        .map(|n| {
            letter(&format!("Mail {n}"), "")
                .id(&n.to_string())
                .text(&"word ".repeat(100_000))
                .bytes()
        })
        .collect();
    let path = desk.path("one.tgz");
    tgz(&path, &mbox(&mails));
    let before = fs::read(&path).unwrap();
    let dump = ["scan", "one", path.to_str().unwrap()];
    desk.run(&dump);
    let first = desk.column("SELECT offset || key FROM messages ORDER BY offset");
    {
        let db = desk.db();
        let to: i64 = db
            .query_row("SELECT offset + length FROM messages WHERE id = 8", [], |row| {
                row.get(0)
            })
            .unwrap();
        db.execute("DELETE FROM messages WHERE id > 8", []).unwrap();
        db.execute("UPDATE sources SET done = 0, scanned_to = ?", [to]).unwrap();
    }
    // A copy that was not finished is made again.
    for file in fs::read_dir(desk.path("home/copies")).unwrap() {
        let file = file.unwrap().path();
        if file.extension().is_some_and(|end| end == "json") {
            fs::remove_file(file).unwrap();
        }
    }
    desk.run(&dump);
    assert_eq!(desk.column("SELECT offset || key FROM messages ORDER BY offset"), first);
    desk.run(&["decide"]);
    assert_eq!(
        desk.run(&["status"])["dumps"]["one"]["outcomes"],
        json!({"not_receipt": 30})
    );
    assert_eq!(fs::read(&path).unwrap(), before);
    tgz(&path, &mbox(&mails[1..]));
    assert!(!desk.try_run(&dump, "").status.success());
}

#[test]
fn outcomes() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Your order confirmation", RECEIPT).id("a"),
            letter("Your receipt LAMP-20441", RECEIPT).id("b").file(
                "receipt.pdf",
                "application/pdf",
                pdf("Total $44.10"),
            ),
            letter("Your order confirmation", &other("LAMP-7"))
                .id("c")
                .labels("Spam"),
            letter("Your receipt", r#"<a href="https://shop.example/1">View receipt</a>"#).id("d"),
            letter("Your receipt", "")
                .id("e")
                .file("receipt.pdf", "application/pdf", b"broken".to_vec()),
            letter(
                "Your refund",
                "<p>Order number: LAMP-20441</p><p>Refund amount: $4.00</p>",
            )
            .id("f"),
            letter("Hello", "").id("g"),
            letter("Your order confirmation", &RECEIPT.replace("$44.10", "$50.00")).id("h"),
        ],
    );
    desk.scan(
        "two",
        &[letter("Your order confirmation", RECEIPT).id("a").labels("Archived")],
    );
    assert_eq!(
        desk.outcomes(),
        [
            "linked",
            "ready",
            "spam",
            "needs_visit",
            "needs_person",
            "ready",
            "not_receipt",
            "ready",
            "duplicate"
        ]
    );
    assert_eq!(
        desk.run(&["lists"]),
        json!({"needs_visit": 1, "needs_person": 1, "in_papers": 0})
    );
}

#[test]
fn later_messages_belong_to_their_order() {
    let desk = Desk::new();
    let parcel = RECEIPT.replace("$44.10", "$20.00");
    let apart = parcel.replace("20441", "555");
    let two = RECEIPT.to_owned() + &other("LAMP-20442").replace("$44.10", "$20.00");
    let bare = "<p>Lamp</p><p>Total: $61.00</p><p>Paid with card ending 1111. Billing address: home</p>";
    desk.scan(
        "one",
        &[
            letter("Your lamp order has shipped", &parcel).id("a"),
            letter("Your order confirmation", &two).id("b"),
            letter("Your lamp order has shipped", &apart).id("c"),
            letter("Your lamp order has shipped", &apart.replace("$20.00", "$30.00")).id("d"),
            letter(
                "Order update",
                "<p>Your plan renews. Order number: LAMP-20441. It is $9.00.</p>",
            )
            .id("e"),
            letter("Your order has shipped", &other("LAMP-20442")).id("f"),
            letter("ORDER CONFIRMED: receipt for a lamp", bare).id("g"),
            letter("Receipt, ORDER UPDATE: lamp", bare)
                .id("h")
                .date("Thu, 14 Mar 2024 10:00:00 +0000"),
            letter("Receipt, ORDER UPDATE: lamp", &bare.replace("61", "62")).id("i"),
        ],
    );
    assert_eq!(
        desk.outcomes(),
        [
            "linked", "ready", "ready", "ready", "linked", "linked", "ready", "linked", "ready"
        ]
    );
}

#[test]
fn a_forwarded_receipt_is_linked_to_the_original() {
    let desk = Desk::new();
    let forward = "<p>From: Lamp Shop &lt;orders@lamps.example&gt;</p>".to_owned() + RECEIPT;
    desk.scan(
        "one",
        &[
            letter("Fwd: Your order confirmation", &forward)
                .from("A Friend <friend@home.example>")
                .id("a"),
            letter("Your order confirmation", RECEIPT).id("b"),
            letter("Fwd: Your order confirmation", &forward.replace("20441", "20449"))
                .from("A Friend <friend@home.example>")
                .id("c"),
        ],
    );
    assert_eq!(desk.outcomes(), ["linked", "ready", "ready"]);
}

#[test]
fn one_payment_told_by_the_shop_and_the_payment_service() {
    let desk = Desk::new();
    let paid = "<p>You paid $44.10 to Lamp Shop.</p><p>Transaction ID: 8XK11223344</p><p>Payment method: card</p>";
    let service = |id: &str, html: &str| {
        letter("Receipt for your payment", html)
            .from("PayFast <service@payfast.example>")
            .id(id)
    };
    desk.scan(
        "one",
        &[
            service("a", paid),
            letter("Your order confirmation", RECEIPT).id("b"),
            // The same sum to another shop, and a second payment that has no order.
            service("c", &paid.replace("Lamp Shop", "Chair Barn").replace("8XK1", "8XK2")),
            service("d", &paid.replace("8XK1", "8XK3")),
            // A month later it is another payment.
            service("e", &paid.replace("8XK1", "8XK4")).date("Fri, 05 Apr 2024 10:00:00 +0000"),
        ],
    );
    assert_eq!(desk.outcomes(), ["linked", "ready", "ready", "ready", "ready"]);
}

#[test]
fn the_message_of_the_shop_is_kept_and_not_that_of_the_payment_service() {
    let padding = "Your protection, your rights and how to reach us. ".repeat(60);
    let paid = format!(
        "<p>You paid $44.10 to Lamp Shop.</p><p>Transaction ID: 8XK11223344</p><p>Payment method: card</p><p>{padding}</p>"
    );
    let shop = RECEIPT.to_owned() + "<p>Paid with PayPal</p>";
    let asks = "<p>Invoice number: LAMP-20441</p><p>Order total: $44.10</p><p>Amount due: $44.10</p><p>Pay now with PayPal</p>";
    let bill = ("invoice.pdf".to_owned(), pdf("Invoice LAMP-20441 Total $44.10"));
    for (about, subject, html, files, kept) in [
        (
            "the larger message of the service",
            "Your order confirmation",
            shop.as_str(),
            vec![],
            ["linked", "ready"],
        ),
        (
            "an invoice that is not paid",
            "Invoice for your order",
            asks,
            vec![],
            ["ready", "linked"],
        ),
        (
            "a receipt that names a balance",
            "Your payment receipt",
            asks,
            vec![],
            ["linked", "ready"],
        ),
        (
            "the same with its file",
            "Invoice for your order",
            asks,
            vec![bill],
            ["linked", "ready"],
        ),
    ] {
        let desk = Desk::new();
        let mut mail = letter(subject, html).from("Lamp Shop <billing@lamps.example>").id("b");
        for (name, data) in files {
            mail = mail.file(&name, "application/pdf", data);
        }
        let service = letter("Receipt for your payment", &paid)
            .from("PayPal <service@paypal.com>")
            .id("a");
        desk.scan("one", &[service, mail]);
        assert_eq!(desk.outcomes(), kept, "{about}");
    }
}

const PAYPAL: &str = "PayPal <service@paypal.com>";

fn at(time: &str) -> String {
    format!("Tue, 05 Mar 2024 {time}")
}

fn paid(id: &str, time: &str, more: &str) -> Letter {
    let html = format!("<p>You paid $44.10 to Lamp Shop.</p><p>Payment method: card</p><p>{more}</p>");
    letter("Receipt for your payment", &html)
        .from(PAYPAL)
        .id(id)
        .date(&at(time))
}

fn order(id: &str, time: &str, number: &str) -> Letter {
    let html = RECEIPT.replace("LAMP-20441", number) + "<p>Paid with PayPal</p>";
    letter("Your order confirmation", &html).id(id).date(&at(time))
}

/// The Message-IDs of what was linked, with what each was linked to.
fn links(desk: &Desk) -> Vec<String> {
    desk.column(
        "SELECT substr(m.message_id, 1, 1) || ' ' || substr(k.message_id, 1, 1) FROM messages m \
         JOIN messages k ON k.id = m.primary_id ORDER BY 1",
    )
}

#[test]
fn two_payments_of_one_sum_on_one_day_are_matched_by_time() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            paid("a", "19:09:55 -0700", ""),
            order("b", "08:36:15 -0700", "LAMP-20441"),
            // The same minute, in another time zone.
            paid("c", "15:36:45 +0000", ""),
        ],
    );
    assert_eq!(links(&desk), ["c b"]);
    assert_eq!(desk.outcomes(), ["ready", "ready", "linked"]);
}

#[test]
fn an_order_number_decides_before_the_time() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            order("a", "10:01:00 +0000", "LAMP-20441"),
            order("b", "15:00:00 +0000", "LAMP-20442"),
            paid("c", "10:00:00 +0000", "Order number: LAMP-20442"),
        ],
    );
    assert_eq!(links(&desk), ["c b"]);
}

#[test]
fn one_order_takes_one_message_of_each_sender() {
    let desk = Desk::new();
    let market = letter(
        "Your order confirmation",
        "<p>Order total: $44.10</p><p>Sold by Lamp Shop, paid with PayPal</p>",
    )
    .from("Market <orders@market.example>")
    .id("d")
    .date(&at("09:59:30 +0000"));
    let lamps = letter(
        "Your order confirmation",
        &(RECEIPT.to_owned() + "<p>Paid with PayPal on Market</p>"),
    )
    .id("a")
    .date(&at("10:00:00 +0000"))
    .file("invoice.pdf", "application/pdf", pdf("Invoice LAMP-20441 Total $44.10"));
    desk.scan(
        "one",
        &[
            lamps,
            paid("b", "10:01:00 +0000", ""),
            paid("c", "10:02:00 +0000", ""),
            market,
        ],
    );
    // The second payment is another one, and stays.
    assert_eq!(links(&desk), ["b a", "d a"]);
    assert_eq!(desk.outcomes(), ["ready", "linked", "ready", "linked"]);
}

#[test]
fn a_payment_follows_its_shop_to_the_message_that_is_kept() {
    let desk = Desk::new();
    // The market does not name the payment service, and only the seller names both.
    let market = letter(
        "Your order confirmation",
        "<p>Order number: 20-44551-10001</p><p>Order total: $44.10</p><p>Sold by Lamp Shop</p>",
    )
    .from("Market <orders@market.example>")
    .id("a")
    .date(&at("10:00:02 +0000"))
    .file(
        "invoice.pdf",
        "application/pdf",
        pdf("Invoice 20-44551-10001 Total $44.10"),
    );
    let seller = letter(
        "Your order confirmation",
        &(RECEIPT.to_owned() + "<p>Paid with PayPal on Market</p>"),
    )
    .id("c")
    .date(&at("10:03:20 +0000"));
    desk.scan("one", &[market, paid("b", "10:00:00 +0000", ""), seller]);
    assert_eq!(links(&desk), ["b a", "c a"]);
}

#[test]
fn a_shipping_notice_of_a_payment_service_belongs_to_its_payment() {
    let desk = Desk::new();
    let notice = paid(
        "b",
        "12:00:00 +0000",
        "Subtotal: $44.10. Billing address: here. Transaction ID: 9XK11223344",
    );
    desk.scan(
        "one",
        &[
            paid("a", "10:00:00 +0000", "Transaction ID: 8XK11223344"),
            Letter {
                subject: "More details on your shipment".into(),
                ..notice
            },
        ],
    );
    assert_eq!(links(&desk), ["b a"]);
}

#[test]
fn a_refund_is_never_linked_to_a_payment() {
    let refund = |id: &str, from: &str, subject: &str, number: &str| {
        letter(
            subject,
            &format!("<p>Order number: {number}</p><p>Refund amount: $44.10</p><p>Payment method: card. Subtotal: $44.10. Billing address: here</p>"),
        )
        .from(from)
        .id(id)
        .date(&at("12:00:00 +0000"))
    };
    let shop = "Lamp Shop <orders@lamps.example>";
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            paid("a", "10:00:00 +0000", ""),
            // By the sum, and by the number.
            refund("b", PAYPAL, "You have a refund from Lamp Shop Shipping", "9XK11223344"),
            order("c", "10:00:10 +0000", "LAMP-20441"),
            refund("d", shop, "Your refund from Lamp Shop is on the way", "LAMP-20441"),
        ],
    );
    let refunds = desk.column(
        "SELECT substr(message_id, 1, 1) || json_extract(plan, '$.shipping') FROM messages \
         WHERE json_extract(plan, '$.refund') ORDER BY id",
    );
    assert_eq!(refunds, ["b1", "d1"]);
    let mixed = desk.column(
        "SELECT m.message_id FROM messages m JOIN messages k ON k.id = m.primary_id \
         WHERE json_extract(m.plan, '$.refund') != json_extract(k.plan, '$.refund')",
    );
    assert!(mixed.is_empty(), "{mixed:?}");
    assert_eq!(desk.outcomes()[0], "linked");
    assert_eq!(desk.outcomes()[2], "ready");
}

#[test]
fn mail_through_a_group_counts_for_its_real_sender() {
    let desk = Desk::new();
    let group = |mut mail: Letter, name: &str, real: &str| {
        mail.headers += &format!("X-Original-Sender: {real}\nX-Original-From: {name} <{real}>\n");
        mail.from(&format!("\"'{name}' via Accounts\" <accounts@club.example>"))
    };
    let padding = "How to reach us. ".repeat(100);
    let paid = format!("<p>You paid $44.10 to Lamp Shop.</p><p>Payment method: card</p><p>{padding}</p>");
    let service = letter("Receipt for your payment", &paid).id("a");
    let shop = RECEIPT.to_owned() + "<p>Paid with PayPal</p>";
    let order = letter("Your order confirmation", &shop).id("b");
    let parcel = letter(
        "Your order has shipped",
        "<p>Order number: LAMP-20441</p><p>Order total: $44.10</p>",
    )
    .id("c");
    desk.scan(
        "one",
        &[
            group(service, "PayPal", "service@paypal.com"),
            group(order, "Lamp Shop", "orders@lamps.example"),
        ],
    );
    assert_eq!(desk.outcomes(), ["linked", "ready"]);

    // The same after the order was filed under the name of the group.
    desk.db()
        .execute(
            "UPDATE messages SET outcome = 'filed', plan = json_set(plan, '$.domain', 'club.example'), \
             found = json_set(found, '$.domain', 'club.example') WHERE outcome = 'ready'",
            [],
        )
        .unwrap();
    desk.scan("two", &[parcel]);
    let path = desk.path("one.tgz");
    desk.run(&["scan", "one", path.to_str().unwrap(), "--again"]);
    desk.run(&["decide"]);
    assert_eq!(desk.outcomes()[..2], ["linked", "filed"]);
    assert_eq!(desk.outcomes()[2], "linked");
    assert_eq!(
        desk.column("SELECT json_extract(plan, '$.domain') FROM messages WHERE outcome = 'filed'"),
        ["lamps.example"]
    );
}

#[test]
fn two_credit_notes_for_one_booking_are_both_filed() {
    let desk = Desk::new();
    let note = |number: &str, id: &str| {
        letter(
            &format!("Your credit note {number} for booking 7700112233"),
            "<p>Please find it attached.</p>",
        )
        .from("Wheels <billing@wheels.example>")
        .id(id)
        .file(
            &format!("{number}.pdf"),
            "application/pdf",
            pdf("Credit Note Invoice VAT Total amount $60.00"),
        )
    };
    desk.scan("one", &[note("9900000000000001", "a"), note("9900000000000002", "b")]);
    assert_eq!(desk.outcomes(), ["ready", "ready"]);
    assert_eq!(
        desk.column("SELECT json_extract(plan, '$.number') FROM messages ORDER BY id"),
        ["9900000000000001", "9900000000000002"]
    );
}

#[test]
fn a_rental_agreement_is_not_a_receipt() {
    let desk = Desk::new();
    let text = "RENTAL AGREEMENT 7700112233 Invoice recipient VAT Prepaid - amount paid already: $60.00";
    let charged = "RENTAL AGREEMENT 7700112233 Invoice recipient VAT Total charged: $300.00";
    desk.scan(
        "one",
        &[
            letter(
                "Your Rental Agreement 7700112233",
                "<p>It is attached. Drive safely.</p>",
            )
            .from("Wheels <hello@wheels.example>")
            .id("a")
            .file("RA_7700112233.pdf", "application/pdf", pdf(text)),
            letter(
                "Your Rental Agreement 7700112244",
                "<p>It is attached. Welcome back.</p>",
            )
            .from("Wheels <hello@wheels.example>")
            .id("b")
            .file("RA_7700112244.pdf", "application/pdf", pdf(charged)),
        ],
    );
    assert_eq!(desk.outcomes(), ["not_receipt", "ready"]);
}

#[test]
fn copies_without_a_message_id_and_one_id_on_different_mail() {
    let desk = Desk::new();
    let mail = letter("Your order confirmation", RECEIPT);
    desk.scan("one", &[mail.clone().labels("Spam")]);
    desk.scan("two", &[mail.labels("Inbox,Opened")]);
    assert_eq!(desk.outcomes(), ["duplicate", "ready"]);
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Receipt 1", RECEIPT).id("x"),
            letter("Receipt 2", &other("LAMP-20442")).id("x"),
        ],
    );
    assert_eq!(desk.outcomes(), ["ready", "ready"]);
}

#[test]
fn a_local_rule_decides() {
    let desk = Desk::new();
    desk.scan("one", &[letter("Your order confirmation", RECEIPT).id("a")]);
    desk.run(&["rule", "@lamps.example", "not_receipt", "--why", "test"]);
    assert_eq!(desk.outcomes(), ["not_receipt"]);
    desk.run(&[
        "rule",
        "orders@lamps.example",
        "receipt",
        "--subject",
        "^your order",
        "--why",
        "test",
    ]);
    assert_eq!(desk.outcomes(), ["ready"]);
    assert!(
        !desk
            .try_run(&["rule", "a@b.example", "receipt", "--subject", "(", "--why", "x"], "")
            .status
            .success()
    );
}

#[test]
fn printing_is_offline_and_repeatable() {
    let desk = Desk::new();
    desk.scan("one", &[letter("Your order confirmation", RECEIPT).id("a")]);
    desk.run(&["prepare"]);
    let sha = desk.column("SELECT sha256 FROM documents");
    let path = desk.path(&format!("home/documents/{}/{}.pdf", &sha[0][..2], sha[0]));
    mailreceipts::pdf::PROGRAM.get_or_init(|| PROGRAM.into());
    let text = mailreceipts::pdf::text(&fs::read(&path).unwrap()).unwrap();
    assert!(
        text.contains("44.10") && text.contains("orders@lamps.example") && !text.contains("SCRIPTED"),
        "{text}"
    );
    desk.db().execute("DELETE FROM documents", []).unwrap();
    fs::remove_file(path).unwrap();
    desk.run(&["prepare"]);
    assert_eq!(desk.column("SELECT sha256 FROM documents"), sha);
}

#[test]
fn an_attached_pdf_is_filed_unchanged_and_once() {
    let desk = Desk::new();
    let data = pdf("Receipt 99123 Total $44.10");
    let path = desk.scan(
        "one",
        &[letter("Your receipt", "")
            .id("a")
            .file("receipt.pdf", "application/pdf", data.clone())],
    );
    desk.run(&["prepare"]);
    let next = desk.run(&["next", "--pilot"]);
    let document = next[0]["document"].to_string();
    let sha = desk.column("SELECT sha256 FROM documents");
    assert_eq!(
        fs::read(desk.path(&format!("home/documents/{}/{}.pdf", &sha[0][..2], sha[0]))).unwrap(),
        data
    );

    // A stand-in for curl that keeps what it was given.
    let tools = desk.path("tools");
    fs::create_dir(&tools).unwrap();
    script(
        &tools.join("curl"),
        &format!("echo \"$@\" > {0}/arguments; cat > {0}/input", desk.path("").display()),
    );
    let send = |upload: &str, address: &str| {
        let mut command = desk.command(&["send", &document, upload]);
        command.env(
            "PATH",
            format!("{}:{}", tools.display(), std::env::var("PATH").unwrap()),
        );
        finish(command, address)
    };
    assert!(!send("upload-0", "http://papers.example/u/abc").status.success());
    assert!(
        !send("upload-0", "https://papers.example/u/abc\nX: \"y")
            .status
            .success()
    );
    assert!(
        send("upload-1", "https://papers.example/u/abc\nAuthorization: Bearer abc\n")
            .status
            .success()
    );
    assert_eq!(
        fs::read_to_string(desk.path("input")).unwrap(),
        "url = \"https://papers.example/u/abc\"
header = \"Authorization: Bearer abc\"
"
    );
    assert!(
        !fs::read_to_string(desk.path("arguments"))
            .unwrap()
            .contains("papers.example")
    );
    assert!(
        fs::read_to_string(desk.path("arguments"))
            .unwrap()
            .contains("--form-string emailed=2024-03-05T10:00:00+00:00")
    );
    assert!(!send("upload-2", "https://papers.example/u/abc").status.success());
    desk.run(&["settle", &document, "77"]);
    desk.run(&["decide"]);
    assert_eq!(desk.outcomes(), ["filed"]);
    assert_eq!(desk.run(&["filed"])[0]["amount"], "USD44.10");
    // Another look with other rules does not touch it.
    desk.run(&["scan", "one", path.to_str().unwrap(), "--again"]);
    desk.run(&["decide"]);
    desk.run(&["prepare"]);
    assert_eq!(desk.outcomes(), ["filed"]);
    assert_eq!(desk.run(&["next"]), json!([]));
}

fn script(path: &std::path::Path, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    fs::write(path, format!("#!/bin/sh\n{text}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn a_receipt_that_papers_has() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Your order confirmation", RECEIPT).id("a"),
            letter("Your order confirmation", &other("LAMP-20442")).id("b"),
        ],
    );
    let listed = json!([{"id": 5, "sender": "LAMP SHOP INC", "date": "2024-03-04", "amount": "USD44.10", "number": "lamp-20441"}]);
    desk.feed(&["papers"], &listed.to_string());
    assert_eq!(desk.outcomes(), ["in_papers", "ready"]);
}

/// The tables as the first Python version made them, with a verdict, a filed receipt and a check.
#[test]
fn a_ledger_of_the_python_version_goes_on() {
    let desk = Desk::new();
    let letters = [
        letter("Order 1", UNSURE).id("a"),
        letter("Your order confirmation", RECEIPT).id("b"),
        letter("Hello", "").id("c"),
    ];
    let path = desk.scan("one", &letters);
    let keys = desk.column("SELECT key FROM messages ORDER BY id");
    {
        let db = desk.db();
        db.execute_batch("DROP TABLE checks; DROP TABLE calls").unwrap();
        let verdict = r#"{"id":1,"outcome":"receipt","document":"email","vendor":"Lamp Shop","date":"2024-03-05","total":"9.00","currency":"USD","order_number":"","reason":"renewal charge"}"#;
        db.execute(
            "INSERT INTO verdicts (key, model, verdict, problem) VALUES (?, 'claude-sonnet-test', ?, '')",
            [&keys[0], verdict],
        )
        .unwrap();
        // Python wrote the worth of a file too, and no fields of this version.
        db.execute_batch(
            r#"UPDATE messages SET outcome = 'filed', paper = '12', reason = 'as before',
               found = '{"score":9,"reasons":[],"vendor":"Lamp Shop","domain":"lamps.example","refund":false,"shipping":false,"amount":"44.10","currency":"USD","number":"LAMP-20441","documents":[{"part":2,"type":"jpg","amount":"","currency":"","number":"","worth":true}],"visit":"","problem":"","size":10}'
               WHERE id = 2;
               UPDATE messages SET plan = found WHERE id = 2;
               INSERT INTO documents (message, part, type, sha256, bytes, amount, currency, number, state, paper)
               VALUES (2, -1, 'pdf', 'ab', 1, '44.10', 'USD', 'LAMP-20441', 'filed', '12');
               UPDATE sources SET done = 1;"#,
        )
        .unwrap();
    }
    fs::remove_dir_all(desk.path("home/copies")).unwrap();
    desk.run(&["decide"]);
    assert_eq!(desk.outcomes(), ["ready", "filed", "not_receipt"]);
    desk.run(&["scan", "one", path.to_str().unwrap(), "--again"]);
    desk.run(&["decide"]);
    assert_eq!(desk.outcomes(), ["ready", "filed", "not_receipt"]);
    assert_eq!(desk.column("SELECT key FROM messages ORDER BY id"), keys);
    assert_eq!(
        desk.column("SELECT paper || reason FROM messages WHERE id = 2"),
        ["12as before"]
    );
    desk.run(&["prepare"]);
    assert_eq!(
        desk.column("SELECT CAST(message AS TEXT) FROM documents ORDER BY message"),
        ["1", "2"]
    );
}

#[test]
fn a_sample_and_its_rates() {
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Your order confirmation", RECEIPT).id("a"),
            letter("Hello", "").id("b"),
        ],
    );
    desk.run(&["sample", "--each", "5"]);
    assert!(
        fs::read(desk.path("home/samples/1.eml"))
            .unwrap()
            .starts_with(b"X-Gmail-Labels")
    );
    let rates = desk.run(&["mark", "2", "wrong"]);
    assert!(rates["dumps"].is_object());
    let rates = desk.run(&["sample", "--each", "5"]);
    assert_eq!(rates["rejected"]["wrong"], 1);
    assert_eq!(
        rates["accepted"],
        json!({"read": 0, "wrong": 0, "percent_95": [null, null], "unread": 1})
    );
}

#[test]
fn the_ledger_stays_out_of_repositories() {
    let desk = Desk::new();
    fs::create_dir(desk.path(".git")).unwrap();
    let done = desk.try_run(&["status"], "");
    assert!(!done.status.success() && !desk.path("home").exists());
}

#[test]
fn a_hanging_or_huge_pdf_costs_one_message() {
    let done = Command::new(PROGRAM)
        .arg("read-pdf")
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    assert_eq!(done.status.code(), Some(2));
    // Arrays inside arrays overflow the stack of a careless reader.
    let deep = [pdf("x"), b"\n9 0 obj".to_vec(), vec![b'['; 2_000_000]].concat();
    let desk = Desk::new();
    desk.scan(
        "one",
        &[
            letter("Your receipt", "").file("receipt.pdf", "application/pdf", deep),
            letter("Hello", ""),
        ],
    );
    assert_eq!(desk.outcomes().len(), 2);
}
