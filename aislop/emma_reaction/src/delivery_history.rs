//! Skip concurrent deliveries and remember the most recent successful uploads.
use std::{
    collections::{HashSet, VecDeque},
    sync::{Arc, Mutex},
};

use tokio::sync::{OwnedSemaphorePermit, Semaphore, TryAcquireError};

type Event = (String, String);
const HISTORY_LIMIT: usize = 4096;

#[derive(Default)]
pub(crate) struct DeliveryHistory {
    // Every pending reservation and every event in the completion queue.
    known: HashSet<Event>,
    completed: VecDeque<Event>,
}

pub(crate) struct Reservation {
    history: Arc<Mutex<DeliveryHistory>>,
    event: Option<Event>,
    _permit: OwnedSemaphorePermit,
}

impl DeliveryHistory {
    pub(crate) fn reserve(
        history: &Arc<Mutex<Self>>,
        event: Option<Event>,
        slots: &Arc<Semaphore>,
    ) -> Result<Option<Reservation>, TryAcquireError> {
        let mut state = history.lock().unwrap();
        if event.as_ref().is_some_and(|id| state.known.contains(id)) {
            return Ok(None);
        }
        let permit = Arc::clone(slots).try_acquire_owned()?;
        if let Some(id) = &event {
            state.known.insert(id.clone());
        }
        Ok(Some(Reservation {
            history: Arc::clone(history),
            event,
            _permit: permit,
        }))
    }
}

impl Reservation {
    pub(crate) fn complete(mut self) {
        let Some(event) = self.event.take() else {
            return;
        };
        let mut history = self.history.lock().unwrap();
        history.completed.push_back(event);
        if history.completed.len() > HISTORY_LIMIT {
            let oldest = history.completed.pop_front().unwrap();
            history.known.remove(&oldest);
        }
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        // Busy, failed, panicked, or cancelled deliveries may be retried.
        if let Some(event) = &self.event {
            self.history.lock().unwrap().known.remove(event);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retries_and_completions_keep_independent_lifetimes() {
        let history = Arc::default();
        let slots = Arc::new(Semaphore::new(2));
        let key = |id: &str| Some(("cam".into(), id.into()));
        let held = slots.clone().try_acquire_many_owned(2).unwrap();
        assert!(DeliveryHistory::reserve(&history, key("pending"), &slots).is_err());
        drop(held);
        let reserve = |id: &str| DeliveryHistory::reserve(&history, key(id), &slots).unwrap();
        let pending = reserve("pending").unwrap();
        assert!(reserve("pending").is_none());
        for i in 0..=HISTORY_LIMIT {
            reserve(&i.to_string()).unwrap().complete();
        }
        assert!(reserve("pending").is_none());
        assert!(reserve("0").is_some());
        assert!(reserve(&HISTORY_LIMIT.to_string()).is_none());
        drop(pending);
        assert!(reserve("pending").is_some());
    }
}
