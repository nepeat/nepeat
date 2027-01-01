import hashlib
import io
import json
import re
import subprocess
import sys

import pytest
from conftest import RECEIPT, mbox, message, pdf, tgz, zipped

from mailreceipts import ledger, sonnet, steps
from mailreceipts import mbox as reader

UNSURE = "<p>Your plan renews. Amount $9.00.</p>"


def run(db, tmp_path, *mails, dump="one"):
    path = tgz(tmp_path / f"{dump}.tgz", mbox(*mails))
    steps.count(db, dump, [path])
    steps.scan(db, dump, [path], 2)
    steps.decide(db)
    return path


def outcomes(db):
    return [row[0] for row in db.execute("SELECT outcome FROM messages ORDER BY id")]


def test_same_messages_from_every_kind_of_file(tmp_path):
    data = mbox(message("One"), message("Two", text="From here on\n\nFrom a friend\n"), message("Three"))
    plain = tmp_path / "All.mbox"
    plain.write_bytes(data)
    read = []
    for path in (plain, tgz(tmp_path / "a.tgz", data), zipped(tmp_path / "a.zip", data)):
        for source in reader.sources([path]):
            read.append([(raw.offset, raw.length) for raw in reader.messages(source.file)])
    assert len(read) == 3 and read[0] == read[1] == read[2] and len(read[0]) == 3
    assert read[0][-1][0] + read[0][-1][1] == len(data)
    with plain.open("rb") as file:
        assert len(list(reader.messages(file, read[0][1][0]))) == 2


def test_scan_resumes_and_leaves_the_dump_alone(db, tmp_path, monkeypatch):
    path = tgz(tmp_path / "one.tgz", mbox(*(message(f"Mail {n}", id=str(n)) for n in range(25))))
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    monkeypatch.setattr(steps, "BATCH_MESSAGES", 10)
    calls = iter([None])
    monkeypatch.setattr(steps, "space", lambda: next(calls))
    with pytest.raises(StopIteration):
        steps.scan(db, "one", [path], 2)
    assert len(outcomes(db)) == 10
    monkeypatch.setattr(steps, "space", lambda: None)
    steps.count(db, "one", [path])
    steps.scan(db, "one", [path], 2)
    steps.scan(db, "one", [path], 2)
    steps.decide(db)
    assert ledger.totals(db)["dumps"]["one"]["outcomes"] == {"not_receipt": 25}
    assert hashlib.sha256(path.read_bytes()).hexdigest() == before


def test_outcomes(db, tmp_path):
    receipt = message("Your order confirmation", RECEIPT, id="a")
    run(
        db,
        tmp_path,
        receipt,
        message(
            "Your receipt LAMP-20441",
            RECEIPT,
            id="b",
            files=[("receipt.pdf", "application/pdf", pdf("Total $44.10"))],
        ),
        message("Your order confirmation", RECEIPT.replace("LAMP-20441", "LAMP-7"), id="c", labels="Spam"),
        message("Your receipt", '<a href="https://shop.example/1">View receipt</a>', id="d"),
        message("Your receipt", files=[("receipt.pdf", "application/pdf", b"broken")], id="e"),
        message("Your refund", "<p>Order number: LAMP-20441</p><p>Refund amount: $4.00</p>", id="f"),
        message("Hello", id="g"),
        message("Your order confirmation", RECEIPT.replace("$44.10", "$50.00"), id="h"),
    )
    run(db, tmp_path, message("Your order confirmation", RECEIPT, id="a", labels="Archived"), dump="two")
    assert outcomes(db) == [
        "linked", "ready", "spam", "needs_visit", "needs_person", "ready", "not_receipt", "ready", "duplicate",
    ]  # fmt: skip
    counts = ledger.totals(db)["dumps"]
    assert sum(counts["one"]["outcomes"].values()) == 8 and sum(counts["two"]["outcomes"].values()) == 1
    assert steps.lists(db) == {"needs_visit": 1, "needs_person": 1, "in_papers": 0}


def test_parcels_belong_to_their_order(db, tmp_path):
    parcel = RECEIPT.replace("$44.10", "$20.00")
    other = parcel.replace("20441", "555")
    run(
        db,
        tmp_path,
        message("Your lamp order has shipped", parcel, id="a"),
        message("Your order confirmation", RECEIPT, id="b"),
        message("Your lamp order has shipped", other, id="c"),
        message("Your lamp order has shipped", other.replace("$20.00", "$30.00"), id="d"),
        message("Order update", "<p>Your plan renews. Order number: LAMP-20441. It is $9.00.</p>", id="e"),
    )
    assert outcomes(db) == ["linked", "ready", "ready", "ready", "linked"]


