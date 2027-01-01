use super::*;

fn amount(tag: &Tagged) -> &Guess {
    tag.guesses.iter().find(|g| g.field == Field::Amount).unwrap()
}

#[test]
fn tender_prices_keep_the_printed_sign_and_currency_does_not_hide_the_label() {
    for (name, price, kind) in [
        ("Gift card", "$3.00", "discount"),
        ("Paid by card", "US$3.00", "payment"),
    ] {
        let (paper, _) = with(&["Receipt", "Tea $3.00", "Total $3.00", &format!("{name} {price}")]);
        let mut answer = receipt();
        answer["amount"] = json!("USD3.00");
        answer["bill"] = json!({"currency":"USD","total":"3.00","total_row":3,"lines":[
            {"name":"Tea","kind":"item","row":2,"amount":"3.00"},
            {"name":name,"kind":kind,"row":4,"amount":"3.00"}
        ]});
        let bill = interpret(&paper, &tagger::answer(&paper), &answer)
            .unwrap()
            .bill
            .unwrap();
        assert_eq!(bill.lines[1].kind.name(), "payment");
        assert_eq!(bill.lines[1].amount, 300);
        assert!(bill.adds_up());
    }
}

#[test]
fn only_printed_noncharges_can_be_set_apart() {
    let (paper, _) = with(&[
        "Town Market",
        "Receipt",
        "Gift card $8.00",
        "Coupon -$1.00",
        "Subtotal $7.00",
        "Tax $1.00",
        "Order total $8.00",
        "Paid by card $8.00",
    ]);
    let mut answer = receipt();
    answer["amount"] = json!("USD8.00");
    answer["bill"] = json!({"currency":"USD","total":"8.00","total_row":7,"lines":[
        {"name":"Gift card","kind":"item","row":3,"amount":"8.00"},
        {"name":"Coupon","kind":"discount","row":4,"amount":"-1.00"},
        {"name":"Subtotal","kind":"subtotal","row":5,"amount":"7.00"},
        {"name":"Tax","kind":"tax","row":6,"amount":"1.00"},
        {"name":"Paid by card","kind":"payment","row":8,"amount":"8.00"}
    ]});
    let read = |a: &Value| interpret(&paper, &tagger::answer(&paper), a).unwrap().bill.unwrap();
    let bill = read(&answer);
    assert_eq!(
        bill.lines.iter().map(|l| l.kind.name()).collect::<Vec<_>>(),
        ["item", "discount", "subtotal", "tax", "payment"]
    );
    assert!(bill.adds_up());
    answer["bill"]["lines"][0]["kind"] = json!("payment");
    answer["bill"]["lines"][0]["name"] = json!("Paid by card");
    answer["bill"]["lines"][4]["kind"] = json!("item");
    let bad = read(&answer);
    assert!(
        bad.lines
            .iter()
            .all(|l| l.place != bill.lines[0].place || l.kind.name() != "payment")
    );
}

#[test]
fn refund_signs_follow_the_transaction_and_reconcile_with_unsigned_prices() {
    for sign in ["", "-"] {
        let (paper, _) = with(&[
            "Town Market",
            "Refund receipt",
            &format!("Tea {sign}$6.00"),
            "Coupon $2.00",
            &format!("Tax {sign}$1.00"),
            &format!("Amount refunded {sign}$5.00"),
            "Refunded to gift card",
        ]);
        let rules = tagger::answer(&paper);
        let mut answer = receipt();
        answer["bill"] = json!({"currency":"USD","total":"5.00","total_row":6,"lines":[
            {"name":"Tea","kind":"item","row":3,"amount":"6.00"},
            {"name":"Coupon","kind":"discount","row":4,"amount":"-2.00"},
            {"name":"Tax","kind":"tax","row":5,"amount":"1.00"}
        ]});
        let model = interpret(&paper, &rules, &answer).unwrap();
        for tagged in [&rules, &model] {
            assert_eq!(amount(tagged).value.as_deref(), Some("USD-5.00"));
            let bill = tagged.bill.as_ref().unwrap();
            assert!(bill.adds_up());
            assert_eq!(
                bill.lines.iter().map(|l| l.amount).collect::<Vec<_>>(),
                [-600, 200, -100]
            );
        }
        assert!(!model.bill.unwrap().unsure());
    }
}

