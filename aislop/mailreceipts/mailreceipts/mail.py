"""Take one message apart: headers, text, links, order data and attachments."""

import email
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import UTC
from email.header import decode_header
from email.message import Message
from email.utils import parseaddr, parsedate_to_datetime
from html.parser import HTMLParser

HTML_LIMIT = 5 << 20
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
# Padding that hides the start of a message in the list of a mail program.
HIDDEN = dict.fromkeys(
    [
        0xAD,
        0x34F,
        0x61C,
        0x115F,
        0x1160,
        0x17B4,
        0x17B5,
        0x180E,
        *range(0x200B, 0x2010),
        *range(0x202A, 0x202F),
        *range(0x2066, 0x206A),
        0x2060,
        0xFEFF,
    ]
)
BLOCK = {"br", "p", "div", "tr", "li", "table", "h1", "h2", "h3", "h4", "h5", "h6", "section", "hr"}
# These differ between two exports of the same message.
EXPORT_HEADERS = (b"x-gmail-labels:", b"x-gm-thrid:", b"x-gm-msgid:")


@dataclass
class Attachment:
    part: int
    name: str
    type: str
    data: bytes
    inline: bool


@dataclass
class Page:
    text: str = ""
    links: list[tuple[str, str]] = field(default_factory=list)
    cids: set[str] = field(default_factory=set)
    data: list[dict] = field(default_factory=list)
    micro: dict[str, str] = field(default_factory=dict)
    types: set[str] = field(default_factory=set)


@dataclass
class Mail:
    key: str
    message_id: str
    date: str
    sender: str
    address: str
    subject: str
    labels: list[str]
    bulk: bool
    html: str
    plain: str
    page: Page
    attachments: list[Attachment]
    images: dict[str, tuple[str, bytes]]

    @property
    def text(self) -> str:
        return self.page.text if self.readable_html else self.plain

    @property
    def readable_html(self) -> bool:
        """False when the HTML part is only a stub beside the plain text."""
        return len(self.page.text) > 40 or 2 * len(self.page.text) >= len(self.plain.strip())


def header(message: Message, name: str) -> str:
    value = message.get(name)
    if value is None:
        return ""
    try:
        parts = [
            part.decode(charset or "utf-8", "replace") if isinstance(part, bytes) else part
            for part, charset in decode_header(str(value))
        ]
        value = "".join(parts)
    except (LookupError, ValueError, email.errors.HeaderParseError):
        value = str(value)
    return " ".join(value.encode("utf-8", "replace").decode().split())


def date(message: Message, separator: bytes) -> str:
    for value in (header(message, "Date"), separator.decode("ascii", "replace").strip().split(" ", 2)[-1]):
        try:
            when = parsedate_to_datetime(value)
            return (when if when.tzinfo else when.replace(tzinfo=UTC)).isoformat()
        except (ValueError, TypeError, IndexError, OverflowError):
            continue
    return ""


def content_key(data: bytes) -> str:
    head, gap, body = data.replace(b"\r\n", b"\n").partition(b"\n\n")
    kept, dropping = [], False
    for line in head.split(b"\n")[1:]:
        if line[:1] not in (b" ", b"\t"):
            dropping = line.lower().startswith(EXPORT_HEADERS)
        if not dropping:
            kept.append(line)
    return "content:" + hashlib.sha256(b"\n".join(kept) + gap + body.rstrip()).hexdigest()


def decoded(part: Message) -> str:
    data = part.get_payload(decode=True) or b""
    try:
        return data.decode(part.get_content_charset() or "utf-8", "replace")
    except LookupError:
        return data.decode("utf-8", "replace")


