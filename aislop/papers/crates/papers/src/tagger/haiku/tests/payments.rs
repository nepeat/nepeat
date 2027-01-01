use super::*;

fn filed(lines: &[&str], kind: &str, amount: Option<&str>) -> Tagged {
    let (paper, rules) = with(lines);
    let mut reply = letter();
    reply["kind"] = json!(kind);
    reply["amount"] = json!(amount);
    read(&paper, &rules, &reply.to_string()).unwrap()
}

fn amount(tag: &Tagged) -> &Guess {
    tag.guesses.iter().find(|g| g.field == Field::Amount).unwrap()
}

#[test]
fn a_payment_to_a_vendor_is_a_receipt_not_a_transfer() {
    for (text, expected) in [
        (
            "Hill Hospital\nYour automatic payment has been processed.\nMonthly payment plan\nAmount paid: $80.00",
            "Receipt",
        ),
        (
            "Northlight Power\nYour automatic payment has been processed.\nAmount paid: $42.00",
            "Receipt",
        ),
        ("June Rentals\nRent payment received\nAmount paid: $700.00", "Receipt"),
        (
            "Bay Insurance\nPremium payment processed\nAmount paid: $99.00",
            "Receipt",
        ),
        (
            "Northside Clinic\nCredit card payment received\nMonthly payment plan",
            "Receipt",
        ),
        ("Lake Services\nYour automatic payment has been processed.", "Receipt"),
        (
            "Ivy Bank\nYour credit card payment was received\nPayment amount: $105.00",
            "Payment",
        ),
        (
            "Ivy Bank\nTransfer completed\nFrom your checking account to your savings account\nAmount: $48.00",
            "Payment",
        ),
        (
            "Fern Brokerage\nDeposit completed\nFrom your checking account to your brokerage account\nDeposit amount: $320.00",
            "Payment",
        ),
        (
            "Ivy Bank\nOutgoing wire transfer sent to Cedar Title Company\nWire amount: $4200.00",
            "Payment",
        ),
    ] {
        let lines = text.lines().collect::<Vec<_>>();
        let (paper, _) = with(&lines);
        let rules = tagger::answer(&paper);
        assert!(rules.is_kind(expected), "{text}: {:?}", rules.guesses);
        assert!(filed(&lines, "Payment", None).is_kind(expected), "{text}");
    }
}