#[test]
fn tender_is_neither_a_discount_nor_an_item_even_when_it_pays_everything() {
    for method in ["Gift card", "Points redeemed", "Store credit", "Account credit"] {
        for (paid, left) in [("2.00", "3.00"), ("5.00", "0.00")] {
            let (paper, _) = with(&[
                "Town Market",
                "Receipt",
                "Tea $6.00",
                "Coupon -$1.00",
                "Order total $5.00",
                &format!("{method} -${paid}"),
                &format!("Amount due ${left}"),
            ]);
            let rules = tagger::answer(&paper);
            let mut answer = receipt();
            answer["amount"] = json!(format!("USD{left}"));
            answer["bill"] = json!({"currency":"USD","total":left,"total_row":7,"lines":[
                {"name":"Tea","kind":"item","row":3,"amount":"6.00"},
                {"name":"Coupon","kind":"discount","row":4,"amount":"-1.00"},
                {"name":method,"kind":"discount","row":6,"amount":format!("-{paid}")}
            ]});
            let tagged = interpret(&paper, &rules, &answer).unwrap();
            for tag in [&rules, &tagged] {
                assert_eq!(amount(tag).value.as_deref(), Some("USD5.00"));
                let bill = tag.bill.as_ref().unwrap();
                assert_eq!(bill.lines.iter().filter(|l| l.kind.noncharge().is_none()).count(), 2);
                assert!(bill.adds_up());
            }
            let lines = &tagged.bill.as_ref().unwrap().lines;
            assert_eq!(lines.len(), 3);
            assert_eq!(lines[2].kind.name(), "payment");
            assert_eq!(lines[2].name, method);
            assert!(!tagged.bill.unwrap().unsure());
        }
    }
}

#[test]
fn a_column_of_payments_must_reconcile_before_it_can_explain_a_lower_order_total() {
    for (paid, expected) in [("-$10.00", "USD27.00"), ("-$9.00", "USD15.00")] {
        let (paper, _) = with(&[
            "Receipt",
            "Total Before Tax:",
            "Estimated Tax:",
            "Reward Points:",
            "Gift Card:",
            "Order Total:",
            "$25.00",
            "$2.00",
            "-$2.00",
            paid,
            "$15.00",
        ]);
        let mut answer = receipt();
        answer["amount"] = json!("USD15.00");
        answer["bill"] = Value::Null;
        let tagged = interpret(&paper, &tagger::answer(&paper), &answer).unwrap();
        assert_eq!(amount(&tagged).value.as_deref(), Some(expected));
        if expected == "USD27.00" {
            assert!(amount(&tagged).unsure());
        }
    }
}

#[test]
fn full_price_without_its_own_row_is_inferred_not_printed() {
    let (paper, _) = with(&[
        "Receipt",
        "Tea $6.00",
        "Tax $1.00",
        "Points applied -$5.00",
        "Amount due $2.00",
    ]);
    let rules = tagger::answer(&paper);
    assert_eq!(amount(&rules).value.as_deref(), Some("USD7.00"));
    assert!(amount(&rules).unsure() && amount(&rules).place.is_none());
}

#[test]
fn completed_transfers_are_positive_even_when_the_notice_and_reader_say_minus() {
    let (paper, _) = with(&[
        "Alder Bank",
        "Transfer completed",
        "From your checking account to your savings account",
        "Amount: -$5.00",
    ]);
    let mut answer = letter();
    answer["kind"] = json!("Payment");
    answer["amount"] = json!("USD-5.00");
    let rules = tagger::answer(&paper);
    let tagged = read(&paper, &rules, &answer.to_string()).unwrap();
    for tag in [&rules, &tagged] {
        assert!(tag.is_kind("Payment"));
        assert_eq!(amount(tag).value.as_deref(), Some("USD5.00"));
        assert!(tag.bill.is_none());
    }
}

#[test]
fn costs_withheld_from_a_refund_are_not_refunded_charges() {
    let (paper, _) = with(&[
        "Refund receipt",
        "Tea $50.00",
        "Restocking fee $5.00",
        "Return shipping $3.00",
        "Delivery fee $2.00",
        "Amount refunded $44.00",
    ]);
    let local = tagger::answer(&paper);
    let bill = local.bill.unwrap();
    assert_eq!(
        bill.lines.iter().map(|l| l.amount).collect::<Vec<_>>(),
        [-5000, 500, 300, -200]
    );
    assert!(bill.adds_up());
}

