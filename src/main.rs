// AppError carries plain-language text for the user (title, message, hint, broker note), so it is bigger than
// clippy likes. Errors are rare and short lived; boxing it would add noise to every function for no gain.
#![allow(clippy::result_large_err)]

// Executor: a local web app for placing, modifying and cancelling Angel One orders.
// The Rust server talks to Angel One; the page in ui/index.html talks only to this server.

mod accounts;
mod angel;
mod basket;
mod errors;
mod feed;
mod gtt;
mod hub;
mod margin;
mod market;
mod money;
mod oco;
mod orderws;
mod proxy;
mod risk;
mod screener;
mod scrips;
mod totp;
mod watches;

use angel::{kite, Angel, Broker, Creds};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    response::{Html, IntoResponse},
    routing::{get, post},
    Json, Router,
};
use errors::AppError;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, RwLock};
use tower_http::services::{ServeDir, ServeFile};

/// One Angel One account and everything that belongs to it: its client (with its own proxy and login), its live
/// feeds and its duplicate-order guard. Executor runs one `App` per account; the instrument list is shared.
struct App {
    /// "main" for the account in .env, otherwise the account's id in accounts.json
    id: String,
    cfg: accounts::AccountCfg,
    angel: Arc<Angel>,
    ws_up: Arc<AtomicBool>,
    feed: Arc<feed::FeedState>,
    recent: Mutex<Vec<(Instant, String)>>,
    /// how this account wants market orders sent, and the prices just read
    market: market::Market,
    /// what the stop loss screener last saw on this account
    screen: screener::Watched,
    /// this account's funds as of the last order update
    money: money::Money,
    /// held while a basket is being sent, so two cannot run into each other. Inside: the basket whose margin was
    /// checked ahead of Send, and when
    basket: Arc<tokio::sync::Mutex<Option<(Instant, String)>>>,
    scrips: Arc<RwLock<Arc<Vec<scrips::Instr>>>>,
    index: Arc<RwLock<Arc<scrips::Index>>>,
    scrip_note: Arc<RwLock<String>>,
    /// the feed, order-update and proxy-check tasks, stopped when the account is removed
    tasks: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

type R = Result<Json<Value>, AppError>;

fn ok(data: Value) -> R {
    Ok(Json(json!({ "ok": true, "data": data })))
}

fn env(k: &str) -> String {
    std::env::var(k).unwrap_or_default().trim().to_string()
}

fn txt(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn nf(v: &Value, k: &str) -> f64 {
    match v.get(k) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => {
            let t = s.trim();
            let neg = t.starts_with('-');
            t.replace(['-', ' ', ','], "")
                .parse::<f64>()
                .map(|x| if neg { -x } else { x })
                .unwrap_or(0.0)
        }
        _ => 0.0,
    }
}

fn err_json(e: &AppError) -> Value {
    json!({"code": e.code, "title": e.title, "message": e.message, "hint": e.hint, "broker": e.broker})
}

fn is_open(status: &str) -> bool {
    matches!(
        status.to_lowercase().as_str(),
        "open"
            | "trigger pending"
            | "open pending"
            | "modify pending"
            | "modify validation pending"
            | "modified"
            | "cancel pending"
            | "validation pending"
            | "put order req received"
            | "after market order req received"
            | "modify after market order req received"
    )
}

fn status_of(o: &Value) -> String {
    let s = txt(o, "orderstatus");
    if s.is_empty() {
        txt(o, "status")
    } else {
        s
    }
}

/// An OCO order (stop loss and target) made in the Angel One app. The order book lists it with no order number, no
/// status and without its two prices, so it cannot be changed or cancelled through the order API.
fn is_app_oco(o: &Value) -> bool {
    txt(o, "ordertype").starts_with("OCO") && txt(o, "orderid").is_empty()
}

/// Still waiting at Angel One.
fn is_waiting(o: &Value) -> bool {
    let status = status_of(o);
    is_open(&status)
        || (is_app_oco(o) && status.is_empty() && nf(o, "filledshares") < nf(o, "quantity"))
}

/// Adds _status, _open, _app_only and _note to a row of the order book.
fn mark_order(o: &mut Value) {
    let waiting = is_waiting(o);
    let app_only = is_app_oco(o);
    let mut status = status_of(o);
    if app_only && waiting && status.is_empty() {
        status = "oco active".into();
    }
    let reason = txt(o, "text");
    let mut note = String::new();
    if !reason.is_empty()
        && (status.eq_ignore_ascii_case("rejected") || status.eq_ignore_ascii_case("cancelled"))
    {
        let e = AppError::from_broker("", &reason);
        note = if e.title == errors::UNKNOWN {
            reason.clone()
        } else {
            format!("{}. {}", e.title, e.hint)
        };
    }
    o["_open"] = json!(waiting);
    o["_app_only"] = json!(app_only);
    o["_note"] = json!(note);
    o["_status"] = json!(status);
}

/// Waiting orders that the API can cancel or modify.
fn cancellable(book: &Value) -> Vec<Value> {
    book.as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|o| !is_app_oco(o) && is_open(&status_of(o)))
        .collect()
}

/// The order book with every row marked. With the positions known, OCO orders that are over are not left open.
fn marked_orders(book: &Value, positions: Option<&Value>) -> Vec<Value> {
    let mut rows = book.as_array().cloned().unwrap_or_default();
    rows.iter_mut().for_each(mark_order);
    if let Some(p) = positions {
        oco::settle(
            &mut rows,
            p.as_array().map(Vec::as_slice).unwrap_or_default(),
        );
    }
    rows
}

/// Waiting OCO orders that only the Angel One app can cancel.
fn app_ocos(book: &Value, positions: Option<&Value>) -> Vec<Value> {
    marked_orders(book, positions)
        .into_iter()
        .filter(|o| o["_app_only"] == true && o["_open"] == true)
        .collect()
}

fn pos_key(p: &Value) -> String {
    format!(
        "{}|{}|{}",
        txt(p, "exchange"),
        txt(p, "symboltoken"),
        txt(p, "producttype")
    )
}

fn log(a: &App, level: &str, text: String) {
    a.angel.emit("log", json!({"level": level, "text": text}));
}

// ------------------------------------------------------------------ session

async fn session(State(a): State<Arc<App>>) -> R {
    let s = a.angel.session_info().await;
    ok(json!({
        "loggedIn": s.is_some(),
        "broker": a.angel.broker.id(),
        "client": s.as_ref().map(|s| s.client.clone()),
        "since": s.as_ref().map(|s| s.since.format("%d %b %H:%M").to_string()),
        "wsConnected": a.ws_up.load(Ordering::Relaxed),
        "feedConnected": a.feed.connected.load(Ordering::Relaxed),
        "account": {"id": a.id, "label": a.cfg.label},
        "saved": {
            "apiKey": a.cfg.api_key,
            "client": a.cfg.client,
            "pin": !a.cfg.pin.is_empty(),
            "apiSecret": !a.cfg.api_secret.is_empty(),
            "mobile": a.cfg.mobile,
            "totpAuto": !a.cfg.totp_secret.is_empty(),
        },
        "publicIp": a.angel.public_ip.read().await.clone(),
        "proxy": match &a.angel.proxy {
            Some(p) => p.status().await,
            None => Value::Null,
        },
        "localIp": a.angel.local_ip,
        "scrips": a.scrips.read().await.len(),
        "scripNote": a.scrip_note.read().await.clone(),
    }))
}

#[derive(Deserialize, Default)]
struct LoginBody {
    #[serde(default)]
    api_key: String,
    #[serde(default)]
    client: String,
    #[serde(default)]
    pin: String,
    #[serde(default)]
    totp: String,
    #[serde(default)]
    api_secret: String,
    #[serde(default)]
    mobile: String,
}

async fn login(State(a): State<Arc<App>>, Json(b): Json<LoginBody>) -> R {
    let pick = |typed: &str, saved: &str| {
        if typed.trim().is_empty() {
            saved.to_string()
        } else {
            typed.trim().to_string()
        }
    };
    let secret = a.cfg.totp_secret.clone();
    let creds = Creds {
        api_key: pick(&b.api_key, &a.cfg.api_key),
        client: pick(&b.client, &a.cfg.client).to_uppercase(),
        pin: pick(&b.pin, &a.cfg.pin),
        api_secret: pick(&b.api_secret, &a.cfg.api_secret),
        mobile: pick(&b.mobile, &a.cfg.mobile),
        totp_secret: if secret.is_empty() {
            None
        } else {
            Some(secret)
        },
    };
    if a.angel.is_kite() {
        // Zerodha signs the person in on its own page; this only remembers which key that login is for
        a.angel.kite_prepare(creds).await?;
        return ok(json!({"loggedIn": false, "loginUrl": format!("/kite/login?account={}", a.id)}));
    }
    a.angel.login(creds, Some(b.totp)).await?;
    log(&a, "ok", format!("Logged in to {}.", a.angel.broker.name()));
    ok(json!({"loggedIn": true}))
}

async fn logout(State(a): State<Arc<App>>) -> R {
    a.angel.logout().await?;
    log(&a, "info", "Logged out.".into());
    ok(json!({"loggedIn": false}))
}

// ------------------------------------------------------------------ account data

async fn funds(State(a): State<Arc<App>>) -> R {
    let d = money::funds(&a).await?;
    ok(json!({
        "cash": nf(&d, "availablecash"),
        "used": nf(&d, "utiliseddebits"),
        "net": nf(&d, "net"),
        "m2m": nf(&d, "m2mrealized") + nf(&d, "m2munrealized"),
        "raw": d,
    }))
}

async fn orders(State(a): State<Arc<App>>) -> R {
    let (book, positions) = tokio::join!(a.angel.order_book(), a.angel.positions());
    let mut out = marked_orders(&book?, positions.ok().as_ref());
    out.reverse();
    ok(json!(out))
}

async fn trades(State(a): State<Arc<App>>) -> R {
    ok(a.angel.trade_book().await?)
}

/// Removes the account number from a broker reply, so the reply can be shared.
fn strip_account(v: &mut Value) {
    match v {
        Value::Object(m) => {
            m.retain(|k, _| !matches!(k.to_lowercase().as_str(), "clientid" | "clientcode"));
            m.values_mut().for_each(strip_account);
        }
        Value::Array(l) => l.iter_mut().for_each(strip_account),
        _ => {}
    }
}

fn shareable(r: Result<Value, AppError>) -> Value {
    match r {
        Ok(mut v) => {
            strip_account(&mut v);
            v
        }
        Err(e) => json!({"error": err_json(&e)}),
    }
}

/// Read only: every OCO order made in the Angel One app as the order book gives it, what Executor takes it to be,
/// and what Angel One's single order lookup and GTT rule list say. Nothing is placed, changed or cancelled.
async fn oco_check(State(a): State<Arc<App>>) -> R {
    let book = a.angel.order_book().await?;
    let positions = a.angel.positions().await.ok();
    let mut orders = vec![];
    for o in marked_orders(&book, positions.as_ref()) {
        if o["_app_only"] != true {
            continue;
        }
        let detail = shareable(a.angel.order_detail(&txt(&o, "uniqueorderid")).await);
        let symbol = txt(&o, "tradingsymbol");
        orders.push(json!({"symbol": symbol, "row": shareable(Ok(o)), "detail": detail}));
    }
    let gtt = shareable(a.angel.gtt_rules().await);
    ok(json!({"oco_orders": orders, "gtt_rules": gtt}))
}

async fn holdings(State(a): State<Arc<App>>) -> R {
    ok(a.angel.holdings().await?)
}

async fn positions(State(a): State<Arc<App>>) -> R {
    let raw = a.angel.positions().await?;
    let mut rows = vec![];
    let mut total = 0.0;
    for p in raw.as_array().cloned().unwrap_or_default() {
        let net = nf(&p, "netqty");
        let buy = if nf(&p, "totalbuyvalue") != 0.0 {
            nf(&p, "totalbuyvalue")
        } else {
            nf(&p, "buyamount") + nf(&p, "cfbuyamount")
        };
        let sell = if nf(&p, "totalsellvalue") != 0.0 {
            nf(&p, "totalsellvalue")
        } else {
            nf(&p, "sellamount") + nf(&p, "cfsellamount")
        };
        let mut pnl = sell - buy;
        let mult = multiplier(&p);
        let mut ltp = 0.0;
        if net != 0.0 {
            if a.angel.is_kite() && nf(&p, "ltp") > 0.0 {
                ltp = nf(&p, "ltp");
                pnl += net * ltp * mult;
            } else if let Ok(l) = a
                .angel
                .ltp(
                    &txt(&p, "exchange"),
                    &txt(&p, "tradingsymbol"),
                    &txt(&p, "symboltoken"),
                )
                .await
            {
                ltp = nf(&l, "ltp");
                if ltp > 0.0 {
                    pnl += net * ltp * mult;
                }
            }
        }
        total += pnl;
        let avg = if net > 0.0 {
            nf(&p, "buyavgprice")
        } else if net < 0.0 {
            nf(&p, "sellavgprice")
        } else {
            0.0
        };
        rows.push(json!({
            "key": pos_key(&p), "exchange": txt(&p, "exchange"), "symbol": txt(&p, "tradingsymbol"),
            "token": txt(&p, "symboltoken"), "product": txt(&p, "producttype"),
            "net": net, "avg": avg, "ltp": ltp, "pnl": pnl, "open": net != 0.0,
        }));
    }
    rows.sort_by_key(|r| !r["open"].as_bool().unwrap_or(false));
    ok(json!({"rows": rows, "total": total}))
}

