use super::{Request, Unavailable};
use anyhow::{Result, bail, ensure};
use sqlx::{PgPool, types::chrono::NaiveDate};

pub const DEFAULT_CENTS: u32 = 500;

impl Request<'_> {
    fn cost(self, input: u32, output: u32) -> i64 {
        let rate = match self {
            Self::Haiku { .. } => 100,
            Self::Sonnet { .. } => 2_000,
        };
        (i64::from(input) + 5 * i64::from(output)) * rate
    }

    fn maximum(self) -> i64 {
        let input = match self {
            Self::Haiku { .. } => 100_000,
            Self::Sonnet { images, .. } => 48_000 + 5_000 * images.len() as u32,
        };
        self.cost(input, self.max_tokens())
    }
}

pub async fn init(pool: &PgPool) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext('claude_budget'))")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(include_str!("schema.sql")).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

pub struct Reservation<'a> {
    pool: &'a PgPool,
    month: NaiveDate,
    amount: i64,
    request: Request<'a>,
}

impl<'a> Reservation<'a> {
    pub async fn reserve(pool: &'a PgPool, cents: u32, request: Request<'a>) -> Result<Self> {
        let amount = request.maximum();
        let limit = i64::from(cents) * 10_000_000;
        let mut tx = pool.begin().await?;
        let (id, single_send) = match request {
            Request::Haiku { id, .. } => (id, false),
            Request::Sonnet { id, .. } => (Some(id), true),
        };
        if let Some(id) = id {
            let claim = sqlx::query(
                "INSERT INTO claude_requests AS r(request_id, single_send) VALUES($1::text::uuid, $2)
                 ON CONFLICT (request_id) DO UPDATE SET sends=r.sends+1, sent_at=now()
                 WHERE NOT r.single_send AND NOT EXCLUDED.single_send
                   AND (r.sends=0 OR r.sends=1 AND r.sent_at<now()-interval '1 hour')",
            )
            .bind(id)
            .bind(single_send)
            .execute(&mut *tx)
            .await?;
            if claim.rows_affected() == 0 {
                let over = sqlx::query_scalar(
                    "SELECT single_send OR sends>1 FROM claude_requests WHERE request_id=$1::text::uuid",
                )
                .bind(id)
                .fetch_one(&mut *tx)
                .await?;
                bail!(super::Sent {
                    over: single_send || over
                });
            }
        }
        let month = sqlx::query_scalar(
            "INSERT INTO claude_budget (utc_month, nanodollars)
             SELECT date_trunc('month', now() AT TIME ZONE 'UTC')::date, $1::bigint WHERE $1 <= $2
             ON CONFLICT (utc_month) DO UPDATE
             SET nanodollars = claude_budget.nanodollars + EXCLUDED.nanodollars
             WHERE claude_budget.nanodollars + EXCLUDED.nanodollars <= $2
             RETURNING utc_month",
        )
        .bind(amount)
        .bind(limit)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(Unavailable::Budget)?;
        tx.commit().await?;
        Ok(Self {
            pool,
            month,
            amount,
            request,
        })
    }

    pub async fn cancel(self) -> Result<()> {
        let (pool, request) = (self.pool, self.request);
        self.settle(0, 0).await?;
        let undo = match request {
            Request::Haiku { id: Some(id), .. } => Some((
                id,
                "UPDATE claude_requests SET sends=sends-1 WHERE request_id=$1::text::uuid",
            )),
            Request::Haiku { id: None, .. } => None,
            Request::Sonnet { id, .. } => Some((id, "DELETE FROM claude_requests WHERE request_id=$1::text::uuid")),
        };
        if let Some((id, sql)) = undo {
            sqlx::query(sql).bind(id).execute(pool).await?;
        }
        Ok(())
    }

    pub async fn settle(self, input: u32, output: u32) -> Result<()> {
        let result = sqlx::query("UPDATE claude_budget SET nanodollars = nanodollars + $1 WHERE utc_month = $2")
            .bind(self.request.cost(input, output) - self.amount)
            .bind(self.month)
            .execute(self.pool)
            .await?;
        ensure!(result.rows_affected() == 1, "Claude budget row missing");
        Ok(())
    }
}
