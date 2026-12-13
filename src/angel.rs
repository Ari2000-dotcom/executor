//! Angel One SmartAPI client: login, token renewal, orders, funds, positions.
//! Request and response shapes follow https://smartapi.angelone.in/docs

use crate::errors::AppError;
use crate::gtt;
use crate::proxy::{self, Proxy};
use crate::totp;
use reqwest::Method;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::time::Duration;
use tokio::sync::{broadcast, watch, Mutex, RwLock};
use tokio::time::Instant;

/// Zerodha's side of this client. A child module, so it works on the same login, gates and event stream.
#[path = "kite.rs"]
pub mod kite;

/// Kotak Neo's side of this client.
#[path = "kotak.rs"]
pub mod kotak;

/// Error texts were written for Angel One; say the name of the broker the account is with.
pub fn words(mut e: AppError, broker: &str) -> AppError {
    let fix = |t: &str| {
        t.replace("Angel One", broker)
            .replace("SmartAPI", "the broker's API")
    };
    e.title = fix(&e.title);
    e.message = fix(&e.message);
    e.hint = fix(&e.hint);
    e
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Debug)]
pub enum Broker {
    #[default]
    Angel,
    Kite,
    Kotak,
}

impl Broker {
    pub fn parse(s: &str) -> Self {
        match s.trim().to_lowercase().as_str() {
            "kite" | "zerodha" => Broker::Kite,
            "kotak" | "neo" => Broker::Kotak,
            _ => Broker::Angel,
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Broker::Angel => "angel",
            Broker::Kite => "kite",
            Broker::Kotak => "kotak",
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Broker::Angel => "Angel One",
            Broker::Kite => "Zerodha",
            Broker::Kotak => "Kotak Neo",
        }
    }
}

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
    /// Kite only
    pub api_secret: String,
    /// Kotak Neo only
    pub mobile: String,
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

/// "No more than `limit` calls in any `window`". Angel One allows 9 order calls per second: 9 in 1.1 seconds leaves
/// a little room for the two clocks not agreeing.
/// Unlike a fixed pause between calls, a single order never waits and a burst (split orders) goes out at once.
pub struct SlidingGate {
    sent: Mutex<VecDeque<Instant>>,
    limit: usize,
    window: Duration,
    /// protective calls waiting: a new entry does not take a free place while one of these wants it
    urgent: AtomicUsize,
}

