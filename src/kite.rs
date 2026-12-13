//! Zerodha Kite Connect v3, spoken by the same per-account client as Angel One.
//! Docs: https://kite.trade/docs/connect/v3/
//!
//! Everything Kite answers with is turned into the shape Angel One uses (orderid, tradingsymbol, ordertype,
//! netqty and so on), so the order book, positions, stop losses, exits and the checker work the same for both.
//!
//! Login differs: Kite has no PIN or TOTP call. The person logs in on Zerodha's own page, which sends the browser
//! back to /kite/callback with a one time request token. The access token that buys lasts until 6 AM next day.

use super::*;
use sha2::{Digest, Sha256};
use std::path::PathBuf;

fn from_env(k: &str, or: &str) -> String {
    let v = std::env::var(k).unwrap_or_default().trim().to_string();
    let v = if v.is_empty() { or.to_string() } else { v };
    v.trim_end_matches('/').to_string()
}
pub fn api_base() -> String {
    from_env("KITE_BASE", "https://api.kite.trade")
}
pub fn login_base() -> String {
    from_env("KITE_LOGIN_BASE", "https://kite.zerodha.com")
}
pub fn ws_base() -> String {
    from_env("KITE_WS", "wss://ws.kite.trade")
}

pub fn sha256_hex(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The page where the person signs in. `account` comes back to the callback, so the right account is logged in.
pub fn login_url(api_key: &str, account: &str) -> String {
    format!(
        "{}/connect/login?v=3&api_key={}&redirect_params=account%3D{}",
        login_base(),
        api_key,
        account
    )
}

/// Error texts were written for Angel One; this account is with Zerodha.
pub fn words(e: AppError) -> AppError {
    super::words(e, "Zerodha")
}

fn login_ended() -> AppError {
    AppError::new(
        401,
        "SESSION_OVER",
        "Zerodha login ended",
        "Kite logins end at 6 AM, or when you log out of Kite everywhere.",
        "Press Log in and sign in with Zerodha again. Orders already placed are not affected.",
    )
}

/// What Kite's error reply means. `kind` is its error_type.
pub fn kite_error(http: u16, kind: &str, message: &str) -> AppError {
    if kind == "TokenException" {
        return login_ended();
    }
    if http == 429 {
        return AppError::new(
            429,
            "RATE_LIMIT",
            "Too many requests too quickly",
            "Zerodha allows 10 orders a second, 400 a minute and 5000 a day.",
            "Wait a few seconds and try again.",
        );
    }
    // These mean Kite could not hear back from its own order system: the order may be there.
    if matches!(
        kind,
        "NetworkException" | "DataException" | "GeneralException"
    ) || (502..=504).contains(&http)
    {
        let mut e = AppError::new(
            503,
            "BROKER_DOWN",
            "Zerodha could not complete the request",
            "Their order system did not answer. The request may or may not have gone through.",
            "Do not send it again yet. Check the Orders page first.",
        );
        e.broker = message.to_string();
        return e;
    }
    let mut e = words(AppError::from_broker("", message));
    e.code = if kind.is_empty() {
        "KITE".into()
    } else {
        kind.into()
    };
    // words not recognised: the kind of error Kite names still says what sort of thing went wrong
    if AppError::from_broker("", message).title == crate::errors::UNKNOWN {
        let known = match kind {
            "MarginException" => Some(("Not enough money", "Lower the quantity or add funds.")),
            "HoldingException" => Some((
                "Not enough shares to sell",
                "Check Holdings and the quantity.",
            )),
            "InputException" => Some((
                "Zerodha did not accept the order details",
                "Check the quantity, price, product and order type.",
            )),
            "OrderException" => Some((
                "Zerodha refused the order",
                "Read the reason below and check the Orders page.",
            )),
            "UserException" => Some((
                "Zerodha refused this account",
                "Check the account in the Kite app.",
            )),
            _ => None,
        };
        if let Some((title, hint)) = known {
            e.title = title.into();
            e.hint = hint.into();
            e.message = message.to_string();
        }
    }
    if http == 428
        || message
            .to_lowercase()
            .contains("authorisation at depository")
    {
        e.code = "KITE_AUTHORISE".into();
        e.title = "Shares need authorisation before selling".into();
        e.message = message.to_string();
        e.hint = "Open the Kite page, press Authorise holdings, finish it at CDSL and send the sell order again.".into();
    }
    e
}

// ------------------------------------------------------------------ translating Kite to the app's shape

fn product_from(p: &str) -> &str {
    match p {
        "NRML" => "CARRYFORWARD",
        "MIS" => "INTRADAY",
        "CNC" => "DELIVERY",
        "MTF" => "MARGIN",
        other => other,
    }
}
fn product_to(p: &str) -> &str {
    match p {
        "CARRYFORWARD" => "NRML",
        "INTRADAY" => "MIS",
        "DELIVERY" => "CNC",
        "MARGIN" => "MTF",
        other => other,
    }
}
fn type_from(t: &str) -> &str {
    match t {
        "SL" => "STOPLOSS_LIMIT",
        "SL-M" => "STOPLOSS_MARKET",
        other => other,
    }
}
fn type_to(t: &str) -> &str {
    match t {
        "STOPLOSS_LIMIT" => "SL",
        "STOPLOSS_MARKET" => "SL-M",
        other => other,
    }
}

/// "2021-05-31 09:18:57" to "31-May-2021 09:18:57"
pub fn stamp(t: &str) -> String {
    chrono::NaiveDateTime::parse_from_str(t, "%Y-%m-%d %H:%M:%S")
        .map(|d| d.format("%d-%b-%Y %H:%M:%S").to_string())
        .unwrap_or_else(|_| t.to_string())
}

pub fn map_order(o: &Value) -> Value {
    let mut status = s(o, "status").to_lowercase();
    if status == "amo req received" {
        status = "after market order req received".into();
    } else if status == "modify amo req received" {
        status = "modify after market order req received".into();
    } else if status == "update" {
        status = "open".into();
    }
    let when = [s(o, "exchange_update_timestamp"), s(o, "order_timestamp")]
        .into_iter()
        .find(|x| !x.is_empty())
        .unwrap_or_default();
    json!({
        "orderid": s(o, "order_id"), "uniqueorderid": s(o, "order_id"),
        "exchange": s(o, "exchange"), "tradingsymbol": s(o, "tradingsymbol"), "symboltoken": s(o, "instrument_token"),
        "transactiontype": s(o, "transaction_type"), "ordertype": type_from(&s(o, "order_type")),
        "producttype": product_from(&s(o, "product")), "duration": s(o, "validity"),
        "variety": s(o, "variety").to_uppercase(),
        "quantity": s(o, "quantity"), "filledshares": s(o, "filled_quantity"),
        "unfilledshares": s(o, "pending_quantity"), "cancelsize": s(o, "cancelled_quantity"),
        "price": num(o, "price").unwrap_or(0.0), "triggerprice": num(o, "trigger_price").unwrap_or(0.0),
        "averageprice": num(o, "average_price").unwrap_or(0.0),
        "disclosedquantity": s(o, "disclosed_quantity"), "ordertag": s(o, "tag"),
        "parentorderid": s(o, "parent_order_id"),
        "status": status, "orderstatus": status,
        "text": s(o, "status_message"),
        "updatetime": stamp(&when), "exchtime": stamp(&s(o, "exchange_timestamp")),
    })
}

pub fn map_trade(t: &Value) -> Value {
    let qty = num(t, "quantity")
        .or_else(|| num(t, "filled"))
        .unwrap_or(0.0);
    let price = num(t, "average_price").unwrap_or(0.0);
    let when = s(t, "fill_timestamp");
    json!({
        "filltime": when.rsplit(' ').next().unwrap_or(""),
        "tradingsymbol": s(t, "tradingsymbol"), "exchange": s(t, "exchange"),
        "transactiontype": s(t, "transaction_type"), "producttype": product_from(&s(t, "product")),
        "fillsize": qty.to_string(), "fillprice": price.to_string(), "tradevalue": format!("{:.2}", qty * price),
        "orderid": s(t, "order_id"), "fillid": s(t, "trade_id"),
    })
}

/// One row of Kite's "net" positions. `mult` is the money multiplier (not 1 for commodities).
pub fn map_position(p: &Value) -> Value {
    let f = |k: &str| num(p, k).unwrap_or(0.0);
    let net = f("quantity");
    let overnight = f("overnight_quantity");
    let average = f("average_price");
    let mult = if f("multiplier") > 0.0 {
        f("multiplier")
    } else {
        1.0
    };
    json!({
        "exchange": s(p, "exchange"), "tradingsymbol": s(p, "tradingsymbol"), "symboltoken": s(p, "instrument_token"),
        "producttype": product_from(&s(p, "product")),
        "netqty": net, "buyqty": f("day_buy_quantity"), "sellqty": f("day_sell_quantity"),
        "cfbuyqty": overnight.max(0.0), "cfsellqty": (-overnight).max(0.0),
        "buyavgprice": if net > 0.0 && average > 0.0 { average } else { f("buy_price") },
        "sellavgprice": if net < 0.0 && average > 0.0 { average } else { f("sell_price") },
        "totalbuyvalue": f("buy_value"), "totalsellvalue": f("sell_value"),
        "ltp": f("last_price"), "_mult": mult,
    })
}

/// One order as Zerodha's margin calculator takes it.
pub fn margin_order(body: &Value) -> Value {
    json!({
        "exchange": s(body, "exchange"), "tradingsymbol": s(body, "tradingsymbol"),
        "transaction_type": s(body, "transactiontype"), "variety": "regular",
        "product": product_to(&s(body, "producttype")), "order_type": type_to(&s(body, "ordertype")),
        "quantity": num(body, "quantity").unwrap_or(0.0) as u64,
        "price": num(body, "price").unwrap_or(0.0), "trigger_price": num(body, "triggerprice").unwrap_or(0.0),
    })
}

pub fn map_funds(d: &Value) -> Value {
    let e = &d["equity"];
    let u = &e["utilised"];
    let f = |v: &Value, k: &str| num(v, k).unwrap_or(0.0);
    json!({
        "availablecash": f(e, "net"), "net": f(e, "net"), "utiliseddebits": f(u, "debits"),
        "m2mrealized": f(u, "m2m_realised"), "m2munrealized": f(u, "m2m_unrealised"),
        "utilisedspan": f(u, "span"), "utilisedexposure": f(u, "exposure"),
        "utilisedoptionpremium": f(u, "option_premium"), "utilisedpayout": f(u, "payout"),
        "collateral": f(&e["available"], "collateral"), "availableintradaypayin": f(&e["available"], "intraday_payin"),
        "commodity": d["commodity"].clone(), "equity": e.clone(),
    })
}

pub fn map_holdings(d: &Value) -> Value {
    let (mut value, mut invested) = (0.0, 0.0);
    let rows: Vec<Value> = d
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|h| {
            let f = |k: &str| num(h, k).unwrap_or(0.0);
            let qty = f("quantity") + f("t1_quantity");
            let (avg, ltp) = (f("average_price"), f("last_price"));
            value += qty * ltp;
            invested += qty * avg;
            json!({
                "tradingsymbol": s(h, "tradingsymbol"), "exchange": s(h, "exchange"), "isin": s(h, "isin"),
                "quantity": qty, "averageprice": avg, "ltp": ltp, "close": f("close_price"),
                "profitandloss": f("pnl"),
                "pnlpercentage": if avg > 0.0 { (ltp - avg) / avg * 100.0 } else { 0.0 },
            })
        })
        .collect();
    let pnl = value - invested;
    json!({"holdings": rows, "totalholding": {
        "totalholdingvalue": value, "totalinvvalue": invested, "totalprofitandloss": pnl,
        "totalpnlpercentage": if invested > 0.0 { pnl / invested * 100.0 } else { 0.0 },
    }})
}

