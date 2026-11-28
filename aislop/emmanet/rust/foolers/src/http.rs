//! A polite blocking HTTP client: a generic User-Agent, at most `per_host` requests in flight
//! per host, an optional minimum gap between request starts per host, retries with backoff
//! on 429 / 5xx / transport errors (Retry-After honoured), and resumable file downloads.

use anyhow::{Context, Result, anyhow, bail};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Condvar, Mutex},
    time::{Duration, Instant},
};

/// No personal details: a project-neutral client name.
pub const USER_AGENT: &str = "emmanet-dataset-fetcher/0.1 (open-licence image research)";
const MAX_ATTEMPTS: u32 = 6;

#[derive(Default)]
struct HostState {
    active: usize,
    next_start: Option<Instant>,
}

pub struct Client {
    agent: ureq::Agent,
    per_host: usize,
    gaps: Vec<(String, Duration)>,
    state: Mutex<HashMap<String, HostState>>,
    cv: Condvar,
}

/// The host part of an URL.
pub fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

struct Slot<'a> {
    c: &'a Client,
    host: String,
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        if let Ok(mut st) = self.c.state.lock()
            && let Some(h) = st.get_mut(&self.host)
        {
            h.active = h.active.saturating_sub(1);
        }
        self.c.cv.notify_all();
    }
}

enum Outcome {
    Body(Vec<u8>),
    Retry(u16, Option<Duration>),
    Fail(u16),
}

fn backoff(attempt: u32) -> Duration {
    Duration::from_secs((2u64 << attempt.min(5)).min(60))
}

impl Client {
    /// `per_host`: concurrent requests per host (capped at 4). `gaps`: (host, minimum time
    /// between two request starts on that host), for rate-limited APIs.
    pub fn new(per_host: usize, gaps: &[(&str, Duration)]) -> Client {
        let config = ureq::Agent::config_builder()
            .user_agent(USER_AGENT)
            .timeout_global(Some(Duration::from_secs(120)))
            .http_status_as_error(false)
            .max_redirects(5)
            .build();
        Client {
            agent: config.into(),
            per_host: per_host.clamp(1, 4),
            gaps: gaps.iter().map(|(h, d)| ((*h).to_owned(), *d)).collect(),
            state: Mutex::new(HashMap::new()),
            cv: Condvar::new(),
        }
    }

    fn acquire(&self, url: &str) -> Result<Slot<'_>> {
        let h = host(url).to_owned();
        let gap = self.gaps.iter().find(|(g, _)| *g == h).map(|(_, d)| *d);
        let poisoned = |_| anyhow!("HTTP client state poisoned");
        let mut st = self.state.lock().map_err(poisoned)?;
        loop {
            let now = Instant::now();
            let e = st.entry(h.clone()).or_default();
            if e.active < self.per_host {
                match e.next_start {
                    Some(t) if t > now => {
                        let wait = t - now;
                        st = self
                            .cv
                            .wait_timeout(st, wait)
                            .map_err(|_| anyhow!("HTTP client state poisoned"))?
                            .0;
                        continue;
                    }
                    _ => {
                        e.active += 1;
                        e.next_start = gap.map(|g| now + g);
                        return Ok(Slot { c: self, host: h });
                    }
                }
            }
            st = self.cv.wait(st).map_err(poisoned)?;
        }
    }

    fn once(&self, url: &str, limit: u64) -> Result<Outcome> {
        let mut resp = self
            .agent
            .get(url)
            .call()
            .with_context(|| format!("GET {url}"))?;
        let status = resp.status().as_u16();
        if status == 429 || status >= 500 {
            let after = resp
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.trim().parse::<u64>().ok())
                .map(|s| Duration::from_secs(s.clamp(1, 300)));
            return Ok(Outcome::Retry(status, after));
        }
        if !(200..300).contains(&status) {
            return Ok(Outcome::Fail(status));
        }
        let body = resp
            .body_mut()
            .with_config()
            .limit(limit)
            .read_to_vec()
            .with_context(|| format!("reading the body of {url}"))?;
        Ok(Outcome::Body(body))
    }

    /// GET with retries. Non-retryable HTTP statuses (404, 403, ...) fail at once.
    pub fn get(&self, url: &str, limit: u64) -> Result<Vec<u8>> {
        let mut attempt = 0;
        loop {
            attempt += 1;
            let res = {
                let _slot = self.acquire(url)?;
                self.once(url, limit)
            };
            let wait = match res {
                Ok(Outcome::Body(b)) => return Ok(b),
                Ok(Outcome::Fail(s)) => bail!("GET {url}: HTTP {s}"),
                Ok(Outcome::Retry(s, after)) => {
                    if attempt >= MAX_ATTEMPTS {
                        bail!("GET {url}: HTTP {s} after {attempt} attempts");
                    }
                    let w = after.unwrap_or_else(|| backoff(attempt));
                    eprintln!(
                        "[http] {} HTTP {s}, retry {attempt} in {:.0} s",
                        host(url),
                        w.as_secs_f64()
                    );
                    w
                }
                Err(e) => {
                    if attempt >= MAX_ATTEMPTS {
                        return Err(
                            e.context(format!("GET {url}: gave up after {attempt} attempts"))
                        );
                    }
                    let w = backoff(attempt);
                    eprintln!(
                        "[http] {}: {e:#}; retry {attempt} in {:.0} s",
                        host(url),
                        w.as_secs_f64()
                    );
                    w
                }
            };
            std::thread::sleep(wait);
        }
    }

    /// Download to `dest` unless it already exists (resumable runs). Writes `dest.part` and
    /// renames, so an interrupted download never leaves a truncated file. true = fetched now.
    pub fn download(&self, url: &str, dest: &Path, limit: u64) -> Result<bool> {
        if dest.metadata().is_ok_and(|m| m.len() > 0) {
            return Ok(false);
        }
        let body = self.get(url, limit)?;
        if body.is_empty() {
            bail!("GET {url}: empty body");
        }
        if let Some(dir) = dest.parent() {
            std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
        }
        let part = dest.with_extension("part");
        std::fs::write(&part, &body).with_context(|| format!("writing {}", part.display()))?;
        std::fs::rename(&part, dest).with_context(|| format!("renaming {}", part.display()))?;
        Ok(true)
    }
}

/// Run `f` over `items` on `workers` threads; returns the per-item results in order
/// (None only if a worker panicked).
pub fn parallel<T: Sync, R: Send>(
    items: &[T],
    workers: usize,
    f: impl Fn(&T) -> R + Sync,
) -> Vec<Option<R>> {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let next = AtomicUsize::new(0);
    let out: Mutex<Vec<Option<R>>> = Mutex::new((0..items.len()).map(|_| None).collect());
    std::thread::scope(|sc| {
        for _ in 0..workers.max(1) {
            sc.spawn(|| {
                loop {
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= items.len() {
                        break;
                    }
                    let r = f(&items[i]);
                    if let Ok(mut o) = out.lock() {
                        o[i] = Some(r);
                    }
                }
            });
        }
    });
    out.into_inner().unwrap_or_default()
}
