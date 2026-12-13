//! Sends a basket from the server, as fast as the broker's order limit allows.
//! Everything is checked first: each order, and the margin for all of them together. Then every buy goes at once,
//! and every sell goes at once the moment the order updates say the buys have filled.

use crate::{errors::AppError, margin, market, App, R};
use axum::{extract::State, Json};
use futures_util::future::{join_all, BoxFuture};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::broadcast::{self, error::RecvError};

pub const MOST_LEGS: usize = 24;
/// How long a margin check made ahead of Send may be relied on.
const CLEARED_FOR: Duration = Duration::from_secs(10);
/// How long the buys are given to fill before the sells are held back.
const FILL_WAIT: Duration = Duration::from_secs(20);

#[derive(Deserialize)]
pub struct Body {
    pub orders: Vec<Value>,
}

struct Leg {
    order: Value,
    sl: Option<Value>,
    checked: Value,
}

fn text(v: &Value, k: &str) -> String {
    v[k].as_str().map(str::to_string).unwrap_or_default()
}

fn outcome(state: &str, words: String) -> Value {
    json!({"state": state, "text": words})
}

/// Every market leg needs a price before anything is sent. The prices are read together here, so the legs do not
/// queue for them one by one.
async fn priced(a: &App, legs: &[Leg]) -> Result<(), AppError> {
    let orders: Vec<&Value> = legs
        .iter()
        .map(|l| &l.order)
        .filter(|o| text(o, "ordertype") == "MARKET")
        .collect();
    market::read_quotes(a, &orders).await;
    for order in orders {
        crate::market::as_limit(a, order).await?;
    }
    Ok(())
}

/// Every order of a basket checked as a single order would be.
async fn prepare(a: &App, orders: Vec<Value>) -> Result<Vec<Leg>, AppError> {
    if orders.is_empty() || orders.len() > MOST_LEGS {
        return Err(AppError::input(format!(
            "A basket holds 1 to {MOST_LEGS} orders."
        )));
    }
    let mut legs = vec![];
    for mut order in orders {
        let sl = order
            .as_object_mut()
            .and_then(|o| o.remove("sl"))
            .filter(|v| v.is_object());
        let checked = crate::validate(a, &order, sl.as_ref())
            .await
            .map_err(|mut e| {
                e.message = format!("{}: {}", text(&order, "tradingsymbol"), e.message);
                e
            })?;
        legs.push(Leg { order, sl, checked });
    }
    Ok(legs)
}

fn key_of(legs: &[Leg]) -> String {
    format!(
        "basket|{}",
        legs.iter()
            .map(|l| crate::order_key(&l.order))
            .collect::<Vec<_>>()
            .join(";")
    )
}

/// The margin for all the legs together, the sells counted after the buys.
async fn margin_of(a: &App, legs: &[Leg]) -> Result<Value, AppError> {
    let mut checked: Vec<Value> = legs.iter().map(|l| l.checked.clone()).collect();
    checked.sort_by_key(|l| text(l, "transactiontype") == "SELL");
    margin::check(a, &checked).await
}

/// Run while the review box is open, so that pressing Send does not have to wait for the broker's margin figure.
/// Sends nothing.
pub async fn check(State(a): State<Arc<App>>, Json(body): Json<Body>) -> R {
    let asked = Instant::now();
    let legs = prepare(&a, body.orders).await?;
    // the connections the first burst of orders will need are opened now, not when Send is pressed
    let broker = a.angel.clone();
    let burst = legs.len().min(9);
    tokio::spawn(async move { broker.warm_many(burst).await });
    // their prices stream from now, so Send does not have to ask for them
    let live: Vec<(String, String)> = legs
        .iter()
        .map(|l| (text(&l.order, "exchange"), text(&l.order, "symboltoken")))
        .collect();
    a.feed.set_extra(&live);
    let figures = margin_of(&a, &legs).await;
    // a basket being sent holds this: what it was cleared with is not to be touched
    if let Ok(mut cleared) = a.basket.try_lock() {
        *cleared = figures.is_ok().then(|| (asked, key_of(&legs)));
    }
    crate::ok(figures?)
}

