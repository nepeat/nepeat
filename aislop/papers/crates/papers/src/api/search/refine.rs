use super::{Home, Match, Result, catalog};
use crate::date::Date;
use crate::wire::Hints;
use serde_json::Value;
use std::collections::HashMap;

impl Hints {
    pub(super) fn timed(&self) -> bool {
        self.from.is_some() || self.to.is_some()
    }

    fn within(&self, date: Date) -> bool {
        self.from.is_none_or(|from| date.last() >= from) && self.to.is_none_or(|to| date.first <= to)
    }

    pub(super) async fn boosts(
        &self,
        home: &Home,
        matches: &HashMap<i64, Match>,
        came: &HashMap<i64, catalog::Came>,
    ) -> Result<HashMap<i64, f64>> {
        let mut tx = super::search_transaction(home).await?;
        let links = crate::api::versions::links(&mut tx, &home.name).await?;
        let rows: Vec<(i64, String, String)> = sqlx::query_as(
            "SELECT p.id, f.field, f.value FROM visible_papers p JOIN effective_fields f ON f.filing_id=p.id
             WHERE p.home=$1 AND f.field IN ('date','sender','kind') AND f.value IS NOT NULL",
        )
        .bind(&home.name)
        .fetch_all(&mut *tx)
        .await?;
        tx.commit().await?;
        let mut boosts = HashMap::new();
        let mut undated = came.clone();
        let mut dates = HashMap::new();
        for (id, field, value) in rows.into_iter().filter(|(id, ..)| matches.contains_key(id)) {
            let matched = match field.as_str() {
                "date" => {
                    dates.insert(id, value);
                    false
                }
                "kind" => self.kinds.contains(&value),
                _ => self
                    .senders
                    .iter()
                    .any(|s| value.to_lowercase().contains(&s.to_lowercase())),
            };
            if matched {
                *boosts.entry(id).or_insert(1.) *= 1.7;
            }
        }
        // A scan can have the date of its digital version.
        let paired: Vec<i64> = links.into_values().filter(|id| matches.contains_key(id)).collect();
        if self.timed() && !paired.is_empty() {
            for card in catalog::cards(home, &paired, false).await? {
                let Some(id) = card["id"].as_str().and_then(|id| id.parse().ok()) else {
                    continue;
                };
                match card["date"].as_str() {
                    Some(date) => dates.insert(id, date.to_owned()),
                    None => dates.remove(&id),
                };
            }
        }
        if self.timed() {
            for (id, date) in dates {
                undated.remove(&id);
                if date.parse().is_ok_and(|date| self.within(date)) {
                    *boosts.entry(id).or_insert(1.) *= 1.7;
                }
            }
            for (id, came) in undated {
                if matches.contains_key(&id) && self.within(came.day().into()) {
                    *boosts.entry(id).or_insert(1.) *= 1.7;
                }
            }
        }
        Ok(boosts)
    }
}

/// Haiku can be wrong, so its hits only come between those of the plain search. The only paper with every word stays the
/// first, and the first three stay among the first eight.
pub(super) fn combine(mut local: Value, mut more: Value) -> Value {
    let take = |answer: &mut Value, key: &str| match answer[key].take() {
        Value::Array(hits) => hits,
        _ => vec![],
    };
    let better = take(&mut more, "found");
    if better.is_empty() {
        return local;
    }
    let mut plain = take(&mut local, "found");
    let full = plain.len();
    plain.append(&mut take(&mut local, "almost"));
    let ids = |hits: &[Value]| -> Vec<String> {
        let id = |hit: &Value| hit["id"].as_str().unwrap_or_default().to_owned();
        hits.iter().map(id).collect()
    };
    let (asked, typed) = (ids(&better), ids(&plain));
    let lead = 3;
    let mut order: Vec<&String> = typed[..full].iter().filter(|_| full == 1).collect();
    order.extend(asked.iter().take(lead));
    for i in 0..lead {
        order.extend(typed.get(i).into_iter().chain(asked.get(lead + i)));
    }
    order.extend(asked.iter().chain(&typed[..full]));

    if let Some(rest) = local.get_mut("rest").and_then(Value::as_array_mut) {
        rest.retain(|id| !asked.iter().any(|known| id == known));
    }
    let mut hits: HashMap<_, _> = ids(&better).into_iter().zip(better).collect();
    for (id, mut hit) in ids(&plain).into_iter().zip(plain) {
        if let Some(known) = hits.get_mut(&id) {
            if hit["inDescription"] == true {
                known["inDescription"] = Value::Bool(true);
            }
            for field in ["passages", "lines"] {
                if hit[field].as_array().is_some_and(|values| !values.is_empty()) {
                    known[field] = hit[field].take();
                }
            }
        } else {
            hits.insert(id, hit);
        }
    }
    local["found"] = order.into_iter().filter_map(|id| hits.remove(id)).collect();
    local["almost"] = typed.iter().filter_map(|id| hits.remove(id)).collect();
    let mut words = take(&mut local, "words");
    for word in take(&mut more, "words") {
        if !words.contains(&word) {
            words.push(word);
        }
    }
    local["words"] = words.into();
    local
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_wrong_answer_hides_nothing() {
        let hits = |ids: std::ops::Range<u32>| ids.map(|id| json!({"id":id.to_string(),"passages":[],"lines":[]}));
        let more = json!({"found":hits(100..110).collect::<Value>(),"words":["wrong"]});
        for full in [0, 1, 2, 30] {
            let near: Vec<_> = hits(full..full + 10)
                .map(|mut hit| {
                    hit["off"] = json!("Missing: word");
                    hit
                })
                .collect();
            let local = json!({
                "found":hits(0..full).collect::<Value>(),"almost":near,"words":["word"],"rest":["109","110"]
            });
            let both = combine(local, more.clone());
            let ids = |key: &str| -> Vec<u32> {
                let hits = both[key].as_array().unwrap().iter();
                hits.map(|hit| hit["id"].as_str().unwrap().parse().unwrap()).collect()
            };
            let (found, almost) = (ids("found"), ids("almost"));
            for first in 0..3 {
                assert!(found[..8].contains(&first), "{full}: {found:?}");
            }
            assert_eq!(found[0] == 0, full == 1);
            let mut all = [found, almost].concat();
            all.sort_unstable();
            assert_eq!(all, (0..full + 10).chain(100..110).collect::<Vec<_>>());
            for hit in both["found"].as_array().unwrap() {
                let id: u32 = hit["id"].as_str().unwrap().parse().unwrap();
                assert_eq!(hit.get("off").is_some(), (full..100).contains(&id));
            }
            assert_eq!(both["words"], json!(["word", "wrong"]));
            assert_eq!(both["rest"], json!(["110"]));
        }
    }
}
