// Checks the live order book against the positions and says, in plain words, what looks wrong.
// Pure logic with no network, so every rule is covered by a test below.
//
// Inputs are the rows built by the /api/book handler:
//   position: exchange, token, symbol, product, net, ltp
//   order:    exchange, _token, tradingsymbol, transactiontype, ordertype, producttype,
//             quantity, filledshares, triggerprice, _open, _status, _lot, _max, _note

use chrono::{DateTime, FixedOffset, Timelike, Utc};
use serde_json::{json, Value};
use std::collections::HashMap;

/// 3:25 PM India time, in minutes after midnight. From then on every net position has to be zero.
const SQUARE_OFF_FROM: u32 = 15 * 60 + 25;

/// True from 3:25 PM India time until midnight. Worked out from UTC, so a computer set to another
/// time zone (a VPS often is) still gets it right.
pub fn square_off_due(now: DateTime<Utc>) -> bool {
    let ist = FixedOffset::east_opt(5 * 3600 + 30 * 60).expect("a valid offset");
    let t = now.with_timezone(&ist);
    t.hour() * 60 + t.minute() >= SQUARE_OFF_FROM
}

/// The rows of Angel One's position book (as it sends them) whose net quantity is not zero.
pub fn not_flat(positions: &[Value]) -> Vec<Value> {
    positions
        .iter()
        .filter(|p| n(p, "netqty") != 0.0)
        .map(|p| {
            json!({"exchange": s(p, "exchange"), "symbol": s(p, "tradingsymbol"),
                   "product": s(p, "producttype"), "net": n(p, "netqty")})
        })
        .collect()
}

fn s(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(x)) => x.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}
fn n(v: &Value, k: &str) -> f64 {
    match v.get(k) {
        Some(Value::Number(x)) => x.as_f64().unwrap_or(0.0),
        Some(Value::String(x)) => x.trim().replace(',', "").parse().unwrap_or(0.0),
        _ => 0.0,
    }
}
fn b(v: &Value, k: &str) -> bool {
    v.get(k).and_then(|x| x.as_bool()).unwrap_or(false)
}

fn issue(level: &str, symbol: &str, title: &str, detail: String) -> Value {
    json!({"level": level, "symbol": symbol, "title": title, "detail": detail})
}

pub struct Report {
    pub issues: Vec<Value>,
    /// units of correct-side stop loss per instrument key (exchange|token)
    pub coverage: HashMap<String, f64>,
    /// the part of `coverage` that is OCO orders set in the Angel One app
    pub oco: HashMap<String, f64>,
}

pub fn key(exchange: &str, token: &str) -> String {
    format!("{exchange}|{token}")
}

fn is_oco(o: &Value) -> bool {
    s(o, "ordertype").starts_with("OCO")
}

/// An OCO order carries a stop loss leg, so it counts as one.
fn is_sl(o: &Value) -> bool {
    s(o, "ordertype").starts_with("STOPLOSS") || is_oco(o)
}

/// Units still waiting at the exchange.
fn waiting(o: &Value) -> f64 {
    (n(o, "quantity") - n(o, "filledshares")).max(0.0)
}