pub async fn send(State(a): State<Arc<App>>, Json(body): Json<Body>) -> R {
    let began = Instant::now();
    let Ok(mut one) = a.basket.clone().try_lock_owned() else {
        return Err(AppError::input(
            "A basket is still being sent on this account. Nothing was sent.",
        ));
    };
    let legs = prepare(&a, body.orders).await?;
    priced(&a, &legs).await?;
    // the same basket twice within 10 seconds is a double click
    let key = key_of(&legs);
    {
        let mut recent = a.recent.lock().unwrap();
        recent.retain(|(at, _)| at.elapsed() < Duration::from_secs(10));
        if recent.iter().any(|(_, k)| *k == key) {
            return Err(AppError::new(
                409,
                "DUPLICATE",
                "The same basket was just sent",
                "An identical basket went out a few seconds ago. Nothing was sent.",
                "Check the Orders page before sending it again.",
            ));
        }
        recent.push((Instant::now(), key.clone()));
    }
    // checked a moment ago for exactly these orders, with no order anywhere on the account since: go at once
    let cleared = one.take().is_some_and(|(asked, k)| {
        k == key && asked.elapsed() < CLEARED_FOR && !a.money.changed_since(asked)
    });
    if !cleared {
        if let Err(e) = margin_of(&a, &legs).await {
            a.recent.lock().unwrap().retain(|(_, k)| *k != key);
            return Err(e);
        }
    }
    // its own task: the sells still follow the buys if the browser goes away half way
    let account = a.clone();
    let running = tokio::spawn(async move {
        let _one = one;
        run(account, legs).await
    });
    let results = running.await.map_err(|_| {
        AppError::new(
            500,
            "UNKNOWN",
            "Result unknown",
            "Some orders may have been sent.",
            "Check the Orders page.",
        )
    })?;
    let sent = results.iter().filter(|r| r["state"] == "sent").count();
    crate::ok(json!({"legs": results, "sent": sent, "ms": began.elapsed().as_millis() as u64}))
}

/// Sends the legs at these places all at once and writes down what happened to each. The order numbers that
/// went, and whether every leg went whole.
async fn send_all(
    a: &Arc<App>,
    legs: &[Leg],
    which: &[usize],
    out: &mut [Value],
) -> (Vec<String>, bool) {
    a.money.changed();
    let orders: Vec<&Value> = which
        .iter()
        .map(|&i| &legs[i].order)
        .filter(|o| text(o, "ordertype") == "MARKET")
        .collect();
    market::read_quotes(a, &orders).await;
    let jobs: Vec<BoxFuture<'_, R>> = which
        .iter()
        .map(|&i| {
            Box::pin(crate::place_inner(
                a,
                legs[i].order.clone(),
                legs[i].sl.clone(),
                false,
            )) as BoxFuture<'_, R>
        })
        .collect();
    let (mut ids, mut whole) = (vec![], true);
    for (&i, result) in which.iter().zip(join_all(jobs).await) {
        out[i] = match result {
            Ok(Json(v)) => {
                let d = &v["data"];
                let these: Vec<String> = d["orders"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|o| text(o, "orderid"))
                    .collect();
                ids.extend(these.iter().cloned());
                let price = text(&d["orders"][0], "limit");
                let at = if price.is_empty() {
                    String::new()
                } else {
                    format!(" at limit {price}")
                };
                if d["error"].is_null() {
                    let mut r = outcome("sent", format!("Order {}{at}", these.join(", ")));
                    r["orders"] = json!(these);
                    r
                } else {
                    whole = false;
                    let tail = if d["unsure"] == true {
                        "may or may not have gone"
                    } else {
                        "were not sent"
                    };
                    outcome(
                        "unsure",
                        format!(
                            "{} part(s) confirmed, {} units {tail}. {}",
                            these.len(),
                            d["unsent"],
                            text(&d["error"], "message")
                        ),
                    )
                }
            }
            Err(e) => {
                whole = false;
                outcome(
                    if e.may_have_gone() {
                        "unsure"
                    } else {
                        "failed"
                    },
                    format!("{}. {}", e.title, e.message),
                )
            }
        };
    }
    (ids, whole)
}

