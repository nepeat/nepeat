"""Decide with local rules whether a message is a receipt, and what there is to file."""

import io
import logging
import re
from dataclasses import asdict, dataclass, field

import pypdf

from .mail import HIDDEN, Attachment, Mail, domain

ACCEPT = 6
UNSURE = 3
PDF_PAGES = 5

CODES = "USD|EUR|GBP|CAD|AUD|NZD|JPY|CHF|SEK|NOK|DKK|SGD|HKD|MXN|CNY|INR|TWD|KRW|PLN"
SIGNS = {"US$": "USD", "CA$": "CAD", "C$": "CAD", "A$": "AUD", "$": "USD", "€": "EUR", "£": "GBP", "¥": "JPY"}
NUMBER = r"\d{1,3}(?:[,.' ]\d{3})+(?:[.,]\d{2})?(?!\d)|\d+(?:[.,]\d{2})?(?!\d)"
MONEY = re.compile(
    rf"(?:(?P<sign>US\$|CA\$|C\$|A\$|[$€£¥])|\b(?P<code>{CODES}))\s?\$?\s?-?(?P<a>{NUMBER})(?:\s?(?P<after>{CODES})\b)?"
    rf"|(?<![\d.,])(?P<b>{NUMBER})\s?(?:(?P<late>{CODES})\b|(?P<euro>€))"
)
# A label, then its amount with no other figure between them.
PAID = r"amount paid|total paid|amount charged|total charged|you paid|you were charged|payment amount|total payment|payment of|charge of"
GRAND = r"grand total|order total(?! before)|invoice total|purchase total|total amount|total for this order|total \(?(?:usd|incl)[^\d$€£]*"
REFUND = r"refund total|total refund|refund amount|amount refunded|refund of|refunded"
TOTAL = (
    r"(?<!sub)(?<!sub )(?<!sub-)(?<!estimated )\btotal\b(?! before| savings| saved| items| discount| points)"
)
LABELS = [PAID, GRAND, TOTAL]
WEAK = r"\b(?:cost|charge amount|fare|amount)\b"

NUMBERED = re.compile(
    r"\b(order|invoice|receipt|confirmation|transaction|booking|reference)"
    r"(?P<marked>(?: +(?:number|no\.?|num|id|code)\b)?\s*(?:is\b)?\s*[:#]*)\s*#?\s*([A-Z0-9][A-Z0-9_/-]{3,39})\b",
    re.I,
)
STRONG = re.compile(
    r"\breceipt\b|order confirm|confirmation (of|for) your (order|purchase|payment)|thank(s| you) for (your )?(order|purchas|payment)"
    r"|payment (received|confirm|successful|receipt)|your (\S+ ){0,4}(order|purchase) (of|from|has been (received|placed|confirmed))"
    r"|we('ve| have)? (got|received) your (order|payment)|paid invoice|invoice paid|you (paid|sent a payment)|\bordered:",
    re.I,
)
MEDIUM = re.compile(
    r"\binvoice\b|\border\b|\bpurchase\b|\bpayment\b|\bbilling\b|\brenew(al|ed)\b|\bbooking\b|\bitinerary\b",
    re.I,
)
SHIPPING = re.compile(
    r"\bshipp(ed|ing|ment)\b|\bdeliver(ed|y)\b|out for delivery|on (its|the) way|\btracking\b|ready for pickup|arriving",
    re.I,
)
REJECTED = re.compile(
    r"payment (failed|declined|due|reminder)|(failed|declined|unsuccessful) payment|past due|action required|abandon"
    r"|left (something )?in your cart|your cart|\bquote\b|statement is (ready|available)|rate your|review your (recent )?(order|purchase)"
    r"|order (was |has been |is )?(partially )?(executed|replaced|filled)|\btrade (was|confirm)|recurring investment|econfirm"
    r"|(daily|weekly) (account |financial )?(snapshot|monitor|summary)|made a purchase with your|upcoming|coming up"
    r"|(is|are|been) scheduled|scheduling your|renewing soon|will (be )?renew|bill is (ready|available|due)|\breminder\b"
    r"|due (soon|tomorrow|today)|delivery update|how (was|did)|\bsurvey\b|\bcancell?ed\b|verify your",
    re.I,
)
# Money is only due later, unless the text says otherwise.
BOOKED = re.compile(r"\breservation\b|\bbooking\b", re.I)
PREPAID = re.compile(
    r"pre-?paid|amount paid|total paid|paid (with|by|on)|we('ve| have)? charged|payment (received|method)",
    re.I,
)
PROMO = re.compile(
    r"\b\d{1,2}% off\b|\bcoupon\b|\bpromo code\b|shop now|free shipping on|limited time|sale ends|\bdeals?\b",
    re.I,
)
WORDS = re.compile(
    r"subtotal|sub-total|sales tax|\bvat\b|amount paid|payment method|paid (with|by|on)|billed to|bill to|order (date|number|summary|details)"
    r"|(visa|mastercard|amex|american express|discover|card) (ending|\*|x{2,})|billing address|\bqty\b|quantity|unit price",
    re.I,
)
VISIT = re.compile(
    r"(view|see|download|get|open|access|print|click here (for|to view))\b.{0,30}\b(receipt|invoice|order|bill|purchase|payment)",
    re.I,
)
# A message about an order that exists already.
LATER = re.compile(r"\border update\b|\bsent a (message|question)\b", re.I)
REFUNDED = re.compile(r"\brefund(ed)?\b|credit (memo|note)", re.I)
PAPER = re.compile(r"receipt|invoice|order|rechnung|facture|payment|purchase|bill", re.I)
OTHER = re.compile(
    r"terms|condition|manual|guide|label|policy|warranty|ticket|boarding|brochure|flyer|privacy|return|report|summary|estimate",
    re.I,
)
SELLER = re.compile(
    r"^(receipts?|orders?|billing|invoices?|payments?|sales|store|shop|auto-confirm|purchase)", re.I
)
ORDERS = {"Order", "Invoice", "BuyAction", "PayAction"}
TRIPS = re.compile("Reservation$")
IMAGES = {"image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp"}

