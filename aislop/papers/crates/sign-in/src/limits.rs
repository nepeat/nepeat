use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::IpAddr,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, SemaphorePermit};

const MINUTE: Duration = Duration::from_secs(60);
const MOST_VISITORS: usize = 16_384;

/// Only used when a visitor's allowance is gone. A match permits the usual database check, never access by itself.
#[derive(Default)]
pub struct Issued(tokio::sync::Mutex<Option<Snapshot>>);

struct Snapshot {
    until: Instant,
    hashes: HashSet<Vec<u8>>,
}

impl Issued {
    pub async fn contains(&self, digest: &[u8], pool: &sqlx::PgPool, active: &'static str) -> sqlx::Result<bool> {
        let mut known = self.0.lock().await;
        if let Some(Snapshot { until, hashes }) = &*known
            && *until > Instant::now()
        {
            return Ok(hashes.contains(digest));
        }
        let hashes: HashSet<Vec<u8>> = sqlx::query_scalar(active)
            .bind(MOST_VISITORS as i64)
            .fetch_all(pool)
            .await?
            .into_iter()
            .collect();
        let found = hashes.contains(digest);
        *known = Some(Snapshot {
            until: Instant::now() + MINUTE,
            hashes,
        });
        Ok(found)
    }

    pub async fn add(&self, token: &str) {
        if let Some(Snapshot { until, hashes }) = self.0.lock().await.as_mut()
            && *until > Instant::now()
        {
            if hashes.len() >= MOST_VISITORS {
                *until = Instant::now();
            } else {
                hashes.insert(crate::hash(token));
            }
        }
    }
}

/// Whoever has an IPv6 address has a whole network of them, so that counts as one.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) enum Visitor {
    V4([u8; 4]),
    V6([u16; 4]),
    Program(i64),
    Unknown,
}

impl From<IpAddr> for Visitor {
    fn from(address: IpAddr) -> Self {
        match address.to_canonical() {
            IpAddr::V4(address) => Self::V4(address.octets()),
            IpAddr::V6(address) => {
                let [a, b, c, d, ..] = address.segments();
                Self::V6([a, b, c, d])
            }
        }
    }
}

/// Counts what each visitor does in a minute.
pub(crate) struct Visits {
    most: u32,
    counted: Mutex<Counted>,
}

#[derive(Default)]
struct Counted {
    visits: HashMap<Visitor, u32>,
    /// The first of them ends first.
    minutes: VecDeque<(Instant, Visitor)>,
}

impl Counted {
    fn forget(&mut self, now: Instant) {
        while self.minutes.front().is_some_and(|(until, _)| *until <= now) {
            self.drop_first();
        }
    }

    fn drop_first(&mut self) {
        if let Some((_, visitor)) = self.minutes.pop_front() {
            self.visits.remove(&visitor);
        }
    }
}

impl Visits {
    pub fn new(most: u32) -> Self {
        Self {
            most,
            counted: Mutex::default(),
        }
    }

    pub fn is_full(&self, visitor: Visitor) -> bool {
        self.is_full_at(visitor, Instant::now())
    }

    /// Counts one more, or says that it is too much.
    pub fn enter(&self, visitor: Visitor) -> bool {
        self.enter_at(visitor, Instant::now())
    }

    fn is_full_at(&self, visitor: Visitor, now: Instant) -> bool {
        let mut counted = self.counted.lock().unwrap_or_else(|lock| lock.into_inner());
        counted.forget(now);
        counted.visits.get(&visitor).is_some_and(|count| *count >= self.most)
    }

    fn enter_at(&self, visitor: Visitor, now: Instant) -> bool {
        let mut counted = self.counted.lock().unwrap_or_else(|lock| lock.into_inner());
        counted.forget(now);
        if let Some(count) = counted.visits.get_mut(&visitor) {
            let has_room = *count < self.most;
            *count += u32::from(has_room);
            return has_room;
        }
        if counted.visits.len() >= MOST_VISITORS {
            counted.drop_first();
        }
        counted.visits.insert(visitor, 1);
        counted.minutes.push_back((now + MINUTE, visitor));
        true
    }
}

