use super::{Home, INVALID, Result, place};
use crate::wire::Place;
use axum::{
    Json,
    extract::{Query, State},
};
use chrono::{Datelike, NaiveDate};
use page_reader::{Line, Page};
use rust_stemmers::{Algorithm, Stemmer};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgPool, types::Json as DbJson};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
pub(super) struct Search {
    q: String,
}

pub(super) async fn search(State(home): State<Home>, Query(query): Query<Search>) -> Result<Json<Value>> {
    find(&home.pool, &home.name, &query.q, home.today().await?)
        .await
        .map(Json)
}

fn east_asian(word: &str) -> bool {
    word.chars()
        .any(|c| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{20000}'..='\u{323af}'))
}

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

#[derive(Default)]
struct When {
    year: Option<i32>,
    months: Vec<u32>,
    name: String,
}

impl When {
    fn parse(&mut self, word: &str, today: NaiveDate) -> bool {
        if let Some(i) = MONTHS.iter().position(|m| m.eq_ignore_ascii_case(word)) {
            self.months = vec![i as u32 + 1];
            self.name = MONTHS[i].into();
        } else if let Ok(year @ 1900..=2200) = word.parse() {
            self.year = Some(year);
        } else {
            let (name, months) = match word {
                "spring" => ("Spring", [3, 4, 5]),
                "summer" => ("Summer", [6, 7, 8]),
                "fall" | "autumn" => ("Autumn", [9, 10, 11]),
                "winter" => ("Winter", [12, 1, 2]),
                _ => return false,
            };
            self.name = name.into();
            self.months = months.into();
            self.year
                .get_or_insert(today.year() - i32::from(months[0] > today.month() && word != "winter"));
        }
        true
    }

    fn matches(&self, day: NaiveDate) -> bool {
        self.year.is_none_or(|y| day.year() == y) && (self.months.is_empty() || self.months.contains(&day.month()))
    }
}

fn interpret(q: &str, today: NaiveDate) -> (Vec<String>, When) {
    let mut when = When::default();
    let mut q = q.to_lowercase();
    for (phrase, offset) in [("last year", -1), ("next year", 1), ("this year", 0)] {
        if q.contains(phrase) {
            q = q.replace(phrase, " ");
            when.year = Some(today.year() + offset);
        }
    }
    let mut words = vec![];
    for word in q.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()) {
        if when.parse(word, today)
            || matches!(
                word,
                "a" | "an"
                    | "and"
                    | "are"
                    | "at"
                    | "about"
                    | "do"
                    | "does"
                    | "did"
                    | "for"
                    | "from"
                    | "how"
                    | "have"
                    | "has"
                    | "i"
                    | "in"
                    | "is"
                    | "it"
                    | "of"
                    | "on"
                    | "or"
                    | "s"
                    | "that"
                    | "the"
                    | "to"
                    | "was"
                    | "we"
                    | "what"
                    | "when"
                    | "where"
                    | "who"
                    | "with"
                    | "my"
                    | "me"
                    | "much"
                    | "some"
                    | "something"
                    | "thing"
                    | "paper"
                    | "which"
                    | "being"
                    | "up"
                    | "get"
                    | "by"
                    | "this"
                    | "there"
                    | "you"
                    | "be"
            )
        {
            continue;
        }
        if !words.iter().any(|w| w == word) {
            words.push(word.to_owned());
        }
    }
    (words, when)
}

fn related(word: &str) -> &'static [&'static str] {
    match word {
        "car" | "auto" => &["automobile", "vehicle", "motor"],
        "bill" => &["invoice", "balance", "due"],
        "paid" | "pay" => &["payment", "purchase", "receipt"],
        "receipt" => &["purchase", "sales", "invoice"],
        "warranty" => &["guarantee", "coverage"],
        "manual" => &["guide", "instructions", "handbook"],
        "home" => &["residential", "property", "house"],
        "rent" | "rental" => &["lease", "tenant"],
        "electricity" => &["electric", "power", "energy", "電気", "电费"],
        "heating" => &["heat", "furnace", "boiler"],
        "washing" => &["washer", "laundry"],
        "washer" => &["washing"],
        "couch" => &["sofa", "settee"],
        "glasses" => &["eyeglasses", "lenses", "spectacles", "eyewear"],
        "dentist" | "tooth" | "teeth" => &["dental", "dentistry"],
        "doctor" => &["medical", "clinic", "physician"],
        "cat" => &["feline", "pet"],
        "dog" => &["canine", "pet"],
        "vet" => &["veterinary", "animal"],
        "refused" | "rejected" => &["denied", "denial", "declined"],
        "job" => &["employment", "position"],
        "taxes" => &["tax", "refund", "irs"],
        "bank" => &["banking", "checking", "銀行", "银行"],
        "loan" => &["financing", "payoff"],
        "airline" => &["airways", "flight", "airlines"],
        "gym" => &["fitness", "athletic"],
        "book" => &["library"],
        "ticket" => &["citation", "violation"],
        "complain" => &["complaint", "complaints"],
        "doctor's" | "prescription" => &["rx"],
        "price" | "cost" => &["charge", "rate", "total"],
        "increase" => &["change", "adjustment"],
        "error" => &["fault", "failure"],
        "phone" => &["mobile", "cellular", "telephone"],
        "insurance" => &["insured", "policy", "premium"],
        "water" => &["sewer", "水道", "水费"],
        "rice" => &["炊飯", "米"],
        "japanese" => &["株式会社", "様", "ます"],
        "taiwanese" => &["台灣", "臺灣", "台北"],
        _ => &[],
    }
}

