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
use crate::angel::{Angel, Creds};
use crate::errors::AppError;
use crate::proxy::{Proxy, ProxyCfg};
use crate::{feed, ok, orderws, risk, scrips, App, R};
use axum::{
    body::Body,
    extract::{Path, Request, State},
    response::{IntoResponse, Response},
    routing::{any, delete, get, post},
    Json, Router,
};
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
}

impl Default for Shared {
    fn default() -> Self {
        Self {
            scrips: Arc::new(RwLock::new(Arc::new(vec![]))),
            index: Arc::new(RwLock::new(Arc::new(scrips::Index::new()))),
            scrip_note: Arc::new(RwLock::new("Loading the instrument list".into())),
        }
    }
}

/// The account written in .env, as it always was. It may be empty: its login page then asks for everything.
pub fn main_cfg() -> AccountCfg {
    AccountCfg {
        id: "main".into(),
        label: "Main account".into(),
        api_key: crate::env("ANGEL_API_KEY"),
        client: crate::env("ANGEL_CLIENT_CODE").to_uppercase(),
        pin: crate::env("ANGEL_PIN"),
        totp_secret: crate::env("ANGEL_TOTP_SECRET"),
        proxy: ProxyCfg::from_env(),
    }
}

/// Builds one account's client and starts its background work: order updates, prices, proxy check, automatic login.
pub fn start_app(id: String, cfg: AccountCfg, shared: &Shared) -> Arc<App> {
    let (events, _) = broadcast::channel::<String>(256);
    let (token_tx, token_rx) = watch::channel::<Option<String>>(None);
    let angel = Arc::new(Angel::with_proxy(
        events,
        token_tx,
        Proxy::from_cfg(&cfg.proxy),
    ));
    let ws_up = Arc::new(AtomicBool::new(false));
    let app = Arc::new(App {
        id,
        cfg: cfg.clone(),
        angel: angel.clone(),
        ws_up: ws_up.clone(),
        feed: Arc::new(feed::FeedState::default()),
        recent: Mutex::new(vec![]),
        scrips: shared.scrips.clone(),
        index: shared.index.clone(),
        scrip_note: shared.scrip_note.clone(),
        tasks: Mutex::new(vec![]),
    });
    let mut tasks = vec![
        tokio::spawn(orderws::run(angel.clone(), token_rx.clone(), ws_up)),
        tokio::spawn(feed::run(angel.clone(), app.feed.clone(), token_rx)),
    ];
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
            };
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
        Arc::new(Hub {
            shared,
            file,
            list: RwLock::new(list),
        })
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
        .route("/api/multi/positions", get(multi_positions))
        .route("/api/squareoff", get(square_off))
        .route("/a/{id}/{*rest}", any(dispatch))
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
        "apiKey": accounts::mask(&e.cfg.api_key),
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
    if b.pin.is_empty() {
        return Err(AppError::input("The PIN is empty."));
    }
    // Two accounts must not be the same client code: they would fight over one login and one order feed.
    if let Some(other) = list
        .values()
        .find(|e| e.cfg.id != b.id && !e.cfg.client.is_empty() && e.cfg.client == b.client)
    {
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

/// Sends one order to several accounts at the same moment. Each account sends through its own proxy and its own
/// rate gate, and each one answers on its own: one account failing does not stop or undo the others.
async fn multi_place(State(h): State<Arc<Hub>>, Json(b): Json<MultiPlace>) -> R {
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
    let results = futures_util::future::join_all(jobs.into_iter().map(|(id, label, app)| {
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
        async move {
            let r = crate::place(State(app), Json(order)).await;
            match r {
                Ok(Json(v)) => json!({"account": id, "label": label, "ok": true, "data": v["data"].clone()}),
                Err(e) => json!({"account": id, "label": label, "ok": false, "error": crate::err_json(&e)}),
            }
        }
    }))
    .await;
    let sent = results.iter().filter(|r| r["ok"] == true).count();
    ok(json!({"results": results, "sent": sent, "failed": results.len() - sent}))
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
    let results = futures_util::future::join_all(apps.into_iter().map(|(id, label, app)| async move {
        if app.angel.session_info().await.is_none() {
            return json!({"account": id, "label": label, "ok": false, "loggedIn": false});
        }
        match crate::positions(State(app)).await {
            Ok(Json(v)) => json!({"account": id, "label": label, "ok": true, "loggedIn": true, "data": v["data"].clone()}),
            Err(e) => json!({"account": id, "label": label, "ok": false, "loggedIn": true, "error": crate::err_json(&e)}),
        }
    }))
    .await;
    ok(json!(results))
}

/// After 3:25 PM every account has to be flat. Lists what is still open in each of them, and names the
/// accounts that could not be read, because "not checked" must never look like "flat".
async fn square_off(State(h): State<Arc<Hub>>) -> R {
    if !risk::square_off_due(chrono::Utc::now()) {
        return ok(json!({"due": false, "checked": 0, "open": [], "unchecked": []}));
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
    let results =
        futures_util::future::join_all(apps.into_iter().map(|(id, label, used, app)| async move {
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
    ok(json!({"due": true, "checked": checked, "open": open, "unchecked": unchecked}))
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
