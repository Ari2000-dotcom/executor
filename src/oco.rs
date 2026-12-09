//! An OCO order made in the Angel One app stays in the order book, unchanged, after it has ended. This works out
//! which of them are over, from today's fills and the position now. Pure logic with no network.

use crate::{nf, pos_key, txt};
use chrono::NaiveDateTime;
use serde_json::{json, Value};

/// The first of these fields that holds a time, written like 07-Dec-2026 09:32:07.
fn time(o: &Value, keys: &[&str]) -> Option<NaiveDateTime> {
    keys.iter()
        .find_map(|k| NaiveDateTime::parse_from_str(&txt(o, k), "%d-%b-%Y %H:%M:%S").ok())
}

fn waiting_oco(o: &Value) -> bool {
    o["_app_only"] == true && o["_open"] == true
}

/// The order side that closes a position of `net`.
fn closes(net: f64) -> &'static str {
    if net > 0.0 {
        "SELL"
    } else {
        "BUY"
    }
}

/// When the position `key` was last closed, or turned from long to short or back, today, and the position that trade
/// left. `net` is the position now; the fills are walked backwards from it.
fn last_closed(orders: &[Value], key: &str, net: f64) -> Option<(NaiveDateTime, f64)> {
    let mut fills: Vec<(NaiveDateTime, f64)> = orders
        .iter()
        .filter(|o| o["_app_only"] != true && pos_key(o) == key)
        .filter_map(|o| {
            let q = nf(o, "filledshares");
            if q <= 0.0 {
                return None;
            }
            let t = time(o, &["exchorderupdatetime", "exchtime", "updatetime"])?;
            Some((
                t,
                if txt(o, "transactiontype") == "BUY" {
                    q
                } else {
                    -q
                },
            ))
        })
        .collect();
    fills.sort_by_key(|f| f.0);
    let mut after = net;
    for (t, q) in fills.into_iter().rev() {
        let before = after - q;
        if before != 0.0 && (after == 0.0 || (after > 0.0) != (before > 0.0)) {
            return Some((t, after));
        }
        after = before;
    }
    None
}

fn over(o: &mut Value, status: &str, note: &str) {
    o["_open"] = json!(false);
    o["_status"] = json!(status);
    o["_note"] = json!(note);
}

