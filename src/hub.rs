//! Many Angel One accounts in one Executor.
//!
//! Every account is its own `App`: its own client with its own proxy (Angel One ties an API key to one static IP),
//! login, order-update and price feeds, rate gates and duplicate-order guard. The accounts never share a session,
//! so a failure or a rate limit on one cannot touch another. Only the instrument list is shared.
//!
//! - `/api/...` and `/live` are the main account (the one in .env), as before.
//! - `/a/<id>/api/...` and `/a/<id>/live` are the same desk for any account.
//! - `/api/accounts` adds, edits, lists and removes accounts (saved in accounts.json).
//! - `/api/multi/place` sends one order to several accounts at once; `/api/multi/positions` reads them all.
//! - `/api/squareoff` says, after 3:25 PM, which accounts still hold something.

use crate::accounts::{self, AccountCfg};
use crate::angel::{kite, Angel, Broker, Creds};
use crate::basket;
use crate::errors::AppError;
use crate::money;
use crate::proxy::{Proxy, ProxyCfg};
use crate::screener;
use crate::{feed, ok, orderws, risk, scrips, App, R};
use axum::{
    body::Body,
    extract::{Path, Query, Request, State},
    http::StatusCode,
    response::{Html, IntoResponse, Redirect, Response},
    routing::{any, delete, get, post},
    Json, Router,
};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use std::time::Duration;
use tokio::sync::{broadcast, watch, RwLock};
use tower::ServiceExt;

/// What every account's desk reads: the instrument list.
#[derive(Clone)]
pub struct Shared {
    pub scrips: Arc<RwLock<Arc<Vec<scrips::Instr>>>>,
    pub index: Arc<RwLock<Arc<scrips::Index>>>,
    pub scrip_note: Arc<RwLock<String>>,
    pub kite: KiteList,
    pub kotak: KiteList,
}

/// Zerodha's and Kotak's instrument lists: their symbols and tokens differ from Angel One's.
#[derive(Clone)]
pub struct KiteList {
    pub scrips: Arc<RwLock<Arc<Vec<scrips::Instr>>>>,
    pub index: Arc<RwLock<Arc<scrips::Index>>>,
    pub note: Arc<RwLock<String>>,
    loaded: Arc<tokio::sync::Mutex<Option<chrono::NaiveDate>>>,
}

impl Default for KiteList {
    fn default() -> Self {
        Self {
            scrips: Arc::default(),
            index: Arc::default(),
            note: Arc::new(RwLock::new(
                "Log in to Zerodha to load its instrument list".into(),
            )),
            loaded: Arc::default(),
        }
    }
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            scrips: Arc::new(RwLock::new(Arc::new(vec![]))),
            index: Arc::new(RwLock::new(Arc::new(scrips::Index::new()))),
            scrip_note: Arc::new(RwLock::new("Loading the instrument list".into())),
            kite: KiteList::default(),
            kotak: KiteList {
                note: Arc::new(RwLock::new(
                    "Log in to Kotak Neo to load its instrument list".into(),
                )),
                ..Default::default()
            },
        }
    }
}

/// The account written in .env, as it always was. It may be empty: its login page then asks for everything.
pub fn main_cfg() -> AccountCfg {
    if Broker::parse(&crate::env("BROKER")) == Broker::Kite {
        return AccountCfg {
            id: "main".into(),
            label: "Main account".into(),
            broker: "kite".into(),
            api_key: crate::env("KITE_API_KEY"),
            api_secret: crate::env("KITE_API_SECRET"),
            client: crate::env("KITE_USER_ID").to_uppercase(),
            proxy: ProxyCfg::from_env(),
            ..Default::default()
        };
    }
    if Broker::parse(&crate::env("BROKER")) == Broker::Kotak {
        return AccountCfg {
            id: "main".into(),
            label: "Main account".into(),
            broker: "kotak".into(),
            api_key: crate::env("KOTAK_ACCESS_TOKEN"),
            client: crate::env("KOTAK_UCC").to_uppercase(),
            mobile: crate::env("KOTAK_MOBILE"),
            pin: crate::env("KOTAK_MPIN"),
            totp_secret: crate::env("KOTAK_TOTP_SECRET"),
            proxy: ProxyCfg::from_env(),
            ..Default::default()
        };
    }
    AccountCfg {
        id: "main".into(),
        label: "Main account".into(),
        api_key: crate::env("ANGEL_API_KEY"),
        client: crate::env("ANGEL_CLIENT_CODE").to_uppercase(),
        pin: crate::env("ANGEL_PIN"),
        totp_secret: crate::env("ANGEL_TOTP_SECRET"),
        proxy: ProxyCfg::from_env(),
        ..Default::default()
    }
}

/// Reads Zerodha's list once a day, using whichever Zerodha account is logged in.
async fn load_kite_list(
    client: Arc<Angel>,
    shared: Shared,
    mut tokens: watch::Receiver<Option<String>>,
) {
    loop {
        {
            let mut loaded = shared.kite.loaded.lock().await;
            let today = chrono::Local::now().date_naive();
            let logged_in = tokens.borrow().is_some();
            if *loaded != Some(today) && (logged_in || scrips::kite_fresh()) {
                let csv = if scrips::kite_fresh() {
                    std::fs::read_to_string(scrips::kite_path()).map_err(|e| e.to_string())
                } else {
                    *shared.kite.note.write().await =
                        "Loading the instrument list from Zerodha".into();
                    client
                        .kite_instrument_csv()
                        .await
                        .map_err(|e| format!("{}. {}", e.title, e.message))
                };
                match csv {
                    Ok(csv) => {
                        // the freeze quantities come from the Angel One list, so give that a moment to arrive
                        for _ in 0..60 {
                            if !shared.scrips.read().await.is_empty() {
                                break;
                            }
                            tokio::time::sleep(Duration::from_secs(1)).await;
                        }
                        let angel = shared.scrips.read().await.clone();
                        let _ = std::fs::create_dir_all("data");
                        if !scrips::kite_fresh() {
                            let _ = std::fs::write(scrips::kite_path(), &csv);
                        }
                        let list = scrips::parse_kite(&csv, &angel);
                        if list.is_empty() {
                            let _ = std::fs::remove_file(scrips::kite_path());
                            *shared.kite.note.write().await =
                                "Zerodha's instrument list could not be read".into();
                        } else {
                            tracing::info!(
                                "Zerodha instrument list ready: {} contracts",
                                list.len()
                            );
                            *shared.kite.index.write().await = Arc::new(scrips::build_index(&list));
                            *shared.kite.scrips.write().await = Arc::new(list);
                            shared.kite.note.write().await.clear();
                            *loaded = Some(today);
                        }
                    }
                    Err(e) => {
                        *shared.kite.note.write().await =
                            format!("Instrument search is not available: {e}")
                    }
                }
            }
        }
        tokio::select! {
            changed = tokens.changed() => if changed.is_err() { return },
            _ = tokio::time::sleep(Duration::from_secs(900)) => {}
        }
    }
}

