//! What the rules make of a message.

mod common;
use common::*;
use mailreceipts::{
    judge::{
        ACCEPT, UNSURE, Verdict,
        money::{Sum, money, number, order_numbers, total},
    },
    print::document,
};

fn sum(amount: &str, currency: &str) -> Option<Sum> {
    Some(Sum {
        amount: amount.into(),
        currency: currency.into(),
    })
}

fn judged(letter: Letter) -> Verdict {
    judge(&letter.mail())
}

#[test]
fn amounts() {
    for (text, amount) in [
        ("$1,234.50", sum("1234.50", "USD")),
        ("1.234,50 €", sum("1234.50", "EUR")),
        ("EUR 12,00", sum("12.00", "EUR")),
        ("CA$7.25", sum("7.25", "CAD")),
        ("HK$20.00", sum("20.00", "HKD")),
        ("NZ$ 20", sum("20.00", "NZD")),
        ("R$ 15,90", sum("15.90", "BRL")),
        ("49,90 zł", sum("49.90", "PLN")),
        ("₹1,499.00", sum("1499.00", "INR")),
        ("$20.00 AUD", sum("20.00", "AUD")),
        ("¥1,200", sum("1200.00", "JPY")),
        ("$5", sum("5.00", "USD")),
        ("£3.999", sum("3999.00", "GBP")),
        ("£5 £6", sum("5.00", "GBP")),
        ("call 555 1234", None),
        ("version 1.2.3.4 USDA", None),
    ] {
        assert_eq!(money(text), amount, "{text}");
    }
}

#[test]
fn the_total_is_what_was_paid() {
    for (text, amount) in [
        ("Subtotal $10.00\nTotal $11.00\nAmount paid: $6.00", "6.00"),
        ("Subtotal $10.00\nTax $1.00\nTotal\n$11.00", "11.00"),
        ("Total before tax: $10.00\nOrder total: $11.00", "11.00"),
        ("Order total before tax: $10.00\nTotal: $11.00", "11.00"),
        ("Total savings $3.00\nTotal: $11.00", "11.00"),
        ("Total: $0.00\nTotal: $11.00", "11.00"),
    ] {
        assert_eq!(total(text, false).unwrap().amount, amount, "{text}");
    }
    assert_eq!(total("Subtotal $10.00", false), None);
    assert_eq!(total("Estimated total: $10.00", false), None);
    assert_eq!(
        total("Order total $50.00. Refund amount $5.00", true),
        sum("5.00", "USD")
    );
}

#[test]
fn order_numbers_and_what_only_looks_like_one() {
    for (text, found) in [
        ("Order #112-3456789-001", "112-3456789-001"),
        ("Invoice number: INV-20931", "INV-20931"),
        ("Your order P100 rack", ""),
        ("order id: spring-event-awareness-12_012", ""),
        ("your order has shipped, order date 2024-03-05", ""),
        // The label of the number stands where a number was expected.
        ("Thanks for your order\nOrder number: LAMP-20441", "LAMP-20441"),
    ] {
        assert_eq!(number(text), found, "{text}");
    }
    let hidden = letter("Hi", "<p>Order # \u{202b}114-1111111-2222222</p>").mail();
    assert_eq!(number(hidden.text()), "114-1111111-2222222");
    assert_eq!(
        order_numbers("Order #112-34567 and order number: lamp-20441, order 12").len(),
        2
    );
}

#[test]
fn html_receipt() {
    let found = judged(letter("Your order confirmation", RECEIPT));
    assert!(found.score >= ACCEPT);
    assert_eq!(
        (found.amount.as_str(), found.currency.as_str(), found.number.as_str()),
        ("44.10", "USD", "LAMP-20441")
    );
    assert_eq!(
        (found.documents[0].part, found.documents[0].kind.as_str()),
        (-1, "html")
    );
}

