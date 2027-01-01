//! Reading messages, also broken ones.

mod common;
use common::*;

/// Keys from the Python version. A changed key would ask Sonnet again and could file a receipt twice.
#[test]
fn keys_are_those_of_the_python_version() {
    let about = "From: Lamp Shop <orders@lamps.example>\n";
    for (message, key) in [
        (
            format!("X-GM-THRID: 1\nMessage-ID: <a@mail.example>\n{about}Subject: Your receipt\nDate: Tue, 05 Mar 2024 10:00:00 +0000\n\nHi\n"),
            "id:a@mail.example:725941fc9e829485",
        ),
        (
            format!("Message-ID: <a@mail.example>\n{about}Subject: Café receipt\nDate: Tue, 05 Mar 2024 10:00:00 -0800 (PST)\n\nHi\n"),
            "id:a@mail.example:4c81df886d63c1a4",
        ),
        (
            format!("Message-ID: <a@mail.example>\n{about}Subject: =?iso-8859-1?Q?It=92s_your_receipt?= \n =?iso-8859-1?Q?_today?=\nDate: 5 Mar 24 10:00 EST\n\nHi\n"),
            "id:a@mail.example:6159474501a6a602",
        ),
        (
            "Message-ID: <a@mail.example>\nFrom: Shop, Inc <orders@lamps.example>\nSubject: =?bogus-1?Q?Your_receipt?=\nDate: nonsense\n\nHi\n".into(),
            "id:a@mail.example:4d7c3b2a84f0a1a9",
        ),
        (
            "X-GM-THRID: 1\nX-Gmail-Labels: Inbox,\n Opened\nFrom: a@b.example\nSubject: Hi\n\nBody\n\n".into(),
            "content:74a86f67f966bfae818195b3086c0cb46b837db291d3b26fea155f2490091910",
        ),
        (
            format!("Message-ID: <a@mail.example>\n{about}Subject: =?iso-2022-jp?B?GyRCTk48fRsoQg==?= =?iso-2022-jp?B?GyRCPXEbKEIgNQ==?=\nDate: Tue, 05 Mar 2024 10:00:00 +0000\n\nHi\n"),
            "id:a@mail.example:a93b9280d343f2c9",
        ),
        (
            format!("Message-ID: <a@mail.example>\n{about}Subject: =?GB2312?B?tcahqqGqxOO6w6Gk?=\nDate: Tue, 05 Mar 2024 10:00:00 +0000\n\nHi\n"),
            "id:a@mail.example:3c366ca8e8e4080f",
        ),
    ] {
        assert_eq!(parse(message.as_bytes()).key, key);
    }
}

#[test]
fn headers_in_odd_charsets_are_readable() {
    for (subject, text) in [
        ("=?iso-8859-1?Q?It=92s_your_receipt?=", "It’s your receipt"),
        ("=?bogus-1?Q?Your_order?=", "Your order"),
        ("Café receipt", "Café receipt"),
        ("=?utf-8?Q?split_=E2?= =?utf-8?Q?=82=AC5?=", "split €5"),
        ("=?iso-2022-jp?B?GyRCRnxLXBsoQg==?= receipt", "日本 receipt"),
        (
            "=?iso-2022-jp?B?GyRCTk48fRsoQg==?= =?iso-2022-jp?B?GyRCPXEbKEIgNQ==?=",
            "領収書 5",
        ),
        ("=?GB2312?B?tcahqqGqxOO6w6Gk?=", "灯——你好·"),
        ("=?utf-7?Q?+IKw-5?=", "€5"),
    ] {
        assert_eq!(letter(subject, "").mail().subject, text);
    }
}

#[test]
fn senders_with_loose_names_keep_their_address() {
    for (sender, name, address) in [
        ("Shop, Inc <billing@shop.example>", "Shop, Inc", "billing@shop.example"),
        (
            "\"Shop, Inc\" <Billing@Shop.example>",
            "Shop, Inc",
            "billing@shop.example",
        ),
        ("Lamps (UK <a@b.example>", "Lamps (UK", "a@b.example"),
        ("a@b.example", "", "a@b.example"),
        ("nobody", "", "nobody"),
    ] {
        let mail = letter("Hi", "").from(sender).mail();
        assert_eq!((mail.sender.as_str(), mail.address.as_str()), (name, address));
    }
}