/// Counts one protective call as waiting until it has its place, or is given up.
struct Waiting<'a>(&'a AtomicUsize);
impl Drop for Waiting<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl SlidingGate {
    fn new(limit: usize, window_ms: u64) -> Self {
        Self {
            sent: Mutex::new(VecDeque::new()),
            limit,
            window: Duration::from_millis(window_ms),
            urgent: AtomicUsize::new(0),
        }
    }
    pub async fn wait(&self) {
        self.take(false).await
    }
    /// For stop losses, exits, changes and cancels: ahead of any new entry that is waiting.
    pub async fn wait_first(&self) {
        self.urgent.fetch_add(1, Ordering::SeqCst);
        let _waiting = Waiting(&self.urgent);
        self.take(true).await
    }
    async fn take(&self, first: bool) {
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
                let held_back = !first && self.urgent.load(Ordering::SeqCst) > 0;
                if q.len() < self.limit && !held_back {
                    q.push_back(now);
                    return;
                }
                match q.front() {
                    Some(oldest) if q.len() >= self.limit => {
                        self.window.saturating_sub(now.duration_since(*oldest))
                            + Duration::from_millis(2)
                    }
                    _ => Duration::from_millis(2),
                }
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

/// The broker client of one account. Named for Angel One, which came first; `broker` says which it speaks to.
pub struct Angel {
    pub broker: Broker,
    /// Kotak Neo only: the price and order feed addresses its login gave
    pub urls: RwLock<(String, String)>,
    /// the account's id, used to keep a Kite login across restarts
    pub account: String,
    http: reqwest::Client,
    /// this account's own connection, used once it has been warmed, so its order does not queue for one
    own: reqwest::Client,
    warmed: std::sync::atomic::AtomicBool,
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
    /// the last order book read, shared by everything that only wants to see how orders are getting on
    recent_book: Mutex<Option<(Instant, Value)>>,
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

fn new_http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .build()
        .expect("http client")
}

/// The pool shared by accounts that are not kept warm: they reuse whatever connections are already open.
fn shared_http() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT.get_or_init(new_http).clone()
}

/// This computer's own address and network card, looked up once however many accounts there are.
fn this_computer() -> (String, String) {
    static FOUND: std::sync::OnceLock<(String, String)> = std::sync::OnceLock::new();
    FOUND
        .get_or_init(|| {
            let ip = std::env::var("ANGEL_LOCAL_IP")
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
            (ip, mac)
        })
        .clone()
}

/// A tag no other order has, so an order whose reply was lost can be found in the order book. It replaces only
/// an empty tag or the app's own "sl" and "exit"; a tag typed by the user is left alone and gives None.
/// Letters and digits only, and under 20 of them: the limits of all three brokers.
fn unique_tag(given: &str) -> Option<String> {
    static COUNT: AtomicU16 = AtomicU16::new(0);
    let kind = match given {
        "" => "ex",
        "sl" | "exit" => given,
        _ => return None,
    };
    let now = chrono::Utc::now().timestamp_millis();
    let n = COUNT.fetch_add(1, Ordering::Relaxed);
    Some(format!("{kind}{now:x}{n:04x}"))
}

/// The one order in the book carrying this tag, if there is exactly one and it is the same side and quantity.
fn order_with_tag<'a>(book: &'a Value, tag: &str, sent: &Value) -> Option<&'a Value> {
    let mut found = book.as_array()?.iter().filter(|o| {
        s(o, "ordertag") == tag
            && s(o, "transactiontype") == s(sent, "transactiontype")
            && num(o, "quantity") == num(sent, "quantity")
            && !s(o, "orderid").is_empty()
    });
    let first = found.next()?;
    found.next().is_none().then_some(first)
}

/// A stop loss or an exit: it may use the part of the order allowance that new entries leave free.
pub fn is_protective(body: &Value) -> bool {
    let tag = s(body, "ordertag");
    tag.starts_with("sl") || tag.starts_with("exit")
}

impl Angel {
    /// A client that is already logged in to a pretend broker at `address`.
    #[cfg(test)]
    pub async fn pretend(address: String) -> Self {
        let mut angel = Angel::with_proxy(
            broadcast::channel(256).0,
            watch::channel(None).0,
            None,
            Broker::Angel,
            "test",
        );
        angel.base = address;
        *angel.creds.write().await = Some(Creds {
            api_key: "k".into(),
            api_secret: String::new(),
            client: "C".into(),
            pin: String::new(),
            totp_secret: None,
            mobile: String::new(),
        });
        *angel.session.write().await = Some(Session {
            jwt: "j".into(),
            refresh: "r".into(),
            feed: "f".into(),
            client: "C".into(),
            since: chrono::Local::now(),
        });
        angel
    }

    /// One client per Angel One account: each has its own proxy, login, rate gates and event stream.
    pub fn with_proxy(
        events: broadcast::Sender<String>,
        token_tx: watch::Sender<Option<String>>,
        proxy: Option<Proxy>,
        broker: Broker,
        account: &str,
    ) -> Self {
        let (local_ip, mac) = this_computer();
        let base = std::env::var("ANGEL_BASE")
            .ok()
            .filter(|x| !x.is_empty())
            .unwrap_or_else(|| "https://apiconnect.angelone.in".into())
            .trim_end_matches('/')
            .to_string();
        let kite = broker == Broker::Kite;
        let base = if kite { kite::api_base() } else { base };
        // Kite allows 10 calls a second (quotes 1, history 3); Angel One's limits are tighter
        let gap = |angel: u64, kite_ms: u64| Gate::new(if kite { kite_ms } else { angel });
        Self {
            broker,
            urls: RwLock::new((String::new(), String::new())),
            account: account.to_string(),
            http: shared_http(),
            own: new_http(),
            warmed: std::sync::atomic::AtomicBool::new(false),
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
            recent_book: Mutex::new(None),
            gates: Gates {
                login: Gate::new(1100),
                orders: match broker {
                    Broker::Angel => SlidingGate::new(9, 1100),
                    Broker::Kite => SlidingGate::new(9, 1050),
                    Broker::Kotak => SlidingGate::new(8, 1050),
                },
                book: gap(1100, 120),
                trades: gap(1100, 120),
                positions: gap(1100, 120),
                holdings: gap(1100, 120),
                rms: gap(550, 350),
                profile: gap(350, 120),
                quote: gap(120, 1050),
            },
            events,
            token_tx,
        }
    }

