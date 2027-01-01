"""Print a receipt from a message to PDF: no network, no scripts, and the same bytes every time."""

import base64
import html
import os
import re
import shutil
import subprocess
import tempfile
from html.parser import HTMLParser
from pathlib import Path

from .mail import VOID, Mail

DROP = {
    "script",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "svg",
    "math",
    "template",
    "noscript",
}
DROP |= {"audio", "video", "canvas", "title", "textarea", "select"}
LOSE = {
    "html",
    "head",
    "body",
    "meta",
    "link",
    "base",
    "form",
    "input",
    "button",
    "source",
    "track",
    "area",
    "map",
}
KEEP = {
    "style",
    "class",
    "id",
    "align",
    "valign",
    "width",
    "height",
    "bgcolor",
    "color",
    "border",
    "cellpadding",
}
KEEP |= {"cellspacing", "colspan", "rowspan", "dir", "size", "face", "nowrap", "start", "type"}
POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"
FETCHES = re.compile(r"url\s*\([^)]*\)?|@import[^;]*;?|expression\s*\(|image-set\s*\(", re.I)
STAMP = re.compile(rb"(/(?:CreationDate|ModDate) \(D:)\d{14}")
CHROMES = (
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome",
    "chromium",
)


class Cleaner(HTMLParser):
    def __init__(self, images: dict[str, tuple[str, bytes]]) -> None:
        super().__init__(convert_charrefs=True)
        self.images = images
        self.out: list[str] = []
        self.dropped: list[str] = []
        self.style = False

    def handle_starttag(self, tag, attrs):
        if self.dropped:
            if tag in DROP:
                self.dropped.append(tag)
            return
        if tag in DROP:
            self.dropped.append(tag)
            return
        if tag in LOSE or not re.fullmatch("[a-z][a-z0-9]*", tag):
            return
        attrs = {name: value or "" for name, value in attrs}
        if tag == "img":
            self.image(attrs)
            return
        self.style = tag == "style"
        self.out.append(f"<{tag}{self.attributes(attrs)}>")

    def attributes(self, attrs):
        kept = []
        for name, value in attrs.items():
            if name in KEEP:
                value = FETCHES.sub("", value) if name == "style" else value
                kept.append(f' {name}="{html.escape(value)}"')
        return "".join(kept)

    def image(self, attrs):
        source = attrs.get("src", "").strip()
        if source.lower().startswith("cid:") and (found := self.images.get(source[4:].strip("<> "))):
            source = f"data:{found[0]};base64,{base64.b64encode(found[1]).decode()}"
        if re.match(r"data:image/(png|jpeg|jpg|gif|webp);base64,", source, re.I):
            self.out.append(f'<img src="{html.escape(source)}"{self.attributes(attrs)}>')
        elif attrs.get("alt", "").strip():
            self.out.append(f"<span>{html.escape(attrs['alt'])}</span>")

    def handle_endtag(self, tag):
        if self.dropped:
            if tag == self.dropped[-1]:
                self.dropped.pop()
        elif tag not in LOSE and tag not in DROP and tag not in VOID and re.fullmatch("[a-z][a-z0-9]*", tag):
            self.style = False
            self.out.append(f"</{tag}>")

    def handle_data(self, data):
        if not self.dropped:
            self.out.append(FETCHES.sub("", data).replace("<", "") if self.style else html.escape(data))


def document(mail: Mail) -> str:
    if mail.html and mail.readable_html:
        cleaner = Cleaner(mail.images)
        cleaner.feed(mail.html)
        cleaner.close()
        body = "".join(cleaner.out)
    else:
        body = f'<pre style="white-space:pre-wrap;font:10pt sans-serif">{html.escape(mail.plain)}</pre>'
    sender = f"{mail.sender} <{mail.address}>" if mail.sender else mail.address
    # Papers reads this form, and a date in the text goes before "Sent". Another time zone could change the day.
    sent = f"{mail.date[:10]} {mail.date[11:19]} {mail.date[19:]}".strip()
    rows = "".join(
        f"<div><b>{name}:</b> {html.escape(value)}</div>"
        for name, value in (("From", sender), ("Sent", sent), ("Subject", mail.subject))
    )
    return (
        f'<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="{POLICY}">'
        f"<title>{html.escape(mail.subject)}</title></head><body>"
        '<div style="all:initial;display:block;font:10pt sans-serif;color:#000;border-bottom:1px solid #000;'
        f'margin-bottom:12px;padding-bottom:6px">{rows}</div>{body}</body></html>'
    )


def chrome() -> str:
    for name in (os.environ.get("CHROME"), *CHROMES):
        if name and (found := shutil.which(name)):
            return found
    raise SystemExit("Chrome or Chromium is needed to print receipts. Set CHROME to its path.")


def render(mail: Mail) -> bytes:
    with tempfile.TemporaryDirectory(prefix="mailreceipts-") as scratch:
        page, out = Path(scratch, "page.html"), Path(scratch, "page.pdf")
        page.write_text(document(mail), encoding="utf-8")
        command = [
            chrome(),
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--disable-background-networking",
            "--disable-component-update",
            "--disable-sync",
            "--disable-extensions",
            "--host-resolver-rules=MAP * ~NOTFOUND",
            "--proxy-server=http://127.0.0.1:9",
            "--proxy-bypass-list=<-loopback>",
            f"--user-data-dir={scratch}/profile",
            "--no-pdf-header-footer",
            f"--print-to-pdf={out}",
            page.as_uri(),
        ]
        if os.environ.get("MAILRECEIPTS_NO_SANDBOX"):
            command.insert(1, "--no-sandbox")
        subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90, check=True)
        return STAMP.sub(rb"\g<1>20000101000000", out.read_bytes())
