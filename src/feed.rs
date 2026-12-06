// Live prices from Angel One's market data WebSocket 2.0: wss://smartapisocket.angelone.in/smart-stream
// One connection, LTP mode only. Tokens are added and removed on the open connection as positions come and go.
// Docs: heartbeat "ping" text at least every 30 seconds, 3 connections per client code, 1000 token quota.
// Binary packets are little endian: byte 0 mode, byte 1 exchange type, bytes 2..27 token (null ended),
// bytes 43.. last traded price in paise.

use crate::angel::Angel;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tokio::sync::{watch, Notify};
use tokio::time::{interval, sleep};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Error as WsError, Message};

const URL: &str = "wss://smartapisocket.angelone.in/smart-stream";

pub fn exch_type(ex: &str) -> Option<u8> {
    Some(match ex {
        "NSE" => 1,
        "NFO" => 2,
        "BSE" => 3,
        "BFO" => 4,
        "MCX" => 5,
        _ => return None,
    })
}

fn exch_name(t: u8) -> &'static str {
    match t {
        1 => "NSE",
        2 => "NFO",
        3 => "BSE",
        4 => "BFO",
        5 => "MCX",
        _ => "",
    }
}

type Key = (u8, String);

#[derive(Default)]
pub struct FeedState {
    positions: Mutex<HashSet<Key>>,
    extra: Mutex<HashSet<Key>>,
    changed: Notify,
    last: Mutex<HashMap<Key, (f64, Instant)>>,
    pub connected: AtomicBool,
}

fn to_set(items: &[(String, String)]) -> HashSet<Key> {
    items
        .iter()
        .filter_map(|(e, t)| {
            exch_type(e)
                .filter(|_| !t.is_empty() && t != "null")
                .map(|x| (x, t.clone()))
        })
        .collect()
}

impl FeedState {
    /// Tokens of open positions. Replaces the previous list.
    pub fn set_positions(&self, items: &[(String, String)]) {
        let set = to_set(items);
        let mut g = self.positions.lock().unwrap();
        if *g != set {
            *g = set;
            self.changed.notify_one();
        }
    }

    /// Tokens the screen wants besides positions, for example the instrument on the order ticket.
    pub fn set_extra(&self, items: &[(String, String)]) {
        let set = to_set(items);
        let mut g = self.extra.lock().unwrap();
        if *g != set {
            *g = set;
            self.changed.notify_one();
        }
    }

    /// Latest streamed price, if it is fresh.
    pub fn ltp(&self, exchange: &str, token: &str) -> Option<f64> {
        let t = exch_type(exchange)?;
        let g = self.last.lock().unwrap();
        g.get(&(t, token.to_string()))
            .filter(|(_, at)| at.elapsed() < Duration::from_secs(20))
            .map(|(p, _)| *p)
    }

    fn desired(&self) -> HashSet<Key> {
        let mut s = self.positions.lock().unwrap().clone();
        s.extend(self.extra.lock().unwrap().iter().cloned());
        s
    }
}

/// Reads one price packet. Returns (exchange type, token, price in rupees).
pub fn parse_ltp(b: &[u8]) -> Option<(u8, String, f64)> {
    if b.len() < 47 {
        return None;
    }
    let ex = b[1];
    let tok_bytes = &b[2..27];
    let end = tok_bytes
        .iter()
        .position(|c| *c == 0)
        .unwrap_or(tok_bytes.len());
    let token = std::str::from_utf8(&tok_bytes[..end]).ok()?.to_string();
    let raw = i32::from_le_bytes([b[43], b[44], b[45], b[46]]);
    if token.is_empty() || raw <= 0 {
        return None;
    }
    Some((ex, token, raw as f64 / 100.0))
}

fn request_msg(action: u8, keys: &[&Key]) -> String {
    let mut by_ex: HashMap<u8, Vec<&str>> = HashMap::new();
    for (e, t) in keys {
        by_ex.entry(*e).or_default().push(t.as_str());
    }
    let list: Vec<Value> = by_ex
        .into_iter()
        .map(|(e, t)| json!({"exchangeType": e, "tokens": t}))
        .collect();
    json!({"correlationID": "exec000001", "action": action, "params": {"mode": 1, "tokenList": list}}).to_string()
}