/// Rupees per point for one unit. 1 except for Zerodha's commodity positions.
fn multiplier(p: &Value) -> f64 {
    let m = nf(p, "_mult");
    if m > 0.0 {
        m
    } else {
        1.0
    }
}

/// Adds underlying, expiry, strike, CE/PE/FUT/EQ, lot and per-order limit to a row from the instrument list.
fn add_meta(row: &mut Value, inst: Option<&scrips::Instr>) {
    if let Some(i) = inst {
        row["_token"] = json!(i.token);
        row["_under"] = json!(i.name);
        row["_expiry"] = json!(i.expiry);
        row["_strike"] = json!(i.strike);
        row["_opt"] = json!(scrips::opt_kind(i));
        row["_lot"] = json!(i.lot);
        row["_max"] = json!(i.max_qty);
    } else {
        // without the instrument list an order must still be matched to its position
        let token = txt(row, "symboltoken");
        if !token.is_empty() {
            row["_token"] = json!(token);
        }
        row["_under"] = json!(txt(row, "tradingsymbol").trim_end_matches("-EQ"));
        row["_opt"] = json!("EQ");
    }
}

/// One consistent snapshot: orders, positions with prices and P&L, and what the checker found.
async fn book(State(a): State<Arc<App>>) -> R {
    // orders and positions are separate Angel One calls with separate rate limits, so they run at the same time
    let (ob, raw_pos) = tokio::join!(a.angel.order_book(), a.angel.positions());
    let (ob, raw_pos) = (ob?, raw_pos?);
    let all = a.scrips.read().await.clone();
    let idx = a.index.read().await.clone();

    let mut orders = marked_orders(&ob, Some(&raw_pos));
    orders.reverse();
    for o in orders.iter_mut() {
        let inst = scrips::find(
            &all,
            &idx,
            &txt(o, "exchange"),
            &txt(o, "symboltoken"),
            &txt(o, "tradingsymbol"),
        );
        add_meta(o, inst);
    }

    let mut rows = vec![];
    let mut total = 0.0;
    for p in raw_pos.as_array().cloned().unwrap_or_default() {
        let net = nf(&p, "netqty");
        let buy = if nf(&p, "totalbuyvalue") != 0.0 {
            nf(&p, "totalbuyvalue")
        } else {
            nf(&p, "buyamount") + nf(&p, "cfbuyamount")
        };
        let sell = if nf(&p, "totalsellvalue") != 0.0 {
            nf(&p, "totalsellvalue")
        } else {
            nf(&p, "sellamount") + nf(&p, "cfsellamount")
        };
        let base = sell - buy; // what is already booked; live P&L is base + net * price * multiplier
        let mult = multiplier(&p);
        let mut pnl = base;
        let mut ltp = 0.0;
        if net != 0.0 {
            // streamed price first (no API call); the REST price only if the stream has nothing yet
            ltp = a
                .feed
                .ltp(&txt(&p, "exchange"), &txt(&p, "symboltoken"))
                .unwrap_or(0.0);
            if ltp <= 0.0 && a.angel.is_kite() {
                ltp = nf(&p, "ltp");
            }
            if ltp <= 0.0 {
                if let Ok(l) = a
                    .angel
                    .ltp(
                        &txt(&p, "exchange"),
                        &txt(&p, "tradingsymbol"),
                        &txt(&p, "symboltoken"),
                    )
                    .await
                {
                    ltp = nf(&l, "ltp");
                }
            }
            if ltp > 0.0 {
                pnl += net * ltp * mult;
            }
        }
        total += pnl;
        let avg = if net > 0.0 {
            nf(&p, "buyavgprice")
        } else if net < 0.0 {
            nf(&p, "sellavgprice")
        } else {
            0.0
        };
        let mut row = json!({
            "key": pos_key(&p), "exchange": txt(&p, "exchange"), "symbol": txt(&p, "tradingsymbol"),
            "token": txt(&p, "symboltoken"), "product": txt(&p, "producttype"),
            "net": net, "avg": avg, "ltp": ltp, "pnl": pnl, "base": base, "mult": mult, "open": net != 0.0,
            "buyqty": nf(&p, "buyqty"), "sellqty": nf(&p, "sellqty"), "cfqty": nf(&p, "cfbuyqty") - nf(&p, "cfsellqty"),
            "buyavg": nf(&p, "buyavgprice"), "sellavg": nf(&p, "sellavgprice"),
        });
        let inst = scrips::find(
            &all,
            &idx,
            &txt(&p, "exchange"),
            &txt(&p, "symboltoken"),
            &txt(&p, "tradingsymbol"),
        );
        add_meta(&mut row, inst);
        rows.push(row);
    }
    rows.sort_by_key(|r| !r["open"].as_bool().unwrap_or(false));
    // stream prices for open positions and for orders that are still waiting (the order book shows a live price)
    let mut watch: Vec<(String, String)> = rows
        .iter()
        .filter(|r| r["open"] == true)
        .map(|r| (txt(r, "exchange"), txt(r, "token")))
        .collect();
    watch.extend(
        orders
            .iter()
            .filter(|o| o["_open"] == true)
            .map(|o| (txt(o, "exchange"), txt(o, "_token"))),
    );
    watch.sort();
    watch.dedup();
    a.feed.set_positions(&watch);

    let report = risk::check(&rows, &orders);
    for r in rows.iter_mut() {
        let k = risk::key(&txt(r, "exchange"), &txt(r, "token"));
        r["sl_qty"] = json!(report.coverage.get(&k).copied().unwrap_or(0.0));
        r["oco_qty"] = json!(report.oco.get(&k).copied().unwrap_or(0.0));
    }
    let count = |l: &str| report.issues.iter().filter(|i| i["level"] == l).count();
    let data = json!({
        "orders": orders, "positions": rows, "total": total,
        "issues": report.issues, "danger": count("danger"), "warn": count("warn"),
    });
    a.screen.put(&data);
    ok(data)
}

#[derive(Deserialize)]
struct WatchItem {
    exchange: String,
    token: String,
}
#[derive(Deserialize)]
struct WatchBody {
    #[serde(default)]
    items: Vec<WatchItem>,
}
/// The screen says which extra instruments it wants live prices for (for example the one on the order ticket).
async fn feed_watch(State(a): State<Arc<App>>, Json(b): Json<WatchBody>) -> R {
    let v: Vec<(String, String)> = b
        .items
        .into_iter()
        .take(150) // an option chain on screen is some forty of these
        .map(|i| (i.exchange, i.token))
        .collect();
    a.feed.set_extra(&v);
    ok(json!({"watching": v.len()}))
}

#[derive(Deserialize)]
struct LtpQ {
    exchange: String,
    symbol: String,
    token: String,
}
async fn ltp(State(a): State<Arc<App>>, Query(q): Query<LtpQ>) -> R {
    ok(a.angel.ltp(&q.exchange, &q.symbol, &q.token).await?)
}

async fn margin(State(a): State<Arc<App>>, Json(b): Json<Value>) -> R {
    // Same checks as a real order, so the answer is for an order that could be sent.
    let body = angel::build_place(&b)?;
    if a.angel.is_kite() {
        let d = a.angel.kite_margin(&body).await?;
        return ok(json!({"required": nf(&d, "totalMarginRequired"), "raw": d}));
    }
    if a.angel.is_kotak() {
        let d = a.angel.kotak_margin(&body).await?;
        return ok(json!({"required": nf(&d, "totalMarginRequired"), "raw": d}));
    }
    let pos = json!([{
        "exchange": txt(&body, "exchange"), "qty": nf(&body, "quantity"), "price": nf(&body, "price"),
        "productType": txt(&body, "producttype"), "token": txt(&body, "symboltoken"),
        "tradeType": txt(&body, "transactiontype"), "orderType": txt(&body, "ordertype"),
    }]);
    let d = a.angel.margin(pos).await?;
    ok(json!({"required": nf(&d, "totalMarginRequired"), "raw": d}))
}

/// Checks an order form the same way a real order is checked, without contacting Angel One.
async fn check(Json(b): Json<Value>) -> R {
    angel::build_place(&b)?;
    ok(json!({"valid": true}))
}

// ------------------------------------------------------------------ search

#[derive(Deserialize)]
struct SearchQ {
    q: String,
    #[serde(default)]
    exchange: String,
}
async fn search(State(a): State<Arc<App>>, Query(q): Query<SearchQ>) -> R {
    let all = a.scrips.read().await.clone();
    if all.is_empty() {
        return Err(AppError::new(
            503,
            "SCRIPS_LOADING",
            "Instrument list is still loading",
            a.scrip_note.read().await.clone(),
            "Try the search again in a few seconds.",
        ));
    }
    ok(json!(scrips::search(&all, &q.q, &q.exchange, 40)))
}

#[derive(Deserialize)]
struct ChainQ {
    under: String,
    #[serde(default)]
    expiry: String,
}
async fn chain(State(a): State<Arc<App>>, Query(q): Query<ChainQ>) -> R {
    let all = a.scrips.read().await.clone();
    if all.is_empty() {
        return Err(AppError::new(
            503,
            "SCRIPS_LOADING",
            "Instrument list is still loading",
            a.scrip_note.read().await.clone(),
            "Try again in a few seconds.",
        ));
    }
    let (expiries, expiry, items) = scrips::chain(&all, &q.under, &q.expiry);
    ok(
        json!({"names": scrips::underlyings(&all), "expiries": expiries, "expiry": expiry, "items": items}),
    )
}

// ------------------------------------------------------------------ orders

async fn instr_for(a: &App, ex: &str, token: &str, symbol: &str) -> Option<scrips::Instr> {
    let all = a.scrips.read().await.clone();
    let idx = a.index.read().await.clone();
    scrips::find(&all, &idx, ex, token, symbol).cloned()
}

fn notice(a: &App, good: bool, title: &str, message: String, hint: &str) {
    a.angel.emit(
        "notice",
        json!({"good": good, "title": title, "message": message, "hint": hint}),
    );
}

/// What was just sent, so the check a few seconds later knows what is normal for it.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Entry,
    Exit,
    StopLoss,
}

/// What to tell the user about one sent order a few seconds later: title, message, what to do. None when all is
/// well. `live` is true when the live order feed is connected, which already reports a rejected entry.
fn verdict(
    kind: Kind,
    id: &str,
    row: Option<&Value>,
    live: bool,
) -> Option<(String, String, &'static str)> {
    let Some(o) = row else {
        return Some((
            "An order is missing from the order book".into(),
            format!("Order number {id} is not in Angel One's order book 4 seconds after sending."),
            "Press Refresh. If it is still missing, check the Angel One app before sending it again.",
        ));
    };
    let symbol = txt(o, "tradingsymbol");
    let status = status_of(o).to_lowercase();
    let reason = || {
        let raw = txt(o, "text");
        let e = AppError::from_broker("", &raw);
        if e.title == errors::UNKNOWN {
            e.message
        } else {
            format!("{}. {}", e.title, e.message)
        }
    };
    match (kind, status.as_str()) {
        (Kind::Entry, "rejected") if !live => Some((
            format!("Order rejected: {symbol}"),
            reason(),
            "Nothing was bought or sold by this order.",
        )),
        (Kind::StopLoss, "rejected" | "cancelled") => Some((
            format!("Stop loss REJECTED on {symbol}"),
            format!("Your position is NOT protected by this order. {}", reason()),
            "Place the stop loss again from Positions, or in the Angel One app.",
        )),
        (Kind::Exit, "rejected" | "cancelled") => Some((
            format!("Exit did NOT happen on {symbol}"),
            format!("Your position is still open. {}", reason()),
            "Exit again from Positions, or in the Angel One app. Check your stop loss too.",
        )),
        (Kind::Exit, "open") => Some((
            format!("Exit not filled yet on {symbol}"),
            "The exit order is still waiting. Angel One sends a market order as a limit order with a protection price, so a fast market can leave it unfilled.".into(),
            "Change its price on the Orders page until it fills.",
        )),
        _ => None,
    }
}

/// Looks at the order book 4 seconds after sending and raises whatever went wrong.
fn follow_up(a: &Arc<App>, ids: Vec<String>, kind: Kind) {
    let a = a.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        let Ok(book) = a.angel.order_book().await else {
            notice(
                &a,
                false,
                "Could not confirm the order",
                "The order was sent, but Angel One's order book could not be read afterwards."
                    .into(),
                "Open the Orders page or the Angel One app and check it.",
            );
            return;
        };
        let rows = book.as_array().cloned().unwrap_or_default();
        let live = a.ws_up.load(Ordering::Relaxed);
        let problems = ids.iter().filter_map(|id| {
            let row = rows.iter().find(|o| &txt(o, "orderid") == id);
            verdict(kind, id, row, live)
        });
        // a split order fails the same way many times over: three messages are enough
        for (title, message, hint) in problems.take(3) {
            notice(&a, false, &title, message, hint);
        }
    });
}

