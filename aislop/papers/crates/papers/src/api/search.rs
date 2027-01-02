use super::{Home, INVALID, Result, bills, catalog, place};
use crate::date::{Date, Precision};
use crate::wire::{Hints, Place, Question, money};
use axum::{Json, extract::State};
use chrono::{Datelike, NaiveDate};
use page_reader::{Line, Page};
use rust_stemmers::{Algorithm, Stemmer};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::types::Json as DbJson;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;
use tokio::time::Instant;

mod refine;

async fn search_transaction(home: &Home) -> sqlx::Result<sqlx::Transaction<'static, sqlx::Postgres>> {
    let mut tx = home.pool.begin().await?;
    sqlx::query("SET LOCAL jit = off").execute(&mut *tx).await?;
    Ok(tx)
}

#[derive(Clone)]
pub(super) struct Tagger {
    http: reqwest::Client,
    url: String,
    /// Until when nobody tries, because it could not be reached.
    lost: Arc<Mutex<Option<Instant>>>,
}

impl Tagger {
    pub(super) fn new(base: &str) -> anyhow::Result<Self> {
        Ok(Self {
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_millis(300))
                .build()?,
            url: base.trim_end_matches('/').to_owned(),
            lost: Arc::default(),
        })
    }

    pub(super) fn reread(&self) -> reqwest::RequestBuilder {
        self.http
            .post(format!("{}/reread", self.url))
            .timeout(Duration::from_secs(200))
    }

    fn lost(&self) -> std::sync::MutexGuard<'_, Option<Instant>> {
        self.lost.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn better(&self, home: &Home, question: Question) -> Option<Value> {
        if self.lost().is_some_and(|until| Instant::now() < until) {
            return None;
        }
        let mut tx = search_transaction(home).await.ok()?;
        let exact: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM visible_papers p JOIN effective_fields f ON f.filing_id=p.id
             WHERE p.home=$1 AND CASE WHEN f.field IN ('sender','maker','model','tracking','recipient','event','number')
             THEN strpos(' ' || lower(f.value COLLATE pg_c_utf8) || ' ', ' ' || lower($2::text COLLATE pg_c_utf8) || ' ') > 0
             ELSE f.field='title' AND lower(f.value COLLATE pg_c_utf8) = lower($2::text COLLATE pg_c_utf8) END)",
        )
        .bind(&home.name)
        .bind(&question.query)
        .fetch_one(&mut *tx)
        .await
        .ok()?;
        tx.commit().await.ok()?;
        if exact {
            return None;
        }
        let Ok(response) = self
            .http
            .post(format!("{}/search", self.url))
            .json(&question)
            .send()
            .await
        else {
            *self.lost() = Some(Instant::now() + Duration::from_secs(60));
            return None;
        };
        let response = response.error_for_status().ok()?;
        let hints = response.json::<Option<Hints>>().await.ok()??;
        let (_, when) = interpret(&question.query, question.today);
        ranked(home, hints.words.clone(), &when, Some(&hints), false).await.ok()
    }
}

#[derive(Deserialize)]
pub(super) struct Search {
    pub(super) q: String,
}

/// The words are in the body, because proxies write addresses into their logs.
pub(super) async fn search(State(home): State<Home>, Json(query): Json<Search>) -> Result<Json<Value>> {
    let today = home.today().await?;
    let question = Question {
        home: home.name.clone(),
        query: query.q.split_whitespace().collect::<Vec<_>>().join(" "),
        today,
    };
    let more = async {
        let tagger = home.tagger.as_ref().filter(|_| question.worth_asking())?;
        let better = tagger.better(&home, question);
        tokio::time::timeout(Duration::from_secs(1), better).await.ok()?
    };
    let plain = find(&home, &query.q, today);
    let (local, more) = tokio::try_join!(plain, async { Ok(more.await) })?;
    Ok(Json(match more {
        Some(more) => refine::combine(local, more),
        None => local,
    }))
}