#[test]
fn vendor_evidence_must_distinguish_a_card_charge_from_a_payoff() {
    for (sender, message, expected) in [
        (
            "Linden Card Services",
            "Payment received\nCard account ending in 1234",
            "Payment",
        ),
        (
            "Harbor Cards",
            "Your automatic payment has been processed.\nCredit card account ending in 1234",
            "Payment",
        ),
        (
            "Ivy Bank",
            "Your automatic payment has been processed.\nFrom: Checking\nVisa card account ending in 1234",
            "Payment",
        ),
        (
            "Burbank Water and Power",
            "Your automatic payment has been processed.\nVisa card ending in 1234",
            "Receipt",
        ),
        (
            "Northlight Power",
            "Your automatic payment has been processed.\nFrom: Ivy Bank Visa card ending in 1234",
            "Receipt",
        ),
        ("Ivy Bank", "Power Cash Rewards credit card payment received", "Payment"),
        (
            "Ivy Bank",
            "Your automatic payment has been processed.\nCredit card account ending in 1234",
            "Payment",
        ),
        (
            "Ivy Bank",
            "Credit card payment received\nIf payment is received late, fees apply.",
            "Payment",
        ),
        (
            "Lake Services",
            "Your automatic payment has been processed.\nVisa card ending in 1234\nManage your bank account online",
            "Receipt",
        ),
        ("Bay Gas", "Your card autopay has been processed", "Receipt"),
        (
            "Bay Insurance",
            "Premium payment received\nMortgage company: Ivy Bank",
            "Receipt",
        ),
        (
            "Sloan Hospital",
            "Your automatic payment has been processed.",
            "Receipt",
        ),
        ("Northlight Power", "Credit card payment received", "Receipt"),
        (
            "Bay Insurance",
            "Mortgagee on record. Premium payment received",
            "Receipt",
        ),
        ("Ivy Bank", "Premium Rewards credit card payment received", "Payment"),
        ("Ivy Bank", "Your credit card autopay has been processed", "Payment"),
        (
            "Ivy Bank",
            "Your payment was received\nVisa card ending in 1234",
            "Payment",
        ),
    ] {
        let lines = std::iter::once(sender)
            .chain(message.lines())
            .chain(["Amount paid: $12.00"])
            .collect::<Vec<_>>();
        let (paper, _) = with(&lines);
        assert!(tagger::answer(&paper).is_kind(expected), "{sender} {message}");
        let checked = filed(&lines, "Payment", Some("USD12.00"));
        assert!(checked.is_kind(expected), "{sender} {message}");
        assert_eq!(amount(&checked).value.as_deref(), Some("USD12.00"));
    }
    for text in [
        "No insurance payment received as of June 1",
        "Your gas payment received June 1 was returned",
        "If rent payment is received late, a fee applies",
        "Once your payment is received, we will schedule your visit",
        "Rent payment received after the 5th incurs a late fee",
        "Your insurance payment received June 1 was returned",
        "No payment received as of June 1",
        "If payment is received late",
        "Your monthly payment received June 1 was returned",
    ] {
        let lines = ["Hill Clinic", text];
        let (paper, _) = with(&lines);
        assert!(!tagger::answer(&paper).is_kind("Receipt"), "{text}");
        let checked = filed(&lines, "Payment", None);
        assert!(!checked.is_kind("Receipt") && !checked.is_kind("Payment"), "{text}");
    }
    for text in [
        "We received your mortgage payment of $900.\nIf payment is received late, fees apply.",
        "Fedwire payment sent to Cedar Title",
        "HELOC payment received",
        "Your automatic payment has been processed.\nHome equity line of credit",
        "Alder Home Loans\nYour automatic payment has been processed.\nBiweekly payment plan",
        "Your mortgage payment has been processed.\nIf payment is received late, fees apply.",
    ] {
        let lines = std::iter::once("Ivy Bank").chain(text.lines()).collect::<Vec<_>>();
        assert!(filed(&lines, "Payment", None).is_kind("Payment"));
    }
    for lines in [
        [
            "Valley Cards",
            "Your automatic payment has been processed.",
            "Visa card ending in 1234",
        ],
        [
            "Subject: Your automatic payment has been processed.",
            "From: Ivy Bank",
            "Visa card ending in 1234",
        ],
        [
            "Water and Power Credit Union",
            "Your mortgage payment has been processed.",
            "Amount: $900.00",
        ],
    ] {
        assert!(filed(&lines, "Payment", None).is_kind("Payment"), "{lines:?}");
    }
}

#[test]
fn a_mortgage_payment_notice_keeps_its_existing_kind() {
    let lines = [
        "Alder Bank",
        "Your mortgage payment has been processed.",
        "Payment amount: $900.00",
    ];
    let (paper, _) = with(&lines);
    let rules = tagger::answer(&paper);
    assert!(rules.is_kind("Note"), "{:?}", rules.guesses);
    assert!(filed(&lines, "Payment", Some("USD900.00")).is_kind("Payment"));
}

#[test]
fn only_completed_transfers_are_payments() {
    let cases: Vec<Value> = serde_json::from_str(include_str!("transfers.json")).unwrap();
    for case in cases {
        let lines = case["paper"].as_str().unwrap().lines().collect::<Vec<_>>();
        let kind = case["kind"].as_str().unwrap();
        let (paper, _) = with(&lines);
        let rules = tagger::answer(&paper);
        assert!(rules.is_kind(kind), "{case}: {:?}", rules.guesses);
        let mut reply = letter();
        reply["kind"] = json!("Payment");
        reply["sender"] = case["sender"].clone();
        reply["amount"] = case["amount"].clone();
        reply["date"] = case["date"].clone();
        reply["bill"] = json!({"currency":"USD","total":"4.00","total_row":2,"lines":[]});
        reply["number"] = json!("123456");
        let tag = read(&paper, &rules, &reply.to_string()).unwrap();
        assert!(tag.is_kind(kind), "{case}");
        if kind != "Payment" {
            continue;
        }
        for (result, checked) in [(&rules, false), (&tag, true)] {
            assert!(result.bill.is_none());
            assert!(!result.guesses.iter().any(|g| g.field == Field::Number));
            for field in [Field::Amount, Field::Date, Field::Sender] {
                let fact = result.guesses.iter().find(|g| g.field == field).unwrap();
                assert_eq!(fact.value.as_deref(), case[field.name()].as_str(), "{case}");
                assert!(fact.place.is_some(), "{case}: {fact:?}");
                if field != Field::Sender || checked {
                    assert!(!fact.unsure(), "{case}: {fact:?}");
                }
            }
        }
    }
}

