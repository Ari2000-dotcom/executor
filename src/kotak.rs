//! Kotak Neo Trade API, spoken by the same per-account client as Angel One.
//! Docs: https://github.com/Kotak-Neo/Kotak-Neo/tree/main/docs
//!
//! As with Zerodha, every reply is turned into the shape Angel One uses, so the rest of the app needs no second copy.
//!
//! Login is two calls (TOTP, then MPIN) with the access token from the Neo app. The second call says which server this
//! account is served by; everything after it goes there. Kotak's API has no GTT and no position conversion.

use super::*;

fn from_env(k: &str, or: &str) -> String {
    let v = std::env::var(k).unwrap_or_default().trim().to_string();
    let v = if v.is_empty() { or.to_string() } else { v };
    v.trim_end_matches('/').to_string()
}
/// Only the two login calls use this; later calls go where the login says.
pub fn login_base() -> String {
    from_env("KOTAK_BASE", "https://mis.kotaksecurities.com")
}
const FEED: &str = "wss://sfeed.kotaksecurities.com/apifeed";

/// "nse_fo" to "NFO" and back.
pub fn exchange_from(seg: &str) -> &str {
    match seg.to_lowercase().as_str() {
        "nse_cm" => "NSE",
        "bse_cm" => "BSE",
        "nse_fo" => "NFO",
        "bse_fo" => "BFO",
        "mcx_fo" => "MCX",
        "cde_fo" => "CDS",
        "nse_com" => "NCO",
        "bse_cd" => "BCD",
        _ => "",
    }
}
pub fn segment(exchange: &str) -> &str {
    match exchange {
        "NSE" => "nse_cm",
        "BSE" => "bse_cm",
        "NFO" => "nse_fo",
        "BFO" => "bse_fo",
        "MCX" => "mcx_fo",
        "CDS" => "cde_fo",
        "NCO" => "nse_com",
        "BCD" => "bse_cd",
        _ => "",
    }
}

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
        "L" | "LMT" => "LIMIT",
        "MKT" => "MARKET",
        "SL" => "STOPLOSS_LIMIT",
        "SL-M" => "STOPLOSS_MARKET",
        other => other,
    }
}
fn type_to(t: &str) -> &str {
    match t {
        "LIMIT" => "L",
        "MARKET" => "MKT",
        "STOPLOSS_LIMIT" => "SL",
        "STOPLOSS_MARKET" => "SL-M",
        other => other,
    }
}
fn side_from(t: &str) -> &str {
    match t {
        "B" => "BUY",
        "S" => "SELL",
        other => other,
    }
}

/// Kotak writes "--" or "NA" where there is nothing to say.
fn said(v: &Value, k: &str) -> String {
    let t = s(v, k);
    if matches!(t.as_str(), "--" | "NA" | "-") {
        String::new()
    } else {
        t
    }
}

/// Rupees per point for one unit, from the four conversion factors Kotak sends.
fn multiplier(v: &Value) -> f64 {
    let f = |k: &str| num(v, k).filter(|x| *x != 0.0).unwrap_or(1.0);
    let m = f("multiplier") * (f("genNum") / f("genDen")) * (f("prcNum") / f("prcDen"));
    if m > 0.0 {
        m
    } else {
        1.0
    }
}