fn east_asian(word: &str) -> bool {
    word.chars()
        .any(|c| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{9fff}' | '\u{20000}'..='\u{323af}'))
}

/// Japanese has no spaces, so the small words between two others are where a phrase is cut: 電気料金の請求書.
fn phrases(word: &str) -> Vec<&str> {
    let letters: Vec<(usize, char)> = word.char_indices().collect();
    let hiragana = |letter: char| matches!(letter, '\u{3040}'..='\u{309f}');
    let mut parts = vec![];
    let mut from = 0;
    for three in letters.windows(3) {
        let (at, letter) = three[1];
        if "のをにはがでとへもや".contains(letter) && !hiragana(three[0].1) && !hiragana(three[2].1) {
            parts.push(&word[from..at]);
            from = at + letter.len_utf8();
        }
    }
    parts.push(&word[from..]);
    parts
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
    /// The year is that of January, and December belongs to the year before.
    winter: bool,
    months: Vec<u32>,
    name: String,
}

impl When {
    fn parse(&mut self, word: &str, today: NaiveDate) -> bool {
        if let Some(i) = MONTHS.iter().position(|m| m.eq_ignore_ascii_case(word)) {
            self.months = vec![i as u32 + 1];
            self.name = MONTHS[i].into();
        } else if let Some(year) = word.parse().ok().filter(|year| (1900..=today.year()).contains(year)) {
            self.year = Some(year);
            self.winter = false;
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
            if self.year.is_none() {
                self.winter = word == "winter" && today.month() < 12;
                self.year = Some(today.year() - i32::from(months[0] > today.month() && word != "winter"));
            }
        }
        true
    }

    fn matches(&self, date: impl Into<Date>) -> bool {
        let date = date.into();
        if date.precision == Precision::Year && !self.months.is_empty() {
            return false;
        }
        let day = date.first;
        let year = day.year() + i32::from(self.winter && day.month() == 12);
        self.year.is_none_or(|y| year == y) && (self.months.is_empty() || self.months.contains(&day.month()))
    }
}

fn interpret(q: &str, today: NaiveDate) -> (Vec<String>, When) {
    let mut when = When::default();
    let mut q = q.to_lowercase();
    for (phrase, offset) in [("last year", -1), ("this year", 0)] {
        if q.contains(phrase) {
            q = q.replace(phrase, " ");
            when.year = Some(today.year() + offset);
        }
    }
    // No paper has a day that is still to come, but it can speak of that year.
    q = q.replace("next year", &format!("{}", today.year() + 1));
    let mut words = vec![];
    let typed = q.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty());
    for word in typed.flat_map(phrases) {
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
        "payment" | "payments" => &["transfer", "payoff"],
        "transfer" | "transfers" | "wire" => &["payment"],
        "receipt" => &["purchase", "sales", "invoice"],
        "postcard" | "postcards" => &["postcard", "postkarte", "hagaki"],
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
        "prescription" => &["rx"],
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
    exact_last: bool,
    weights: BTreeMap<usize, f64>,
    pages: BTreeMap<i32, HashSet<usize>>,
    fields: HashSet<usize>,
    description: bool,
    lines: Vec<Value>,
    day: Option<Date>,
    /// What the day is when it is not the date of the paper.
    came: Option<&'static str>,
    length: i32,
}

impl Match {
    fn include(&mut self, index: usize, weight: f64, counts: &mut [f64]) {
        if let Some(old) = self.weights.get_mut(&index) {
            *old = old.max(weight);
        } else {
            self.weights.insert(index, weight);
            counts[index] += 1.;
        }
    }
}

#[derive(sqlx::FromRow)]
struct Purchase {
    filing_id: i64,
    name: String,
    amount: i64,
    printed_currency: Option<String>,
    currency: String,
    value: Option<String>,
    terms: Vec<i32>,
}

pub(super) async fn find(home: &Home, q: &str, today: NaiveDate) -> Result<Value> {
    if q.len() > 512 {
        return Err(INVALID);
    }
    let (mut words, mut when) = interpret(q, today);
    if (when.year.is_some() || !when.months.is_empty()) && q.contains(|c: char| c.is_ascii_digit()) {
        let number: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT FROM visible_papers v JOIN effective_fields f ON f.filing_id=v.id
             WHERE v.home=$1 AND f.field='number' AND lower(f.value)=lower($2))",
        )
        .bind(&home.name)
        .bind(q.trim().trim_start_matches('#'))
        .fetch_one(&home.pool)
        .await?;
        if number {
            when = When::default();
            words = q
                .split(|c: char| !c.is_alphanumeric())
                .filter(|s| !s.is_empty())
                .map(str::to_lowercase)
                .collect();
        }
    }
    // PostgreSQL leaves out more words than the ones above, such as "our". No paper has them, so none may miss them.
    let words: Vec<String> = sqlx::query_scalar(
        "SELECT word FROM unnest($1::text[]) WITH ORDINALITY AS w(word,n)
         WHERE numnode(plainto_tsquery('english',word))>0 ORDER BY n",
    )
    .bind(words)
    .fetch_all(&home.pool)
    .await?;
    if words.len() > 24 {
        return Err(INVALID);
    }
    let prefix = words.last().is_some_and(|last| {
        q.trim()
            .rsplit(|c: char| !c.is_alphanumeric())
            .next()
            .is_some_and(|s| s.to_lowercase() == *last)
            && !east_asian(last)
    });
    let result = ranked(home, words.clone(), &when, None, prefix).await?;
    if let [word] = words.as_slice()
        && result["found"].as_array().is_some_and(Vec::is_empty)
        && result["almost"].as_array().is_some_and(Vec::is_empty)
        && (6..=20).contains(&word.len())
        && word.bytes().all(|b| b.is_ascii_lowercase())
    {
        let mut tx = search_transaction(home).await?;
        let candidates: Vec<String> = sqlx::query_scalar(include_str!("search/spelling.sql"))
            .bind(word)
            .bind(&home.name)
            .fetch_all(&mut *tx)
            .await?;
        tx.commit().await?;
        if candidates.len() == 1 {
            let corrected = ranked(home, candidates, &when, None, false).await?;
            if corrected["found"].as_array().is_some_and(|a| !a.is_empty()) {
                return Ok(corrected);
            }
        }
    }
    Ok(result)
}

