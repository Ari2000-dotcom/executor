//! Angel One SmartAPI client: login, token renewal, orders, funds, positions.
//! Request and response shapes follow https://smartapi.angelone.in/docs

use crate::errors::AppError;
use crate::gtt;
use crate::proxy::{self, Proxy};
use crate::totp;
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::time::Duration;
use tokio::sync::{broadcast, watch, Mutex, RwLock};
use tokio::time::Instant;

#[derive(Clone)]
pub struct Session {
    pub jwt: String,
    pub refresh: String,
    pub feed: String,
    pub client: String,
    pub since: chrono::DateTime<chrono::Local>,
}

#[derive(Clone)]
pub struct Creds {
    pub api_key: String,
    pub client: String,
    pub pin: String,
    pub totp_secret: Option<String>,
}

/// Spaces calls out so the broker's per second limits are never crossed.
pub struct Gate {
    next: Mutex<Instant>,
    gap: Duration,
}

impl Gate {
    fn new(ms: u64) -> Self {
        Self {
            next: Mutex::new(Instant::now()),
            gap: Duration::from_millis(ms),
        }
    }
    pub async fn wait(&self) {
        let at = {
            let mut n = self.next.lock().await;
            let at = (*n).max(Instant::now());
            *n = at + self.gap;
            at
        };
        tokio::time::sleep_until(at).await;
    }
}

/// "No more than `limit` calls in any `window`". Angel One allows 9 order calls per second, so 8 in 1.05 seconds is safe.
/// Unlike a fixed pause between calls, a single order never waits and a burst (split orders) goes out at once.
pub struct SlidingGate {
    sent: Mutex<VecDeque<Instant>>,
    limit: usize,
    window: Duration,
}

impl SlidingGate {
    fn new(limit: usize, window_ms: u64) -> Self {
        Self {
            sent: Mutex::new(VecDeque::new()),
            limit,
            window: Duration::from_millis(window_ms),
        }
    }
    pub async fn wait(&self) {
        loop {
            let sleep_for = {
                let mut q = self.sent.lock().await;
                let now = Instant::now();
                while q
                    .front()
                    .map(|t| now.duration_since(*t) >= self.window)
                    .unwrap_or(false)
                {
                    q.pop_front();
                }
                if q.len() < self.limit {
                    q.push_back(now);
                    return;
                }
                self.window
                    .saturating_sub(now.duration_since(*q.front().unwrap()))
                    + Duration::from_millis(2)
            };
            tokio::time::sleep(sleep_for).await;
        }
    }
}

pub struct Gates {
    pub login: Gate,
    pub orders: SlidingGate, // place, modify, cancel together: limit is 9 per second
    pub book: Gate,          // order book, trade book, positions, holdings: 1 per second each
    pub trades: Gate,
    pub positions: Gate,
    pub holdings: Gate,
    pub rms: Gate, // 2 per second
    pub profile: Gate,
    pub quote: Gate,
}

pub struct Angel {
    http: reqwest::Client,
    base: String,
    /// when set, order calls go through it and nowhere else
    pub proxy: Option<Proxy>,
    pub local_ip: String,
    pub public_ip: RwLock<String>,
    mac: String,
    creds: RwLock<Option<Creds>>,
    session: RwLock<Option<Session>>,
    renew_lock: Mutex<()>,
    budget: Mutex<VecDeque<std::time::Instant>>,
    pub gates: Gates,
    pub events: broadcast::Sender<String>,
    pub token_tx: watch::Sender<Option<String>>,
}