#[derive(Default)]
struct Match {
    weights: BTreeMap<usize, f64>,
    pages: BTreeMap<i32, HashSet<usize>>,
    fields: HashSet<usize>,
    day: Option<NaiveDate>,
    length: i32,
}

pub(super) async fn find(pool: &PgPool, home: &str, q: &str, today: NaiveDate) -> Result<Value> {
    if q.len() > 512 {
        return Err(INVALID);
    }
    let (words, when) = interpret(q, today);
    if words.len() > 24 {
        return Err(INVALID);
    }
    let mut understood = words.clone();
    let timed = when.year.is_some() || !when.months.is_empty();
    if timed {
        let year = when.year.map(|y| y.to_string()).unwrap_or_default();
        understood.push(format!("{} {year}", when.name).trim().to_owned());
    }
    let mut expanded = words.clone();
    let mut indices: Vec<_> = (0..words.len()).collect();
    for (i, word) in words.iter().enumerate() {
        for alt in related(word) {
            expanded.push((*alt).to_owned());
            indices.push(i);
        }
    }
    let asian: Vec<_> = expanded.iter().map(|w| east_asian(w)).collect();
    let rows: Vec<(i64, i32, i32, Option<String>, i32)> = sqlx::query_as(include_str!("search.sql"))
        .bind(&expanded)
        .bind(&asian)
        .bind(home)
        .fetch_all(pool)
        .await?;
    let mut matches = HashMap::<i64, Match>::new();
    let mut counts = vec![0.; words.len()];
    for (id, n, page, field, total) in rows {
        let m = matches.entry(id).or_default();
        m.length = total;
        let n = n as usize - 1;
        let index = indices[n];
        let weight = match field.as_deref() {
            Some("summary" | "text") => 1.25,
            Some("kind") => 1.55,
            Some("title" | "sender" | "model" | "maker") => 2.2,
            Some(_) => 1.5,
            None => 1.,
        } * if n < words.len() { 1.0 } else { 0.62 };
        if let Some(old) = m.weights.get_mut(&index) {
            *old = old.max(weight);
        } else {
            m.weights.insert(index, weight);
            counts[index] += 1.;
        }
        if page > 0 {
            m.pages.entry(page).or_default().insert(index);
        } else {
            m.fields.insert(index);
        }
    }
    if timed {
        let dates: Vec<(i64,String)> = sqlx::query_as(
            "SELECT f.filing_id, f.value FROM effective_fields f JOIN visible_papers p ON f.filing_id=p.id WHERE p.home=$1 AND f.field='date' AND f.value IS NOT NULL"
        ).bind(home).fetch_all(pool).await?;
        for (id, day) in dates {
            if let Ok(day) = day.parse()
                && (matches.contains_key(&id) || words.is_empty() && when.matches(day))
            {
                matches.entry(id).or_default().day = Some(day);
            }
        }
    }
    let size = matches.len() as f64;
    let rarity: Vec<_> = counts.iter().map(|n| 1. + ((size + 1.) / (n + 1.)).ln()).collect();
    let mut ranked = vec![];
    for (id, m) in matches {
        let date_ok = !timed || m.day.is_some_and(|d| when.matches(d));
        let missing: Vec<_> = words
            .iter()
            .enumerate()
            .filter(|(i, _)| !m.weights.contains_key(i))
            .map(|(_, w)| w.as_str())
            .collect();
        let off = if !date_ok {
            Some(m.day.map_or_else(|| "No date".into(), |d| format!("Dated {d}")))
        } else if !missing.is_empty() {
            Some(format!("Missing: {}", missing.join(", ")))
        } else {
            None
        };
        let length = 1. + 0.23 * f64::from(m.length.max(1)).ln();
        let score = m
            .weights
            .iter()
            .map(|(&i, w)| rarity[i] * w / if m.fields.contains(&i) { 1. } else { length })
            .sum::<f64>()
            * if timed && date_ok { 1.7 } else { 1. };
        ranked.push((score, id, off, m));
    }
    ranked.sort_unstable_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut found = vec![];
    let mut almost = vec![];
    let mut pages = vec![];
    let mut ids = vec![];
    for (_, id, off, m) in ranked {
        let mut hit = json!({"id":id.to_string(),"passages":[],"lines":[]});
        let target = if let Some(reason) = off {
            hit["off"] = json!(reason);
            if almost.len() >= 10 {
                continue;
            }
            &mut almost
        } else {
            if found.len() >= 100 {
                continue;
            }
            &mut found
        };
        if m.fields.len() < m.weights.len() {
            let mut best: Vec<_> = m
                .pages
                .into_iter()
                .map(|(page, terms)| {
                    let score = terms.difference(&m.fields).map(|&i| rarity[i]).sum::<f64>();
                    (page, score)
                })
                .filter(|(_, score)| *score > 0.)
                .collect();
            best.sort_by(|a, b| b.1.total_cmp(&a.1));
            for (number, _) in best.into_iter().take(3) {
                ids.push(id);
                pages.push(number);
            }
        }
        target.push(hit);
    }
    let layouts: Vec<(i64, i32, DbJson<Page>)> = sqlx::query_as(
        "SELECT m.id, m.page, p.layout FROM unnest($1::bigint[],$2::integer[]) WITH ORDINALITY AS m(id,page,n)
         JOIN visible_pages v ON v.id=m.id AND v.home=$3 AND v.number=m.page
         JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page ORDER BY m.n",
    )
    .bind(ids)
    .bind(pages)
    .bind(home)
    .fetch_all(pool)
    .await?;
    let stemmer = Stemmer::create(Algorithm::English);
    let stems: HashSet<_> = expanded.iter().map(|w| stemmer.stem(w).into_owned()).collect();
    let mut marks = words.clone();
    for (id, number, mut page) in layouts {
        page.number = number as u32;
        let id = id.to_string();
        let Some(hit) = found.iter_mut().chain(&mut almost).find(|h| h["id"] == id) else {
            continue;
        };
        if let Some(passage) = passage(&page, &stems, &stemmer, &mut marks) {
            hit["passages"].as_array_mut().unwrap().push(passage);
        }
    }
    Ok(json!({"understood":understood.join(", "), "words":marks,"found":found,"almost":almost}))
}