const AT_ONCE: usize = 4;
const IN_LINE: usize = 40;
const PER_MINUTE: u32 = 30;

/// For addresses that answer without a session. Each of their questions costs the provider and the database something, so
/// all of them together get a few at a time with a short line, and each visitor so many a minute.
pub(crate) struct Limit {
    visits: Visits,
    inside: Semaphore,
    working: Semaphore,
}

impl Limit {
    pub fn new() -> Self {
        Self {
            visits: Visits::new(PER_MINUTE),
            inside: Semaphore::new(AT_ONCE + IN_LINE),
            working: Semaphore::new(AT_ONCE),
        }
    }

    /// A place to keep while working, or nothing when there is none.
    pub async fn turn(&self, visitor: Visitor) -> Option<[SemaphorePermit<'_>; 2]> {
        let inside = self.inside.try_acquire().ok()?;
        if !self.visits.enter(visitor) {
            return None;
        }
        Some([inside, self.working.acquire().await.ok()?])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn visitor(address: &str) -> Visitor {
        address.parse::<IpAddr>().unwrap().into()
    }

    #[test]
    fn a_network_of_ipv6_and_both_forms_of_ipv4_count_as_one() {
        assert_eq!(visitor("2001:db8:1:2::1"), visitor("2001:db8:1:2:ffff:ffff:ffff:ffff"));
        assert_ne!(visitor("2001:db8:1:2::1"), visitor("2001:db8:1:3::1"));
        assert_eq!(visitor("::ffff:192.0.2.1"), visitor("192.0.2.1"));
        assert_ne!(visitor("192.0.2.1"), visitor("192.0.2.2"));
    }

    #[test]
    fn each_visitor_has_so_many_a_minute() {
        let visits = Visits::new(2);
        let (a, b) = (visitor("192.0.2.1"), visitor("192.0.2.2"));
        let start = Instant::now();
        assert!(!visits.is_full_at(a, start));
        assert_eq!(
            [a, a, a, b].map(|visitor| visits.enter_at(visitor, start)),
            [true, true, false, true]
        );
        assert!(visits.is_full_at(a, start) && !visits.is_full_at(b, start));
        let later = start + MINUTE;
        assert!(!visits.is_full_at(a, later) && visits.enter_at(a, later));
        assert_eq!(visits.counted.lock().unwrap().visits.len(), 1);
    }

    #[test]
    fn many_visitors_do_not_fill_the_memory() {
        let visits = Visits::new(1);
        for i in 0..MOST_VISITORS as u32 + 100 {
            assert!(visits.enter(IpAddr::V4(i.into()).into()));
        }
        let counted = visits.counted.lock().unwrap();
        assert_eq!(
            (counted.visits.len(), counted.minutes.len()),
            (MOST_VISITORS, MOST_VISITORS)
        );
        assert!(!counted.visits.contains_key(&visitor("0.0.0.0")));
    }

    #[tokio::test]
    async fn a_few_work_at_once_with_a_short_line() {
        let limit = Arc::new(Limit::new());
        let turn = |i: usize| {
            let limit = limit.clone();
            tokio::spawn(async move { limit.turn(Visitor::V4([1, 1, 1, i as u8])).await.map(drop).is_some() })
        };
        let mut working = vec![];
        for i in 0..AT_ONCE {
            working.push(limit.turn(Visitor::V4([1, 1, 2, i as u8])).await.unwrap());
        }
        let line: Vec<_> = (0..IN_LINE).map(turn).collect();
        while limit.inside.available_permits() > 0 {
            tokio::task::yield_now().await;
        }
        assert!(!turn(200).await.unwrap());
        line[0].abort();
        while limit.inside.available_permits() == 0 {
            tokio::task::yield_now().await;
        }
        drop(working);
        for (i, waiting) in line.into_iter().enumerate().skip(1) {
            assert!(waiting.await.unwrap(), "{i}");
        }
        assert!(turn(200).await.unwrap());
        assert_eq!(
            (limit.inside.available_permits(), limit.working.available_permits()),
            (AT_ONCE + IN_LINE, AT_ONCE)
        );
    }
}
