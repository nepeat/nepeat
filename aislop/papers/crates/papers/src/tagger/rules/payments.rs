use super::{Paper, currency, found, money};
use crate::wire::{Field, Guess, Place, Tagged, ToTag, money as format_money, parse_money, scale};
use page_reader::Source;
use regex::Regex;
use std::sync::LazyLock;

pub(in crate::tagger) fn not_a_transfer(paper: &Paper) -> bool {
    static OTHER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:subject:\s*)?(?:(?:sales |payment |purchase )?receipt|(?:paid |tax )?invoice|",
            r"order (?:number|total|receipt)|subtotal|paid with|bill date|",
            r"(?:(?:current|new|total) )?(?:amount|balance|total) due|",
            r"statement (?:date|period)|billing period|cardholder agreement|(?:payment )?due date)\b|",
            r"^(?:subject:\s*)?(?:(?:monthly |credit |bank )*(?:account |card )?statement(?:$|:| for\b)|",
            r"(?:\w+ ){0,3}bill(?:$| for\b| of\b| \d))|",
            r"\bcharged\b.{0,40}\bto your (?:credit )?card\b|",
            r"\b(?:debit card payment|(?:your|for) (?:order|purchase|bill)|paid bill|bill paid|card purchase)\b",
        ))
        .unwrap()
    });
    paper.first_page().any(|l| OTHER.is_match(l.low.trim()))
        || paper.has("you paid") > 0 && (paper.has("paypal") > 0 || paper.has("venmo") > 0)
}

pub(in crate::tagger) fn incomplete(paper: &Paper) -> Option<Place> {
    static STOP: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"^(?:subject:\s*)?(?:returned|failed|reversed) (?:card )?(?:payment|transfer|wire)[.!:]?$|",
            r"^(?:was|has been) (?:returned|reversed|rejected|declined)\b|\b(?:returned|reversed) it\b|",
            r"\b(?:could not process|returned|rejected|reversed|declined) (?:the |your )(?:credit )?(?:card )?(?:payment|transfer|wire)\b|",
            r"^we (?:have )?received your (?:payment|transfer|wire) request\b|",
            r"^(?:subject:\s*)?(?:(?:your |the )?",
            r"(?:(?:credit|card|brokerage|bank|wire|incoming|outgoing|automatic|monthly|rent|insurance|premium|gas|electric|water|power|utility) )*",
            r"(?:payment|autopay|transfer|wire|deposit|withdrawal)\b(?:[^.!?;]|\.\d){0,80}?|status:\s*)",
            r"\b(?:scheduled|pending|failed|unsuccessful|returned|reversed|cancelled|canceled|rejected|declined|",
            r"not (?:received|completed|processed)|could not be processed|",
            r"will be (?:sent|made|processed))\b",
        ))
        .unwrap()
    });
    static CONDITIONAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:may [a-z]+|might|could be|if)\b").unwrap());
    static REQUEST: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:payment|transfer|wire) request (?:was )?received\b").unwrap());
    paper.first_page().find_map(|l| {
        let text = l.low.trim();
        let stopped = text
            .split(". ")
            .any(|sentence| STOP.is_match(sentence) && !CONDITIONAL.is_match(sentence));
        (stopped || REQUEST.is_match(text) && !text.contains("completed")).then(|| l.whole())
    })
}

