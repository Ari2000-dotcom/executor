// AppError carries plain-language text for the user (title, message, hint, broker note), so it is bigger than
// clippy likes. Errors are rare and short lived; boxing it would add noise to every function for no gain.
#![allow(clippy::result_large_err)]

// Executor: a local web app for placing, modifying and cancelling Angel One orders.
// The Rust server talks to Angel One; the page in ui/index.html talks only to this server.

mod angel;
mod errors;
mod feed;
mod gtt;
mod oco;
mod orderws;
mod proxy;
mod risk;
mod scrips;
mod totp;

use angel::{Angel, Creds};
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
use tokio::sync::{broadcast, watch, RwLock};
use tower_http::services::{ServeDir, ServeFile};

struct App {
    angel: Arc<Angel>,
    ws_up: Arc<AtomicBool>,
    feed: Arc<feed::FeedState>,
    recent: Mutex<Vec<(Instant, String)>>,
    scrips: RwLock<Arc<Vec<scrips::Instr>>>,
    index: RwLock<Arc<scrips::Index>>,
    scrip_note: RwLock<String>,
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
        "client": s.as_ref().map(|s| s.client.clone()),
        "since": s.as_ref().map(|s| s.since.format("%d %b %H:%M").to_string()),
        "wsConnected": a.ws_up.load(Ordering::Relaxed),
        "feedConnected": a.feed.connected.load(Ordering::Relaxed),
        "saved": {
            "apiKey": env("ANGEL_API_KEY"),
            "client": env("ANGEL_CLIENT_CODE"),
            "pin": !env("ANGEL_PIN").is_empty(),
            "totpAuto": !env("ANGEL_TOTP_SECRET").is_empty(),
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
}

async fn login(State(a): State<Arc<App>>, Json(b): Json<LoginBody>) -> R {
    let pick = |typed: &str, key: &str| {
        if typed.trim().is_empty() {
            env(key)
        } else {
            typed.trim().to_string()
        }
    };
    let secret = env("ANGEL_TOTP_SECRET");
    let creds = Creds {
        api_key: pick(&b.api_key, "ANGEL_API_KEY"),
        client: pick(&b.client, "ANGEL_CLIENT_CODE").to_uppercase(),
        pin: pick(&b.pin, "ANGEL_PIN"),
        totp_secret: if secret.is_empty() {
            None
        } else {
            Some(secret)
        },
    };
    a.angel.login(creds, Some(b.totp)).await?;
    log(&a, "ok", "Logged in to Angel One.".into());
    ok(json!({"loggedIn": true}))
}

async fn logout(State(a): State<Arc<App>>) -> R {
    a.angel.logout().await?;
    log(&a, "info", "Logged out.".into());
    ok(json!({"loggedIn": false}))
}

// ------------------------------------------------------------------ account data

async fn funds(State(a): State<Arc<App>>) -> R {
    let d = a.angel.funds().await?;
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
        let mut ltp = 0.0;
        if net != 0.0 {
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
                if ltp > 0.0 {
                    pnl += net * ltp;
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
        let base = sell - buy; // what is already booked; live P&L is base + net * price
        let mut pnl = base;
        let mut ltp = 0.0;
        if net != 0.0 {
            // streamed price first (no API call); the REST price only if the stream has nothing yet
            ltp = a
                .feed
                .ltp(&txt(&p, "exchange"), &txt(&p, "symboltoken"))
                .unwrap_or(0.0);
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
                pnl += net * ltp;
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
            "net": net, "avg": avg, "ltp": ltp, "pnl": pnl, "base": base, "open": net != 0.0,
            "buyqty": nf(&p, "buyqty"), "sellqty": nf(&p, "sellqty"),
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
    ok(json!({
        "orders": orders, "positions": rows, "total": total,
        "issues": report.issues, "danger": count("danger"), "warn": count("warn"),
    }))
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
        .take(50)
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
            "The daily list of contracts is being downloaded from Angel One.",
            "Try the search again in a few seconds.",
        ));
    }
    ok(json!(scrips::search(&all, &q.q, &q.exchange, 40)))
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
/// Returns what went out, the first refusal, and how many units were refused.
async fn send_slices(
    a: &App,
    template: &Value,
    slices: &[u64],
) -> (Vec<Value>, Option<AppError>, u64) {
    let jobs = slices.iter().map(|q| {
        let mut o = template.clone();
        o["quantity"] = json!(q);
        let q = *q;
        async move { (q, a.angel.place(&o).await) }
    });
    let mut sent = vec![];
    let mut err = None;
    let mut failed = 0u64;
    for (q, r) in futures_util::future::join_all(jobs).await {
        match r {
            Ok(d) => {
                sent.push(json!({"orderid": txt(&d, "orderid"), "qty": q, "ms": d["_ms"].clone()}))
            }
            Err(e) => {
                failed += q;
                err.get_or_insert(e);
            }
        }
    }
    (sent, err, failed)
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
    angel::build_place(&b)?;
    // The same order twice within 10 seconds is almost always a double click. Ask before sending it again.
    let dup_key = format!(
        "{}|{}|{}|{}|{}|{}|{}|{}",
        txt(&b, "exchange"),
        txt(&b, "symboltoken"),
        txt(&b, "transactiontype"),
        txt(&b, "quantity"),
        txt(&b, "ordertype"),
        txt(&b, "producttype"),
        txt(&b, "price"),
        txt(&b, "triggerprice")
    );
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
    let result = place_inner(&a, b, sl).await;
    if result.as_ref().is_err_and(|e| !e.may_have_gone()) {
        a.recent.lock().unwrap().retain(|(_, k)| *k != dup_key); // nothing went out, so a retry is fine
    }
    result
}

fn label_of(b: &Value) -> String {
    format!(
        "{} {} {}",
        txt(b, "transactiontype"),
        txt(b, "quantity"),
        txt(b, "tradingsymbol")
    )
}

async fn place_inner(a: &Arc<App>, b: Value, sl: Option<Value>) -> R {
    let a = a.clone();
    let qty = nf(&b, "quantity") as u64;
    let inst = instr_for(
        &a,
        &txt(&b, "exchange"),
        &txt(&b, "symboltoken"),
        &txt(&b, "tradingsymbol"),
    )
    .await;
    let (lot, max) = inst
        .as_ref()
        .map(|i| (i.lot as u64, i.max_qty))
        .unwrap_or((1, 0));
    if lot > 1 && !qty.is_multiple_of(lot) {
        return Err(AppError::input(format!(
            "{qty} units is not a whole number of lots. One lot is {lot} units."
        )));
    }
    // A bad stop loss is refused before the entry goes out, not after.
    if let Some(s) = &sl {
        angel::build_place(&sl_order(&b, lot.max(1), s))?;
    }
    let slices = scrips::slice_qty(qty, max);
    let label = format!(
        "{} {} {}",
        txt(&b, "transactiontype"),
        qty,
        txt(&b, "tradingsymbol")
    );
    let order_events = sl.as_ref().map(|_| a.angel.events.subscribe());
    let t0 = Instant::now();
    let (sent, err, failed) = send_slices(&a, &b, &slices).await;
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

    follow_up(&a, ids.clone(), Kind::Entry);
    let armed = sl.is_some();
    if let (Some(spec), Some(rx)) = (sl, order_events) {
        tokio::spawn(protect(a.clone(), ids.clone(), b.clone(), spec, max, rx));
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
}

fn is_terminal(status: &str) -> bool {
    matches!(
        status.to_lowercase().as_str(),
        "complete" | "cancelled" | "rejected"
    )
}

impl Watch {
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

    /// Places stop loss limit orders for whatever has filled and is not covered yet. False means stop watching.
    async fn arm(&mut self) -> bool {
        let filled = self.total_filled();
        if filled <= self.covered {
            return true;
        }
        let add = filled - self.covered;
        let order = sl_order(&self.entry, add, &self.spec);
        let (sent, err, _failed) =
            send_slices(&self.a, &order, &scrips::slice_qty(add, self.max)).await;
        let placed: u64 = sent.iter().map(|s| s["qty"].as_u64().unwrap_or(0)).sum();
        for s in &sent {
            self.sl
                .insert(txt(s, "orderid"), s["qty"].as_u64().unwrap_or(0));
        }
        self.covered += placed;
        if let Some(e) = err {
            self.alert(
                &format!("Stop loss NOT fully placed on {}", self.symbol),
                format!(
                    "{} of {} filled units are protected. {}. {}{}",
                    self.covered,
                    filled,
                    e.title,
                    e.message,
                    if e.broker.is_empty() {
                        String::new()
                    } else {
                        format!(" Angel One said: {}.", e.broker)
                    }
                ),
            );
            log(
                &self.a,
                "error",
                format!(
                    "Stop loss failed on {}: {}. {}",
                    self.symbol, e.title, e.message
                ),
            );
            return false;
        }
        let ids: Vec<String> = sent.iter().map(|s| txt(s, "orderid")).collect();
        let fast = self.detected.map(|d| d.elapsed().as_millis()).unwrap_or(0);
        log(&self.a, "ok", format!("Stop loss limit placed on {}: {} units, trigger {}, limit {}. Order number {}. {} ms after the fill was seen.",
            self.symbol, add, txt(&order, "triggerprice"), txt(&order, "price"), ids.join(", "), fast));
        notice(
            &self.a,
            true,
            "Stop loss placed",
            format!(
                "{}: {} of {} filled units protected. Trigger {}, limit {}.",
                self.symbol,
                self.covered,
                filled,
                txt(&order, "triggerprice"),
                txt(&order, "price")
            ),
            "",
        );
        true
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

async fn protect(
    a: Arc<App>,
    ids: Vec<String>,
    entry: Value,
    spec: Value,
    max: u32,
    mut rx: broadcast::Receiver<String>,
) {
    let mut w = Watch {
        symbol: txt(&entry, "tradingsymbol"),
        a: a.clone(),
        entry,
        spec,
        max,
        ids,
        filled: Default::default(),
        done: Default::default(),
        covered: 0,
        sl: Default::default(),
        detected: None,
    };
    let started = Instant::now();
    let mut next_poll = tokio::time::Instant::now() + Duration::from_millis(600);
    let mut grace_until: Option<Instant> = None;
    loop {
        tokio::select! {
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
                if a.angel.session_info().await.is_none() { return; }
                if let Ok(book) = a.angel.order_book().await {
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
        if !w.arm().await {
            return;
        }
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
        let (sent, err, failed) = send_slices(a, &order, &scrips::slice_qty(q, max)).await;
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

/// Puts a stop loss LIMIT order on an open position (all of it or `qty` units), on the opposite side. Split to the
/// exchange limit per order when needed.
async fn stoploss(State(a): State<Arc<App>>, Json(b): Json<SlBody>) -> R {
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
        &a,
        &txt(&p, "exchange"),
        &txt(&p, "symboltoken"),
        &txt(&p, "tradingsymbol"),
    )
    .await;
    let (lot, max) = inst.map(|i| (i.lot as u64, i.max_qty)).unwrap_or((1, 0));
    if lot > 1 && net % lot != 0 {
        return Err(AppError::input(format!(
            "{net} units is not a whole number of lots. One lot is {lot} units."
        )));
    }
    let order = sl_order(&entry_like, net, &spec);
    angel::build_place(&order)?; // trigger and limit checked before anything is sent
    let (sent, err, failed) = send_slices(&a, &order, &scrips::slice_qty(net, max)).await;
    if sent.is_empty() {
        let e = err.unwrap_or_else(AppError::session_over);
        log(
            &a,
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
        &a,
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
    follow_up(&a, ids, Kind::StopLoss);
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
            json!({"type":"ws","connected": a.ws_up.load(Ordering::Relaxed)}).to_string(),
        ))
        .await;
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(t) => { if sock.send(Message::Text(t)).await.is_err() { break; } }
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

    let (events, _) = broadcast::channel::<String>(256);
    let (token_tx, token_rx) = watch::channel::<Option<String>>(None);
    let angel = Arc::new(Angel::new(events, token_tx));
    let ws_up = Arc::new(AtomicBool::new(false));
    let app = Arc::new(App {
        angel: angel.clone(),
        ws_up: ws_up.clone(),
        feed: Arc::new(feed::FeedState::default()),
        recent: Mutex::new(vec![]),
        scrips: RwLock::new(Arc::new(vec![])),
        index: RwLock::new(Arc::new(scrips::Index::new())),
        scrip_note: RwLock::new("Loading the instrument list".into()),
    });

    tokio::spawn(orderws::run(angel.clone(), token_rx.clone(), ws_up));
    tokio::spawn(feed::run(angel.clone(), app.feed.clone(), token_rx));
    {
        let a = angel.clone();
        tokio::spawn(async move { a.detect_public_ip().await });
    }
    if angel.proxy.is_some() {
        // checked at start and once a minute, so a dead proxy is seen before an order needs it
        let a = angel.clone();
        tokio::spawn(async move {
            loop {
                a.check_proxy().await;
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            }
        });
    }
    {
        let app = app.clone();
        tokio::spawn(async move {
            match scrips::load().await {
                Ok(v) => {
                    tracing::info!("instrument list ready: {} contracts", v.len());
                    *app.scrip_note.write().await = String::new();
                    *app.index.write().await = Arc::new(scrips::build_index(&v));
                    *app.scrips.write().await = Arc::new(v);
                }
                Err(e) => {
                    tracing::warn!("{e}");
                    *app.scrip_note.write().await =
                        format!("Instrument search is not available: {e}");
                }
            }
        });
    }
    // Log in by itself when key, client code, PIN and TOTP secret are all saved in .env
    if !env("ANGEL_API_KEY").is_empty()
        && !env("ANGEL_CLIENT_CODE").is_empty()
        && !env("ANGEL_PIN").is_empty()
        && !env("ANGEL_TOTP_SECRET").is_empty()
    {
        let a = angel.clone();
        tokio::spawn(async move {
            let creds = Creds {
                api_key: env("ANGEL_API_KEY"),
                client: env("ANGEL_CLIENT_CODE").to_uppercase(),
                pin: env("ANGEL_PIN"),
                totp_secret: Some(env("ANGEL_TOTP_SECRET")),
            };
            match a.login(creds, None).await {
                Ok(()) => a.emit("log", json!({"level":"ok","text":"Logged in automatically."})),
                Err(e) => a.emit("log", json!({"level":"error","text": format!("Automatic login failed: {}. {}", e.title, e.message)})),
            }
        });
    }

    let router = Router::new()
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
        .route("/api/search", get(search))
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
        .with_state(app);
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