async fn ranked(home: &Home, words: Vec<String>, when: &When, hints: Option<&Hints>, prefix: bool) -> Result<Value> {
    let pool = &home.pool;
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
    let beginning = if prefix {
        expanded.push(words.last().unwrap().clone());
        indices.push(words.len() - 1);
        expanded.len() as i64
    } else {
        0
    };
    let asian: Vec<_> = expanded.iter().map(|w| east_asian(w)).collect();
    let links = super::versions::links(&mut *pool.acquire().await?, &home.name).await?;
    let preferred: HashMap<_, _> = links.iter().map(|(&d, &s)| (s, d)).collect();
    let mut tx = search_transaction(home).await?;
    let rows: Vec<(i64, i32, i32, Option<String>, i32)> = sqlx::query_as(include_str!("search.sql"))
        .bind(&expanded)
        .bind(&asian)
        .bind(&home.name)
        .bind(timed)
        .bind(beginning)
        .fetch_all(&mut *tx)
        .await?;
    let mut matches = HashMap::<i64, Match>::new();
    let mut counts = vec![0.; words.len()];
    let mut dates = HashMap::new();
    for (source, n, page, field, total) in rows {
        let id = links.get(&source).copied().unwrap_or(source);
        if id != source && field.as_deref() == Some("description") {
            continue;
        }
        if n == 0 {
            if source == id {
                dates.insert(id, field.and_then(|v| v.parse::<Date>().ok()));
            }
            continue;
        }
        let m = matches.entry(id).or_default();
        m.length = total;
        let n = n as usize - 1;
        let index = indices[n];
        m.exact_last |= n + 1 == words.len();
        m.description |= field.as_deref() == Some("description");
        let weight = match field.as_deref() {
            Some("summary" | "text") => 1.25,
            Some("kind") => 1.55,
            Some("title" | "sender" | "recipient" | "tracking" | "event" | "model" | "maker" | "number") => 2.2,
            Some(_) => 1.5,
            None => 1.,
        } * if n < words.len() { 1.0 } else { 0.62 };
        m.include(index, weight, &mut counts);
        if page > 0 && !preferred.contains_key(&source) {
            m.pages.entry(page).or_default().insert(index);
        } else {
            m.fields.insert(index);
        }
    }
    if !words.is_empty() {
        let purchases: Vec<Purchase> = sqlx::query_as(
            "WITH terms AS MATERIALIZED (
                SELECT n::int AS term,word,$2[n] AS asian,
                    CASE WHEN n=$4 THEN to_tsquery('simple',left(word,2) || ':*') ELSE plainto_tsquery('english',word) END AS query
                FROM unnest($1::text[]) WITH ORDINALITY AS w(word,n)
             ), candidates AS MATERIALIZED (
                SELECT b.line_id FROM terms t JOIN bill_lines b
                    ON searchable_words(b.name || ' ' || coalesce(b.quantity,'')) @@ t.query WHERE NOT asian
                UNION SELECT b.line_id FROM terms t JOIN bill_lines b ON holds(b.name,t.word) WHERE asian
                UNION SELECT line_id FROM line_corrections WHERE home=$3
             )
             SELECT l.filing_id,l.name,l.amount,l.printed_currency,l.currency,l.value,matched.terms
             FROM visible_bill_lines l CROSS JOIN LATERAL (
                SELECT array_agg(term) AS terms FROM terms WHERE CASE WHEN asian THEN holds(l.name,word)
                    WHEN term=$4 THEN lower(concat_ws(' ',l.name,l.quantity,l.value,substr(l.value,4)) COLLATE pg_c_utf8)
                        ~ ('(^|[^[:alnum:]])' || word)
                    ELSE searchable_words(concat_ws(' ',l.name,l.quantity,l.value,substr(l.value,4))) @@ query END
             ) matched
             WHERE l.home=$3 AND l.line_id IN (SELECT line_id FROM candidates)
                AND (NOT l.corrected OR l.value IS NOT NULL) AND matched.terms IS NOT NULL
             ORDER BY l.filing_id,l.page,l.number,l.line_id",
        )
        .bind(&expanded)
        .bind(&asian)
        .bind(&home.name)
        .bind(beginning)
        .fetch_all(&mut *tx)
        .await?;
        for row in purchases {
            let raw = row
                .value
                .unwrap_or_else(|| money(row.printed_currency.as_deref().unwrap_or(&row.currency), row.amount));
            let Some(amount) = bills::in_currency(&row.currency, &raw) else {
                continue;
            };
            let id = links.get(&row.filing_id).copied().unwrap_or(row.filing_id);
            let m = matches.entry(id).or_default();
            for term in row.terms {
                let n = term as usize - 1;
                let index = indices[n];
                m.exact_last |= n + 1 == words.len();
                let weight = if n < words.len() { 1.5 } else { 0.93 };
                m.include(index, weight, &mut counts);
            }
            if id == row.filing_id {
                m.lines.push(json!({"name":row.name,"amount":amount}));
            }
        }
    }
    tx.commit().await?;
    let came = if timed || hints.is_some_and(Hints::timed) {
        catalog::came(&mut *pool.acquire().await?, home, None).await?
    } else {
        HashMap::new()
    };
    if timed {
        if !preferred.is_empty() {
            let ids: Vec<_> = preferred.keys().copied().collect();
            for card in catalog::cards(home, &ids, false).await? {
                if let Some(id) = card["id"].as_str().and_then(|id| id.parse().ok()) {
                    dates.insert(id, card["date"].as_str().and_then(|d| d.parse().ok()));
                }
            }
        }
        if words.is_empty() {
            for id in dates.keys() {
                matches.entry(*id).or_default();
            }
        }
        for (id, m) in &mut matches {
            let date = dates.get(id).copied().flatten();
            let came = came.get(id).filter(|_| date.is_none());
            m.came = came.map(|came| came.how());
            m.day = date.or_else(|| came.map(|came| came.day().into()));
        }
        if words.is_empty() {
            matches.retain(|_, m| m.day.is_some_and(|day| when.matches(day)));
        }
    }
    let boosts = if let Some(hints) = hints {
        hints.boosts(home, &matches, &came).await?
    } else {
        HashMap::new()
    };
    let size = matches.len() as f64;
    let rarity: Vec<_> = counts
        .iter()
        .enumerate()
        .map(|(i, n)| {
            if hints.is_some() {
                (1. + size / (0.5 + n)).ln() / (1. + 0.12 * i as f64)
            } else {
                1. + ((size + 1.) / (n + 1.)).ln()
            }
        })
        .collect();
    let mut ranked = vec![];
    for (id, m) in matches {
        let date_ok = !timed || m.day.is_some_and(|d| when.matches(d));
        let missing: Vec<_> = words
            .iter()
            .enumerate()
            .filter(|(i, _)| !m.weights.contains_key(i))
            .map(|(_, w)| w.as_str())
            .collect();
        let off = if hints.is_some() {
            None
        } else if !date_ok {
            let how = m.came.unwrap_or("Dated");
            Some(
                m.day
                    .map_or_else(|| "No date".into(), |d| format!("{how} {}", d.label())),
            )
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
            * if timed && date_ok { 1.7 } else { 1. }
            * boosts.get(&id).copied().unwrap_or(1.);
        ranked.push((score, id, off, m));
    }
    // Only a time was asked for when all are equal. Then the newest comes first.
    ranked.sort_unstable_by(|a, b| {
        (prefix && b.3.exact_last)
            .cmp(&(prefix && a.3.exact_last))
            .then(b.0.total_cmp(&a.0))
            .then(b.3.day.cmp(&a.3.day))
            .then(b.1.cmp(&a.1))
    });
    let mut found = vec![];
    let mut almost = vec![];
    let mut rest = vec![];
    let mut pages = vec![];
    let mut ids = vec![];
    let mut marks = words.clone();
    let start = words.last().filter(|_| prefix).map(String::as_str);
    for (_, id, off, m) in ranked {
        let mut hit = json!({"id":id.to_string(),"passages":[],"lines":m.lines});
        if m.description {
            hit["inDescription"] = json!(true);
        }
        let target = if let Some(reason) = off {
            hit["off"] = json!(reason);
            if almost.len() >= 10 {
                continue;
            }
            &mut almost
        } else {
            let limit = if hints.is_some() { 10 } else { 100 };
            if found.len() >= limit {
                rest.push(id.to_string());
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
                ids.push(preferred.get(&id).copied().unwrap_or(id));
                pages.push(number);
            }
        }
        if let Some(start) = start {
            for line in &m.lines {
                let name = line["name"].as_str().unwrap_or_default().to_lowercase();
                for word in name
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|w| w.starts_with(start))
                {
                    if !marks.iter().any(|m| m == word) {
                        marks.push(word.to_owned());
                    }
                }
            }
        }
        target.push(hit);
    }
    let layouts: Vec<(i64, i32, DbJson<Page>, Option<String>)> = if ids.is_empty() {
        vec![]
    } else {
        sqlx::query_as(
            "SELECT m.id, m.page, p.layout, r.text FROM unnest($1::bigint[],$2::integer[]) WITH ORDINALITY AS m(id,page,n)
             JOIN visible_pages v ON v.id=m.id AND v.home=$3 AND v.number=m.page
             LEFT JOIN reread_text r ON r.filing_id=v.id AND r.number=v.number
             JOIN pages p ON p.reading_id=v.reading AND p.number=v.source_page ORDER BY m.n",
        )
        .bind(ids)
        .bind(pages)
        .bind(&home.name)
        .fetch_all(pool)
        .await?
    };
    let stemmer = Stemmer::create(Algorithm::English);
    let stems: HashSet<_> = expanded.iter().map(|w| stemmer.stem(w).into_owned()).collect();
    for (id, number, mut page, repair) in layouts {
        page.number = number as u32;
        let id = links.get(&id).unwrap_or(&id).to_string();
        let Some(hit) = found.iter_mut().chain(&mut almost).find(|h| h["id"] == id) else {
            continue;
        };
        if let Some(passage) = passage(&page, repair.as_deref(), &stems, &stemmer, &mut marks, start) {
            hit["passages"].as_array_mut().unwrap().push(passage);
        }
    }
    let mut results = json!({"understood":understood.join(", "), "words":marks,"found":found,"almost":almost});
    if !rest.is_empty() {
        results["rest"] = json!(rest);
    }
    Ok(results)
}