/// Takes the OCO orders that are over out of the waiting ones. `orders` are rows already marked with _open and
/// _app_only; `positions` are Angel One's position rows.
///
/// 1. An OCO timed before the position was last closed belonged to that closed position. So did one timed in the same
///    second: Angel One puts the closing trade's time on the OCO. The exception is a trade that turned the position
///    round, where an OCO for the new side made in that second stays.
/// 2. If newer OCOs already cover the whole position, an older one is taken to have been replaced.
pub fn settle(orders: &mut [Value], positions: &[Value]) {
    let mut keys: Vec<String> = orders
        .iter()
        .filter(|o| waiting_oco(o))
        .map(pos_key)
        .collect();
    keys.sort();
    keys.dedup();
    for key in keys {
        let net: f64 = positions
            .iter()
            .filter(|p| pos_key(p) == key)
            .map(|p| nf(p, "netqty"))
            .sum();
        let closed = last_closed(orders, &key, net);
        let mut live = vec![];
        for (i, o) in orders.iter_mut().enumerate() {
            if !waiting_oco(o) || pos_key(o) != key {
                continue;
            }
            let made = time(o, &["updatetime"]);
            let side = txt(o, "transactiontype");
            let ended = matches!((made, closed), (Some(m), Some((c, left)))
                if m < c || (m == c && !(left != 0.0 && side == closes(left))));
            if ended {
                over(
                    o,
                    "oco closed",
                    "The position this OCO protected has been closed.",
                );
            } else if net != 0.0 && side == closes(net) {
                live.push((made, i));
            }
        }
        live.sort_by_key(|x| std::cmp::Reverse(x.0)); // newest first
        let mut covered = 0.0;
        for (_, i) in live {
            let o = &mut orders[i];
            if covered >= net.abs() {
                over(
                    o,
                    "oco old",
                    "A newer OCO already covers the position. Check this one in the Angel One app.",
                );
            } else {
                covered += (nf(o, "quantity") - nf(o, "filledshares")).max(0.0);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn oco(id: &str, at: &str) -> Value {
        json!({"uniqueorderid":id,"exchange":"NFO","symboltoken":"1","producttype":"CARRYFORWARD","transactiontype":"BUY",
               "quantity":"715","filledshares":"0","updatetime":format!("07-Dec-2026 {at}"),
               "_app_only":true,"_open":true,"_status":"oco active"})
    }
    fn fill(side: &str, qty: u32, at: &str) -> Value {
        json!({"exchange":"NFO","symboltoken":"1","producttype":"CARRYFORWARD","transactiontype":side,
               "filledshares":qty.to_string(),"exchorderupdatetime":format!("07-Dec-2026 {at}"),
               "_app_only":false,"_open":false,"_status":"complete"})
    }
    fn held(net: i32) -> Vec<Value> {
        vec![
            json!({"exchange":"NFO","symboltoken":"1","producttype":"CARRYFORWARD","netqty":net.to_string()}),
        ]
    }
    fn statuses(orders: &[Value]) -> Vec<String> {
        orders
            .iter()
            .filter(|o| o["_app_only"] == true)
            .map(|o| txt(o, "_status"))
            .collect()
    }

    #[test]
    fn the_oco_of_a_closed_position_is_not_counted_with_the_new_one() {
        // sold, OCO, bought back, sold again, new OCO
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "09:31:36"),
            fill("BUY", 715, "10:15:00"),
            fill("SELL", 715, "11:00:00"),
            oco("b", "11:00:40"),
        ];
        o.reverse(); // the order of the rows does not matter
        settle(&mut o, &held(-715));
        assert_eq!(statuses(&o), vec!["oco active", "oco closed"]);
    }

    #[test]
    fn after_the_position_is_closed_no_oco_is_left_open() {
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "09:31:36"),
            fill("BUY", 715, "10:15:00"),
        ];
        settle(&mut o, &held(0));
        assert_eq!(statuses(&o), vec!["oco closed"]);
    }

    #[test]
    fn a_position_that_turned_round_ends_the_earlier_oco() {
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "09:31:36"),
            fill("BUY", 1430, "10:15:00"),
        ];
        settle(&mut o, &held(715));
        assert_eq!(statuses(&o), vec!["oco closed"]);
    }

    #[test]
    fn an_oco_timed_in_the_same_second_as_the_close_is_over() {
        // as Angel One's order book showed it: each ended OCO carries the time of the buy that closed the position
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "13:10:34"),
            fill("BUY", 715, "13:10:34"),
            fill("SELL", 325, "13:18:28"),
        ];
        // while the next position is open, the first OCO must not count for it
        settle(&mut o, &held(-325));
        assert_eq!(statuses(&o), vec!["oco closed"]);
        o[1] = oco("a", "13:10:34");
        o.push(oco("b", "15:15:45"));
        o.push(fill("BUY", 325, "15:15:45"));
        settle(&mut o, &held(0));
        assert_eq!(statuses(&o), vec!["oco closed", "oco closed"]);
    }

    #[test]
    fn an_oco_made_with_the_trade_that_turned_the_position_round_stays() {
        let mut new_side = oco("b", "10:15:00");
        new_side["transactiontype"] = json!("SELL");
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            fill("BUY", 1430, "10:15:00"),
            new_side,
        ];
        settle(&mut o, &held(715));
        assert_eq!(statuses(&o), vec!["oco active"]);
    }

    #[test]
    fn a_live_oco_stays_through_a_partial_exit_and_adding_more() {
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "09:31:36"),
            fill("BUY", 325, "10:00:00"),
            fill("SELL", 65, "10:30:00"),
        ];
        settle(&mut o, &held(-455));
        assert_eq!(statuses(&o), vec!["oco active"]);
    }

    #[test]
    fn a_newer_oco_for_the_whole_position_replaces_the_older_one() {
        let mut o = vec![
            fill("SELL", 715, "09:30:50"),
            oco("a", "09:31:36"),
            oco("b", "09:50:00"),
        ];
        settle(&mut o, &held(-715));
        assert_eq!(statuses(&o), vec!["oco old", "oco active"]);
        // two OCOs that share the position are both live
        let mut o = vec![oco("a", "09:31:36"), oco("b", "09:50:00")];
        settle(&mut o, &held(-1430));
        assert_eq!(statuses(&o), vec!["oco active", "oco active"]);
    }

    #[test]
    fn an_oco_carried_from_before_with_no_trades_today_is_left_alone() {
        let mut o = vec![oco("a", "09:15:00")];
        settle(&mut o, &held(-715));
        assert_eq!(statuses(&o), vec!["oco active"]);
    }
}