pub fn check(positions: &[Value], orders: &[Value]) -> Report {
    let mut issues = vec![];
    let mut coverage = HashMap::new();
    let mut oco = HashMap::new();
    let open_sl: Vec<&Value> = orders
        .iter()
        .filter(|o| b(o, "_open") && is_sl(o))
        .collect();

    for p in positions {
        let net = n(p, "net");
        if net == 0.0 {
            continue;
        }
        let k = key(&s(p, "exchange"), &s(p, "token"));
        let sym = s(p, "symbol");
        let ltp = n(p, "ltp");
        let long = net > 0.0;
        let need = if long { "SELL" } else { "BUY" };
        let mine: Vec<&&Value> = open_sl
            .iter()
            .filter(|o| key(&s(o, "exchange"), &s(o, "_token")) == k)
            .collect();
        let (right, wrong): (Vec<&&&Value>, Vec<&&&Value>) =
            mine.iter().partition(|o| s(o, "transactiontype") == need);
        let covered: f64 = right.iter().map(|o| waiting(o)).sum();
        coverage.insert(k.clone(), covered);
        oco.insert(
            k.clone(),
            right.iter().filter(|o| is_oco(o)).map(|o| waiting(o)).sum(),
        );
        let size = net.abs();

        if !wrong.is_empty() {
            let q: f64 = wrong.iter().map(|o| waiting(o)).sum();
            issues.push(issue("danger", &sym, "A stop loss is on the wrong side",
                format!("You are {} {size} units, but there is a {} stop loss for {q} units. When it triggers it will ADD to your position instead of closing it.", if long { "long" } else { "short" }, s(wrong[0], "transactiontype"))));
        }
        if covered == 0.0 && wrong.is_empty() {
            issues.push(issue(
                "warn",
                &sym,
                "No stop loss",
                format!("{size} units are open and nothing is protecting them."),
            ));
        } else if covered > 0.0 && covered < size {
            issues.push(issue(
                "warn",
                &sym,
                "Stop loss covers only part of the position",
                format!(
                    "Position {size} units, stop loss {covered} units. {} units are unprotected.",
                    size - covered
                ),
            ));
        } else if covered > size {
            issues.push(issue("danger", &sym, "Stop loss is bigger than the position",
                format!("Position {size} units, stop loss {covered} units. When it triggers, the extra {} units will open a NEW {} position.", covered - size, if long { "short" } else { "long" })));
        }
        for o in &right {
            let trig = n(o, "triggerprice");
            if ltp > 0.0 && trig > 0.0 && ((long && trig >= ltp) || (!long && trig <= ltp)) {
                issues.push(issue("danger", &sym, "Stop loss trigger is already past the price",
                    format!("Trigger {trig} but the price is {ltp}. A {need} stop loss for a {} position should be {} the price, so this fires at once.", if long { "long" } else { "short" }, if long { "below" } else { "above" })));
            }
            if s(o, "producttype") != s(p, "product") {
                issues.push(issue(
                    "warn",
                    &sym,
                    "Stop loss uses a different product",
                    format!(
                        "Position is {} but the stop loss is {}. Angel One may not net them.",
                        s(p, "product"),
                        s(o, "producttype")
                    ),
                ));
            }
        }
        if orders
            .iter()
            .any(|o| s(o, "_status") == "oco old" && key(&s(o, "exchange"), &s(o, "_token")) == k)
        {
            issues.push(issue(
                "warn",
                &sym,
                "An older OCO is not counted",
                "A newer OCO already covers this position. If the older one still shows in the Angel One app, cancel it there.".into(),
            ));
        }
        if right.len() > 1 {
            issues.push(issue(
                "info",
                &sym,
                "More than one stop loss",
                format!(
                    "{} stop loss orders, {covered} units in total.",
                    right.len()
                ),
            ));
        }
    }

    // stop losses with nothing to protect
    for o in &open_sl {
        let k = key(&s(o, "exchange"), &s(o, "_token"));
        let has = positions
            .iter()
            .any(|p| n(p, "net") != 0.0 && key(&s(p, "exchange"), &s(p, "token")) == k);
        if !has {
            issues.push(issue("danger", &s(o, "tradingsymbol"), "Stop loss without a position",
                format!("A {} stop loss for {} units is waiting but you hold nothing here. If it triggers it opens a new position.", s(o, "transactiontype"), waiting(o))));
        }
    }

    // order sizes
    for o in orders.iter().filter(|o| b(o, "_open")) {
        let lot = n(o, "_lot");
        let q = n(o, "quantity");
        if lot > 1.0 && (q % lot) != 0.0 {
            issues.push(issue(
                "warn",
                &s(o, "tradingsymbol"),
                "Quantity is not a whole number of lots",
                format!("{q} units with a lot of {lot}."),
            ));
        }
        let mx = n(o, "_max");
        if mx > 0.0 && q > mx {
            issues.push(issue(
                "warn",
                &s(o, "tradingsymbol"),
                "Order is over the exchange limit per order",
                format!("{q} units, limit {mx}. It should be split."),
            ));
        }
    }

    // rejections today
    let rej: Vec<&Value> = orders
        .iter()
        .filter(|o| s(o, "_status").eq_ignore_ascii_case("rejected"))
        .collect();
    if let Some(last) = rej.first() {
        issues.push(issue(
            "info",
            &s(last, "tradingsymbol"),
            &format!(
                "{} order{} rejected today",
                rej.len(),
                if rej.len() > 1 { "s were" } else { " was" }
            ),
            if s(last, "_note").is_empty() {
                "See the Orders page for the reason.".into()
            } else {
                format!("Latest: {}", s(last, "_note"))
            },
        ));
    }

    // worst first
    let rank = |v: &Value| match s(v, "level").as_str() {
        "danger" => 0,
        "warn" => 1,
        _ => 2,
    };
    issues.sort_by_key(rank);
    Report {
        issues,
        coverage,
        oco,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pos(net: f64, ltp: f64) -> Value {
        json!({"exchange":"NFO","token":"1","symbol":"NIFTYX","product":"INTRADAY","net":net,"ltp":ltp})
    }
    fn sl(side: &str, qty: f64, trig: f64) -> Value {
        json!({"exchange":"NFO","_token":"1","tradingsymbol":"NIFTYX","transactiontype":side,"ordertype":"STOPLOSS_MARKET","producttype":"INTRADAY",
               "quantity":qty,"filledshares":0,"triggerprice":trig,"_open":true,"_status":"trigger pending","_lot":65,"_max":1755})
    }
    fn titles(r: &Report) -> Vec<String> {
        r.issues.iter().map(|i| s(i, "title")).collect()
    }

    #[test]
    fn square_off_starts_at_3_25_india_time() {
        let at = |utc: &str| square_off_due(utc.parse().unwrap());
        assert!(!at("2026-12-10T09:54:59Z")); // 15:24:59 in India
        assert!(at("2026-12-10T09:55:00Z")); // 15:25
        assert!(at("2026-12-10T18:29:00Z")); // 23:59
        assert!(!at("2026-12-10T18:30:00Z")); // midnight, a new day
    }
    #[test]
    fn only_rows_with_a_net_quantity_are_not_flat() {
        let rows = [
            json!({"exchange":"BFO","tradingsymbol":"CLOSED","producttype":"INTRADAY","netqty":"0"}),
            json!({"exchange":"BFO","tradingsymbol":"SHORT","producttype":"INTRADAY","netqty":"-20"}),
            json!({"exchange":"NFO","tradingsymbol":"LONG","producttype":"CARRYFORWARD","netqty":65}),
        ];
        let open = not_flat(&rows);
        let names: Vec<String> = open.iter().map(|p| s(p, "symbol")).collect();
        assert_eq!(names, vec!["SHORT", "LONG"]);
        assert_eq!(n(&open[0], "net"), -20.0);
    }

    #[test]
    fn correct_stop_loss_is_clean() {
        let r = check(&[pos(65.0, 120.0)], &[sl("SELL", 65.0, 100.0)]);
        assert!(r.issues.is_empty(), "{:?}", titles(&r));
        assert_eq!(r.coverage["NFO|1"], 65.0);
    }
    #[test]
    fn no_stop_loss() {
        assert_eq!(
            titles(&check(&[pos(65.0, 120.0)], &[])),
            vec!["No stop loss"]
        );
    }
    #[test]
    fn an_oco_counts_as_stop_loss_cover() {
        let mut o = sl("BUY", 65.0, 0.0);
        o["ordertype"] = json!("OCO_LIMIT");
        let r = check(&[pos(-65.0, 120.0)], &[o.clone()]);
        assert!(r.issues.is_empty(), "{:?}", titles(&r));
        assert_eq!(r.coverage["NFO|1"], 65.0);
        assert_eq!(r.oco["NFO|1"], 65.0);
        // a second stop loss on top of the OCO is too much cover
        let t = titles(&check(&[pos(-65.0, 120.0)], &[o, sl("BUY", 65.0, 140.0)]));
        assert!(t.contains(&"Stop loss is bigger than the position".to_string()));
    }
    #[test]
    fn partial_cover() {
        let t = titles(&check(&[pos(130.0, 120.0)], &[sl("SELL", 65.0, 100.0)]));
        assert_eq!(t, vec!["Stop loss covers only part of the position"]);
    }
    #[test]
    fn stop_loss_bigger_than_position_is_danger() {
        let r = check(&[pos(65.0, 120.0)], &[sl("SELL", 130.0, 100.0)]);
        assert_eq!(titles(&r), vec!["Stop loss is bigger than the position"]);
        assert_eq!(s(&r.issues[0], "level"), "danger");
    }
    #[test]
    fn wrong_side_is_danger() {
        let r = check(&[pos(65.0, 120.0)], &[sl("BUY", 65.0, 100.0)]);
        assert!(titles(&r).contains(&"A stop loss is on the wrong side".to_string()));
    }
    #[test]
    fn trigger_past_price_long_and_short() {
        assert!(
            titles(&check(&[pos(65.0, 120.0)], &[sl("SELL", 65.0, 125.0)]))
                .contains(&"Stop loss trigger is already past the price".to_string())
        );
        assert!(
            titles(&check(&[pos(-65.0, 120.0)], &[sl("BUY", 65.0, 110.0)]))
                .contains(&"Stop loss trigger is already past the price".to_string())
        );
        assert!(check(&[pos(-65.0, 120.0)], &[sl("BUY", 65.0, 140.0)])
            .issues
            .is_empty());
    }
    #[test]
    fn orphan_stop_loss() {
        assert_eq!(
            titles(&check(&[], &[sl("SELL", 65.0, 100.0)])),
            vec!["Stop loss without a position"]
        );
    }
    #[test]
    fn product_mismatch_and_duplicates() {
        let mut a = sl("SELL", 65.0, 100.0);
        a["producttype"] = json!("CARRYFORWARD");
        let t = titles(&check(&[pos(130.0, 120.0)], &[a, sl("SELL", 65.0, 100.0)]));
        assert!(t.contains(&"Stop loss uses a different product".to_string()));
        assert!(t.contains(&"More than one stop loss".to_string()));
    }
    #[test]
    fn filled_part_of_a_stop_loss_is_not_counted() {
        let mut a = sl("SELL", 65.0, 100.0);
        a["filledshares"] = json!(65);
        assert_eq!(
            titles(&check(&[pos(65.0, 120.0)], &[a])),
            vec!["No stop loss"]
        );
    }
    #[test]
    fn bad_sizes_and_rejections() {
        let mut o = sl("SELL", 100.0, 100.0);
        o["_open"] = json!(true);
        let t = titles(&check(&[], &[o]));
        assert!(t.contains(&"Quantity is not a whole number of lots".to_string()));
        let rej = json!({"tradingsymbol":"X","_status":"rejected","_note":"Not enough funds. Check Funds.","ordertype":"MARKET"});
        assert!(titles(&check(&[], &[rej]))
            .iter()
            .any(|x| x.contains("rejected today")));
    }
}
