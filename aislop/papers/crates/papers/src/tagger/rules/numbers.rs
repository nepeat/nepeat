use super::{Field, Guess, LazyLock, Place, Regex, found};

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Label {
    Order,
    Invoice,
    Receipt,
    Transaction,
    Abbreviation,
}

fn plausible(value: &str, after: &str, label: &Label) -> bool {
    static OTHER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:\d{1,4}[-/]\d{1,2}[-/]\d{1,4}|(?:19|20)\d\d(?:[01]\d[0-3]\d)?|",
            r"(?:1-)?\d{3}-\d{3}-\d{4}|\d{2}-\d{7}|\d{3}-\d{2}-\d{4}|",
            r"(?:\d{4}-){3}\d{4})$",
        ))
        .unwrap()
    });
    static MORE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^(?:[.,;]?\s+[\d/#-]|[.,]\S|,?\s+(?:or|and)\s+[#a-z-]*\d|,\s+[a-z-]+\d)").unwrap()
    });
    static PHONE_OR_CARD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:1?\d{10}|\d{13,19})$").unwrap());
    value.bytes().any(|b| b.is_ascii_digit())
        && !OTHER.is_match(value)
        && !MORE.is_match(after)
        && (matches!(label, Label::Order | Label::Invoice) || !PHONE_OR_CARD.is_match(value))
}