#[test]
fn short_notices_require_completed_movement_not_a_charge_or_request() {
    for text in [
        "Your card payment was received",
        "Your brokerage transfer was completed",
        "Incoming wire transfer received",
        "Your brokerage transfer request has been completed",
        "Your wire transfer request received October 14 has been completed.",
        "Your credit card payment was received. Available credit may not reflect pending payments.",
    ] {
        let (paper, _) = with(&[text]);
        assert!(tagger::answer(&paper).is_kind("Payment"), "{text}");
    }
    for text in [
        "Your card payment was received for your order",
        "Your card payment was received for your bill",
        "Your credit card purchase was approved",
        "We received your payment request for your credit card",
        "Your brokerage transfer request was received",
        "Your card payment was received but later reversed",
        "Your bank returned the credit card payment received on October 12.",
        "Your credit card payment received on May 12 was returned.",
        "We could not process your card payment.",
        "We received your payment toward your credit card, but your bank returned it.",
        "Harbor Hotel: Payment received. We charged $200.00 to your card ending in 0423.",
    ] {
        let (paper, _) = with(&[text]);
        let rules = tagger::answer(&paper);
        assert!(!rules.is_kind("Payment"), "{text}");
        let mut reply = letter();
        reply["kind"] = json!("Payment");
        assert!(
            !read(&paper, &rules, &reply.to_string()).unwrap().is_kind("Payment"),
            "{text}"
        );
    }
    let (paper, _) = with(&[
        "Your credit card payment received on October 12 for $91.00",
        "was returned for insufficient funds.",
    ]);
    assert!(tagger::answer(&paper).is_kind("Letter"));
}

#[test]
fn fees_and_footers_do_not_describe_a_transfer() {
    for (kind, lines) in [
        (
            "Contract",
            &[
                "Cardholder Agreement",
                "This agreement governs your credit card account.",
                "Returned payment fee: $25.00",
            ][..],
        ),
        (
            "Bill",
            &[
                "Water bill for October 2026",
                "Credit card payment received $68.90",
                "Total amount due $70.00",
            ],
        ),
        (
            "Bill",
            &[
                "Electric bill",
                "Credit card payment received $68.90",
                "Balance due $70.00",
                "Due date: 2026-10-28",
            ],
        ),
        (
            "Bill",
            &[
                "Electric bill",
                "Bill date: 2026-10-01",
                "Payment received $68.90",
                "Amount due $70.00",
                "Pay by credit card",
            ],
        ),
        (
            "Receipt",
            &[
                "Payment receipt",
                "Dental cleaning",
                "Payment received: $50.00",
                "Credit card ending in 0423",
            ],
        ),
    ] {
        let (paper, _) = with(lines);
        let rules = tagger::answer(&paper);
        assert!(rules.is_kind(kind), "{lines:?}");
        let mut reply = letter();
        reply["kind"] = json!("Payment");
        assert!(
            read(&paper, &rules, &reply.to_string()).unwrap().is_kind(kind),
            "{lines:?}"
        );
    }
    for header in [
        "Date: Wed, 14 Oct 2026 20:00:00 -0700",
        "Sent: Wednesday, October 14, 2026",
    ] {
        let lines = [
            header,
            "Credit card payment received",
            "Payment amount: $386.42",
            "Statement balance: $402.00",
            "Your payment may be returned if your bank does not honor it.",
            "Your payment will be returned if your bank does not honor it.",
            "A fee applies if your bank returned the payment.",
            "Your payment may appear as pending for up to two days.",
            "Available credit may not reflect pending payments.",
            "View your account statement online.",
            "Earn points on your next purchase.",
        ];
        let (paper, _) = with(&lines);
        assert!(tagger::answer(&paper).is_kind("Payment"));
        let answer = filed(&lines, "Payment", Some("USD386.42"));
        assert!(answer.is_kind("Payment"));
        let date = answer.guesses.iter().find(|g| g.field == Field::Date).unwrap();
        assert_eq!(date.value.as_deref(), Some("2026-10-14"));
        assert!(!date.unsure());
    }
    let utc = filed(
        &[
            "From: Ivy Bank",
            "Date: 2026-10-15T06:15:00Z",
            "Subject: Card payment received",
        ],
        "Payment",
        None,
    );
    assert!(utc.guesses.iter().find(|g| g.field == Field::Date).unwrap().unsure());
}

