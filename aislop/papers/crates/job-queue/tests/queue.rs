//! Needs an empty PostgreSQL in TEST_DATABASE_URL.

use job_queue::{Outcome, Queue, SCHEMA};
use sqlx::{PgPool, postgres::PgPoolOptions};
use std::time::Duration;

const LEASE: Duration = Duration::from_secs(60);

/// A database where tables are temporary and seen by this one connection only, so that tests can run beside each other.
async fn database() -> PgPool {
    let url = std::env::var("TEST_DATABASE_URL").expect("TEST_DATABASE_URL names a PostgreSQL for tests");
    let mark = if url.contains('?') { '&' } else { '?' };
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&format!("{url}{mark}options=-csearch_path%3Dpg_temp"))
        .await
        .unwrap()
}

async fn queue() -> (Queue, PgPool) {
    let pool = database().await;
    (Queue::open(pool.clone()).await.unwrap(), pool)
}

async fn hurry(pool: &PgPool) {
    sqlx::query("UPDATE jobs SET due_at = now()")
        .execute(pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_job_is_there_once_and_goes_to_one_worker() {
    let (queue, _) = queue().await;
    queue.add("settle", "7").await.unwrap();
    queue.add("settle", "7").await.unwrap();
    assert!(queue.take(&["read"], LEASE).await.unwrap().is_none());
    let job = queue.take(&["settle"], LEASE).await.unwrap().unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_none());
    queue.finish(&job, Outcome::Done).await.unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_none());
}

#[tokio::test]
async fn a_priority_request_during_work_keeps_its_place_but_not_after_a_failure() {
    let (queue, pool) = queue().await;
    queue.add("read", "desk").await.unwrap();
    let running = queue.take(&["read"], LEASE).await.unwrap().unwrap();
    queue.add("read", "batch").await.unwrap();
    queue.add("read", "desk").await.unwrap();
    Queue::prioritize_in(&mut pool.acquire().await.unwrap(), "read", "desk")
        .await
        .unwrap();
    queue.finish(&running, Outcome::Done).await.unwrap();
    let next = queue.take(&["read"], LEASE).await.unwrap().unwrap();
    assert_eq!(next.key, "desk");
    queue.finish(&next, Outcome::Outage("offline".into())).await.unwrap();
    assert_eq!(queue.take(&["read"], LEASE).await.unwrap().unwrap().key, "batch");
    assert!(queue.take(&["read"], LEASE).await.unwrap().is_none());
}

#[tokio::test]
async fn work_that_is_asked_for_during_the_job_is_done_after_it() {
    let (queue, _) = queue().await;
    queue.add("settle", "7").await.unwrap();
    let job = queue.take(&["settle"], LEASE).await.unwrap().unwrap();
    queue.add("settle", "7").await.unwrap();
    queue.finish(&job, Outcome::Done).await.unwrap();
    let job = queue
        .take(&["settle"], LEASE)
        .await
        .unwrap()
        .expect("the job runs once more");
    queue.finish(&job, Outcome::Done).await.unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_none());
}

#[tokio::test]
async fn a_rejection_stops_at_once_but_a_new_request_can_retry() {
    let (queue, pool) = queue().await;
    queue.add("letter", "7").await.unwrap();
    let job = queue.take(&["letter"], LEASE).await.unwrap().unwrap();
    queue.finish(&job, Outcome::Rejected("too large".into())).await.unwrap();
    hurry(&pool).await;
    assert!(queue.take(&["letter"], LEASE).await.unwrap().is_none());
    let trouble = queue.troubles().await.unwrap().pop().unwrap();
    assert!(trouble.given_up);
    assert_eq!(trouble.tries, 1);
    queue.add("letter", "7").await.unwrap();
    assert_eq!(queue.take(&["letter"], LEASE).await.unwrap().unwrap().tries, 1);
}

#[tokio::test]
async fn an_outage_never_ends_in_giving_up_but_a_failure_does() {
    let (queue, pool) = queue().await;
    queue.add("settle", "7").await.unwrap();
    for _ in 0..20 {
        let job = queue
            .take(&["settle"], LEASE)
            .await
            .unwrap()
            .expect("the job is still tried");
        queue
            .finish(&job, Outcome::Outage("the reader is off".into()))
            .await
            .unwrap();
        hurry(&pool).await;
    }
    for _ in 0..5 {
        let job = queue
            .take(&["settle"], LEASE)
            .await
            .unwrap()
            .expect("the job is still tried");
        queue
            .finish(&job, Outcome::Failed("the file is broken".into()))
            .await
            .unwrap();
        hurry(&pool).await;
    }
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_none());
    let troubles = queue.troubles().await.unwrap();
    assert_eq!(
        (troubles.len(), troubles[0].given_up, troubles[0].error.as_str()),
        (1, true, "the file is broken")
    );
    // A search does not bring it back, a person does.
    queue.ensure("settle", "7").await.unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_none());
    queue.add("settle", "7").await.unwrap();
    assert_eq!(queue.take(&["settle"], LEASE).await.unwrap().unwrap().tries, 1);
}

#[tokio::test]
async fn a_job_whose_worker_died_is_taken_by_the_next_and_given_up_when_it_kills_them_all() {
    let (queue, _) = queue().await;
    queue.add("settle", "7").await.unwrap();
    let first = queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
    let second = queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
    assert_eq!(second.tries, 2);
    // The first one was only slow. What it reports does not count any more.
    queue.finish(&first, Outcome::Done).await.unwrap();
    for _ in 0..3 {
        queue
            .take(&["settle"], Duration::ZERO)
            .await
            .unwrap()
            .expect("five tries");
    }
    assert!(queue.take(&["settle"], Duration::ZERO).await.unwrap().is_none());
    assert!(queue.troubles().await.unwrap()[0].given_up);
}

