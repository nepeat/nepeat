//! Decide with local rules whether a message is a receipt, and what there is to file.

pub mod money;

use crate::{
    mail::{Attachment, Mail, domain},
    pdf,
};
use money::{Sum, credit_number, figure, number, orders, pattern, total, weak_total};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, sync::LazyLock};

pub const ACCEPT: i64 = 6;
pub const UNSURE: i64 = 3;

macro_rules! patterns {
    ($($name:ident = $text:expr;)*) => {
        $(static $name: LazyLock<Regex> = LazyLock::new(|| pattern(&$text.replace(r"\b", r"(?-u:\b)")));)*
    };
}

patterns! {
    STRONG = r"\breceipt\b|order confirm|confirmation (of|for) your (order|purchase|payment)|thank(s| you) for (your )?(order|purchas|payment)|payment (received|confirm|successful|receipt)|your (\S+ ){0,4}(order|purchase) (of|from|has been (received|placed|confirmed))|we('ve| have)? (got|received) your (order|payment)|paid invoice|invoice paid|you (paid|sent a payment)|\bordered:";
    MEDIUM = r"\binvoice\b|\border\b|\bpurchase\b|\bpayment\b|\bbilling\b|\brenew(al|ed)\b|\bbooking\b|\bitinerary\b";
    SHIPPING = r"\bshipp(ed|ing|ment)\b|\bdeliver(ed|y)\b|out for delivery|on (its|the) way|\btracking\b|ready for pickup|arriving";
    REJECTED = r"payment (failed|declined|due|reminder)|(failed|declined|unsuccessful) payment|past due|action required|abandon|left (something )?in your cart|your cart|\bquote\b|statement is (ready|available)|rate your|review your (recent )?(order|purchase)|order (was |has been |is )?(partially )?(executed|replaced|filled)|\btrade (was|confirm)|recurring investment|econfirm|(daily|weekly) (account |financial )?(snapshot|monitor|summary)|made a purchase with your|upcoming|coming up|(is|are|been) scheduled|scheduling your|renewing soon|will (be )?renew|bill is (ready|available|due)|\breminder\b|due (soon|tomorrow|today)|delivery update|how (was|did)|\bsurvey\b|\bcancell?ed\b|verify your";
    FAILED = r"(payment|charge|transaction|card) (was |has been |is |has )?(declined|unsuccessful|failed|not processed)|(could ?n[o'’]t|could not|unable to|failed to|were not able to) (be )?(process|charge|complete|collect|bill)(ed)? (your |the |this )?(\S+ )?(payment|card|order|subscription|transaction)|payment (did not|didn['’]t) go through";
    BOOKED = r"\breservation\b|\bbooking\b";
    PREPAID = r"pre-?paid|amount paid|total paid|paid (with|by|on)|we('ve| have)? charged|payment (received|method)";
    PROMO = r"\b\d{1,2}% off\b|\bcoupon\b|\bpromo code\b|shop now|free shipping on|limited time|sale ends|\bdeals?\b";
    WORDS = r"subtotal|sub-total|sales tax|\bvat\b|amount paid|payment method|paid (with|by|on)|billed to|bill to|order (date|number|summary|details)|(visa|mastercard|amex|american express|discover|card) (ending|\*|x{2,})|billing address|\bqty\b|quantity|unit price";
    VISIT = r"(view|see|download|get|open|access|print|click here (for|to view))\b.{0,30}\b(receipt|invoice|order|bill|purchase|payment)";
    REFUNDED = r"\brefund(ed)?\b|credit (memo|note)";
    REFUNDING = r"(we('ve| have)|has been|was) (issued |processed )?(a |your )?refund";
    PAPER = r"receipt|invoice|order|rechnung|facture|payment|purchase|bill";
    OTHER = r"terms|condition|manual|guide|label|policy|warranty|ticket|boarding|brochure|flyer|privacy|return|report|summary|estimate";
    SELLER = r"^(receipts?|orders?|billing|invoices?|payments?|sales|store|shop|auto-confirm|purchase)";
    CREDIT = r"\bcredit (note|memo)\b";
    AGREEMENT = r"\b(rental|lease|hire) (agreement|contract)\b";
    EARLIER = r"\bpre-?paid\b";
    DUE = r"amount due|balance due|payment due|please pay|pay now|awaiting payment|payment pending|(pay|view and pay) (this |your |the )?invoice|unpaid";
    SETTLED = r"amount paid|total paid|you paid|paid (with|by|on|via|in full)|(been|is|was) paid|payment (received|successful|confirm)|(received|got) your (order|payment)|thank(s| you) for (your )?(order|purchas|payment)|order confirm|(due|balance):? *[^\w\s]?0[.,]00";
    LATER = r"\border update\b|\bsent a (message|question)\b|\bdetails on your shipment\b";
    REPLY = r"^\s*((re|aw|sv|antw)\s*(\[\d+\])?\s*:\s*)+";
    FORWARD = r"^\s*((fwd?|wg|tr|rv)\s*:\s*)+";
}