/// A Kite GTT trigger as an Angel style rule. In a two leg rule the upper trigger is the target of a SELL and the
/// stop loss of a BUY.
pub fn map_gtt(g: &Value) -> Value {
    let c = &g["condition"];
    let orders = g["orders"].as_array().cloned().unwrap_or_default();
    let triggers = c["trigger_values"].as_array().cloned().unwrap_or_default();
    let two = s(g, "type") == "two-leg" && orders.len() == 2 && triggers.len() == 2;
    let side = orders
        .first()
        .map(|o| s(o, "transaction_type"))
        .unwrap_or_default();
    let (main, stop) = match (two, side.as_str()) {
        (true, "SELL") => (1, Some(0)),
        (true, _) => (0, Some(1)),
        _ => (0, None),
    };
    let order = orders.get(main).cloned().unwrap_or_default();
    let status = match s(g, "status").as_str() {
        "active" => "ACTIVE".to_string(),
        other => other.to_uppercase(),
    };
    let mut r = json!({
        "id": s(g, "id"), "status": status,
        "exchange": s(c, "exchange"), "tradingsymbol": s(c, "tradingsymbol"), "symboltoken": s(c, "instrument_token"),
        "transactiontype": side, "producttype": product_from(&s(&order, "product")),
        "qty": s(&order, "quantity"), "price": s(&order, "price"),
        "triggerprice": triggers.get(main).cloned().unwrap_or_default(),
        "gttType": if two { "OCO" } else { "SINGLE" },
    });
    if let Some(i) = stop {
        r["stoplossprice"] = json!(s(&orders[i], "price"));
        r["stoplosstriggerprice"] = triggers[i].clone();
    }
    r
}

