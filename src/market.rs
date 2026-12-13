//! For accounts where market orders are not accepted: every market order goes as a limit order priced to fill at
//! once, and is then re-priced until it has filled. Set for each account.

use crate::{errors::AppError, App};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
#[serde(default)]
pub struct Rule {
    /// market orders are sent as limit orders
    pub on: bool,
    /// price from the best bid or ask; otherwise from the last traded price
    pub bidask: bool,
    /// how far past that price the limit goes: points ("1.5") or a part of it ("0.5%"); below zero is less eager
    pub adjust: String,
    /// how many times an unfilled order is re-priced
    pub times: u32,
    pub every_seconds: u32,
    /// the last try goes much further through the book
    pub force_last: bool,
    /// stop re-pricing once the price would be this far from the first one, in points or "%"; "0" for no stop
    pub max_chase: String,
}

impl Default for Rule {
    fn default() -> Self {
        Self {
            on: true,
            bidask: true,
            adjust: "0.5%".into(),
            times: 4,
            every_seconds: 3,
            force_last: true,
            max_chase: "0".into(),
        }
    }
}

impl Rule {
    pub fn checked(mut self) -> Result<Self, AppError> {
        for (name, v) in [
            ("Price adjust", &self.adjust),
            ("Chase limit", &self.max_chase),
        ] {
            if !v.trim().is_empty() && v.trim().trim_end_matches('%').parse::<f64>().is_err() {
                return Err(AppError::input(format!(
                    "{name} is points or a percentage, such as 1.5 or 0.5%."
                )));
            }
        }
        self.times = self.times.min(25);
        self.every_seconds = self.every_seconds.clamp(1, 60);
        Ok(self)
    }

    /// How long an order may still be being re-priced.
    pub fn chasing_for(&self) -> Duration {
        Duration::from_secs(if self.on {
            u64::from(self.times * self.every_seconds)
        } else {
            0
        })
    }
}

/// "1.5" is points, "0.5%" a part of `of`.
fn amount(text: &str, of: f64) -> f64 {
    let t = text.trim();
    match t.strip_suffix('%') {
        Some(p) => p.trim().parse::<f64>().unwrap_or(0.0) / 100.0 * of,
        None => t.parse().unwrap_or(0.0),
    }
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Quote {
    pub bid: f64,
    pub ask: f64,
    pub last: f64,
}

/// The room a price needs when only the last trade is known. A cheaper contract needs more, as a part of it.
fn room(last: f64) -> f64 {
    let part = if last < 10.0 {
        0.05
    } else if last < 100.0 {
        0.03
    } else if last < 500.0 {
        0.02
    } else {
        0.01
    };
    last * part
}

/// The limit for a market order: above the price to buy, below it to sell, on a tick. None without any price.
pub fn price(buy: bool, q: Quote, rule: &Rule, tick: f64, forced: bool) -> Option<f64> {
    let tick = if tick > 0.0 { tick } else { 0.05 };
    let touch = if buy { q.ask } else { q.bid };
    let (base, extra) = if rule.bidask && touch > 0.0 {
        (touch, 0.0)
    } else if q.last > 0.0 {
        (q.last, room(q.last))
    } else if touch > 0.0 {
        (touch, 0.0)
    } else {
        return None;
    };
    let mut past = extra + amount(&rule.adjust, base);
    if forced {
        past = past.max(room(base) * 3.0).max(tick * 10.0);
    }
    let raw = if buy { base + past } else { base - past };
    // the small figure keeps 102.0 / 0.05 = 2040.0000000001 from being taken as the next tick
    let on_tick = if buy {
        (raw / tick - 1e-6).ceil() * tick
    } else {
        (raw / tick + 1e-6).floor() * tick
    };
    Some(on_tick.max(tick))
}

// ------------------------------------------------------------------ the rules, kept in a file

fn file() -> PathBuf {
    if cfg!(test) {
        std::env::temp_dir().join(format!("executor-market-{}.json", std::process::id()))
    } else {
        PathBuf::from("data").join("market_orders.json")
    }
}

static WRITING: Mutex<()> = Mutex::new(());

fn all() -> BTreeMap<String, Rule> {
    std::fs::read(file())
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// What one account keeps in memory: its rule, and the prices just read.
pub struct Market {
    rule: RwLock<Option<Rule>>,
    quotes: Mutex<HashMap<(String, String), (Instant, Quote)>>,
}

impl Default for Market {
    fn default() -> Self {
        Self {
            rule: RwLock::new(None),
            quotes: Mutex::new(HashMap::new()),
        }
    }
}

pub fn rule(a: &App) -> Rule {
    if let Some(r) = a.market.rule.read().unwrap().clone() {
        return r;
    }
    // Angel One and Zerodha protect a market order themselves; Kotak Neo offers nothing for it
    let r = all().remove(&a.id).unwrap_or_else(|| Rule {
        on: a.angel.is_kotak(),
        ..Rule::default()
    });
    *a.market.rule.write().unwrap() = Some(r.clone());
    r
}

pub fn set_rule(a: &App, r: Rule) -> Result<(), AppError> {
    let _one = WRITING.lock().unwrap();
    let mut rules = all();
    rules.insert(a.id.clone(), r.clone());
    let path = file();
    let tmp = path.with_extension("tmp");
    let write = || -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&tmp, serde_json::to_vec_pretty(&rules).unwrap_or_default())?;
        std::fs::rename(&tmp, &path)
    };
    write().map_err(|e| AppError::input(format!("The setting could not be saved: {e}")))?;
    *a.market.rule.write().unwrap() = Some(r);
    Ok(())
}

