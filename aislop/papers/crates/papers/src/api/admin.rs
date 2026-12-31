mod work;

use super::{GONE, Home, INVALID, Result, UNAVAILABLE};
use crate::wire::{KINDS, SURE};
use axum::{
    Extension, Json, Router,
    extract::{Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::any,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sign_in::SignedIn;
use sqlx::PgPool;
use std::time::Duration;

pub(super) fn routes() -> Router<Home> {
    Router::new()
        .route("/admin", any(|| async { GONE }).get(dashboard))
        .route("/admin/action", any(|| async { GONE }).post(action))
        .route_layer(middleware::from_fn(api))
}

fn admitted(request: &Request) -> bool {
    request.extensions().get::<SignedIn>().is_some_and(SignedIn::is_admin)
}

pub(super) async fn page(request: Request, next: Next) -> Response {
    if !admitted(&request) {
        return StatusCode::NOT_FOUND.into_response();
    }
    next.run(request).await
}

async fn api(request: Request, next: Next) -> Response {
    if !admitted(&request) {
        return GONE.into_response();
    }
    next.run(request).await
}

async fn services() -> Result<Value> {
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(450))
        .build()
        .map_err(|_| UNAVAILABLE)?;
    let probe = async |setting| {
        let Ok(url) = crate::setting(setting) else {
            return false;
        };
        client
            .get(format!("{}/healthz", url.trim_end_matches('/')))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
    };
    let (records, reader, tagger) = tokio::join!(probe("RECORDS_URL"), probe("READER_URL"), probe("TAGGER_URL"));
    Ok(json!({"API":true,"Database":true,"Records":records,"Reader":reader,"Tagger":tagger}))
}

async fn queue(home: &Home) -> Result<(Value, Vec<Value>)> {
    let counts: Value = sqlx::query_scalar(
        "WITH work AS (SELECT given_up,coalesce(taken_until>now(),false) AS running,added_at FROM jobs)
         SELECT jsonb_build_object(
           'waiting',count(*) FILTER (WHERE NOT given_up AND NOT running),
           'running',count(*) FILTER (WHERE NOT given_up AND running),
           'givenUp',count(*) FILTER (WHERE given_up),
           'oldest',extract(epoch FROM now()-min(added_at) FILTER (WHERE NOT given_up AND NOT running))::bigint)
         FROM work",
    )
    .fetch_one(&home.pool)
    .await?;
    let mut failed: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',h.id::text,'retrying',NOT bool_or(j.given_up),'stage',
           CASE WHEN bool_or(j.kind='long') THEN 'Reading pages'
                WHEN bool_or(j.kind='arranged') THEN 'Tagging'
                ELSE 'Reading or tagging' END)
         FROM jobs j JOIN home_papers h ON
            (j.kind IN ('paper','long') AND j.key=h.paper_id::text OR j.kind='arranged' AND j.key=h.id::text)
         WHERE h.home=$1 AND h.state='active'
            AND (j.given_up OR j.tries>1 AND j.error IS NOT NULL AND j.taken_until IS NULL)
         GROUP BY h.id ORDER BY min(j.added_at)",
    )
    .bind(&home.name)
    .fetch_all(&home.pool)
    .await?;
    let photos: Vec<Value> = sqlx::query_scalar(
        "SELECT jsonb_build_object('id',u.job,'retrying',NOT j.given_up AND j.error IS NOT NULL,'photos',count(*),
            'age',extract(epoch FROM now()-j.added_at)::bigint,
            'state',CASE WHEN j.given_up THEN 'failed' WHEN j.taken_until>now() THEN 'running'
                         WHEN j.error IS NOT NULL THEN 'retrying' ELSE 'waiting' END,
            'stage',CASE WHEN j.kind='join' THEN 'Joining photos' ELSE 'Making a PDF' END)
         FROM jobs j JOIN uploads u ON u.job=j.key JOIN upload_photos f ON f.job=u.job
         WHERE u.home=$1 AND j.kind IN ('join','letter')
         GROUP BY u.job,j.kind,j.key ORDER BY j.added_at",
    )
    .bind(&home.name)
    .fetch_all(&home.pool)
    .await?;
    failed.extend(photos);
    Ok((counts, failed))
}