logging.getLogger("pypdf").setLevel(logging.CRITICAL)


@dataclass
class Verdict:
    score: int = 0
    reasons: list[str] = field(default_factory=list)
    vendor: str = ""
    domain: str = ""
    refund: bool = False
    shipping: bool = False
    amount: str = ""
    currency: str = ""
    number: str = ""
    documents: list[dict] = field(default_factory=list)
    visit: str = ""
    problem: str = ""
    size: int = 0

    def add(self, points: int, reason: str) -> None:
        self.score += points
        self.reasons.append(f"{reason} {points:+d}")

    def fields(self) -> dict:
        return asdict(self)


def figure(text: str) -> str:
    """A written amount as plain digits with two decimals."""
    text = re.sub(r"[' ]", "", text)
    cents = re.search(r"[.,](\d{2})$", text)
    whole = re.sub(r"[.,]", "", text[: cents.start()] if cents else text)
    return f"{int(whole)}.{cents[1] if cents else '00'}"


def money(text: str) -> tuple[str, str] | None:
    return next(((f, c) for f, c, _, _ in amounts(text)), None)


def amounts(text: str):
    for match in MONEY.finditer(text):
        currency = (
            match["after"]
            or match["code"]
            or match["late"]
            or (match["euro"] and "EUR")
            or SIGNS[match["sign"]]
        )
        yield figure(match["a"] or match["b"]), currency, match.start(), match.end()


def total(text: str, refund: bool = False, labels: list[str] = LABELS) -> tuple[str, str] | None:
    """The amount beside the most telling label."""
    for label in [REFUND, *labels] if refund else labels:
        found = None
        for match in re.finditer(label, text, re.I):
            near = text[match.end() : match.end() + 60]
            first = next(amounts(near), None)
            if first and not re.search(r"\d", near[: first[2]]) and float(first[0]):
                found = first[:2]
                # The last plain "total" stands below the others.
                if label != TOTAL:
                    break
        if found:
            return found
    return None


def number(text: str) -> str:
    best = {}
    for match in NUMBERED.finditer(text[:100_000]):
        value = match[3].strip("-_/")
        digits = sum(c.isdigit() for c in value)
        if digits < (3 if match["marked"].strip() else 6) or re.search(r"[a-z]{5}", value):
            continue
        if not re.fullmatch(r"(19|20)\d\d([-/]\d\d?){0,2}", value):
            best.setdefault(match[1].lower(), value)
    order = ("order", "invoice", "booking", "confirmation", "receipt", "transaction", "reference")
    return next((best[kind] for kind in order if kind in best), "")