def test_later_messages_about_an_order(db, tmp_path):
    two = RECEIPT + RECEIPT.replace("20441", "20442").replace("$44.10", "$20.00")
    bare = "<p>Lamp</p><p>Total: $61.00</p><p>Paid with card ending 1111. Billing address: home</p>"
    run(
        db,
        tmp_path,
        message("Your order confirmation", two, id="a"),
        message("Your order has shipped", RECEIPT.replace("20441", "20442"), id="b"),
        message("ORDER CONFIRMED: receipt for a lamp", bare, id="c"),
        message("Receipt, ORDER UPDATE: lamp", bare, id="d", date="Thu, 14 Mar 2024 10:00:00 +0000"),
        message("Receipt, ORDER UPDATE: lamp", bare.replace("61", "62"), id="e"),
    )
    assert outcomes(db) == ["ready", "linked", "ready", "linked", "ready"]


def test_copy_outside_spam_wins_and_missing_id_uses_content(db, tmp_path):
    mail = message("Your order confirmation", RECEIPT, labels="Spam")
    run(db, tmp_path, mail)
    run(db, tmp_path, mail.replace(b"X-Gmail-Labels: Spam", b"X-Gmail-Labels: Inbox,Opened"), dump="two")
    assert outcomes(db) == ["duplicate", "ready"]


def test_one_message_id_on_different_mail(db, tmp_path):
    run(
        db,
        tmp_path,
        message("Receipt 1", RECEIPT, id="x"),
        message("Receipt 2", RECEIPT.replace("20441", "20442"), id="x"),
    )
    assert outcomes(db) == ["ready", "ready"]


def test_rule(db, tmp_path):
    run(db, tmp_path, message("Your order confirmation", RECEIPT, id="a"))
    with db:
        db.execute(
            "INSERT INTO rules (sender, outcome, why) VALUES ('@lamps.example', 'not_receipt', 'test')"
        )
    steps.decide(db)
    assert outcomes(db) == ["not_receipt"]


def test_print_is_offline_and_repeatable(db, tmp_path):
    run(db, tmp_path, message("Your order confirmation", RECEIPT, id="a"))
    steps.prepare(db, 1)
    row = db.execute("SELECT * FROM documents").fetchone()
    path = ledger.document_path(row["sha256"], "pdf")
    from mailreceipts.judge import pdf_text

    text = pdf_text(path.read_bytes())[0]
    assert "44.10" in text and "orders@lamps.example" in text and "SCRIPTED" not in text
    with db:
        db.execute("DELETE FROM documents")
    path.unlink()
    steps.prepare(db, 1)
    assert db.execute("SELECT sha256 FROM documents").fetchone()[0] == row["sha256"]


def test_cleaned_page_fetches_nothing():
    from mailreceipts.mail import parse
    from mailreceipts.render import document

    html = (
        '<style>@import "http://a.invalid/x.css"; p {background:url(http://a.invalid/y)}</style><base href="http://a.invalid">'
        '<p onclick="x()" style="background:url(http://a.invalid/z)">Hi</p><iframe src="http://a.invalid"></iframe>'
        '<img src="http://a.invalid/i.png" alt="Logo"><a href="http://a.invalid/l">link</a><meta http-equiv="refresh" content="0;http://a.invalid">'
    )
    page = document(parse(b"From 1@xxx Tue Mar 05 10:00:00 +0000 2024\n" + message("Hi", html)))
    assert "a.invalid" not in page and "onclick" not in page
    assert "Logo" in page and "link" in page


@pytest.mark.parametrize(
    ("written", "shown"),
    [
        ("Thu, 01 Oct 2026 00:20:00 +0200", "2026-10-01 00:20:00 +02:00"),
        ("Thu, 01 Oct 2026 23:20:00 -0700", "2026-10-01 23:20:00 -07:00"),
        ("Thu, 01 Oct 2026 00:20:00 GMT", "2026-10-01 00:20:00 +00:00"),
    ],
)
def test_page_starts_with_sender_time_and_subject(written, shown):
    from mailreceipts.mail import parse
    from mailreceipts.render import document

    mail = f"From: Town Market <shop@example.org>\nDate: {written}\nSubject: Your order\n\nThank you".encode()
    page = document(parse(b"From 1@xxx Tue Mar 05 10:00:00 +0000 2024\n" + mail))
    text = re.sub(r"<[^>]+>", "", re.sub(r"</div>", "\n", page.partition("<body>")[2]))
    lines = ["From: Town Market &lt;shop@example.org&gt;", f"Sent: {shown}", "Subject: Your order"]
    assert text.splitlines()[:3] == lines


