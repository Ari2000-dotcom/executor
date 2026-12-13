//! Each account's funds, kept up to date by its order updates, so the margin check has the figure in hand.
//! The order feed says nothing about money: it says that something happened, and the funds are read again at once.

use crate::App;
use serde_json::{json, Value};
use std::sync::{atomic::Ordering, Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast::error::RecvError;

/// Prices move the figure even when no order does, so it is never used older than this.
const GOOD_FOR: Duration = Duration::from_secs(15);
/// How often it is read while nothing is happening.
const EVERY: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Money {
    inner: Mutex<Inner>,
}

#[derive(Default)]
struct Inner {
    /// when it was asked for, and what came back
    funds: Option<(Instant, Value)>,
    /// the last time something happened that moves money
    changed: Option<Instant>,
}

impl Money {
    pub fn changed(&self) {
        self.inner.lock().unwrap().changed = Some(Instant::now());
    }

    fn put(&self, asked: Instant, funds: Value) {
        self.inner.lock().unwrap().funds = Some((asked, funds));
    }

    /// Whether an order has done anything since `when`.
    pub fn changed_since(&self, when: Instant) -> bool {
        self.inner
            .lock()
            .unwrap()
            .changed
            .is_some_and(|c| c >= when)
    }

    /// The funds, only if they were asked for after the last change and not long ago.
    fn current(&self) -> Option<Value> {
        let i = self.inner.lock().unwrap();
        let (asked, funds) = i.funds.as_ref()?;
        (asked.elapsed() < GOOD_FOR && i.changed.is_none_or(|c| *asked > c)).then(|| funds.clone())
    }
}

/// The funds to judge an order by: the ones in hand while the order feed is connected, otherwise read now.
pub async fn funds(a: &App) -> Result<Value, crate::errors::AppError> {
    if a.ws_up.load(Ordering::Relaxed) {
        if let Some(f) = a.money.current() {
            return Ok(f);
        }
    }
    let asked = Instant::now();
    let f = a.angel.funds().await?;
    a.money.put(asked, f.clone());
    Ok(f)
}

/// Whether an event means the money may have moved: an order did something, or the feed dropped or came back.
fn moves_money(event: &str) -> bool {
    // looked for in the text: live prices come down the same channel and are not worth unpacking here
    event.contains("\"type\":\"order\"") || event.contains("\"type\":\"ws\"")
}

/// Reads the funds again the moment an order update arrives, for as long as the account exists.
pub async fn keep(a: Arc<App>) {
    let mut rx = a.angel.events.subscribe();
    let mut tick = tokio::time::interval(EVERY);
    loop {
        let mut order = tokio::select! {
            event = rx.recv() => match event {
                Ok(e) if moves_money(&e) => true,
                Ok(_) => continue,
                Err(RecvError::Lagged(_)) => true,
                Err(RecvError::Closed) => return,
            },
            _ = tick.tick() => false,
        };
        // a burst of updates (a split order, many legs) is one read, not one each
        while let Ok(e) = rx.try_recv() {
            order |= moves_money(&e);
        }
        if order {
            a.money.changed();
        }
        if a.angel.session_info().await.is_none() {
            continue;
        }
        // a failed read is not reported here: whoever needs the figure next reads it and says why
        let asked = Instant::now();
        if let Ok(f) = a.angel.funds().await {
            a.money.put(asked, f);
            if order {
                a.angel.emit("funds", json!({}));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn funds_read_before_an_order_update_are_not_used_after_it() {
        let m = Money::default();
        m.put(Instant::now(), json!({"net": 1}));
        assert!(m.current().is_some());
        std::thread::sleep(Duration::from_millis(20));
        m.changed();
        assert!(m.current().is_none());
        std::thread::sleep(Duration::from_millis(20));
        m.put(Instant::now(), json!({"net": 2}));
        assert_eq!(m.current().unwrap()["net"], 2);
    }
}
