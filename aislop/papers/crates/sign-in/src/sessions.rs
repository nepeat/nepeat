use crate::{Settings, programs, provider::Identity, settings::normal};
use base64::{Engine, prelude::BASE64_URL_SAFE_NO_PAD as BASE64};
use sha2::{Digest, Sha256};
use sqlx::PgPool;

pub(crate) const SECONDS: i64 = 30 * 24 * 60 * 60;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sign_in_logins (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    issuer text NOT NULL,
    -- The permanent number of the account. From the first sign-in on only this counts, so whoever gets the address later
    -- does not get in.
    subject text NOT NULL,
    -- The address on the list that it came in with.
    address text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (issuer, subject),
    UNIQUE (issuer, address)
);
CREATE TABLE IF NOT EXISTS sign_in_sessions (
    -- Whoever reads this table cannot sign in with it.
    token_hash bytea PRIMARY KEY,
    login_id bigint NOT NULL REFERENCES sign_in_logins ON DELETE CASCADE,
    signed_in_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
-- Another provider's account that the person of a login has linked. It opens that login and has no rights of its own.
CREATE TABLE IF NOT EXISTS sign_in_links (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    login_id bigint NOT NULL REFERENCES sign_in_logins ON DELETE CASCADE,
    issuer text NOT NULL,
    subject text NOT NULL,
    -- Only shown. Whoever has the account can often choose it.
    email text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (issuer, subject),
    UNIQUE (login_id, issuer)
);
-- The link that a session came in through. It ends with that.
ALTER TABLE sign_in_sessions ADD COLUMN IF NOT EXISTS link_id bigint REFERENCES sign_in_links ON DELETE CASCADE;
-- Since when the login's own account does not open it any more, because its person took it out and uses a link.
ALTER TABLE sign_in_logins ADD COLUMN IF NOT EXISTS closed_at timestamptz;
";

pub(crate) struct Admitted {
    pub token: String,
    pub login: i64,
}

/// What is kept of a secret. It is long and random, so nobody can find it by trying.
pub fn hash(token: &str) -> Vec<u8> {
    Sha256::digest(token).to_vec()
}

/// A new one, in the 43 letters that a token has.
pub fn secret() -> String {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).expect("random bytes from the system");
    BASE64.encode(bytes)
}

/// What a token looks like, so that nothing else reaches the database.
pub(crate) fn is_token(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
}

pub(crate) async fn prepare(pool: &PgPool, settings: &Settings) -> sqlx::Result<()> {
    sqlx::raw_sql(SCHEMA).execute(pool).await?;
    sqlx::raw_sql(programs::SCHEMA).execute(pool).await?;
    sqlx::query(
        "UPDATE sign_in_connections c SET ended_at = now() FROM sign_in_logins l
         WHERE l.id = c.login_id AND c.ended_at IS NULL AND NOT (l.issuer = $1 AND l.address = ANY($2))",
    )
    .bind(&settings.issuer)
    .bind(&settings.people)
    .execute(pool)
    .await?;
    sqlx::query(
        "DELETE FROM sign_in_sessions s USING sign_in_logins l
         WHERE l.id = s.login_id AND NOT (l.issuer = $1 AND l.address = ANY($2))",
    )
    .bind(&settings.issuer)
    .bind(&settings.people)
    .execute(pool)
    .await
    .map(drop)
}

/// The list counts on every request, so taking somebody off it ends their sessions.
pub(crate) async fn active_login(
    pool: &PgPool,
    settings: &Settings,
    token: &str,
) -> sqlx::Result<Option<(i64, String)>> {
    sqlx::query_as(
        "SELECT l.id, l.address FROM sign_in_sessions s JOIN sign_in_logins l ON l.id = s.login_id
         WHERE s.token_hash = $1 AND s.expires_at > now() AND l.issuer = $2 AND l.address = ANY($3)",
    )
    .bind(hash(token))
    .bind(&settings.issuer)
    .bind(&settings.people)
    .fetch_optional(pool)
    .await
}

/// A request admitted before natural expiry may finish, but not after sign-out or removal.
pub(crate) async fn is_not_revoked(pool: &PgPool, settings: &Settings, token: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "SELECT EXISTS (SELECT FROM sign_in_sessions s JOIN sign_in_logins l ON l.id = s.login_id
         WHERE s.token_hash = $1 AND l.issuer = $2 AND l.address = ANY($3))",
    )
    .bind(hash(token))
    .bind(&settings.issuer)
    .bind(&settings.people)
    .fetch_one(pool)
    .await
}

/// A new session in place of the one this browser had, or nothing for somebody who is not on the list.
pub(crate) async fn admit(
    pool: &PgPool,
    settings: &Settings,
    identity: &Identity,
    before: Option<&str>,
) -> sqlx::Result<Option<Admitted>> {
    let mut tx = pool.begin().await?;
    let known: Option<i64> =
        sqlx::query_scalar("SELECT id FROM sign_in_logins WHERE issuer = $1 AND subject = $2 AND address = ANY($3)")
            .bind(&settings.issuer)
            .bind(&identity.subject)
            .bind(&settings.people)
            .fetch_optional(&mut *tx)
            .await?;
    let login = match (
        known,
        identity
            .email
            .as_deref()
            .map(normal)
            .filter(|email| settings.people.contains(email)),
    ) {
        (Some(login), _) => login,
        (None, None) => return Ok(None),
        (None, Some(address)) => {
            let added = sqlx::query_scalar(
                "INSERT INTO sign_in_logins (issuer, subject, address) VALUES ($1, $2, $3)
                 ON CONFLICT (issuer, subject) DO UPDATE SET address = excluded.address RETURNING id",
            )
            .bind(&settings.issuer)
            .bind(&identity.subject)
            .bind(address)
            .fetch_one(&mut *tx)
            .await;
            match added {
                Err(sqlx::Error::Database(error)) if error.is_unique_violation() => return Ok(None),
                added => added?,
            }
        }
    };
    let token = secret();
    sqlx::query("DELETE FROM sign_in_sessions WHERE expires_at <= now() OR token_hash = $1")
        .bind(before.map(hash))
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO sign_in_sessions (token_hash, login_id, expires_at)
         VALUES ($1, $2, now() + make_interval(secs => $3::float8))",
    )
    .bind(hash(&token))
    .bind(login)
    .bind(SECONDS)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Some(Admitted { token, login }))
}

pub(crate) async fn end(pool: &PgPool, token: &str) -> sqlx::Result<Option<i64>> {
    sqlx::query_scalar("DELETE FROM sign_in_sessions WHERE token_hash = $1 RETURNING login_id")
        .bind(hash(token))
        .fetch_optional(pool)
        .await
}

/// Signs everybody out everywhere, for example after a phone was lost, and ends what was connected from there. Returns how
/// many sessions there were.
pub async fn end_all(pool: &PgPool) -> sqlx::Result<u64> {
    sqlx::raw_sql(SCHEMA).execute(pool).await?;
    sqlx::raw_sql(programs::SCHEMA).execute(pool).await?;
    sqlx::raw_sql("UPDATE sign_in_connections SET ended_at = now() WHERE ended_at IS NULL; DELETE FROM sign_in_tokens")
        .execute(pool)
        .await?;
    Ok(sqlx::query("DELETE FROM sign_in_sessions")
        .execute(pool)
        .await?
        .rows_affected())
}