// ------------------------------------------------------------------ prices

fn text(v: &Value, k: &str) -> String {
    match &v[k] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// How old a price may be and still price an order.
const FRESH: Duration = Duration::from_secs(2);

/// Reads the bid, ask and last price of these orders' contracts in as few calls as the broker allows, so a basket
/// does not queue one call for each leg.
pub async fn read_quotes(a: &App, orders: &[&Value]) {
    if !rule(a).bidask {
        return;
    }
    let mut wanted: Vec<(String, String, String)> = orders
        .iter()
        .map(|o| {
            (
                text(o, "exchange"),
                text(o, "symboltoken"),
                text(o, "tradingsymbol"),
            )
        })
        .collect();
    wanted.sort();
    wanted.dedup();
    wanted.retain(|(e, t, _)| {
        a.market
            .quotes
            .lock()
            .unwrap()
            .get(&(e.clone(), t.clone()))
            .is_none_or(|(at, _)| at.elapsed() >= FRESH)
    });
    if wanted.is_empty() {
        return;
    }
    // Kotak Neo: the last price only
    let found = a.angel.depth(&wanted).await.unwrap_or_default();
    let mut held = a.market.quotes.lock().unwrap();
    for ((exchange, token), q) in found {
        held.insert((exchange, token), (Instant::now(), q));
    }
}

/// What is known about one contract's price now: the depth just read, and the live feed's last trade.
pub async fn quote(a: &App, order: &Value) -> Quote {
    read_quotes(a, &[order]).await;
    let key = (text(order, "exchange"), text(order, "symboltoken"));
    let mut q = a
        .market
        .quotes
        .lock()
        .unwrap()
        .get(&key)
        .filter(|(at, _)| at.elapsed() < FRESH)
        .map(|(_, q)| *q)
        .unwrap_or_default();
    if let Some(p) = a.feed.ltp(&key.0, &key.1) {
        q.last = p;
    }
    if q.last <= 0.0 && (!rule(a).bidask || (q.bid <= 0.0 && q.ask <= 0.0)) {
        if let Ok(v) = a
            .angel
            .ltp(&key.0, &text(order, "tradingsymbol"), &key.1)
            .await
        {
            q.last = v["ltp"]
                .as_f64()
                .or_else(|| v["ltp"].as_str().and_then(|s| s.parse().ok()))
                .unwrap_or(0.0);
        }
    }
    q
}

async fn tick_of(a: &App, order: &Value) -> f64 {
    crate::instr_for(
        a,
        &text(order, "exchange"),
        &text(order, "symboltoken"),
        &text(order, "tradingsymbol"),
    )
    .await
    .map(|i| i.tick)
    .unwrap_or(0.05)
}

/// The limit order to send in place of a market order, or the order as it is when it is not one or the account
/// takes market orders. Refused when there is no price to work from.
pub async fn as_limit(a: &App, order: &Value) -> Result<Value, AppError> {
    let rule = rule(a);
    if !rule.on || text(order, "ordertype") != "MARKET" {
        return Ok(order.clone());
    }
    let q = quote(a, order).await;
    let Some(p) = price(
        text(order, "transactiontype") == "BUY",
        q,
        &rule,
        tick_of(a, order).await,
        false,
    ) else {
        return Err(AppError::input(format!(
            "There is no price for {} just now, so no limit could be set for it. Nothing was sent.",
            text(order, "tradingsymbol")
        )));
    };
    let mut o = order.clone();
    o["ordertype"] = json!("LIMIT");
    o["price"] = json!(format!("{p:.2}"));
    Ok(o)
}

// ------------------------------------------------------------------ chasing

/// Follows a converted order: while it is waiting, moves its price to the market again. It leaves alone an order
/// whose price someone else has changed.
pub fn chase(a: Arc<App>, sent: Value, orderid: String) {
    let rule = rule(&a);
    let after_market = sent["amo"] == true || text(&sent, "duration") == "IOC";
    if rule.times == 0 || after_market {
        return;
    }
    tokio::spawn(async move {
        let buy = text(&sent, "transactiontype") == "BUY";
        let symbol = text(&sent, "tradingsymbol");
        let first: f64 = text(&sent, "price").parse().unwrap_or(0.0);
        let mut ours = first;
        let tell = |title: String, message: String| {
            crate::notice(
                &a,
                false,
                &title,
                message,
                "Check the Orders page. Change or cancel the order there.",
            );
        };
        // Zerodha allows 25 changes to an order in all: some are left for the user
        let times = if a.angel.is_kite() {
            rule.times.min(20)
        } else {
            rule.times
        };
        for attempt in 1..=times {
            tokio::time::sleep(Duration::from_secs(u64::from(rule.every_seconds))).await;
            let Ok(book) = a.angel.order_book_recent().await else {
                continue;
            };
            let Some(row) = book
                .as_array()
                .into_iter()
                .flatten()
                .find(|o| text(o, "orderid") == orderid)
                .cloned()
            else {
                continue;
            };
            let status = crate::status_of(&row).to_lowercase();
            if crate::is_terminal(&status) {
                return;
            }
            let now: f64 = text(&row, "price").replace(',', "").parse().unwrap_or(ours);
            if (now - ours).abs() > 0.001 {
                return; // changed by hand: it is the user's order now
            }
            let tick = tick_of(&a, &sent).await;
            let q = quote(&a, &sent).await;
            let forced = rule.force_last && attempt == times;
            let Some(next) = price(buy, q, &rule, tick, forced) else {
                continue;
            };
            let limit = amount(&rule.max_chase, first).abs();
            if limit > 0.0 && ((buy && next > first + limit) || (!buy && next < first - limit)) {
                tell(
                    format!("Order not filled: {symbol}"),
                    format!("The price has moved past your chase limit of {}. The order is waiting at {ours:.2}.", rule.max_chase),
                );
                return;
            }
            if (next - ours).abs() < 0.001 {
                continue;
            }
            let change = json!({
                "variety": text(&row, "variety"), "orderid": orderid, "ordertype": "LIMIT",
                "producttype": text(&sent, "producttype"), "duration": "DAY", "price": format!("{next:.2}"),
                "quantity": text(&row, "quantity"), "tradingsymbol": symbol, "symboltoken": text(&sent, "symboltoken"),
                "exchange": text(&sent, "exchange"), "transactiontype": text(&sent, "transactiontype"),
            });
            // only an exit or a stop loss goes to the front of the order queue
            let protective = crate::angel::is_protective(&sent);
            match a.angel.modify_queued(&change, protective).await {
                Ok(_) => {
                    ours = next;
                    crate::log(&a, "info", format!("Order {orderid} moved to {next:.2} to fill it (try {attempt} of {times})."));
                }
                Err(e) => crate::log(
                    &a,
                    "error",
                    format!(
                        "Order {orderid} could not be moved to {next:.2}: {}. {}",
                        e.title, e.message
                    ),
                ),
            }
        }
        tokio::time::sleep(Duration::from_secs(u64::from(rule.every_seconds))).await;
        if let Ok(book) = a.angel.order_book_recent().await {
            let open = book.as_array().into_iter().flatten().any(|o| {
                text(o, "orderid") == orderid
                    && !crate::is_terminal(&crate::status_of(o).to_lowercase())
            });
            if open {
                tell(
                    format!("Order still not filled: {symbol}"),
                    format!("Re-priced {times} times. It is waiting at {ours:.2}."),
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_limit_is_past_the_touch_or_further_past_the_last_price() {
        let r = Rule::default();
        let q = Quote {
            bid: 99.0,
            ask: 101.0,
            last: 100.0,
        };
        assert_eq!(
            format!("{:.2}", price(true, q, &r, 0.05, false).unwrap()),
            "101.55"
        );
        assert_eq!(
            format!("{:.2}", price(false, q, &r, 0.05, false).unwrap()),
            "98.50"
        );
        let only_last = Quote {
            last: 100.0,
            ..Default::default()
        };
        assert_eq!(
            format!("{:.2}", price(true, only_last, &r, 0.05, false).unwrap()),
            "102.50"
        );
        assert!(price(true, q, &r, 0.05, true).unwrap() > 106.0);
        assert!(price(true, Quote::default(), &r, 0.05, false).is_none());
        let shy = Rule {
            adjust: "-0.10".into(),
            ..Rule::default()
        };
        assert_eq!(
            format!("{:.2}", price(true, q, &shy, 0.05, false).unwrap()),
            "100.90"
        );
        assert!(Rule {
            adjust: "two".into(),
            ..Rule::default()
        }
        .checked()
        .is_err());
    }
}