pub fn map_order(o: &Value) -> Value {
    let status = {
        let a = s(o, "ordSt");
        let a = if a.is_empty() { s(o, "stat") } else { a };
        a.to_lowercase()
    };
    let symbol = {
        let a = s(o, "trdSym");
        if a.is_empty() {
            s(o, "sym")
        } else {
            a
        }
    };
    let after_market = s(o, "ordGenTp").eq_ignore_ascii_case("AMO");
    let when = [said(o, "hsUpTm"), said(o, "ordDtTm"), said(o, "exCfmTm")]
        .into_iter()
        .find(|x| !x.is_empty())
        .unwrap_or_default();
    // "2025/01/22 14:28:01" in the book's update stamp, "22-Jan-2025 14:28:01" elsewhere
    let when = chrono::NaiveDateTime::parse_from_str(&when, "%Y/%m/%d %H:%M:%S")
        .map(|d| d.format("%d-%b-%Y %H:%M:%S").to_string())
        .unwrap_or(when);
    json!({
        "orderid": s(o, "nOrdNo"), "uniqueorderid": s(o, "nOrdNo"),
        "exchange": exchange_from(&s(o, "exSeg")), "tradingsymbol": symbol, "symboltoken": s(o, "tok"),
        "transactiontype": side_from(&s(o, "trnsTp")), "ordertype": type_from(&s(o, "prcTp")),
        "producttype": product_from(&s(o, "prod")), "duration": s(o, "vldt"),
        "variety": if after_market { "AMO" } else { "NORMAL" },
        "quantity": s(o, "qty"), "filledshares": s(o, "fldQty"), "unfilledshares": s(o, "unFldSz"), "cancelsize": s(o, "cnlQty"),
        "price": num(o, "prc").unwrap_or(0.0), "triggerprice": num(o, "trgPrc").unwrap_or(0.0),
        "averageprice": num(o, "avgPrc").unwrap_or(0.0),
        "disclosedquantity": s(o, "dscQty"), "ordertag": said(o, "ig"),
        "status": status, "orderstatus": status,
        "text": said(o, "rejRsn"),
        "updatetime": when, "exchtime": said(o, "exCfmTm"),
    })
}

pub fn map_trade(t: &Value) -> Value {
    let qty = num(t, "fldQty").or_else(|| num(t, "qty")).unwrap_or(0.0);
    let price = num(t, "avgPrc").unwrap_or(0.0);
    json!({
        "filltime": s(t, "flTm"), "tradingsymbol": s(t, "trdSym"), "exchange": exchange_from(&s(t, "exSeg")),
        "transactiontype": side_from(&s(t, "trnsTp")), "producttype": product_from(&s(t, "prod")),
        "fillsize": qty.to_string(), "fillprice": price.to_string(), "tradevalue": format!("{:.2}", qty * price * multiplier(t)),
        "orderid": s(t, "nOrdNo"), "fillid": s(t, "flId"),
    })
}

/// Profit here is marked to the day: a quantity carried from earlier days is valued at the previous close, which is
/// what Kotak sends as its carried amount.
pub fn map_position(p: &Value) -> Value {
    let f = |k: &str| num(p, k).unwrap_or(0.0);
    let (cf_buy, cf_sell, day_buy, day_sell) =
        (f("cfBuyQty"), f("cfSellQty"), f("flBuyQty"), f("flSellQty"));
    let bought = f("cfBuyAmt") + f("buyAmt");
    let sold = f("cfSellAmt") + f("sellAmt");
    let mult = multiplier(p);
    let average = |amount: f64, qty: f64| {
        if qty > 0.0 {
            amount / (qty * mult)
        } else {
            0.0
        }
    };
    json!({
        "exchange": exchange_from(&s(p, "exSeg")), "tradingsymbol": s(p, "trdSym"), "symboltoken": s(p, "tok"),
        "producttype": product_from(&s(p, "prod")),
        "netqty": cf_buy + day_buy - cf_sell - day_sell,
        "buyqty": day_buy, "sellqty": day_sell, "cfbuyqty": cf_buy, "cfsellqty": cf_sell,
        "buyavgprice": average(bought, cf_buy + day_buy), "sellavgprice": average(sold, cf_sell + day_sell),
        "totalbuyvalue": bought, "totalsellvalue": sold, "_mult": mult,
    })
}

pub fn map_funds(d: &Value) -> Value {
    let f = |k: &str| num(d, k).unwrap_or(0.0);
    json!({
        "availablecash": f("Net"), "net": f("Net"), "utiliseddebits": f("MarginUsed"),
        "m2mrealized": f("RealizedMtomPrsnt"), "m2munrealized": f("UnrealizedMtomPrsnt"),
        "utilisedspan": f("SpanMarginPrsnt"), "utilisedexposure": f("ExposureMarginPrsnt"),
        "utilisedoptionpremium": f("PremiumPrsnt"), "collateral": f("CollateralValue"),
        "availableintradaypayin": 0.0, "utilisedpayout": 0.0, "all": d.clone(),
    })
}

