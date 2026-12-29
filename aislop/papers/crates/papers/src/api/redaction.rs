use super::{Failure, Home, INVALID, Result};
use axum::{Extension, Json, extract::State, http::StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sign_in::SignedIn;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    kind: String,
    label: String,
    enabled: bool,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    replacement: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alone: Option<bool>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Edit {
    profile: String,
    revision: i32,
    rules: Vec<Rule>,
    appearance: Option<Appearance>,
    gamification: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Appearance {
    look: String,
    amount: u8,
    speed: u8,
    blur: u8,
    back: u8,
}

impl Appearance {
    fn level(&self) -> Result<i32> {
        match self.look.as_str() {
            "Plain blur" => Ok(0),
            "Paws" => Ok(5),
            "Stardust" => Ok(10),
            "Twinkle" => Ok(15),
            "Fog" => Ok(20),
            "Glitter" => Ok(25),
            _ => Err(INVALID),
        }
    }

    fn valid(&self) -> bool {
        (20..=200).contains(&self.amount)
            && (10..=250).contains(&self.speed)
            && (3..=14).contains(&self.blur)
            && matches!(self.back, 0 | 2 | 4)
    }
}

const STALE: Failure = Failure(StatusCode::CONFLICT, "Reload settings and try again");

fn owner(home: &Home, signed: &Option<Extension<SignedIn>>) -> Result<(i64, String)> {
    match signed {
        Some(user) => Ok((user.login_id(), user.login_id().to_string())),
        None if home.local => Ok((0, "local".into())),
        None => Err(Failure(StatusCode::UNAUTHORIZED, "Sign in to see settings")),
    }
}

pub(super) async fn read(State(home): State<Home>, signed: Option<Extension<SignedIn>>) -> Result<Json<Value>> {
    let (login, profile) = owner(&home, &signed)?;
    let (revision, rules, appearance, level, gamification): (i32, Value, Option<Value>, i32, bool) = sqlx::query_as(
        "SELECT revision, rules, appearance, unlocked, gamification FROM redaction_rules WHERE login_id=$1",
    )
    .bind(login)
    .fetch_optional(&home.pool)
    .await?
    .unwrap_or((0, Value::Null, None, 0, true));
    Ok(Json(
        json!({"profile":profile, "revision":revision, "rules":rules, "appearance":appearance, "level":level, "gamification":gamification}),
    ))
}

async fn lock(
    home: &Home,
    signed: Option<Extension<SignedIn>>,
    login: i64,
) -> Result<(sqlx::Transaction<'static, sqlx::Postgres>, i32)> {
    let mut tx = home.pool.begin().await?;
    if let Some(user) = signed
        && !user.hold(&mut tx).await?
    {
        return Err(STALE);
    }
    sqlx::query("INSERT INTO redaction_rules(login_id) VALUES ($1) ON CONFLICT DO NOTHING")
        .bind(login)
        .execute(&mut *tx)
        .await?;
    let level = sqlx::query_scalar("SELECT unlocked FROM redaction_rules WHERE login_id=$1 FOR UPDATE")
        .bind(login)
        .fetch_one(&mut *tx)
        .await?;
    Ok((tx, level))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Unlock {
    level: i32,
}

pub(super) async fn unlock(
    State(home): State<Home>,
    signed: Option<Extension<SignedIn>>,
    Json(request): Json<Unlock>,
) -> Result<Json<Value>> {
    let (login, _) = owner(&home, &signed)?;
    if !matches!(request.level, 5 | 10 | 15 | 20 | 25) {
        return Err(super::GONE);
    }
    let (mut tx, before) = lock(&home, signed, login).await?;
    if request.level > before {
        sqlx::query("UPDATE redaction_rules SET unlocked=$2 WHERE login_id=$1")
            .bind(login)
            .bind(request.level)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"before":before})))
}

pub(super) async fn write(
    State(home): State<Home>,
    signed: Option<Extension<SignedIn>>,
    Json(edit): Json<Edit>,
) -> Result<Json<Value>> {
    let (login, profile) = owner(&home, &signed)?;
    if edit.profile != profile {
        return Err(STALE);
    }
    if edit.appearance.as_ref().is_some_and(|a| !a.valid())
        || edit.rules.len() > 32
        || edit.rules.iter().any(|rule| {
            !matches!(rule.kind.as_str(), "name" | "text" | "pattern")
                || rule.text.trim().is_empty()
                || [&rule.text, &rule.label]
                    .into_iter()
                    .chain(&rule.replacement)
                    .any(|s| s.contains('\0'))
                || rule.text.len() > 2048
                || rule.label.len() > 320
                || rule.replacement.as_ref().is_some_and(|s| s.len() > 512)
        })
    {
        return Err(INVALID);
    }
    let (mut tx, level) = lock(&home, signed, login).await?;
    if let Some(appearance) = &edit.appearance
        && appearance.level()? > level
        && edit.gamification
    {
        return Err(INVALID);
    }
    let rules = json!(edit.rules);
    let revision: i32 = sqlx::query_scalar(
        "UPDATE redaction_rules SET rules=$2, revision=revision+1, appearance=$4, gamification=$5
         WHERE login_id=$1 AND revision=$3 RETURNING revision",
    )
    .bind(login)
    .bind(&rules)
    .bind(edit.revision)
    .bind(edit.appearance.as_ref().map(sqlx::types::Json))
    .bind(edit.gamification)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or(STALE)?;
    tx.commit().await?;
    Ok(Json(
        json!({"profile":profile, "revision":revision, "rules":rules, "appearance":edit.appearance, "level":level, "gamification":edit.gamification}),
    ))
}