fn s(v: &Value, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(x)) => x.trim().to_string(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

fn num(v: &Value, k: &str) -> Option<f64> {
    match v.get(k)? {
        Value::Number(n) => n.as_f64(),
        Value::String(x) if !x.trim().is_empty() => x.trim().parse().ok(),
        _ => None,
    }
}

fn price_str(p: f64) -> String {
    format!("{:.2}", p)
}

impl Angel {
    /// One client per Angel One account: each has its own proxy, login, rate gates and event stream.
    pub fn with_proxy(
        events: broadcast::Sender<String>,
        token_tx: watch::Sender<Option<String>>,
        proxy: Option<Proxy>,
    ) -> Self {
        let local_ip = std::env::var("ANGEL_LOCAL_IP")
            .ok()
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| {
                std::net::UdpSocket::bind("0.0.0.0:0")
                    .and_then(|sock| sock.connect("8.8.8.8:80").map(|_| sock))
                    .and_then(|sock| sock.local_addr())
                    .map(|a| a.ip().to_string())
                    .unwrap_or_else(|_| "127.0.0.1".into())
            });
        let mac = std::env::var("ANGEL_MAC")
            .ok()
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| {
                mac_address::get_mac_address()
                    .ok()
                    .flatten()
                    .map(|m| m.to_string())
                    .unwrap_or_else(|| "00:00:00:00:00:00".into())
            });
        let base = std::env::var("ANGEL_BASE")
            .ok()
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| "https://apiconnect.angelone.in".into())
            .trim_end_matches('/')
            .to_string();
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .connect_timeout(Duration::from_secs(8))
                .build()
                .expect("http client"),
            base,
            proxy,
            local_ip,
            public_ip: RwLock::new(
                std::env::var("ANGEL_PUBLIC_IP")
                    .ok()
                    .filter(|x| !x.is_empty())
                    .unwrap_or_default(),
            ),
            mac,
            creds: RwLock::new(None),
            session: RwLock::new(None),
            renew_lock: Mutex::new(()),
            budget: Mutex::new(VecDeque::new()),
            gates: Gates {
                login: Gate::new(1100),
                orders: SlidingGate::new(8, 1050),
                book: Gate::new(1100),
                trades: Gate::new(1100),
                positions: Gate::new(1100),
                holdings: Gate::new(1100),
                rms: Gate::new(550),
                profile: Gate::new(350),
                quote: Gate::new(120),
            },
            events,
            token_tx,
        }
    }

    pub async fn detect_public_ip(&self) {
        if !self.public_ip.read().await.is_empty() {
            return;
        }
        let got = self
            .http
            .get("https://api.ipify.org")
            .timeout(Duration::from_secs(5))
            .send()
            .await;
        if let Ok(r) = got {
            if let Ok(t) = r.text().await {
                let t = t.trim().to_string();
                if t.len() < 46 && !t.is_empty() {
                    *self.public_ip.write().await = t;
                }
            }
        }
    }

    /// Which address orders go out from, when a proxy is set. Raises a warning on screen when it stops working.
    pub async fn check_proxy(&self) {
        let Some(p) = &self.proxy else {
            return;
        };
        let before = p.seen.read().await.clone();
        let now = p.check().await;
        if now.problem.is_empty() {
            if !before.checked || before.ip != now.ip || !before.problem.is_empty() {
                self.emit(
                    "log",
                    json!({"level":"ok","text": format!("Order proxy is working. Orders go out from {}.", now.ip)}),
                );
            }
        } else if now.problem != before.problem {
            self.emit(
                "notice",
                json!({"good": false, "title": "Order proxy problem", "message": now.problem,
                       "hint": "Orders may fail. Use the Angel One app until this is fixed."}),
            );
        }
    }

    pub async fn session_info(&self) -> Option<Session> {
        self.session.read().await.clone()
    }

    pub async fn api_key(&self) -> Option<String> {
        self.creds.read().await.as_ref().map(|c| c.api_key.clone())
    }

    pub fn emit(&self, kind: &str, body: Value) {
        let mut o = body;
        o["type"] = json!(kind);
        let _ = self.events.send(o.to_string());
    }

    // ------------------------------------------------------------------ transport

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
        bearer: Option<&str>,
        api_key: &str,
    ) -> Result<Value, AppError> {
        let proxy = self
            .proxy
            .as_ref()
            .filter(|p| p.all || proxy::needs_static_ip(path));
        let (client, base, public) = match proxy {
            Some(p) => {
                let client = p.client.as_ref().map_err(|m| {
                    AppError::new(
                        500,
                        "PROXY_SETUP",
                        "The proxy settings are wrong",
                        m.clone(),
                        "Nothing was sent. Fix the ANGEL_PROXY lines in .env and restart Executor.",
                    )
                })?;
                (client, &p.base, p.public_ip().await)
            }
            None => (&self.http, &self.base, self.public_ip.read().await.clone()),
        };
        let public = if public.is_empty() {
            self.local_ip.clone()
        } else {
            public
        };
        let mut rb = client
            .request(method, format!("{base}{path}"))
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .header("X-UserType", "USER")
            .header("X-SourceID", "WEB")
            .header("X-ClientLocalIP", &self.local_ip)
            .header("X-ClientPublicIP", public)
            .header("X-MACAddress", &self.mac)
            .header("X-PrivateKey", api_key);
        if let Some(t) = bearer {
            rb = rb.header("Authorization", format!("Bearer {t}"));
        }
        if let Some(b) = body {
            rb = rb.json(b);
        }
        let resp = rb.send().await.map_err(|e| {
            if proxy.is_some() && e.is_connect() {
                AppError::new(
                    503,
                    "PROXY",
                    "Not sent: the proxy failed",
                    proxy::why(&e),
                    "The order did not leave this computer. Use the Angel One app if you need to act now.",
                )
            } else {
                AppError::network(&e)
            }
        })?;
        let http = resp.status().as_u16();
        let text = resp.text().await.map_err(|e| AppError::network(&e))?;
        let v: Value = match serde_json::from_str(&text) {
            Ok(v) => v,
            Err(_) => return Err(AppError::http_failure(http, &text)),
        };
        let flag = v.get("status").or_else(|| v.get("success"));
        let ok = match flag {
            Some(Value::Bool(b)) => *b,
            Some(Value::String(x)) => x.eq_ignore_ascii_case("true"),
            _ => false,
        };
        if ok {
            Ok(v)
        } else {
            let code = s(&v, "errorcode");
            let code = if code.is_empty() {
                s(&v, "errorCode")
            } else {
                code
            };
            let msg = s(&v, "message");
            if code.is_empty() && !(200..300).contains(&http) {
                return Err(AppError::http_failure(http, &text));
            }
            Err(AppError::from_broker(&code, &msg))
        }
    }

    async fn token(&self) -> Result<(String, String), AppError> {
        let sess = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        let key = self.api_key().await.ok_or_else(AppError::not_logged_in)?;
        Ok((sess.jwt, key))
    }

    /// Call an endpoint that needs a login. If the token ran out, renew it once and retry.
    pub async fn secure(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<Value, AppError> {
        for attempt in 0..2 {
            let (tok, key) = self.token().await?;
            match self
                .send(method.clone(), path, body.as_ref(), Some(&tok), &key)
                .await
            {
                Err(e) if e.is_session() && attempt == 0 => {
                    self.renew(&tok).await?;
                }
                other => return other,
            }
        }
        Err(AppError::session_over())
    }

    async fn renew(&self, stale_jwt: &str) -> Result<(), AppError> {
        let _g = self.renew_lock.lock().await;
        if let Some(cur) = self.session.read().await.as_ref() {
            if cur.jwt != stale_jwt {
                return Ok(()); // someone else already renewed it
            }
        }
        let sess = self
            .session
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        let creds = self
            .creds
            .read()
            .await
            .clone()
            .ok_or_else(AppError::not_logged_in)?;
        let renewed = self
            .send(
                Method::POST,
                "/rest/auth/angelbroking/jwt/v1/generateTokens",
                Some(&json!({ "refreshToken": sess.refresh })),
                Some(&sess.jwt),
                &creds.api_key,
            )
            .await;
        match renewed {
            Ok(v) => {
                let d = &v["data"];
                self.set_session(Session {
                    jwt: s(d, "jwtToken"),
                    refresh: if s(d, "refreshToken").is_empty() {
                        sess.refresh
                    } else {
                        s(d, "refreshToken")
                    },
                    feed: if s(d, "feedToken").is_empty() {
                        sess.feed
                    } else {
                        s(d, "feedToken")
                    },
                    client: sess.client,
                    since: sess.since,
                })
                .await;
                self.emit(
                    "log",
                    json!({"level":"info","text":"Login token renewed automatically."}),
                );
                Ok(())
            }
            Err(_) => {
                if let Some(secret) = creds.totp_secret.clone() {
                    self.emit("log", json!({"level":"info","text":"Renewing the login using the saved TOTP secret."}));
                    let code = totp::code_now(&secret).ok_or_else(|| {
                        AppError::new(
                            500,
                            "TOTP_SECRET",
                            "TOTP secret is not valid",
                            "The saved TOTP secret cannot be read.",
                            "Fix ANGEL_TOTP_SECRET in the .env file.",
                        )
                    })?;
                    self.gates.login.wait().await;
                    self.login_inner(&creds, &code).await
                } else {
                    *self.session.write().await = None;
                    let _ = self.token_tx.send(None);
                    self.emit("session", json!({"loggedIn": false}));
                    Err(AppError::session_over())
                }
            }
        }
    }

    async fn set_session(&self, sess: Session) {
        let jwt = sess.jwt.clone();
        *self.session.write().await = Some(sess);
        let _ = self.token_tx.send(Some(jwt));
    }

    // ------------------------------------------------------------------ login

    pub async fn login(&self, creds: Creds, totp_code: Option<String>) -> Result<(), AppError> {
        if creds.api_key.trim().is_empty() {
            return Err(AppError::input(
                "The API key is empty. Paste the key from the SmartAPI portal.",
            ));
        }
        if creds.client.trim().is_empty() {
            return Err(AppError::input("The client code is empty."));
        }
        if creds.pin.trim().is_empty() {
            return Err(AppError::input("The PIN is empty."));
        }
        let code = match totp_code.filter(|c| !c.trim().is_empty()) {
            Some(c) => {
                let c = c.trim().to_string();
                if c.len() != 6 || !c.chars().all(|x| x.is_ascii_digit()) {
                    return Err(AppError::input("The TOTP code must be exactly 6 digits."));
                }
                c
            }
            None => match &creds.totp_secret {
                Some(secret) => totp::code_now(secret).ok_or_else(|| {
                    AppError::new(
                        500,
                        "TOTP_SECRET",
                        "TOTP secret is not valid",
                        "The saved TOTP secret cannot be read.",
                        "Check ANGEL_TOTP_SECRET in the .env file.",
                    )
                })?,
                None => {
                    return Err(AppError::input(
                        "Type the 6 digit code from your authenticator app.",
                    ))
                }
            },
        };
        self.gates.login.wait().await;
        self.login_inner(&creds, &code).await
    }

    async fn login_inner(&self, creds: &Creds, code: &str) -> Result<(), AppError> {
        let v = self
            .send(
                Method::POST,
                "/rest/auth/angelbroking/user/v1/loginByPassword",
                Some(&json!({ "clientcode": creds.client, "password": creds.pin, "totp": code })),
                None,
                &creds.api_key,
            )
            .await?;
        let d = &v["data"];
        let jwt = s(d, "jwtToken");
        if jwt.is_empty() {
            return Err(AppError::new(
                502,
                "NO_TOKEN",
                "Angel One did not return a login token",
                "The login looked successful but no token came back.",
                "Try again.",
            ));
        }
        *self.creds.write().await = Some(creds.clone());
        self.set_session(Session {
            jwt,
            refresh: s(d, "refreshToken"),
            feed: s(d, "feedToken"),
            client: creds.client.clone(),
            since: chrono::Local::now(),
        })
        .await;
        self.emit("session", json!({"loggedIn": true, "client": creds.client}));
        Ok(())
    }

    pub async fn logout(&self) -> Result<(), AppError> {
        let sess = self.session.read().await.clone();
        if let Some(sess) = sess {
            let _ = self
                .secure(
                    Method::POST,
                    "/rest/secure/angelbroking/user/v1/logout",
                    Some(json!({"clientcode": sess.client})),
                )
                .await;
        }
        *self.session.write().await = None;
        *self.creds.write().await = None;
        let _ = self.token_tx.send(None);
        self.emit("session", json!({"loggedIn": false}));
        Ok(())
    }

    // ------------------------------------------------------------------ account

    pub async fn profile(&self) -> Result<Value, AppError> {
        self.gates.profile.wait().await;
        Ok(self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/user/v1/getProfile",
                None,
            )
            .await?["data"]
            .clone())
    }

    pub async fn funds(&self) -> Result<Value, AppError> {
        self.gates.rms.wait().await;
        Ok(self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/user/v1/getRMS",
                None,
            )
            .await?["data"]
            .clone())
    }

    pub async fn order_book(&self) -> Result<Value, AppError> {
        self.gates.book.wait().await;
        let d = self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/order/v1/getOrderBook",
                None,
            )
            .await?["data"]
            .clone();
        Ok(if d.is_null() { json!([]) } else { d })
    }

    pub async fn trade_book(&self) -> Result<Value, AppError> {
        self.gates.trades.wait().await;
        let d = self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/order/v1/getTradeBook",
                None,
            )
            .await?["data"]
            .clone();
        Ok(if d.is_null() { json!([]) } else { d })
    }

    pub async fn positions(&self) -> Result<Value, AppError> {
        self.gates.positions.wait().await;
        let d = self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/order/v1/getPosition",
                None,
            )
            .await?["data"]
            .clone();
        Ok(if d.is_null() { json!([]) } else { d })
    }

    pub async fn holdings(&self) -> Result<Value, AppError> {
        self.gates.holdings.wait().await;
        let d = self
            .secure(
                Method::GET,
                "/rest/secure/angelbroking/portfolio/v1/getAllHolding",
                None,
            )
            .await?["data"]
            .clone();
        Ok(if d.is_null() {
            json!({"holdings": [], "totalholding": {}})
        } else {
            d
        })
    }

    /// GTT rules that can still fire. Angel One gives them ten at a time.
    pub async fn gtt_rules(&self) -> Result<Value, AppError> {
        let mut all = vec![];
        for page in 1..=10 {
            self.gates.quote.wait().await;
            let d = self
                .secure(
                    Method::POST,
                    "/rest/secure/angelbroking/gtt/v1/ruleList",
                    Some(json!({"status": gtt::LIVE, "page": page, "count": 10})),
                )
                .await?["data"]
                .clone();
            let rows = gtt::rows(&d);
            let last = rows.len() < 10;
            all.extend(rows);
            if last {
                break;
            }
        }
        Ok(Value::Array(all))
    }

    pub async fn gtt_details(&self, id: &str) -> Result<Value, AppError> {
        self.gates.quote.wait().await;
        Ok(self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/gtt/v1/ruleDetails",
                Some(json!({"id": id})),
            )
            .await?["data"]
            .clone())
    }

    /// Create, change or cancel a GTT rule. `what` is createRule, modifyRule or cancelRule.
    pub async fn gtt_write(&self, what: &str, body: Value) -> Result<Value, AppError> {
        self.gates.orders.wait().await;
        Ok(self
            .secure(
                Method::POST,
                &format!("/rest/secure/angelbroking/gtt/v1/{what}"),
                Some(body),
            )
            .await?["data"]
            .clone())
    }

    /// Moves a position to another product, for example Intraday to Carry forward.
    pub async fn convert_position(&self, body: Value) -> Result<Value, AppError> {
        self.gates.orders.wait().await;
        Ok(self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/order/v1/convertPosition",
                Some(body),
            )
            .await?["data"]
            .clone())
    }

    pub async fn order_detail(&self, unique_id: &str) -> Result<Value, AppError> {
        if unique_id.is_empty()
            || !unique_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            return Err(AppError::input("That order id is not valid."));
        }
        self.gates.quote.wait().await;
        Ok(self
            .secure(
                Method::GET,
                &format!("/rest/secure/angelbroking/order/v1/details/{unique_id}"),
                None,
            )
            .await?["data"]
            .clone())
    }

    pub async fn ltp(&self, exchange: &str, symbol: &str, token: &str) -> Result<Value, AppError> {
        self.gates.quote.wait().await;
        let d = self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/order/v1/getLtpData",
                Some(json!({"exchange": exchange, "tradingsymbol": symbol, "symboltoken": token})),
            )
            .await?["data"]
            .clone();
        Ok(d)
    }

    /// Margin needed for a basket. Positions are {exchange, qty, price, productType, token, tradeType, orderType}.
    pub async fn margin(&self, positions: Value) -> Result<Value, AppError> {
        self.gates.quote.wait().await;
        Ok(self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/margin/v1/batch",
                Some(json!({"positions": positions})),
            )
            .await?["data"]
            .clone())
    }

    // ------------------------------------------------------------------ orders

    /// Angel One allows 9 order calls a second, 500 a minute and 1000 an hour (place, modify and cancel together).
    /// The per second part is handled by the gate. This counts the minute and the hour so a big split order
    /// cannot silently run into a refusal halfway.
    async fn spend(&self) -> Result<(), AppError> {
        let mut q = self.budget.lock().await;
        let now = std::time::Instant::now();
        while q
            .front()
            .map(|t| now.duration_since(*t) > Duration::from_secs(3600))
            .unwrap_or(false)
        {
            q.pop_front();
        }
        let hour = q.len();
        let minute = q
            .iter()
            .filter(|t| now.duration_since(**t) <= Duration::from_secs(60))
            .count();
        if minute >= 495 || hour >= 990 {
            let (what, used, limit, wait) = if minute >= 495 {
                ("a minute", minute, 500, 60)
            } else {
                ("an hour", hour, 1000, 600)
            };
            return Err(AppError::new(
                429, "ORDER_BUDGET", "Order limit reached",
                format!("Angel One allows {limit} order requests {what} (placing, modifying and cancelling together). {used} were used already."),
                &format!("Wait about {wait} seconds. Splitting big orders and cancelling use up this allowance quickly."),
            ));
        }
        q.push_back(now);
        Ok(())
    }

    pub async fn place(&self, input: &Value) -> Result<Value, AppError> {
        let body = build_place(input)?;
        self.spend().await?;
        self.gates.orders.wait().await;
        let t0 = std::time::Instant::now();
        let v = self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/order/v1/placeOrder",
                Some(body),
            )
            .await?;
        let mut d = v["data"].clone();
        if d.is_object() {
            d["_ms"] = json!(t0.elapsed().as_millis() as u64); // time Angel One took to answer, spacing excluded
        }
        Ok(d)
    }

    pub async fn modify(&self, input: &Value) -> Result<Value, AppError> {
        let mut body = build_modify(input)?;
        let first = s(&body, "variety");
        let mut first_err: Option<AppError> = None;
        for v in variety_tries(&first) {
            body["variety"] = json!(v);
            self.spend().await?;
            self.gates.orders.wait().await;
            match self
                .secure(
                    Method::POST,
                    "/rest/secure/angelbroking/order/v1/modifyOrder",
                    Some(body.clone()),
                )
                .await
            {
                Ok(r) => {
                    if first_err.is_some() {
                        self.emit("log", json!({"level":"info","text": format!("Modification accepted when sent as order type {v}.")}));
                    }
                    return Ok(r["data"].clone());
                }
                Err(e) if matches!(e.code.as_str(), "AB1007" | "AB1008") => {
                    first_err.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
        }
        Err(tried(first_err.unwrap_or_else(AppError::session_over)))
    }

    pub async fn cancel(&self, variety: &str, orderid: &str) -> Result<Value, AppError> {
        // Use exactly the variety the order book reports (NORMAL, STOPLOSS, AMO, ROBO...).
        let variety = variety.trim().to_uppercase();
        let variety = if variety.is_empty() {
            "NORMAL".to_string()
        } else {
            variety
        };
        if variety.len() > 12 || !variety.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(AppError::input("The order type of this order is not recognised. Refresh the Orders page and try again."));
        }
        if orderid.trim().is_empty() {
            return Err(AppError::input("Pick the order to cancel."));
        }
        // The docs do not say which variety an after-market order needs. If Angel One refuses
        // with its generic order-system error, the other valid varieties are tried before giving up.
        let mut first_err: Option<AppError> = None;
        for v in variety_tries(&variety) {
            self.spend().await?;
            self.gates.orders.wait().await;
            match self
                .secure(
                    Method::POST,
                    "/rest/secure/angelbroking/order/v1/cancelOrder",
                    Some(json!({"variety": v, "orderid": orderid})),
                )
                .await
            {
                Ok(r) => {
                    if first_err.is_some() {
                        self.emit("log", json!({"level":"info","text": format!("Cancel accepted when sent as order type {v}.")}));
                    }
                    return Ok(r["data"].clone());
                }
                Err(e) if matches!(e.code.as_str(), "AB1007" | "AB1008") => {
                    first_err.get_or_insert(e);
                }
                Err(e) => return Err(e),
            }
        }
        Err(tried(first_err.unwrap_or_else(AppError::session_over)))
    }
}

