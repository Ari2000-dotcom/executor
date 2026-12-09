//! GTT rules ("Good Till Triggered"): Angel One holds the rule and sends the order when the trigger price is touched.
//! A SINGLE rule has one price. An OCO rule has a target and a stop loss; when one fires, the other is dropped.
//!
//! The SmartAPI docs (https://smartapi.angelone.in/docs/Gtt) describe the SINGLE rule and promise it only for NSE and
//! BSE with Delivery or Margin. The three OCO fields come from an Angel One moderator's forum reply (topic 4832), so
//! every new rule is read back to see what Angel One really stored. Pure logic with no network.

use crate::errors::AppError;
use crate::{nf, txt};
use serde_json::{json, Value};

const EXCHANGES: [&str; 5] = ["NSE", "BSE", "NFO", "BFO", "MCX"];
const PRODUCTS: [&str; 3] = ["DELIVERY", "MARGIN", "CARRYFORWARD"];

/// The statuses of a rule that can still fire.
pub const LIVE: [&str; 3] = ["NEW", "ACTIVE", "SENTTOEXCHANGE"];

fn one_of(v: &Value, k: &str, allowed: &[&str], what: &str) -> Result<String, AppError> {
    let got = txt(v, k).to_uppercase();
    if allowed.contains(&got.as_str()) {
        Ok(got)
    } else {
        Err(AppError::input(format!("{what} is missing or not valid.")))
    }
}

fn price(v: &Value, k: &str, what: &str) -> Result<f64, AppError> {
    let p = nf(v, k);
    if p > 0.0 {
        Ok(p)
    } else {
        Err(AppError::input(format!("Enter the {what}, above zero.")))
    }
}

/// The prices of a rule, checked against each other. `ltp` (the price now) is used when the page knows it.
fn legs(v: &Value, side: &str, oco: bool) -> Result<Value, AppError> {
    let qty = nf(v, "qty");
    if qty < 1.0 || qty.fract() != 0.0 {
        return Err(AppError::input(
            "Quantity must be a whole number of 1 or more. For futures and options it is lots times lot size.",
        ));
    }
    let limit = price(v, "price", if oco { "target price" } else { "price" })?;
    let trigger = price(
        v,
        "triggerprice",
        if oco {
            "target trigger price"
        } else {
            "trigger price"
        },
    )?;
    let days = match nf(v, "timeperiod") {
        d if d >= 1.0 => d as u64,
        _ => 365,
    };
    let mut o = json!({
        "qty": qty as u64, "price": limit, "triggerprice": trigger,
        "disclosedqty": 0, "timeperiod": days,
    });
    if !oco {
        return Ok(o);
    }
    let sl = price(v, "stoplossprice", "stop loss limit price")?;
    let sl_trigger = price(v, "stoplosstriggerprice", "stop loss trigger price")?;
    // a SELL rule closes something bought: target above, stop loss below. A BUY rule is the mirror of it.
    let sell = side == "SELL";
    if (sell && trigger <= sl_trigger) || (!sell && trigger >= sl_trigger) {
        return Err(AppError::input(if sell {
            "For a SELL OCO the target trigger must be above the stop loss trigger."
        } else {
            "For a BUY OCO the target trigger must be below the stop loss trigger."
        }));
    }
    if (sell && sl > sl_trigger) || (!sell && sl < sl_trigger) {
        return Err(AppError::input(if sell {
            "For a SELL stop loss the limit price must be at or below its trigger."
        } else {
            "For a BUY stop loss the limit price must be at or above its trigger."
        }));
    }
    let ltp = nf(v, "ltp");
    if ltp > 0.0 {
        let (low, high) = if sell {
            (sl_trigger, trigger)
        } else {
            (trigger, sl_trigger)
        };
        if ltp <= low || ltp >= high {
            return Err(AppError::input(format!(
                "The price now is {ltp}. It must be between the two triggers, {low} and {high}, or one side fires at once."
            )));
        }
    }
    o["gttType"] = json!("OCO");
    o["stoplossprice"] = json!(sl);
    o["stoplosstriggerprice"] = json!(sl_trigger);
    Ok(o)
}

fn instrument(v: &Value) -> Result<(String, String), AppError> {
    let exchange = one_of(v, "exchange", &EXCHANGES, "Exchange")?;
    let token = txt(v, "symboltoken");
    if token.is_empty() {
        return Err(AppError::input("Pick the instrument from the list."));
    }
    Ok((exchange, token))
}

