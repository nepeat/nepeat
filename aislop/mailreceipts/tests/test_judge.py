import io

import pypdf
import pytest
from conftest import RECEIPT, message, pdf

from mailreceipts import judge
from mailreceipts.mail import HIDDEN, domain, parse


def judged(*args, **kwargs):
    return judge.judge(parse(b"From 1@xxx Tue Mar 05 10:00:00 +0000 2024\n" + message(*args, **kwargs)))


@pytest.mark.parametrize(
    ("text", "amount"),
    [
        ("$1,234.50", ("1234.50", "USD")),
        ("1.234,50 €", ("1234.50", "EUR")),
        ("EUR 12,00", ("12.00", "EUR")),
        ("CA$7.25", ("7.25", "CAD")),
        ("$20.00 AUD", ("20.00", "AUD")),
        ("¥1,200", ("1200.00", "JPY")),
        ("$5", ("5.00", "USD")),
        ("£3.999", ("3999.00", "GBP")),
        ("call 555 1234", None),
    ],
)
def test_money(text, amount):
    assert judge.money(text) == amount


def test_total_prefers_what_was_paid():
    assert judge.total("Subtotal $10.00\nTotal $11.00\nAmount paid: $6.00") == ("6.00", "USD")
    assert judge.total("Subtotal $10.00\nTax $1.00\nTotal\n$11.00") == ("11.00", "USD")
    assert judge.total("Subtotal $10.00") is None
    assert judge.total("Total before tax: $10.00\nOrder total: $11.00") == ("11.00", "USD")
    assert judge.total("Total before tax: $10.00\nTotal: $11.00") == ("11.00", "USD")
    assert judge.total("Order total $50.00. Refund amount $5.00", refund=True) == ("5.00", "USD")


def test_cost_and_hidden_padding():
    found = judged(
        "Parking Receipt",
        "<p>\u034f\u200c\u00ad \u200b</p><p>Parking Cost:</p><p>$1.00</p><p>Payment Method: card</p>",
    )
    assert found.amount == "1.00"


def test_order_numbers():
    assert judge.number("Order #112-3456789-001") == "112-3456789-001"
    assert judge.number("Invoice number: INV-20931") == "INV-20931"
    assert judge.number("Order # \u202b114-1111111-2222222".translate(HIDDEN)) == "114-1111111-2222222"
    assert judge.number("Your order P100 rack") == ""
    assert judge.number("order id: spring-event-awareness-12_012") == ""
    assert judge.number("your order has shipped, order date 2024-03-05") == ""


def test_html_receipt():
    found = judged("Your order confirmation", RECEIPT)
    assert found.score >= judge.ACCEPT
    assert (found.amount, found.currency, found.number) == ("44.10", "USD", "LAMP-20441")
    assert found.documents == [{"part": -1, "type": "html"}]


def test_plain_receipt():
    found = judged(
        "Receipt from Lamp Shop",
        text="Receipt number: 88123\nAmount paid: 12.00 EUR\nPaid with card ending 1111",
    )
    assert (found.score >= judge.ACCEPT, found.amount, found.currency) == (True, "12.00", "EUR")
    assert found.documents[0]["type"] == "text"


def test_attached_pdf_wins_over_html():
    found = judged(
        "Your order confirmation",
        RECEIPT,
        files=[("receipt.pdf", "application/pdf", pdf("Receipt total $44.10"))],
    )
    assert [d["type"] for d in found.documents] == ["pdf"]


def test_invoice_and_receipt_of_one_payment_are_one_document():
    files = [(f"{n}.pdf", "application/pdf", pdf(f"{n} 99123 Total $44.10")) for n in ("Invoice", "Receipt")]
    found = judged("Your receipt", text="Thanks. Amount paid $44.10", files=files)
    assert len(found.documents) == 1
    files[1] = ("Receipt.pdf", "application/pdf", pdf("Receipt 99124 Total $9.00"))
    assert len(judged("Your receipt", text="Thanks. Amount paid $44.10", files=files).documents) == 2


def test_locked_and_broken_pdf():
    writer = pypdf.PdfWriter(io.BytesIO(pdf("Receipt total $44.10")))
    writer.encrypt("secret")
    locked = io.BytesIO()
    writer.write(locked)
    for data, problem in (
        (locked.getvalue(), "password"),
        (b"%PDF-1.4 nothing", "broken"),
        (b"<html>", "broken"),
    ):
        found = judged("Your receipt", RECEIPT, files=[("receipt.pdf", "application/pdf", data)])
        assert found.score >= judge.ACCEPT
        assert problem in found.problem
        assert not found.documents


def test_receipt_behind_a_link():
    html = '<p>Your invoice is ready.</p><a href="https://shop.example/i/1">View your invoice</a>'
    found = judged("Your receipt from Lamp Shop", html)
    assert found.score >= judge.ACCEPT
    assert found.visit == "https://shop.example/i/1"
    assert not found.documents


def test_picture():
    photo = b"\xff\xd8\xff" + b"0" * 50_000
    found = judged("Your receipt", text="Thanks for shopping.", files=[("receipt.jpg", "image/jpeg", photo)])
    assert found.documents[0]["type"] == "jpg"


def test_order_data():
    data = '{"@type":"Order","orderNumber":"ZX-9001","merchant":{"name":"Lamp Shop Ltd"},"price":"31.5","priceCurrency":"GBP"}'
    found = judged("Hello", f'<script type="application/ld+json">{data}</script><p>Thank you</p>')
    assert (found.number, found.vendor, found.currency) == ("ZX-9001", "Lamp Shop Ltd", "GBP")
    assert found.amount == "31.50"


@pytest.mark.parametrize(
    ("subject", "html"),
    [
        ("20% off lamps this week", "<p>Shop now, lamps from $10.00</p>"),
        ("Your order has shipped", "<p>Tracking number 1Z999</p>"),
        ("Payment failed", "<p>We could not charge $10.00. Total $10.00</p>"),
        ("You left something in your cart", "<p>Total $10.00</p>"),
        ("Daily ABC Order Executed", "<p>Order total $10.00, paid with card ending 1111</p>"),
        ("Your payment is coming up", "<p>Payment amount $10.00</p>"),
        ("Your order of lamps has been canceled", "<p>Order number: LAMP-20441. Total $10.00</p>"),
        ("Your car reservation #K8801", "<p>Order number: K880112. Estimated total: $90.00</p>"),
        ("Lunch on Friday?", "<p>It was $12.00 last time</p>"),
    ],
)
def test_not_receipts(subject, html):
    assert judged(subject, html, List_Unsubscribe="<https://x.example>").score < judge.UNSURE


def test_refund():
    found = judged("Your refund from Lamp Shop", "<p>Order total $44.10</p><p>Refund amount: $4.00</p>")
    assert found.refund and found.amount == "4.00"


def test_domain():
    assert domain("a@mail.shop.example") == "shop.example"
    assert domain("a@mail.shop.co.uk") == "shop.co.uk"