#[tokio::test]
async fn a_request_after_the_lease_survives_the_slow_worker() {
    let (queue, _) = queue().await;
    queue.add("settle", "7").await.unwrap();
    let slow = queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
    queue.add("settle", "7").await.unwrap();
    queue.finish(&slow, Outcome::Done).await.unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_some());
}

#[tokio::test]
async fn an_old_claim_says_nothing_about_a_job_that_was_asked_for_again() {
    let (queue, pool) = queue().await;
    queue.add("settle", "7").await.unwrap();
    let slow = queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
    let second = queue.take(&["settle"], LEASE).await.unwrap().unwrap();
    queue.finish(&second, Outcome::Done).await.unwrap();
    queue.add("settle", "7").await.unwrap();
    queue.take(&["settle"], LEASE).await.unwrap().unwrap();
    queue.finish(&slow, Outcome::Done).await.unwrap();
    let jobs: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(jobs, 1, "the third worker may still die, and then the job is needed");
}

#[tokio::test]
async fn a_new_request_gets_all_tries_after_workers_died() {
    let (queue, _) = queue().await;
    queue.add("settle", "7").await.unwrap();
    for _ in 0..5 {
        queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
    }
    queue.add("settle", "7").await.unwrap();
    assert_eq!(queue.take(&["settle"], LEASE).await.unwrap().unwrap().tries, 1);
}

#[tokio::test]
async fn a_request_during_the_last_try_gets_all_tries_however_that_one_ends() {
    let ends: [Option<fn() -> Outcome>; 4] = [
        // The process dies.
        None,
        Some(|| Outcome::Outage("the reader is off".into())),
        Some(|| Outcome::Failed("the file is broken".into())),
        Some(|| Outcome::More),
    ];
    for end in ends {
        for expired in [false, true] {
            let (queue, pool) = queue().await;
            queue.add("settle", "7").await.unwrap();
            for _ in 0..4 {
                queue.take(&["settle"], Duration::ZERO).await.unwrap().unwrap();
            }
            let last = queue.take(&["settle"], LEASE).await.unwrap().unwrap();
            let expire = async || {
                sqlx::query("UPDATE jobs SET taken_until = now() - interval '1 second'")
                    .execute(&pool)
                    .await
                    .unwrap();
            };
            if expired {
                expire().await;
            }
            queue.add("settle", "7").await.unwrap();
            match end {
                Some(end) => queue.finish(&last, end()).await.unwrap(),
                None => expire().await,
            }
            let next = queue.take(&["settle"], LEASE).await.unwrap();
            assert_eq!(next.map(|job| job.tries), Some(1));
        }
    }
}

#[tokio::test]
async fn a_known_job_can_get_all_its_tries_again() {
    let (queue, pool) = queue().await;
    let retry = async || {
        let mut connection = pool.acquire().await.unwrap();
        Queue::retry_in(&mut connection, "read", "7").await.unwrap();
    };
    retry().await;
    assert!(
        queue.take(&["read"], LEASE).await.unwrap().is_none(),
        "nobody asked for it before"
    );
    queue.add("read", "7").await.unwrap();
    for _ in 0..5 {
        queue.take(&["read"], Duration::ZERO).await.unwrap().unwrap();
    }
    assert!(queue.take(&["read"], LEASE).await.unwrap().is_none());
    assert!(queue.troubles().await.unwrap()[0].given_up);
    retry().await;
    assert_eq!(queue.take(&["read"], LEASE).await.unwrap().unwrap().tries, 1);
}

#[tokio::test]
async fn a_job_can_be_a_part_of_a_change() {
    let (queue, pool) = queue().await;
    for kept in [false, true] {
        let mut change = pool.begin().await.unwrap();
        Queue::add_in(&mut change, "settle", "7").await.unwrap();
        if kept {
            change.commit().await.unwrap();
        } else {
            change.rollback().await.unwrap();
        }
        assert_eq!(queue.take(&["settle"], LEASE).await.unwrap().is_some(), kept);
    }
}

#[tokio::test]
async fn a_job_is_kept_for_as_long_as_somebody_works_on_it() {
    let (queue, _) = queue().await;
    queue.add("read", "7").await.unwrap();
    let lease = Duration::from_millis(300);
    let working = tokio::spawn({
        let queue = queue.clone();
        async move { queue.work(&["read"], lease, |_| std::future::pending()).await }
    });
    tokio::time::sleep(lease * 4).await;
    assert!(queue.take(&["read"], LEASE).await.unwrap().is_none());
    // The process dies.
    working.abort();
    tokio::time::sleep(lease * 2).await;
    assert!(queue.take(&["read"], LEASE).await.unwrap().is_some());
}

#[tokio::test]
async fn an_app_can_make_the_table_itself() {
    let pool = database().await;
    let queue = Queue::new(pool.clone());
    assert!(
        queue.add("settle", "7").await.is_err(),
        "the queue made a table that nobody asked for"
    );
    sqlx::raw_sql(SCHEMA).execute(&pool).await.unwrap();
    queue.add("settle", "7").await.unwrap();
    assert!(queue.take(&["settle"], LEASE).await.unwrap().is_some());
}
