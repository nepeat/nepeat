//! Work that must not get lost, in a table of PostgreSQL.
//!
//! A job is a kind and a key, and there is at most one of each, so asking twice for the same work is free.
//! A job says how it ended: an outage of something it needs is waited for without an end, while a failure of the
//! job itself is tried a few times and then kept as given up, where a person can see it.

use sqlx::{FromRow, PgConnection, PgPool};
use std::{future::Future, pin::pin, sync::Arc, time::Duration};
use tokio::sync::Notify;

/// The table of the queue. An app with migrations of its own puts this into one of them and starts with [`Queue::new`].
pub const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS jobs (
    kind text NOT NULL,
    key text NOT NULL,
    due_at timestamptz NOT NULL DEFAULT now(),
    tries integer NOT NULL DEFAULT 0,
    ticket bigint NOT NULL DEFAULT 0,
    taken_until timestamptz,
    again boolean NOT NULL DEFAULT false,
    given_up boolean NOT NULL DEFAULT false,
    error text,
    added_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, key)
);
CREATE INDEX IF NOT EXISTS jobs_due ON jobs (due_at) WHERE NOT given_up;
-- Every claim has a number that no other claim ever had, also when a job was done and asked for again.
CREATE SEQUENCE IF NOT EXISTS job_tickets;
";

/// Failures before a job is given up. The pauses between them add up to about three hours.
const MOST_TRIES: i32 = 5;
const PAUSE_IN_AN_OUTAGE: Duration = Duration::from_secs(10);

#[derive(Clone)]
pub struct Queue {
    pool: PgPool,
    added: Arc<Notify>,
}

#[derive(Clone, Debug, FromRow)]
pub struct Job {
    pub kind: String,
    pub key: String,
    /// Counts from 1. Outages do not count.
    pub tries: i32,
    ticket: i64,
}

/// How a job ended.
#[derive(Debug)]
pub enum Outcome {
    Done,
    /// One part is done. The job goes behind the others that are waiting.
    More,
    Later(Duration),
    /// Something the job needs is switched off, so it is tried again until that is back.
    Outage(String),
    /// The job itself failed.
    Failed(String),
    Rejected(String),
}

/// A job that did not end well so far.
#[derive(Clone, Debug, FromRow)]
pub struct Trouble {
    pub kind: String,
    pub key: String,
    pub tries: i32,
    pub error: String,
    pub given_up: bool,
    /// In seconds since 1970.
    pub added_at: i64,
}

impl Queue {
    /// The queue in a table that is there already.
    pub fn new(pool: PgPool) -> Self {
        Self {
            pool,
            added: Arc::default(),
        }
    }

    /// The queue, with its table made when it is missing.
    pub async fn open(pool: PgPool) -> sqlx::Result<Self> {
        sqlx::raw_sql(SCHEMA).execute(&pool).await?;
        Ok(Self::new(pool))
    }

    /// Asks for work now, also when it was given up or is waiting for its next try. When the job is running, it runs once
    /// more after that, because it may have missed what is new. Every new request gets all its tries.
    pub async fn add(&self, kind: &str, key: &str) -> sqlx::Result<()> {
        Self::add_in(&mut *self.pool.acquire().await?, kind, key).await?;
        self.added.notify_waiters();
        Ok(())
    }

    /// The same as a part of a transaction, so that a change and the work that follows from it are both kept or both lost.
    /// Workers see it within a second.
    pub async fn add_in(connection: &mut PgConnection, kind: &str, key: &str) -> sqlx::Result<()> {
        // A claim counts until it is finished, also after its lease: a slow worker may still report.
        sqlx::query(
            "INSERT INTO jobs (kind, key) VALUES ($1, $2) ON CONFLICT (kind, key) DO UPDATE SET
             due_at = least(jobs.due_at, now()), again = jobs.taken_until IS NOT NULL, tries = 0, given_up = false",
        )
        .bind(kind)
        .bind(key)
        .execute(connection)
        .await
        .map(drop)
    }