pub(crate) fn printed_number(pages: &[page_reader::Page], suggestion: Option<&str>) -> Option<Guess> {
    static LABEL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)(?:\b(order|invoice|bill|receipt|transaction|trans|txn|inv|rcpt)\.?\s*",
            r"(?:(?:number|num|no|nr|id)\b\.?\s*[:#]?|[#№:]{1,2})",
            r"|(注文番号|订单号|訂單號|請求書番号|发票号码|發票號碼|領収書番号|レシート番号|收据编号|收據編號))",
            r"\s*[:：#]?\s*((?-i:[a-zA-Z0-9][a-zA-Z0-9/-]{1,38}[a-zA-Z0-9]))(?:$|[\s;|).,])",
        ))
        .unwrap()
    });
    static MISLEADING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)\b(?:original|prior|previous|old|other|example|sample|related|reference|return|purchase|",
            r"phone|store|terminal|member|account|card|visa|mastercard|amex|tax|vat)\s+$",
        ))
        .unwrap()
    });
    let mut best: Option<(Label, Guess)> = None;
    let mut ambiguous = false;
    for page in pages {
        for row in page.lines.chunk_by(|a, b| a.row == b.row) {
            let text = row.iter().map(|l| l.text.as_str()).collect::<Vec<_>>().join(" ");
            for label in LABEL.captures_iter(&text) {
                let from = label.get(0)?.start();
                let value = label.get(3)?;
                let kind = label.get(1).or(label.get(2))?.as_str().to_ascii_lowercase();
                let rank = match kind.as_str() {
                    "order" | "注文番号" | "订单号" | "訂單號" => Label::Order,
                    "invoice" | "bill" | "請求書番号" | "发票号码" | "發票號碼" => Label::Invoice,
                    "transaction" | "trans" | "txn" => Label::Transaction,
                    "inv" | "rcpt" => Label::Abbreviation,
                    _ => Label::Receipt,
                };
                if !plausible(value.as_str(), &text[value.end()..], &rank) || MISLEADING.is_match(&text[..from]) {
                    continue;
                }
                if let Some((prior, guess)) = &best
                    && *prior <= rank
                {
                    ambiguous |= *prior == rank && guess.value.as_deref() != Some(value.as_str());
                    continue;
                }
                let mut end = 0;
                let mut sure = 1.0_f32;
                let cell = row.iter().find(|line| {
                    end += line.text.len() + 1;
                    if end > from {
                        sure = sure.min(line.sure);
                    }
                    end > value.start()
                })?;
                let place = Place {
                    page: page.number,
                    quad: cell.quad,
                };
                let guess = found(Field::Number, value.as_str().into(), sure, Some(place));
                best = Some((rank, guess));
                ambiguous = false;
            }
        }
    }
    let (rank, guess) = best?;
    (!ambiguous && !guess.unsure() && (rank != Label::Abbreviation || guess.value.as_deref() == suggestion))
        .then_some(guess)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tagger::{answer, plain_page};
    use crate::wire::ToTag;

    fn paper(text: &str) -> ToTag {
        ToTag {
            pages: vec![plain_page(1, text)],
            total: 1,
            arrived: "2026-12-18".parse().unwrap(),
            home_currency: "USD".into(),
            again: false,
            images: vec![],
            known: vec![],
        }
    }

    #[test]
    fn numbers_follow_the_label_not_the_largest_string_of_digits() {
        for (text, expected) in [
            ("INVOICE\nInvoice #: EX-1001\nInvoice date: 2026-04-02", Some("EX-1001")),
            ("Order No. 00-24680-13579\nInvoice number 881", Some("00-24680-13579")),
            ("Order date: 04/02/2026\nInvoice 881", None),
            ("Invoice number: 2026-04-02", None),
            ("Invoice no: 881\nInvoice no: 882", None),
            ("Invoice no: 881\nYour invoice no. 881.", Some("881")),
            ("Order number: 113-4456 Placed on May 2", Some("113-4456")),
            ("Receipt # A123", Some("A123")),
            ("Invoice number: 4500123456", Some("4500123456")),
            ("Order ID: 200012345678901", Some("200012345678901")),
            ("Receipt # 5555550123", None),
            ("Transaction # 008284", Some("008284")),
            ("Transaction ID: 0033-aBc", Some("0033-aBc")),
            ("Store # 004   Terminal # 08   Trans # 003678", Some("003678")),
            ("Txn # 0057\nReceipt # R451", Some("R451")),
            ("Card transaction ID: 332112", None),
            ("Terminal transaction # 1004", None),
            ("Transaction ID: TR-123\nTransaction ID: TR-555", None),
            ("In order: nothing", None),
            ("Orders: 12345 a day", None),
            ("Order total: $12.50", None),
            ("Receipt: 12.50", None),
            ("Receipt: 222.50", None),
            ("Invoice no: 2026/04/02", None),
            ("Receipt # 555-555-0123", None),
            ("Receipt # 555 555 0123", None),
            ("Receipt # 0123, 0124", None),
            ("Receipt # AA-045 or AA-046", None),
            ("Order ID: X221, X222", None),
            ("Receipt # 0000 0000 0000 0000", None),
            ("Receipt # 0000-0000-0000-0000", None),
            ("Original invoice # OLD-101", None),
            (
                "Store # 579\nTerminal # 999\nPhone: 555-555-0188\nMember # 3456\nTax ID 999",
                None,
            ),
            (
                "Receipt\nStore # 123 Terminal # 221 Receipt ID: sE-0003\nVISA ***5555",
                Some("sE-0003"),
            ),
            ("Receipt # 222\nReceipt # 333\nOrder # 999", Some("999")),
            ("Order # 222\nOrder # 333\nInvoice # 999", None),
            ("Bill No. 002/045", Some("002/045")),
            ("レシート番号：AB-070", Some("AB-070")),
            ("发票号码：0077822", Some("0077822")),
            ("Rcpt No. 0002", None),
            ("", None),
        ] {
            assert_eq!(
                printed_number(&paper(text).pages, None)
                    .and_then(|g| g.value)
                    .as_deref(),
                expected,
                "{text}"
            );
        }
    }

    #[test]
    fn a_label_in_another_cell_needs_the_same_row_and_a_clear_reading() {
        let mut input = paper("Town Market\nReceipt #\n   007-Dd\nTotal $5.00");
        assert!(printed_number(&input.pages, None).is_none());
        input.pages[0].lines[2].row = 1;
        let tagged = answer(&input);
        assert!(tagged.is_kind("Receipt"));
        let number = tagged.guesses.iter().find(|g| g.field == Field::Number).unwrap();
        assert_eq!(number.value.as_deref(), Some("007-Dd"));
        assert_eq!(number.place.as_ref().unwrap().quad, input.pages[0].lines[2].quad);
        input.pages[0].lines[2].sure = 0.2;
        assert!(printed_number(&input.pages, None).is_none());
    }
}
