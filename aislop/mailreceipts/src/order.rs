//! Work on many cores whose results arrive in the order of the work, with only a few waiting at any time.

use anyhow::{Context, Result};
use std::{
    collections::VecDeque,
    sync::{
        Mutex, PoisonError,
        mpsc::{Sender, channel},
    },
};

/// Only `work` runs on other threads.
pub fn in_order<T: Send, R: Send>(
    threads: usize,
    items: impl Iterator<Item = Result<T>>,
    work: impl Fn(T) -> R + Sync,
    mut sink: impl FnMut(R) -> Result<()>,
) -> Result<()> {
    let threads = threads.max(1);
    let (give, take) = channel::<(T, Sender<R>)>();
    let take = Mutex::new(take);
    std::thread::scope(|scope| {
        for _ in 0..threads {
            scope.spawn(|| {
                loop {
                    let next = take.lock().unwrap_or_else(PoisonError::into_inner).recv();
                    let Ok((item, done)) = next else { return };
                    // Nobody listens any more after an error.
                    let _ = done.send(work(item));
                }
            });
        }
        // Moved in here so that it closes at the end, which ends the threads.
        let give = give;
        let mut line = VecDeque::new();
        let mut items = items.fuse();
        loop {
            let next = items.next().transpose()?;
            let over = next.is_none();
            if let Some(item) = next {
                let (done, result) = channel();
                give.send((item, done)).ok().context("No worker is left")?;
                line.push_back(result);
            }
            while line.len() > if over { 0 } else { threads * 2 } {
                let result = line.pop_front().context("Nothing waits")?;
                sink(result.recv().context("A worker stopped early")?)?;
            }
            if over {
                return Ok(());
            }
        }
    })
}
