//! The margin check made before anything is sent. A basket is checked as one whole, so a strategy the account
//! cannot carry sends none of its legs instead of two or three of them. When the margin cannot be read, nothing is
//! sent either. Exits and stop losses do not come through here.

use crate::{errors::AppError, App};
use serde_json::{json, Value};
use std::collections::HashMap;

/// Kept spare on top of the broker's figure, because prices move between the check and the last leg.
const HEADROOM: f64 = 1.02;

fn text(v: &Value, k: &str) -> String {
    match &v[k] {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn num(v: &Value, k: &str) -> f64 {
    text(v, k).replace(',', "").parse().unwrap_or(0.0)
}

/// The part of each order that opens something new. Units that only close an open position need no margin, and
/// neither does selling shares held for delivery. `legs` are orders already checked by `build_place`.
fn opening(legs: &[Value], positions: &[Value]) -> Vec<Value> {
    let key = |v: &Value| {
        format!(
            "{}|{}|{}",
            text(v, "exchange"),
            text(v, "symboltoken"),
            text(v, "producttype")
        )
    };
    let mut open: HashMap<String, f64> = HashMap::new();
    for p in positions {
        *open.entry(key(p)).or_default() += num(p, "netqty");
    }
    let mut out = vec![];
    for leg in legs {
        let sell = text(leg, "transactiontype") == "SELL";
        if sell
            && text(leg, "producttype") == "DELIVERY"
            && matches!(text(leg, "exchange").as_str(), "NSE" | "BSE")
        {
            continue;
        }
        let mut quantity = num(leg, "quantity");
        if let Some(net) = open.get_mut(&key(leg)) {
            if (sell && *net > 0.0) || (!sell && *net < 0.0) {
                let closes = quantity.min(net.abs());
                quantity -= closes;
                *net -= closes * net.signum();
            }
        }
        if quantity > 0.0 {
            let mut o = leg.clone();
            o["quantity"] = json!((quantity as u64).to_string());
            out.push(o);
        }
    }
    out
}

/// What Angel One's margin calculator takes.
fn angel_positions(legs: &[&Value]) -> Value {
    Value::Array(
        legs.iter()
            .map(|b| {
                json!({
                    "exchange": text(b, "exchange"), "qty": num(b, "quantity"), "price": num(b, "price"),
                    "productType": text(b, "producttype"), "token": text(b, "symboltoken"),
                    "tradeType": text(b, "transactiontype"), "orderType": text(b, "ordertype"),
                })
            })
            .collect(),
    )
}

/// The premium of the options being bought: that much is needed whatever else the calculator says.
async fn premium(a: &App, legs: &[Value]) -> f64 {
    let mut total = 0.0;
    for b in legs {
        let symbol = text(b, "tradingsymbol");
        let option = matches!(text(b, "exchange").as_str(), "NFO" | "BFO")
            && (symbol.ends_with("CE") || symbol.ends_with("PE"));
        if !option || text(b, "transactiontype") != "BUY" {
            continue;
        }
        let mut price = num(b, "price");
        if price <= 0.0 {
            price = a
                .feed
                .ltp(&text(b, "exchange"), &text(b, "symboltoken"))
                .unwrap_or(0.0);
        }
        total += price * num(b, "quantity");
    }
    total
}

/// The most margin needed at any point while these orders go out, buys first.
async fn required(a: &App, legs: &[Value]) -> Result<f64, AppError> {
    if a.angel.is_kite() {
        let orders: Vec<Value> = legs.iter().map(crate::angel::kite::margin_order).collect();
        let d = a.angel.kite_basket_margin(&Value::Array(orders)).await?;
        return Ok(num(&d["initial"], "total").max(num(&d["final"], "total")));
    }
    if a.angel.is_kotak() {
        // Kotak Neo prices one order at a time, so a hedge between the legs is not counted
        let mut total = 0.0;
        for leg in legs {
            total += num(&a.angel.kotak_margin(leg).await?, "totalMarginRequired");
        }
        return Ok(total);
    }
    let all: Vec<&Value> = legs.iter().collect();
    let buys: Vec<&Value> = legs
        .iter()
        .filter(|b| text(b, "transactiontype") == "BUY")
        .collect();
    let mut need = num(
        &a.angel.margin(angel_positions(&all)).await?,
        "totalMarginRequired",
    );
    // the buys stand alone until the first sell goes, and can need more than the finished strategy
    if !buys.is_empty() && buys.len() < all.len() {
        need = need.max(num(
            &a.angel.margin(angel_positions(&buys)).await?,
            "totalMarginRequired",
        ));
    }
    Ok(need.max(premium(a, legs).await))
}

async fn work_out(a: &App, legs: &[Value]) -> Result<Value, AppError> {
    // One order that fits as it stands needs no look at the positions. That read is allowed once a second, so
    // skipping it keeps an order from waiting. A basket always looks: a leg that closes a position must not
    // count as the hedge of another leg.
    if legs.len() == 1 {
        match fits(a, legs.to_vec()).await {
            Err(e) if e.code.starts_with("MARGIN") => {}
            other => return other,
        }
    }
    let positions = a.angel.positions().await?;
    let legs = opening(
        legs,
        positions.as_array().map(Vec::as_slice).unwrap_or_default(),
    );
    if legs.is_empty() {
        return Ok(json!({"required": 0.0, "available": Value::Null}));
    }
    fits(a, legs).await
}

/// Whether the money there is covers these orders.
async fn fits(a: &App, legs: Vec<Value>) -> Result<Value, AppError> {
    let funds = crate::money::funds(a).await?;
    // Zerodha keeps commodity money apart from the rest
    let (commodity, rest): (Vec<Value>, Vec<Value>) = legs
        .into_iter()
        .partition(|b| a.angel.is_kite() && text(b, "exchange") == "MCX");
    let mut checked = json!({"required": 0.0, "available": num(&funds, "net")});
    for (group, available) in [
        (rest, num(&funds, "net")),
        (commodity, num(&funds["commodity"], "net")),
    ] {
        if group.is_empty() {
            continue;
        }
        let need = required(a, &group).await?;
        if need <= 0.0 {
            return Err(unknown(
                "The broker's margin calculator gave no figure.".into(),
            ));
        }
        if need * HEADROOM > available {
            return Err(AppError::new(
                400,
                "MARGIN",
                "Not enough margin",
                format!(
                    "This needs about Rs {need:.0} (plus 2% kept spare) and Rs {available:.0} is available. Nothing was sent."
                ),
                "Add funds, or reduce the lots.",
            ));
        }
        checked = json!({"required": need, "available": available});
    }
    Ok(checked)
}

fn unknown(why: String) -> AppError {
    AppError::new(
        502,
        "MARGIN_UNKNOWN",
        "Margin could not be checked",
        format!("{why} Nothing was sent."),
        "Try again. The exit and stop loss buttons do not need this check.",
    )
}

/// Refuses unless the account can carry every one of these orders together.
pub async fn check(a: &App, legs: &[Value]) -> Result<Value, AppError> {
    work_out(a, legs).await.map_err(|e| {
        // a lost connection here must not read as "the order may have gone": no order was sent
        if e.may_have_gone() {
            unknown(format!("{}. {}", e.title, e.message))
        } else {
            e
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn order(side: &str, token: &str, qty: u64) -> Value {
        json!({"exchange":"NFO","symboltoken":token,"producttype":"CARRYFORWARD","transactiontype":side,"quantity":qty.to_string()})
    }

    #[test]
    fn units_that_close_a_position_need_no_margin() {
        let held = [
            json!({"exchange":"NFO","symboltoken":"1","producttype":"CARRYFORWARD","netqty":"65"}),
        ];
        assert!(opening(&[order("SELL", "1", 65)], &held).is_empty());
        assert_eq!(
            opening(&[order("SELL", "1", 130)], &held)[0]["quantity"],
            "65"
        );
        // the same 65 units cannot be closed twice
        assert_eq!(
            opening(&[order("SELL", "1", 65), order("SELL", "1", 65)], &held).len(),
            1
        );
        assert_eq!(
            opening(&[order("BUY", "1", 65), order("SELL", "2", 65)], &held).len(),
            2
        );
    }
}