def test_attached_pdf_is_filed_unchanged(db, tmp_path, monkeypatch):
    data = pdf("Receipt 99123 Total $44.10")
    run(db, tmp_path, message("Your receipt", files=[("receipt.pdf", "application/pdf", data)], id="a"))
    steps.prepare(db, 1)
    (one,) = steps.following(db, 5, True)
    row = db.execute("SELECT * FROM documents").fetchone()
    assert ledger.document_path(row["sha256"], "pdf").read_bytes() == data

    sent = []
    done = subprocess.CompletedProcess([], 0)
    monkeypatch.setattr(
        steps.subprocess, "run", lambda command, **options: sent.append((command, options)) or done
    )
    steps.send(db, one["document"], "upload-1", "https://papers.example/u/abc\nAuthorization: Bearer abc")
    assert (
        sent[0][1]["input"] == 'url = "https://papers.example/u/abc"\nheader = "Authorization: Bearer abc"\n'
    )
    with pytest.raises(SystemExit):
        steps.send(db, one["document"], "upload-2", "https://papers.example/u/abc")
    steps.settle(db, one["document"], "77")
    steps.decide(db)
    assert outcomes(db) == ["filed"] and steps.following(db, 5, False) == []
    assert steps.filed(db)[0]["amount"] == "USD44.10"


def test_receipt_that_papers_has(db, tmp_path):
    other = RECEIPT.replace("LAMP-20441", "LAMP-20442")
    run(
        db,
        tmp_path,
        message("Your order confirmation", RECEIPT, id="a"),
        message("Your order confirmation", other, id="b"),
    )
    steps.papers(
        db,
        [
            {
                "id": "5",
                "sender": "LAMP SHOP INC",
                "date": "2024-03-04",
                "amount": "USD44.10",
                "number": "lamp-20441",
            }
        ],
    )
    assert outcomes(db) == ["in_papers", "ready"]


def verdict(id, **changes):
    base = {"id": id, "outcome": "receipt", "document": "email", "vendor": "Lamp Shop", "date": "2024-03-05"}
    return (
        base | {"total": "9.00", "currency": "USD", "order_number": "", "reason": "renewal charge"} | changes
    )


@pytest.fixture
def claude(monkeypatch):
    asked = []
    answers = {}

    def ask(batch):
        asked.append([item["id"] for item in batch])
        if isinstance(answers.get("raise"), Exception):
            raise answers["raise"]
        return {
            item["id"]: answers.get(item["id"], verdict(item["id"])) for item in batch
        }, "claude-sonnet-test"

    monkeypatch.setattr(sonnet, "token", lambda old="": "")
    monkeypatch.setattr(sonnet, "signed_in", lambda: "max")
    monkeypatch.setattr(sonnet, "ask", ask)
    return asked, answers


def test_verdicts(db, tmp_path, claude):
    asked, answers = claude
    run(db, tmp_path, *(message(f"Order {n}", UNSURE, id=str(n)) for n in range(4)))
    assert outcomes(db) == ["uncertain"] * 4
    answers["raise"] = sonnet.Limited()
    with pytest.raises(SystemExit):
        steps.ask(db, 10, 0, None, 1)
    assert outcomes(db) == ["uncertain"] * 4
    answers.clear()
    answers[2] = verdict(2, total="99.00")
    answers[3] = verdict(3, outcome="not_receipt")
    answers[4] = verdict(4, outcome="needs_visit")
    asked.clear()
    steps.ask(db, 10, 0, None, 1)
    assert asked == [[1, 2, 3, 4], [2]]
    assert outcomes(db) == ["ready", "needs_person", "not_receipt", "needs_visit"]
    steps.ask(db, 10, 0, None, 1)
    assert len(asked) == 2
    assert ledger.totals(db)["verdicts"] == {"claude-sonnet-test": 3, "claude-sonnet-test invalid": 1}


@pytest.mark.parametrize(
    "changes",
    [
        {"total": "9.01"},
        {"total": "nine"},
        {"order_number": "A-1"},
        {"outcome": "file it"},
        {"date": "yesterday"},
        {"currency": "dollars"},
        {"reason": 5},
    ],
)
def test_verdict_must_fit_the_message(changes):
    item = {"subject": "Order", "text": "Amount $9.00"}
    assert sonnet.check(verdict(1), item) == ""
    assert sonnet.check(verdict(1, **changes), item)