/// The order's own variety first, then the other valid ones.
fn variety_tries(first: &str) -> Vec<String> {
    let mut v = vec![first.to_string()];
    for x in ["AMO", "NORMAL", "STOPLOSS"] {
        if !v.iter().any(|y| y == x) {
            v.push(x.to_string());
        }
    }
    v
}

fn tried(mut e: AppError) -> AppError {
    e.hint = "Angel One refused it as AMO, NORMAL and STOPLOSS. If the order was only just placed, wait a few seconds and try again. If it still fails, cancel it in the Angel One app and tell me the line under 'Angel One said'.".into();
    e
}

// ---------------------------------------------------------------------- order validation

const EXCHANGES: [&str; 5] = ["NSE", "BSE", "NFO", "MCX", "BFO"];
const PRODUCTS: [&str; 4] = ["DELIVERY", "CARRYFORWARD", "MARGIN", "INTRADAY"];
const ORDER_TYPES: [&str; 4] = ["MARKET", "LIMIT", "STOPLOSS_LIMIT", "STOPLOSS_MARKET"];

fn pick<'a>(v: &Value, k: &str, allowed: &[&'a str], what: &str) -> Result<&'a str, AppError> {
    let got = s(v, k).to_uppercase();
    allowed
        .iter()
        .find(|a| **a == got)
        .copied()
        .ok_or_else(|| AppError::input(format!("{what} is missing or not valid.")))
}