    pub async fn prioritize_in(connection: &mut PgConnection, kind: &str, key: &str) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE jobs SET due_at = '-infinity' WHERE kind = $1 AND key = $2
             AND (taken_until IS NULL OR again) AND NOT given_up AND due_at <= now()",
        )
        .bind(kind)
        .bind(key)
        .execute(connection)
        .await
        .map(drop)
    }

    /// Gives a job that is known already all its tries again, now, as a part of a transaction. An unknown one stays unknown.
    pub async fn retry_in(connection: &mut PgConnection, kind: &str, key: &str) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE jobs SET due_at = least(due_at, now()), again = taken_until IS NOT NULL, tries = 0, given_up = false
             WHERE kind = $1 AND key = $2",
        )
        .bind(kind)
        .bind(key)
        .execute(connection)
        .await
        .map(drop)
    }

    /// Asks for work that a search found missing. A job that is known already keeps its pause.
    pub async fn ensure(&self, kind: &str, key: &str) -> sqlx::Result<()> {
        sqlx::query("INSERT INTO jobs (kind, key) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(kind)
            .bind(key)
            .execute(&self.pool)
            .await?;
        self.added.notify_waiters();
        Ok(())
    }

    /// The job that is due for the longest time. It is free for others again after `lease`, in case this process dies.
    pub async fn take(&self, kinds: &[&str], lease: Duration) -> sqlx::Result<Option<Job>> {
        loop {
            let job: Option<Job> = sqlx::query_as(
                "UPDATE jobs SET taken_until = now() + make_interval(secs => $2), tries = tries + 1,
                 ticket = nextval('job_tickets'), again = false WHERE (kind, key) = (
                     SELECT kind, key FROM jobs WHERE kind = ANY($1) AND NOT given_up AND due_at <= now()
                     AND (taken_until IS NULL OR taken_until < now()) ORDER BY due_at, added_at LIMIT 1 FOR UPDATE SKIP LOCKED
                 ) RETURNING kind, key, tries, ticket",
            )
            .bind(kinds)
            .bind(lease.as_secs_f64())
            .fetch_optional(&self.pool)
            .await?;
            match job {
                // Nobody reported how the last tries ended, so the job takes the whole process down with it.
                Some(job) if job.tries > MOST_TRIES => {
                    self.finish(
                        &job,
                        Outcome::Failed("the process ended while it worked on this".into()),
                    )
                    .await?;
                }
                job => return Ok(job),
            }
        }
    }

    pub async fn finish(&self, job: &Job, outcome: Outcome) -> sqlx::Result<()> {
        // The ticket is another one when somebody else took the job after the lease ran out.
        if matches!(outcome, Outcome::Done) {
            sqlx::query("DELETE FROM jobs WHERE kind = $1 AND key = $2 AND ticket = $3 AND NOT again")
                .bind(&job.kind)
                .bind(&job.key)
                .bind(job.ticket)
                .execute(&self.pool)
                .await?;
        }
        let rejected = matches!(outcome, Outcome::Rejected(_));
        let (tries, error, pause) = match outcome {
            Outcome::Done | Outcome::More => (0, None, Duration::ZERO),
            Outcome::Later(pause) => (0, None, pause),
            Outcome::Outage(error) => (job.tries - 1, Some(error), PAUSE_IN_AN_OUTAGE),
            Outcome::Failed(error) => (job.tries, Some(error), pause(job.tries)),
            Outcome::Rejected(error) => (job.tries, Some(error), Duration::ZERO),
        };
        // Whoever asked while the job was running gets all tries from now on, however this one ended.
        sqlx::query(
            "UPDATE jobs SET taken_until = NULL, error = $4, tries = CASE WHEN again THEN 0 ELSE $5 END,
             given_up = NOT again AND ($5 >= $6 OR $8),
             due_at = CASE WHEN again AND due_at = '-infinity' THEN due_at WHEN again THEN now()
                 ELSE now() + make_interval(secs => $7) END
             WHERE kind = $1 AND key = $2 AND ticket = $3",
        )
        .bind(&job.kind)
        .bind(&job.key)
        .bind(job.ticket)
        .bind(error)
        .bind(tries)
        .bind(MOST_TRIES)
        .bind(pause.as_secs_f64())
        .bind(rejected)
        .execute(&self.pool)
        .await
        .map(drop)
    }

    /// Everything that failed or waits for something that is off, the oldest first.
    pub async fn troubles(&self) -> sqlx::Result<Vec<Trouble>> {
        sqlx::query_as(
            "SELECT kind, key, tries, error, given_up, extract(epoch FROM added_at)::bigint AS added_at FROM jobs
             WHERE error IS NOT NULL ORDER BY given_up DESC, jobs.added_at",
        )
        .fetch_all(&self.pool)
        .await
    }

    /// Keeps a job for another while.
    async fn renew(&self, job: &Job, lease: Duration) -> sqlx::Result<()> {
        sqlx::query(
            "UPDATE jobs SET taken_until = now() + make_interval(secs => $4) WHERE kind = $1 AND key = $2 AND ticket = $3",
        )
        .bind(&job.kind)
        .bind(&job.key)
        .bind(job.ticket)
        .bind(lease.as_secs_f64())
        .execute(&self.pool)
        .await
        .map(drop)
    }

    /// Works on jobs of these kinds one after the other, for ever. A job can take longer than its lease, which is renewed
    /// all the while. When this process dies, the job is free for others after that time.
    pub async fn work<F, Work>(&self, kinds: &[&str], lease: Duration, work: F)
    where
        F: Fn(Job) -> Work,
        Work: Future<Output = Outcome>,
    {
        loop {
            let added = self.added.notified();
            let pause = match self.take(kinds, lease).await {
                Ok(Some(job)) => {
                    let mut work = pin!(work(job.clone()));
                    let mut renewal = tokio::time::interval(lease / 3);
                    renewal.tick().await;
                    let outcome = loop {
                        tokio::select! {
                            outcome = &mut work => break outcome,
                            _ = renewal.tick() => {
                                if let Err(error) = self.renew(&job, lease).await {
                                    eprintln!("job {} {}: it was not kept: {error}", job.kind, job.key);
                                }
                            }
                        }
                    };
                    // When the database is off now, the job is done again after its lease.
                    if let Err(error) = self.finish(&job, outcome).await {
                        eprintln!("job {} {}: its end was not noted: {error}", job.kind, job.key);
                    }
                    continue;
                }
                Ok(None) => Duration::from_secs(1),
                Err(error) => {
                    eprintln!("jobs: {error}");
                    Duration::from_secs(5)
                }
            };
            let _ = tokio::time::timeout(pause, added).await;
        }
    }
}

fn pause(tries: i32) -> Duration {
    Duration::from_secs(match tries {
        ..=1 => 15,
        2 => 120,
        3 => 1800,
        _ => 7200,
    })
}