@pytest.mark.parametrize(
    "status",
    [
        {"loggedIn": False},
        {"loggedIn": True, "authMethod": "api_key", "apiProvider": "firstParty", "subscriptionType": "max"},
        {"loggedIn": True, "authMethod": "claude.ai", "apiProvider": "bedrock", "subscriptionType": "max"},
        {"loggedIn": True, "authMethod": "claude.ai", "apiProvider": "firstParty", "subscriptionType": None},
    ],
)
def test_only_a_subscription(monkeypatch, status):
    done = subprocess.CompletedProcess([], 0, stdout=json.dumps(status))
    monkeypatch.setattr(sonnet.subprocess, "run", lambda *args, **options: done)
    with pytest.raises(sonnet.Unavailable):
        sonnet.signed_in()


def test_sample(db, tmp_path):
    run(db, tmp_path, message("Your order confirmation", RECEIPT, id="a"), message("Hello", id="b"))
    steps.sample(db, 5, 1)
    with db:
        db.execute("UPDATE samples SET verdict = 'wrong' WHERE side = 'rejected'")
    assert steps.rates(db)["rejected"]["wrong"] == 1
    assert steps.rates(db)["accepted"] == {"read": 0, "wrong": 0, "percent_95": [None, None], "unread": 1}


def test_ledger_stays_out_of_repositories(tmp_path, monkeypatch):
    (tmp_path / ".git").mkdir()
    monkeypatch.setenv("MAILRECEIPTS_HOME", str(tmp_path / "x"))
    with pytest.raises(SystemExit):
        ledger.home()


def test_scan_again_keeps_verdicts(db, tmp_path, claude):
    path = run(db, tmp_path, message("Order 1", UNSURE, id="a"))
    steps.ask(db, 10, 0, None, 1)
    steps.forget(db, "one")
    assert outcomes(db) == []
    steps.scan(db, "one", [path], 2)
    steps.decide(db)
    assert outcomes(db) == ["ready"]


def test_command(tmp_path):
    path = tgz(tmp_path / "a.tgz", mbox(message("Hello")))
    env = {"MAILRECEIPTS_HOME": str(tmp_path / "home"), "PATH": "/usr/bin"}
    done = subprocess.run(
        [sys.executable, "-m", "mailreceipts.cli", "count", "one", path],
        env=env,
        capture_output=True,
        text=True,
    )
    assert json.loads(done.stdout)["dumps"]["one"]["counted"] == 1


def test_api(db, monkeypatch):
    sent = []
    usage = {"input_tokens": 1000, "output_tokens": 100}
    text = json.dumps({"verdicts": [verdict(1)]})
    body = json.dumps(
        {"model": "claude-test", "usage": usage, "content": [{"type": "text", "text": text}]}
    ).encode()
    monkeypatch.setattr(
        sonnet.urllib.request, "urlopen", lambda request, timeout: sent.append(request) or io.BytesIO(body)
    )
    monkeypatch.setattr(sonnet, "token", lambda old="": "secret")
    item = {k: "" for k in ("sender", "address", "date", "subject", "files")} | {
        "id": 1,
        "text": "Amount $9.00",
    }
    answers, model = sonnet.ask([item])
    assert (answers[1]["total"], model) == ("9.00", "claude-test")
    assert sent[0].get_header("Authorization") == "Bearer secret" and b"tools" not in sent[0].data
    assert db.execute("SELECT input, output, nanodollars FROM calls").fetchall()[0][:] == (
        1000,
        100,
        3_000_000,
    )


def test_second_opinion(db, tmp_path, claude):
    bill = [("invoice.pdf", "application/pdf", pdf("Invoice 99123 Total $44.10"))]
    run(
        db,
        tmp_path,
        message("Your order confirmation", RECEIPT, id="a"),
        message("Your order confirmation", RECEIPT.replace("20441", "20442"), id="b"),
        message("Your invoice", files=bill, id="c"),
    )
    claude[1].update(
        {
            1: verdict(1, total="40.00"),
            2: verdict(2, outcome="not_receipt"),
            3: verdict(3, outcome="not_receipt"),
        }
    )
    steps.check(db, "accepted", 10, 0, None, 1)
    steps.check(db, "accepted", 10, 0, None, 1)
    assert claude[0] == [[1, 2, 3]] and outcomes(db) == ["ready"] * 3
    steps.decide(db)
    assert outcomes(db) == ["ready", "not_receipt", "ready"]
    assert json.loads(db.execute("SELECT plan FROM messages").fetchone()[0])["amount"] == "40.00"