/// Whether a message is about an order that exists already.
pub fn is_later(subject: &str) -> bool {
    LATER.is_match(subject)
}

/// Whether a message only asks for money, and says nowhere that it was paid.
pub fn is_unpaid(subject: &str, text: &str) -> bool {
    DUE.is_match(text) && !SETTLED.is_match(text) && !STRONG.is_match(subject)
}

const ORDERS: &[&str] = &["Order", "Invoice", "BuyAction", "PayAction"];

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Document {
    /// The place of an attachment in its message, or -1 for the message itself.
    pub part: i64,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub amount: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub currency: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub number: String,
    #[serde(skip)]
    pub worth: f64,
}

/// One more order in the same message.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Order {
    pub number: String,
    pub amount: String,
    pub currency: String,
}

/// What the rules saw. It is kept in the ledger as JSON, with the names the Python version gave its fields.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Verdict {
    pub score: i64,
    pub reasons: Vec<String>,
    pub vendor: String,
    pub domain: String,
    pub refund: bool,
    pub shipping: bool,
    pub amount: String,
    pub currency: String,
    pub number: String,
    pub documents: Vec<Document>,
    pub visit: String,
    pub problem: String,
    pub size: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<Order>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub forwarded: bool,
}

impl Verdict {
    fn add(&mut self, points: i64, reason: &str) {
        self.score += points;
        self.reasons.push(format!("{reason} {points:+}"));
    }
}

fn start(text: &str, most: usize) -> &str {
    &text[..text.char_indices().nth(most).map_or(text.len(), |(at, _)| at)]
}

/// Number, amount, currency and seller from schema.org data.
#[derive(Default)]
struct Structured {
    number: String,
    amount: String,
    currency: String,
    seller: String,
}