fn passage(page: &Page, stems: &HashSet<String>, stemmer: &Stemmer, marks: &mut Vec<String>) -> Option<Value> {
    let mut places = vec![];
    let mut text = vec![];
    for line in &page.lines {
        let mut matched = false;
        let lower = line.text.to_lowercase();
        let mut spans = vec![];
        for word in lower.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()) {
            if stems.contains(stemmer.stem(word).as_ref()) {
                spans.push(word);
            }
        }
        for word in stems.iter().filter(|w| east_asian(w)) {
            if lower.contains(word) {
                spans.push(word);
            }
        }
        spans.sort_unstable();
        spans.dedup();
        for word in spans {
            if !marks.iter().any(|m| m == word) {
                marks.push(word.to_owned());
            }
            for (at, _) in lower.match_indices(word) {
                let start = lower[..at].chars().count();
                places.push(location(page.number, line, start, start + word.chars().count()));
                matched = true;
                if places.len() >= 16 {
                    break;
                }
            }
        }
        if matched {
            text.push(line.text.as_str());
        }
        if places.len() >= 16 || text.len() >= 4 {
            break;
        }
    }
    (!places.is_empty()).then(
        || json!({"page":page.number,"text":text.join(" … ").chars().take(500).collect::<String>(),"places":places}),
    )
}

fn location(page: u32, line: &Line, start: usize, end: usize) -> Value {
    let mut quad = line.quad;
    if let (Some(&left), Some(&right)) = (line.edges.get(start), line.edges.get(end)) {
        for (a, b) in [(0, 1), (3, 2)] {
            for i in [0, 1] {
                let width = line.quad[b][i] - line.quad[a][i];
                quad[a][i] = line.quad[a][i] + left * width;
                quad[b][i] = line.quad[a][i] + right * width;
            }
        }
    }
    place(&Place { page, quad })
}
