//! Live order updates from Angel One: wss://tns.angelone.in/smart-order-update
//! Each message is turned into a plain sentence and passed on to the page.
//! The docs ask for a ping every 10 seconds and allow 3 connections per client code.

use crate::angel::Angel;
use crate::errors::AppError;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::{interval, sleep, Instant};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Error as WsError, Message};

const URL: &str = "wss://tns.angelone.in/smart-order-update";

fn label(code: &str) -> &'static str {
    match code {
        "AB00" => "Live order updates connected",
        "AB01" => "Order is open at the exchange",
        "AB02" => "Order cancelled",
        "AB03" => "Order rejected",
        "AB04" => "Order modified",
        "AB05" => "Order completed",
        "AB06" => "After market order received. It goes to the exchange at 9:00 AM",
        "AB07" => "After market order cancelled",
        "AB08" => "Modification of an after market order received",
        "AB09" => "Order is pending at the exchange",
        "AB10" => "Stop loss is waiting for its trigger price",
        "AB11" => "Modification is pending",
        _ => "Order update",
    }
}

fn text(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn summary(code: &str, d: &Value) -> String {
    let sym = text(d, "tradingsymbol");
    let side = text(d, "transactiontype");
    let qty = text(d, "quantity");
    let kind = text(d, "ordertype").replace('_', " ").to_lowercase();
    let mut line = format!(
        "{} {} {} ({}): {}",
        side,
        qty,
        sym,
        kind,
        label(code).to_lowercase()
    );
    let filled = text(d, "filledshares");
    let avg = text(d, "averageprice");
    if code == "AB05" && !avg.is_empty() && avg != "0" {
        line.push_str(&format!(", average price {avg}"));
    } else if !filled.is_empty() && filled != "0" && code != "AB05" {
        line.push_str(&format!(", {filled} filled so far"));
    }
    line
}

/// An order update from Kite's feed or postback, handed on as the same event an Angel One update makes.
pub fn kite_update(client: &Angel, data: &Value) {
    let order = crate::angel::kite::map_order(data);
    let filled = crate::nf(&order, "filledshares") > 0.0;
    let code = match text(data, "status").as_str() {
        "COMPLETE" => "AB05",
        "REJECTED" => "AB03",
        "CANCELLED" => "AB02",
        "TRIGGER PENDING" => "AB10",
        "OPEN" => "AB01",
        "UPDATE" if filled => "AB09",
        "UPDATE" => "AB04",
        _ => "AB09",
    };
    handle(
        client,
        &json!({"order-status": code, "orderData": order}).to_string(),
    );
}

/// An order update from Kotak Neo's stream, handed on as the same event an Angel One update makes.
pub fn kotak_update(client: &Angel, data: &Value) {
    let order = crate::angel::kotak::map_order(data);
    let code = match order["status"].as_str().unwrap_or_default() {
        "complete" => "AB05",
        "rejected" => "AB03",
        "cancelled" => "AB02",
        "trigger pending" => "AB10",
        "open" => "AB01",
        "modified" => "AB04",
        _ => "AB09",
    };
    handle(
        client,
        &json!({"order-status": code, "orderData": order}).to_string(),
    );
}

/// Kotak Neo's order stream: its own connection, opened with the session in the first message.
pub async fn run_kotak(
    client: Arc<Angel>,
    mut tokens: watch::Receiver<Option<String>>,
    connected: Arc<AtomicBool>,
) {
    let mut backoff = 2u64;
    loop {
        while tokens.borrow_and_update().is_none() {
            if tokens.changed().await.is_err() {
                return;
            }
        }
        let url = client.urls.read().await.1.clone();
        let Some(session) = client.session_info().await else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let up = |on: bool| {
            connected.store(on, Ordering::Relaxed);
            client.emit("ws", json!({"connected": on}));
        };
        let socket = match url.as_str().into_client_request() {
            Ok(req) => tokio_tungstenite::connect_async(req).await.ok(),
            Err(_) => None,
        };
        let Some((ws, _)) = socket else {
            up(false);
            client.emit("log", json!({"level": "warn", "text": "Live order updates could not connect to Kotak Neo. Trying again shortly."}));
            tokio::select! { _ = sleep(Duration::from_secs(backoff)) => {} _ = tokens.changed() => {} }
            backoff = (backoff * 2).min(30);
            continue;
        };
        let (mut tx, mut rx) = ws.split();
        // not JSON: the docs want exactly this text
        let hello = format!(
            "{{type:cn,Authorization:{},Sid:{},src:WEB}}",
            session.jwt, session.feed
        );
        if tx.send(Message::Text(hello)).await.is_err() {
            continue;
        }
        let mut ping = interval(Duration::from_secs(20));
        let mut last_seen = Instant::now();
        loop {
            tokio::select! {
                _ = ping.tick() => {
                    if last_seen.elapsed() > Duration::from_secs(70) { break; }
                    if tx.send(Message::Ping(Vec::new())).await.is_err() { break; }
                }
                m = rx.next() => match m {
                    Some(Ok(Message::Text(t))) => {
                        last_seen = Instant::now();
                        let v: Value = serde_json::from_str(&t).unwrap_or_default();
                        match v["type"].as_str() {
                            Some("cn") => { backoff = 2; up(true); }
                            Some("order") => kotak_update(&client, &v["data"]),
                            _ => {}
                        }
                    }
                    Some(Ok(Message::Ping(p))) => { last_seen = Instant::now(); let _ = tx.send(Message::Pong(p)).await; }
                    Some(Ok(Message::Pong(_))) => { last_seen = Instant::now(); }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                },
                _ = tokens.changed() => { let _ = tx.close().await; break; }
            }
        }
        up(false);
        if tokens.borrow().is_some() {
            sleep(Duration::from_secs(backoff)).await;
            backoff = (backoff * 2).min(30);
        }
    }
}

fn handle(angel: &Angel, raw: &str) {
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let code = text(&v, "order-status");
    let err = text(&v, "error-message");
    if code == "AB00" {
        angel.emit(
            "log",
            json!({"level":"info","text":"Live order updates connected."}),
        );
        return;
    }
    if code.is_empty() {
        if !err.is_empty() {
            let e = AppError::from_broker("", &err);
            angel.emit(
                "log",
                json!({"level":"warn","text": format!("{}: {}", e.title, e.message)}),
            );
        }
        return;
    }
    let d = v.get("orderData").cloned().unwrap_or(json!({}));
    let reason_raw = text(&d, "text");
    let reason = if code == "AB03" && !reason_raw.is_empty() {
        let e = AppError::from_broker("", &reason_raw);
        json!({"title": e.title, "message": e.message, "hint": e.hint, "broker": reason_raw})
    } else {
        Value::Null
    };
    angel.emit(
        "order",
        json!({
            "code": code,
            "label": label(&code),
            "summary": summary(&code, &d),
            "reason": reason,
            "order": d,
        }),
    );
}

fn explain_handshake(status: u16) -> String {
    match status {
        401 => "Live updates refused: the login token is not valid. The app will renew it and try again.".into(),
        403 => "Live updates refused: the login token has expired. Renewing it now.".into(),
        429 => "Live updates refused: this client code already has 3 live connections open. Close the other apps or tabs using order updates.".into(),
        n => format!("Live updates could not connect (server said {n}). Trying again shortly."),
    }
}

pub async fn run(
    angel: Arc<Angel>,
    mut tokens: watch::Receiver<Option<String>>,
    connected: Arc<AtomicBool>,
) {
    let mut backoff = 2u64;
    loop {
        // Wait for a login.
        let jwt = loop {
            if let Some(t) = tokens.borrow_and_update().clone() {
                break t;
            }
            if tokens.changed().await.is_err() {
                return;
            }
        };

        let mut req = match URL.into_client_request() {
            Ok(r) => r,
            Err(_) => return,
        };
        match format!("Bearer {jwt}").parse() {
            Ok(h) => {
                req.headers_mut().insert("Authorization", h);
            }
            Err(_) => return,
        }

        match tokio_tungstenite::connect_async(req).await {
            Err(e) => {
                let status = if let WsError::Http(r) = &e {
                    r.status().as_u16()
                } else {
                    0
                };
                let msg = if status > 0 {
                    explain_handshake(status)
                } else {
                    "Live updates could not connect. Check your internet. Trying again shortly."
                        .into()
                };
                angel.emit("log", json!({"level":"warn","text": msg}));
                connected.store(false, Ordering::Relaxed);
                angel.emit("ws", json!({"connected": false}));
                if status == 401 || status == 403 {
                    let _ = angel.profile().await; // renews the token if it ran out
                }
                tokio::select! {
                    _ = sleep(Duration::from_secs(backoff)) => {}
                    _ = tokens.changed() => {}
                }
                backoff = (backoff * 2).min(30);
            }
            Ok((ws, _)) => {
                backoff = 2;
                connected.store(true, Ordering::Relaxed);
                angel.emit("ws", json!({"connected": true}));
                let (mut tx, mut rx) = ws.split();
                let mut ping = interval(Duration::from_secs(10));
                let mut last_seen = Instant::now();
                loop {
                    tokio::select! {
                        _ = ping.tick() => {
                            if last_seen.elapsed() > Duration::from_secs(35) {
                                angel.emit("log", json!({"level":"warn","text":"Live updates went silent. Reconnecting."}));
                                break;
                            }
                            if tx.send(Message::Ping(Vec::new())).await.is_err() { break; }
                        }
                        m = rx.next() => match m {
                            Some(Ok(Message::Text(t))) => { last_seen = Instant::now(); handle(&angel, &t); }
                            Some(Ok(Message::Binary(b))) => { last_seen = Instant::now(); if let Ok(t) = String::from_utf8(b) { handle(&angel, &t); } }
                            Some(Ok(Message::Ping(p))) => { last_seen = Instant::now(); let _ = tx.send(Message::Pong(p)).await; }
                            Some(Ok(Message::Pong(_))) => { last_seen = Instant::now(); }
                            Some(Ok(Message::Close(_))) | None => break,
                            Some(Ok(_)) => {}
                            Some(Err(_)) => break,
                        },
                        _ = tokens.changed() => {
                            // New login token, or logged out. Drop this connection.
                            let _ = tx.close().await;
                            break;
                        }
                    }
                }
                connected.store(false, Ordering::Relaxed);
                angel.emit("ws", json!({"connected": false}));
                if tokens.borrow().is_some() {
                    angel.emit("log", json!({"level":"warn","text":"Live order updates disconnected. Reconnecting."}));
                    sleep(Duration::from_secs(2)).await;
                }
            }
        }
    }
}