class Reader(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.page = Page()
        self.out: list[str] = []
        self.silent = ""
        self.script: list[str] | None = None
        self.link: tuple[str, int] | None = None

    def handle_starttag(self, tag, attrs):
        attrs = {name: value or "" for name, value in attrs}
        if tag in BLOCK:
            self.out.append("\n")
        elif tag in ("td", "th"):
            self.out.append(" ")
        if tag in ("style", "title"):
            self.silent = tag
        elif tag == "script":
            self.silent = tag
            self.script = [] if "ld+json" in attrs.get("type", "").lower() else None
        elif tag == "a" and attrs.get("href"):
            self.link = (attrs["href"].strip(), len(self.out))
        elif tag == "img":
            if attrs.get("src", "").lower().startswith("cid:"):
                self.page.cids.add(attrs["src"][4:].strip("<> "))
            if attrs.get("alt"):
                self.out.append(f" {attrs['alt']} ")
        if "itemtype" in attrs:
            self.page.types.add(attrs["itemtype"].rstrip("/").rsplit("/", 1)[-1])
        if attrs.get("itemprop") and (attrs.get("content") or attrs.get("href")):
            self.page.micro.setdefault(attrs["itemprop"].lower(), attrs.get("content") or attrs["href"])

    def handle_endtag(self, tag):
        if tag == "script" and self.script is not None:
            try:
                self.collect(json.loads("".join(self.script)))
            except (ValueError, RecursionError):
                pass
            self.script = None
        if tag == self.silent:
            self.silent = ""
        if tag == "a" and self.link:
            href, start = self.link
            self.page.links.append((" ".join("".join(self.out[start:]).split())[:200], href))
            self.link = None
        if tag in BLOCK:
            self.out.append("\n")

    def handle_data(self, data):
        if self.script is not None:
            self.script.append(data)
        elif not self.silent:
            self.out.append(data)

    def collect(self, value, depth=0):
        if depth > 20:
            return
        if isinstance(value, list):
            for item in value:
                self.collect(item, depth + 1)
        elif isinstance(value, dict):
            kind = value.get("@type")
            if kind:
                self.page.types.update(
                    str(k).rsplit("/", 1)[-1] for k in (kind if isinstance(kind, list) else [kind])
                )
                self.page.data.append(value)
            for item in value.values():
                if isinstance(item, (dict, list)):
                    self.collect(item, depth + 1)


def read_html(html: str) -> Page:
    reader = Reader()
    reader.feed(html[:HTML_LIMIT])
    reader.close()
    lines = (" ".join(line.split()) for line in "".join(reader.out).translate(HIDDEN).split("\n"))
    reader.page.text = "\n".join(line for line in lines if line)
    return reader.page


def parse(data: bytes) -> Mail:
    separator, _, rest = data.partition(b"\n")
    message = email.message_from_bytes(rest)
    sender, address = parseaddr(header(message, "From"))
    html: list[str] = []
    plain: list[str] = []
    attachments: list[Attachment] = []
    images: dict[str, tuple[str, bytes]] = {}
    for index, part in enumerate(message.walk()):
        if part.is_multipart():
            continue
        kind = part.get_content_type().lower()
        try:
            name = header({"n": part.get_filename() or ""}, "n")
        except (LookupError, ValueError, TypeError):
            name = ""
        attached = part.get_content_disposition() == "attachment"
        if kind == "text/html" and not attached:
            html.append(decoded(part))
        elif kind == "text/plain" and not attached and not name:
            plain.append(decoded(part))
        elif kind.startswith("text/calendar") or kind in (
            "application/pgp-signature",
            "application/pkcs7-signature",
        ):
            continue
        else:
            content = part.get_payload(decode=True) or b""
            cid = (part.get("Content-ID") or "").strip("<> \r\n")
            if cid and kind.startswith("image/"):
                images[cid] = (kind, content)
            attachments.append(Attachment(index, name, kind, content, bool(cid) and not attached))
    joined = "\n".join(html)
    page = read_html(joined) if joined else Page()
    for attachment in attachments:
        if attachment.name in page.cids or any(
            images.get(cid, (0, 0))[1] is attachment.data for cid in page.cids
        ):
            attachment.inline = True
    message_id = header(message, "Message-ID").strip("<> ")
    subject = header(message, "Subject")
    when = date(message, separator)
    if message_id:
        # A few senders put one Message-ID on every mail, so the visible headers belong to the key.
        seen = hashlib.sha256("\0".join((address, when, subject)).encode("utf-8", "replace")).hexdigest()
        key = f"id:{message_id}:{seen[:16]}"
    else:
        key = content_key(data)
    return Mail(
        key=key,
        message_id=message_id,
        date=when,
        sender=sender,
        address=address.lower(),
        subject=subject,
        labels=[label.strip() for label in header(message, "X-Gmail-Labels").split(",") if label.strip()],
        bulk=bool(message.get("List-Unsubscribe")),
        html=joined,
        plain="\n".join(plain),
        page=page,
        attachments=attachments,
        images=images,
    )


def domain(address: str) -> str:
    """The part of a sender that stays the same between its mail servers."""
    labels = address.rpartition("@")[2].split(".")
    short = len(labels) > 2 and len(labels[-1]) == 2 and re.fullmatch("com?|net|org|ac|gov", labels[-2])
    return ".".join(labels[-3 if short else -2 :])