/// Units already waiting as stop loss or OCO orders that would close the position `p`. `rows` are marked orders.
fn stop_loss_units(rows: &[Value], p: &Value) -> f64 {
    let side = if nf(p, "netqty") > 0.0 { "SELL" } else { "BUY" };
    rows.iter()
        .filter(|o| {
            let kind = txt(o, "ordertype");
            let token = txt(o, "symboltoken");
            o["_open"] == true
                && (kind.starts_with("STOPLOSS") || kind.starts_with("OCO"))
                && txt(o, "transactiontype") == side
                && txt(o, "exchange") == txt(p, "exchange")
                && txt(o, "producttype") == txt(p, "producttype")
                && if token.is_empty() {
                    txt(o, "tradingsymbol") == txt(p, "tradingsymbol")
                } else {
                    token == txt(p, "symboltoken")
                }
        })
        .map(|o| (nf(o, "quantity") - nf(o, "filledshares")).max(0.0))
        .sum()
}

/// The stop loss order for `qty` units of an entry: opposite side, same instrument and product.
/// Always a stop loss LIMIT order: `trigger` starts it, `price` is the worst price it may fill at.
fn sl_order(entry: &Value, qty: u64, spec: &Value) -> Value {
    json!({
        "exchange": txt(entry, "exchange"), "symboltoken": txt(entry, "symboltoken"), "tradingsymbol": txt(entry, "tradingsymbol"),
        "transactiontype": if txt(entry, "transactiontype") == "BUY" { "SELL" } else { "BUY" },
        "ordertype": "STOPLOSS_LIMIT",
        "producttype": txt(entry, "producttype"), "duration": "DAY", "quantity": qty,
        "triggerprice": spec["trigger"].clone(), "price": spec["price"].clone(),
        "ordertag": "sl",
    })
}

/// Sends all the pieces at once. The order gate keeps the count under Angel One's 9 per second.
/// Returns what went out, the first refusal, how many units did not get an order number, and how many of those
/// may or may not have reached the exchange.
async fn send_slices(
    a: &Arc<App>,
    template: &Value,
    slices: &[u64],
) -> (Vec<Value>, Option<AppError>, u64, u64) {
    // a market order becomes a limit order here, for an account that may not send market orders
    let template = match market::as_limit(a, template).await {
        Ok(t) => t,
        Err(e) => {
            let all: u64 = slices.iter().sum();
            return (vec![], Some(e), all, 0);
        }
    };
    let converted = template["ordertype"] == "LIMIT";
    let price = if converted {
        txt(&template, "price")
    } else {
        String::new()
    };
    let jobs = slices.iter().map(|q| {
        let mut o = template.clone();
        o["quantity"] = json!(q);
        let q = *q;
        async move { (q, a.angel.place(&o).await) }
    });
    let chased = template.clone();
    let mut sent = vec![];
    let mut err = None;
    let mut failed = 0u64;
    let mut unsure = 0u64;
    for (q, r) in futures_util::future::join_all(jobs).await {
        match r {
            Ok(d) => {
                if converted {
                    market::chase(a.clone(), chased.clone(), txt(&d, "orderid"));
                }
                sent.push(json!({"orderid": txt(&d, "orderid"), "qty": q, "ms": d["_ms"].clone(), "limit": price}))
            }
            Err(e) => {
                failed += q;
                if e.may_have_gone() {
                    unsure += q;
                }
                err.get_or_insert(e);
            }
        }
    }
    (sent, err, failed, unsure)
}

/// Why a stop loss with this trigger would already be passed when the entry fills. The broker refuses such a stop
/// loss after the entry, which leaves the position with none. `ltp` is the live price, when it is known.
fn passed_stop_loss(entry: &Value, trigger: f64, ltp: Option<f64>) -> Option<String> {
    let buy = txt(entry, "transactiontype") == "BUY";
    let kind = txt(entry, "ordertype");
    let own = match kind.as_str() {
        "LIMIT" | "STOPLOSS_LIMIT" => nf(entry, "price"),
        "STOPLOSS_MARKET" => nf(entry, "triggerprice"),
        _ => 0.0,
    };
    // a stop loss entry fills later, at its own price; the others can fill at the live price
    let live = if kind.starts_with("STOPLOSS") {
        None
    } else {
        ltp
    };
    let prices = [Some(own), live].into_iter().flatten().filter(|p| *p > 0.0);
    let fill = if buy {
        prices.reduce(f64::min)
    } else {
        prices.reduce(f64::max)
    }?;
    let passed = if buy {
        trigger >= fill
    } else {
        trigger <= fill
    };
    passed.then(|| {
        format!(
            "The stop loss trigger {trigger:.2} is already passed: the entry would fill near {fill:.2}. A {} stop loss must trigger {} that. Nothing was sent.",
            if buy { "buy entry's" } else { "sell entry's" },
            if buy { "below" } else { "above" },
        )
    })
}

async fn market_rule(State(a): State<Arc<App>>) -> R {
    ok(json!(market::rule(&a)))
}

async fn set_market_rule(State(a): State<Arc<App>>, Json(rule): Json<market::Rule>) -> R {
    let rule = rule.checked()?;
    market::set_rule(&a, rule.clone())?;
    log(
        &a,
        "info",
        if rule.on {
            "Market orders are now sent as limit orders."
        } else {
            "Market orders are now sent as they are."
        }
        .into(),
    );
    ok(json!(rule))
}

/// Everything that can be refused before an order goes near the broker. `b` is the order without its stop loss.
/// Returns the order as the broker takes it.
async fn validate(a: &App, b: &Value, sl: Option<&Value>) -> Result<Value, AppError> {
    let body = angel::build_place(b)?;
    if body["producttype"] == "BO" {
        if a.angel.broker != Broker::Angel {
            return Err(AppError::input(
                "Bracket orders here are Angel One's. Zerodha has cover orders on its own page.",
            ));
        }
        if sl.is_some() {
            return Err(AppError::input(
                "A bracket order already carries its stop loss.",
            ));
        }
    }
    if let Some(s) = sl {
        let ltp = if b["amo"] == true {
            None
        } else {
            a.feed.ltp(&txt(b, "exchange"), &txt(b, "symboltoken"))
        };
        if let Some(why) = passed_stop_loss(b, nf(s, "trigger"), ltp) {
            return Err(AppError::input(why));
        }
    }
    let inst = instr_for(
        a,
        &txt(b, "exchange"),
        &txt(b, "symboltoken"),
        &txt(b, "tradingsymbol"),
    )
    .await;
    if a.angel.broker != Broker::Angel {
        // an instrument picked from the Angel One list must never reach Zerodha under another contract's lot size
        if inst
            .as_ref()
            .is_some_and(|i| i.symbol != txt(b, "tradingsymbol"))
        {
            return Err(AppError::input(
                "This contract was picked for another broker. Pick it again from the search list.",
            ));
        }
        if b["amo"] == true && sl.is_some() {
            return Err(AppError::input(
                "A stop loss cannot go with an after market order: place it after the order fills.",
            ));
        }
    }
    let lot = inst.map(|i| i.lot as u64).unwrap_or(1);
    let qty = nf(b, "quantity") as u64;
    if lot > 1 && !qty.is_multiple_of(lot) {
        return Err(AppError::input(format!(
            "{qty} units is not a whole number of lots. One lot is {lot} units."
        )));
    }
    // A bad stop loss is refused before the entry goes out, not after.
    if let Some(s) = sl {
        angel::build_place(&sl_order(b, lot.max(1), s))?;
    }
    Ok(body)
}