/// The form Kite wants for a new or changed GTT, from a rule in the app's shape.
pub fn gtt_form(rule: &Value, last_price: f64) -> Vec<(String, String)> {
    let f = |k: &str| num(rule, k).unwrap_or(0.0);
    let side = s(rule, "transactiontype");
    let order = |price: f64| {
        json!({
            "exchange": s(rule, "exchange"), "tradingsymbol": s(rule, "tradingsymbol"), "transaction_type": side,
            "quantity": f("qty") as u64, "order_type": "LIMIT", "product": product_to(&s(rule, "producttype")),
            "price": price,
        })
    };
    let two = s(rule, "gttType").eq_ignore_ascii_case("OCO");
    let (triggers, orders) = if two {
        let target = (f("triggerprice"), f("price"));
        let stop = (f("stoplosstriggerprice"), f("stoplossprice"));
        // trigger_values go lowest first, and the orders follow the same order
        let (low, high) = if target.0 < stop.0 {
            (target, stop)
        } else {
            (stop, target)
        };
        (json!([low.0, high.0]), json!([order(low.1), order(high.1)]))
    } else {
        (json!([f("triggerprice")]), json!([order(f("price"))]))
    };
    let condition = json!({
        "exchange": s(rule, "exchange"), "tradingsymbol": s(rule, "tradingsymbol"),
        "trigger_values": triggers, "last_price": last_price,
    });
    vec![
        ("type".into(), if two { "two-leg" } else { "single" }.into()),
        ("condition".into(), condition.to_string()),
        ("orders".into(), orders.to_string()),
    ]
}

/// The variety in the order's address. Anything unknown is refused rather than put into a URL.
fn variety_of(v: &str) -> Result<&'static str, AppError> {
    Ok(match v.trim().to_lowercase().as_str() {
        "" | "regular" | "normal" | "stoploss" => "regular",
        "amo" => "amo",
        "co" => "co",
        "iceberg" => "iceberg",
        "auction" => "auction",
        _ => return Err(AppError::input("The order type of this order is not recognised. Refresh the Orders page and try again.")),
    })
}

fn order_id_ok(id: &str) -> Result<(), AppError> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::input("Pick the order first."));
    }
    Ok(())
}

/// Kite's tag: letters and digits, at most 20.
fn tag_of(t: &str) -> String {
    t.chars()
        .filter(char::is_ascii_alphanumeric)
        .take(20)
        .collect()
}