#[test]
fn a_refund_status_after_the_sale_is_not_the_heading() {
    for status in ["Refund issued", "Refund processed"] {
        let (paper, _) = with(&["Purchase receipt", "Total $50.00", status, "$5.00"]);
        let rules = tagger::answer(&paper);
        assert_eq!(amount(&rules).value.as_deref(), Some("USD50.00"));
        let (paper, _) = with(&["Receipt", "Total", "$50.00", status, "$5.00"]);
        let mut answer = receipt();
        answer["amount"] = json!("USD50.00");
        answer["bill"] = Value::Null;
        let tagged = interpret(&paper, &tagger::answer(&paper), &answer).unwrap();
        assert_eq!(amount(&tagged).value.as_deref(), Some("USD50.00"));
        let (paper, _) = with(&[status, "Total $5.00"]);
        let rules = tagger::answer(&paper);
        assert_eq!(amount(&rules).value.as_deref(), Some("USD-5.00"));
    }
}

#[test]
fn a_purchase_a_payment_and_a_refund_are_different_transactions() {
    for (doc, price, expected) in [
        (
            ["Purchase receipt", "Total $5.00", "Amount refunded $2.00"],
            "5.00",
            "5.00",
        ),
        (["Gift card $5.00", "Total $5.00", "Receipt"], "5.00", "5.00"),
        (
            ["Receipt", "Total incl. VAT $50.00", "Refunded $5.00"],
            "50.00",
            "50.00",
        ),
        (["Return", "Total -$20.00", "Amount paid -$20.00"], "-20.00", "-20.00"),
        (
            ["Exchange confirmation", "Total -$20.00", "Amount paid -$20.00"],
            "-20.00",
            "-20.00",
        ),
        (
            [
                "To request a",
                "refund from this store, keep this receipt.",
                "Total $50.00",
            ],
            "50.00",
            "50.00",
        ),
        (
            [
                "Subject: Refund confirmation for order #123",
                "Order total $50.00",
                "Amount refunded $5.00",
            ],
            "5.00",
            "-5.00",
        ),
        (
            ["Request pending", "Send a", "refund receipt to the buyer."],
            "5.00",
            "5.00",
        ),
        (
            ["Purchase receipt", "Total paid $50.00", "Refunded $5.00"],
            "50.00",
            "50.00",
        ),
        (
            ["Service $90.00", "Refund -$10.00", "Amount due $80.00"],
            "80.00",
            "80.00",
        ),
        (
            ["Refund processed", "You paid $20.00", "Refund to Visa $5.00"],
            "-5.00",
            "-5.00",
        ),
        (
            ["Return", "Amount paid $20.00", "Refund to bank $5.00"],
            "-5.00",
            "-5.00",
        ),
        (
            ["Purchase receipt", "Total $5.00", "Refund issued $2.00"],
            "5.00",
            "5.00",
        ),
        (
            ["Purchase receipt", "Total USD 5.00", "Amount refunded USD 2.00"],
            "5.00",
            "5.00",
        ),
        (["Payment receipt", "Amount paid USD -7.00", "Paid"], "-7.00", "7.00"),
        (
            ["We've refunded your order", "You paid $20.00", "Refunded $5.00"],
            "-5.00",
            "-5.00",
        ),
        (["Total $12.00", "REFUND", "Please allow two weeks"], "12.00", "12.00"),
        (
            ["Total $8.00", "Refund", "Your refund of $1 has been applied"],
            "8.00",
            "8.00",
        ),
        (["Exchange receipt", "Returned -$3.00", "Total $2.00"], "2.00", "2.00"),
        (
            ["Exchange receipt", "Returned -$5.00", "Total -$2.00"],
            "-2.00",
            "-2.00",
        ),
        (
            ["Chargeback credited", "Original transaction $8.00", "Total $3.00"],
            "3.00",
            "-3.00",
        ),
        (
            ["Chargeback reversal -$3.00", "Charged again", "Receipt"],
            "-3.00",
            "3.00",
        ),
        (["You paid -$7.00", "Refund policy", "Receipt"], "-7.00", "7.00"),
        (
            [
                "Partial refund receipt",
                "Original order total $5.00",
                "Refund amount $2.00",
            ],
            "2.00",
            "-2.00",
        ),
    ] {
        let (paper, _) = with(&doc);
        let rules = tagger::answer(&paper);
        let mut answer = receipt();
        answer["amount"] = json!(format!("USD{price}"));
        answer["bill"] = Value::Null;
        let tag = interpret(&paper, &rules, &answer).unwrap();
        assert_eq!(amount(&tag).value, Some(format!("USD{expected}")), "{doc:?}");
        if doc[0].starts_with("Gift card") {
            assert_eq!(rules.bill.unwrap().lines[0].amount, 500);
        }
    }
}