#[test]
fn a_payment_uses_the_notice_day_not_the_posting_day_or_the_account_balance() {
    let lines = [
        "From: Ivy Bank <notice@ivy.example>",
        "Sent: 2026-10-01 23:55:00 -07:00",
        "Subject: Card payment received",
        "Posting date: 2026-10-02",
        "Card balance: $65.00",
        "Payment amount: $20.00",
    ];
    let (paper, _) = with(&lines);
    let mut reply = letter();
    reply["kind"] = json!("Payment");
    reply["date"] = json!("2026-10-02");
    reply["amount"] = json!("USD65.00");
    let tag = read(&paper, &tagger::answer(&paper), &reply.to_string()).unwrap();
    let date = tag.guesses.iter().find(|g| g.field == Field::Date).unwrap();
    assert_eq!(date.value.as_deref(), Some("2026-10-01"));
    assert!(!date.unsure());
    assert!(amount(&tag).unsure());
    let tag = filed(&lines[2..], "Payment", None);
    for field in [Field::Date, Field::Amount, Field::Sender] {
        assert!(
            tag.guesses
                .iter()
                .any(|g| g.field == field && g.state == State::Missing)
        );
    }
    assert!(!amount(&filed(&["Wire transfer sent"], "Payment", None)).unsure());
}