/// The form for POST /orders/:variety from an order already checked by `build_place`.
pub fn place_form(body: &Value) -> Vec<(String, String)> {
    let ordertype = s(body, "ordertype");
    let mut f: Vec<(String, String)> = vec![
        ("tradingsymbol".into(), s(body, "tradingsymbol")),
        ("exchange".into(), s(body, "exchange")),
        ("transaction_type".into(), s(body, "transactiontype")),
        ("order_type".into(), type_to(&ordertype).into()),
        ("quantity".into(), s(body, "quantity")),
        ("product".into(), product_to(&s(body, "producttype")).into()),
        ("validity".into(), s(body, "duration")),
    ];
    if ordertype == "LIMIT" || ordertype == "STOPLOSS_LIMIT" {
        f.push(("price".into(), s(body, "price")));
    }
    if ordertype.starts_with("STOPLOSS") {
        f.push(("trigger_price".into(), s(body, "triggerprice")));
    }
    // market orders over the API need price protection; -1 lets Zerodha choose it
    if ordertype == "MARKET" || ordertype == "STOPLOSS_MARKET" {
        f.push(("market_protection".into(), "-1".into()));
    }
    let tag = tag_of(&s(body, "ordertag"));
    if !tag.is_empty() {
        f.push(("tag".into(), tag));
    }
    let shown = s(body, "disclosedquantity");
    if !shown.is_empty() {
        f.push(("disclosed_quantity".into(), shown));
    }
    f
}

// ------------------------------------------------------------------ the calls the Kite page may make

/// Every other Kite endpoint, open to the page. `*` stands for one id.
const ALLOWED: &[(&str, &str)] = &[
    ("GET", "/user/profile"),
    ("GET", "/user/margins"),
    ("GET", "/user/margins/*"),
    ("GET", "/orders"),
    ("GET", "/orders/*"),
    ("GET", "/orders/*/trades"),
    ("GET", "/trades"),
    ("POST", "/orders/*"),
    ("PUT", "/orders/*/*"),
    ("DELETE", "/orders/*/*"),
    ("GET", "/portfolio/holdings"),
    ("GET", "/portfolio/positions"),
    ("GET", "/portfolio/holdings/auctions"),
    ("POST", "/portfolio/holdings/authorise"),
    ("GET", "/gtt/triggers"),
    ("GET", "/gtt/triggers/*"),
    ("GET", "/alerts"),
    ("GET", "/alerts/*"),
    ("GET", "/alerts/*/history"),
    ("POST", "/alerts"),
    ("PUT", "/alerts/*"),
    ("DELETE", "/alerts"),
    ("GET", "/quote"),
    ("GET", "/quote/ohlc"),
    ("GET", "/quote/ltp"),
    ("GET", "/instruments/historical/*/*"),
    ("POST", "/margins/orders"),
    ("POST", "/margins/basket"),
    ("POST", "/charges/orders"),
    ("GET", "/mf/orders"),
    ("GET", "/mf/orders/*"),
    ("GET", "/mf/sips"),
    ("GET", "/mf/holdings"),
    ("GET", "/mf/instruments"),
];