fn body(charset: &str, encoding: &str, body: &[u8]) -> String {
    let head = format!("Subject: Hi\nContent-Type: text/plain{charset}\nContent-Transfer-Encoding: {encoding}\n\n");
    parse(&[head.as_bytes(), body].concat()).text().trim().to_owned()
}

#[test]
fn bodies_in_missing_wrong_and_unknown_charsets() {
    assert_eq!(body("", "8bit", "Total €5".as_bytes()), "Total €5");
    assert_eq!(body("; charset=us-ascii", "8bit", "Total €5".as_bytes()), "Total €5");
    assert_eq!(body("; charset=utf-8", "8bit", b"Total \xa35.00"), "Total £5.00");
    assert_eq!(body("; charset=bogus-9", "8bit", b"Total \x805.00"), "Total €5.00");
    assert_eq!(
        body("; charset=\"iso-8859-15\"", "8bit", b"Total \xa45.00"),
        "Total €5.00"
    );
    assert_eq!(body("; charset=utf-16le", "base64", b"VABvAHQAYQBsACAANQA="), "Total 5");
    let html = b"Subject: Hi\nContent-Type: text/html\n\n<meta charset=\"shift_jis\"><p>\x8d\x87\x8cv 5</p>";
    assert_eq!(parse(html).text(), "合計 5");
}

#[test]
fn damaged_transfer_encodings() {
    // Two base64 texts in a row, one without padding, and one with a stray letter at the end.
    assert_eq!(body("", "base64", b"VG90YWwg\nJDU=\nLjAw"), "Total $5.00");
    assert_eq!(body("", "BASE64 (really)", b"VG90YWwgJDU"), "Total $5");
    assert_eq!(body("", "base64", b"VG90YWwgJDUh!Q"), "Total $5!");
    // White space behind a soft line break, a lone equals sign, and lower case digits.
    assert_eq!(
        body("", "quoted-printable", b"Tot= \nal =245 a=b =e2=82=ac"),
        "Total $5 a=b €"
    );
    assert_eq!(
        body("", "x-uuencode", b"begin 644 a\n(5&]T86P@)#4\n \nend\n"),
        "Total $5"
    );
}

#[test]
fn broken_and_nested_parts() {
    let html = "Content-Type: text/html\n\n<p>Order total: $5.00</p>\n";
    for (about, message) in [
        (
            "no closing boundary",
            format!("Content-Type: multipart/mixed; boundary=b\n\n--b\n{html}"),
        ),
        (
            "a missing boundary name",
            format!("Content-Type: multipart/mixed\n\n--b\n{html}--b--\n"),
        ),
        (
            "nested",
            format!(
                "Content-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: multipart/related; boundary=\"b b\"\n\n--b b\n{html}--b b--\n--b--\n"
            ),
        ),
        (
            "an inner part that the outer boundary ends",
            format!(
                "Content-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: multipart/related; boundary=c\n\n--c\n{html}--b--\n"
            ),
        ),
        (
            "a boundary in pieces",
            format!("Content-Type: multipart/mixed; boundary*0=a; boundary*1=b\n\n--ab\n{html}--ab--\n"),
        ),
    ] {
        let mail = parse(format!("Subject: Hi\n{message}").as_bytes());
        assert!(mail.text().contains("Order total: $5.00"), "{about}");
    }
    let deep = "Content-Type: message/rfc822\n\n".repeat(5000) + html;
    assert!(parse(deep.as_bytes()).attachments.len() < 2);
}

