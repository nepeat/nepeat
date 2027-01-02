//! The tagger service: a reading goes in, guesses come out. Only the cost is kept.

mod compare;
mod haiku;
pub(crate) mod names;
mod rules;
mod search;

use crate::{
    serve,
    wire::{About, SONNET, Tagged, ToTag, VISION_PAGES},
};
use anyhow::Result;
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::HeaderMap,
    routing::{get, post},
};
use claude_budget::{Client, Sent, Unusable};

#[cfg(test)]
use crate::wire::Bill;
pub(crate) use compare::names as compare_names;
#[cfg(test)]
pub(crate) use compare::page as plain_page;
pub(crate) use haiku::second::facts as second_facts;
#[cfg(test)]
pub(crate) use rules::{pay_slip::merge as merge_pay_slip, printed_date};
pub(crate) use rules::{possible_dates, printed_number, tag};

pub fn about() -> About {
    About {
        name: "rules".into(),
        version: "19".into(),
    }
}

#[cfg(test)]
pub(crate) fn repair_discounts(paper: &ToTag, mut bill: Bill) -> Option<Bill> {
    let total = i128::from(bill.total.as_ref()?.amount);
    let sum = |bill: &Bill| bill.lines.iter().map(|l| i128::from(l.amount)).sum::<i128>();
    if sum(&bill) == total {
        return None;
    }
    let notes = rules::Paper::new(paper).explanations();
    bill.lines.retain(|l| !notes.includes(l.place.page, l.place.quad[0]));
    if notes.unsure || bill.lines.is_empty() || sum(&bill) != total {
        return None;
    }
    bill.difference = Some(0);
    bill.unread.clear();
    bill.sure = false;
    Some(bill)
}

#[cfg(test)]
pub(crate) fn pay_slip(paper: &ToTag) -> Option<(Vec<crate::wire::Guess>, crate::wire::Paystub)> {
    rules::pay_slip::read(&rules::Paper::new(paper))
}

#[cfg(test)]
pub(crate) fn reference(paper: &ToTag) -> Option<Vec<crate::wire::Guess>> {
    let page = rules::Paper::new(paper);
    let guesses = rules::reference::read(&page)?;
    (!rules::pay_slip::matches(&page) && !rules::postcard::is_chaos(paper)).then_some(guesses)
}

pub fn answer(paper: &ToTag) -> Tagged {
    let (guesses, bill, paystub) = tag(paper);
    Tagged {
        choices: vec![],
        by: about(),
        retry: false,
        guesses,
        bill,
        paystub,
    }
}

/// How many pages of the paper this answer is about.
pub fn seen(paper: &ToTag, answer: &Tagged) -> u32 {
    if answer.by.name == about().name {
        paper.pages.len() as u32
    } else if answer.by.name == SONNET {
        paper.total.min(VISION_PAGES)
    } else {
        haiku::seen(paper)
    }
}

async fn classify(State(client): State<Option<Client>>, Json(mut paper): Json<ToTag>) -> Json<Tagged> {
    paper.pages.truncate(crate::records::TAGGED_PAGES as usize);
    let mut rules = answer(&paper);
    if rules::pay_slip::has_adp(&paper) || rules::postcard::is_chaos(&paper) {
        names::settle(&paper, &mut rules, &[], None);
        return Json(rules);
    }
    if let Some(client) = client {
        rules.retry = true;
        if !client.is_away() {
            let is_seen = !paper.images.is_empty() && paper.is_wordless();
            let tagged = if !is_seen {
                haiku::tag(&client, &paper, &rules).await
            } else {
                haiku::photo::tag(&client, &paper, &rules).await
            };
            match tagged {
                Ok(tagged) if !is_seen && rules.is_postcard() && !tagged.is_postcard() => rules.retry = false,
                Ok(tagged) => return Json(tagged),
                Err(error) => {
                    // None of these errors quotes the paper, the answer or a token.
                    eprintln!("claude: {error}");
                    rules.retry = match error.downcast_ref::<Sent>() {
                        Some(sent) => !sent.over,
                        None => !(paper.again && error.is::<Unusable>()),
                    };
                }
            }
        }
    }
    names::settle(&paper, &mut rules, &[], None);
    Json(rules)
}

pub(crate) fn routes(client: Option<Client>) -> Router {
    let by = if client.is_some() { haiku::about() } else { about() };
    Router::new()
        .route("/healthz", get(move || async move { Json(by) }))
        .route("/reread", post(haiku::vision::reread))
        .route("/second", post(haiku::second::read))
        .route(
            "/tag",
            post(
                |State(client): State<Option<Client>>, headers: HeaderMap, paper: Json<ToTag>| async move {
                    let client = match headers.get("X-Papers-Tag-Request") {
                        Some(key) => client.map(|c| c.once(key.to_str().unwrap_or_default().to_owned())),
                        None => client,
                    };
                    classify(State(client), paper).await
                },
            ),
        )
        .layer(DefaultBodyLimit::max(64 << 20))
        .with_state(client.clone())
        .merge(search::routes(client))
}

pub async fn run() -> Result<()> {
    serve(routes(Client::from_env().await?)).await
}