pub fn allowed(method: &str, path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect();
    let clean = |p: &str| {
        !p.is_empty()
            && p != "."
            && p != ".."
            && p.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    ALLOWED.iter().any(|(m, pattern)| {
        let want: Vec<&str> = pattern.split('/').collect();
        *m == method
            && want.len() == parts.len()
            && want
                .iter()
                .zip(&parts)
                .all(|(w, p)| if *w == "*" { clean(p) } else { w == p })
    })
}

// ------------------------------------------------------------------ the client

#[derive(serde::Serialize, serde::Deserialize)]
struct Saved {
    api_key: String,
    client: String,
    access_token: String,
    /// seconds since 1970; Kite ends every token at 6 AM India time
    expires: i64,
}

/// The next 6 AM in India after `now`.
pub fn expires_at(now: chrono::DateTime<chrono::Utc>) -> i64 {
    let ist = chrono::FixedOffset::east_opt(19800).expect("a valid offset");
    let local = now.with_timezone(&ist);
    let six = local
        .date_naive()
        .and_hms_opt(6, 0, 0)
        .expect("a valid time");
    let six = if local.naive_local() < six {
        six
    } else {
        six + chrono::Duration::days(1)
    };
    six.and_local_timezone(ist).unwrap().timestamp()
}

pub enum Body<'a> {
    None,
    Form(&'a [(String, String)]),
    Json(&'a Value),
}

impl Angel {
    /// One raw call to Kite. Gives back the `data` of a successful reply, or the whole text when it is not JSON
    /// (the instrument lists are CSV).
    async fn kite_send(
        &self,
        method: Method,
        path: &str,
        query: &[(String, String)],
        body: Body<'_>,
        token: Option<(&str, &str)>,
    ) -> Result<Value, AppError> {
        // only calls that change something need the registered static IP
        let writes = method != Method::GET
            && ["/orders", "/gtt", "/portfolio/positions", "/alerts"]
                .iter()
                .any(|p| path.starts_with(p));
        let proxy = self.proxy.as_ref().filter(|p| p.all || writes);
        let client = match proxy {
            Some(p) => p.client.as_ref().map_err(|m| {
                AppError::new(
                    500,
                    "PROXY_SETUP",
                    "The proxy settings are wrong",
                    m.clone(),
                    "Nothing was sent. Fix the proxy of this account.",
                )
            })?,
            None => self.client(),
        };
        let mut rb = client
            .request(method, format!("{}{path}", self.base))
            .header("X-Kite-Version", "3");
        if let Some((key, access)) = token {
            rb = rb.header("Authorization", format!("token {key}:{access}"));
        }
        if !query.is_empty() {
            rb = rb.query(query);
        }
        rb = match body {
            Body::None => rb,
            Body::Form(f) => rb.form(f),
            Body::Json(v) => rb.json(v),
        };
        let resp = rb.send().await.map_err(|e| {
            if proxy.is_some() && e.is_connect() {
                AppError::new(503, "PROXY", "Not sent: the proxy failed", proxy::why(&e), "The order did not leave this computer. Use the Kite app if you need to act now.")
            } else {
                words(AppError::network(&e))
            }
        })?;
        let http = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| words(AppError::network(&e)))?;
        match serde_json::from_str::<Value>(&text) {
            Ok(v) if v["status"] == "success" => Ok(v["data"].clone()),
            Ok(v) if v["status"] == "error" => {
                Err(kite_error(http, &s(&v, "error_type"), &s(&v, "message")))
            }
            _ if (200..300).contains(&http) && !text.starts_with('{') && !text.starts_with('<') => {
                Ok(Value::String(text))
            }
            _ => Err(words(AppError::http_failure(http, &text))),
        }
    }

    async fn kite_token(&self) -> Result<(String, String), AppError> {
        let session = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        let key = self.api_key().await.ok_or_else(AppError::not_logged_in)?;
        Ok((key, session.jwt))
    }

    /// A logged in call. A token Kite no longer accepts logs this account out, since only the person can renew it.
    pub async fn kite(
        &self,
        method: Method,
        path: &str,
        query: &[(String, String)],
        body: Body<'_>,
    ) -> Result<Value, AppError> {
        let (key, access) = self.kite_token().await?;
        let got = self
            .kite_send(method, path, query, body, Some((&key, &access)))
            .await;
        if got.as_ref().is_err_and(|e| e.code == "SESSION_OVER") {
            self.kite_forget().await;
        }
        got
    }

    async fn kite_get(&self, path: &str) -> Result<Value, AppError> {
        self.kite(Method::GET, path, &[], Body::None).await
    }

    fn kite_file(&self) -> PathBuf {
        PathBuf::from("data").join(format!("kite_session_{}.json", self.account))
    }

    async fn kite_forget(&self) {
        let had = self.session.write().await.take().is_some();
        let _ = std::fs::remove_file(self.kite_file());
        let _ = self.token_tx.send(None);
        if had {
            self.emit("session", json!({"loggedIn": false}));
        }
    }

    /// Keeps what was typed until Zerodha sends the person back with a request token.
    pub async fn kite_prepare(&self, creds: Creds) -> Result<(), AppError> {
        if creds.api_key.trim().is_empty() {
            return Err(AppError::input(
                "The API key is empty. Paste the key of your Kite Connect app.",
            ));
        }
        if creds.api_secret.trim().is_empty() {
            return Err(AppError::input(
                "The API secret is empty. Paste the secret of your Kite Connect app.",
            ));
        }
        *self.creds.write().await = Some(creds);
        Ok(())
    }

    /// Trades the request token for the day's access token.
    pub async fn kite_finish(&self, request_token: &str) -> Result<(), AppError> {
        let creds = self.creds.read().await.clone().ok_or_else(|| {
            AppError::input(
                "Press Log in first, so Executor knows which API key this login is for.",
            )
        })?;
        let request_token = request_token.trim();
        if request_token.is_empty() || !request_token.chars().all(|c| c.is_ascii_alphanumeric()) {
            return Err(AppError::input(
                "That request token is not valid. Log in again.",
            ));
        }
        let form = vec![
            ("api_key".to_string(), creds.api_key.clone()),
            ("request_token".to_string(), request_token.to_string()),
            (
                "checksum".to_string(),
                sha256_hex(&format!(
                    "{}{}{}",
                    creds.api_key, request_token, creds.api_secret
                )),
            ),
        ];
        self.gates.login.wait().await;
        let d = self
            .kite_send(Method::POST, "/session/token", &[], Body::Form(&form), None)
            .await?;
        let access = s(&d, "access_token");
        let user = s(&d, "user_id").to_uppercase();
        if access.is_empty() {
            return Err(AppError::new(
                502,
                "NO_TOKEN",
                "Zerodha did not return a login token",
                "The login looked successful but no token came back.",
                "Try again.",
            ));
        }
        if !creds.client.is_empty() && creds.client.to_uppercase() != user {
            return Err(AppError::input(format!(
                "You signed in to Zerodha as {user}, but this account is {}. Log out on kite.zerodha.com and try again.",
                creds.client
            )));
        }
        let saved = Saved {
            api_key: creds.api_key.clone(),
            client: user.clone(),
            access_token: access.clone(),
            expires: expires_at(chrono::Utc::now()),
        };
        let _ = std::fs::create_dir_all("data");
        if let Ok(text) = serde_json::to_string(&saved) {
            let _ = std::fs::write(self.kite_file(), text);
        }
        self.set_session(Session {
            jwt: access,
            refresh: String::new(),
            feed: String::new(),
            client: user.clone(),
            since: chrono::Local::now(),
        })
        .await;
        self.emit("session", json!({"loggedIn": true, "client": user}));
        Ok(())
    }

    /// After a restart: today's token is used again, if Zerodha still accepts it.
    pub async fn kite_restore(&self, creds: Creds) {
        let key = creds.api_key.clone();
        let want = creds.client.to_uppercase();
        if self.kite_prepare(creds).await.is_err() {
            return;
        }
        let Ok(text) = std::fs::read_to_string(self.kite_file()) else {
            return;
        };
        let Ok(saved) = serde_json::from_str::<Saved>(&text) else {
            return;
        };
        if saved.api_key != key
            || (!want.is_empty() && saved.client != want)
            || saved.expires <= chrono::Utc::now().timestamp()
        {
            let _ = std::fs::remove_file(self.kite_file());
            return;
        }
        if self
            .kite_send(
                Method::GET,
                "/user/profile",
                &[],
                Body::None,
                Some((&key, &saved.access_token)),
            )
            .await
            .is_ok()
        {
            self.set_session(Session {
                jwt: saved.access_token,
                refresh: String::new(),
                feed: String::new(),
                client: saved.client,
                since: chrono::Local::now(),
            })
            .await;
            self.emit(
                "log",
                json!({"level":"ok","text":"Using today's Zerodha login from before the restart."}),
            );
        }
    }

    pub async fn kite_logout(&self) -> Result<(), AppError> {
        if let Ok((key, access)) = self.kite_token().await {
            let q = vec![
                ("api_key".to_string(), key.clone()),
                ("access_token".to_string(), access.clone()),
            ];
            let _ = self
                .kite_send(
                    Method::DELETE,
                    "/session/token",
                    &q,
                    Body::None,
                    Some((&key, &access)),
                )
                .await;
        }
        self.kite_forget().await;
        self.emit("session", json!({"loggedIn": false}));
        Ok(())
    }

    pub async fn kite_profile(&self) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        self.kite_get("/user/profile").await
    }

    pub async fn kite_funds(&self) -> Result<Value, AppError> {
        self.gates.rms.wait().await;
        Ok(map_funds(&self.kite_get("/user/margins").await?))
    }

    pub async fn kite_orders(&self) -> Result<Value, AppError> {
        self.gates.book.wait().await;
        let d = self.kite_get("/orders").await?;
        Ok(Value::Array(
            d.as_array()
                .map(|a| a.iter().map(map_order).collect())
                .unwrap_or_default(),
        ))
    }

    pub async fn kite_trades(&self) -> Result<Value, AppError> {
        self.gates.trades.wait().await;
        let d = self.kite_get("/trades").await?;
        Ok(Value::Array(
            d.as_array()
                .map(|a| a.iter().map(map_trade).collect())
                .unwrap_or_default(),
        ))
    }

    pub async fn kite_positions(&self) -> Result<Value, AppError> {
        self.gates.positions.wait().await;
        let d = self.kite_get("/portfolio/positions").await?;
        Ok(Value::Array(
            d["net"]
                .as_array()
                .map(|a| a.iter().map(map_position).collect())
                .unwrap_or_default(),
        ))
    }

    pub async fn kite_holdings(&self) -> Result<Value, AppError> {
        self.gates.holdings.wait().await;
        Ok(map_holdings(&self.kite_get("/portfolio/holdings").await?))
    }

    pub async fn kite_order_history(&self, id: &str) -> Result<Value, AppError> {
        order_id_ok(id)?;
        self.kite_get(&format!("/orders/{id}")).await
    }

    pub async fn kite_ltp(&self, exchange: &str, symbol: &str) -> Result<Value, AppError> {
        self.gates.quote.wait().await;
        let name = format!("{exchange}:{symbol}");
        let q = vec![("i".to_string(), name.clone())];
        let d = self.kite(Method::GET, "/quote/ltp", &q, Body::None).await?;
        Ok(json!({"ltp": num(&d[name.as_str()], "last_price").unwrap_or(0.0)}))
    }

    /// Margin for several orders together, counting the hedge between them and the positions already open.
    pub async fn kite_basket_margin(&self, orders: &Value) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        let q = vec![("consider_positions".to_string(), "true".to_string())];
        self.kite(Method::POST, "/margins/basket", &q, Body::Json(orders))
            .await
    }

    /// Margin and charges for one order in the app's shape (from `build_place`).
    pub async fn kite_margin(&self, body: &Value) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        let order = json!([margin_order(body)]);
        let d = self
            .kite(Method::POST, "/margins/orders", &[], Body::Json(&order))
            .await?;
        let mut first = d[0].clone();
        first["totalMarginRequired"] = json!(num(&first, "total").unwrap_or(0.0));
        Ok(first)
    }

    /// Places an order already checked by `build_place`. `after_market` sends it as an AMO.
    pub async fn kite_place(&self, body: &Value, after_market: bool) -> Result<Value, AppError> {
        let form = place_form(body);
        let variety = if after_market { "amo" } else { "regular" };
        self.spend(crate::angel::is_protective(body)).await?;
        if crate::angel::is_protective(body) {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
        let t0 = std::time::Instant::now();
        let d = self
            .kite(
                Method::POST,
                &format!("/orders/{variety}"),
                &[],
                Body::Form(&form),
            )
            .await?;
        Ok(json!({"orderid": s(&d, "order_id"), "_ms": t0.elapsed().as_millis() as u64}))
    }

    pub async fn kite_modify(&self, body: &Value, protective: bool) -> Result<Value, AppError> {
        let id = s(body, "orderid");
        order_id_ok(&id)?;
        let variety = variety_of(&s(body, "variety"))?;
        let ordertype = s(body, "ordertype");
        let mut form: Vec<(String, String)> = vec![];
        if variety == "co" {
            form.push(("trigger_price".into(), s(body, "triggerprice")));
            form.push(("price".into(), s(body, "price")));
        } else {
            form.push(("order_type".into(), type_to(&ordertype).into()));
            form.push(("quantity".into(), s(body, "quantity")));
            form.push(("validity".into(), s(body, "duration")));
            if ordertype == "LIMIT" || ordertype == "STOPLOSS_LIMIT" {
                form.push(("price".into(), s(body, "price")));
            }
            if ordertype.starts_with("STOPLOSS") {
                form.push(("trigger_price".into(), s(body, "triggerprice")));
            }
            if ordertype == "MARKET" || ordertype == "STOPLOSS_MARKET" {
                form.push(("market_protection".into(), "-1".into()));
            }
        }
        self.spend(protective).await?;
        if protective {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
        let d = self
            .kite(
                Method::PUT,
                &format!("/orders/{variety}/{id}"),
                &[],
                Body::Form(&form),
            )
            .await?;
        Ok(json!({"orderid": s(&d, "order_id")}))
    }

    pub async fn kite_cancel(&self, variety: &str, id: &str) -> Result<Value, AppError> {
        order_id_ok(id)?;
        let variety = variety_of(variety)?;
        let mut q = vec![];
        if variety == "co" {
            // the second leg of a cover order is cancelled through its parent
            let history = self.kite_order_history(id).await?;
            if let Some(parent) = history
                .as_array()
                .and_then(|a| a.last())
                .map(|o| s(o, "parent_order_id"))
                .filter(|p| !p.is_empty())
            {
                q.push(("parent_order_id".to_string(), parent));
            }
        }
        self.spend(true).await?;
        self.gates.orders.wait_first().await;
        let d = self
            .kite(
                Method::DELETE,
                &format!("/orders/{variety}/{id}"),
                &q,
                Body::None,
            )
            .await?;
        Ok(json!({"orderid": s(&d, "order_id")}))
    }

    pub async fn kite_gtt_rules(&self) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        let d = self.kite_get("/gtt/triggers").await?;
        let rules = d.as_array().cloned().unwrap_or_default();
        Ok(Value::Array(
            rules
                .iter()
                .filter(|g| matches!(s(g, "status").as_str(), "active" | "disabled"))
                .map(map_gtt)
                .collect(),
        ))
    }

    pub async fn kite_gtt_details(&self, id: &str) -> Result<Value, AppError> {
        order_id_ok(id)?;
        self.gates.profile.wait().await;
        Ok(map_gtt(
            &self.kite_get(&format!("/gtt/triggers/{id}")).await?,
        ))
    }

    /// `what` is Angel One's name for the action: createRule, modifyRule or cancelRule.
    pub async fn kite_gtt_write(&self, what: &str, mut rule: Value) -> Result<Value, AppError> {
        let id = s(&rule, "id");
        self.gates.orders.wait().await;
        let d = if what == "cancelRule" {
            order_id_ok(&id)?;
            self.kite(
                Method::DELETE,
                &format!("/gtt/triggers/{id}"),
                &[],
                Body::None,
            )
            .await?
        } else {
            if what == "modifyRule" {
                // a change does not repeat the symbol, side or product, so they are read from the rule as it is
                let old = self.kite_gtt_details(&id).await?;
                for k in ["tradingsymbol", "transactiontype", "producttype"] {
                    rule[k] = old[k].clone();
                }
            }
            let ltp = num(
                &self
                    .kite_ltp(&s(&rule, "exchange"), &s(&rule, "tradingsymbol"))
                    .await?,
                "ltp",
            )
            .unwrap_or(0.0);
            if ltp <= 0.0 {
                return Err(AppError::input("The price now could not be read, and Zerodha needs it to set a GTT. Try again."));
            }
            let form = gtt_form(&rule, ltp);
            if what == "modifyRule" {
                order_id_ok(&id)?;
                self.kite(
                    Method::PUT,
                    &format!("/gtt/triggers/{id}"),
                    &[],
                    Body::Form(&form),
                )
                .await?
            } else {
                self.kite(Method::POST, "/gtt/triggers", &[], Body::Form(&form))
                    .await?
            }
        };
        Ok(json!({"id": s(&d, "trigger_id")}))
    }

    /// Kite converts the part carried from earlier days and the part taken today separately.
    pub async fn kite_convert(&self, body: &Value) -> Result<Value, AppError> {
        let positions = self.kite_positions().await?;
        let p = positions
            .as_array()
            .and_then(|l| {
                l.iter().find(|p| {
                    s(p, "exchange") == s(body, "exchange")
                        && s(p, "tradingsymbol") == s(body, "tradingsymbol")
                        && s(p, "producttype") == s(body, "oldproducttype")
                })
            })
            .ok_or_else(|| {
                AppError::input("That position is not open any more. Refresh and try again.")
            })?;
        let long = s(body, "transactiontype") == "BUY";
        let qty = num(body, "quantity").unwrap_or(0.0);
        let carried = num(p, if long { "cfbuyqty" } else { "cfsellqty" })
            .unwrap_or(0.0)
            .min(qty);
        let mut moved = 0.0;
        for (kind, part) in [("overnight", carried), ("day", qty - carried)] {
            if part <= 0.0 {
                continue;
            }
            let form: Vec<(String, String)> = [
                ("tradingsymbol", s(body, "tradingsymbol")),
                ("exchange", s(body, "exchange")),
                ("transaction_type", s(body, "transactiontype")),
                ("position_type", kind.to_string()),
                ("quantity", (part as u64).to_string()),
                (
                    "old_product",
                    product_to(&s(body, "oldproducttype")).to_string(),
                ),
                (
                    "new_product",
                    product_to(&s(body, "newproducttype")).to_string(),
                ),
            ]
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect();
            self.gates.orders.wait().await;
            if let Err(mut e) = self
                .kite(Method::PUT, "/portfolio/positions", &[], Body::Form(&form))
                .await
            {
                if moved > 0.0 {
                    e.message = format!(
                        "{moved} units were converted, the rest were not. {}",
                        e.message
                    );
                }
                return Err(e);
            }
            moved += part;
        }
        Ok(Value::Bool(true))
    }

    /// The day's full instrument list, as CSV text.
    pub async fn kite_instrument_csv(&self) -> Result<String, AppError> {
        match self.kite_get("/instruments").await? {
            Value::String(csv) => Ok(csv),
            _ => Err(words(AppError::http_failure(
                200,
                "the instrument list was not CSV",
            ))),
        }
    }

    /// Any other documented call, for the Kite page.
    pub async fn kite_call(
        &self,
        method: &str,
        path: &str,
        query: &[(String, String)],
        form: &[(String, String)],
        json: Option<&Value>,
    ) -> Result<Value, AppError> {
        let method_name = method.to_uppercase();
        if !allowed(&method_name, path) {
            return Err(AppError::input(
                "That Kite request is not one Executor makes.",
            ));
        }
        let method = Method::from_bytes(method_name.as_bytes())
            .map_err(|_| AppError::input("Unknown request."))?;
        if path.starts_with("/quote") {
            self.gates.quote.wait().await;
        } else if path.starts_with("/orders") && method != Method::GET {
            self.spend(method != Method::POST).await?;
            self.gates.orders.wait().await;
        } else {
            self.gates.rms.wait().await;
        }
        let body = match json {
            Some(v) => Body::Json(v),
            None if form.is_empty() => Body::None,
            None => Body::Form(form),
        };
        self.kite(method, path, query, body).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_checksum_is_sha256_in_hex() {
        assert_eq!(
            sha256_hex("abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn a_kite_order_reads_like_an_angel_one() {
        let o = map_order(
            &json!({"order_id":"151220000000000","status":"TRIGGER PENDING","order_type":"SL","product":"MIS",
            "variety":"regular","quantity":75,"filled_quantity":0,"trigger_price":90,"price":88,"instrument_token":12,
            "transaction_type":"SELL","order_timestamp":"2021-05-31 09:18:57"}),
        );
        assert_eq!(o["ordertype"], "STOPLOSS_LIMIT");
        assert_eq!(o["producttype"], "INTRADAY");
        assert_eq!(o["orderstatus"], "trigger pending");
        assert_eq!(o["variety"], "REGULAR");
        assert_eq!(o["updatetime"], "31-May-2021 09:18:57");
        assert_eq!(o["symboltoken"], "12");
    }

    #[test]
    fn a_position_keeps_the_commodity_multiplier_and_carried_quantity() {
        let p = map_position(
            &json!({"product":"NRML","quantity":-3,"overnight_quantity":-2,"multiplier":1000,"average_price":10,
            "buy_value":0,"sell_value":30000,"day_sell_quantity":1,"last_price":9}),
        );
        assert_eq!(p["netqty"], -3.0);
        assert_eq!(p["cfsellqty"], 2.0);
        assert_eq!(p["sellavgprice"], 10.0);
        assert_eq!(p["_mult"], 1000.0);
    }

    #[test]
    fn a_market_order_carries_price_protection_and_no_price() {
        let body = build_place(&json!({"exchange":"NSE","symboltoken":"1","tradingsymbol":"SBIN","transactiontype":"BUY",
            "ordertype":"MARKET","producttype":"DELIVERY","duration":"DAY","quantity":1,"ordertag":"my tag!"}))
        .unwrap();
        let form: std::collections::HashMap<_, _> = place_form(&body).into_iter().collect();
        assert_eq!(form["product"], "CNC");
        assert_eq!(form["market_protection"], "-1");
        assert_eq!(form["tag"], "mytag");
        assert!(!form.contains_key("price"));
    }

    #[test]
    fn a_two_leg_gtt_goes_out_lowest_trigger_first_and_reads_back() {
        let rule = json!({"exchange":"NSE","tradingsymbol":"INFY","transactiontype":"SELL","producttype":"DELIVERY","qty":1,
            "gttType":"OCO","price":798.5,"triggerprice":798,"stoplossprice":700,"stoplosstriggerprice":702});
        let form: std::collections::HashMap<_, _> = gtt_form(&rule, 742.0).into_iter().collect();
        assert_eq!(form["type"], "two-leg");
        let c: Value = serde_json::from_str(&form["condition"]).unwrap();
        assert_eq!(c["trigger_values"], json!([702.0, 798.0]));
        let orders: Value = serde_json::from_str(&form["orders"]).unwrap();
        assert_eq!(orders[0]["price"], 700.0);
        let back = map_gtt(
            &json!({"id":7,"type":"two-leg","status":"active","condition":c,"orders":orders}),
        );
        assert_eq!(back["triggerprice"], 798.0);
        assert_eq!(back["stoplosstriggerprice"], 702.0);
        assert_eq!(back["status"], "ACTIVE");
    }

    #[test]
    fn only_documented_calls_are_passed_on() {
        assert!(allowed("GET", "/orders/151220000000000/trades"));
        assert!(allowed("POST", "/orders/iceberg"));
        assert!(!allowed("DELETE", "/session/token"));
        assert!(!allowed("GET", "/orders/../user"));
        assert!(!allowed("POST", "/gtt/triggers"));
    }

    #[test]
    fn a_token_ends_at_six_in_the_morning_india_time() {
        let at = |t: &str| {
            chrono::DateTime::parse_from_rfc3339(t)
                .unwrap()
                .with_timezone(&chrono::Utc)
        };
        assert_eq!(
            expires_at(at("2026-01-05T09:00:00+05:30")),
            at("2026-01-06T06:00:00+05:30").timestamp()
        );
        assert_eq!(
            expires_at(at("2026-01-05T05:00:00+05:30")),
            at("2026-01-05T06:00:00+05:30").timestamp()
        );
    }
}
