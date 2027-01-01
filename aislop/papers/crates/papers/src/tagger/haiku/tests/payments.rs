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