async fn place(State(a): State<Arc<App>>, Json(mut b): Json<Value>) -> R {
    let sl = b
        .as_object_mut()
        .and_then(|o| o.remove("sl"))
        .filter(|v| v.is_object());
    let allow_dup = b
        .as_object_mut()
        .and_then(|o| o.remove("allow_duplicate"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let body = validate(&a, &b, sl.as_ref()).await?;
    let dup_key = order_key(&b);
    margin::check(&a, std::slice::from_ref(&body)).await?;
    // The same order twice within 10 seconds is almost always a double click. Ask before sending it again.
    {
        let mut r = a.recent.lock().unwrap();
        r.retain(|(at, _)| at.elapsed() < Duration::from_secs(10));
        if let Some((at, _)) = r.iter().find(|(_, k)| *k == dup_key) {
            if !allow_dup {
                return Err(AppError::new(409, "DUPLICATE", "The same order was just sent",
                    format!("An identical order, {}, went out {} seconds ago.", label_of(&b), at.elapsed().as_secs().max(1)),
                    "If you really want a second one, press Send again in the review box. Otherwise check the Orders page."));
            }
        }
        r.push((Instant::now(), dup_key.clone()));
    }
    let result = place_inner(&a, b, sl, true).await;
    if result.as_ref().is_err_and(|e| !e.may_have_gone()) {
        a.recent.lock().unwrap().retain(|(_, k)| *k != dup_key); // nothing went out, so a retry is fine
    }
    result
}

/// What makes two orders the same order, as far as the screen is concerned.
fn order_key(b: &Value) -> String {
    [
        "exchange",
        "symboltoken",
        "transactiontype",
        "quantity",
        "ordertype",
        "producttype",
        "price",
        "triggerprice",
    ]
    .map(|k| txt(b, k))
    .join("|")
}

fn label_of(b: &Value) -> String {
    format!(
        "{} {} {}",
        txt(b, "transactiontype"),
        txt(b, "quantity"),
        txt(b, "tradingsymbol")
    )
}

/// Sends one checked order. `check_after` looks at the order book a few seconds later; a basket does that once
/// for all of its orders instead.
async fn place_inner(a: &Arc<App>, b: Value, sl: Option<Value>, check_after: bool) -> R {
    let a = a.clone();
    let qty = nf(&b, "quantity") as u64;
    let inst = instr_for(
        &a,
        &txt(&b, "exchange"),
        &txt(&b, "symboltoken"),
        &txt(&b, "tradingsymbol"),
    )
    .await;
    let max = inst.as_ref().map(|i| i.max_qty).unwrap_or(0);
    let slices = scrips::slice_qty(qty, max);
    let label = format!(
        "{} {} {}",
        txt(&b, "transactiontype"),
        qty,
        txt(&b, "tradingsymbol")
    );
    let order_events = sl.as_ref().map(|_| a.angel.events.subscribe());
    a.money.changed();
    let t0 = Instant::now();
    let (sent, err, failed, _) = send_slices(&a, &b, &slices).await;
    let total_ms = t0.elapsed().as_millis() as u64;
    if sent.is_empty() {
        let e = err.unwrap_or_else(AppError::session_over);
        log(
            &a,
            "error",
            format!(
                "Order not placed ({label}): {}. {}{}",
                e.title,
                e.message,
                if e.broker.is_empty() {
                    String::new()
                } else {
                    format!("  Angel One said: {}", e.broker)
                }
            ),
        );
        return Err(e);
    }
    let unsent = failed;
    let ids: Vec<String> = sent.iter().map(|s| txt(s, "orderid")).collect();
    let note = if sent.len() > 1 {
        format!(
            " as {} orders (exchange limit {} per order)",
            sent.len(),
            max
        )
    } else {
        String::new()
    };
    log(
        &a,
        "ok",
        format!(
            "Order sent: {label}{note}. Order number{} {}. Angel One answered in {} ms.",
            if ids.len() > 1 { "s" } else { "" },
            ids.join(", "),
            total_ms
        ),
    );
    if let Some(e) = &err {
        log(
            &a,
            "error",
            format!(
                "Only {} of {} pieces were sent. {unsent} units were NOT sent: {}. {}",
                sent.len(),
                slices.len(),
                e.title,
                e.message
            ),
        );
    }

    if check_after {
        follow_up(&a, ids.clone(), Kind::Entry);
    }
    let armed = sl.is_some();
    if let (Some(spec), Some(rx)) = (sl, order_events) {
        let saved = watches::Saved {
            day: watches::today(),
            account: a.id.clone(),
            ids: ids.clone(),
            entry: b.clone(),
            spec,
            max,
            ..Default::default()
        };
        watch(&a, Watch::new(a.clone(), saved, false), rx);
    }
    ok(json!({
        "orders": sent, "total_ms": total_ms, "sliced": sent.len() > 1, "max_per_order": max,
        "error": err.as_ref().map(err_json), "unsent": unsent, "sl_armed": armed,
        "unsure": err.as_ref().is_some_and(AppError::may_have_gone),
    }))
}

/// Keeps a stop loss limit order on exactly the quantity that has filled.
/// The fill arrives on the order WebSocket and the stop loss goes out in the same moment. The order book is only
/// read as a backup (every 2 seconds at first), in case the WebSocket drops. Nothing is placed before a fill,
/// because a stop loss with no position behind it would open a new one.
struct Watch {
    a: Arc<App>,
    symbol: String,
    entry: Value,
    spec: Value,
    max: u32,
    ids: Vec<String>,
    filled: std::collections::HashMap<String, f64>,
    done: std::collections::HashSet<String>,
    covered: u64,
    sl: std::collections::HashMap<String, u64>,
    detected: Option<Instant>,
    /// failed tries in a row, and when to try again
    tries: u32,
    retry_at: Option<tokio::time::Instant>,
    /// picked up after a restart: the position is checked before anything more is sent
    resumed: bool,
}

/// Waits before each new try of a stop loss the broker did not take.
const SL_RETRY_SECS: [u64; 3] = [1, 3, 8];

/// Starts a watcher and keeps its handle, so it stops with its account.
fn watch(a: &Arc<App>, w: Watch, rx: broadcast::Receiver<String>) {
    watches::save(&w.saved());
    let task = tokio::spawn(protect(w, rx));
    let mut tasks = a.tasks.lock().unwrap();
    tasks.retain(|t| !t.is_finished());
    tasks.push(task);
}

/// Picks up the stop loss watchers that were running when the app last stopped.
fn resume_watches(a: &Arc<App>) {
    for saved in watches::load(&a.id) {
        log(
            a,
            "info",
            format!(
                "Watching the entry on {} again, after a restart, to place its stop loss.",
                txt(&saved.entry, "tradingsymbol")
            ),
        );
        let rx = a.angel.events.subscribe();
        watch(a, Watch::new(a.clone(), saved, true), rx);
    }
}

fn is_terminal(status: &str) -> bool {
    matches!(
        status.to_lowercase().as_str(),
        "complete" | "cancelled" | "rejected"
    )
}

impl Watch {
    fn new(a: Arc<App>, s: watches::Saved, resumed: bool) -> Self {
        Watch {
            symbol: txt(&s.entry, "tradingsymbol"),
            a,
            entry: s.entry,
            spec: s.spec,
            max: s.max,
            ids: s.ids,
            filled: Default::default(),
            done: Default::default(),
            covered: s.covered,
            sl: s.sl,
            detected: None,
            tries: 0,
            retry_at: None,
            resumed,
        }
    }

    fn saved(&self) -> watches::Saved {
        watches::Saved {
            day: watches::today(),
            account: self.a.id.clone(),
            ids: self.ids.clone(),
            entry: self.entry.clone(),
            spec: self.spec.clone(),
            max: self.max,
            covered: self.covered,
            sl: self.sl.clone(),
        }
    }

    /// Units of the position this entry opened that no stop loss covers. None when it cannot be read.
    async fn room(&self) -> Option<u64> {
        let positions = self.a.angel.positions().await.ok()?;
        let book = self.a.angel.order_book().await.ok()?;
        let sign = if txt(&self.entry, "transactiontype") == "BUY" {
            1.0
        } else {
            -1.0
        };
        let held = positions.as_array()?.iter().find(|p| {
            ["exchange", "symboltoken", "producttype"]
                .iter()
                .all(|k| txt(p, k) == txt(&self.entry, k))
                && nf(p, "netqty") * sign > 0.0
        });
        Some(held.map_or(0, |p| {
            let have = stop_loss_units(&marked_orders(&book, Some(&positions)), p);
            (nf(p, "netqty").abs() - have).max(0.0) as u64
        }))
    }

    fn total_filled(&self) -> u64 {
        self.filled.values().sum::<f64>() as u64
    }

    /// Learns from an order row, whether it came from the WebSocket or from the order book.
    fn note(&mut self, o: &Value) {
        let id = txt(o, "orderid");
        if !self.ids.contains(&id) {
            return;
        }
        let f = nf(o, "filledshares");
        let e = self.filled.entry(id.clone()).or_insert(0.0);
        if f > *e {
            *e = f;
            self.detected.get_or_insert(Instant::now());
        }
        let st = {
            let s = txt(o, "orderstatus");
            if s.is_empty() {
                txt(o, "status")
            } else {
                s
            }
        };
        if is_terminal(&st) {
            self.done.insert(id);
        }
    }

    fn alert(&self, title: &str, message: String) {
        notice(
            &self.a,
            false,
            title,
            message,
            "Place the stop loss by hand from Positions now.",
        );
    }

    /// Places stop loss limit orders for whatever has filled and is not covered yet. What the broker clearly did not
    /// take is tried again; what may have reached it is never sent again.
    async fn arm(&mut self) {
        let filled = self.total_filled();
        if filled <= self.covered
            || self
                .retry_at
                .is_some_and(|t| tokio::time::Instant::now() < t)
        {
            return;
        }
        self.retry_at = None;
        if self.a.angel.session_info().await.is_none() {
            return;
        }
        let mut add = filled - self.covered;
        if self.resumed {
            let Some(room) = self.room().await else {
                return;
            };
            self.resumed = false;
            if room < add {
                log(&self.a, "info", format!("{}: {} filled units need no new stop loss (already covered, or the position was closed).", self.symbol, add - room));
                self.covered += add - room;
                add = room;
                watches::save(&self.saved());
                if add == 0 {
                    return;
                }
            }
        }
        let order = sl_order(&self.entry, add, &self.spec);
        // written down before sending: a restart in the middle must not send these again
        self.covered += add;
        watches::save(&self.saved());
        let (sent, err, failed, unsure) =
            send_slices(&self.a, &order, &scrips::slice_qty(add, self.max)).await;
        for s in &sent {
            self.sl
                .insert(txt(s, "orderid"), s["qty"].as_u64().unwrap_or(0));
        }
        let refused = failed - unsure;
        self.covered -= refused;
        if let Some(e) = err {
            let said = if e.broker.is_empty() {
                String::new()
            } else {
                format!(" Angel One said: {}.", e.broker)
            };
            let why = format!("{}. {}{said}", e.title, e.message);
            log(
                &self.a,
                "error",
                format!("Stop loss failed on {}: {why}", self.symbol),
            );
            if unsure > 0 {
                self.alert(
                    &format!("Stop loss may NOT be in place on {}", self.symbol),
                    format!("{unsure} units got no clear answer and are not sent again. Check the Orders page. {why}"),
                );
            }
            if refused > 0 {
                if let Some(secs) = SL_RETRY_SECS.get(self.tries as usize) {
                    self.tries += 1;
                    self.retry_at = Some(tokio::time::Instant::now() + Duration::from_secs(*secs));
                    self.alert(
                        &format!("Stop loss not placed yet on {}", self.symbol),
                        format!(
                            "{refused} units are NOT protected. Trying again in {secs} s. {why}"
                        ),
                    );
                } else {
                    self.tries = 0;
                    self.covered += refused; // given up on these; later fills are still covered
                    self.alert(
                        &format!("Stop loss NOT placed on {}", self.symbol),
                        format!(
                            "{refused} units are NOT protected after {} tries. {why}",
                            SL_RETRY_SECS.len() + 1
                        ),
                    );
                }
            }
        } else {
            self.tries = 0;
        }
        watches::save(&self.saved());
        if sent.is_empty() {
            return;
        }
        let placed: u64 = sent.iter().map(|s| s["qty"].as_u64().unwrap_or(0)).sum();
        let ids: Vec<String> = sent.iter().map(|s| txt(s, "orderid")).collect();
        let fast = self.detected.map(|d| d.elapsed().as_millis()).unwrap_or(0);
        log(&self.a, "ok", format!("Stop loss limit placed on {}: {placed} units, trigger {}, limit {}. Order number {}. {} ms after the fill was seen.",
            self.symbol, txt(&order, "triggerprice"), txt(&order, "price"), ids.join(", "), fast));
        notice(
            &self.a,
            true,
            "Stop loss placed",
            format!(
                "{}: {placed} units protected. Trigger {}, limit {}.",
                self.symbol,
                txt(&order, "triggerprice"),
                txt(&order, "price")
            ),
            "",
        );
    }

    /// An exchange can refuse a stop loss after Angel One accepted it (for example when the price is already
    /// past the trigger). That leaves the position naked, so it is reported at once.
    fn sl_refused(&mut self, id: &str, reason: &str) {
        if let Some(q) = self.sl.remove(id) {
            let e = AppError::from_broker("", reason);
            self.alert(
                &format!("Stop loss REJECTED on {}", self.symbol),
                format!(
                    "{q} units are NOT protected. {}. {} Angel One said: {}",
                    e.title, e.message, reason
                ),
            );
            log(
                &self.a,
                "error",
                format!("Stop loss rejected on {}: {}", self.symbol, reason),
            );
        }
    }
}

async fn protect(mut w: Watch, mut rx: broadcast::Receiver<String>) {
    follow(&mut w, &mut rx).await;
    watches::remove(&w.a.id, &w.ids);
}

async fn follow(w: &mut Watch, rx: &mut broadcast::Receiver<String>) {
    let a = w.a.clone();
    let mut logged_out = false;
    let started = Instant::now();
    let mut next_poll = tokio::time::Instant::now() + Duration::from_millis(600);
    let mut grace_until: Option<Instant> = None;
    loop {
        let retry = w.retry_at;
        tokio::select! {
            _ = tokio::time::sleep_until(retry.unwrap_or(next_poll)), if retry.is_some() => {}
            ev = rx.recv() => match ev {
                Ok(s) => {
                    let Ok(v) = serde_json::from_str::<Value>(&s) else { continue };
                    if v["type"] != "order" { continue }
                    let o = &v["order"];
                    w.note(o);
                    let id = txt(o, "orderid");
                    if v["code"] == "AB03" && w.sl.contains_key(&id) {
                        w.sl_refused(&id, &txt(o, "text"));
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => { next_poll = tokio::time::Instant::now(); }
                Err(_) => return,
            },
            _ = tokio::time::sleep_until(next_poll) => {
                let gap = if started.elapsed() < Duration::from_secs(120) { 2 } else { 5 };
                next_poll = tokio::time::Instant::now() + Duration::from_secs(gap);
                if a.angel.session_info().await.is_none() {
                    if !logged_out {
                        logged_out = true;
                        w.alert(&format!("Stop loss waiting for login: {}", w.symbol), "The login ended, so the stop loss cannot be placed until you log in again.".into());
                    }
                } else if let Ok(book) = a.angel.order_book_recent().await {
                    let rows = book.as_array().cloned().unwrap_or_default();
                    for o in &rows {
                        w.note(o);
                        let id = txt(o, "orderid");
                        let st = { let s = txt(o, "orderstatus"); if s.is_empty() { txt(o, "status") } else { s } };
                        if w.sl.contains_key(&id) && st.eq_ignore_ascii_case("rejected") { w.sl_refused(&id, &txt(o, "text")); }
                    }
                    let found = rows.iter().filter(|o| w.ids.contains(&txt(o, "orderid"))).count();
                    if found < w.ids.len() && started.elapsed() > Duration::from_secs(30) {
                        for i in w.ids.clone() { w.done.insert(i); } // the missing-order check already raised it
                    }
                }
            }
        }
        w.arm().await;
        if started.elapsed() > Duration::from_secs(8 * 3600) {
            notice(
                &a,
                false,
                "Stop loss watcher stopped",
                format!(
                    "The entry on {} was still not complete after 8 hours.",
                    w.symbol
                ),
                "Check Positions and add the stop loss by hand.",
            );
            return;
        }
        if w.ids.iter().all(|i| w.done.contains(i)) && w.covered >= w.total_filled() {
            if w.covered == 0 {
                notice(
                    &a,
                    false,
                    "No stop loss placed",
                    format!(
                        "The entry on {} did not fill, so no stop loss was needed.",
                        w.symbol
                    ),
                    "",
                );
                return;
            }
            // stay a little longer to catch a late rejection of the stop loss
            let g = *grace_until.get_or_insert_with(|| Instant::now() + Duration::from_secs(90));
            if Instant::now() > g {
                return;
            }
        }
    }
}

async fn token_for(a: &App, exchange: &str, symbol: &str, given: &str) -> String {
    if !given.is_empty() && given != "null" {
        return given.to_string();
    }
    a.scrips
        .read()
        .await
        .iter()
        .find(|i| i.exchange == exchange && i.symbol == symbol)
        .map(|i| i.token.clone())
        .unwrap_or_default()
}

async fn modify(State(a): State<Arc<App>>, Json(mut b): Json<Value>) -> R {
    // The order book sometimes has no token; fill it in from the instrument list.
    let tok = token_for(
        &a,
        &txt(&b, "exchange"),
        &txt(&b, "tradingsymbol"),
        &txt(&b, "symboltoken"),
    )
    .await;
    b["symboltoken"] = json!(tok);
    let id = txt(&b, "orderid");
    match a.angel.modify(&b).await {
        Ok(d) => {
            log(&a, "ok", format!("Modification sent for order {id}."));
            ok(d)
        }
        Err(e) => {
            log(
                &a,
                "error",
                format!("Order {id} not modified: {}. {}", e.title, e.message),
            );
            Err(e)
        }
    }
}

#[derive(Deserialize)]
struct CancelBody {
    #[serde(default)]
    variety: String,
    orderid: String,
}
async fn cancel(State(a): State<Arc<App>>, Json(b): Json<CancelBody>) -> R {
    match a.angel.cancel(&b.variety, &b.orderid).await {
        Ok(d) => {
            log(&a, "ok", format!("Cancel sent for order {}.", b.orderid));
            ok(d)
        }
        Err(e) => {
            log(
                &a,
                "error",
                format!(
                    "Order {} not cancelled (sent as {}): {}. {}{}",
                    b.orderid,
                    if b.variety.is_empty() {
                        "NORMAL"
                    } else {
                        &b.variety
                    },
                    e.title,
                    e.message,
                    if e.broker.is_empty() {
                        String::new()
                    } else {
                        format!("  Angel One said: {}", e.broker)
                    }
                ),
            );
            Err(e)
        }
    }
}

async fn open_orders(a: &App) -> Result<Vec<Value>, AppError> {
    Ok(cancellable(&a.angel.order_book().await?))
}

async fn cancel_all(State(a): State<Arc<App>>) -> R {
    let mut results = vec![];
    let book = a.angel.order_book().await?;
    for o in cancellable(&book) {
        let id = txt(&o, "orderid");
        match a.angel.cancel(&txt(&o, "variety"), &id).await {
            Ok(_) => results.push(json!({"orderid": id, "symbol": txt(&o, "tradingsymbol"), "ok": true})),
            Err(e) => results.push(json!({"orderid": id, "symbol": txt(&o, "tradingsymbol"), "ok": false, "error": err_json(&e)})),
        }
    }
    // looked up after the cancellations, so they are not held up
    let positions = a.angel.positions().await.ok();
    let app_only = app_ocos(&book, positions.as_ref()).len();
    let done = results.iter().filter(|r| r["ok"] == true).count();
    log(
        &a,
        "ok",
        format!(
            "Cancel all: {done} of {} open orders sent for cancellation.",
            results.len()
        ),
    );
    if app_only > 0 {
        log(
            &a,
            "error",
            format!(
                "{app_only} OCO order(s) were NOT cancelled. Cancel them in the Angel One app."
            ),
        );
    }
    ok(json!({"results": results, "app_only": app_only}))
}

fn exit_order(p: &Value) -> Option<Value> {
    let net = nf(p, "netqty");
    if net == 0.0 {
        return None;
    }
    Some(json!({
        "exchange": txt(p, "exchange"), "symboltoken": txt(p, "symboltoken"), "tradingsymbol": txt(p, "tradingsymbol"),
        "transactiontype": if net > 0.0 { "SELL" } else { "BUY" },
        "ordertype": "MARKET", "producttype": txt(p, "producttype"), "duration": "DAY",
        "quantity": net.abs() as u64, "ordertag": "exit",
    }))
}

fn yes() -> bool {
    true
}

#[derive(Deserialize, Default)]
struct ExitBody {
    #[serde(default)]
    key: String,
    /// units to close; leave out to close the whole position
    #[serde(default)]
    qty: Option<u64>,
    /// after a partial exit, shrink the stop loss orders so they never cover more than what is left
    #[serde(default = "yes")]
    trim_sl: bool,
}

/// Which stop loss orders to shrink so together they never cover more than the position. `sls` is (order id, units
/// waiting), newest first. Returns (order id, new quantity); 0 means cancel it.
pub fn trim_plan(sls: &[(String, u64)], position: u64) -> Vec<(String, u64)> {
    let total: u64 = sls.iter().map(|s| s.1).sum();
    if total <= position {
        return vec![];
    }
    let mut excess = total - position;
    let mut out = vec![];
    for (id, q) in sls {
        if excess == 0 {
            break;
        }
        let cut = excess.min(*q);
        out.push((id.clone(), q - cut));
        excess -= cut;
    }
    out
}

/// After part of a position was closed: make the open stop losses match what is left.
async fn trim_stop_losses(a: &App, p: &Value, left: u64) -> Result<usize, AppError> {
    let need = if nf(p, "netqty") > 0.0 { "SELL" } else { "BUY" };
    let mut mine: Vec<Value> = vec![];
    for o in open_orders(a).await? {
        if !txt(&o, "ordertype").starts_with("STOPLOSS")
            || txt(&o, "transactiontype") != need
            || txt(&o, "exchange") != txt(p, "exchange")
        {
            continue;
        }
        let tok = token_for(
            a,
            &txt(&o, "exchange"),
            &txt(&o, "tradingsymbol"),
            &txt(&o, "symboltoken"),
        )
        .await;
        if tok == txt(p, "symboltoken") {
            mine.push(o);
        }
    }
    mine.reverse(); // newest first: the latest stop loss is the first one to shrink
    let sls: Vec<(String, u64)> = mine
        .iter()
        .map(|o| {
            (
                txt(o, "orderid"),
                (nf(o, "quantity") - nf(o, "filledshares")).max(0.0) as u64,
            )
        })
        .collect();
    let mut done = 0;
    for (id, q) in trim_plan(&sls, left) {
        let Some(o) = mine.iter().find(|o| txt(o, "orderid") == id) else {
            continue;
        };
        if q == 0 {
            a.angel.cancel(&txt(o, "variety"), &id).await?;
        } else {
            let body = json!({
                "orderid": id, "variety": txt(o, "variety"), "exchange": txt(o, "exchange"), "tradingsymbol": txt(o, "tradingsymbol"),
                "symboltoken": txt(p, "symboltoken"), "ordertype": txt(o, "ordertype"), "producttype": txt(o, "producttype"),
                "duration": if txt(o, "duration").is_empty() { "DAY".to_string() } else { txt(o, "duration") },
                "transactiontype": txt(o, "transactiontype"), "quantity": q, "price": txt(o, "price"), "triggerprice": txt(o, "triggerprice"),
            });
            a.angel.modify(&body).await?;
        }
        done += 1;
    }
    Ok(done)
}

/// Closes a position (by key) or all of them with market orders, split to the exchange limit per order.
/// A full exit first cancels waiting orders on that instrument (a stop loss left behind could open a new position).
/// A partial exit (qty) leaves them and, by default, shrinks the stop loss to what is left.
async fn exit(State(a): State<Arc<App>>, Json(b): Json<ExitBody>) -> R {
    // A second exit before the first has filled would sell or buy the same units again.
    let guard = format!("exit|{}", b.key);
    {
        let mut r = a.recent.lock().unwrap();
        r.retain(|(at, _)| at.elapsed() < Duration::from_secs(10));
        if r.iter()
            .any(|(at, k)| *k == guard && at.elapsed() < Duration::from_secs(5))
        {
            return Err(AppError::new(
                409,
                "EXIT_BUSY",
                "An exit was just sent",
                "Sending it twice could leave you with a position on the other side.",
                "Wait 5 seconds, look at Positions, then exit again only if something is still open.",
            ));
        }
        r.push((Instant::now(), guard.clone()));
    }
    let result = exit_inner(&a, b).await;
    if result.as_ref().is_err_and(|e| !e.may_have_gone()) {
        a.recent.lock().unwrap().retain(|(_, k)| *k != guard);
    }
    result
}

async fn exit_inner(a: &Arc<App>, b: ExitBody) -> R {
    let positions = a.angel.positions().await?;
    // one order book call gives both lists, so an exit is not held up by the one-per-second book limit
    let order_book = a.angel.order_book().await?;
    let waiting = cancellable(&order_book);
    let ocos = app_ocos(&order_book, Some(&positions));
    let mut results = vec![];
    for p in positions.as_array().cloned().unwrap_or_default() {
        if !b.key.is_empty() && pos_key(&p) != b.key {
            continue;
        }
        let Some(order) = exit_order(&p) else {
            continue;
        };
        let symbol = txt(&p, "tradingsymbol");
        // a bracket position is closed through its own waiting orders: a fresh order would open a new one
        if txt(&p, "producttype") == "BO" {
            return Err(AppError::input(format!(
                "{symbol} is a bracket order. Cancel its waiting stop loss or target on the Orders page to close it."
            )));
        }
        let size = nf(&p, "netqty").abs() as u64;
        let inst = instr_for(a, &txt(&p, "exchange"), &txt(&p, "symboltoken"), &symbol).await;
        let (lot, max) = inst
            .as_ref()
            .map(|i| (i.lot as u64, i.max_qty))
            .unwrap_or((1, 0));
        let q = if b.key.is_empty() {
            size
        } else {
            b.qty.unwrap_or(size)
        };
        if q == 0 || q > size {
            return Err(AppError::input(format!(
                "You hold {size} units. Choose a quantity between 1 lot and {size}."
            )));
        }
        if lot > 1 && q % lot != 0 {
            return Err(AppError::input(format!(
                "{q} units is not a whole number of lots. One lot is {lot} units."
            )));
        }
        let partial = q < size;
        let mut q = q;
        let mut cancelled = 0;
        let mut kept: Vec<AppError> = vec![];
        if !partial {
            for o in &waiting {
                let tok = token_for(
                    a,
                    &txt(o, "exchange"),
                    &txt(o, "tradingsymbol"),
                    &txt(o, "symboltoken"),
                )
                .await;
                if txt(o, "exchange") == txt(&p, "exchange")
                    && tok == txt(&p, "symboltoken")
                    && txt(o, "producttype") == txt(&p, "producttype")
                {
                    match a.angel.cancel(&txt(o, "variety"), &txt(o, "orderid")).await {
                        Ok(_) => cancelled += 1,
                        Err(e) => kept.push(e),
                    }
                }
            }
        }
        // A cancel is often refused because that order has just filled. Closing the old quantity again would then
        // open a position on the other side, so the position is read again first.
        if let Some(e) = kept.first() {
            let now = a.angel.positions().await?;
            let net = now
                .as_array()
                .and_then(|l| l.iter().find(|x| pos_key(x) == pos_key(&p)))
                .map(|x| nf(x, "netqty"))
                .unwrap_or(0.0);
            let left = if (net > 0.0) == (nf(&p, "netqty") > 0.0) {
                net.abs() as u64
            } else {
                0
            };
            if left == 0 {
                notice(
                    a,
                    false,
                    &format!("No exit order was needed on {symbol}"),
                    "The position was already closed, probably by an order that filled a moment ago.".into(),
                    "Check Positions and the Orders page.",
                );
                results.push(json!({"symbol": symbol, "ok": true, "orders": [], "cancelled": cancelled, "trimmed": 0, "exited": 0, "oco_left": 0}));
                continue;
            }
            q = q.min(left);
            notice(
                a,
                false,
                &format!("A waiting order on {symbol} could not be cancelled"),
                format!("{}. {} The exit is still being sent.", e.title, e.message),
                "Check the Orders page. A leftover stop loss that fires later can open a new position.",
            );
        }
        let (sent, err, failed, _) = send_slices(a, &order, &scrips::slice_qty(q, max)).await;
        if sent.is_empty() {
            let e = err.unwrap_or_else(AppError::session_over);
            log(
                a,
                "error",
                format!("Exit failed for {symbol}: {}. {}", e.title, e.message),
            );
            if cancelled > 0 {
                notice(
                    a,
                    false,
                    &format!("{symbol} may be open with NO stop loss"),
                    format!("{cancelled} waiting order(s) were cancelled, but the exit did not go through. {}. {}", e.title, e.message),
                    "Check Positions now. Exit again, or put the stop loss back.",
                );
            }
            results.push(json!({"symbol": symbol, "ok": false, "error": err_json(&e)}));
            continue;
        }
        let exited: u64 = sent.iter().map(|s| s["qty"].as_u64().unwrap_or(0)).sum();
        let ids: Vec<String> = sent.iter().map(|s| txt(s, "orderid")).collect();
        log(
            a,
            "ok",
            format!(
                "{} sent: {} {} {}. Order number {}.{}",
                if partial { "Partial exit" } else { "Exit" },
                txt(&order, "transactiontype"),
                exited,
                symbol,
                ids.join(", "),
                if cancelled > 0 {
                    format!(" {cancelled} waiting order(s) cancelled first.")
                } else {
                    String::new()
                }
            ),
        );
        follow_up(a, ids.clone(), Kind::Exit);
        gtt_reminder(
            a,
            txt(&p, "exchange"),
            txt(&p, "symboltoken"),
            symbol.clone(),
        );
        let mut trimmed = 0;
        if partial && b.trim_sl {
            match trim_stop_losses(a, &p, size - exited).await {
                Ok(n) => {
                    trimmed = n;
                    if n > 0 {
                        log(
                            a,
                            "ok",
                            format!(
                                "Stop loss on {symbol} reduced to match the {} units left.",
                                size - exited
                            ),
                        );
                    }
                }
                Err(e) => notice(
                    a,
                    false,
                    &format!("Stop loss on {symbol} could not be reduced"),
                    format!(
                        "{} units are left but the stop loss still covers more. {}. {}",
                        size - exited,
                        e.title,
                        e.message
                    ),
                    "Fix the stop loss quantity in Orders, so it matches what is left.",
                ),
            }
        }
        // Executor cannot cancel an OCO made in the Angel One app: say so, because one left behind can open a new position
        let mut oco_left = 0.0;
        for o in &ocos {
            let tok = token_for(
                a,
                &txt(o, "exchange"),
                &txt(o, "tradingsymbol"),
                &txt(o, "symboltoken"),
            )
            .await;
            if txt(o, "exchange") == txt(&p, "exchange") && tok == txt(&p, "symboltoken") {
                oco_left += nf(o, "quantity") - nf(o, "filledshares");
            }
        }
        if oco_left > 0.0 {
            log(
                a,
                "error",
                format!("Check in the Angel One app that the OCO order for {oco_left} units of {symbol} is gone. Executor cannot cancel it."),
            );
        }
        if let Some(e) = &err {
            results.push(json!({"symbol": symbol, "ok": false, "error": err_json(e), "sent": exited, "unsent": failed, "oco_left": oco_left}));
        } else {
            results.push(json!({"symbol": symbol, "ok": true, "orders": sent, "cancelled": cancelled, "trimmed": trimmed, "exited": exited, "oco_left": oco_left}));
        }
    }
    ok(json!({"results": results}))
}

#[derive(Deserialize)]
struct SlBody {
    key: String,
    trigger: Value,
    price: Value,
    /// units to protect; leave out for the whole position
    #[serde(default)]
    qty: Option<u64>,
    /// place it even though stop losses already cover this much of the position
    #[serde(default)]
    allow_extra: bool,
}

/// One stop loss at a time per position: two requests would both find no stop loss and both place one, and when
/// both fire the second opens a new position.
async fn stoploss(State(a): State<Arc<App>>, Json(b): Json<SlBody>) -> R {
    let guard = format!("sl|{}", b.key);
    {
        let mut r = a.recent.lock().unwrap();
        r.retain(|(at, _)| at.elapsed() < Duration::from_secs(10));
        if r.iter()
            .any(|(at, k)| *k == guard && at.elapsed() < Duration::from_secs(5))
        {
            return Err(AppError::new(
                409,
                "SL_BUSY",
                "A stop loss was just sent",
                "Sending it twice could open a new position when both fire.",
                "Wait 5 seconds, look at Orders, then add another only if it is still needed.",
            ));
        }
        r.push((Instant::now(), guard.clone()));
    }
    let result = place_stoploss(&a, b).await;
    if result.as_ref().is_err_and(|e| !e.may_have_gone()) {
        a.recent.lock().unwrap().retain(|(_, k)| *k != guard);
    }
    result
}

/// Puts a stop loss LIMIT order on an open position (all of it or `qty` units), on the opposite side. Split to the
/// exchange limit per order when needed.
async fn place_stoploss(a: &Arc<App>, b: SlBody) -> R {
    let positions = a.angel.positions().await?;
    let p = positions
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .find(|p| pos_key(p) == b.key)
        .ok_or_else(|| {
            AppError::input("That position is not open any more. Refresh and try again.")
        })?;
    let entry_like = json!({
        "exchange": txt(&p, "exchange"), "symboltoken": txt(&p, "symboltoken"), "tradingsymbol": txt(&p, "tradingsymbol"),
        "transactiontype": if nf(&p, "netqty") > 0.0 { "BUY" } else { "SELL" }, "producttype": txt(&p, "producttype"),
    });
    let size = nf(&p, "netqty").abs() as u64;
    if size == 0 {
        return Err(AppError::input("That position is already closed."));
    }
    if txt(&p, "producttype") == "BO" {
        return Err(AppError::input(
            "This is a bracket order: it already has its own stop loss.",
        ));
    }
    let net = b.qty.unwrap_or(size);
    if net == 0 || net > size {
        return Err(AppError::input(format!(
            "You hold {size} units. Choose a quantity between 1 lot and {size}."
        )));
    }
    if !b.allow_extra {
        let book = a.angel.order_book().await?;
        let have = stop_loss_units(&marked_orders(&book, Some(&positions)), &p) as u64;
        if have + net > size {
            return Err(AppError::new(
                409,
                "SL_EXISTS",
                "There is already a stop loss",
                format!("Stop loss orders for {have} of your {size} units are already waiting. Adding {net} more would cover {} units. If both fire, the extra units open a new position.", have + net),
                "Change the existing stop loss on the Orders page instead. Press 'Place anyway' only if you know the old one is gone.",
            ));
        }
    }
    let spec = json!({"trigger": b.trigger, "price": b.price});
    let inst = instr_for(
        a,
        &txt(&p, "exchange"),
        &txt(&p, "symboltoken"),
        &txt(&p, "tradingsymbol"),
    )
    .await;
    let (lot, max) = inst.map(|i| (i.lot as u64, i.max_qty)).unwrap_or((1, 0));
    if lot > 1 && !net.is_multiple_of(lot) {
        return Err(AppError::input(format!(
            "{net} units is not a whole number of lots. One lot is {lot} units."
        )));
    }
    let order = sl_order(&entry_like, net, &spec);
    angel::build_place(&order)?; // trigger and limit checked before anything is sent
    let (sent, err, failed, _) = send_slices(a, &order, &scrips::slice_qty(net, max)).await;
    if sent.is_empty() {
        let e = err.unwrap_or_else(AppError::session_over);
        log(
            a,
            "error",
            format!(
                "Stop loss not placed on {}: {}. {}",
                txt(&p, "tradingsymbol"),
                e.title,
                e.message
            ),
        );
        return Err(e);
    }
    let ids: Vec<String> = sent.iter().map(|s| txt(s, "orderid")).collect();
    log(
        a,
        "ok",
        format!(
            "Stop loss limit placed on {}: {} units, trigger {}, limit {}. Order number {}.",
            txt(&p, "tradingsymbol"),
            net - failed,
            txt(&order, "triggerprice"),
            txt(&order, "price"),
            ids.join(", ")
        ),
    );
    follow_up(a, ids, Kind::StopLoss);
    ok(json!({"orders": sent, "error": err.as_ref().map(err_json), "unsent": failed}))
}

// ------------------------------------------------------------------ GTT rules

async fn gtt_list(State(a): State<Arc<App>>) -> R {
    let mut rules = a.angel.gtt_rules().await?;
    strip_account(&mut rules);
    let all = a.scrips.read().await.clone();
    let idx = a.index.read().await.clone();
    if let Some(list) = rules.as_array_mut() {
        for r in list.iter_mut() {
            let inst = scrips::find(
                &all,
                &idx,
                &txt(r, "exchange"),
                &txt(r, "symboltoken"),
                &txt(r, "tradingsymbol"),
            );
            add_meta(r, inst);
        }
    }
    ok(rules)
}

/// After an unclear failure the rule may exist already, so the user is told to look before trying again.
fn gtt_failed(a: &App, what: &str, mut e: AppError) -> AppError {
    if e.may_have_gone() {
        e.hint = "Do not send it again yet. Press Refresh on the GTT page and check first.".into();
    }
    log(
        a,
        "error",
        format!("GTT {what}: {}. {}", e.title, e.message),
    );
    e
}

/// Reads a rule back after writing it and says when Angel One did not store what was asked.
async fn gtt_confirm(a: &App, id: &str, asked: &Value) -> Option<String> {
    let warning = match a.angel.gtt_details(id).await {
        Ok(stored) => gtt::read_back(asked, &stored),
        Err(e) => Some(format!(
            "Angel One accepted the rule, but it could not be read back to check it. {}",
            e.title
        )),
    };
    if let Some(w) = &warning {
        notice(
            a,
            false,
            "Check this GTT rule",
            w.clone(),
            "Open the GTT list in the Angel One app. Cancel the rule if it is not what you wanted.",
        );
    }
    warning
}

async fn gtt_create(State(a): State<Arc<App>>, Json(b): Json<Value>) -> R {
    let body = gtt::build_create(&b)?;
    let key = format!("gtt|{body}");
    {
        let mut r = a.recent.lock().unwrap();
        r.retain(|(at, _)| at.elapsed() < Duration::from_secs(10));
        if r.iter().any(|(_, k)| *k == key) {
            return Err(AppError::new(
                409,
                "DUPLICATE",
                "The same GTT rule was just sent",
                "An identical rule went out a few seconds ago.",
                "Press Refresh on the GTT page before making another one.",
            ));
        }
        r.push((Instant::now(), key.clone()));
    }
    let what = format!(
        "{} {} {}",
        txt(&body, "transactiontype"),
        txt(&body, "qty"),
        txt(&body, "tradingsymbol")
    );
    match a.angel.gtt_write("createRule", body.clone()).await {
        Ok(d) => {
            let id = txt(&d, "id");
            log(&a, "ok", format!("GTT rule {id} created: {what}."));
            let warning = gtt_confirm(&a, &id, &body).await;
            ok(json!({"id": id, "warning": warning}))
        }
        Err(e) => {
            if !e.may_have_gone() {
                a.recent.lock().unwrap().retain(|(_, k)| *k != key);
            }
            Err(gtt_failed(&a, &format!("not created ({what})"), e))
        }
    }
}

async fn gtt_modify(State(a): State<Arc<App>>, Json(b): Json<Value>) -> R {
    let body = gtt::build_modify(&b)?;
    let id = txt(&body, "id");
    match a.angel.gtt_write("modifyRule", body.clone()).await {
        Ok(_) => {
            log(&a, "ok", format!("GTT rule {id} changed."));
            let warning = gtt_confirm(&a, &id, &body).await;
            ok(json!({"id": id, "warning": warning}))
        }
        Err(e) => Err(gtt_failed(&a, &format!("rule {id} not changed"), e)),
    }
}

async fn gtt_cancel(State(a): State<Arc<App>>, Json(b): Json<Value>) -> R {
    let body = gtt::build_cancel(&b)?;
    let id = txt(&body, "id");
    match a.angel.gtt_write("cancelRule", body).await {
        Ok(_) => {
            log(&a, "ok", format!("GTT rule {id} cancelled."));
            ok(json!({"id": id}))
        }
        Err(e) => Err(gtt_failed(&a, &format!("rule {id} not cancelled"), e)),
    }
}

/// A GTT rule left on an instrument after an exit can open a new position when it fires, so it is pointed out.
fn gtt_reminder(a: &Arc<App>, exchange: String, token: String, symbol: String) {
    let a = a.clone();
    tokio::spawn(async move {
        let Ok(rules) = a.angel.gtt_rules().await else {
            return;
        };
        let left = gtt::rows(&rules)
            .iter()
            .filter(|r| txt(r, "exchange") == exchange && txt(r, "symboltoken") == token)
            .count();
        if left > 0 {
            notice(
                &a,
                false,
                &format!("{symbol} still has a GTT rule"),
                format!(
                    "{left} GTT rule(s) are still active on it. They are not cancelled by an exit."
                ),
                "Open the GTT page and cancel or change them.",
            );
        }
    });
}

// ------------------------------------------------------------------ convert position

/// The convert request for the position row `p`, moving `qty` units to the other product.
fn convert_body(p: &Value, qty: u64) -> Result<Value, AppError> {
    let net = nf(p, "netqty");
    let size = net.abs() as u64;
    if size == 0 {
        return Err(AppError::input("That position is already closed."));
    }
    if qty == 0 || qty > size {
        return Err(AppError::input(format!(
            "You hold {size} units. Choose a quantity between 1 and {size}."
        )));
    }
    let old = txt(p, "producttype");
    let derivative = matches!(txt(p, "exchange").as_str(), "NFO" | "BFO" | "MCX");
    let new = match old.as_str() {
        "INTRADAY" if derivative => "CARRYFORWARD",
        "INTRADAY" => "DELIVERY",
        "CARRYFORWARD" | "DELIVERY" | "MARGIN" => "INTRADAY",
        _ => {
            return Err(AppError::input(
                "This kind of position cannot be converted here.",
            ))
        }
    };
    let mut body = json!({
        "oldproducttype": old, "newproducttype": new,
        "transactiontype": if net > 0.0 { "BUY" } else { "SELL" },
        "quantity": qty, "type": "DAY",
    });
    for k in [
        "exchange",
        "symboltoken",
        "tradingsymbol",
        "symbolname",
        "instrumenttype",
        "priceden",
        "pricenum",
        "genden",
        "gennum",
        "precision",
        "multiplier",
        "boardlotsize",
        "buyqty",
        "sellqty",
        "buyamount",
        "sellamount",
    ] {
        body[k] = json!(txt(p, k));
    }
    Ok(body)
}

#[derive(Deserialize)]
struct ConvertBody {
    key: String,
}

async fn convert(State(a): State<Arc<App>>, Json(b): Json<ConvertBody>) -> R {
    let positions = a.angel.positions().await?;
    let p = positions
        .as_array()
        .and_then(|l| l.iter().find(|p| pos_key(p) == b.key))
        .ok_or_else(|| {
            AppError::input("That position is not open any more. Refresh and try again.")
        })?;
    let body = convert_body(p, nf(p, "netqty").abs() as u64)?;
    let symbol = txt(p, "tradingsymbol");
    let new = txt(&body, "newproducttype");
    if let Err(mut e) = a.angel.convert_position(body).await {
        if e.may_have_gone() {
            e.hint = "Press Refresh on Positions and check the product before trying again.".into();
        }
        log(
            &a,
            "error",
            format!("{symbol} not converted: {}. {}", e.title, e.message),
        );
        return Err(e);
    }
    log(&a, "ok", format!("{symbol} converted to {new}."));
    ok(json!({"product": new}))
}

// ------------------------------------------------------------------ Zerodha only

#[derive(Deserialize)]
struct KiteSession {
    /// the request token, or the whole address Zerodha redirected to
    request_token: String,
}

/// For a server the redirect cannot reach (a VPS opened through a tunnel): the address is pasted in by hand.
async fn kite_session(State(a): State<Arc<App>>, Json(b): Json<KiteSession>) -> R {
    if !a.angel.is_kite() {
        return Err(AppError::input("This is not a Zerodha account."));
    }
    let text = b.request_token.trim();
    let token = text
        .split_once("request_token=")
        .map(|(_, rest)| rest.split('&').next().unwrap_or(""))
        .unwrap_or(text);
    a.angel.kite_finish(token).await?;
    log(&a, "ok", "Logged in to Zerodha.".into());
    ok(json!({"loggedIn": true}))
}

#[derive(Deserialize)]
struct KiteCall {
    method: String,
    path: String,
    #[serde(default)]
    query: Vec<(String, String)>,
    #[serde(default)]
    form: Vec<(String, String)>,
    #[serde(default)]
    json: Option<Value>,
}

/// Every other documented Kite request (alerts, quotes, candles, holdings authorisation, margins, mutual funds,
/// iceberg and other order varieties). The list of what may be asked is in kite.rs.
async fn kite_call(State(a): State<Arc<App>>, Json(b): Json<KiteCall>) -> R {
    if !a.angel.is_kite() {
        return Err(AppError::input("This is not a Zerodha account."));
    }
    let writes = !b.method.eq_ignore_ascii_case("GET");
    let result = a
        .angel
        .kite_call(&b.method, &b.path, &b.query, &b.form, b.json.as_ref())
        .await;
    // margin and charge sums are POSTs that change nothing
    if writes && !b.path.starts_with("/margins") && !b.path.starts_with("/charges") {
        match &result {
            Ok(_) => log(
                &a,
                "ok",
                format!("Zerodha accepted: {} {}", b.method.to_uppercase(), b.path),
            ),
            Err(e) => log(
                &a,
                "error",
                format!(
                    "{} {} failed: {}. {}",
                    b.method.to_uppercase(),
                    b.path,
                    e.title,
                    e.message
                ),
            ),
        }
    }
    let mut data = result?;
    if b.path == "/portfolio/holdings/authorise" {
        // the person finishes it on CDSL's page, reached through this address
        let request = txt(&data, "request_id");
        let key = a.angel.api_key().await.unwrap_or_default();
        data["url"] = json!(format!(
            "{}/connect/portfolio/authorise/holdings/{key}/{request}",
            kite::login_base()
        ));
    }
    ok(data)
}

// ------------------------------------------------------------------ Kotak Neo only

#[derive(Deserialize)]
struct KotakCall {
    path: String,
    #[serde(default)]
    query: Vec<(String, String)>,
}

/// Quotes with depth, candles, expiries and option chain, for the Kotak page. Read only.
async fn kotak_data(State(a): State<Arc<App>>, Json(b): Json<KotakCall>) -> R {
    if !a.angel.is_kotak() {
        return Err(AppError::input("This is not a Kotak Neo account."));
    }
    ok(a.angel.kotak_data(&b.path, &b.query).await?)
}

/// Every stage one order went through.
async fn kotak_history(
    State(a): State<Arc<App>>,
    Query(q): Query<std::collections::HashMap<String, String>>,
) -> R {
    if !a.angel.is_kotak() {
        return Err(AppError::input("This is not a Kotak Neo account."));
    }
    ok(a.angel
        .kotak_history(q.get("id").map(String::as_str).unwrap_or_default())
        .await?)
}

// ------------------------------------------------------------------ page and live feed

async fn not_built() -> Html<&'static str> {
    Html("<body style='font:14px Segoe UI;background:#1f1f1f;color:#ccc;padding:40px'>The page is not built yet. Open a terminal in the web folder and run <code>npm install</code> then <code>npm run build</code>, then reload.</body>")
}

async fn live(ws: WebSocketUpgrade, State(a): State<Arc<App>>) -> impl IntoResponse {
    ws.on_upgrade(move |sock| pump(sock, a))
}

async fn pump(mut sock: WebSocket, a: Arc<App>) {
    let mut rx = a.angel.events.subscribe();
    let _ = sock
        .send(Message::Text(
            json!({"type":"ws","connected": a.ws_up.load(Ordering::Relaxed)})
                .to_string()
                .into(),
        ))
        .await;
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(t) => { if sock.send(Message::Text(t.into())).await.is_err() { break; } }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            },
            m = sock.recv() => match m {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            }
        }
    }
}