fn qty_of(v: &Value) -> Result<u64, AppError> {
    let q = num(v, "quantity").ok_or_else(|| AppError::input("Enter the quantity."))?;
    if q < 1.0 || q.fract() != 0.0 {
        return Err(AppError::input("Quantity must be a whole number of 1 or more. For futures and options it is lots times lot size."));
    }
    Ok(q as u64)
}

/// Checks prices against the order type, then builds the exact body the API expects.
fn price_fields(v: &Value, ordertype: &str, side: &str) -> Result<(f64, f64), AppError> {
    let price = num(v, "price").unwrap_or(0.0);
    let trig = num(v, "triggerprice").unwrap_or(0.0);
    match ordertype {
        "LIMIT" if price <= 0.0 => {
            return Err(AppError::input("A limit order needs a price above zero."))
        }
        "STOPLOSS_LIMIT" => {
            if price <= 0.0 {
                return Err(AppError::input(
                    "A stop loss limit order needs a limit price above zero.",
                ));
            }
            if trig <= 0.0 {
                return Err(AppError::input(
                    "A stop loss order needs a trigger price above zero.",
                ));
            }
            if side == "SELL" && trig < price {
                return Err(AppError::input(
                    "For a SELL stop loss, the trigger price must be at or above the limit price.",
                ));
            }
            if side == "BUY" && trig > price {
                return Err(AppError::input(
                    "For a BUY stop loss, the trigger price must be at or below the limit price.",
                ));
            }
        }
        "STOPLOSS_MARKET" if trig <= 0.0 => {
            return Err(AppError::input(
                "A stop loss order needs a trigger price above zero.",
            ))
        }
        _ => {}
    }
    if price < 0.0 || trig < 0.0 {
        return Err(AppError::input("Prices cannot be negative."));
    }
    Ok((price, trig))
}