pub fn map_holdings(rows: &Value) -> Value {
    let (mut value, mut invested) = (0.0, 0.0);
    let out: Vec<Value> = rows
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|h| {
            let f = |k: &str| num(h, k).unwrap_or(0.0);
            let (qty, avg, close) = (f("quantity"), f("averagePrice"), f("closingPrice"));
            value += qty * close;
            invested += qty * avg;
            json!({
                "tradingsymbol": s(h, "displaySymbol"), "exchange": exchange_from(&s(h, "exchangeSegment")),
                "quantity": qty, "averageprice": avg, "ltp": close, "profitandloss": qty * (close - avg),
                "pnlpercentage": if avg > 0.0 { (close - avg) / avg * 100.0 } else { 0.0 },
            })
        })
        .collect();
    let pnl = value - invested;
    json!({"holdings": out, "totalholding": {
        "totalholdingvalue": value, "totalinvvalue": invested, "totalprofitandloss": pnl,
        "totalpnlpercentage": if invested > 0.0 { pnl / invested * 100.0 } else { 0.0 },
    }})
}

/// The order form for a new order, from one already checked by `build_place`.
pub fn place_data(body: &Value, after_market: bool) -> Value {
    let ordertype = s(body, "ordertype");
    let trigger = s(body, "triggerprice");
    let shown = s(body, "disclosedquantity");
    let mut o = json!({
        "am": if after_market { "YES" } else { "NO" },
        "dq": if shown.is_empty() { "0".to_string() } else { shown },
        "es": segment(&s(body, "exchange")), "mp": "0", "pc": product_to(&s(body, "producttype")), "pf": "N",
        "pr": if ordertype == "LIMIT" || ordertype == "STOPLOSS_LIMIT" { s(body, "price") } else { "0".to_string() },
        "pt": type_to(&ordertype), "qt": s(body, "quantity"), "rt": s(body, "duration"),
        "tp": if ordertype.starts_with("STOPLOSS") { trigger } else { "0".to_string() },
        "ts": s(body, "tradingsymbol"), "tt": if s(body, "transactiontype") == "SELL" { "S" } else { "B" },
        "os": "NEOTRADEAPI",
    });
    let tag = s(body, "ordertag");
    if !tag.is_empty() {
        o["ig"] = json!(tag);
    }
    o
}

/// What Kotak's refusal means. `code` is its stCode.
pub fn kotak_error(http: u16, code: &str, message: &str) -> AppError {
    let low = message.to_lowercase();
    if code == "1037" || code == "100008" || low.contains("session ip") {
        let mut e = AppError::new(
            403,
            "KOTAK_IP",
            "Kotak refused the order: wrong IP address",
            "Orders are accepted only from the static IP registered for your Neo API app, in a login made from that same address.",
            "Register this computer's IP in the Neo app (Trade API, Add IP), then log in again here.",
        );
        e.broker = message.to_string();
        return e;
    }
    if http == 401
        || code == "1003"
        || low.contains("invalid session")
        || low.contains("session expired")
        || low.contains("invalid token")
    {
        let mut e = AppError::new(
            401,
            "SESSION_OVER",
            "Kotak Neo login ended",
            "The session is no longer accepted.",
            "Log in again. Orders already placed are not affected.",
        );
        e.broker = message.to_string();
        return e;
    }
    if http == 429 {
        return AppError::new(
            429,
            "RATE_LIMIT",
            "Too many requests too quickly",
            "Kotak refused the request because too many were made.",
            "Wait a few seconds and try again.",
        );
    }
    // 500 is "unexpected error": the order may have been taken before it happened
    if http == 500 || (502..=504).contains(&http) {
        let mut e = AppError::new(
            503,
            "BROKER_DOWN",
            "Kotak Neo is not responding",
            "The request may or may not have gone through.",
            "Check the Orders page before sending it again.",
        );
        e.broker = message.to_string();
        return e;
    }
    let mut e = words(AppError::from_broker("", message), "Kotak Neo");
    e.code = if code.is_empty() {
        "KOTAK".into()
    } else {
        format!("KOTAK{code}")
    };
    e
}