#[test]
fn plain_receipt_and_hidden_padding() {
    let text = "Receipt number: 88123\nAmount paid: 12.00 EUR\nPaid with card ending 1111";
    let found = judged(letter("Receipt from Lamp Shop", "").text(text));
    assert!(found.score >= ACCEPT);
    assert_eq!(
        (
            found.amount.as_str(),
            found.currency.as_str(),
            found.documents[0].kind.as_str()
        ),
        ("12.00", "EUR", "text")
    );
    let padded = "<p>\u{34f}\u{200c}\u{ad} \u{200b}</p><p>Parking Cost:</p><p>$1.00</p><p>Payment Method: card</p>";
    assert_eq!(judged(letter("Parking Receipt", padded)).amount, "1.00");
}

#[test]
fn an_attached_pdf_wins_and_an_invoice_with_its_receipt_is_one() {
    let file = |name: &str, text: &str| (name.to_owned(), pdf(text));
    let with = |html: &str, files: Vec<(String, Vec<u8>)>| {
        let start = letter("Your receipt", html).text("Thanks. Amount paid $44.10");
        judged(files.into_iter().fold(start, |letter, (name, data)| {
            letter.file(&name, "application/pdf", data)
        }))
    };
    let found = with(RECEIPT, vec![file("receipt.pdf", "Receipt total $44.10")]);
    assert_eq!(found.documents[0].kind, "pdf");
    let invoice = || file("Invoice.pdf", "Invoice 99123 Total $44.10");
    assert_eq!(
        with("", vec![invoice(), file("Receipt.pdf", "Receipt 99123 Total $44.10")])
            .documents
            .len(),
        1
    );
    assert_eq!(
        with("", vec![invoice(), file("Receipt.pdf", "Receipt 99124 Total $9.00")])
            .documents
            .len(),
        2
    );
}

#[test]
fn a_pdf_that_names_its_letters_only_in_a_table() {
    mailreceipts::pdf::PROGRAM.get_or_init(|| PROGRAM.into());
    let text = mailreceipts::pdf::text(&numbered_pdf("Receipt 99123 Total €44.10")).unwrap();
    assert_eq!(text.trim(), "Receipt 99123 Total €44.10");
}

#[test]
fn files_with_wrong_types_and_names() {
    let data = || pdf("Receipt 99123 Total $44.10");
    for (name, kind) in [
        ("receipt.pdf", "application/octet-stream"),
        ("attachment", "application/octet-stream"),
        ("receipt.dat", "text/x-unknown"),
    ] {
        let found = judged(letter("Your receipt", "").file(name, kind, data()));
        assert_eq!((found.documents.len(), found.amount.as_str()), (1, "44.10"), "{name}");
    }
    let photo = [b"\xff\xd8\xff".to_vec(), vec![b'0'; 50_000]].concat();
    for (name, kind) in [
        ("receipt.jpg", "image/jpeg"),
        ("receipt.png", "image/png"),
        ("scan", "application/octet-stream"),
    ] {
        let found = judged(
            letter("Your receipt", "")
                .text("Thanks for shopping.")
                .file(name, kind, photo.clone()),
        );
        assert_eq!(found.documents[0].kind, "jpg", "{name}");
    }
    // A web page with the name of a PDF.
    let found = judged(letter("Your receipt", "").file("receipt.pdf", "application/pdf", b"<html>".to_vec()));
    assert!(found.problem.contains("broken") && found.documents.is_empty());
    // Terms beside a receipt are not the receipt.
    let found = judged(letter("Your receipt", RECEIPT).file(
        "terms.pdf",
        "application/pdf",
        pdf("Terms of purchase. Total $1.00"),
    ));
    assert_eq!(found.documents[0].part, -1);
}

#[test]
fn locked_and_broken_pdfs_need_a_person() {
    for (data, problem) in [
        (locked("Receipt total $44.10", "secret"), "password"),
        (b"%PDF-1.4 nothing".to_vec(), "broken"),
        (pdf("Receipt total $44.10")[..200].to_vec(), "broken"),
    ] {
        let found = judged(letter("Your receipt", RECEIPT).file("receipt.pdf", "application/pdf", data));
        assert!(found.score >= ACCEPT);
        assert!(found.problem.contains(problem), "{} is not {problem}", found.problem);
        assert!(found.documents.is_empty());
    }
    // Many banks lock a PDF against changes only. It opens without a password.
    let open = locked("Receipt total $44.10", "");
    let found = judged(letter("Your receipt", "").file("receipt.pdf", "application/pdf", open));
    assert_eq!(found.documents[0].amount, "44.10");
}