    /// The connections this account sends on when it has no proxy.
    fn client(&self) -> &reqwest::Client {
        if self.warmed.load(std::sync::atomic::Ordering::Relaxed) {
            &self.own
        } else {
            &self.http
        }
    }

    /// Opens, or keeps open, a connection to the broker so the next order does not wait for one to be made.
    /// It sends no account details and asks for nothing.
    pub async fn warm(&self) {
        let (client, proxy_base) = match &self.proxy {
            Some(p) => match &p.client {
                Ok(c) => (c, Some(p.base.clone())),
                Err(_) => return,
            },
            None => (&self.own, None),
        };
        let base = match self.broker {
            Broker::Angel => proxy_base.unwrap_or_else(|| self.base.clone()),
            Broker::Kite => self.base.clone(),
            // Kotak names its server at login
            Broker::Kotak => match self.session_info().await {
                Some(s) => s.refresh,
                None => return,
            },
        };
        if client
            .head(base)
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok()
        {
            self.warmed
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
    }

    pub async fn detect_public_ip(&self) {
        if !self.public_ip.read().await.is_empty() {
            return;
        }
        // asked once for all accounts; if it fails, the next account tries again
        static FOUND: tokio::sync::OnceCell<String> = tokio::sync::OnceCell::const_new();
        let got = FOUND
            .get_or_try_init(|| async {
                let r = self
                    .http
                    .get("https://api.ipify.org")
                    .timeout(Duration::from_secs(5))
                    .send()
                    .await;
                let t = match r {
                    Ok(r) => r.text().await.unwrap_or_default().trim().to_string(),
                    Err(_) => String::new(),
                };
                if t.len() < 46 && !t.is_empty() {
                    Ok(t)
                } else {
                    Err(())
                }
            })
            .await;
        if let Ok(t) = got {
            *self.public_ip.write().await = t.clone();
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

    pub fn is_kite(&self) -> bool {
        self.broker == Broker::Kite
    }
    pub fn is_kotak(&self) -> bool {
        self.broker == Broker::Kotak
    }

    pub async fn api_secret(&self) -> Option<String> {
        self.creds
            .read()
            .await
            .as_ref()
            .map(|c| c.api_secret.clone())
            .filter(|s| !s.is_empty())
    }

    pub fn emit(&self, kind: &str, body: Value) {
        let mut o = body;
        o["type"] = json!(kind);
        let mut text = o.to_string();
        // messages are written for Angel One in one place; a Zerodha account says Zerodha
        if self.broker != Broker::Angel && kind != "order" {
            text = text.replace("Angel One", self.broker.name());
        }
        let _ = self.events.send(text);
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
            None => (
                self.client(),
                &self.base,
                self.public_ip.read().await.clone(),
            ),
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
        if self.is_kite() {
            return self.kite_prepare(creds).await;
        }
        if self.is_kotak() {
            return self.kotak_login(creds, totp_code).await;
        }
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
        if self.is_kite() {
            return self.kite_logout().await;
        }
        if self.is_kotak() {
            return self.kotak_logout().await;
        }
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
        if self.is_kite() {
            return self.kite_profile().await;
        }
        if self.is_kotak() {
            return self.kotak_funds().await;
        }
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
        if self.is_kite() {
            return self.kite_funds().await;
        }
        if self.is_kotak() {
            return self.kotak_funds().await;
        }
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

    /// The order book, read at most about once a second however many watchers ask: 24 stop loss watchers must not
    /// queue 24 reads.
    pub async fn order_book_recent(&self) -> Result<Value, AppError> {
        let asked = Instant::now();
        let mut held = self.recent_book.lock().await;
        if let Some((at, book)) = held.as_ref() {
            if *at >= asked || at.elapsed() < Duration::from_secs(1) {
                return Ok(book.clone());
            }
        }
        let at = Instant::now();
        let book = self.order_book().await?;
        *held = Some((at, book.clone()));
        Ok(book)
    }

    /// Opens up to this many connections at once, so a burst of orders does not wait for them to be made.
    pub async fn warm_many(&self, n: usize) {
        futures_util::future::join_all((0..n).map(|_| self.warm())).await;
    }

    pub async fn order_book(&self) -> Result<Value, AppError> {
        if self.is_kite() {
            return self.kite_orders().await;
        }
        if self.is_kotak() {
            return self.kotak_orders().await;
        }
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
        if self.is_kite() {
            return self.kite_trades().await;
        }
        if self.is_kotak() {
            return self.kotak_trades().await;
        }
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
        if self.is_kite() {
            return self.kite_positions().await;
        }
        if self.is_kotak() {
            return self.kotak_positions().await;
        }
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
        if self.is_kite() {
            return self.kite_holdings().await;
        }
        if self.is_kotak() {
            return self.kotak_holdings().await;
        }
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
        if self.is_kite() {
            return self.kite_gtt_rules().await;
        }
        if self.is_kotak() {
            return Ok(json!([])); // Kotak Neo's API has no GTT
        }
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
        if self.is_kite() {
            return self.kite_gtt_details(id).await;
        }
        if self.is_kotak() {
            return Err(kotak::no_gtt());
        }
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
        if self.is_kite() {
            return self.kite_gtt_write(what, body).await;
        }
        if self.is_kotak() {
            return Err(kotak::no_gtt());
        }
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
        if self.is_kite() {
            return self.kite_convert(&body).await;
        }
        if self.is_kotak() {
            return Err(kotak::no_convert());
        }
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
        if self.is_kite() {
            return self.kite_order_history(unique_id).await;
        }
        if self.is_kotak() {
            return self.kotak_history(unique_id).await;
        }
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

    /// Best bid, best ask and last price for several contracts `(exchange, token, symbol)`. Empty for a broker
    /// that is only asked for the last price.
    pub async fn depth(
        &self,
        wanted: &[(String, String, String)],
    ) -> Result<Vec<((String, String), crate::market::Quote)>, AppError> {
        let figure = |v: &Value| {
            v.as_f64()
                .or_else(|| v.as_str().and_then(|s| s.parse().ok()))
                .unwrap_or(0.0)
        };
        let quote = |v: &Value, last: &str| crate::market::Quote {
            bid: figure(&v["depth"]["buy"][0]["price"]),
            ask: figure(&v["depth"]["sell"][0]["price"]),
            last: figure(&v[last]),
        };
        let mut out = vec![];
        if self.is_kite() {
            let names: Vec<(String, String)> = wanted
                .iter()
                .map(|w| ("i".to_string(), format!("{}:{}", w.0, w.2)))
                .collect();
            self.gates.quote.wait().await;
            let d = self
                .kite(Method::GET, "/quote", &names, kite::Body::None)
                .await?;
            for w in wanted {
                let row = &d[format!("{}:{}", w.0, w.2)];
                if !row.is_null() {
                    out.push(((w.0.clone(), w.1.clone()), quote(row, "last_price")));
                }
            }
            return Ok(out);
        }
        if self.is_kotak() {
            return Ok(out);
        }
        // Angel One takes up to 50 contracts in one request
        for chunk in wanted.chunks(50) {
            let mut tokens: std::collections::BTreeMap<&str, Vec<&str>> = Default::default();
            for w in chunk {
                tokens.entry(&w.0).or_default().push(&w.1);
            }
            self.gates.quote.wait().await;
            let d = self
                .secure(
                    Method::POST,
                    "/rest/secure/angelbroking/market/v1/quote",
                    Some(json!({"mode": "FULL", "exchangeTokens": tokens})),
                )
                .await?["data"]
                .clone();
            for row in d["fetched"].as_array().into_iter().flatten() {
                out.push((
                    (s(row, "exchange"), s(row, "symbolToken")),
                    quote(row, "ltp"),
                ));
            }
        }
        Ok(out)
    }

    pub async fn ltp(&self, exchange: &str, symbol: &str, token: &str) -> Result<Value, AppError> {
        if self.is_kite() {
            return self.kite_ltp(exchange, symbol).await;
        }
        if self.is_kotak() {
            return self.kotak_ltp(exchange, token).await;
        }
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
    async fn take_order_turn(&self, protective: bool) {
        if protective {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
    }

    async fn spend(&self, protective: bool) -> Result<(), AppError> {
        // Kite: 400 a minute and 5000 a day. Angel One: 500 a minute and 1000 an hour.
        // Kotak Neo publishes no such counts; its own refusals are shown if there are any.
        if self.is_kotak() {
            return Ok(());
        }
        let (window, per_minute, per_window, span) = if self.is_kite() {
            (86_400, 400, 5000, "a day")
        } else {
            (3600, 500, 1000, "an hour")
        };
        let mut q = self.budget.lock().await;
        let now = std::time::Instant::now();
        while q
            .front()
            .map(|t| now.duration_since(*t) > Duration::from_secs(window))
            .unwrap_or(false)
        {
            q.pop_front();
        }
        let hour = q.len();
        let minute = q
            .iter()
            .filter(|t| now.duration_since(**t) <= Duration::from_secs(60))
            .count();
        // New entries stop early, so there is always room left to cancel, exit and place stop losses.
        let (spare_minute, spare_window) = if protective { (1, 2) } else { (25, 50) };
        if minute >= per_minute - spare_minute || hour >= per_window - spare_window {
            let (what, used, limit, wait) = if minute >= per_minute - spare_minute {
                ("a minute", minute, per_minute, 60)
            } else {
                (span, hour, per_window, 600)
            };
            return Err(AppError::new(
                429, "ORDER_BUDGET", "Order limit reached",
                format!("{} allows {limit} order requests {what} (placing, modifying and cancelling together). {used} were used already.", self.broker.name()),
                &format!("Wait about {wait} seconds. Splitting big orders and cancelling use up this allowance quickly."),
            ));
        }
        q.push_back(now);
        Ok(())
    }

    /// Sends one order. When no usable answer comes back, the order book is searched for it. It is never sent twice.
    pub async fn place(&self, input: &Value) -> Result<Value, AppError> {
        let mut body = build_place(input)?;
        let tag = unique_tag(&s(&body, "ordertag"));
        if let Some(t) = &tag {
            body["ordertag"] = json!(t);
        }
        let lost = match self.send_order(input, &body).await {
            Ok(d) if !s(&d, "orderid").is_empty() => return Ok(d),
            Ok(_) => AppError::new(
                502,
                "BAD_REPLY",
                "No order number came back",
                "The order may or may not have reached the exchange.",
                "Do not send the order again yet. Open the Orders tab and check whether it is there first.",
            ),
            Err(e) if e.may_have_gone() => e,
            Err(e) => return Err(e),
        };
        let Some(tag) = tag else { return Err(lost) };
        match self.find_order(&tag, &body).await {
            Some(found) => Ok(found),
            None => Err(lost),
        }
    }

    /// Looks twice, because a new order can take a moment to show in the book. Finding nothing proves nothing,
    /// so the caller keeps its "may or may not have gone" answer.
    async fn find_order(&self, tag: &str, sent: &Value) -> Option<Value> {
        for wait in [500, 2000] {
            tokio::time::sleep(Duration::from_millis(wait)).await;
            let Ok(book) = self.order_book().await else {
                continue;
            };
            if let Some(o) = order_with_tag(&book, tag, sent) {
                let id = s(o, "orderid");
                self.emit(
                    "log",
                    json!({"level":"info","text": format!("The broker's reply was lost. Order {id} was found in the order book, so it was not sent again.")}),
                );
                return Some(json!({"orderid": id, "uniqueorderid": s(o, "uniqueorderid")}));
            }
        }
        None
    }

    async fn send_order(&self, input: &Value, body: &Value) -> Result<Value, AppError> {
        if self.is_kite() {
            return self.kite_place(body, input["amo"] == true).await;
        }
        if self.is_kotak() {
            return self.kotak_place(body, input["amo"] == true).await;
        }
        self.spend(is_protective(body)).await?;
        if is_protective(body) {
            self.gates.orders.wait_first().await;
        } else {
            self.gates.orders.wait().await;
        }
        let t0 = std::time::Instant::now();
        let v = self
            .secure(
                Method::POST,
                "/rest/secure/angelbroking/order/v1/placeOrder",
                Some(body.clone()),
            )
            .await?;
        let mut d = v["data"].clone();
        if d.is_object() {
            d["_ms"] = json!(t0.elapsed().as_millis() as u64); // time Angel One took to answer, spacing excluded
        }
        Ok(d)
    }

    pub async fn modify(&self, input: &Value) -> Result<Value, AppError> {
        self.modify_queued(input, true).await
    }

    /// A change that is not protective (re-pricing an entry) waits behind stop losses, exits and cancels, and
    /// leaves them their share of the minute's and the hour's order calls.
    pub async fn modify_queued(&self, input: &Value, protective: bool) -> Result<Value, AppError> {
        let mut body = build_modify(input)?;
        if self.is_kite() {
            body["variety"] = input["variety"].clone(); // Kite's own names, which build_modify does not keep
            return self.kite_modify(&body, protective).await;
        }
        if self.is_kotak() {
            body["variety"] = input["variety"].clone();
            return self.kotak_modify(&body, protective).await;
        }
        let first = s(&body, "variety");
        let mut first_err: Option<AppError> = None;
        for v in variety_tries(&first) {
            body["variety"] = json!(v);
            self.spend(protective).await?;
            self.take_order_turn(protective).await;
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
        if self.is_kite() {
            return self.kite_cancel(variety, orderid).await;
        }
        if self.is_kotak() {
            return self.kotak_cancel(variety, orderid).await;
        }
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
            self.spend(true).await?;
            self.gates.orders.wait_first().await;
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

// CDS and BCD (currency) are offered for Zerodha only: the Angel One instrument list leaves them out.
const EXCHANGES: [&str; 8] = ["NSE", "BSE", "NFO", "MCX", "BFO", "CDS", "BCD", "NCO"];
const PRODUCTS: [&str; 5] = ["DELIVERY", "CARRYFORWARD", "MARGIN", "INTRADAY", "BO"];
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
    // Angel One's bracket order: a limit entry that carries its own target and stop loss, each in points from the
    // price. (The documents name the fields only; points is what Angel One's forum answer shows.)
    if product == "BO" {
        if ordertype != "LIMIT" || duration != "DAY" {
            return Err(AppError::input(
                "A bracket order is a limit order, valid for the day.",
            ));
        }
        let target = num(v, "squareoff").unwrap_or(0.0);
        let stop = num(v, "stoploss").unwrap_or(0.0);
        if target <= 0.0 || stop <= 0.0 {
            return Err(AppError::input(
                "A bracket order needs a target and a stop loss, each in points from your price.",
            ));
        }
        if (side == "BUY" && stop >= price) || (side == "SELL" && target >= price) {
            return Err(AppError::input("Those points would put an exit at or below zero. They are a distance from your price, not a price."));
        }
        o["variety"] = json!("ROBO");
        o["squareoff"] = json!(price_str(target));
        o["stoploss"] = json!(price_str(stop));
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

    #[test]
    fn a_bracket_order_carries_its_target_and_stop_loss_in_points() {
        let mut o = json!({"exchange":"NSE","tradingsymbol":"X","symboltoken":"1","transactiontype":"BUY","ordertype":"LIMIT",
            "producttype":"BO","duration":"DAY","quantity":1,"price":"152.30","squareoff":"20","stoploss":"10"});
        let b = build_place(&o).unwrap();
        assert_eq!(
            (
                b["variety"].as_str(),
                b["squareoff"].as_str(),
                b["stoploss"].as_str()
            ),
            (Some("ROBO"), Some("20.00"), Some("10.00"))
        );
        o["stoploss"] = json!("0");
        assert!(build_place(&o).is_err());
        o["stoploss"] = json!("200");
        assert!(build_place(&o).is_err());
        o["stoploss"] = json!("10");
        o["ordertype"] = json!("MARKET");
        assert!(build_place(&o).is_err());
    }

    #[tokio::test]
    async fn a_stop_loss_takes_the_next_free_place_ahead_of_waiting_entries() {
        let gate = std::sync::Arc::new(SlidingGate::new(2, 100));
        gate.wait().await;
        gate.wait().await;
        let order = std::sync::Arc::new(std::sync::Mutex::new(vec![]));
        let run = |name: &'static str, first: bool| {
            let (gate, order) = (gate.clone(), order.clone());
            tokio::spawn(async move {
                if first {
                    gate.wait_first().await
                } else {
                    gate.wait().await
                }
                order.lock().unwrap().push(name);
            })
        };
        let entries = [
            run("entry", false),
            run("entry", false),
            run("entry", false),
        ];
        tokio::time::sleep(Duration::from_millis(20)).await;
        run("stop", true).await.unwrap();
        for e in entries {
            e.await.unwrap();
        }
        assert_eq!(order.lock().unwrap()[0], "stop");
    }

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

    /// A pretend broker whose answer to an order is unreadable. With `arrived`, the order is in its book anyway.
    async fn lost_reply(arrived: bool, tag: &str) -> (Result<Value, AppError>, usize, usize) {
        use axum::routing::{get, post};
        use std::sync::{Arc, Mutex as Std};
        let got: Arc<Std<Vec<Value>>> = Default::default();
        let reads: Arc<Std<usize>> = Default::default();
        let (g, g2, r) = (got.clone(), got.clone(), reads.clone());
        let app = axum::Router::new()
            .route(
                "/rest/secure/angelbroking/order/v1/placeOrder",
                post(move |axum::Json(b): axum::Json<Value>| async move {
                    g.lock().unwrap().push(b);
                    "gateway hiccup"
                }),
            )
            .route(
                "/rest/secure/angelbroking/order/v1/getOrderBook",
                get(move || async move {
                    *r.lock().unwrap() += 1;
                    let mut rows = g2.lock().unwrap().clone();
                    for o in &mut rows {
                        o["orderid"] = json!("A1");
                    }
                    if !arrived {
                        rows.clear();
                    }
                    axum::Json(json!({"status": true, "data": rows}))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let angel = Angel::pretend(address).await;
        let mut order = base();
        order["ordertag"] = json!(tag);
        let result = angel.place(&order).await;
        let sent = got.lock().unwrap().len();
        let looked = *reads.lock().unwrap();
        (result, sent, looked)
    }

    #[tokio::test]
    async fn a_lost_reply_is_found_in_the_book_and_not_sent_again() {
        for tag in ["", "sl", "exit"] {
            let (result, sent, _) = lost_reply(true, tag).await;
            assert_eq!(result.unwrap()["orderid"], "A1");
            assert_eq!(sent, 1);
        }
    }

    #[tokio::test]
    async fn an_order_not_in_the_book_stays_unsure() {
        let (result, sent, looked) = lost_reply(false, "").await;
        assert!(result.unwrap_err().may_have_gone());
        assert_eq!((sent, looked), (1, 2));
    }

    #[tokio::test]
    async fn a_typed_tag_is_left_alone_and_not_searched_for() {
        let (result, sent, looked) = lost_reply(true, "mytag").await;
        assert!(result.unwrap_err().may_have_gone());
        assert_eq!((sent, looked), (1, 0));
    }

    #[test]
    fn tags_are_unique_and_fit_every_broker() {
        let (a, b) = (unique_tag("exit").unwrap(), unique_tag("exit").unwrap());
        assert_ne!(a, b);
        assert!(a.len() < 20 && a.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[tokio::test]
    async fn a_used_up_allowance_still_lets_exits_and_stop_losses_go() {
        let angel = Angel::pretend(String::new()).await;
        for _ in 0..480 {
            angel
                .budget
                .lock()
                .await
                .push_back(std::time::Instant::now());
        }
        assert!(angel.spend(false).await.is_err());
        assert!(angel.spend(true).await.is_ok());
    }

    #[test]
    fn zero_quantity_refused() {
        let mut v = base();
        v["quantity"] = json!(0);
        assert!(build_place(&v).is_err());
    }
}