fn root_dir() -> std::path::PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        for a in exe.ancestors().skip(1) {
            if a.join("web").is_dir() {
                return a.to_path_buf();
            }
        }
    }
    std::env::current_dir().unwrap_or_default()
}

/// Every call of one account's desk. Served for the main account at /api/..., and for any account at /a/<id>/api/...
fn api_router() -> Router<Arc<App>> {
    Router::new()
        .route("/live", get(live))
        .route("/api/session", get(session))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/funds", get(funds))
        .route("/api/book", get(book))
        .route("/api/feed/watch", post(feed_watch))
        .route("/api/orders", get(orders))
        .route("/api/oco_check", get(oco_check))
        .route("/api/trades", get(trades))
        .route("/api/positions", get(positions))
        .route("/api/holdings", get(holdings))
        .route("/api/ltp", get(ltp))
        .route("/api/margin", post(margin))
        .route("/api/market_rule", get(market_rule).post(set_market_rule))
        .route("/api/basket/check", post(basket::check))
        .route("/api/basket/send", post(basket::send))
        .route("/api/search", get(search))
        .route("/api/chain", get(chain))
        .route("/api/order/check", post(check))
        .route("/api/order/place", post(place))
        .route("/api/order/modify", post(modify))
        .route("/api/order/cancel", post(cancel))
        .route("/api/order/cancel_all", post(cancel_all))
        .route("/api/exit", post(exit))
        .route("/api/stoploss", post(stoploss))
        .route("/api/gtt", get(gtt_list))
        .route("/api/gtt/create", post(gtt_create))
        .route("/api/gtt/modify", post(gtt_modify))
        .route("/api/gtt/cancel", post(gtt_cancel))
        .route("/api/convert", post(convert))
        .route("/api/kite/session", post(kite_session))
        .route("/api/kite/call", post(kite_call))
        .route("/api/kotak/data", post(kotak_data))
        .route("/api/kotak/history", get(kotak_history))
}