#[test]
fn the_sender_behind_a_group_or_another_account() {
    let original = |head: &str| parse(format!("{head}\nSubject: Hi\n\ntext\n").as_bytes()).original;
    let found = |name: &str, address: &str| Some((name.to_owned(), address.to_owned()));
    let group = "<accounts@club.example>";
    assert_eq!(
        original(&format!(
            "From: 'service@payfast.example' via Accounts {group}\nX-Original-Sender: service@payfast.example"
        )),
        found("", "service@payfast.example")
    );
    assert_eq!(
        original(&format!(
            "From: \"'Lamp Shop' via Accounts\" {group}\nX-Original-Sender: bounce@mailer.example\n\
             X-Original-From: Lamp Shop <orders@lamps.example>"
        )),
        found("Lamp Shop", "orders@lamps.example")
    );
    assert_eq!(
        original(&format!("From: \"'service@payfast.example' via Accounts\" {group}")),
        found("", "service@payfast.example")
    );
    assert_eq!(
        original("From: \"service@payfast.example\" <friend@home.example>"),
        found("", "service@payfast.example")
    );
    for plain in [
        "From: Lamp Shop <orders@lamps.example>\nX-Original-Sender: bounce@mailer.example",
        "From: Lamp Shop via PayFast <service@payfast.example>",
        "From: \"orders@lamps.example\" <orders@mail.lamps.example>",
    ] {
        assert_eq!(original(plain), None, "{plain}");
    }
}

#[test]
fn a_header_without_its_colon_starts_the_body() {
    let mail = parse(b"Subject: Hi\nthis is text\nTotal: $5.00\n");
    assert_eq!(mail.subject, "Hi");
    assert!(mail.text().starts_with("this is text"));
}

#[test]
fn only_text_marked_as_an_attachment_is_the_text() {
    let mail = parse(
        b"Subject: Hi\nContent-Type: text/html\nContent-Disposition: attachment; filename=mail.html\n\n<p>Total: $5.00</p>",
    );
    assert_eq!(mail.text(), "Total: $5.00");
    assert!(mail.attachments.is_empty());
}

#[test]
fn a_stub_in_html_does_not_hide_the_text() {
    let mail = letter("Hi", "<p>View online</p>")
        .text(&"A long receipt. ".repeat(20))
        .mail();
    assert!(mail.text().starts_with("A long receipt."));
}

#[test]
fn attachment_names_and_places() {
    let message = "Content-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/plain\n\nHi\n\
        --b\nContent-Type: multipart/mixed; boundary=c\n\n--c\nContent-Type: application/pdf\n\
        Content-Disposition: attachment; filename*=utf-8''invoice%20%E2%82%AC5.pdf\n\none\n--c--\n\
        --b\nContent-Type: application/pdf; name=\"=?utf-8?Q?Re=C3=A7u.pdf?=\"\n\ntwo\n\
        --b\nContent-Type: application/pdf\nContent-Disposition: attachment; filename*0=\"order \"; filename*1=\"5;6.pdf\"\n\nthree\n--b--\n";
    let mail = parse(message.as_bytes());
    let files: Vec<_> = mail
        .attachments
        .iter()
        .map(|one| (one.part, one.name.as_str(), one.data.as_slice()))
        .collect();
    // The places count the multiparts around them, as Python's walk does.
    assert_eq!(
        files,
        [
            (3, "invoice €5.pdf", &b"one"[..]),
            (4, "Reçu.pdf", b"two"),
            (5, "order 5;6.pdf", b"three")
        ]
    );
}

#[test]
fn dates_in_many_forms() {
    use mailreceipts::mail::header::date;
    for (written, iso) in [
        (
            "Tue, 5 Mar 2024 10:00:00 -0800 (PST)",
            Some("2024-03-05T10:00:00-08:00"),
        ),
        ("05 Mar 24 10:00 EST", Some("2024-03-05T10:00:00-05:00")),
        ("Tuesday, 05 March 2024 10.00.00 PDT", Some("2024-03-05T10:00:00-07:00")),
        ("Mar 05, 2024 10:00:00 +0530", Some("2024-03-05T10:00:00+05:30")),
        ("Tue Mar 05 10:00:00 +0000 2024", Some("2024-03-05T10:00:00+00:00")),
        ("Tue, 31 Feb 2024 10:00:00 +0000", None),
        ("2024-03-05 10:00:00", None),
        ("", None),
    ] {
        assert_eq!(date(written).as_deref(), iso, "{written}");
    }
}