/// Reads Kotak's instrument files once a day, using whichever Kotak account is logged in.
async fn load_kotak_list(
    client: Arc<Angel>,
    shared: Shared,
    mut tokens: watch::Receiver<Option<String>>,
) {
    loop {
        {
            let mut loaded = shared.kotak.loaded.lock().await;
            let today = chrono::Local::now().date_naive();
            let logged_in = tokens.borrow().is_some();
            let mut files = scrips::kotak_saved();
            if *loaded != Some(today) && (logged_in || !files.is_empty()) {
                if files.len() < 4 && logged_in {
                    *shared.kotak.note.write().await =
                        "Loading the instrument list from Kotak Neo".into();
                    match client.kotak_instrument_files().await {
                        Ok(fresh) => {
                            let _ = std::fs::create_dir_all("data");
                            for (seg, text) in &fresh {
                                let _ = std::fs::write(scrips::kotak_path(seg), text);
                            }
                            files = fresh;
                        }
                        Err(e) => {
                            *shared.kotak.note.write().await = format!(
                                "Instrument search is not available: {}. {}",
                                e.title, e.message
                            )
                        }
                    }
                }
                // the freeze quantities come from the Angel One list, so give that a moment to arrive
                for _ in 0..60 {
                    if !shared.scrips.read().await.is_empty() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                let angel = shared.scrips.read().await.clone();
                let list: Vec<scrips::Instr> = files
                    .iter()
                    .flat_map(|(seg, text)| scrips::parse_kotak(seg, text, &angel))
                    .collect();
                if !list.is_empty() {
                    tracing::info!("Kotak Neo instrument list ready: {} contracts", list.len());
                    *shared.kotak.index.write().await = Arc::new(scrips::build_index(&list));
                    *shared.kotak.scrips.write().await = Arc::new(list);
                    shared.kotak.note.write().await.clear();
                    // a part list read from disk before any login is used, but still fetched whole after one
                    if logged_in || files.len() >= 4 {
                        *loaded = Some(today);
                    }
                }
            }
        }
        tokio::select! {
            changed = tokens.changed() => if changed.is_err() { return },
            _ = tokio::time::sleep(Duration::from_secs(900)) => {}
        }
    }
}

/// Keeps connections to the brokers open, so an order does not spend time making one. Per broker, as many as
/// there are logged in accounts, up to WARM_CONNECTIONS (50; 0 turns this off).
async fn keep_warm(hub: std::sync::Weak<Hub>) {
    let most: usize = std::env::var("WARM_CONNECTIONS")
        .ok()
        .and_then(|v| v.trim().parse().ok())
        .unwrap_or(50);
    if most == 0 {
        return;
    }
    loop {
        tokio::time::sleep(Duration::from_secs(20)).await;
        let Some(h) = hub.upgrade() else { return };
        let apps: Vec<Arc<App>> = h
            .list
            .read()
            .await
            .values()
            .map(|e| e.app.clone())
            .collect();
        drop(h);
        let mut chosen: HashMap<&'static str, Vec<Arc<App>>> = HashMap::new();
        for app in apps {
            let of_broker = chosen.entry(app.angel.broker.id()).or_default();
            if of_broker.len() < most && app.angel.session_info().await.is_some() {
                of_broker.push(app);
            }
        }
        futures_util::future::join_all(chosen.values().flatten().map(|a| a.angel.warm())).await;
    }
}

/// Accounts that log in by themselves do so a few at a time: brokers refuse a flood of logins from one address.
static LOGINS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(10);
/// How many accounts are read at the same time when every account is asked for something.
const READS: usize = 50;

/// Builds one account's client and starts its background work: order updates, prices, proxy check, automatic login.
pub fn start_app(id: String, cfg: AccountCfg, shared: &Shared) -> Arc<App> {
    let (events, _) = broadcast::channel::<String>(256);
    let (token_tx, token_rx) = watch::channel::<Option<String>>(None);
    let broker = Broker::parse(&cfg.broker);
    let angel = Arc::new(Angel::with_proxy(
        events,
        token_tx,
        Proxy::from_cfg(&cfg.proxy),
        broker,
        &id,
    ));
    let ws_up = Arc::new(AtomicBool::new(false));
    let kite = broker == Broker::Kite;
    // which instrument list this account reads
    let (scrips, index, note) = match broker {
        Broker::Angel => (
            shared.scrips.clone(),
            shared.index.clone(),
            shared.scrip_note.clone(),
        ),
        Broker::Kite => (
            shared.kite.scrips.clone(),
            shared.kite.index.clone(),
            shared.kite.note.clone(),
        ),
        Broker::Kotak => (
            shared.kotak.scrips.clone(),
            shared.kotak.index.clone(),
            shared.kotak.note.clone(),
        ),
    };
    let app = Arc::new(App {
        id,
        cfg: cfg.clone(),
        angel: angel.clone(),
        ws_up: ws_up.clone(),
        feed: Arc::new(feed::FeedState::default()),
        recent: Mutex::new(vec![]),
        money: Default::default(),
        screen: Default::default(),
        market: Default::default(),
        basket: Default::default(),
        scrips,
        index,
        scrip_note: note,
        tasks: Mutex::new(vec![]),
    });
    let mut tasks = if kite {
        let restore = {
            let a = angel.clone();
            let creds = Creds {
                api_key: cfg.api_key.clone(),
                api_secret: cfg.api_secret.clone(),
                client: cfg.client.to_uppercase(),
                pin: String::new(),
                totp_secret: None,
                mobile: String::new(),
            };
            tokio::spawn(async move {
                if !creds.api_key.is_empty() && !creds.api_secret.is_empty() {
                    a.kite_restore(creds).await;
                }
            })
        };
        vec![
            restore,
            tokio::spawn(feed::run_kite(
                angel.clone(),
                app.feed.clone(),
                ws_up,
                token_rx.clone(),
            )),
            tokio::spawn(load_kite_list(angel.clone(), shared.clone(), token_rx)),
        ]
    } else if broker == Broker::Kotak {
        vec![
            tokio::spawn(orderws::run_kotak(angel.clone(), token_rx.clone(), ws_up)),
            tokio::spawn(feed::run_kotak(
                angel.clone(),
                app.feed.clone(),
                token_rx.clone(),
            )),
            tokio::spawn(load_kotak_list(angel.clone(), shared.clone(), token_rx)),
        ]
    } else {
        vec![
            tokio::spawn(orderws::run(angel.clone(), token_rx.clone(), ws_up)),
            tokio::spawn(feed::run(angel.clone(), app.feed.clone(), token_rx)),
        ]
    };
    tasks.push(tokio::spawn(money::keep(app.clone())));
    tasks.push(tokio::spawn(screener::keep(app.clone())));
    {
        let a = angel.clone();
        tasks.push(tokio::spawn(async move { a.detect_public_ip().await }));
    }
    if angel.proxy.is_some() {
        // checked at start and once a minute, so a dead proxy is seen before an order needs it
        let a = angel.clone();
        tasks.push(tokio::spawn(async move {
            loop {
                a.check_proxy().await;
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
        }));
    }
    if cfg.can_auto_login() {
        let a = angel.clone();
        tasks.push(tokio::spawn(async move {
            let creds = Creds {
                api_key: cfg.api_key.clone(),
                client: cfg.client.to_uppercase(),
                pin: cfg.pin.clone(),
                totp_secret: Some(cfg.totp_secret.clone()),
                api_secret: String::new(),
                mobile: cfg.mobile.clone(),
            };
            let _turn = LOGINS.acquire().await;
            match a.login(creds, None).await {
                Ok(()) => a.emit("log", json!({"level":"ok","text":"Logged in automatically."})),
                Err(e) => a.emit(
                    "log",
                    json!({"level":"error","text": format!("Automatic login failed: {}. {}", e.title, e.message)}),
                ),
            }
        }));
    }
    *app.tasks.lock().unwrap() = tasks;
    crate::resume_watches(&app);
    app
}

fn stop(app: &App) {
    for t in app.tasks.lock().unwrap().drain(..) {
        t.abort();
    }
}

struct Entry {
    cfg: AccountCfg,
    app: Arc<App>,
    router: Router,
}

fn entry(cfg: AccountCfg, app: Arc<App>) -> Entry {
    let router = crate::api_router().with_state(app.clone());
    Entry { cfg, app, router }
}

pub struct Hub {
    shared: Shared,
    file: PathBuf,
    list: RwLock<BTreeMap<String, Entry>>,
    /// the last square off check, and when it was made
    squared: tokio::sync::Mutex<Option<(std::time::Instant, Value)>>,
}

impl Hub {
    /// The main account plus every account saved in accounts.json.
    pub async fn start(main: Arc<App>, shared: Shared, file: PathBuf) -> Arc<Hub> {
        let mut list = BTreeMap::new();
        list.insert("main".to_string(), entry(main.cfg.clone(), main));
        for cfg in accounts::load(&file) {
            if cfg.id == "main" || list.contains_key(&cfg.id) {
                continue;
            }
            let app = start_app(cfg.id.clone(), cfg.clone(), &shared);
            list.insert(cfg.id.clone(), entry(cfg, app));
        }
        tracing::info!("{} account(s) ready", list.len());
        let hub = Arc::new(Hub {
            shared,
            file,
            list: RwLock::new(list),
            squared: Default::default(),
        });
        tokio::spawn(keep_warm(Arc::downgrade(&hub)));
        hub
    }

    /// Writes every account except "main" (which lives in .env).
    fn persist(&self, list: &BTreeMap<String, Entry>) -> Result<(), AppError> {
        let all: Vec<AccountCfg> = list
            .values()
            .filter(|e| e.cfg.id != "main")
            .map(|e| e.cfg.clone())
            .collect();
        accounts::save(&self.file, &all).map_err(|m| {
            AppError::new(
                500,
                "ACCOUNTS_FILE",
                "The account list could not be saved",
                m,
                "Check that the Executor folder is writable and the disk is not full.",
            )
        })
    }
}

pub fn router() -> Router<Arc<Hub>> {
    Router::new()
        .route("/api/accounts", get(list).post(upsert))
        .route("/api/accounts/{id}", delete(remove))
        .route("/api/accounts/{id}/remove", post(remove))
        .route("/api/multi/place", post(multi_place))
        .route("/api/screener", get(screen_all))
        .route("/api/multi/basket", post(multi_basket))
        .route("/api/multi/basket_check", post(multi_basket_check))
        .route("/api/multi/positions", get(multi_positions))
        .route("/api/squareoff", get(square_off))
        .route("/kite/login", get(kite_login))
        .route("/kite/callback", get(kite_callback))
        .route("/kite/postback", post(kite_postback))
        .route("/a/{id}/{*rest}", any(dispatch))
}

// ------------------------------------------------------------------ Zerodha login

async fn app_of(h: &Hub, id: Option<&String>) -> Result<Arc<App>, AppError> {
    let id = id
        .map(String::as_str)
        .filter(|x| !x.is_empty())
        .unwrap_or("main");
    h.list
        .read()
        .await
        .get(id)
        .map(|e| e.app.clone())
        .ok_or_else(|| AppError::input(format!("There is no account called \"{id}\".")))
}

fn page(title: &str, message: &str, go_back: bool) -> Response {
    let safe = |t: &str| {
        t.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let back = if go_back {
        "<meta http-equiv=\"refresh\" content=\"1; url=/\">"
    } else {
        ""
    };
    Html(format!(
        "<!doctype html>{back}<meta charset=\"utf-8\"><title>Executor</title><body style=\"font:15px Segoe UI,sans-serif;background:#1f1f1f;color:#ddd;padding:40px\"><h2>{}</h2><p>{}</p><p><a style=\"color:#4c9aff\" href=\"/\">Back to Executor</a></p></body>",
        safe(title),
        safe(message)
    ))
    .into_response()
}

/// Sends the browser to Zerodha's own login page for one account.
async fn kite_login(
    State(h): State<Arc<Hub>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let app = match app_of(&h, q.get("account")).await {
        Ok(a) => a,
        Err(e) => return e.into_response(),
    };
    match app
        .angel
        .api_key()
        .await
        .filter(|k| app.angel.is_kite() && k.chars().all(|c| c.is_ascii_alphanumeric()))
    {
        Some(key) => Redirect::temporary(&kite::login_url(&key, &app.id)).into_response(),
        None => page(
            "Zerodha login",
            "This account has no Kite API key yet. Press Log in in Executor first.",
            false,
        ),
    }
}

/// Where Zerodha sends the browser after the login. This address is the app's "redirect URL" on kite.trade.
async fn kite_callback(
    State(h): State<Arc<Hub>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let app = match app_of(&h, q.get("account")).await {
        Ok(a) => a,
        Err(e) => return e.into_response(),
    };
    let token = q.get("request_token").cloned().unwrap_or_default();
    if !app.angel.is_kite() || token.is_empty() {
        return page(
            "Zerodha login did not finish",
            "Zerodha sent no request token. Try logging in again.",
            false,
        );
    }
    match app.angel.kite_finish(&token).await {
        Ok(()) => {
            app.angel
                .emit("log", json!({"level":"ok","text":"Logged in to Zerodha."}));
            page("Logged in to Zerodha", "Taking you back to Executor.", true)
        }
        Err(e) => page(&e.title, &format!("{} {}", e.message, e.hint), false),
    }
}

/// Kite's order postback, for an app that has this server's public address as its postback URL. The checksum
/// proves it came from Zerodha. While the live feed is up it already reports the same, so this is the backup.
async fn kite_postback(State(h): State<Arc<Hub>>, Json(b): Json<Value>) -> Response {
    let user = crate::txt(&b, "user_id");
    let apps: Vec<Arc<App>> = h
        .list
        .read()
        .await
        .values()
        .map(|e| e.app.clone())
        .collect();
    for app in apps {
        if !app.angel.is_kite()
            || app
                .angel
                .session_info()
                .await
                .is_none_or(|s| s.client != user)
        {
            continue;
        }
        let Some(secret) = app.angel.api_secret().await else {
            continue;
        };
        let expected = kite::sha256_hex(&format!(
            "{}{}{secret}",
            crate::txt(&b, "order_id"),
            crate::txt(&b, "order_timestamp")
        ));
        if expected != crate::txt(&b, "checksum") {
            return StatusCode::FORBIDDEN.into_response();
        }
        if !app.ws_up.load(std::sync::atomic::Ordering::Relaxed) {
            orderws::kite_update(&app.angel, &b);
        }
        return StatusCode::OK.into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}

// ------------------------------------------------------------------ one order, both brokers

/// The broker and instrument an order was written for, found by its symbol.
async fn written_for(shared: &Shared, order: &Value) -> Option<(Broker, scrips::Instr)> {
    let (ex, symbol) = (
        crate::txt(order, "exchange"),
        crate::txt(order, "tradingsymbol"),
    );
    for (broker, list, index) in [
        (Broker::Angel, &shared.scrips, &shared.index),
        (Broker::Kite, &shared.kite.scrips, &shared.kite.index),
        (Broker::Kotak, &shared.kotak.scrips, &shared.kotak.index),
    ] {
        let all = list.read().await.clone();
        let idx = index.read().await.clone();
        if let Some(i) = scrips::find(&all, &idx, &ex, "", &symbol) {
            return Some((broker, i.clone()));
        }
    }
    None
}

/// Renames the order's instrument for an account of the other broker.
async fn translate(
    app: &App,
    source: Option<&(Broker, scrips::Instr)>,
    order: &mut Value,
) -> Result<(), AppError> {
    let Some((broker, one)) = source else {
        return Ok(());
    };
    if *broker == app.angel.broker {
        return Ok(());
    }
    let list = app.scrips.read().await.clone();
    let index = app.index.read().await.clone();
    let Some(same) = scrips::same_contract(one, &list, &index) else {
        return Err(AppError::input(format!(
            "{} was not found in the {} instrument list, so nothing was sent to this account.",
            one.symbol,
            app.angel.broker.name()
        )));
    };
    order["tradingsymbol"] = json!(same.symbol);
    order["symboltoken"] = json!(same.token);
    Ok(())
}

/// Passes a request for /a/<id>/<path> to that account's own desk as if it had asked for /<path>.
async fn dispatch(
    State(h): State<Arc<Hub>>,
    Path((id, rest)): Path<(String, String)>,
    req: Request<Body>,
) -> Response {
    let router = h.list.read().await.get(&id).map(|e| e.router.clone());
    let Some(router) = router else {
        return AppError::input(format!("There is no account called \"{id}\".")).into_response();
    };
    let query = req
        .uri()
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();
    let (mut parts, body) = req.into_parts();
    match format!("/{rest}{query}").parse() {
        Ok(uri) => parts.uri = uri,
        Err(_) => return AppError::input("That address is not valid.").into_response(),
    }
    match router.oneshot(Request::from_parts(parts, body)).await {
        Ok(r) => r.into_response(),
        Err(never) => match never {},
    }
}

async fn summary(e: &Entry) -> Value {
    let s = e.app.angel.session_info().await;
    let p = &e.cfg.proxy;
    json!({
        "id": e.cfg.id,
        "label": e.cfg.label,
        "client": e.cfg.client,
        "broker": e.app.angel.broker.id(),
        "apiKey": accounts::mask(&e.cfg.api_key),
        "hasSecret": !e.cfg.api_secret.is_empty(),
        "mobile": e.cfg.mobile,
        "hasPin": !e.cfg.pin.is_empty(),
        "totpAuto": !e.cfg.totp_secret.is_empty(),
        "main": e.cfg.id == "main",
        "loggedIn": s.is_some(),
        "since": s.as_ref().map(|s| s.since.format("%d %b %H:%M").to_string()),
        "wsConnected": e.app.ws_up.load(std::sync::atomic::Ordering::Relaxed),
        "proxy": {
            "set": !p.address.trim().is_empty(),
            "address": p.address,
            "user": p.user,
            "hasPass": !p.pass.is_empty(),
            "ip": p.ip,
            "base": p.base,
            "all": p.all,
            "status": match &e.app.angel.proxy {
                Some(x) => x.status().await,
                None => Value::Null,
            },
        },
    })
}

async fn list(State(h): State<Arc<Hub>>) -> R {
    let list = h.list.read().await;
    let mut out = vec![];
    for e in list.values() {
        out.push(summary(e).await);
    }
    ok(json!(out))
}

/// Add an account, or change one when its id (or the same label) already exists. A secret left blank keeps
/// the saved one, so the page never has to receive a PIN or TOTP secret back.
async fn upsert(State(h): State<Arc<Hub>>, Json(mut b): Json<AccountCfg>) -> R {
    b.label = b.label.trim().to_string();
    b.client = b.client.trim().to_uppercase();
    b.api_key = b.api_key.trim().to_string();
    b.pin = b.pin.trim().to_string();
    let broker = Broker::parse(&b.broker);
    b.broker = broker.id().to_string();
    b.api_secret = b.api_secret.trim().to_string();
    b.mobile = b.mobile.trim().replace(' ', "");
    b.totp_secret = b.totp_secret.trim().replace(' ', "");
    b.proxy.address = b.proxy.address.trim().to_string();
    if b.id.trim().is_empty() {
        let from = if b.label.is_empty() {
            &b.client
        } else {
            &b.label
        };
        b.id = accounts::slug(from);
    }
    b.id = accounts::slug(&b.id);
    if b.id.is_empty() {
        return Err(AppError::input("Give the account a name."));
    }
    if b.id == "main" {
        return Err(AppError::input(
            "\"main\" is the account in the .env file and cannot be changed here. Pick another name.",
        ));
    }
    if b.label.is_empty() {
        b.label = b.client.clone();
    }
    let mut list = h.list.write().await;
    if let Some(old) = list.get(&b.id) {
        let o = &old.cfg;
        if b.api_key.is_empty() {
            b.api_key = o.api_key.clone();
        }
        if b.pin.is_empty() {
            b.pin = o.pin.clone();
        }
        if b.api_secret.is_empty() {
            b.api_secret = o.api_secret.clone();
        }
        if b.mobile.is_empty() {
            b.mobile = o.mobile.clone();
        }
        if b.totp_secret.is_empty() {
            b.totp_secret = o.totp_secret.clone();
        }
        if b.proxy.pass.is_empty() && b.proxy.user == o.proxy.user {
            b.proxy.pass = o.proxy.pass.clone();
        }
    }
    if b.client.is_empty() {
        return Err(AppError::input("The client code is empty."));
    }
    if b.api_key.is_empty() {
        return Err(AppError::input(
            "The API key is empty. Paste the key from the SmartAPI portal.",
        ));
    }
    if broker == Broker::Kotak && b.mobile.is_empty() {
        return Err(AppError::input("The mobile number is empty."));
    }
    if broker != Broker::Kite && b.pin.is_empty() {
        return Err(AppError::input("The PIN is empty."));
    }
    if broker == Broker::Kite && b.api_secret.is_empty() {
        return Err(AppError::input(
            "The API secret is empty. Paste it from your app on kite.trade.",
        ));
    }
    // Two accounts must not be the same client code: they would fight over one login and one order feed.
    if let Some(other) = list.values().find(|e| {
        e.cfg.id != b.id
            && !e.cfg.client.is_empty()
            && e.cfg.client == b.client
            && Broker::parse(&e.cfg.broker) == broker
    }) {
        return Err(AppError::input(format!(
            "Client code {} is already added as \"{}\".",
            b.client, other.cfg.label
        )));
    }
    // Settings that can never work are refused now, not when an order needs the proxy.
    if let Some(p) = Proxy::from_cfg(&b.proxy) {
        if let Err(m) = &p.client {
            return Err(AppError::input(
                m.replace("ANGEL_PROXY_USER", "the proxy user name")
                    .replace("ANGEL_PROXY_PASS", "the proxy password")
                    .replace("ANGEL_PROXY", "The proxy address"),
            ));
        }
    }
    if let Some(old) = list.remove(&b.id) {
        stop(&old.app);
    }
    let app = start_app(b.id.clone(), b.clone(), &h.shared);
    let e = entry(b.clone(), app);
    let shown = summary(&e).await;
    list.insert(b.id.clone(), e);
    h.persist(&list)?;
    ok(shown)
}

async fn remove(State(h): State<Arc<Hub>>, Path(id): Path<String>) -> R {
    if id == "main" {
        return Err(AppError::input(
            "The main account is set in the .env file and cannot be removed here.",
        ));
    }
    let mut list = h.list.write().await;
    let Some(old) = list.remove(&id) else {
        return Err(AppError::input(format!(
            "There is no account called \"{id}\"."
        )));
    };
    stop(&old.app);
    h.persist(&list)?;
    ok(json!({"removed": id}))
}

#[derive(Deserialize)]
struct MultiPlace {
    /// account ids
    accounts: Vec<String>,
    /// the order, in the same shape /api/order/place takes
    order: Value,
    #[serde(default)]
    sl: Option<Value>,
    /// quantity per account, when it should differ from order.quantity
    #[serde(default)]
    qty: HashMap<String, u64>,
    #[serde(default)]
    allow_duplicate: bool,
}

/// Milliseconds since `from`, to a tenth.
fn millis(from: std::time::Instant) -> f64 {
    (from.elapsed().as_micros() as f64 / 100.0).round() / 10.0
}

/// Sends one order to several accounts at the same moment. Each account sends through its own proxy and its own
/// rate gate, and each one answers on its own: one account failing does not stop or undo the others.
async fn multi_place(State(h): State<Arc<Hub>>, Json(b): Json<MultiPlace>) -> R {
    let began = std::time::Instant::now();
    let mut ids: Vec<String> = vec![];
    for id in &b.accounts {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    if ids.is_empty() {
        return Err(AppError::input("Pick at least one account."));
    }
    // Nothing is sent if any name is unknown, so a typo cannot send to only some of the accounts.
    let mut jobs = vec![];
    {
        let list = h.list.read().await;
        for id in &ids {
            let Some(e) = list.get(id) else {
                return Err(AppError::input(format!(
                    "There is no account called \"{id}\"."
                )));
            };
            jobs.push((id.clone(), e.cfg.label.clone(), e.app.clone()));
        }
    }
    let source = written_for(&h.shared, &b.order).await;
    // What each broker calls this contract is looked up once per broker, not once per account: the search goes
    // through the whole instrument list.
    let mut names: HashMap<&'static str, Result<(Value, Value), Value>> = HashMap::new();
    for (_, _, app) in &jobs {
        let broker = app.angel.broker.id();
        if names.contains_key(broker) {
            continue;
        }
        let mut order = b.order.clone();
        let found = match translate(app, source.as_ref(), &mut order).await {
            Ok(()) => Ok((order["tradingsymbol"].clone(), order["symboltoken"].clone())),
            Err(e) => Err(crate::err_json(&e)),
        };
        names.insert(broker, found);
    }
    // Each order runs as its own task: they use every processor core, and one that has started is still sent if
    // the browser goes away half way.
    let running: Vec<_> = jobs
        .into_iter()
        .map(|(id, label, app)| {
            let name = names[app.angel.broker.id()].clone();
            let mut order = b.order.clone();
            if let Some(q) = b.qty.get(&id) {
                order["quantity"] = json!(q);
            }
            if let Some(sl) = &b.sl {
                order["sl"] = sl.clone();
            }
            if b.allow_duplicate {
                order["allow_duplicate"] = json!(true);
            }
            let (who, called) = (id.clone(), label.clone());
            let task = tokio::spawn(async move {
                // how long this computer took before the order was on its way to the broker
                let handed = millis(began);
                let mut result = match name {
                    Err(e) => json!({"account": who, "label": called, "ok": false, "error": e}),
                    Ok((symbol, token)) => {
                        order["tradingsymbol"] = symbol;
                        order["symboltoken"] = token;
                        match crate::place(State(app), Json(order)).await {
                            Ok(Json(v)) => json!({"account": who, "label": called, "ok": true, "data": v["data"].clone()}),
                            Err(e) => json!({"account": who, "label": called, "ok": false, "error": crate::err_json(&e)}),
                        }
                    }
                };
                result["handed_ms"] = json!(handed);
                result["done_ms"] = json!(millis(began));
                result
            });
            (id, label, task)
        })
        .collect();
    let mut results = Vec::with_capacity(running.len());
    for (id, label, task) in running {
        results.push(task.await.unwrap_or_else(|_| {
            json!({"account": id, "label": label, "ok": false, "error": {"title": "Result unknown", "message": "The order may or may not have been sent. Check this account's order book."}})
        }));
    }
    let sent = results.iter().filter(|r| r["ok"] == true).count();
    let slowest = |key: &str| {
        results
            .iter()
            .filter_map(|r| r[key].as_f64())
            .fold(0.0, f64::max)
    };
    let (ours, all) = (slowest("handed_ms"), slowest("done_ms"));
    tracing::info!(
        "order to {} account(s): handed to the brokers within {ours} ms, last reply after {all} ms",
        results.len()
    );
    ok(
        json!({"results": results, "sent": sent, "failed": results.len() - sent, "our_ms": ours, "all_ms": all}),
    )
}

#[derive(Deserialize)]
struct MultiBasket {
    /// account ids
    accounts: Vec<String>,
    /// the legs, each in the same shape /api/order/place takes
    orders: Vec<Value>,
}

async fn multi_basket(State(h): State<Arc<Hub>>, Json(b): Json<MultiBasket>) -> R {
    basket_to_accounts(h, b, true).await
}

/// The margin of every chosen account for this basket, asked ahead of Send. Sends nothing.
async fn multi_basket_check(State(h): State<Arc<Hub>>, Json(b): Json<MultiBasket>) -> R {
    basket_to_accounts(h, b, false).await
}

/// The same basket to several accounts at the same moment. Each account has its own margin check, order queue and
/// buys-before-sells: one that is short or fails does not stop the others.
async fn basket_to_accounts(h: Arc<Hub>, b: MultiBasket, send: bool) -> R {
    let mut ids: Vec<String> = vec![];
    for id in &b.accounts {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    if ids.is_empty() || b.orders.is_empty() {
        return Err(AppError::input("Pick at least one account and one order."));
    }
    let mut jobs = vec![];
    {
        let list = h.list.read().await;
        for id in &ids {
            let Some(e) = list.get(id) else {
                return Err(AppError::input(format!(
                    "There is no account called \"{id}\"."
                )));
            };
            jobs.push((id.clone(), e.cfg.label.clone(), e.app.clone()));
        }
    }
    let mut sources = Vec::with_capacity(b.orders.len());
    for order in &b.orders {
        sources.push(written_for(&h.shared, order).await);
    }
    // the legs as each broker names them, worked out once per broker
    let mut named: HashMap<&'static str, Result<Vec<Value>, Value>> = HashMap::new();
    for (_, _, app) in &jobs {
        let broker = app.angel.broker.id();
        if named.contains_key(broker) {
            continue;
        }
        let mut orders = b.orders.clone();
        let mut failed = None;
        for (order, source) in orders.iter_mut().zip(&sources) {
            if let Err(e) = translate(app, source.as_ref(), order).await {
                failed = Some(crate::err_json(&e));
                break;
            }
        }
        named.insert(broker, failed.map_or(Ok(orders), Err));
    }
    let running: Vec<_> = jobs
        .into_iter()
        .map(|(id, label, app)| {
            let orders = named[app.angel.broker.id()].clone();
            let (who, called) = (id.clone(), label.clone());
            let task = tokio::spawn(async move {
                let failed = |e: Value| json!({"account": who, "label": called, "ok": false, "error": e});
                let orders = match orders {
                    Ok(orders) => orders,
                    Err(e) => return failed(e),
                };
                let body = Json(basket::Body { orders });
                let answer = if send { basket::send(State(app), body).await } else { basket::check(State(app), body).await };
                match answer {
                    Ok(Json(v)) => json!({"account": who, "label": called, "ok": true, "data": v["data"].clone()}),
                    Err(e) => failed(crate::err_json(&e)),
                }
            });
            (id, label, task)
        })
        .collect();
    let mut results = Vec::with_capacity(running.len());
    for (id, label, task) in running {
        results.push(task.await.unwrap_or_else(|_| {
            json!({"account": id, "label": label, "ok": false, "error": {"code": "UNKNOWN", "title": "Result unknown", "message": "Orders may or may not have been sent. Check this account's order book."}})
        }));
    }
    ok(json!({"results": results}))
}

/// Every account's positions side by side. Accounts that are not logged in are reported, not hidden.
async fn multi_positions(State(h): State<Arc<Hub>>) -> R {
    let apps: Vec<(String, String, Arc<App>)> = h
        .list
        .read()
        .await
        .values()
        .map(|e| (e.cfg.id.clone(), e.cfg.label.clone(), e.app.clone()))
        .collect();
    let results: Vec<Value> = futures_util::stream::iter(apps.into_iter().map(|(id, label, app)| async move {
        if app.angel.session_info().await.is_none() {
            return json!({"account": id, "label": label, "ok": false, "loggedIn": false});
        }
        match crate::positions(State(app)).await {
            Ok(Json(v)) => json!({"account": id, "label": label, "ok": true, "loggedIn": true, "data": v["data"].clone()}),
            Err(e) => json!({"account": id, "label": label, "ok": false, "loggedIn": true, "error": crate::err_json(&e)}),
        }
    }))
    .buffered(READS)
    .collect()
    .await;
    ok(json!(results))
}

/// What the stop loss screener last saw on every account. Nothing is asked of any broker here.
async fn screen_all(State(h): State<Arc<Hub>>) -> R {
    let list = h.list.read().await;
    let only = list.len() == 1;
    let mut out = vec![];
    for e in list.values() {
        // an empty main account next to saved ones is not an account anyone trades
        if !only && e.cfg.id == "main" && e.cfg.client.is_empty() {
            continue;
        }
        let mut row = e.app.screen.snapshot();
        row["account"] = json!(e.cfg.id);
        row["label"] = json!(e.cfg.label);
        row["loggedIn"] = json!(e.app.angel.session_info().await.is_some());
        out.push(row);
    }
    ok(json!(out))
}

/// One account's positions, or why they could not be read; nothing for an account nobody uses.
type Read = Option<(String, String, Result<Value, String>)>;

/// After 3:25 PM every account has to be flat. Lists what is still open in each of them, and names the
/// accounts that could not be read, because "not checked" must never look like "flat".
async fn square_off(State(h): State<Arc<Hub>>) -> R {
    if !risk::square_off_due(chrono::Utc::now()) {
        return ok(json!({"due": false, "checked": 0, "open": [], "unchecked": []}));
    }
    // The page asks every few seconds. With many accounts, one answer serves for half a minute, and pages that
    // ask while it is being read wait for that same answer.
    let mut last = h.squared.lock().await;
    let many = h.list.read().await.len() > READS;
    if let Some((at, v)) = last.as_ref() {
        if many && at.elapsed() < Duration::from_secs(30) {
            return ok(v.clone());
        }
    }
    let apps: Vec<(String, String, bool, Arc<App>)> = {
        let list = h.list.read().await;
        let only = list.len() == 1;
        list.values()
            .map(|e| {
                // an empty main account next to saved ones is not an account anyone trades
                let used = only || e.cfg.id != "main" || !e.cfg.client.is_empty();
                (e.cfg.id.clone(), e.cfg.label.clone(), used, e.app.clone())
            })
            .collect()
    };
    let results: Vec<Read> =
        futures_util::stream::iter(apps.into_iter().map(|(id, label, used, app)| async move {
            if app.angel.session_info().await.is_none() {
                return used.then(|| (id, label, Err("Not logged in.".to_string())));
            }
            let read = app.angel.positions().await.map_err(|e| {
                let v = crate::err_json(&e);
                format!(
                    "{}. {}",
                    v["title"].as_str().unwrap_or("Positions could not be read"),
                    v["message"].as_str().unwrap_or("")
                )
            });
            Some((id, label, read))
        }))
        .buffered(READS)
        .collect()
        .await;
    let (mut open, mut unchecked, mut checked) = (vec![], vec![], 0);
    for (id, label, read) in results.into_iter().flatten() {
        match read {
            Ok(v) => {
                checked += 1;
                for mut p in risk::not_flat(v.as_array().map(Vec::as_slice).unwrap_or_default()) {
                    p["account"] = json!(id);
                    p["label"] = json!(label);
                    open.push(p);
                }
            }
            Err(reason) => unchecked.push(json!({"account": id, "label": label, "reason": reason})),
        }
    }
    let answer = json!({"due": true, "checked": checked, "open": open, "unchecked": unchecked});
    *last = Some((std::time::Instant::now(), answer.clone()));
    ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(id: &str, client: &str) -> AccountCfg {
        AccountCfg {
            id: id.into(),
            label: id.to_uppercase(),
            api_key: "key".into(),
            client: client.into(),
            pin: "1234".into(),
            ..Default::default()
        }
    }

    async fn test_hub() -> (Router, Arc<Hub>) {
        let shared = Shared::default();
        let main = start_app("main".into(), main_cfg(), &shared);
        let file = std::env::temp_dir().join(format!(
            "exec-hub-{}-{:?}.json",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_file(&file);
        let hub = Hub::start(main.clone(), shared, file).await;
        let app = crate::api_router()
            .with_state(main)
            .merge(router().with_state(hub.clone()));
        (app, hub)
    }

    async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> Value {
        let mut rb = Request::builder().method(method).uri(uri);
        let body = match body {
            Some(b) => {
                rb = rb.header("content-type", "application/json");
                Body::from(b.to_string())
            }
            None => Body::empty(),
        };
        let r = app.clone().oneshot(rb.body(body).unwrap()).await.unwrap();
        let bytes = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    }

    #[tokio::test]
    async fn each_account_answers_on_its_own_address() {
        let (app, _h) = test_hub().await;
        let a = call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("rahul", "R100")).unwrap()),
        )
        .await;
        assert_eq!(a["ok"], true, "{a}");
        assert_eq!(a["data"]["id"], "rahul");
        assert_eq!(a["data"]["apiKey"], "••••");
        call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("priya", "P200")).unwrap()),
        )
        .await;
        let s = call(&app, "GET", "/a/rahul/api/session", None).await;
        assert_eq!(s["data"]["account"]["id"], "rahul");
        assert_eq!(s["data"]["client"], Value::Null); // not logged in
        let s = call(&app, "GET", "/a/priya/api/session", None).await;
        assert_eq!(s["data"]["account"]["id"], "priya");
        let m = call(&app, "GET", "/api/session", None).await;
        assert_eq!(m["data"]["account"]["id"], "main");
        let missing = call(&app, "GET", "/a/ghost/api/session", None).await;
        assert_eq!(missing["ok"], false);
    }

    #[tokio::test]
    async fn the_same_client_code_cannot_be_added_twice_and_secrets_never_come_back() {
        let (app, _h) = test_hub().await;
        call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("one", "C1")).unwrap()),
        )
        .await;
        let dup = call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("two", "C1")).unwrap()),
        )
        .await;
        assert_eq!(dup["ok"], false);
        let list = call(&app, "GET", "/api/accounts", None).await;
        let text = list.to_string();
        assert!(
            !text.contains("1234"),
            "the PIN must not be returned: {text}"
        );
        // editing with blank secrets keeps the saved ones
        let mut edit = cfg("one", "C1");
        edit.pin = String::new();
        edit.api_key = String::new();
        edit.label = "Renamed".into();
        let r = call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(edit).unwrap()),
        )
        .await;
        assert_eq!(r["ok"], true, "{r}");
        assert_eq!(r["data"]["label"], "Renamed");
        assert_eq!(r["data"]["hasPin"], true);
    }

    #[tokio::test]
    async fn a_bad_proxy_is_refused_when_the_account_is_saved() {
        let (app, _h) = test_hub().await;
        let mut c = cfg("px", "P1");
        c.proxy.address = "ftp://nope".into();
        let r = call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(c).unwrap()),
        )
        .await;
        assert_eq!(r["ok"], false);
    }

    #[tokio::test]
    async fn one_order_to_several_accounts_reports_each_account_separately() {
        let (app, _h) = test_hub().await;
        call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("a", "A1")).unwrap()),
        )
        .await;
        call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("b", "B1")).unwrap()),
        )
        .await;
        let order = json!({"exchange":"MCX","symboltoken":"1","tradingsymbol":"CRUDEOIL","transactiontype":"BUY",
            "ordertype":"LIMIT","producttype":"INTRADAY","duration":"DAY","price":"100.00","quantity":100});
        let r = call(
            &app,
            "POST",
            "/api/multi/place",
            Some(json!({"accounts":["a","b","a"],"order":order,"qty":{"b":200}})),
        )
        .await;
        assert_eq!(r["ok"], true, "{r}");
        // neither is logged in: both are reported as failed, once each, and nothing was sent
        let res = r["data"]["results"].as_array().unwrap();
        assert_eq!(res.len(), 2);
        assert!(res.iter().all(|x| x["ok"] == false));
        assert_eq!(r["data"]["failed"], 2);
        // a basket answers for each account too, and a typo there sends nothing either
        for path in ["/api/multi/basket_check", "/api/multi/basket"] {
            let r = call(
                &app,
                "POST",
                path,
                Some(json!({"accounts":["a","b"],"orders":[order, order]})),
            )
            .await;
            let res = r["data"]["results"].as_array().unwrap();
            assert!(
                res.len() == 2 && res.iter().all(|x| x["ok"] == false),
                "{r}"
            );
            let r = call(
                &app,
                "POST",
                path,
                Some(json!({"accounts":["a","zzz"],"orders":[order]})),
            )
            .await;
            assert_eq!(r["ok"], false);
        }
        // a typo sends nothing at all
        let r = call(
            &app,
            "POST",
            "/api/multi/place",
            Some(json!({"accounts":["a","zzz"],"order":order})),
        )
        .await;
        assert_eq!(r["ok"], false);
        let r = call(
            &app,
            "POST",
            "/api/multi/place",
            Some(json!({"accounts":[],"order":order})),
        )
        .await;
        assert_eq!(r["ok"], false);
    }

    #[tokio::test]
    async fn removing_an_account_stops_it_and_main_cannot_be_removed() {
        let (app, _h) = test_hub().await;
        call(
            &app,
            "POST",
            "/api/accounts",
            Some(serde_json::to_value(cfg("gone", "G1")).unwrap()),
        )
        .await;
        let r = call(&app, "DELETE", "/api/accounts/gone", None).await;
        assert_eq!(r["ok"], true);
        let s = call(&app, "GET", "/a/gone/api/session", None).await;
        assert_eq!(s["ok"], false);
        let r = call(&app, "DELETE", "/api/accounts/main", None).await;
        assert_eq!(r["ok"], false);
    }
}