def numbers(text: str) -> set[str]:
    """Every order number in a message, which may be about several orders."""
    found = (match[3].strip("-_/").upper() for match in NUMBERED.finditer(text.translate(HIDDEN)))
    return {value for value in found if sum(c.isdigit() for c in value) >= 5}


def structured(mail: Mail) -> tuple[str, str, str, str]:
    """Number, amount, currency and seller from schema.org data."""
    found = {"number": "", "amount": "", "currency": "", "seller": ""}

    def put(name, value):
        if isinstance(value, dict):
            value = value.get("name") or value.get("price") or value.get("value")
        if isinstance(value, (str, int, float)) and str(value).strip() and not found[name]:
            found[name] = str(value).strip()

    for item in mail.page.data:
        kind = str(item.get("@type"))
        if not (any(name in kind for name in ORDERS) or "Reservation" in kind):
            continue
        for key in ("orderNumber", "confirmationNumber", "reservationNumber", "reservationId"):
            put("number", item.get(key))
        for key in ("price", "totalPrice", "totalPaymentDue"):
            put("amount", item.get(key))
        for key in ("priceCurrency", "currency"):
            put("currency", item.get(key))
            if isinstance(item.get("totalPaymentDue"), dict):
                put("currency", item["totalPaymentDue"].get(key))
        for key in ("seller", "merchant", "broker", "provider"):
            put("seller", item.get(key))
    for name, key in (("number", "ordernumber"), ("amount", "price"), ("currency", "pricecurrency")):
        if mail.page.types & ORDERS:
            put(name, mail.page.micro.get(key))
    digits = re.search(rf"\d+\.\d$|{NUMBER}", found["amount"])
    return (
        found["number"],
        figure(re.sub(r"(\.\d)$", r"\g<1>0", digits[0])) if digits else "",
        found["currency"].upper()[:3],
        found["seller"],
    )


def pdf_text(data: bytes) -> tuple[str, str]:
    """The text of the first pages, or why the file cannot be read."""
    if b"%PDF-" not in data[:1024]:
        return "", "the attached PDF is broken"
    try:
        reader = pypdf.PdfReader(io.BytesIO(data))
        if reader.is_encrypted and not reader.decrypt(""):
            return "", "the attached PDF needs a password"
        if not len(reader.pages):
            return "", "the attached PDF has no pages"
        return "\n".join(page.extract_text() or "" for page in reader.pages[:PDF_PAGES]), ""
    except TimeoutError:
        raise
    except Exception:
        return "", "the attached PDF is broken"


