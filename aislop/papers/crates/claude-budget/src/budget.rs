use anyhow::{Result, bail, ensure};
use sqlx::{PgPool, types::chrono::NaiveDate};

pub const DEFAULT_CENTS: u32 = 500;
pub const MAX_INPUT: u32 = 100_000;

fn cost(input: u32, output: u32) -> i64 {
    i64::from(input) * 100 + i64::from(output) * 500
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
    request_id: Option<&'a str>,
}

impl<'a> Reservation<'a> {
    pub async fn reserve(pool: &'a PgPool, cents: u32, max_tokens: u32, request_id: Option<&'a str>) -> Result<Self> {
        let amount = cost(MAX_INPUT, max_tokens);
        let limit = i64::from(cents) * 10_000_000;
        let mut tx = pool.begin().await?;
        if let Some(id) = request_id {
            let claim = sqlx::query(
                "INSERT INTO claude_requests AS r(request_id) VALUES($1::text::uuid) ON CONFLICT (request_id) DO UPDATE
                 SET sends=r.sends+1, sent_at=now() WHERE r.sends=0 OR r.sends=1 AND r.sent_at<now()-interval '1 hour'",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
            if claim.rows_affected() == 0 {
                let over = sqlx::query_scalar("SELECT sends>1 FROM claude_requests WHERE request_id=$1::text::uuid")
                    .bind(id)
                    .fetch_one(&mut *tx)
                    .await?;
                bail!(super::Sent { over });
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
        .ok_or_else(|| anyhow::anyhow!("Claude monthly budget exhausted"))?;
        tx.commit().await?;
        Ok(Self {
            pool,
            month,
            amount,
            request_id,
        })
    }

    pub async fn cancel(self) -> Result<()> {
        let (pool, key) = (self.pool, self.request_id);
        self.settle(0, 0).await?;
        if let Some(id) = key {
            sqlx::query("UPDATE claude_requests SET sends=sends-1 WHERE request_id=$1::text::uuid")
                .bind(id)
                .execute(pool)
                .await?;
        }
        Ok(())
    }

    pub async fn settle(self, input: u32, output: u32) -> Result<()> {
        let result = sqlx::query("UPDATE claude_budget SET nanodollars = nanodollars + $1 WHERE utc_month = $2")
            .bind(cost(input, output) - self.amount)
            .bind(self.month)
            .execute(self.pool)
            .await?;
        ensure!(result.rows_affected() == 1, "Claude budget row missing");
        Ok(())
    }
}