fn structured(mail: &Mail) -> Structured {
    fn put(into: &mut String, value: Option<&Value>) {
        let truthy = |value: &&Value| !matches!(value, Value::Null) && value.as_str() != Some("");
        let value = match value {
            Some(Value::Object(one)) => ["name", "price", "value"]
                .iter()
                .find_map(|key| one.get(*key).filter(truthy)),
            other => other,
        };
        let text = match value {
            Some(Value::String(text)) => text.trim().to_owned(),
            Some(Value::Number(number)) => number.to_string(),
            _ => return,
        };
        if into.is_empty() {
            *into = text;
        }
    }
    let mut found = Structured::default();
    for item in &mail.page.data {
        let kind = item["@type"].to_string();
        if !ORDERS.iter().any(|name| kind.contains(name)) && !kind.contains("Reservation") {
            continue;
        }
        for key in [
            "orderNumber",
            "confirmationNumber",
            "reservationNumber",
            "reservationId",
        ] {
            put(&mut found.number, item.get(key));
        }
        for key in ["price", "totalPrice", "totalPaymentDue"] {
            put(&mut found.amount, item.get(key));
        }
        for key in ["priceCurrency", "currency"] {
            put(&mut found.currency, item.get(key));
            put(&mut found.currency, item["totalPaymentDue"].get(key));
        }
        for key in ["seller", "merchant", "broker", "provider"] {
            put(&mut found.seller, item.get(key));
        }
    }
    if has_order(mail) {
        let micro = |name: &str| mail.page.micro.get(name).map(|value| Value::from(value.as_str()));
        put(&mut found.number, micro("ordernumber").as_ref());
        put(&mut found.amount, micro("price").as_ref());
        put(&mut found.currency, micro("pricecurrency").as_ref());
    }
    static DIGITS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\d+\.\d$|\d[\d,.' ]*").unwrap());
    found.amount = DIGITS.find(&found.amount).map_or(String::new(), |digits| {
        let digits = digits.as_str().trim_end_matches([',', '.', '\'', ' ']);
        match digits.rsplit_once('.') {
            Some((_, cents)) if cents.len() == 1 => figure(&format!("{digits}0")),
            // A price of data is never written with groups of three behind a point.
            Some((whole, cents)) if cents.len() > 2 && !whole.contains(['.', ',']) => {
                format!("{:.2}", digits.parse::<f64>().unwrap_or(0.0))
            }
            _ => figure(digits),
        }
    });
    found.currency = found.currency.to_uppercase().chars().take(3).collect();
    found
}

fn has_order(mail: &Mail) -> bool {
    ORDERS.iter().any(|name| mail.page.types.contains(*name))
}

fn image_type(data: &[u8]) -> &'static str {
    if data.starts_with(b"\xff\xd8\xff") {
        "jpg"
    } else if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WEBP") {
        "webp"
    } else {
        ""
    }
}

/// By type, name or content: some senders call every file an octet stream.
fn is_pdf(item: &Attachment) -> bool {
    item.kind == "application/pdf" || item.name.to_lowercase().ends_with(".pdf") || item.data.starts_with(b"%PDF-")
}

/// A PDF and its text, read once for the rules and the excerpt.
pub type Text = Result<String, &'static str>;

pub fn read_files(mail: &Mail) -> Vec<Option<Text>> {
    mail.attachments
        .iter()
        .map(|item| is_pdf(item).then(|| pdf::text(&item.data)))
        .collect()
}

fn words(text: &str) -> HashSet<String> {
    WORDS
        .find_iter(text)
        .map(|found| found.as_str().to_lowercase())
        .collect()
}

/// Whether the sum is only what was paid before. An agreement names it at the start, and a rental receipt what was charged.
fn is_prepayment(text: &str, sum: Option<&Sum>) -> bool {
    sum.is_some()
        && text
            .lines()
            .filter(|line| EARLIER.is_match(line))
            .any(|line| money::money(line).as_ref() == sum)
}

/// Files that may be the receipt, why others cannot be used, and the text of the PDFs.
fn attached<'a>(
    mail: &Mail,
    files: &'a [Option<Text>],
    refund: bool,
) -> (Vec<Document>, Vec<&'static str>, Vec<&'a str>) {
    let (mut good, mut bad, mut texts) = (Vec::<Document>::new(), Vec::new(), Vec::new());
    for (item, file) in mail.attachments.iter().zip(files) {
        let receipt = PAPER.is_match(&item.name);
        let image = image_type(&item.data);
        if let Some(file) = file {
            if OTHER.is_match(&item.name) && !receipt {
                continue;
            }
            let text = match file {
                Ok(text) => text,
                Err(problem) => {
                    bad.push(*problem);
                    continue;
                }
            };
            let sum = total(text, refund);
            if !receipt && AGREEMENT.is_match(&mail.subject) && is_prepayment(text, sum.as_ref()) {
                continue;
            }
            let worth = 3.0 * f64::from(receipt)
                + 2.0 * f64::from(total(text, false).is_some())
                + f64::from(PAPER.is_match(text))
                + words(text).len() as f64 / 10.0;
            if !text.trim().is_empty() && worth < 1.0 {
                continue;
            }
            let sum = sum.unwrap_or_default();
            good.push(Document {
                part: item.part,
                kind: "pdf".into(),
                amount: sum.amount,
                currency: sum.currency,
                number: number(text),
                worth: worth + f64::from(item.name.to_lowercase().contains("receipt")),
            });
            texts.push(text.as_str());
        } else if (item.kind.starts_with("image/") || !image.is_empty()) && !item.inline {
            if !image.is_empty() && (receipt || item.data.len() > 40_000) {
                good.push(Document {
                    part: item.part,
                    kind: image.into(),
                    worth: f64::from(receipt),
                    ..Document::default()
                });
            } else if receipt || matches!(item.kind.as_str(), "image/heic" | "image/heif" | "image/tiff") {
                bad.push("the attached picture is in a format papers does not take");
            }
        } else if receipt && !item.inline {
            bad.push("the attachment is not a PDF or a picture");
        }
    }
    if good.iter().any(|one| one.kind == "pdf") {
        good.retain(|one| one.kind == "pdf");
    }
    good.sort_by(|a, b| b.worth.total_cmp(&a.worth));
    let mut kept: Vec<Document> = Vec::new();
    for one in good {
        if one.kind != "pdf" || !kept.iter().any(|k| k.amount == one.amount || one.amount.is_empty()) {
            kept.push(one);
        }
    }
    (kept, bad, texts)
}

