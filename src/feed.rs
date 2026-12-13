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
        "CDS" => 7,
        "BCD" => 8,
        "NCO" => 9,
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
        7 => "CDS",
        8 => "BCD",
        9 => "NCO",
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
    /// A price as if the feed had just brought it.
    #[cfg(test)]
    pub fn pretend_price(&self, exchange: &str, token: &str, price: f64) {
        let t = exch_type(exchange).expect("a known exchange");
        self.last
            .lock()
            .unwrap()
            .insert((t, token.to_string()), (price, Instant::now()));
    }

    pub fn ltp(&self, exchange: &str, token: &str) -> Option<f64> {
        let t = exch_type(exchange)?;
        let g = self.last.lock().unwrap();
        g.get(&(t, token.to_string()))
            .filter(|(_, at)| at.elapsed() < Duration::from_secs(20))
            .map(|(p, _)| *p)
    }

    /// Waits until there is a price to ask for. The main account connects at once; with many accounts, the others
    /// connect only when they hold something or are on screen. False when the account is being removed.
    async fn needed(&self, account: &str, tokens: &mut watch::Receiver<Option<String>>) -> bool {
        while account != "main" && self.desired().is_empty() {
            tokio::select! {
                _ = self.changed.notified() => {}
                r = tokens.changed() => if r.is_err() { return false },
            }
        }
        true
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

// ------------------------------------------------------------------ Zerodha

/// Kite's token for an instrument. The page asks for the three indices by Angel One's tokens.
fn kite_token(key: &Key) -> Option<u32> {
    match (key.0, key.1.as_str()) {
        (1, "99926000") => Some(256265), // NIFTY 50
        (1, "99926009") => Some(260105), // NIFTY BANK
        (3, "99919000") => Some(265),    // SENSEX
        _ => key.1.parse().ok(),
    }
}

/// The last price of every packet in one of Kite's binary messages: (instrument token, price).
pub fn parse_kite(b: &[u8]) -> Vec<(u32, f64)> {
    let two = |at: usize| {
        b.get(at..at + 2)
            .map(|x| u16::from_be_bytes([x[0], x[1]]) as usize)
    };
    let mut out = vec![];
    let Some(count) = two(0) else {
        return out; // the one byte heartbeat
    };
    let mut at = 2;
    for _ in 0..count {
        let Some(len) = two(at) else { break };
        at += 2;
        let Some(p) = b.get(at..at + len) else { break };
        at += len;
        if p.len() < 8 {
            continue;
        }
        let token = u32::from_be_bytes([p[0], p[1], p[2], p[3]]);
        let raw = i32::from_be_bytes([p[4], p[5], p[6], p[7]]) as f64;
        // the low byte of the token is the segment: currencies come with more decimal places
        let price = raw
            / match token & 0xff {
                3 => 10_000_000.0, // CDS
                6 => 10_000.0,     // BCD
                _ => 100.0,
            };
        if price > 0.0 {
            out.push((token, price));
        }
    }
    out
}

fn kite_messages(action: &str, tokens: &[u32]) -> Vec<String> {
    let mut out = vec![json!({"a": action, "v": tokens}).to_string()];
    if action == "subscribe" {
        out.push(json!({"a": "mode", "v": ["ltp", tokens]}).to_string());
    }
    out
}

/// Kite sends prices and order updates down one connection.
pub async fn run_kite(
    client: Arc<Angel>,
    feed: Arc<FeedState>,
    orders_up: Arc<AtomicBool>,
    mut tokens: watch::Receiver<Option<String>>,
) {
    let mut backoff = 2u64;
    loop {
        let access = loop {
            if let Some(t) = tokens.borrow_and_update().clone() {
                break t;
            }
            if tokens.changed().await.is_err() {
                return;
            }
        };
        let Some(key) = client.api_key().await else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let url = format!(
            "{}?api_key={key}&access_token={access}",
            crate::angel::kite::ws_base()
        );
        let up = |on: bool| {
            feed.connected.store(on, Ordering::Relaxed);
            orders_up.store(on, Ordering::Relaxed);
            client.emit("ws", json!({"connected": on}));
            client.emit("feedws", json!({"connected": on}));
        };
        let connected = match url.into_client_request() {
            Ok(req) => tokio_tungstenite::connect_async(req).await,
            Err(_) => return,
        };
        match connected {
            Err(e) => {
                up(false);
                let status = if let WsError::Http(r) = &e {
                    r.status().as_u16()
                } else {
                    0
                };
                client.emit("log", json!({"level": "warn", "text": if status > 0 {
                    format!("Live updates could not connect (Zerodha answered {status}). Trying again shortly.")
                } else {
                    "Live updates could not connect. Trying again shortly.".to_string()
                }}));
                if status == 401 || status == 403 {
                    let _ = client.profile().await; // logs the account out if the token has ended
                }
                tokio::select! { _ = sleep(Duration::from_secs(backoff)) => {} _ = tokens.changed() => {} }
                backoff = (backoff * 2).min(30);
            }
            Ok((ws, _)) => {
                backoff = 2;
                up(true);
                let (mut tx, mut rx) = ws.split();
                // token -> the key the rest of the app knows the instrument by
                let mut subscribed: HashMap<u32, Key> = HashMap::new();
                let mut check = interval(Duration::from_secs(10));
                let mut flush = interval(Duration::from_millis(250));
                let mut dirty: HashMap<Key, f64> = HashMap::new();
                let mut last_seen = Instant::now();
                feed.changed.notify_one();
                loop {
                    tokio::select! {
                        _ = check.tick() => {
                            if last_seen.elapsed() > Duration::from_secs(30) { break; }
                            if tx.send(Message::Ping(Vec::new())).await.is_err() { break; }
                        }
                        _ = feed.changed.notified() => {
                            let want: HashMap<u32, Key> = feed.desired().into_iter().filter_map(|k| kite_token(&k).map(|t| (t, k))).collect();
                            let add: Vec<u32> = want.keys().filter(|t| !subscribed.contains_key(t)).copied().collect();
                            let del: Vec<u32> = subscribed.keys().filter(|t| !want.contains_key(t)).copied().collect();
                            let mut out = vec![];
                            if !add.is_empty() { out.extend(kite_messages("subscribe", &add)); }
                            if !del.is_empty() { out.extend(kite_messages("unsubscribe", &del)); }
                            let mut broken = false;
                            for m in out { broken |= tx.send(Message::Text(m)).await.is_err(); }
                            if broken { break; }
                            subscribed = want;
                        }
                        _ = flush.tick() => {
                            if !dirty.is_empty() {
                                let t: Vec<Value> = dirty.drain().map(|((e, tok), p)| json!([exch_name(e), tok, p])).collect();
                                client.emit("ticks", json!({"t": t}));
                            }
                        }
                        m = rx.next() => match m {
                            Some(Ok(Message::Binary(b))) => {
                                last_seen = Instant::now();
                                for (token, price) in parse_kite(&b) {
                                    if let Some(k) = subscribed.get(&token) {
                                        feed.last.lock().unwrap().insert(k.clone(), (price, Instant::now()));
                                        dirty.insert(k.clone(), price);
                                    }
                                }
                            }
                            Some(Ok(Message::Text(t))) => {
                                last_seen = Instant::now();
                                let v: Value = serde_json::from_str(&t).unwrap_or_default();
                                match v["type"].as_str() {
                                    Some("order") => crate::orderws::kite_update(&client, &v["data"]),
                                    Some("error") => client.emit("log", json!({"level": "warn", "text": format!("Zerodha live feed said: {}", v["data"].as_str().unwrap_or("error"))})),
                                    Some("message") => client.emit("notice", json!({"good": true, "title": "Message from Zerodha", "message": v["data"].as_str().map(String::from).unwrap_or_else(|| v["data"].to_string()), "hint": ""})),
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
                    sleep(Duration::from_secs(2)).await;
                }
            }
        }
    }
}

// ------------------------------------------------------------------ Kotak Neo

/// The name Kotak's feed knows an instrument by, and whether it is an index. The page asks for the three indices by
/// Angel One's tokens.
fn kotak_name(key: &Key) -> Option<(String, bool)> {
    match (key.0, key.1.as_str()) {
        (1, "99926000") => Some(("nse_cm|Nifty 50".into(), true)),
        (1, "99926009") => Some(("nse_cm|Nifty Bank".into(), true)),
        (3, "99919000") => Some(("bse_cm|SENSEX".into(), true)),
        _ => {
            let seg = crate::angel::kotak::segment(exch_name(key.0));
            (!seg.is_empty()).then(|| (format!("{seg}|{}", key.1), false))
        }
    }
}

/// Kotak numbers the segments its own way in the binary feed.
fn kotak_segment(id: u8) -> &'static str {
    match id {
        1 => "nse_cm",
        2 => "nse_fo",
        3 => "cde_fo",
        4 => "nse_com",
        5 => "bse_cm",
        6 => "bse_fo",
        7 => "bse_cd",
        9 => "mcx_fo",
        _ => "",
    }
}

/// The last prices in one binary frame: (the name it was subscribed by, price). A frame is several packets, each
/// starting with its own length; all numbers are little endian and prices are divided by the segment's divider.
pub fn parse_kotak(frame: &[u8], dividers: &HashMap<String, f64>) -> Vec<(String, f64)> {
    let mut out = vec![];
    let mut at = 0;
    while at + 2 <= frame.len() {
        let size = u16::from_le_bytes([frame[at], frame[at + 1]]) as usize;
        if size < 9 || at + size > frame.len() {
            break;
        }
        let p = &frame[at..at + size];
        at += size;
        let word = |i: usize| {
            p.get(i..i + 4)
                .map(|x| u32::from_le_bytes([x[0], x[1], x[2], x[3]]))
        };
        let code = u16::from_le_bytes([p[2], p[3]]);
        let seg = kotak_segment(p[4]);
        let level = p[5];
        let divider = dividers
            .get(seg)
            .copied()
            .filter(|d| *d > 0.0)
            .unwrap_or(100.0);
        let (name, raw) = if code == 7207 {
            // an index is known by its name
            let text = p
                .get(66..p.len().min(87))
                .map(|x| {
                    String::from_utf8_lossy(x)
                        .trim_end_matches('\0')
                        .trim()
                        .to_string()
                })
                .unwrap_or_default();
            (text, word(29))
        } else if code == 7208 {
            let ltp = if level == 1 { word(21) } else { word(69) };
            (word(9).map(|t| t.to_string()).unwrap_or_default(), ltp)
        } else {
            continue;
        };
        if let Some(raw) = raw.filter(|r| *r > 0) {
            if !seg.is_empty() && !name.is_empty() {
                out.push((format!("{seg}|{name}"), raw as f64 / divider));
            }
        }
    }
    out
}

/// Kotak Neo's price feed.
pub async fn run_kotak(
    client: Arc<Angel>,
    feed: Arc<FeedState>,
    mut tokens: watch::Receiver<Option<String>>,
) {
    let mut backoff = 2u64;
    loop {
        while tokens.borrow_and_update().is_none() {
            if tokens.changed().await.is_err() {
                return;
            }
        }
        if !feed.needed(&client.account, &mut tokens).await {
            return;
        }
        let url = client.urls.read().await.0.clone();
        let Some(session) = client.session_info().await else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let up = |on: bool| {
            feed.connected.store(on, Ordering::Relaxed);
            client.emit("feedws", json!({"connected": on}));
        };
        let connected = match url.as_str().into_client_request() {
            Ok(req) => tokio_tungstenite::connect_async(req).await.ok(),
            Err(_) => None,
        };
        let Some((ws, _)) = connected else {
            up(false);
            client.emit("log", json!({"level": "warn", "text": "Live prices could not connect to Kotak Neo. Trying again shortly."}));
            tokio::select! { _ = sleep(Duration::from_secs(backoff)) => {} _ = tokens.changed() => {} }
            backoff = (backoff * 2).min(30);
            continue;
        };
        let (mut tx, mut rx) = ws.split();
        // "sid" is what the feed takes as its password
        let auth = json!({"user": session.client, "auth": session.feed, "format": "native_batch", "source": "NEOTRADEAPI", "sdk_version": 1.1, "sdk_date": "2026-01-01"});
        if tx.send(Message::Text(auth.to_string())).await.is_err() {
            continue;
        }
        let mut ready = false;
        let mut dividers: HashMap<String, f64> = HashMap::new();
        // feed name -> the key the rest of the app knows the instrument by
        let mut subscribed: HashMap<String, (Key, bool)> = HashMap::new();
        let mut check = interval(Duration::from_secs(20));
        let mut flush = interval(Duration::from_millis(250));
        let mut dirty: HashMap<Key, f64> = HashMap::new();
        let mut last_seen = Instant::now();
        loop {
            tokio::select! {
                _ = check.tick() => {
                    if last_seen.elapsed() > Duration::from_secs(60) { break; }
                    if tx.send(Message::Ping(Vec::new())).await.is_err() { break; }
                }
                _ = feed.changed.notified(), if ready => {
                    let want: HashMap<String, (Key, bool)> = feed.desired().into_iter().filter_map(|k| kotak_name(&k).map(|(n, index)| (n, (k, index)))).collect();
                    let pick = |from: &HashMap<String, (Key, bool)>, other: &HashMap<String, (Key, bool)>, index: bool| {
                        from.iter().filter(|(n, v)| v.1 == index && !other.contains_key(*n)).map(|(n, _)| n.as_str()).collect::<Vec<_>>().join(",")
                    };
                    let mut broken = false;
                    for (event, names) in [
                        ("subscribeScripsLite", pick(&want, &subscribed, false)),
                        ("subscribeIndices", pick(&want, &subscribed, true)),
                        ("unsubscribeScripsLite", pick(&subscribed, &want, false)),
                        ("unsubscribeIndices", pick(&subscribed, &want, true)),
                    ] {
                        if !names.is_empty() {
                            broken |= tx.send(Message::Text(json!({"event": event, "inputtoken": names}).to_string())).await.is_err();
                        }
                    }
                    if broken { break; }
                    subscribed = want;
                }
                _ = flush.tick() => {
                    if !dirty.is_empty() {
                        let t: Vec<Value> = dirty.drain().map(|((e, tok), p)| json!([exch_name(e), tok, p])).collect();
                        client.emit("ticks", json!({"t": t}));
                    }
                }
                m = rx.next() => match m {
                    Some(Ok(Message::Binary(b))) => {
                        last_seen = Instant::now();
                        for (name, price) in parse_kotak(&b, &dividers) {
                            if let Some((k, _)) = subscribed.get(&name) {
                                feed.last.lock().unwrap().insert(k.clone(), (price, Instant::now()));
                                dirty.insert(k.clone(), price);
                            }
                        }
                    }
                    Some(Ok(Message::Text(t))) => {
                        last_seen = Instant::now();
                        let v: Value = serde_json::from_str(&t).unwrap_or_default();
                        let code = v["message_code"].as_i64().unwrap_or(0);
                        if let Some(map) = v["exchanges"].as_object() {
                            for (seg, x) in map {
                                if let Some(d) = x["divider"].as_f64() {
                                    dividers.insert(seg.clone(), d);
                                }
                            }
                        }
                        if code == 1117 {
                            ready = true;
                            backoff = 2;
                            up(true);
                            feed.changed.notify_one();
                        } else if code == 1120 {
                            client.emit("log", json!({"level": "warn", "text": "Kotak Neo refused the live price login."}));
                            break;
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
        }
    }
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
        if !feed.needed(&angel.account, &mut tokens).await {
            return;
        }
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
    fn a_kotak_price_packet_is_read_with_the_segments_divider() {
        // the worked example in Kotak's market feed guide
        let hex = "3600281c010100070010 2d0000 8026b468000000 0040e2010032000000 0000000090dc0100 77000000b005000001 0000000201000000";
        let bytes: Vec<u8> = hex
            .replace(' ', "")
            .as_bytes()
            .chunks(2)
            .map(|c| u8::from_str_radix(std::str::from_utf8(c).unwrap(), 16).unwrap())
            .collect();
        let got = parse_kotak(&bytes, &HashMap::new());
        assert_eq!(got, vec![("nse_cm|11536".to_string(), 1234.56)]);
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