#[derive(PartialEq, Debug)]
enum Filled {
    Yes,
    Refused,
    NotYet,
}

/// Waits for every one of these orders to fill. The order updates say so at once; the order book is read as a
/// backup in case they have dropped.
async fn wait_filled(
    a: &App,
    ids: &[String],
    rx: &mut broadcast::Receiver<String>,
    wait: Duration,
) -> Filled {
    let mut status: HashMap<String, String> = HashMap::new();
    let end = tokio::time::Instant::now() + wait;
    let poll = |after: u64| {
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(after)).await;
            a.angel.order_book_recent().await
        })
    };
    let mut book = poll(1500);
    loop {
        let of = |id: &String| status.get(id).map(String::as_str).unwrap_or("");
        if ids
            .iter()
            .any(|id| matches!(of(id), "rejected" | "cancelled"))
        {
            return Filled::Refused;
        }
        if ids.iter().all(|id| of(id) == "complete") {
            return Filled::Yes;
        }
        let mut learn = |o: &Value| {
            let s = crate::status_of(o).to_lowercase();
            // a book read a moment ago must not undo what an update has said since
            if !s.is_empty()
                && status.get(&text(o, "orderid")).map(String::as_str) != Some("complete")
            {
                status.insert(text(o, "orderid"), s);
            }
        };
        tokio::select! {
            event = rx.recv() => match event {
                Ok(e) => {
                    if let Ok(v) = serde_json::from_str::<Value>(&e) {
                        if v["type"] == "order" { learn(&v["order"]); }
                    }
                }
                // some updates were missed: the next read of the order book has them. It is not restarted here, or
                // a steady stream of updates would keep it from ever finishing
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return Filled::NotYet,
            },
            read = &mut book => {
                if let Ok(rows) = read {
                    rows.as_array().into_iter().flatten().for_each(&mut learn);
                }
                book = poll(1500);
            }
            _ = tokio::time::sleep_until(end) => return Filled::NotYet,
        }
    }
}

/// While a buy is still being re-priced the sells go on waiting for it.
fn fill_wait(a: &App) -> Duration {
    FILL_WAIT
        .max(market::rule(a).chasing_for() + Duration::from_secs(5))
        .min(Duration::from_secs(90))
}

async fn run(a: Arc<App>, legs: Vec<Leg>) -> Vec<Value> {
    let mut out = vec![Value::Null; legs.len()];
    let (buys, sells): (Vec<usize>, Vec<usize>) =
        (0..legs.len()).partition(|&i| text(&legs[i].checked, "transactiontype") == "BUY");
    let mut rx = a.angel.events.subscribe();
    let mut all_ids = vec![];
    let mut hold = None;
    if !buys.is_empty() {
        let (ids, whole) = send_all(&a, &legs, &buys, &mut out).await;
        if !sells.is_empty() {
            hold = match whole {
                false => Some("Not sent: a buy did not go through".to_string()),
                true => match wait_filled(&a, &ids, &mut rx, fill_wait(&a)).await {
                    Filled::Yes => {
                        for &i in &buys {
                            out[i]["text"] = json!(format!("Filled. {}", text(&out[i], "text")));
                        }
                        None
                    }
                    Filled::Refused => {
                        Some("Not sent: a buy was rejected or cancelled".to_string())
                    }
                    Filled::NotYet => Some(format!(
                        "Not sent: a buy had not filled after {} seconds. Check the Orders page",
                        fill_wait(&a).as_secs()
                    )),
                },
            };
        }
        all_ids.extend(ids);
    }
    match hold {
        Some(why) => sells
            .iter()
            .for_each(|&i| out[i] = outcome("held", why.clone())),
        None => all_ids.extend(send_all(&a, &legs, &sells, &mut out).await.0),
    }
    // one look at the order book for the whole basket, not one for each leg
    if !all_ids.is_empty() {
        crate::follow_up(&a, all_ids, crate::Kind::Entry);
    }
    out
}