#[tokio::main]
async fn main() {
    let root = root_dir();
    let _ = std::env::set_current_dir(&root);
    let _ = dotenvy::from_path(root.join(".env"));
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "angel_executor=info".into()),
        )
        .init();

    let shared = hub::Shared::default();
    let main_cfg = hub::main_cfg();
    let main_app = hub::start_app("main".into(), main_cfg, &shared);
    {
        let shared = shared.clone();
        tokio::spawn(async move {
            match scrips::load().await {
                Ok(v) => {
                    tracing::info!("instrument list ready: {} contracts", v.len());
                    *shared.scrip_note.write().await = String::new();
                    *shared.index.write().await = Arc::new(scrips::build_index(&v));
                    *shared.scrips.write().await = Arc::new(v);
                }
                Err(e) => {
                    tracing::warn!("{e}");
                    *shared.scrip_note.write().await =
                        format!("Instrument search is not available: {e}");
                }
            }
        });
    }
    // The other accounts saved in accounts.json start the same way as the main one.
    let hub = hub::Hub::start(main_app.clone(), shared.clone(), root.join("accounts.json")).await;

    let router = api_router()
        .with_state(main_app)
        .merge(hub::router().with_state(hub));
    let dist = std::path::PathBuf::from("web").join("dist");
    let router = if dist.join("index.html").exists() {
        router.fallback_service(
            ServeDir::new(&dist).fallback(ServeFile::new(dist.join("index.html"))),
        )
    } else {
        router.fallback(get(not_built))
    };

    let bind = {
        let b = env("BIND");
        if b.is_empty() {
            "127.0.0.1:8787".to_string()
        } else {
            b
        }
    };
    let listener = match tokio::net::TcpListener::bind(&bind).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("Cannot open {bind}: {e}. Another copy of the app may already be running. Close it, or change BIND in .env.");
            std::process::exit(1);
        }
    };
    println!("Executor is running. Open http://{bind} in your browser.");
    axum::serve(listener, router).await.unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_loss_the_price_has_already_passed_is_refused() {
        let order = |side: &str, kind: &str, price: f64| json!({"transactiontype":side,"ordertype":kind,"price":price});
        assert!(passed_stop_loss(&order("BUY", "LIMIT", 100.0), 101.0, None).is_some());
        assert!(passed_stop_loss(&order("BUY", "LIMIT", 100.0), 95.0, Some(90.0)).is_some());
        assert!(passed_stop_loss(&order("BUY", "LIMIT", 100.0), 95.0, Some(99.0)).is_none());
        assert!(passed_stop_loss(&order("SELL", "MARKET", 0.0), 90.0, Some(100.0)).is_some());
        assert!(passed_stop_loss(&order("SELL", "MARKET", 0.0), 110.0, Some(100.0)).is_none());
        // a breakout entry fills at its own price, not at today's
        assert!(
            passed_stop_loss(&order("BUY", "STOPLOSS_LIMIT", 120.0), 110.0, Some(100.0)).is_none()
        );
        // no price known: nothing to judge by
        assert!(passed_stop_loss(&order("BUY", "MARKET", 0.0), 110.0, None).is_none());
    }

    /// An account logged in to a pretend broker that refuses the first `refuse` orders and holds `held` units.
    async fn pretend(name: &str, refuse: usize, held: i64) -> (Arc<App>, Arc<Mutex<Vec<Value>>>) {
        let got: Arc<Mutex<Vec<Value>>> = Default::default();
        let g = got.clone();
        let router = Router::new()
            .route(
                "/rest/secure/angelbroking/order/v1/placeOrder",
                post(move |Json(b): Json<Value>| async move {
                    let mut all = g.lock().unwrap();
                    all.push(b);
                    Json(if all.len() <= refuse {
                        json!({"status": false, "errorcode": "AB4036", "message": "no"})
                    } else {
                        json!({"status": true, "data": {"orderid": format!("S{}", all.len())}})
                    })
                }),
            )
            .route(
                "/rest/secure/angelbroking/order/v1/getOrderBook",
                // for the chase test, every order placed stays waiting at the price it was last given
                get({
                    let (placed, open) = (got.clone(), name.starts_with("chase"));
                    move || async move {
                        let all = placed.lock().unwrap().clone();
                        let rows: Vec<Value> = all.iter().filter(|o| open && o.get("orderid").is_none()).enumerate()
                            .map(|(i, o)| {
                                let id = format!("S{}", i + 1);
                                let changed = all.iter().rev().find(|c| c["orderid"] == id.as_str()).map(|c| c["price"].clone());
                                json!({"orderid": id, "orderstatus": "open", "price": changed.unwrap_or_else(|| o["price"].clone()), "quantity": o["quantity"], "variety": "NORMAL"})
                            })
                            .collect();
                        Json(json!({"status": true, "data": rows}))
                    }
                }),
            )
            .route(
                "/rest/secure/angelbroking/order/v1/modifyOrder",
                post({
                    let changes = got.clone();
                    move |Json(b): Json<Value>| async move {
                        changes.lock().unwrap().push(b.clone());
                        Json(json!({"status": true, "data": {"orderid": b["orderid"]}}))
                    }
                }),
            )
            .route(
                "/rest/secure/angelbroking/order/v1/getPosition",
                get(move || async move {
                    Json(json!({"status": true, "data": [{"exchange":"NFO","symboltoken":"1","producttype":"INTRADAY","netqty": held.to_string()}]}))
                }),
            )
            .route(
                "/rest/secure/angelbroking/order/v1/getLtpData",
                // no price for one token, to check that nothing is sent without one
                post(|Json(b): Json<Value>| async move {
                    let ltp = if b["symboltoken"] == "404" { 0.0 } else { 100.0 };
                    Json(json!({"status": true, "data": {"ltp": ltp}}))
                }),
            )
            .route(
                "/rest/secure/angelbroking/user/v1/getRMS",
                get(|| async { Json(json!({"status": true, "data": {"net": "100000"}})) }),
            )
            .route(
                "/rest/secure/angelbroking/margin/v1/batch",
                // one lakh and more for a sold leg without enough hedge, a small figure otherwise
                post(|Json(b): Json<Value>| async move {
                    let legs = b["positions"].as_array().cloned().unwrap_or_default();
                    let sold = legs.iter().filter(|l| l["tradeType"] == "SELL").count();
                    let need = if sold > 1 { 250_000.0 } else { 40_000.0 };
                    Json(json!({"status": true, "data": {"totalMarginRequired": need}}))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let app = Arc::new(App {
            id: name.into(),
            cfg: Default::default(),
            angel: Arc::new(Angel::pretend(address).await),
            ws_up: Default::default(),
            feed: Default::default(),
            recent: Default::default(),
            money: Default::default(),
            screen: Default::default(),
            market: Default::default(),
            basket: Default::default(),
            scrips: Default::default(),
            index: Default::default(),
            scrip_note: Default::default(),
            tasks: Default::default(),
        });
        // the tests of market orders sent as limits need the setting that Angel One accounts start without
        market::set_rule(&app, market::Rule::default()).unwrap();
        (app, got)
    }

    fn leg(side: &str, token: u32) -> Value {
        json!({"exchange":"NFO","symboltoken":token.to_string(),"tradingsymbol":format!("X{token}"),"transactiontype":side,"ordertype":"MARKET","producttype":"INTRADAY","duration":"DAY","quantity":65})
    }

    async fn basket_of(a: &Arc<App>, orders: Vec<Value>) -> Result<Value, AppError> {
        let body = serde_json::from_value(json!({"orders": orders})).unwrap();
        basket::send(State(a.clone()), Json(body))
            .await
            .map(|r| r.0["data"].clone())
    }

    #[tokio::test]
    async fn a_basket_without_enough_margin_sends_nothing() {
        let (a, got) = pretend("margin", 0, 0).await;
        let e = basket_of(
            &a,
            vec![leg("SELL", 2), leg("SELL", 3), leg("BUY", 4), leg("BUY", 5)],
        )
        .await
        .unwrap_err();
        assert_eq!(e.code, "MARGIN");
        assert!(got.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn eighteen_legs_go_buys_first_and_sells_the_moment_they_fill() {
        let (a, got) = pretend("eighteen", 0, 0).await;
        // the order updates an exchange would send: every order filled, shortly after it is placed
        let (app, placed) = (a.clone(), got.clone());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(100)).await;
                let n = placed.lock().unwrap().len();
                for i in 1..=n {
                    app.angel.emit("order", json!({"code":"AB05","order":{"orderid":format!("S{i}"),"orderstatus":"complete"}}));
                }
            }
        });
        // one sold leg only, so the pretend broker's margin figure stays small
        let mut orders: Vec<Value> = (10..27).map(|t| leg("BUY", t)).collect();
        orders.insert(0, leg("SELL", 99));
        // as in use: the prices are streaming by the time Send is pressed
        for t in (10..27).chain([99]) {
            a.feed.pretend_price("NFO", &t.to_string(), 100.0);
        }
        let began = Instant::now();
        let d = basket_of(&a, orders).await.unwrap();
        let took = began.elapsed();
        assert_eq!(d["sent"], 18, "{d}");
        let sent = got.lock().unwrap();
        assert_eq!(sent.len(), 18);
        assert_eq!(sent[17]["transactiontype"], "SELL");
        // market legs go as limits just past the last price of 100: above to buy, below to sell
        assert_eq!(
            (sent[0]["ordertype"].as_str(), sent[0]["price"].as_str()),
            (Some("LIMIT"), Some("102.50"))
        );
        assert_eq!(sent[17]["price"].as_str(), Some("97.50"));
        assert!(sent[..17].iter().all(|o| o["transactiontype"] == "BUY"));
        // 8 order calls in 1.05 s, so 18 take a little over two seconds and no more
        println!("18 legs in {took:?}");
        assert!(took < Duration::from_secs(5), "{took:?}");
    }

    #[tokio::test]
    async fn a_basket_checked_ahead_goes_without_waiting_and_not_after_an_order_update() {
        let (a, got) = pretend("ahead", 0, 0).await;
        let orders: Vec<Value> = (10..18).map(|t| leg("BUY", t)).collect();
        let body = || serde_json::from_value(json!({"orders": orders})).unwrap();
        let _ = basket::check(State(a.clone()), Json(body())).await.unwrap();
        assert!(got.lock().unwrap().is_empty()); // a check sends nothing
        let began = Instant::now();
        let d = basket::send(State(a.clone()), Json(body()))
            .await
            .unwrap()
            .0["data"]
            .clone();
        println!("8 legs checked ahead: {:?}", began.elapsed());
        assert_eq!(d["sent"], 8, "{d}");

        let (a, _) = pretend("stale", 0, 0).await;
        let asked = Instant::now();
        std::thread::sleep(Duration::from_millis(20));
        a.money.changed();
        assert!(a.money.changed_since(asked));
    }

    #[tokio::test]
    async fn an_unfilled_market_order_is_re_priced_and_the_last_try_goes_further() {
        let (a, got) = pretend("chase", 0, 0).await;
        let rule = market::Rule {
            times: 2,
            every_seconds: 1,
            ..Default::default()
        };
        market::set_rule(&a, rule).unwrap();
        a.feed.pretend_price("NFO", "7", 100.0);
        let (sent, ..) = send_slices(&a, &leg("BUY", 7), &[65]).await;
        assert_eq!(sent[0]["limit"], "102.50");
        a.feed.pretend_price("NFO", "7", 104.0);
        tokio::time::sleep(Duration::from_millis(3600)).await;
        let prices: Vec<String> = got
            .lock()
            .unwrap()
            .iter()
            .map(|o| txt(o, "price"))
            .collect();
        // sent, moved to the new price, then pushed through on the last try
        assert_eq!(prices.len(), 3, "{prices:?}");
        assert_eq!(prices[1], "106.60");
        assert!(prices[2].parse::<f64>().unwrap() > 110.0, "{prices:?}");
    }

    #[tokio::test]
    async fn a_leg_without_a_price_stops_the_whole_basket() {
        let (a, got) = pretend("noprice", 0, 0).await;
        let e = basket_of(&a, vec![leg("BUY", 2), leg("BUY", 404)])
            .await
            .unwrap_err();
        assert!(e.message.contains("no price"), "{}", e.message);
        assert!(got.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn sells_are_held_when_a_buy_is_refused() {
        let (a, got) = pretend("held", 1, 0).await;
        let d = basket_of(&a, vec![leg("SELL", 2), leg("BUY", 3)])
            .await
            .unwrap();
        assert_eq!(
            (d["sent"].as_u64(), d["legs"][0]["state"].as_str()),
            (Some(0), Some("held"))
        );
        assert_eq!(got.lock().unwrap().len(), 1);
    }

    fn filled_watch(a: &Arc<App>, resumed: bool) -> Watch {
        let saved = watches::Saved {
            account: a.id.clone(),
            ids: vec!["E1".into()],
            entry: json!({"exchange":"NFO","symboltoken":"1","tradingsymbol":"X","transactiontype":"BUY","producttype":"INTRADAY"}),
            spec: json!({"trigger":"80.00","price":"75.00"}),
            ..Default::default()
        };
        let mut w = Watch::new(a.clone(), saved, resumed);
        w.filled.insert("E1".into(), 65.0);
        w
    }

    #[tokio::test]
    async fn a_refused_stop_loss_is_tried_again() {
        let (a, got) = pretend("retry", 1, 65).await;
        let mut w = filled_watch(&a, false);
        w.arm().await;
        assert_eq!((w.covered, w.tries), (0, 1));
        w.arm().await; // not yet time
        assert_eq!(got.lock().unwrap().len(), 1);
        w.retry_at = None;
        w.arm().await;
        assert_eq!((w.covered, w.tries, got.lock().unwrap().len()), (65, 0, 2));
    }

    #[tokio::test]
    async fn the_running_watcher_retries_by_itself_after_a_fill() {
        let (a, got) = pretend("running", 1, 65).await;
        let mut w = filled_watch(&a, false);
        w.filled.clear();
        let rx = a.angel.events.subscribe();
        watch(&a, w, rx);
        a.angel.emit("order", json!({"code":"AB05","order":{"orderid":"E1","filledshares":"65","orderstatus":"complete"}}));
        tokio::time::sleep(Duration::from_millis(1800)).await;
        assert_eq!(got.lock().unwrap().len(), 2);
        assert_eq!(watches::load("running")[0].covered, 65);
    }

    #[tokio::test]
    async fn after_a_restart_no_stop_loss_goes_on_a_closed_position() {
        let (a, got) = pretend("closed", 0, 0).await;
        let mut w = filled_watch(&a, true);
        w.arm().await;
        assert_eq!((w.covered, got.lock().unwrap().len()), (65, 0));
    }

    #[tokio::test]
    async fn after_a_restart_an_open_position_still_gets_its_stop_loss() {
        let (a, got) = pretend("open", 0, 65).await;
        let mut w = filled_watch(&a, true);
        w.arm().await;
        assert_eq!((w.covered, got.lock().unwrap().len()), (65, 1));
        let saved = watches::load("open");
        assert_eq!((saved.len(), saved[0].covered), (1, 65));
    }

    #[test]
    fn stop_loss_is_always_a_limit_order_on_the_other_side() {
        let entry = json!({"exchange":"NFO","symboltoken":"1","tradingsymbol":"X","transactiontype":"SELL","producttype":"INTRADAY"});
        // sold at 10, 50% -> trigger 15, gap 5 -> limit 20 (a BUY stop loss limit)
        let o = sl_order(&entry, 65, &json!({"trigger":"15.00","price":"20.00"}));
        assert_eq!(o["ordertype"], "STOPLOSS_LIMIT");
        assert_eq!(o["transactiontype"], "BUY");
        assert_eq!(o["quantity"], 65);
        assert!(
            angel::build_place(&o).is_ok(),
            "{:?}",
            angel::build_place(&o).err().map(|e| e.message)
        );
        // the other way: bought, so the stop loss sells below
        let entry = json!({"exchange":"NFO","symboltoken":"1","tradingsymbol":"X","transactiontype":"BUY","producttype":"INTRADAY"});
        let o = sl_order(&entry, 65, &json!({"trigger":"80.00","price":"75.00"}));
        assert_eq!(o["transactiontype"], "SELL");
        assert!(angel::build_place(&o).is_ok());
    }

    #[test]
    fn a_stop_loss_with_the_limit_on_the_wrong_side_of_the_trigger_is_refused() {
        let entry = json!({"exchange":"NFO","symboltoken":"1","tradingsymbol":"X","transactiontype":"SELL","producttype":"INTRADAY"});
        // BUY stop loss limit: the limit must not be below the trigger
        let o = sl_order(&entry, 65, &json!({"trigger":"15.00","price":"12.00"}));
        assert!(angel::build_place(&o).is_err());
    }

    fn sls(v: &[(&str, u64)]) -> Vec<(String, u64)> {
        v.iter().map(|(a, b)| (a.to_string(), *b)).collect()
    }

    #[test]
    fn trim_does_nothing_when_the_stop_loss_already_fits() {
        assert!(trim_plan(&sls(&[("a", 65)]), 65).is_empty());
        assert!(trim_plan(&sls(&[("a", 30), ("b", 30)]), 65).is_empty());
    }

    #[test]
    fn trim_shrinks_one_stop_loss_after_a_partial_exit() {
        // held 130, stop loss 130, closed 65 -> the stop loss must come down to 65
        assert_eq!(
            trim_plan(&sls(&[("a", 130)]), 65),
            vec![("a".to_string(), 65)]
        );
    }

    #[test]
    fn trim_cancels_the_newest_first_and_spreads_over_several() {
        // newest first: b (65) is cancelled entirely, then a loses 5 more
        let plan = trim_plan(&sls(&[("b", 65), ("a", 130)]), 125);
        assert_eq!(plan, vec![("b".to_string(), 0), ("a".to_string(), 125)]);
    }

    /// The shape Angel One's order book returns for an OCO order made in its app (identifiers replaced).
    fn app_oco() -> Value {
        json!({"orderid":"","uniqueorderid":"SE-test","ordertype":"OCO_LIMIT","orderstatus":"","status":"","variety":"NORMAL",
               "exchange":"NFO","symboltoken":"42753","tradingsymbol":"NIFTY08DEC2625750PE","transactiontype":"BUY",
               "producttype":"CARRYFORWARD","quantity":"715","filledshares":"0","unfilledshares":"0","price":0.0,"triggerprice":0.0})
    }

    #[test]
    fn an_oco_from_the_angel_app_is_open_but_not_cancellable_here() {
        let mut o = app_oco();
        mark_order(&mut o);
        assert_eq!(o["_open"], true);
        assert_eq!(o["_app_only"], true);
        assert_eq!(o["_status"], "oco active");
        let book = json!([app_oco(), {"orderid":"1","ordertype":"LIMIT","orderstatus":"open"}]);
        assert_eq!(cancellable(&book).len(), 1);
        assert_eq!(cancellable(&book)[0]["orderid"], "1");
        assert_eq!(app_ocos(&book, None).len(), 1);
    }

    #[test]
    fn what_went_wrong_after_sending_is_said_in_words() {
        let row = |st: &str| json!({"tradingsymbol":"NIFTYX","orderstatus":st,"text":"insufficient funds"});
        let (title, message, _) =
            verdict(Kind::StopLoss, "1", Some(&row("rejected")), true).unwrap();
        assert!(title.contains("Stop loss REJECTED"));
        assert!(message.contains("Not enough money"));
        assert!(verdict(Kind::Exit, "1", Some(&row("open")), true).is_some());
        assert!(verdict(Kind::Exit, "1", Some(&row("complete")), true).is_none());
        // the live feed already reports a rejected entry
        assert!(verdict(Kind::Entry, "1", Some(&row("rejected")), true).is_none());
        assert!(verdict(Kind::Entry, "1", Some(&row("rejected")), false).is_some());
        assert!(verdict(Kind::Entry, "1", None, true).is_some());
    }

    #[test]
    fn existing_stop_losses_and_ocos_are_counted_for_one_position() {
        let p = json!({"exchange":"NFO","symboltoken":"1","producttype":"CARRYFORWARD","netqty":"-715","tradingsymbol":"X"});
        let o = |kind: &str, side: &str, token: &str| {
            json!({"exchange":"NFO","symboltoken":token,"producttype":"CARRYFORWARD",
            "tradingsymbol":"X","ordertype":kind,"transactiontype":side,"quantity":"325","filledshares":"0","_open":true})
        };
        let rows = vec![
            o("STOPLOSS_LIMIT", "BUY", "1"),
            o("OCO_LIMIT", "BUY", ""),
            o("LIMIT", "BUY", "1"),
            o("STOPLOSS_LIMIT", "SELL", "1"),
            o("STOPLOSS_LIMIT", "BUY", "2"),
        ];
        assert_eq!(stop_loss_units(&rows, &p), 650.0);
    }

    #[test]
    fn converting_swaps_intraday_and_carry_forward() {
        let p = json!({"exchange":"NFO","symboltoken":"1","producttype":"INTRADAY","netqty":"-75","tradingsymbol":"X","sellqty":"75"});
        let b = convert_body(&p, 75).unwrap();
        assert_eq!(b["newproducttype"], "CARRYFORWARD");
        assert_eq!(b["transactiontype"], "SELL");
        assert_eq!(b["sellqty"], "75");
        assert!(convert_body(&p, 150).is_err());
    }

    #[test]
    fn a_finished_oco_or_a_blank_status_on_another_order_is_not_open() {
        let mut done = app_oco();
        done["orderstatus"] = json!("cancelled");
        assert!(!is_waiting(&done));
        let mut filled = app_oco();
        filled["filledshares"] = json!("715");
        assert!(!is_waiting(&filled));
        assert!(!is_waiting(
            &json!({"orderid":"1","ordertype":"LIMIT","orderstatus":"","quantity":"65"})
        ));
    }

    #[test]
    fn the_account_number_is_removed_before_a_reply_is_shared() {
        let v = shareable(Ok(
            json!([{"clientid":"A1","price":"57","child":{"clientCode":"A1","id":"9"}}]),
        ));
        assert_eq!(v, json!([{"price":"57","child":{"id":"9"}}]));
    }

    #[test]
    fn terminal_statuses() {
        assert!(is_terminal("Complete") && is_terminal("rejected") && !is_terminal("open"));
    }
}