def image_type(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return "jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    return "webp" if data[:4] == b"RIFF" and data[8:12] == b"WEBP" else ""


def is_pdf(item: Attachment) -> bool:
    return item.type == "application/pdf" or item.name.lower().endswith(".pdf")


def attached(mail: Mail, verdict: Verdict) -> tuple[list[dict], list[str], list[str]]:
    """Files that may be the receipt, why others cannot be used, and the text of the PDFs."""
    good, bad, texts = [], [], []
    for item in mail.attachments:
        receipt = bool(PAPER.search(item.name))
        if is_pdf(item):
            if OTHER.search(item.name) and not receipt:
                continue
            text, problem = pdf_text(item.data)
            if problem:
                bad.append(problem)
                continue
            worth = (
                3 * receipt
                + 2 * bool(total(text))
                + bool(PAPER.search(text))
                + len(set(WORDS.findall(text))) / 10
            )
            if text.strip() and worth < 1:
                continue
            sum_ = total(text, verdict.refund)
            good.append(
                {
                    "part": item.part,
                    "type": "pdf",
                    "amount": sum_[0] if sum_ else "",
                    "currency": sum_[1] if sum_ else "",
                    "number": number(text),
                    "worth": worth + bool(re.search("receipt", item.name, re.I)),
                }
            )
            texts.append(text)
        elif item.type.startswith("image/") and not item.inline:
            kind = image_type(item.data)
            if kind and (receipt or len(item.data) > 40_000):
                good.append(
                    {
                        "part": item.part,
                        "type": kind,
                        "amount": "",
                        "currency": "",
                        "number": "",
                        "worth": receipt,
                    }
                )
            elif receipt or item.type in ("image/heic", "image/heif", "image/tiff"):
                bad.append("the attached picture is in a format papers does not take")
        elif receipt and not item.inline:
            bad.append("the attachment is not a PDF or a picture")
    if any(one["type"] == "pdf" for one in good):
        good = [one for one in good if one["type"] == "pdf"]
    good.sort(key=lambda one: -one["worth"])
    kept: list[dict] = []
    for one in good:
        if one["type"] != "pdf" or not any(k["amount"] == one["amount"] or not one["amount"] for k in kept):
            kept.append(one)
    return kept, bad, texts


def judge(mail: Mail) -> Verdict:
    verdict = Verdict(vendor=mail.sender or domain(mail.address), domain=domain(mail.address))
    text = mail.text[:200_000]
    subject = mail.subject
    verdict.shipping = bool(SHIPPING.search(subject)) and not STRONG.search(subject)
    verdict.refund = bool(REFUNDED.search(subject)) or bool(
        re.search(r"(we('ve| have)|has been|was) (issued |processed )?(a |your )?refund", text[:3000], re.I)
    )
    files, bad, pdfs = attached(mail, verdict)
    everything = "\n".join([text, *pdfs])

    if STRONG.search(subject) or REFUNDED.search(subject):
        verdict.add(4, "subject says receipt")
    elif MEDIUM.search(subject):
        verdict.add(2, "subject mentions an order or payment")
    if SELLER.search(mail.address):
        verdict.add(1, "billing address")
    if words := len({str(match[0]).lower() for match in WORDS.finditer(everything)}):
        verdict.add(min(words, 3), "receipt words")

    labelled = total(text, verdict.refund)
    shown = labelled or next(((d["amount"], d["currency"]) for d in files if d["amount"]), None)
    order, price, currency, seller = structured(mail)
    if shown:
        verdict.add(3, "labelled total")
    elif money(everything):
        verdict.add(1, "amount")
    if mail.page.types & ORDERS:
        verdict.add(4, "order data")
    elif any(TRIPS.search(kind) for kind in mail.page.types):
        verdict.add(2, "booking data")
    verdict.number = order or number(f"{subject}\n{everything}")
    if verdict.number:
        verdict.add(1, "number")
    if any(d["worth"] >= 3 for d in files):
        verdict.add(3, "receipt file")
    elif bad and any(PAPER.search(item.name) for item in mail.attachments):
        verdict.add(3, "receipt file that cannot be read")

    links = [
        (label, href)
        for label, href in mail.page.links
        if VISIT.search(label) and href.lower().startswith("http")
    ]
    if not links and not mail.html:
        links = [
            ("", url) for url in re.findall(r"https?://[^\s<>\"]+", mail.plain) if VISIT.search(mail.plain)
        ][:1]
    if links:
        verdict.add(2, "link to a receipt")

    if REJECTED.search(subject):
        verdict.add(-8, "subject is a notice")
    elif BOOKED.search(subject) and not PREPAID.search(everything):
        verdict.add(-4, "booking to be paid later")
    elif verdict.shipping:
        verdict.add(-3, "subject is about delivery")
    if mail.bulk and PROMO.search(f"{subject}\n{text}"):
        certain = shown and verdict.number
        verdict.add(-1 if certain else -4, "advertising")

    verdict.amount, verdict.currency = (
        (price, currency or "USD") if price and float(price) else shown or ("", "")
    )
    if seller:
        verdict.vendor = seller
    verdict.size = len(everything)

    detail = bool(labelled) or bool(price and float(price))
    if files and not (files[0]["type"] != "pdf" and detail):
        verdict.documents = files
    elif bad and not files:
        verdict.problem = bad[0]
    elif detail:
        verdict.documents = [{"part": -1, "type": "html" if mail.html else "text"}]
    elif links:
        verdict.visit = links[0][1]
    elif money(text):
        verdict.documents = [{"part": -1, "type": "html" if mail.html else "text"}]
    else:
        verdict.problem = "no amount, file or link was found"
    if not verdict.amount and (weak := total(text, labels=[WEAK])):
        verdict.amount, verdict.currency = weak
    return verdict
