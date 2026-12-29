use super::Match;
use crate::wire::Hints;
use chrono::NaiveDate;
use serde_json::Value;
use sqlx::PgPool;
use std::collections::HashMap;

impl Hints {
    pub(super) async fn boosts(
        &self,
        pool: &PgPool,
        home: &str,
        matches: &HashMap<i64, Match>,
    ) -> sqlx::Result<HashMap<i64, f64>> {
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT p.id, f.field, f.value FROM visible_papers p JOIN effective_fields f ON f.filing_id=p.id
             WHERE p.home=$1 AND p.id=ANY($2) AND f.field IN ('date','sender','kind') AND f.value IS NOT NULL",
        )
        .bind(home)
        .bind(matches.keys().copied().collect::<Vec<_>>())
        .fetch_all(pool)
        .await?;
        let mut boosts = HashMap::new();
        for (id, field, value) in rows {
            let matched = match field.as_str() {
                "kind" => self.kinds.contains(&value),
                "sender" => self
                    .senders
                    .iter()
                    .any(|s| value.to_lowercase().contains(&s.to_lowercase())),
                "date" if self.from.is_some() || self.to.is_some() => value
                    .parse::<NaiveDate>()
                    .is_ok_and(|d| self.from.is_none_or(|from| d >= from) && self.to.is_none_or(|to| d <= to)),
                _ => false,
            };
            if matched {
                *boosts.entry(id).or_insert(1.) *= 1.7;
            }
        }
        Ok(boosts)
    }
}

pub(super) fn combine(local: &mut Value, mut more: Value) {
    let promoted = more["found"].as_array_mut().expect("ranked hits");
    if promoted.is_empty() {
        return;
    }
    for key in ["found", "almost"] {
        local[key].as_array_mut().expect("search hits").retain_mut(|hit| {
            let Some(better) = promoted.iter_mut().find(|better| better["id"] == hit["id"]) else {
                return true;
            };
            for field in ["passages", "lines"] {
                if hit[field].as_array().is_some_and(|values| !values.is_empty()) {
                    better[field] = hit[field].take();
                }
            }
            false
        });
    }
    local["found"]
        .as_array_mut()
        .expect("search hits")
        .splice(0..0, promoted.drain(..));
    let words = local["words"].as_array_mut().expect("literal words");
    for word in more["words"].as_array_mut().expect("extra words").drain(..) {
        if !words.contains(&word) {
            words.push(word);
        }
    }
}
