//! Watches the stop losses of every logged in account all the time, whether or not a page is open: every few
//! seconds, and again soon after any order does something. A finding counts once two checks in a row see it, so a
//! stop loss that is just being placed is not reported as missing.

use crate::App;
use axum::extract::State;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::broadcast::error::RecvError;

const EVERY: Duration = Duration::from_secs(6);
/// given to the stop loss watcher to place its order before the account is looked at again
const SETTLE: Duration = Duration::from_millis(1500);
/// how long a finding has to stand before it counts
const STANDS: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Watched(Mutex<Last>);

#[derive(Default)]
struct Last {
    at: Option<Instant>,
    positions: Vec<Value>,
    issues: Vec<Value>,
    error: Option<Value>,
    /// when each finding standing now was first seen
    since: HashMap<String, Instant>,
}

impl Watched {
    /// Whether a reading has come in within this long.
    fn read_within(&self, age: Duration) -> bool {
        self.0
            .lock()
            .unwrap()
            .at
            .is_some_and(|at| at.elapsed() < age)
    }

    /// Takes in a reading of the account: the screen's own reads land here too, so the broker is not asked twice.
    pub fn put(&self, book: &Value) {
        let mut last = self.0.lock().unwrap();
        let key = |i: &Value| {
            let title = i["title"].as_str().unwrap_or_default();
            // a count at the front of a title going up is not a new finding
            let title = title.trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ');
            format!("{}|{title}", i["symbol"].as_str().unwrap_or_default())
        };
        let found = book["issues"].as_array().cloned().unwrap_or_default();
        let now = Instant::now();
        let since: HashMap<String, Instant> = found
            .iter()
            .map(|i| (key(i), *last.since.get(&key(i)).unwrap_or(&now)))
            .collect();
        last.issues = found
            .into_iter()
            .map(|mut i| {
                i["confirmed"] = json!(since[&key(&i)].elapsed() >= STANDS);
                i
            })
            .collect();
        last.since = since;
        last.positions = book["positions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["open"] == true)
            .cloned()
            .collect();
        last.error = None;
        last.at = Some(Instant::now());
    }

    /// The last reading is kept, marked as not current: "not checked" must never look like "all is well".
    fn failed(&self, error: Value) {
        self.0.lock().unwrap().error = Some(error);
    }

    fn clear(&self) {
        *self.0.lock().unwrap() = Last::default();
    }

    pub fn snapshot(&self) -> Value {
        let l = self.0.lock().unwrap();
        json!({
            "age": l.at.map(|t| t.elapsed().as_secs()), "positions": l.positions,
            "issues": l.issues, "error": l.error,
        })
    }
}

pub async fn keep(a: Arc<App>) {
    let mut rx = a.angel.events.subscribe();
    let mut tick = tokio::time::interval(EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        // how recent a reading makes this look at the account needless
        let mut enough = EVERY - Duration::from_secs(1);
        tokio::select! {
            _ = tick.tick() => {}
            event = rx.recv() => match event {
                Ok(e) if e.contains("\"type\":\"order\"") => {
                    tokio::time::sleep(SETTLE).await;
                    while rx.try_recv().is_ok() {}
                    enough = SETTLE / 2;
                }
                Ok(_) | Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            },
        }
        if a.angel.session_info().await.is_none() {
            a.screen.clear();
            continue;
        }
        // the screen's own read of this account a moment ago serves
        if a.screen.read_within(enough) {
            continue;
        }
        // a good reading is taken in by `book` itself
        if let Err(e) = crate::book(State(a.clone())).await {
            a.screen.failed(crate::err_json(&e));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_finding_counts_once_it_has_stood_and_a_failed_read_keeps_the_last_one() {
        let w = Watched::default();
        let book = json!({"positions": [{"open": true, "symbol": "X"}, {"open": false, "symbol": "Y"}], "issues": [{"symbol": "X", "title": "No stop loss"}]});
        w.put(&book);
        w.put(&book);
        assert_eq!(w.snapshot()["issues"][0]["confirmed"], false);
        for at in w.0.lock().unwrap().since.values_mut() {
            *at -= STANDS;
        }
        w.put(&book);
        assert_eq!(w.snapshot()["issues"][0]["confirmed"], true);
        w.failed(json!({"title": "no answer"}));
        let s = w.snapshot();
        assert_eq!(
            (
                s["positions"].as_array().unwrap().len(),
                s["error"]["title"].as_str()
            ),
            (1, Some("no answer"))
        );
    }
}