/// Who wrote a message that somebody forwarded, from the headers in its text.
fn original(text: &str) -> Option<(String, String)> {
    static FROM: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?m)^[>*\s]*(?:From|Von|De)\s*:\*?\s*(.{3,200})$").unwrap());
    let (name, address) = crate::mail::header::address(FROM.captures(start(text, 20_000))?.get(1)?.as_str());
    address.contains('@').then_some((name, address))
}

pub fn judge(mail: &Mail, files: &[Option<Text>]) -> Verdict {
    let mut verdict = Verdict {
        vendor: if mail.sender.is_empty() {
            domain(&mail.address)
        } else {
            mail.sender.clone()
        },
        domain: domain(&mail.address),
        ..Verdict::default()
    };
    let mut wrote = |name: &str, address: &str| {
        verdict.domain = domain(&address.to_lowercase());
        verdict.vendor = if name.is_empty() {
            verdict.domain.clone()
        } else {
            name.to_owned()
        };
    };
    let text = start(mail.text(), 200_000);
    let subject = &mail.subject;
    if let Some((name, address)) = &mail.original {
        wrote(name, address);
    }
    if FORWARD.is_match(subject)
        && let Some((name, address)) = mail.enclosed.clone().or_else(|| original(text))
    {
        wrote(&name, &address);
        verdict.forwarded = true;
    }
    verdict.shipping = SHIPPING.is_match(subject) && !STRONG.is_match(subject);
    verdict.refund = REFUNDED.is_match(subject) || REFUNDING.is_match(start(text, 3000));
    let (files, bad, pdfs) = attached(mail, files, verdict.refund);
    let everything = std::iter::once(text).chain(pdfs).collect::<Vec<_>>().join("\n");

    if STRONG.is_match(subject) || REFUNDED.is_match(subject) {
        verdict.add(4, "subject says receipt");
    } else if MEDIUM.is_match(subject) {
        verdict.add(2, "subject mentions an order or payment");
    }
    if SELLER.is_match(&mail.address) {
        verdict.add(1, "billing address");
    }
    let count = words(&everything).len();
    if count > 0 {
        verdict.add(count.min(3) as i64, "receipt words");
    }
    let labelled = total(text, verdict.refund);
    let shown = labelled.clone().or_else(|| {
        files.iter().find(|one| !one.amount.is_empty()).map(|one| Sum {
            amount: one.amount.clone(),
            currency: one.currency.clone(),
        })
    });
    let data = structured(mail);
    if shown.is_some() {
        verdict.add(3, "labelled total");
    } else if money::money(&everything).is_some() {
        verdict.add(1, "amount");
    }
    if has_order(mail) {
        verdict.add(4, "order data");
    } else if mail.page.types.iter().any(|kind| kind.ends_with("Reservation")) {
        verdict.add(2, "booking data");
    }
    // A booking may have several credit notes, and each is a payment of its own.
    let own = if CREDIT.is_match(subject) {
        credit_number(subject)
    } else {
        String::new()
    };
    verdict.number = [own, data.number]
        .into_iter()
        .find(|number| !number.is_empty())
        .unwrap_or_else(|| number(&format!("{subject}\n{everything}")));
    if !verdict.number.is_empty() {
        verdict.add(1, "number");
    }
    if files.iter().any(|one| one.worth >= 3.0) {
        verdict.add(3, "receipt file");
    } else if !bad.is_empty() && mail.attachments.iter().any(|item| PAPER.is_match(&item.name)) {
        verdict.add(3, "receipt file that cannot be read");
    }
    let http = |to: &str| to.get(..4).is_some_and(|start| start.eq_ignore_ascii_case("http"));
    let mut link = mail
        .page
        .links
        .iter()
        .find(|(words, to)| VISIT.is_match(words) && http(to))
        .map(|(_, to)| to.clone());
    if link.is_none() && mail.html.is_empty() && VISIT.is_match(&mail.plain) {
        static ADDRESS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"https?://[^\s<>"]+"#).unwrap());
        link = ADDRESS.find(&mail.plain).map(|found| found.as_str().to_owned());
    }
    if link.is_some() {
        verdict.add(2, "link to a receipt");
    }

    let priced = data.amount.bytes().any(|byte| matches!(byte, b'1'..=b'9'));
    if REJECTED.is_match(subject) {
        verdict.add(-8, "subject is a notice");
    } else if BOOKED.is_match(subject) && !PREPAID.is_match(&everything) {
        verdict.add(-4, "booking to be paid later");
    } else if verdict.shipping {
        verdict.add(-3, "subject is about delivery");
    }
    if !verdict.refund && !REJECTED.is_match(subject) && FAILED.is_match(start(text, 1500)) {
        verdict.add(-4, "text says the payment failed");
    }
    if REPLY.is_match(subject) {
        verdict.add(-3, "a reply");
    }
    if mail.bulk && PROMO.is_match(&format!("{subject}\n{text}")) {
        let certain = shown.is_some() && !verdict.number.is_empty();
        verdict.add(if certain { -1 } else { -4 }, "advertising");
    }

    let sum = if priced {
        Some(Sum {
            amount: data.amount,
            currency: if data.currency.is_empty() {
                "USD".into()
            } else {
                data.currency
            },
        })
    } else {
        shown
    };
    if let Some(sum) = sum {
        (verdict.amount, verdict.currency) = (sum.amount, sum.currency);
    }
    if !data.seller.is_empty() {
        verdict.vendor = data.seller;
    }
    verdict.size = everything.chars().count();
    let mut several = orders(text);
    if let Some(own) = several
        .iter()
        .position(|(number, _)| number.eq_ignore_ascii_case(&verdict.number))
    {
        several.remove(own);
        verdict.also = several
            .into_iter()
            .map(|(number, sum)| Order {
                number,
                amount: sum.amount,
                currency: sum.currency,
            })
            .collect();
    }

    let detail = labelled.is_some() || priced;
    let message = || Document {
        part: -1,
        kind: if mail.html.is_empty() { "text" } else { "html" }.into(),
        ..Document::default()
    };
    if files.first().is_some_and(|one| one.kind == "pdf" || !detail) {
        verdict.documents = files;
    } else if !bad.is_empty() && files.is_empty() {
        verdict.problem = bad[0].into();
    } else if detail {
        verdict.documents = vec![message()];
    } else if let Some(link) = link {
        verdict.visit = link;
    } else if money::money(text).is_some() {
        verdict.documents = vec![message()];
    } else {
        verdict.problem = "no amount, file or link was found".into();
    }
    if verdict.amount.is_empty()
        && let Some(sum) = weak_total(text)
    {
        (verdict.amount, verdict.currency) = (sum.amount, sum.currency);
    }
    verdict
}