fn passage(
    page: &Page,
    repair: Option<&str>,
    stems: &HashSet<String>,
    stemmer: &Stemmer,
    marks: &mut Vec<String>,
    prefix: Option<&str>,
) -> Option<Value> {
    let mut places = vec![];
    let mut text = vec![];
    let lines = page.lines.iter().map(|l| (l.text.as_str(), Some(l)));
    let extra = repair.unwrap_or_default().lines().map(|s| (s, None));
    for (row, line) in lines.chain(extra) {
        let mut matched = false;
        let lower = row.to_lowercase();
        let mut spans = vec![];
        for word in lower.split(|c: char| !c.is_alphanumeric()).filter(|s| !s.is_empty()) {
            if stems.contains(stemmer.stem(word).as_ref()) || prefix.is_some_and(|start| word.starts_with(start)) {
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
            matched = true;
            if let Some(line) = line {
                for (at, _) in lower.match_indices(word) {
                    let start = lower[..at].chars().count();
                    places.push(location(page.number, line, start, start + word.chars().count()));
                    if places.len() >= 16 {
                        break;
                    }
                }
            }
        }
        if matched && !text.contains(&row) {
            text.push(row);
        }
        if places.len() >= 16 || text.len() >= 4 {
            break;
        }
    }
    (!text.is_empty()).then(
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

#[cfg(test)]
pub(super) async fn boosts_of(home: &Home, hints: &Hints, id: i64) -> Option<f64> {
    let came = catalog::came(&mut home.pool.acquire().await.unwrap(), home, None)
        .await
        .unwrap();
    let matches = HashMap::from([(id, Match::default())]);
    hints.boosts(home, &matches, &came).await.ok().unwrap().remove(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_is_taken_apart() {
        let day = |day: &str| day.parse::<NaiveDate>().unwrap();
        for (today, q, fits, other) in [
            ("2027-01-20", "winter", ["2026-12-05", "2027-01-10"], "2026-01-10"),
            ("2026-06-01", "winter", ["2025-12-05", "2026-02-10"], "2026-12-05"),
            ("2026-12-28", "winter", ["2026-12-05", "2026-01-10"], "2025-12-05"),
            ("2027-01-20", "winter 2025", ["2025-12-05", "2025-01-10"], "2026-12-05"),
            ("2027-01-20", "spring", ["2026-03-01", "2026-05-31"], "2027-03-01"),
        ] {
            let (_, when) = interpret(q, day(today));
            assert!(fits.into_iter().all(|d| when.matches(day(d))), "{q} on {today}");
            assert!(!when.matches(day(other)), "{q} on {today}");
        }
        let (words, _) = interpret("電気料金の請求書 お知らせ 引き落とし", day("2026-12-28"));
        assert_eq!(words, ["電気料金", "請求書", "お知らせ", "引き落とし"]);
        let (words, when) = interpret("rent for next year", day("2026-12-28"));
        assert_eq!(words, ["rent", "2027"]);
        assert_eq!(when.year, None);
    }
}
