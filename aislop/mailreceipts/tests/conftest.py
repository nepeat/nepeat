import io
import tarfile
import zipfile
from email.message import EmailMessage

import pytest

from mailreceipts import ledger

RECEIPT = """<html><body><h1>Thanks for your order</h1><script>document.write("SCRIPTED")</script>
<img src="http://tracker.invalid/pixel.png"><table><tr><td>Blue lamp</td><td>$40.00</td></tr>
<tr><td>Subtotal</td><td>$40.00</td></tr><tr><td>Sales tax</td><td>$4.10</td></tr>
<tr><td>Order total:</td><td>$44.10</td></tr></table><p>Order number: LAMP-20441</p></body></html>"""


def pdf(text: str) -> bytes:
    """A one-page PDF with a line of text."""
    stream = b"BT /F1 12 Tf 20 100 Td (" + text.encode() + b") Tj ET"
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
        b"<</Length %d>>stream\n%s\nendstream" % (len(stream), stream),
        b"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    ]
    out, places = b"%PDF-1.4\n", []
    for index, body in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj%s\nendobj\n" % (index, body)
    table = b"".join(b"%010d 00000 n \n" % place for place in places)
    return (
        out
        + b"xref\n0 6\n0000000000 65535 f \n%strailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF"
        % (table, len(out))
    )


def message(
    subject,
    html="",
    text="",
    sender="Lamp Shop <orders@lamps.example>",
    labels="Inbox",
    id="",
    files=(),
    **headers,
):
    mail = EmailMessage()
    mail["From"] = sender
    mail["To"] = "someone@home.example"
    mail["Subject"] = subject
    mail["Date"] = headers.pop("date", "Tue, 05 Mar 2024 10:00:00 +0000")
    if id:
        mail["Message-ID"] = f"<{id}@mail.example>"
    mail["X-Gmail-Labels"] = labels
    for name, value in headers.items():
        mail[name.replace("_", "-")] = value
    mail.set_content(text or "See the HTML part.")
    if html:
        mail.add_alternative(html, subtype="html")
    for name, kind, data in files:
        main, _, sub = kind.partition("/")
        mail.add_attachment(data, maintype=main, subtype=sub, filename=name)
    return mail.as_bytes()


def mbox(*mails) -> bytes:
    return b"".join(
        b"From %d@xxx Tue Mar 05 10:00:00 +0000 2024\n%s\n\n" % (1000 + index, mail.rstrip(b"\n"))
        for index, mail in enumerate(mails)
    )


def tgz(path, data: bytes, name="Takeout/Mail/All mail.mbox"):
    with tarfile.open(path, "w:gz") as archive:
        info = tarfile.TarInfo(name)
        info.size = len(data)
        archive.addfile(info, io.BytesIO(data))
    return path


def zipped(path, data: bytes):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("Takeout/archive_browser.html", "x")
        archive.writestr("Takeout/Mail/All mail.mbox", data)
    return path


@pytest.fixture
def db(tmp_path, monkeypatch):
    monkeypatch.setenv("MAILRECEIPTS_HOME", str(tmp_path / "home"))
    connection = ledger.connect()
    yield connection
    connection.close()