#[test]
fn separate_orders_need_all_the_final_totals() {
    let lines = [
        "Your purchase has been divided into 2 orders.",
        "Order 1 of 2",
        "Total Before Tax: $5.00",
        "Order Total: $5.50",
        "Order 2 of 2",
        "Order Total: $8.00",
    ];
    for input in ["USD5.50", "USD8.00", "USD13.50"] {
        let tag = filed(&lines, "Receipt", Some(input));
        assert_eq!(amount(&tag).value.as_deref(), Some("USD13.50"));
        assert!(amount(&tag).unsure());
        assert!(amount(&tag).place.is_none());
    }
    let mut combined = lines.to_vec();
    combined.extend(["Shipping $2.00", "Grand total $15.50"]);
    let tag = filed(&combined, "Receipt", Some("USD15.50"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD15.50"));
    let mut settled = lines.to_vec();
    settled.push("Amount due $0.00");
    let tag = filed(&settled, "Receipt", Some("USD8.00"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD13.50"));
    let repeated = [lines[0], "Grand total $5.50", "Grand total $8.00"];
    assert!(amount(&filed(&repeated, "Receipt", Some("USD5.50"))).unsure());
    for last in ["Subtotal: $8.00", "Order Total: €8.00", "Order Total: $8.00 to $9.00"] {
        let mut incomplete = lines;
        incomplete[5] = last;
        let tag = filed(&incomplete, "Receipt", Some("USD5.50"));
        assert!(amount(&tag).unsure());
        assert_ne!(amount(&tag).value.as_deref(), Some("USD13.50"));
    }
}

#[test]
fn an_order_update_with_a_purchase_total_is_a_receipt() {
    let lines = [
        "Subject: Order update: Tea",
        "Your order is being shipped!",
        "Total: $5.00",
        "Order number: 765432",
        "Suggested items $8.00",
    ];
    let tag = filed(&lines, "Letter", None);
    assert!(tag.is_kind("Receipt"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD5.00"));
    assert!(tag.guesses.iter().any(|g| g.field == Field::Date && g.unsure()));
    assert!(filed(&lines[1..], "Letter", None).is_kind("Letter"));
}

#[test]
fn bill_amounts_survive_different_ways_of_settling_a_bill() {
    for (lines, amount_due) in [
        (["Invoice total $27.00", "Paid $27.00", "Balance $0.00"], "USD27.00"),
        (["Invoice total $27.00", "Paid $10.00", "Balance $17.00"], "USD27.00"),
        (
            ["Invoice total $27.00", "Account credit $27.00", "Amount due $0.00"],
            "USD27.00",
        ),
        (["Service $25.00", "Tax $2.00", "Amount due $27.00"], "USD27.00"),
        (["Service $25.00", "Discount -$25.00", "Total $0.00"], "USD0.00"),
        (
            ["Starting balance $27.00", "Payment $27.00", "Ending balance $0.00"],
            "USD27.00",
        ),
    ] {
        let tag = filed(&lines, "Bill", Some(amount_due));
        assert_eq!(amount(&tag).value.as_deref(), Some(amount_due));
    }
}

#[test]
fn an_account_payment_is_not_the_ending_balance() {
    let lines = [
        "Starting balance: $60.00",
        "Service credits:",
        "$3.00 - bonus",
        "Payment:",
        "$50.00 - card",
        "Ending balance: $7.00",
    ];
    let tag = filed(&lines, "Bill", Some("USD7.00"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD50.00"));
    assert!(!amount(&tag).unsure());
    assert!(tag.bill.is_none());
    let mut disputed = lines;
    disputed[0] = "Starting balance: $65.00";
    assert!(amount(&filed(&disputed, "Bill", Some("USD7.00"))).unsure());
}

#[test]
fn an_outgoing_payment_uses_the_paid_amount_not_the_account_sign() {
    let mut lines = [
        "- $12.50",
        "Subject: You paid River $12.50",
        "You paid River",
        "Payment ID: 123456",
    ];
    let tag = filed(&lines, "Receipt", Some("USD-12.50"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD12.50"));
    assert!(!amount(&tag).unsure());
    lines[1] = "Subject: Your refund of $12.50";
    assert_eq!(
        amount(&filed(&lines, "Receipt", Some("USD-12.50"))).value.as_deref(),
        Some("USD-12.50")
    );
}

#[test]
fn disputed_currency_does_not_reverse_the_direction_of_a_payment() {
    let lines = [
        "- $9.90",
        "Subject: You paid Lea $9.90",
        "You paid Lea",
        "Payment ID: 346",
        "March 15, 2026 PST",
        "Portland, OR 97201",
    ];
    let tag = filed(&lines, "Receipt", Some("USD-9.90"));
    assert_eq!(amount(&tag).value.as_deref(), Some("USD9.90"));
    assert!(amount(&tag).unsure());
}

#[test]
fn a_sender_needs_both_the_mail_domain_and_the_printed_name() {
    for (host, sure) in [("mail.greengrove.example", true), ("other.example", false)] {
        let from = format!("From: pay@{host}");
        let (paper, _) = with(&[&from, "Subject: Payment receipt", "© 2026 GreenGrove Services"]);
        let mut tag = filed(&["A receipt"], "Receipt", None);
        let sender = tag.guesses.iter_mut().find(|g| g.field == Field::Sender).unwrap();
        sender.value = Some("GreenGrove Services".into());
        sender.state = State::Found;
        rules::payments::check(&paper, &mut tag);
        assert_eq!(
            !tag.guesses.iter().find(|g| g.field == Field::Sender).unwrap().unsure(),
            sure
        );
    }
}

#[test]
fn payment_evidence_must_support_the_amount_not_just_the_account_balance() {
    let check = |lines: &[&str], value: &str| {
        let (paper, rules) = with(lines);
        let mut reply = receipt();
        reply["amount"] = json!(format!("USD{value}"));
        reply["bill"] = json!({"currency":"USD","total":value,"total_row":2,
            "lines":[{"kind":"item","row":2,"name":"Recharge","amount":value}]});
        let tag = read(&paper, &rules, &reply.to_string()).unwrap();
        amount(&tag).unsure()
    };
    let lines = [
        "Subject: Your account was recharged",
        "We charged the payment method $7.00 to bring the balance to $20.00.",
    ];
    assert!(!check(&lines, "7.00"));
    assert!(check(&lines, "20.00"));
    assert!(check(&[lines[0], lines[1], "Fee $1.00", "Total charged $8.00"], "7.00"));
    assert!(!check(
        &["Subject: Cloud receipt", "$7.00 USD", "Successful Payment", "Paid"],
        "7.00"
    ));
    assert!(check(&["Subject: Cloud receipt", "$7.00 USD", "Next payment"], "7.00"));
    assert!(check(
        &[
            "Subject: Cloud receipt",
            "$7.00 USD",
            "Successful Payment",
            "Paid",
            "Amount paid 9.00"
        ],
        "7.00"
    ));
}

#[test]
fn a_paid_invoice_has_a_total_and_a_separate_zero_balance() {
    let (paper, mut rules) = with(&["Tea $5.00", "Total $5.00", "Paid ($5.00)", "Amount due $0.00"]);
    rules.guesses = vec![Guess {
        field: Field::Amount,
        state: State::Found,
        value: Some("USD0.00".into()),
        sure: 0.95,
        place: None,
    }];
    let mut reply = receipt();
    reply["kind"] = json!("Bill");
    reply["bill"] = json!({"currency":"USD","total":"5.00","total_row":2,
        "lines":[{"kind":"item","row":1,"name":"Tea","amount":"5.00"}]});
    let tag = read(&paper, &rules, &reply.to_string()).unwrap();
    assert!(!amount(&tag).unsure());
    let (partial, _) = with(&["Tea $5.00", "Total $5.00", "Paid ($3.00)", "Amount due $2.00"]);
    assert!(amount(&read(&partial, &rules, &reply.to_string()).unwrap()).unsure());
}