async fn budget(pool: &PgPool) -> Result<Value> {
    let cents = claude_budget::Client::monthly_limit().map_err(|_| UNAVAILABLE)?;
    Ok(sqlx::query_scalar(
        "WITH current AS (SELECT date_trunc('month',now() AT TIME ZONE 'UTC')::date AS first),
         days AS (
             SELECT day AS date,
                coalesce(sum(spent) FILTER (WHERE purpose='tag'),0)/1e9 AS tag,
                coalesce(sum(spent) FILTER (WHERE purpose='search'),0)/1e9 AS search,
                coalesce(sum(spent) FILTER (WHERE purpose='sonnet'),0)/1e9 AS sonnet,
                sum(held)/1e9 AS held,sum(refused) AS refused
             FROM claude_daily,current WHERE day>=first AND day<first+interval '1 month' GROUP BY day
         )
         SELECT jsonb_build_object('month',to_char(first,'YYYY-MM'),'limit',$1::bigint/100.0,
            'used',coalesce(nanodollars,0)/1e9,'held',coalesce((SELECT sum(held) FROM days),0),
            'refused',coalesce((SELECT sum(refused) FROM days),0),
            'days',ARRAY(SELECT to_jsonb(d) FROM days d ORDER BY date))
         FROM current LEFT JOIN claude_budget ON utc_month=first",
    )
    .bind(i64::from(cents))
    .fetch_one(pool)
    .await?)
}

async fn collection(pool: &PgPool) -> Result<Value> {
    let mut papers: Value = sqlx::query_scalar(include_str!("admin/collection.sql"))
        .bind(KINDS.as_slice())
        .bind(SURE)
        .fetch_one(pool)
        .await?;
    let accuracy: Vec<Value> = sqlx::query_scalar(
        "WITH comparisons AS (
             SELECT DISTINCT ON (c.id,r.reader,r.version,t.tagger,t.version)
                 r.reader || ' ' || r.version || ' / ' || t.tagger || ' ' || t.version AS by,
                 c.field,c.value IS NOT DISTINCT FROM g.value AS same
             FROM current_corrections c JOIN readings r USING(paper_id)
             JOIN taggings t ON t.reading_id=r.id JOIN guesses g ON g.tagging_id=t.id AND g.field=c.field
             ORDER BY c.id,r.reader,r.version,t.tagger,t.version,t.made_at DESC,t.id DESC
         )
         SELECT jsonb_build_object('by',by,'field',field,'corrected',count(*),'right',count(*) FILTER (WHERE same))
         FROM comparisons GROUP BY by,field ORDER BY by,field",
    )
    .fetch_all(pool)
    .await?;
    papers["accuracy"] = json!(accuracy);
    Ok(papers)
}

async fn dashboard(State(home): State<Home>, Extension(person): Extension<SignedIn>) -> Result<Json<Value>> {
    let (services, queue, budget, papers, people) = tokio::join!(
        services(),
        queue(&home),
        budget(&home.pool),
        collection(&home.pool),
        person.people()
    );
    let (queue, failed) = queue?;
    Ok(Json(json!({
        "services":services?,"queue":queue,"failed":failed,"budget":budget?,"papers":papers?,
        "people":people?,"refused":person.refused_sign_ins(),"profile":person.login_id().to_string()
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Action {
    action: String,
    id: Option<String>,
    expected: Option<i64>,
}

async fn action(
    State(home): State<Home>,
    Extension(person): Extension<SignedIn>,
    Json(body): Json<Action>,
) -> Result<Json<Value>> {
    let mut tx = home.pool.begin().await?;
    if !person.hold_admin(&mut tx).await? {
        return Err(GONE);
    }
    let id = body.id.as_deref();
    let number = |id: &str| id.parse::<i64>().ok().filter(|i| *i > 0).ok_or(INVALID);
    let result = match body.action.as_str() {
        "session" => json!({"count":person.end_session(&mut tx,id.ok_or(INVALID)?).await?}),
        "connection" => json!({"count":person.end_connection(&mut tx,number(id.ok_or(INVALID)?)?).await?}),
        "retryPhotos" => work::retry_photos(&mut tx, &home, id.ok_or(INVALID)?, body.expected).await?,
        "retry" | "read" | "tag" => {
            work::work(&mut tx, &home, &body.action, id.map(number).transpose()?, body.expected).await?
        }
        _ => return Err(INVALID),
    };
    tx.commit().await?;
    Ok(Json(result))
}
