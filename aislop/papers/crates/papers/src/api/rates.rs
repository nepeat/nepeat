use super::Result;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool};
use std::time::Duration;

#[derive(Deserialize)]
struct Envelope {
    #[serde(rename = "Cube")]
    history: History,
}

#[derive(Deserialize)]
struct History {
    #[serde(rename = "Cube")]
    days: Vec<Day>,
}

#[derive(Deserialize)]
struct Day {
    #[serde(rename = "@time")]
    day: NaiveDate,
    #[serde(rename = "Cube")]
    rates: Vec<Rate>,
}

#[derive(Deserialize)]
struct Rate {
    #[serde(rename = "@currency")]
    currency: String,
    #[serde(rename = "@rate")]
    units: f64,
}

pub(super) async fn import(pool: &PgPool, xml: &str) -> anyhow::Result<()> {
    let history: Envelope = quick_xml::de::from_str(xml)?;
    let mut days = vec![];
    let mut currencies = vec![];
    let mut rates = vec![];
    for mut day in history.history.days {
        let Some(usd) = day.rates.iter().find(|r| r.currency == "USD").map(|r| r.units) else {
            continue;
        };
        day.rates.push(Rate {
            currency: "EUR".into(),
            units: 1.,
        });
        for r in day.rates {
            let rate = usd / r.units;
            if rate.is_finite() && rate > 0. {
                currencies.push(r.currency);
                rates.push(rate);
                days.push(day.day);
            }
        }
    }
    anyhow::ensure!(!days.is_empty(), "No dollar rates");
    sqlx::query(
        "INSERT INTO rates(currency,day,rate) SELECT * FROM unnest($1::text[],$2::date[],$3::float8[])
         ON CONFLICT(currency,day) DO UPDATE SET rate=excluded.rate WHERE rates.rate<>excluded.rate",
    )
    .bind(currencies)
    .bind(days)
    .bind(rates)
    .execute(pool)
    .await?;
    Ok(())
}

async fn download(pool: &PgPool) -> anyhow::Result<()> {
    let recent: bool = sqlx::query_scalar("SELECT EXISTS (SELECT FROM rates WHERE day >= current_date-80)")
        .fetch_one(pool)
        .await?;
    let range = if recent { "hist-90d" } else { "hist" };
    let url = format!("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-{range}.xml");
    let xml = reqwest::Client::new()
        .get(url)
        .timeout(Duration::from_secs(60))
        .send()
        .await?
        .error_for_status()?
        .text()
        .await?;
    import(pool, &xml).await
}

pub(super) async fn refresh(pool: PgPool) {
    loop {
        let delay = match download(&pool).await {
            Ok(()) => 6 * 3600,
            Err(error) => {
                eprintln!("ECB reference rates: {error}");
                1800
            }
        };
        tokio::time::sleep(Duration::from_secs(delay)).await;
    }
}

pub(super) async fn estimate(db: &mut PgConnection, cards: &mut [Value], today: NaiveDate) -> Result<()> {
    let mut ids = vec![];
    let mut dates = vec![];
    let mut earliest = vec![];
    let mut currencies = vec![];
    let mut live = vec![];
    let mut targets = vec![];
    for card in cards {
        let Some((currency, number)) = card["amount"].as_str().and_then(|v| v.split_at_checked(3)) else {
            continue;
        };
        let Ok(amount) = number.parse::<f64>() else { continue };
        if currency == "USD" || !amount.is_finite() {
            continue;
        }
        let date = |key: &str| card[key].as_str()?.parse::<crate::date::Date>().ok();
        let due = date("due").is_some_and(|day| day.last() >= today);
        let Some(period) = (if due { Some(today.into()) } else { date("date") }) else {
            continue;
        };
        let day = period.last().min(today).max(period.first);
        ids.push(card["id"].as_str().unwrap().parse::<i64>().unwrap());
        dates.push(day);
        earliest.push(if period.first == period.last() {
            None
        } else {
            Some(period.first)
        });
        currencies.push(currency.to_owned());
        live.push(due);
        targets.push((card, amount));
    }
    if ids.is_empty() {
        return Ok(());
    }
    let found: Vec<(i64, NaiveDate, f64)> = sqlx::query_as(
        "WITH wanted AS (
            SELECT * FROM unnest($1::bigint[], $2::date[], $3::text[], $4::boolean[], $5::date[]) WITH ORDINALITY
            AS w(filing_id, dated, currency, live, earliest, n)
         ), available AS (
            SELECT w.*, r.day, r.rate FROM wanted w
            CROSS JOIN LATERAL (SELECT day,rate FROM rates WHERE currency=w.currency AND day<=w.dated
                AND day>=coalesce(w.earliest,w.dated-9) ORDER BY day DESC LIMIT 1) r
         ), saved AS (
            INSERT INTO estimates(filing_id,currency,dated,day,rate)
            SELECT filing_id,currency,dated,day,rate FROM available WHERE NOT live
            ON CONFLICT DO NOTHING
         )
         SELECT w.n, coalesce(e.day,a.day), coalesce(e.rate,a.rate) FROM wanted w
         LEFT JOIN estimates e ON NOT w.live AND e.filing_id=w.filing_id AND e.dated=w.dated AND e.currency=w.currency
            AND (w.earliest IS NULL OR e.day>=w.earliest)
         LEFT JOIN available a ON a.n=w.n WHERE e.rate IS NOT NULL OR a.rate IS NOT NULL",
    )
    .bind(ids)
    .bind(dates)
    .bind(currencies)
    .bind(live)
    .bind(earliest)
    .fetch_all(db)
    .await?;
    for (n, day, rate) in found {
        let (card, amount) = &mut targets[n as usize - 1];
        card["estimate"] = json!({"day":day, "rate":rate, "usd":*amount*rate});
    }
    Ok(())
}