#[test]
fn a_receipt_behind_a_link() {
    let html = r#"<p>Get a $5 credit.</p><a href="https://shop.example/i/1">View your invoice</a>"#;
    let found = judged(letter("Your receipt from Lamp Shop", html));
    assert!(found.score >= ACCEPT && found.documents.is_empty());
    assert_eq!(
        (found.visit.as_str(), found.amount.as_str()),
        ("https://shop.example/i/1", "")
    );
}

#[test]
fn order_data() {
    let data = r#"{"@type":"Order","orderNumber":"ZX-9001","merchant":{"name":"Lamp Shop Ltd"},"price":"31.5","priceCurrency":"GBP"}"#;
    let html = format!(r#"<script type="application/ld+json">{data}</script><p>Thank you</p>"#);
    let found = judged(letter("Hello", &html));
    assert_eq!(
        (found.number.as_str(), found.vendor.as_str()),
        ("ZX-9001", "Lamp Shop Ltd")
    );
    assert_eq!((found.amount.as_str(), found.currency.as_str()), ("31.50", "GBP"));
}

#[test]
fn not_receipts() {
    for (subject, html) in [
        ("20% off lamps this week", "<p>Shop now, lamps from $10.00</p>"),
        ("Your order has shipped", "<p>Tracking number 1Z999</p>"),
        ("Payment failed", "<p>We could not charge $10.00. Total $10.00</p>"),
        ("You left something in your cart", "<p>Total $10.00</p>"),
        (
            "Daily ABC Order Executed",
            "<p>Order total $10.00, paid with card ending 1111</p>",
        ),
        ("Your payment is coming up", "<p>Payment amount $10.00</p>"),
        ("Your payment is scheduled", "<p>Payment amount $10.00</p>"),
        ("Your bill is ready", "<p>Total $10.00</p>"),
        (
            "Your order of lamps has been canceled",
            "<p>Order number: LAMP-20441. Total $10.00</p>",
        ),
        (
            "Your car reservation #K8801",
            "<p>Order number: K880112. Estimated total: $90.00</p>",
        ),
        ("Lunch on Friday?", "<p>It was $12.00 last time</p>"),
    ] {
        assert!(judged(letter(subject, html).bulk()).score < UNSURE, "{subject}");
    }
}

#[test]
fn refunds_failed_and_upcoming_payments_differ() {
    let refund = judged(letter(
        "Your refund from Lamp Shop",
        "<p>Order total $44.10</p><p>Refund amount: $4.00</p>",
    ));
    assert!(refund.refund && refund.score >= ACCEPT && refund.amount == "4.00");
    let refund = judged(letter(
        "About your order",
        "<p>We have issued a refund of $4.00 for your order.</p>",
    ));
    assert!(refund.refund && refund.amount == "4.00");
    // The subject is harmless, and the text says that no money went anywhere.
    for text in [
        "Your payment was declined. Total: $9.00",
        "We couldn't process your payment. Total: $9.00",
        "We were unable to charge your card. Total: $9.00",
    ] {
        let found = judged(letter("Your subscription payment", &format!("<p>{text}</p>")));
        assert!(!found.refund && found.score < UNSURE, "{text}");
    }
}

#[test]
fn replies_are_not_certain_and_forwards_name_the_shop() {
    let quoted = "<p>Is this right?</p><p>From: Lamp Shop &lt;orders@lamps.example&gt;</p>".to_owned() + RECEIPT;
    let friend = "A Friend <friend@home.example>";
    let found = judged(letter("Fwd: Your order confirmation", &quoted).from(friend));
    assert!(found.forwarded);
    assert_eq!(
        (found.vendor.as_str(), found.domain.as_str(), found.number.as_str()),
        ("Lamp Shop", "lamps.example", "LAMP-20441")
    );
    let plain = judged(letter("Your question", "<p>Total $44.10</p>").from(friend)).score;
    assert_eq!(
        judged(letter("Re: Your question", "<p>Total $44.10</p>").from(friend)).score,
        plain - 3
    );
}

#[test]
fn a_forward_as_an_attached_message() {
    let inner = String::from_utf8(letter("Your order confirmation", RECEIPT).bytes()).unwrap();
    let message = format!(
        "From: A Friend <friend@home.example>\nSubject: Fwd: Your order confirmation\nContent-Type: message/rfc822\n\n{inner}"
    );
    let found = judge(&parse(message.as_bytes()));
    assert_eq!(
        (found.amount.as_str(), found.domain.as_str(), found.forwarded),
        ("44.10", "lamps.example", true)
    );
}

#[test]
fn several_orders_and_currencies_in_one_message() {
    let html = "<p>Order #LAMP-20441</p><p>Order total: $44.10</p><p>Order #LAMP-20442</p><p>Order total: €20,00</p>";
    let found = judged(letter("Your order confirmation", html));
    assert_eq!(
        (found.number.as_str(), found.amount.as_str(), found.currency.as_str()),
        ("LAMP-20441", "44.10", "USD")
    );
    let also: Vec<_> = found
        .also
        .iter()
        .map(|one| (one.number.as_str(), one.amount.as_str(), one.currency.as_str()))
        .collect();
    assert_eq!(also, [("LAMP-20442", "20.00", "EUR")]);
    // The currency beside the total counts, not the first one of the message.
    let html = "<p>Lamp €40,00</p><p>Order total: $44.10 (about €41,00)</p>";
    assert_eq!(judged(letter("Your order confirmation", html)).currency, "USD");
}

#[test]
fn a_cleaned_page_fetches_nothing() {
    let html = r#"<style>@import "http://a.invalid/x.css"; p {background:url(http://a.invalid/y)}</style><base href="http://a.invalid">
        <p onclick="x()" style="background:url(http://a.invalid/z)">Hi</p><iframe src="http://a.invalid"></iframe>
        <p style="background:u\72l(http://a.invalid/w)">there</p><svg><image href="http://a.invalid/v"></svg>
        <img src="http://a.invalid/i.png" alt="Logo"><a href="http://a.invalid/l">link</a><meta http-equiv="refresh" content="0;http://a.invalid">"#;
    let page = document(&letter("Hi", html).mail());
    assert!(
        !page.contains("url(") && !page.contains("onclick") && !page.contains("<a href"),
        "{page}"
    );
    assert!(!page.contains("<iframe") && !page.contains("<svg") && !page.contains("refresh"));
    assert!(page.contains("Logo") && page.contains("link") && page.contains("there"));
}

#[test]
fn a_page_starts_with_sender_time_and_subject() {
    for (written, shown) in [
        ("Thu, 01 Oct 2026 00:20:00 +0200", "2026-10-01 00:20:00 +02:00"),
        ("Thu, 01 Oct 2026 23:20:00 -0700", "2026-10-01 23:20:00 -07:00"),
        ("Thu, 01 Oct 2026 00:20:00 GMT", "2026-10-01 00:20:00 +00:00"),
    ] {
        let page = document(
            &letter("Your order", "<p>Thank you</p>")
                .from("Town Market <shop@example.org>")
                .date(written)
                .mail(),
        );
        let head = format!(
            "<div><b>From:</b> Town Market &lt;shop@example.org&gt;</div><div><b>Sent:</b> {shown}</div>\
             <div><b>Subject:</b> Your order</div>"
        );
        assert!(page.contains(&head), "{page}");
    }
}

#[test]
fn domains() {
    use mailreceipts::mail::domain;
    assert_eq!(domain("a@mail.shop.example"), "shop.example");
    assert_eq!(domain("a@mail.shop.co.uk"), "shop.co.uk");
}