pub fn build_create(v: &Value) -> Result<Value, AppError> {
    let (exchange, token) = instrument(v)?;
    let symbol = txt(v, "tradingsymbol");
    if symbol.is_empty() {
        return Err(AppError::input("Pick the instrument from the list."));
    }
    let side = one_of(v, "transactiontype", &["BUY", "SELL"], "Buy or Sell")?;
    let product = one_of(v, "producttype", &PRODUCTS, "Product")?;
    let mut o = legs(v, &side, txt(v, "gttType").eq_ignore_ascii_case("OCO"))?;
    o["tradingsymbol"] = json!(symbol);
    o["symboltoken"] = json!(token);
    o["exchange"] = json!(exchange);
    o["transactiontype"] = json!(side);
    o["producttype"] = json!(product);
    Ok(o)
}

fn rule_id(v: &Value) -> Result<String, AppError> {
    let id = txt(v, "id");
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err(AppError::input("Pick the GTT rule first."));
    }
    Ok(id)
}

pub fn build_modify(v: &Value) -> Result<Value, AppError> {
    let id = rule_id(v)?;
    let (exchange, token) = instrument(v)?;
    let side = one_of(v, "transactiontype", &["BUY", "SELL"], "Buy or Sell")?;
    let mut o = legs(v, &side, txt(v, "gttType").eq_ignore_ascii_case("OCO"))?;
    o["id"] = json!(id);
    o["symboltoken"] = json!(token);
    o["exchange"] = json!(exchange);
    Ok(o)
}

pub fn build_cancel(v: &Value) -> Result<Value, AppError> {
    let id = rule_id(v)?;
    let (exchange, token) = instrument(v)?;
    Ok(json!({"id": id, "symboltoken": token, "exchange": exchange}))
}

/// The rules in a rule list reply. The docs show one object where a list comes back, so both are taken.
pub fn rows(data: &Value) -> Vec<Value> {
    match data {
        Value::Array(a) => a.clone(),
        Value::Object(o) if o.contains_key("symboltoken") => vec![data.clone()],
        _ => vec![],
    }
}

/// What to warn about after reading a new or changed rule back. None when Angel One stored what was asked.
pub fn read_back(asked: &Value, stored: &Value) -> Option<String> {
    if asked["gttType"] == "OCO" && nf(stored, "stoplosstriggerprice") <= 0.0 {
        return Some(
            "Angel One saved the rule, but its details show NO stop loss side. Do not count on it as a stop loss."
                .into(),
        );
    }
    if nf(stored, "qty") > 0.0 && nf(stored, "qty") != nf(asked, "qty") {
        return Some(format!(
            "Angel One saved {} units, not the {} asked for.",
            nf(stored, "qty"),
            nf(asked, "qty")
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sell_oco() -> Value {
        json!({"exchange":"NFO","symboltoken":"1","tradingsymbol":"NIFTYX","transactiontype":"SELL",
               "producttype":"CARRYFORWARD","qty":75,"gttType":"OCO","price":150,"triggerprice":149,
               "stoplossprice":88,"stoplosstriggerprice":90,"ltp":110})
    }

    #[test]
    fn an_oco_has_the_target_and_the_stop_loss() {
        let b = build_create(&sell_oco()).unwrap();
        assert_eq!(b["gttType"], "OCO");
        assert_eq!(b["stoplosstriggerprice"], 90.0);
        assert_eq!(b["qty"], 75);
        assert_eq!(b["timeperiod"], 365);
        assert!(b.get("ltp").is_none());
    }

    #[test]
    fn prices_on_the_wrong_side_are_refused() {
        for (k, v) in [
            ("stoplosstriggerprice", 160),
            ("stoplossprice", 95),
            ("ltp", 80),
            ("ltp", 200),
        ] {
            let mut o = sell_oco();
            o[k] = json!(v);
            assert!(build_create(&o).is_err(), "{k} = {v}");
        }
        let mut buy = sell_oco();
        buy["transactiontype"] = json!("BUY");
        assert!(build_create(&buy).is_err());
    }

    #[test]
    fn a_single_rule_needs_no_stop_loss_fields() {
        let mut o = sell_oco();
        o.as_object_mut().unwrap().remove("gttType");
        let b = build_create(&o).unwrap();
        assert!(b.get("stoplossprice").is_none() && b.get("gttType").is_none());
    }

    #[test]
    fn modify_and_cancel_need_the_rule_number() {
        assert!(build_modify(&sell_oco()).is_err());
        assert!(build_cancel(&sell_oco()).is_err());
        let mut o = sell_oco();
        o["id"] = json!("42");
        assert_eq!(build_modify(&o).unwrap()["id"], "42");
        assert_eq!(build_cancel(&o).unwrap()["id"], "42");
    }

    #[test]
    fn a_rule_stored_without_its_stop_loss_is_reported() {
        let asked = build_create(&sell_oco()).unwrap();
        assert!(read_back(&asked, &json!({"qty":"75"})).is_some());
        assert!(read_back(&asked, &json!({"qty":"75","stoplosstriggerprice":"90"})).is_none());
        assert!(read_back(&asked, &json!({"qty":"50","stoplosstriggerprice":"90"})).is_some());
    }
}
