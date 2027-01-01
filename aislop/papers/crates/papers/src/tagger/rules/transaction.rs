use super::{Paper, currency, found, money};
use crate::wire::{Bill, Field, Guess, LineKind, money as format_money, scale};
use regex::Regex;
use std::sync::LazyLock;

#[derive(Clone, Copy, PartialEq)]
pub(in crate::tagger) enum Flow {
    Refund,
    Payment,
    Printed,
}

impl Flow {
    pub(in crate::tagger) fn total(self, amount: i64) -> i64 {
        match self {
            Self::Refund => -amount.abs(),
            Self::Payment => amount.abs(),
            Self::Printed => amount,
        }
    }

    pub(in crate::tagger) fn line(self, kind: LineKind, label: &str, amount: i64) -> i64 {
        match (self, kind) {
            (Self::Refund, LineKind::Discount) => amount.abs(),
            (Self::Refund, _) => {
                let label = label.to_ascii_lowercase();
                if ["restocking fee", "return shipping", "return fee", "return postage"]
                    .iter()
                    .any(|s| label.starts_with(s))
                {
                    amount.abs()
                } else {
                    -amount.abs()
                }
            }
            _ => amount,
        }
    }
}

pub(in crate::tagger) fn tender(label: &str, amount: i64) -> bool {
    static METHOD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:(?:paid (?:by|with)|payment by|redeemed) )?",
            r"(?:(?:e-?)?gift ?card(?: balance)?|gift certificate/card(?: amount)?|(?:store|stored|account|shop) credits?|(?:rewards? |loyalty )?points)",
            r"(?: (?:applied|redeemed|used|payment|tender|ending in [*\d]+|[*\d]+))?$",
        )).unwrap()
    });
    let label = label.trim().trim_end_matches(':').trim_end();
    METHOD.is_match(label) && (amount <= 0 || !matches!(label, "gift card" | "giftcard" | "egift card" | "e-gift card"))
}

pub(super) fn refund_total(label: &str) -> bool {
    matches!(
        label,
        "refund"
            | "refundamount"
            | "amountrefunded"
            | "refunded"
            | "totalrefunded"
            | "refundtotal"
            | "totalrefund"
            | "refundissued"
            | "refundtogiftcard"
            | "chargebackcredit"
    )
}

impl Paper {
    pub(in crate::tagger) fn flow(&self) -> Flow {
        static HEADING: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"^(?:subject:\s*)?(?:(?:your |partial )?refund(?:(?: receipt| confirmation| notice)(?:$|[: #–-]\s*#?\d| (?:for |[–-] )?(?:order|invoice|receipt)\b)| is on its way\b)",
                r"|we(?:'ve| have)? refunded your\b|return(?: receipt)?$|chargeback (?:credited|approved)\b",
                r"|notification of a completed refund\b|you have a refund from\b|move out refund$)",
                r"|^(?:your )?refund (?:has been )?(?:processed|issued)$",
                r"|^subject: (?:your |partial )?refund(?: issued| processed| on order| for order| of| from)\b",
            )).unwrap()
        });
        static LABEL: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"^(?:(?P<refund>refund(?:ed| amount| total| issued| to (?:gift card|visa|mastercard|card))?|amount refunded|total refund(?:ed)?|chargeback credit|you will be issued a refund of)",
                r"|(?P<purchase>amount (?:due|charged)|balance due)",
                r"|(?P<paid>payment amount|amount paid|you paid|money sent|amount sent|chargeback reversal))",
                r"\s*:?\s*(?:(?:[a-z]{3}\s*)?[-$£€¥\d]|$)",
            )).unwrap()
        });
        let (mut refund, mut purchase, mut paid, mut mentions_refund) = (false, false, false, false);
        let mut heading = false;
        for (i, l) in self.lines.iter().enumerate() {
            let text = l.low.trim();
            if matches!(text, "exchange" | "even exchange")
                || text.starts_with("exchange ") && !text.starts_with("exchange rate")
            {
                return Flow::Printed;
            }
            if i < 12 && l.page == 1 && !purchase && !paid && HEADING.is_match(text) {
                heading = true;
            }
            mentions_refund |= text.contains("refund") && !text.contains("refund policy");
            purchase |= matches!(text, "purchase receipt" | "sales receipt" | "invoice")
                || text.contains("total") && !text.contains("refund") && !text.contains("subtotal");
            if let Some(m) = LABEL.captures(text) {
                refund |= m.name("refund").is_some() && text.trim_end_matches(':') != "refund";
                purchase |= m.name("purchase").is_some();
                paid |= m.name("paid").is_some();
            }
        }
        if heading || refund && !purchase && !paid {
            Flow::Refund
        } else if paid && !refund && !mentions_refund {
            Flow::Payment
        } else {
            Flow::Printed
        }
    }

    fn tender_columns(&self) -> Option<Guess> {
        let mut totals = self
            .lines
            .iter()
            .enumerate()
            .filter(|(_, l)| l.low.trim().trim_end_matches(':') == "order total");
        let (end, total) = totals.next()?;
        if totals.next().is_some() || self.has("order total") != 1 {
            return None;
        }
        let mut start = end;
        while start > 0 && tender(&self.lines[start - 1].low, -1) {
            start -= 1;
        }
        if start == end
            || start < 2
            || self.lines[start - 2].low.trim_end_matches(':') != "total before tax"
            || !matches!(self.lines[start - 1].low.trim_end_matches(':'), "estimated tax" | "tax")
        {
            return None;
        }
        let count = end - start + 3;
        let prices = self.lines.get(end + 1..=end + count)?;
        let code = currency::of(self, &money::at_end(&prices[0].text)?.signs)?;
        let values = prices
            .iter()
            .map(|line| {
                let price = money::at_end(&line.text)?;
                if line.page != total.page
                    || price.cut
                    || price.bytes.start != 0
                    || price.signs.is_empty()
                    || currency::of(self, &price.signs)? != code
                {
                    return None;
                }
                money::minor_units(price.hundredths, scale(&code))
            })
            .collect::<Option<Vec<_>>>()?;
        let [base, tax, payments @ .., rest] = values.as_slice() else {
            return None;
        };
        if *base < 0 || *tax < 0 || *rest < 0 || payments.iter().any(|n| *n >= 0) {
            return None;
        }
        let full = base.checked_add(*tax)?;
        let net = payments.iter().try_fold(full, |sum, n| sum.checked_add(*n))?;
        (net == *rest).then(|| found(Field::Amount, format_money(&code, full), 0.5, None))
    }

    pub(in crate::tagger) fn full_price(&self, bill: Option<&Bill>) -> Option<Guess> {
        if let Some(price) = self.tender_columns() {
            return Some(price);
        }
        let bill = bill?;
        let code = bill.currency.as_deref()?;
        let mut paid = 0i64;
        for line in &self.lines {
            let Some(price) = money::at_end(&line.text) else {
                continue;
            };
            if tender(&line.low[..price.bytes.start], price.hundredths) {
                if price.cut || currency::of(self, &price.signs).as_deref() != Some(code) {
                    return None;
                }
                paid = paid.checked_add(money::minor_units(price.hundredths, scale(code))?.checked_abs()?)?;
            }
        }
        if paid == 0 {
            return None;
        }
        if bill.adds_up() {
            return money::of_bill(bill);
        }
        let remainder = bill.total.as_ref()?.amount;
        if remainder < 0 || bill.difference != Some(paid) {
            return None;
        }
        Some(found(
            Field::Amount,
            format_money(code, remainder.checked_add(paid)?),
            0.5,
            None,
        ))
    }
}