pub(in crate::tagger) fn notice(paper: &Paper) -> Option<(&'static str, Place)> {
    static MOVED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"\b(?:payment|autopay|transfer|deposit|withdrawal|wire)(?: (?:has been|was|is))?[: ]+",
            r"(?:received|posted|completed|sent|credited|processed)\b|",
            r"\b(?:transfer|wire) request\b[^.!?;]{0,60}\bcompleted\b|",
            r"\b(?:we (?:have )?received your payment|we (?:sent|completed) your (?:wire|transfer))\b",
        ))
        .unwrap()
    });
    let has = |text: &str| paper.first_page().any(|l| l.low.contains(text));
    static PAYOFF: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"\b(?:card (?:bill )?(?:payment|autopay)|card balance|payment (?:to|toward) your (?:credit )?card)\b",
        )
        .unwrap()
    });
    static VENDOR: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:clinic|hospital|medical|patient|dental|health|services|payment plan|utilities|utility|power|electric|water|gas|rent|rentals|premium payment|insurance)\b").unwrap()
    });
    static FINANCE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:mortgages?|loans?|heloc|line of credit|auto finance|fedwire|wire)\b").unwrap()
    });
    static CONDITIONAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\b(?:(?:no|if|once|when) (?:your )?(?:\w+ ){0,2}payment|payment (?:is )?received after)\b")
            .unwrap()
    });
    static BANK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:bank|credit union|card services|financial services)\b").unwrap());
    let sender = paper
        .first_page()
        .take_while(|l| l.low.starts_with("subject:") || !MOVED.is_match(&l.low))
        .find(|l| l.low.starts_with("from:"))
        .or_else(|| paper.first_page().next())?;
    let bank = BANK.is_match(&sender.low);
    let vendor_sender =
        !bank && !MOVED.is_match(&sender.low) && VENDOR.is_match(&sender.low) && !FINANCE.is_match(&sender.low);
    let vendor = vendor_sender || has("payment plan") || has("rent payment") || has("premium payment");
    let card = (!vendor || bank)
        && (has("card account ending in")
            || bank && has("card ending in")
            || paper.first_page().any(|l| PAYOFF.is_match(&l.low)));
    let accounts = has("brokerage account")
        || has("brokerage transfer")
        || has("between your accounts")
        || has("your checking") && has("your savings");
    let wire = has("wire transfer") || has("incoming wire") || has("outgoing wire");
    if not_a_transfer(paper) {
        return None;
    }
    if let Some(place) = incomplete(paper) {
        return (card || accounts || wire || vendor).then_some(("Letter", place));
    }
    let mut hypothetical = None;
    let mut completed = false;
    let notice = paper.first_page().find_map(|l| {
        let moved = MOVED.find(&l.low)?;
        if CONDITIONAL
            .find_iter(&l.low)
            .any(|m| m.start() < moved.end() && m.end() > moved.start())
        {
            hypothetical = Some(("Letter", l.whole()));
            return None;
        }
        completed = true;
        let payment = moved.as_str().contains("payment") || moved.as_str().contains("autopay");
        let kind = if (payment && card) || (!payment && (accounts || wire)) {
            "Payment"
        } else if payment
            && (vendor || !has("card ending in") && (l.low.contains("automatic payment") || l.low.contains("autopay")))
            && !accounts
            && (vendor_sender || !paper.first_page().any(|l| FINANCE.is_match(&l.low)))
        {
            "Receipt"
        } else {
            return None;
        };
        Some((kind, l.place(moved.range())))
    });
    if completed || !vendor { notice } else { hypothetical }
}

pub(in crate::tagger) fn notice_date(paper: &Paper) -> Option<Guess> {
    let (date, sure, place) = super::dates::notice(paper)?;
    Some(found(Field::Date, date.to_string(), sure, Some(place)))
}

struct Charge<'a> {
    index: usize,
    label: &'a str,
    suffix: &'a str,
    code: String,
    minor: i64,
    place: Place,
}

impl Charge<'_> {
    fn value(&self) -> String {
        format_money(&self.code, self.minor)
    }

    fn amount(&self) -> Guess {
        found(Field::Amount, self.value(), 0.9, Some(self.place.clone()))
    }
}

fn charges(paper: &Paper) -> (Vec<Charge<'_>>, bool) {
    let mut charges = vec![];
    let mut complete = true;
    for (i, line) in paper.lines.iter().enumerate() {
        for price in money::all(&line.text) {
            if price.cut || price.signs.is_empty() {
                complete = false;
                continue;
            }
            let Some(code) = currency::of(paper, &price.signs) else {
                complete = false;
                continue;
            };
            let Some(minor) = money::minor_units(price.hundredths, scale(&code)) else {
                complete = false;
                continue;
            };
            let mut label = line.low[..price.bytes.start].trim();
            if label.is_empty() {
                label = paper.receipt_label(i, false).unwrap_or_default();
            }
            let suffix = line.low[price.bytes.end..].trim();
            let (label, minor) = if let Some(prefix) = label.strip_suffix('(')
                && suffix == ")"
                && minor > 0
            {
                (prefix.trim_end(), -minor)
            } else {
                (label, minor)
            };
            charges.push(Charge {
                index: i,
                label: label.trim_end_matches(':').trim_end(),
                suffix,
                code,
                minor,
                place: line.place(price.bytes),
            });
        }
    }
    (charges, complete)
}

