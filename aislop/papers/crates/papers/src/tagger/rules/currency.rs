//! Which currency a paper means. "$", "kr" and "¥" are used in several countries. They mean the one at home, unless the
//! country or the language of the paper says something else.

use super::Paper;
use regex::Regex;
use std::{collections::BTreeSet, sync::LazyLock};

/// A sign or a word that means one currency only.
fn plain(sign: &str) -> Option<&'static str> {
    Some(match sign.trim_end_matches('.').to_uppercase().as_str() {
        "US$" | "USD" => "USD",
        "CA$" | "C$" | "CAD" => "CAD",
        "A$" | "AU$" | "AUD" => "AUD",
        "NZ$" | "NZD" => "NZD",
        "S$" | "SGD" => "SGD",
        "HK$" | "HKD" => "HKD",
        "NT$" | "新臺幣" | "新台幣" | "TWD" => "TWD",
        "€" | "EUR" => "EUR",
        "£" | "GBP" => "GBP",
        "CHF" | "FR" | "SFR" => "CHF",
        "円" | "JPY" => "JPY",
        "人民币" | "CNY" | "RMB" => "CNY",
        "₩" | "KRW" => "KRW",
        "SEK" => "SEK",
        "NOK" => "NOK",
        "DKK" => "DKK",
        "ISK" => "ISK",
        _ => return None,
    })
}

/// All that a sign can mean. Nothing for one that is not known.
fn meant(sign: &str) -> Vec<&'static str> {
    if let Some(one) = plain(sign) {
        return vec![one];
    }
    match sign.trim_end_matches('.').to_lowercase().as_str() {
        "$" => vec!["USD", "CAD", "AUD", "NZD", "SGD", "HKD", "TWD"],
        "kr" => vec!["SEK", "NOK", "DKK", "ISK"],
        "¥" => vec!["JPY", "CNY"],
        "元" => vec!["CNY", "TWD"],
        _ => vec![],
    }
}

/// What all of these signs can mean together. Nothing when none of them is known.
fn together(signs: &[String]) -> Option<Vec<&'static str>> {
    let known = signs.iter().map(|s| meant(s)).filter(|m| !m.is_empty());
    known.reduce(|all, one| all.into_iter().filter(|c| one.contains(c)).collect())
}

/// Whether these signs stand for more than one currency, such as "$" and "€".
pub(super) fn differ(signs: &[String]) -> bool {
    together(signs).is_some_and(|all| all.is_empty())
}

static WORDS: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:USD|CAD|AUD|NZD|SGD|HKD|TWD|EUR|GBP|CHF|JPY|CNY|RMB|KRW|SEK|NOK|DKK|ISK)\b|US\$|CA\$|AU\$|NZ\$|HK\$|NT\$|€|£|₩|円|人民币|新臺幣|新台幣")
        .expect("a valid pattern")
});

type Witnesses = Vec<(&'static str, Regex)>;

/// What says in which country a paper was written: an address, a tax, or the language.
static STRONG: LazyLock<Witnesses> = LazyLock::new(|| {
    [
        ("USD", r"\b(?:A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\.?,? \d{5}\b|Internal Revenue"),
        ("CAD", r"\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|\b[HPQ]ST\b"),
        ("AUD", r"\bABN\b"),
        ("SEK", r"\bSverige\b|\bSweden\b|(?i:\bbankgiro\b|\borg\.? ?nr\b)"),
        ("NOK", r"\bNorge\b|\bNorway\b|\bMVA\b"),
        ("DKK", r"\bDanmark\b|\bDenmark\b|\bCVR\b"),
        ("JPY", r"[\x{3040}-\x{30ff}]|〒"),
        ("CNY", r"[账费额单这应缴发购对户]"),
        ("TWD", r"[臺灣]|台北|民國"),
    ]
    .into_iter()
    .map(|(currency, pattern)| (currency, Regex::new(pattern).expect("a valid pattern")))
    .collect()
});

/// What says it when nothing stronger does. A country may only be mentioned, and Canadians write some days like Americans.
static WEAK: LazyLock<Witnesses> = LazyLock::new(|| {
    [
        (
            "USD",
            r"\bUSA\b|\bU\.S\.|(?i:\bsales tax\b)|\b[01]?\d/(?:1[3-9]|2\d|3[01])/(?:20)?\d\d|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d{1,2}, ?20\d\d",
        ),
        ("CAD", r"\bCanada\b"),
        ("AUD", r"\bAustralia\b"),
        ("NZD", r"\bNew Zealand\b"),
        ("SGD", r"\bSingapore\b"),
    ]
    .into_iter()
    .map(|(currency, pattern)| (currency, Regex::new(pattern).expect("a valid pattern")))
    .collect()
});

/// These have a tax of this name. The United States have none.
const WITH_GST: [&str; 4] = ["CAD", "AUD", "NZD", "SGD"];
static GST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\bGST\b").expect("a valid pattern"));

/// Nothing when the paper speaks for two countries, or when the sign is not used at home and nothing says where it is from.
pub(super) fn of(paper: &Paper, signs: &[String]) -> Option<String> {
    let one = |found: BTreeSet<&'static str>| {
        (found.len() == 1)
            .then(|| found.into_iter().next())
            .flatten()
            .map(str::to_owned)
    };
    let among = together(signs);
    if let Some(among) = among.as_ref().filter(|among| among.len() < 2) {
        return among.first().map(|&only| only.to_owned());
    }
    let fits = |currency: &str| among.as_ref().is_none_or(|among| among.contains(&currency));
    let dollars = paper.lines.iter().any(|l| {
        matches!(
            l.low.trim().trim_end_matches('.'),
            "all amounts are in us dollars"
                | "all charges are in us dollars"
                | "all charges and prices are in us dollars"
        )
    });
    let words = paper
        .lines
        .iter()
        .flat_map(|l| WORDS.find_iter(&l.text))
        .filter_map(|w| plain(w.as_str()))
        .chain(dollars.then_some("USD"));
    let words: BTreeSet<_> = words.filter(|c| fits(c)).collect();
    if !words.is_empty() {
        return one(words);
    }
    let gst = fits("CAD") && paper.lines.iter().any(|l| GST.is_match(&l.text));
    let fits = |currency: &str| fits(currency) && (!gst || WITH_GST.contains(&currency));
    let seen = [&*STRONG, &*WEAK].into_iter().find_map(|witnesses| {
        let lines = |form: &Regex| paper.lines.iter().filter(|l| form.is_match(&l.text)).count();
        let seen = witnesses
            .iter()
            .filter(|w| fits(w.0))
            .map(|(currency, form)| (lines(form), *currency));
        let mut seen: Vec<_> = seen.filter(|s| s.0 > 0).collect();
        seen.sort_by(|a, b| b.cmp(a));
        match seen[..] {
            [] => None,
            [(_, currency)] => Some(Some(currency.to_owned())),
            // One misread letter does not make a Japanese receipt Chinese. Else two countries are no answer.
            [(most, currency), (next, _), ..] => Some((most > 3 * next).then(|| currency.to_owned())),
        }
    });
    // The shop around the corner does not say in which country it is.
    seen.unwrap_or_else(|| Some(paper.home_currency.clone()).filter(|home| fits(home)))
}