pub async fn run(
    angel: Arc<Angel>,
    feed: Arc<FeedState>,
    mut tokens: watch::Receiver<Option<String>>,
) {
    let mut backoff = 2u64;
    let mut use_bearer = false; // the docs say "jwt token"; some setups need the Bearer prefix. Tried both.
    loop {
        let jwt = loop {
            if let Some(t) = tokens.borrow_and_update().clone() {
                break t;
            }
            if tokens.changed().await.is_err() {
                return;
            }
        };
        let (Some(sess), Some(key)) = (angel.session_info().await, angel.api_key().await) else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let mut req = match URL.into_client_request() {
            Ok(r) => r,
            Err(_) => return,
        };
        let auth = if use_bearer {
            format!("Bearer {jwt}")
        } else {
            jwt.clone()
        };
        for (k, v) in [
            ("Authorization", auth),
            ("x-api-key", key),
            ("x-client-code", sess.client.clone()),
            ("x-feed-token", sess.feed.clone()),
        ] {
            if let Ok(h) = v.parse() {
                req.headers_mut().insert(k, h);
            }
        }

        match tokio_tungstenite::connect_async(req).await {
            Err(e) => {
                feed.connected.store(false, Ordering::Relaxed);
                let status = if let WsError::Http(r) = &e {
                    r.status().as_u16()
                } else {
                    0
                };
                if status == 401 || status == 403 {
                    use_bearer = !use_bearer; // try the other way of sending the token next time
                }
                angel.emit("feedws", json!({"connected": false}));
                angel.emit("log", json!({"level": "warn", "text": if status > 0 {
                    format!("Live prices could not connect (Angel One answered {status}). Trying again shortly.")
                } else {
                    "Live prices could not connect. Trying again shortly.".to_string()
                }}));
                tokio::select! { _ = sleep(Duration::from_secs(backoff)) => {} _ = tokens.changed() => {} }
                backoff = (backoff * 2).min(30);
            }
            Ok((ws, _)) => {
                backoff = 2;
                feed.connected.store(true, Ordering::Relaxed);
                angel.emit("feedws", json!({"connected": true}));
                let (mut tx, mut rx) = ws.split();
                let mut subscribed: HashSet<Key> = HashSet::new();
                let mut ping = interval(Duration::from_secs(20));
                let mut flush = interval(Duration::from_millis(250));
                let mut dirty: HashMap<Key, f64> = HashMap::new();
                let mut last_seen = Instant::now();
                // first subscription
                let want = feed.desired();
                if !want.is_empty() {
                    let v: Vec<&Key> = want.iter().collect();
                    if tx.send(Message::Text(request_msg(1, &v))).await.is_err() {
                        continue;
                    }
                    subscribed = want;
                }
                loop {
                    tokio::select! {
                        _ = ping.tick() => {
                            if last_seen.elapsed() > Duration::from_secs(60) { break; }
                            if tx.send(Message::Text("ping".into())).await.is_err() { break; }
                        }
                        _ = feed.changed.notified() => {
                            let want = feed.desired();
                            let add: Vec<&Key> = want.difference(&subscribed).collect();
                            let del: Vec<&Key> = subscribed.difference(&want).collect();
                            if !add.is_empty() && tx.send(Message::Text(request_msg(1, &add))).await.is_err() { break; }
                            if !del.is_empty() && tx.send(Message::Text(request_msg(0, &del))).await.is_err() { break; }
                            subscribed = want;
                        }
                        _ = flush.tick() => {
                            if !dirty.is_empty() {
                                let t: Vec<Value> = dirty.drain().map(|((e, tok), p)| json!([exch_name(e), tok, p])).collect();
                                angel.emit("ticks", json!({"t": t}));
                            }
                        }
                        m = rx.next() => match m {
                            Some(Ok(Message::Binary(b))) => {
                                last_seen = Instant::now();
                                if let Some((e, tok, p)) = parse_ltp(&b) {
                                    feed.last.lock().unwrap().insert((e, tok.clone()), (p, Instant::now()));
                                    dirty.insert((e, tok), p);
                                }
                            }
                            Some(Ok(Message::Text(t))) => {
                                last_seen = Instant::now();
                                if t != "pong" {
                                    angel.emit("log", json!({"level": "warn", "text": format!("Live prices said: {t}")}));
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
                feed.connected.store(false, Ordering::Relaxed);
                angel.emit("feedws", json!({"connected": false}));
                if tokens.borrow().is_some() {
                    sleep(Duration::from_secs(2)).await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(ex: u8, token: &str, paise: i32) -> Vec<u8> {
        let mut b = vec![0u8; 51];
        b[0] = 1;
        b[1] = ex;
        b[2..2 + token.len()].copy_from_slice(token.as_bytes());
        b[43..47].copy_from_slice(&paise.to_le_bytes());
        b
    }

    #[test]
    fn reads_an_ltp_packet() {
        let (e, t, p) = parse_ltp(&packet(2, "42762", 12345)).unwrap();
        assert_eq!((e, t.as_str()), (2, "42762"));
        assert!((p - 123.45).abs() < 1e-9);
    }

    #[test]
    fn rejects_short_or_empty_packets() {
        assert!(parse_ltp(&[1, 2, 3]).is_none());
        assert!(parse_ltp(&packet(2, "1", 0)).is_none());
    }

    #[test]
    fn builds_subscribe_message() {
        let k = (2u8, "42762".to_string());
        let v: Value = serde_json::from_str(&request_msg(1, &[&k])).unwrap();
        assert_eq!(v["action"], 1);
        assert_eq!(v["params"]["mode"], 1);
        assert_eq!(v["params"]["tokenList"][0]["exchangeType"], 2);
        assert_eq!(v["params"]["tokenList"][0]["tokens"][0], "42762");
    }

    #[test]
    fn exchange_codes_match_the_docs() {
        assert_eq!(
            [
                exch_type("NSE"),
                exch_type("NFO"),
                exch_type("BSE"),
                exch_type("BFO"),
                exch_type("MCX")
            ],
            [Some(1), Some(2), Some(3), Some(4), Some(5)]
        );
    }
}