fn unique<'a>(charges: &'a [Charge], label: &str) -> Option<&'a Charge<'a>> {
    let mut matching = charges.iter().filter(|c| c.label == label);
    matching.next().filter(|_| matching.next().is_none())
}

pub(in crate::tagger) fn transfer_amount(paper: &Paper) -> Option<Guess> {
    let (charges, complete) = charges(paper);
    let mut amounts = charges.iter().filter(|c| {
        matches!(
            c.label,
            "amount"
                | "payment amount"
                | "transfer amount"
                | "deposit amount"
                | "withdrawal amount"
                | "wire amount"
                | "amount transferred"
                | "amount received"
                | "amount sent"
                | "payment received"
        ) && c.suffix.is_empty()
    });
    let amount = amounts.next()?;
    let minor = amount.minor.checked_abs()?;
    if minor == 0 || amounts.any(|c| c.code != amount.code || c.minor.checked_abs() != Some(minor)) {
        return None;
    }
    Some(found(
        Field::Amount,
        format_money(&amount.code, minor),
        if complete { 0.9 } else { 0.5 },
        Some(amount.place.clone()),
    ))
}

fn orders(paper: &Paper, charges: &[Charge], amount: &mut Guess) -> bool {
    static DIVIDED: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\b(?:divided into (\d+) orders\b|order \d+ of (\d+)$)").unwrap());
    let count = paper.lines.iter().find_map(|l| {
        let groups = DIVIDED.captures(&l.low)?;
        groups.get(1).or_else(|| groups.get(2))?.as_str().parse::<usize>().ok()
    });
    let totals: Vec<_> = charges.iter().filter(|c| c.label == "order total").collect();
    let labels = paper
        .lines
        .iter()
        .filter(|l| {
            l.low.trim().strip_prefix("order total").is_some_and(|rest| {
                let rest = rest.trim_start_matches(':').trim();
                rest.is_empty() || money::all(rest).first().is_some_and(|p| p.bytes.start == 0)
            })
        })
        .count();
    if count.is_none_or(|n| n < 2)
        && (labels < 2 || totals.len() == labels && totals.windows(2).all(|pair| pair[0].value() == pair[1].value()))
    {
        return false;
    }
    let mut combined = charges.iter().filter(|c| {
        matches!(
            c.label,
            "grand total" | "combined total" | "amount due" | "total charged" | "invoice total"
        ) && c.suffix.is_empty()
            && c.minor > 0
    });
    if let Some(total) = combined.next() {
        if combined.next().is_none() && totals.len() >= 2 && amount.value.as_ref() == Some(&total.value()) {
            return false;
        }
        amount.sure = 0.5;
        return true;
    }
    if let Some(first) = totals.first()
        && count == Some(totals.len())
        && labels == totals.len()
        && totals
            .iter()
            .all(|c| c.code == first.code && c.minor > 0 && c.suffix.is_empty())
        && let Some(sum) = totals.iter().try_fold(0i64, |sum, c| sum.checked_add(c.minor))
    {
        *amount = found(Field::Amount, format_money(&first.code, sum), 0.5, None);
    } else {
        amount.sure = 0.5;
    }
    true
}

fn outgoing(paper: &Paper, code: &str, minor: i64) -> Option<Guess> {
    if minor >= 0 || paper.has("payment id:") != 1 || paper.has("subject:") != 1 {
        return None;
    }
    let subject = paper.first_page().find(|l| l.low.starts_with("subject: you paid "))?;
    let paid = money::at_end(&subject.text)?;
    let name = subject.low["subject: ".len()..paid.bytes.start].trim();
    let price = money::minor_units(paid.hundredths, scale(code))?;
    if name.contains("refund")
        || paid.cut
        || paid.signs.is_empty()
        || price.checked_neg() != Some(minor)
        || !paper.first_page().any(|l| l.low.trim() == name)
        || !paper.first_page().any(|l| {
            money::at_end(&l.text).is_some_and(|debit| {
                !debit.cut
                    && debit.bytes.start == 0
                    && debit.signs == paid.signs
                    && debit.hundredths.checked_neg() == Some(paid.hundredths)
            })
        })
    {
        return None;
    }
    let sure = if currency::of(paper, &paid.signs).as_deref() == Some(code) {
        0.9
    } else {
        0.5
    };
    Some(found(
        Field::Amount,
        format_money(code, price),
        sure,
        Some(subject.place(paid.bytes)),
    ))
}