pub fn build_place(v: &Value) -> Result<Value, AppError> {
    let exchange = pick(v, "exchange", &EXCHANGES, "Exchange")?;
    let side = pick(v, "transactiontype", &["BUY", "SELL"], "Buy or Sell")?;
    let ordertype = pick(v, "ordertype", &ORDER_TYPES, "Order type")?;
    let product = pick(v, "producttype", &PRODUCTS, "Product")?;
    let duration = pick(v, "duration", &["DAY", "IOC"], "Validity")?;
    if duration == "IOC" && exchange == "MCX" {
        return Err(AppError::input(
            "IOC is not allowed on MCX commodities. Use DAY.",
        ));
    }
    let symbol = s(v, "tradingsymbol");
    let token = s(v, "symboltoken");
    if symbol.is_empty() || token.is_empty() {
        return Err(AppError::input(
            "Pick the instrument from the search list so the symbol and token are filled.",
        ));
    }
    let qty = qty_of(v)?;
    let (price, trig) = price_fields(v, ordertype, side)?;
    let tag = s(v, "ordertag");
    if tag.chars().count() >= 20 {
        return Err(AppError::input(
            "The order tag must be fewer than 20 characters.",
        ));
    }
    let variety = if ordertype.starts_with("STOPLOSS") {
        "STOPLOSS"
    } else {
        "NORMAL"
    };
    let mut o = json!({
        "variety": variety,
        "tradingsymbol": symbol,
        "symboltoken": token,
        "transactiontype": side,
        "exchange": exchange,
        "ordertype": ordertype,
        "producttype": product,
        "duration": duration,
        "price": price_str(if ordertype.contains("MARKET") { 0.0 } else { price }),
        "squareoff": "0",
        "stoploss": "0",
        "quantity": qty.to_string(),
    });
    if ordertype.starts_with("STOPLOSS") {
        o["triggerprice"] = json!(price_str(trig));
    }
    if !tag.is_empty() {
        o["ordertag"] = json!(tag);
    }
    if let Some(d) = num(v, "disclosedquantity").filter(|d| *d > 0.0) {
        o["disclosedquantity"] = json!((d as u64).to_string());
    }
    if s(v, "scripconsent").eq_ignore_ascii_case("yes") {
        o["scripconsent"] = json!("yes");
    }
    Ok(o)
}