fn plain_id(id: &str) -> Result<(), AppError> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(AppError::input("Pick the order first."));
    }
    Ok(())
}

/// The read only market calls the Kotak page may make: (path prefix, query keys allowed).
const DATA_CALLS: [&str; 4] = [
    "/script-details/1.0/quotes/neosymbol/",
    "/market-data/1.0/historical/details",
    "/market-data/1.0/watchlist/expiries",
    "/market-data/1.0/watchlist/option-chain",
];

pub fn no_gtt() -> AppError {
    AppError::input("Kotak Neo's API has no GTT orders. Set it in the Kotak Neo app.")
}
pub fn no_convert() -> AppError {
    AppError::input("Kotak Neo's API cannot convert a position. Convert it in the Kotak Neo app.")
}

enum Who {
    /// the access token alone: quotes, instrument files, history
    App,
    /// the logged in session
    Session,
}

impl Angel {
    /// One HTTP call. `data` goes as the form field jData, which is how Kotak takes a request.
    async fn kotak_send(
        &self,
        rb: reqwest::RequestBuilder,
        proxied: bool,
    ) -> Result<Value, AppError> {
        let resp = rb.send().await.map_err(|e| {
            if proxied && e.is_connect() {
                AppError::new(503, "PROXY", "Not sent: the proxy failed", proxy::why(&e), "The order did not leave this computer. Use the Kotak Neo app if you need to act now.")
            } else {
                words(AppError::network(&e), "Kotak Neo")
            }
        })?;
        let http = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| words(AppError::network(&e), "Kotak Neo"))?;
        let Ok(v) = serde_json::from_str::<Value>(&text) else {
            if (200..300).contains(&http) && !text.starts_with('<') {
                return Ok(Value::String(text));
            }
            return Err(words(AppError::http_failure(http, &text), "Kotak Neo"));
        };
        let stat = s(&v, "stat");
        let status = s(&v, "status");
        if stat.eq_ignore_ascii_case("Not_Ok") || status.eq_ignore_ascii_case("error") {
            let message = [s(&v, "emsg"), s(&v, "errMsg"), s(&v, "message")]
                .into_iter()
                .find(|x| !x.is_empty())
                .unwrap_or_default();
            let code = [s(&v, "stCode"), s(&v, "errorCode")]
                .into_iter()
                .find(|x| !x.is_empty())
                .unwrap_or_default();
            // an empty book is reported as a refusal; it is just empty
            if message.to_lowercase().contains("no data") {
                return Ok(json!({"data": []}));
            }
            return Err(kotak_error(http, &code, &message));
        }
        if !(200..300).contains(&http) {
            return Err(kotak_error(
                http,
                "",
                &text.chars().take(200).collect::<String>(),
            ));
        }
        Ok(v)
    }

    async fn kotak_request(
        &self,
        method: Method,
        path: &str,
        query: &[(String, String)],
        data: Option<&Value>,
        who: Who,
    ) -> Result<Value, AppError> {
        let session = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        let key = self.api_key().await.ok_or_else(AppError::not_logged_in)?;
        // only order calls need the registered static IP
        let writes = path.starts_with("/quick/order/") && !path.ends_with("history");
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
            .request(method, format!("{}{path}", session.refresh))
            .header("Authorization", &key)
            .header("accept", "application/json");
        if let Who::Session = who {
            rb = rb
                .header("Auth", &session.jwt)
                .header("Sid", &session.feed)
                .header("neo-fin-key", "neotradeapi");
        }
        if !query.is_empty() {
            rb = rb.query(query);
        }
        if let Some(d) = data {
            rb = rb.form(&[("jData", d.to_string())]);
        }
        self.kotak_send(rb, proxy.is_some()).await
    }

    /// A logged in call. When the session has ended it logs in again if it can, and tries once more.
    async fn kotak(
        &self,
        method: Method,
        path: &str,
        data: Option<&Value>,
    ) -> Result<Value, AppError> {
        let had = self.session.read().await.as_ref().map(|s| s.jwt.clone());
        match self
            .kotak_request(method.clone(), path, &[], data, Who::Session)
            .await
        {
            Err(e) if e.code == "SESSION_OVER" => {
                self.kotak_renew(had.as_deref().unwrap_or_default()).await?;
                self.kotak_request(method, path, &[], data, Who::Session)
                    .await
            }
            other => other,
        }
    }

    async fn kotak_renew(&self, stale: &str) -> Result<(), AppError> {
        let _guard = self.renew_lock.lock().await;
        if self
            .session
            .read()
            .await
            .as_ref()
            .is_some_and(|s| s.jwt != stale)
        {
            return Ok(()); // already renewed
        }
        let creds = self
            .creds
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        if let Some(code) = creds.totp_secret.as_deref().and_then(totp::code_now) {
            self.emit("log", json!({"level":"info","text":"Renewing the Kotak Neo login using the saved TOTP secret."}));
            self.gates.login.wait().await;
            return self.kotak_login_inner(&creds, &code).await;
        }
        *self.session.write().await = None;
        let _ = self.token_tx.send(None);
        self.emit("session", json!({"loggedIn": false}));
        Err(AppError::session_over())
    }

    pub async fn kotak_login(
        &self,
        creds: Creds,
        totp_code: Option<String>,
    ) -> Result<(), AppError> {
        for (value, what) in [
            (&creds.api_key, "access token from the Neo app"),
            (&creds.mobile, "mobile number"),
            (&creds.client, "client code (UCC)"),
            (&creds.pin, "MPIN"),
        ] {
            if value.trim().is_empty() {
                return Err(AppError::input(format!("The {what} is empty.")));
            }
        }
        let code = match totp_code.filter(|c| !c.trim().is_empty()) {
            Some(c) if c.trim().len() == 6 && c.trim().chars().all(|x| x.is_ascii_digit()) => {
                c.trim().to_string()
            }
            Some(_) => return Err(AppError::input("The TOTP code must be exactly 6 digits.")),
            None => creds
                .totp_secret
                .as_deref()
                .and_then(totp::code_now)
                .ok_or_else(|| {
                    AppError::input("Type the 6 digit code from your authenticator app.")
                })?,
        };
        self.gates.login.wait().await;
        self.kotak_login_inner(&creds, &code).await
    }

    async fn kotak_login_inner(&self, creds: &Creds, code: &str) -> Result<(), AppError> {
        // a login made through the proxy binds the session to the address orders will come from
        let client = match &self.proxy {
            Some(p) => p.client.as_ref().map_err(|m| {
                AppError::new(
                    500,
                    "PROXY_SETUP",
                    "The proxy settings are wrong",
                    m.clone(),
                    "Fix the proxy of this account.",
                )
            })?,
            None => self.client(),
        };
        let mobile = creds.mobile.trim();
        let mobile = if mobile.starts_with('+') {
            mobile.to_string()
        } else if mobile.len() == 10 {
            format!("+91{mobile}")
        } else {
            format!("+{mobile}")
        };
        let post = |path: &str| {
            client
                .post(format!("{}{path}", login_base()))
                .header("Authorization", &creds.api_key)
                .header("neo-fin-key", "neotradeapi")
        };
        let first = self
            .kotak_send(
                post("/login/1.0/tradeApiLogin")
                    .json(&json!({"mobileNumber": mobile, "ucc": creds.client, "totp": code})),
                self.proxy.is_some(),
            )
            .await?;
        let view = &first["data"];
        let second = self
            .kotak_send(
                post("/login/1.0/tradeApiValidate")
                    .header("sid", s(view, "sid"))
                    .header("Auth", s(view, "token"))
                    .json(&json!({"mpin": creds.pin})),
                self.proxy.is_some(),
            )
            .await?;
        let d = &second["data"];
        let (token, sid, base) = (
            s(d, "token"),
            s(d, "sid"),
            s(d, "baseUrl").trim_end_matches('/').to_string(),
        );
        if token.is_empty() || sid.is_empty() || base.is_empty() {
            return Err(AppError::new(
                502,
                "NO_TOKEN",
                "Kotak Neo did not return a login token",
                "The login looked successful but no token came back.",
                "Try again.",
            ));
        }
        let feed = s(d, "feedUrl").replacen("http", "ws", 1);
        let orders = s(d, "rtUrl").replacen("http", "ws", 1);
        let orders = if orders.is_empty() {
            format!("{}/realtime", base.replacen("http", "ws", 1))
        } else {
            orders
        };
        *self.urls.write().await = (
            if feed.is_empty() {
                from_env("KOTAK_FEED", FEED)
            } else {
                feed
            },
            orders,
        );
        *self.creds.write().await = Some(creds.clone());
        self.set_session(Session {
            jwt: token,
            refresh: base,
            feed: sid,
            client: creds.client.clone(),
            since: chrono::Local::now(),
        })
        .await;
        self.emit("session", json!({"loggedIn": true, "client": creds.client}));
        Ok(())
    }

    pub async fn kotak_logout(&self) -> Result<(), AppError> {
        let _ = self
            .kotak_request(
                Method::POST,
                "/apim/login/2.0/logout",
                &[],
                None,
                Who::Session,
            )
            .await;
        *self.session.write().await = None;
        *self.creds.write().await = None;
        let _ = self.token_tx.send(None);
        self.emit("session", json!({"loggedIn": false}));
        Ok(())
    }

    fn rows(v: Value) -> Vec<Value> {
        v["data"].as_array().cloned().unwrap_or_default()
    }

    pub async fn kotak_orders(&self) -> Result<Value, AppError> {
        self.gates.book.wait().await;
        let d = Self::rows(self.kotak(Method::GET, "/quick/user/orders", None).await?);
        Ok(Value::Array(d.iter().map(map_order).collect()))
    }

    pub async fn kotak_trades(&self) -> Result<Value, AppError> {
        self.gates.trades.wait().await;
        let d = Self::rows(self.kotak(Method::GET, "/quick/user/trades", None).await?);
        Ok(Value::Array(d.iter().map(map_trade).collect()))
    }

    pub async fn kotak_positions(&self) -> Result<Value, AppError> {
        self.gates.positions.wait().await;
        let d = Self::rows(
            self.kotak(Method::GET, "/quick/user/positions", None)
                .await?,
        );
        Ok(Value::Array(d.iter().map(map_position).collect()))
    }

    pub async fn kotak_holdings(&self) -> Result<Value, AppError> {
        self.gates.holdings.wait().await;
        let v = self
            .kotak(Method::GET, "/portfolio/v1/holdings", None)
            .await?;
        Ok(map_holdings(&v["data"]))
    }

    pub async fn kotak_funds(&self) -> Result<Value, AppError> {
        self.gates.rms.wait().await;
        let v = self
            .kotak(
                Method::POST,
                "/quick/user/limits",
                Some(&json!({"seg": "ALL", "exch": "ALL", "prod": "ALL"})),
            )
            .await?;
        Ok(map_funds(&v))
    }

    pub async fn kotak_history(&self, id: &str) -> Result<Value, AppError> {
        plain_id(id)?;
        let v = self
            .kotak(
                Method::POST,
                "/quick/order/history",
                Some(&json!({"nOrdNo": id})),
            )
            .await?;
        // some servers wrap the list once more
        Ok(if v["data"].is_array() {
            v["data"].clone()
        } else {
            v["data"]["data"].clone()
        })
    }

    pub async fn kotak_ltp(&self, exchange: &str, token: &str) -> Result<Value, AppError> {
        self.gates.quote.wait().await;
        if token.is_empty() || !token.chars().all(|c| c.is_ascii_alphanumeric() || c == ' ') {
            return Err(AppError::input("That instrument is not valid."));
        }
        let path = format!(
            "/script-details/1.0/quotes/neosymbol/{}|{token}/ltp",
            segment(exchange)
        );
        let v = self
            .kotak_request(Method::GET, &path, &[], None, Who::App)
            .await?;
        Ok(json!({"ltp": num(&v[0], "ltp").unwrap_or(0.0)}))
    }

    pub async fn kotak_margin(&self, body: &Value) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        let data = json!({
            "brkName": "KOTAK", "brnchId": "ONLINE", "exSeg": segment(&s(body, "exchange")), "prc": s(body, "price"),
            "prcTp": type_to(&s(body, "ordertype")), "prod": product_to(&s(body, "producttype")), "qty": s(body, "quantity"),
            "tok": s(body, "symboltoken"), "trnsTp": if s(body, "transactiontype") == "SELL" { "S" } else { "B" },
            "trgPrc": s(body, "triggerprice"),
        });
        let mut v = self
            .kotak(Method::POST, "/quick/user/check-margin", Some(&data))
            .await?;
        v["totalMarginRequired"] = json!(num(&v, "ordMrgn").unwrap_or(0.0));
        Ok(v)
    }

    pub async fn kotak_place(&self, body: &Value, after_market: bool) -> Result<Value, AppError> {
        let data = place_data(body, after_market);
        self.spend(crate::angel::is_protective(body)).await?;
        if crate::angel::is_protective(body) {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
        let t0 = std::time::Instant::now();
        let v = self
            .kotak(Method::POST, "/quick/order/rule/ms/place", Some(&data))
            .await?;
        let id = s(&v, "nOrdNo");
        if id.is_empty() {
            return Err(AppError::new(
                502,
                "BAD_REPLY",
                "Kotak Neo gave no order number",
                "The order may or may not have been taken.",
                "Check the Orders page before sending it again.",
            ));
        }
        Ok(json!({"orderid": id, "_ms": t0.elapsed().as_millis() as u64}))
    }

    pub async fn kotak_modify(&self, body: &Value, protective: bool) -> Result<Value, AppError> {
        let id = s(body, "orderid");
        plain_id(&id)?;
        let after_market = s(body, "variety").eq_ignore_ascii_case("AMO");
        let new = place_data(body, after_market);
        let data = json!({
            "no": id, "tk": s(body, "symboltoken"), "es": new["es"], "ts": new["ts"], "tt": new["tt"], "pc": new["pc"],
            "pt": new["pt"], "pr": new["pr"], "tp": new["tp"], "qt": new["qt"], "vd": new["rt"], "am": new["am"],
            "dq": new["dq"], "mp": "0", "dd": "NA", "os": "NEOTRADEAPI",
        });
        self.spend(protective).await?;
        if protective {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
        let v = self
            .kotak(Method::POST, "/quick/order/vr/modify", Some(&data))
            .await?;
        Ok(json!({"orderid": s(&v, "nOrdNo")}))
    }

    pub async fn kotak_cancel(&self, variety: &str, id: &str) -> Result<Value, AppError> {
        plain_id(id)?;
        let mut data = json!({"on": id, "am": "NO"});
        if variety.eq_ignore_ascii_case("AMO") {
            // an after market order is cancelled by naming its symbol as well
            let book = self.kotak_orders().await?;
            let symbol = book
                .as_array()
                .and_then(|b| b.iter().find(|o| s(o, "orderid") == id))
                .map(|o| s(o, "tradingsymbol"))
                .unwrap_or_default();
            data = json!({"on": id, "am": "YES", "ts": symbol});
        }
        self.spend(true).await?;
        self.gates.orders.wait_first().await;
        let v = self
            .kotak(Method::POST, "/quick/order/cancel", Some(&data))
            .await?;
        Ok(json!({"orderid": s(&v, "nOrdNo")}))
    }

    /// Downloads the day's instrument files, one per segment.
    pub async fn kotak_instrument_files(&self) -> Result<Vec<(String, String)>, AppError> {
        let v = self
            .kotak_request(
                Method::GET,
                "/script-details/1.0/masterscrip/file-paths",
                &[],
                None,
                Who::App,
            )
            .await?;
        let mut out = vec![];
        for url in v["data"]["filesPaths"]
            .as_array()
            .cloned()
            .unwrap_or_default()
        {
            let url = url.as_str().unwrap_or_default().to_string();
            let file = url.rsplit('/').next().unwrap_or_default();
            let seg = file
                .split(['.', '-'])
                .next()
                .unwrap_or_default()
                .to_string();
            if exchange_from(&seg).is_empty() {
                continue;
            }
            let text = self
                .http
                .get(&url)
                .timeout(Duration::from_secs(180))
                .send()
                .await
                .and_then(|r| r.error_for_status())
                .map_err(|e| words(AppError::network(&e), "Kotak Neo"))?
                .text()
                .await
                .map_err(|e| words(AppError::network(&e), "Kotak Neo"))?;
            out.push((seg, text));
        }
        Ok(out)
    }

    /// Read only calls for the Kotak page: quotes, candles, expiries, option chain.
    pub async fn kotak_data(
        &self,
        path: &str,
        query: &[(String, String)],
    ) -> Result<Value, AppError> {
        let clean = !path.contains("..") && !path.contains('?') && !path.contains('#');
        if !clean || !DATA_CALLS.iter().any(|p| path.starts_with(p)) {
            return Err(AppError::input(
                "That Kotak request is not one Executor makes.",
            ));
        }
        self.gates.quote.wait().await;
        self.kotak_request(Method::GET, path, query, None, Who::App)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kotak_order_reads_like_an_angel_one() {
        let o = map_order(
            &json!({"nOrdNo":"250122000612876","ordSt":"trigger pending","prcTp":"SL","prod":"MIS","trnsTp":"S",
            "exSeg":"nse_fo","trdSym":"NIFTY","tok":"123","qty":65,"fldQty":0,"trgPrc":"90.00","prc":"88.00","rejRsn":"--",
            "ordDtTm":"22-Jan-2025 14:28:01"}),
        );
        assert_eq!(o["ordertype"], "STOPLOSS_LIMIT");
        assert_eq!(o["producttype"], "INTRADAY");
        assert_eq!(o["transactiontype"], "SELL");
        assert_eq!(o["exchange"], "NFO");
        assert_eq!(o["text"], "");
        assert_eq!(o["updatetime"], "22-Jan-2025 14:28:01");
    }

    #[test]
    fn a_position_adds_what_was_carried_to_what_was_traded_today() {
        let p = map_position(
            &json!({"exSeg":"nse_fo","prod":"NRML","cfBuyQty":"65","cfBuyAmt":"6500.00","flBuyQty":"65","buyAmt":"7150.00",
            "cfSellQty":"0","flSellQty":"0","multiplier":"1","genNum":"1","genDen":"1","prcNum":"1","prcDen":"1"}),
        );
        assert_eq!(p["netqty"], 130.0);
        assert_eq!(p["buyavgprice"], 105.0);
        assert_eq!(p["totalbuyvalue"], 13650.0);
    }

    #[test]
    fn a_market_order_form_has_no_price() {
        let body = build_place(&json!({"exchange":"NSE","symboltoken":"1","tradingsymbol":"SBIN-EQ","transactiontype":"BUY",
            "ordertype":"MARKET","producttype":"DELIVERY","duration":"DAY","quantity":1}))
        .unwrap();
        let d = place_data(&body, true);
        assert_eq!(
            (d["es"].as_str(), d["pt"].as_str(), d["pc"].as_str()),
            (Some("nse_cm"), Some("MKT"), Some("CNC"))
        );
        assert_eq!(
            (d["pr"].as_str(), d["am"].as_str(), d["tt"].as_str()),
            (Some("0"), Some("YES"), Some("B"))
        );
    }

    #[test]
    fn an_ip_refusal_and_an_ended_session_are_told_apart() {
        assert_eq!(kotak_error(200, "100008", "unauthorized").code, "KOTAK_IP");
        assert_eq!(
            kotak_error(200, "1003", "Invalid session").code,
            "SESSION_OVER"
        );
        assert!(kotak_error(503, "", "x").may_have_gone());
    }
}