fn payment<'a>(charges: &'a [Charge], code: &str) -> Option<&'a Charge<'a>> {
    let start = unique(charges, "starting balance")?;
    let end = unique(charges, "ending balance")?;
    let paid = unique(charges, "payment")?;
    let credit = unique(charges, "service credits")?;
    (charges.len() == 4
        && charges.iter().all(|c| c.code == code && c.minor >= 0)
        && paid.minor > 0
        && start.minor.checked_sub(credit.minor)?.checked_sub(paid.minor)? == end.minor)
        .then_some(paid)
}

fn paid_invoice(charges: &[Charge], value: &str) -> bool {
    let Some((code, total)) = parse_money(value) else {
        return false;
    };
    let Some(due) = unique(charges, "amount due") else {
        return false;
    };
    let mut paid = charges.iter().filter(|c| matches!(c.label, "paid" | "amount paid"));
    let Some(payment) = paid.next() else { return false };
    let totals = charges
        .iter()
        .filter(|c| matches!(c.label, "total" | "invoice total" | "grand total"))
        .collect::<Vec<_>>();
    total > 0
        && due.minor == 0
        && due.code == code
        && payment.minor == -total
        && payment.code == code
        && paid.next().is_none()
        && !totals.is_empty()
        && totals.iter().all(|c| c.value() == value && c.suffix.is_empty())
}

fn confirmed(paper: &Paper, charges: &[Charge], value: &str) -> bool {
    let exact = |label| unique(charges, label).is_some_and(|c| c.value() == value && c.suffix.is_empty());
    let heading = |text: &str| paper.first_page().any(|l| l.low.trim() == text);
    let subject = paper
        .first_page()
        .find_map(|l| l.low.strip_prefix("subject: "))
        .unwrap_or_default();
    if let [price] = charges
        && price.value() == value
    {
        let previous = price.index.checked_sub(1).map(|i| &paper.lines[i]);
        return price.label == "we charged" && price.suffix.starts_with("to your ")
            || price.suffix.is_empty()
                && (heading("successful payment") && heading("paid") && subject.contains("receipt")
                    || price.label == "amount"
                        && (subject.contains("payment received")
                            || subject.contains("card payment") && subject.ends_with(": completed"))
                    || subject.contains("successfully placed your order")
                        && previous.is_some_and(|l| l.page == price.place.page && l.low.trim() == "order total"));
    }
    if (subject.ends_with("has been recharged") || subject.ends_with("was recharged"))
        && paper.has("charged the payment method") == 1
    {
        let [charge, balance] = (match charges {
            [threshold, rest @ ..] if threshold.label.ends_with("fell below") => rest,
            _ => charges,
        }) else {
            return false;
        };
        return charge.value() == value
            && charge.suffix.starts_with("to bring the balance to")
            && balance.code == charge.code
            && balance.minor >= charge.minor
            && (balance.label.ends_with("to bring the balance to") || balance.label.is_empty());
    }
    let consistent = charges.iter().all(|c| c.minor == 0 || c.value() == value);
    if consistent
        && (exact("first payment amount") && exact("total due today")
            || exact("amount") && exact("tax deductible amount"))
    {
        return true;
    }
    if consistent
        && subject.contains("order receipt")
        && paper.has("payment method:") > 0
        && paper
            .first_page()
            .map(|l| l.low.as_str())
            .collect::<Vec<_>>()
            .join(" ")
            .contains("you've been charged")
        && let Some(total) = unique(charges, "total")
        && matches!(total.suffix, "/month" | "/year")
        && charges
            .iter()
            .filter(|c| c.value() == value && c.suffix == total.suffix)
            .count()
            == 2
    {
        return true;
    }
    paid_invoice(charges, value)
}