pub fn build_modify(v: &Value) -> Result<Value, AppError> {
    let orderid = s(v, "orderid");
    if orderid.is_empty() {
        return Err(AppError::input("Pick the order to modify."));
    }
    let exchange = pick(v, "exchange", &EXCHANGES, "Exchange")?;
    let ordertype = pick(v, "ordertype", &ORDER_TYPES, "Order type")?;
    let product = pick(v, "producttype", &PRODUCTS, "Product")?;
    let duration = pick(v, "duration", &["DAY", "IOC"], "Validity")?;
    let side = s(v, "transactiontype").to_uppercase();
    let side = if side == "BUY" || side == "SELL" {
        side
    } else {
        String::new()
    };
    let qty = qty_of(v)?;
    let (price, trig) = price_fields(v, ordertype, &side)?;
    // An existing order keeps its own variety (an after-market order stays AMO).
    let given = s(v, "variety").to_uppercase();
    let variety = if matches!(given.as_str(), "NORMAL" | "STOPLOSS" | "AMO" | "ROBO") {
        given
    } else if ordertype.starts_with("STOPLOSS") {
        "STOPLOSS".to_string()
    } else {
        "NORMAL".to_string()
    };
    let mut o = json!({
        "variety": variety,
        "orderid": orderid,
        "ordertype": ordertype,
        "producttype": product,
        "duration": duration,
        "price": price_str(if ordertype.contains("MARKET") { 0.0 } else { price }),
        "quantity": qty.to_string(),
        "tradingsymbol": s(v, "tradingsymbol"),
        "symboltoken": s(v, "symboltoken"),
        "exchange": exchange,
    });
    if ordertype.starts_with("STOPLOSS") {
        o["triggerprice"] = json!(price_str(trig));
    }
    Ok(o)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Value {
        json!({"exchange":"NFO","transactiontype":"SELL","ordertype":"LIMIT","producttype":"CARRYFORWARD",
               "duration":"DAY","tradingsymbol":"NIFTY30DEC2526000CE","symboltoken":"12345","quantity":"75","price":"120.5"})
    }

    #[test]
    fn limit_order_builds() {
        let b = build_place(&base()).unwrap();
        assert_eq!(b["variety"], "NORMAL");
        assert_eq!(b["price"], "120.50");
        assert_eq!(b["quantity"], "75");
    }

    #[test]
    fn limit_without_price_is_refused_in_plain_words() {
        let mut v = base();
        v["price"] = json!("");
        let e = build_place(&v).unwrap_err();
        assert!(e.message.contains("limit order needs a price"));
    }

    #[test]
    fn stoploss_market_needs_trigger_and_sets_variety() {
        let mut v = base();
        v["ordertype"] = json!("STOPLOSS_MARKET");
        assert!(build_place(&v).is_err());
        v["triggerprice"] = json!(150);
        let b = build_place(&v).unwrap();
        assert_eq!(b["variety"], "STOPLOSS");
        assert_eq!(b["triggerprice"], "150.00");
        assert_eq!(b["price"], "0.00");
    }

    #[test]
    fn sell_stoploss_limit_trigger_must_not_be_below_price() {
        let mut v = base();
        v["ordertype"] = json!("STOPLOSS_LIMIT");
        v["price"] = json!(100);
        v["triggerprice"] = json!(90);
        assert!(build_place(&v).is_err());
        v["triggerprice"] = json!(101);
        assert!(build_place(&v).is_ok());
    }

    #[test]
    fn modify_keeps_amo_variety() {
        let v = json!({"orderid":"1","exchange":"NFO","ordertype":"LIMIT","producttype":"INTRADAY","duration":"DAY",
                       "quantity":"65","price":"100","variety":"AMO"});
        assert_eq!(build_modify(&v).unwrap()["variety"], "AMO");
    }

    #[test]
    fn zero_quantity_refused() {
        let mut v = base();
        v["quantity"] = json!(0);
        assert!(build_place(&v).is_err());
    }
}