fn sender(paper: &Paper, tag: &mut Tagged) {
    let Some(guess) = tag.guesses.iter_mut().find(|g| g.field == Field::Sender && g.unsure()) else {
        return;
    };
    let Some(name) = guess.value.as_deref() else { return };
    let lower = name.to_ascii_lowercase();
    let Some(brand) = lower.split_whitespace().next().filter(|w| w.len() >= 4) else {
        return;
    };
    let from = paper
        .first_page()
        .filter_map(|l| l.low.strip_prefix("from: "))
        .any(|s| {
            s.rsplit_once('@')
                .is_some_and(|(_, domain)| domain.trim_end_matches('>').rsplit('.').nth(1) == Some(brand))
        });
    let body = paper
        .first_page()
        .find(|l| l.low.trim() == lower || l.low.starts_with('©') && l.low.ends_with(&lower));
    if from
        && let Some(line) = body
        && !paper.is_addressed_to(name, None)
    {
        guess.place = Some(line.whole());
        guess.sure = 0.9;
    }
}

pub(in crate::tagger) fn check(input: &ToTag, tag: &mut Tagged) {
    if tag.paystub.is_some()
        || input
            .pages
            .iter()
            .any(|p| !p.lines.is_empty() && !matches!(p.source, Source::Text))
    {
        return;
    }
    let receipt = tag.is_kind("Receipt");
    let letter = tag.is_kind("Letter");
    let bill = tag.is_kind("Bill");
    let transfer = tag.is_kind("Payment");
    if !receipt && !letter && !tag.is_kind("Statement") && !bill && !transfer {
        return;
    }
    let paper = Paper::new(input);
    if receipt || transfer {
        sender(&paper, tag);
    }
    if transfer {
        return;
    }
    let Some(amount) = tag.guesses.iter_mut().find(|g| g.field == Field::Amount) else {
        return;
    };
    let (charges, complete) = charges(&paper);
    if orders(&paper, &charges, amount) {
        if let Some(bill) = &mut tag.bill {
            bill.sure = false;
        }
        return;
    }
    let subject = paper.first_page().find_map(|l| l.low.strip_prefix("subject: "));
    if letter
        && subject.is_some_and(|s| s.contains("order update"))
        && paper.has("your order is being shipped") > 0
        && paper.has("order number:") == 1
        && let Some(number) = super::printed_number(&input.pages, None)
        && let Some(total) = unique(&charges, "total")
        && total.suffix.is_empty()
        && total.minor > 0
    {
        if amount.value.as_ref().is_some_and(|v| *v != total.value()) {
            amount.sure = 0.5;
            return;
        }
        *amount = total.amount();
        if let Some(kind) = tag.guesses.iter_mut().find(|g| g.field == Field::Kind) {
            *kind = found(Field::Kind, "Receipt".into(), 0.9, number.place.clone());
        }
        if let Some(date) = tag
            .guesses
            .iter_mut()
            .find(|g| g.field == Field::Date && g.value.is_none())
        {
            *date = super::absent(Field::Date, true);
        }
        tag.guesses.push(number);
        return;
    }
    let Some(value) = amount.value.as_deref() else { return };
    let Some((code, minor)) = parse_money(value) else {
        return;
    };
    if bill
        && unique(&charges, "ending balance").is_some_and(|c| c.value() == value)
        && charges.iter().any(|c| c.label == "payment" && c.minor != minor)
    {
        if complete && let Some(paid) = payment(&charges, code) {
            *amount = paid.amount();
            tag.bill = None;
        } else {
            amount.sure = 0.5;
        }
        return;
    }
    if receipt && let Some(paid) = outgoing(&paper, code, minor) {
        *amount = paid;
        return;
    }
    if amount.unsure()
        && complete
        && minor > 0
        && tag
            .bill
            .as_ref()
            .is_some_and(|b| b.adds_up() && b.told().as_deref() == Some(value))
        && confirmed(&paper, &charges, value)
    {
        amount.sure = 0.9;
    }
}
