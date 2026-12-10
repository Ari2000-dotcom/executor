//! Sends order calls through a proxy that gives them a fixed IP address, for people whose registered static IP is
//! one they bought and not this computer's own. Settings come from .env:
//!
//! - ANGEL_PROXY       the proxy, for example https://proxy.example.com:443 (https:// is assumed when left out)
//! - ANGEL_PROXY_USER  and ANGEL_PROXY_PASS
//! - ANGEL_PROXY_IP    the address registered with Angel One, to compare with what the proxy really uses
//! - ANGEL_PROXY_BASE  the Angel One address used through the proxy (default: the one that answers over IPv6)
//! - ANGEL_PROXY_ALL   1 sends every Angel One call through the proxy, not only order calls
//!
//! There is no fallback: when a proxy is set, an order either goes through it or is not sent.

use serde_json::{json, Value};
use std::net::IpAddr;
use std::time::Duration;
use tokio::sync::RwLock;

const BASE: &str = "https://apiconnect-v2.angelone.in";
/// Answers with the caller's address, over IPv6 when the caller can use it.
const IP_CHECK: &str = "https://api64.ipify.org";

/// The calls Angel One accepts only from the registered static IP.
pub fn needs_static_ip(path: &str) -> bool {
    [
        "/placeOrder",
        "/modifyOrder",
        "/cancelOrder",
        "/createRule",
        "/modifyRule",
        "/cancelRule",
    ]
    .iter()
    .any(|end| path.ends_with(end))
}

#[derive(Clone, Default)]
pub struct Seen {
    pub ip: String,
    /// empty when all is well
    pub problem: String,
    pub checked: bool,
}

pub struct Proxy {
    /// Err holds why the settings cannot be used; order calls are then refused.
    pub client: Result<reqwest::Client, String>,
    pub base: String,
    pub all: bool,
    registered: String,
    check_url: String,
    pub seen: RwLock<Seen>,
}

fn var(k: &str) -> String {
    std::env::var(k).unwrap_or_default().trim().to_string()
}

fn build(address: &str, user: &str, pass: &str) -> Result<reqwest::Client, String> {
    let url = if address.contains("://") {
        address.to_string()
    } else {
        format!("https://{address}")
    };
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("ANGEL_PROXY must start with https:// or http://.".into());
    }
    if user.is_empty() != pass.is_empty() {
        return Err("Set both ANGEL_PROXY_USER and ANGEL_PROXY_PASS.".into());
    }
    let mut proxy = reqwest::Proxy::all(&url)
        .map_err(|_| "ANGEL_PROXY is not a readable address.".to_string())?;
    if !user.is_empty() {
        proxy = proxy.basic_auth(user, pass);
    }
    reqwest::Client::builder()
        .proxy(proxy)
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        // a connection left idle can be closed by the proxy; do not send an order down an old one
        .pool_idle_timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| "The proxy connection could not be set up.".to_string())
}

/// Why the address the proxy goes out from is not usable, or empty.
fn compare(seen: &str, registered: &str) -> String {
    if registered.is_empty() {
        return String::new();
    }
    match (seen.parse::<IpAddr>(), registered.parse::<IpAddr>()) {
        (Ok(a), Ok(b)) if a == b => String::new(),
        (_, Err(_)) => "ANGEL_PROXY_IP is not a readable IP address.".into(),
        _ => format!("The proxy goes out from {seen}, but ANGEL_PROXY_IP is {registered}. Angel One will reject orders if {registered} is the one registered."),
    }
}

/// Plain words for a failed call through the proxy.
pub fn why(e: &reqwest::Error) -> String {
    let all = format!("{e:?}").to_lowercase();
    if all.contains("407")
        || all.contains("authentication")
        || all.contains("auth required")
        || all.contains("authrequired")
    {
        "The proxy refused the user name or password.".into()
    } else if e.is_timeout() {
        "The proxy did not answer in time.".into()
    } else {
        "The proxy cannot be reached.".into()
    }
}

/// Proxy settings of one account. Empty `address` means no proxy.
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct ProxyCfg {
    #[serde(default)]
    pub address: String,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub pass: String,
    /// the static IP registered with Angel One for this account's key
    #[serde(default)]
    pub ip: String,
    #[serde(default)]
    pub base: String,
    #[serde(default)]
    pub all: bool,
}

impl ProxyCfg {
    /// The single-account settings from .env.
    pub fn from_env() -> Self {
        Self {
            address: var("ANGEL_PROXY"),
            user: var("ANGEL_PROXY_USER"),
            pass: var("ANGEL_PROXY_PASS"),
            ip: var("ANGEL_PROXY_IP"),
            base: var("ANGEL_PROXY_BASE"),
            all: matches!(
                var("ANGEL_PROXY_ALL").to_lowercase().as_str(),
                "1" | "yes" | "true"
            ),
        }
    }
}

impl Proxy {
    /// None when the settings name no proxy.
    pub fn from_cfg(c: &ProxyCfg) -> Option<Self> {
        let address = c.address.trim().to_string();
        if address.is_empty() {
            return None;
        }
        let or = |v: &str, d: &str| {
            let v = v.trim();
            if v.is_empty() {
                d.to_string()
            } else {
                v.to_string()
            }
        };
        let check = var("ANGEL_PROXY_CHECK");
        Some(Self {
            client: build(&address, c.user.trim(), c.pass.trim()),
            base: or(&c.base, BASE).trim_end_matches('/').to_string(),
            all: c.all,
            registered: c.ip.trim().to_string(),
            check_url: or(&check, IP_CHECK),
            seen: RwLock::new(Seen::default()),
        })
    }

    /// Asks the outside world, through the proxy, which address the calls come from. Places nothing.
    pub async fn check(&self) -> Seen {
        let mut seen = Seen {
            checked: true,
            ..Seen::default()
        };
        match &self.client {
            Err(m) => seen.problem = m.clone(),
            Ok(c) => match c.get(&self.check_url).send().await {
                Err(e) => seen.problem = why(&e),
                Ok(r) if !r.status().is_success() => {
                    seen.problem = if r.status().as_u16() == 407 {
                        "The proxy refused the user name or password.".into()
                    } else {
                        format!("The address check answered {}.", r.status().as_u16())
                    }
                }
                Ok(r) => {
                    let t = r.text().await.unwrap_or_default().trim().to_string();
                    if t.parse::<IpAddr>().is_ok() {
                        seen.problem = compare(&t, &self.registered);
                        seen.ip = t;
                    } else {
                        seen.problem = "The address check gave an unreadable answer.".into();
                    }
                }
            },
        }
        *self.seen.write().await = seen.clone();
        seen
    }

    /// The address to name in Angel One's X-ClientPublicIP header for calls sent through the proxy.
    pub async fn public_ip(&self) -> String {
        if self.registered.is_empty() {
            self.seen.read().await.ip.clone()
        } else {
            self.registered.clone()
        }
    }

    pub async fn status(&self) -> Value {
        let s = self.seen.read().await.clone();
        json!({"ip": s.ip, "problem": s.problem, "checked": s.checked, "all": self.all})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_order_calls_need_the_static_ip() {
        for p in [
            "/rest/secure/angelbroking/order/v1/placeOrder",
            "/rest/secure/angelbroking/order/v1/modifyOrder",
            "/rest/secure/angelbroking/order/v1/cancelOrder",
            "/rest/secure/angelbroking/gtt/v1/createRule",
        ] {
            assert!(needs_static_ip(p), "{p}");
        }
        for p in [
            "/rest/secure/angelbroking/order/v1/getOrderBook",
            "/rest/secure/angelbroking/order/v1/getPosition",
            "/rest/auth/angelbroking/user/v1/loginByPassword",
            "/rest/secure/angelbroking/gtt/v1/ruleList",
        ] {
            assert!(!needs_static_ip(p), "{p}");
        }
    }

    #[test]
    fn settings_that_cannot_work_are_refused() {
        assert!(build("proxy.example.com:443", "u", "p").is_ok());
        assert!(build("https://proxy.example.com:443", "", "").is_ok());
        assert!(build("ftp://proxy.example.com", "u", "p").is_err());
        assert!(build("proxy.example.com:443", "u", "").is_err());
    }

    #[test]
    fn the_same_ipv6_written_two_ways_matches() {
        assert_eq!(compare("2001:db8::1", "2001:0DB8:0:0:0:0:0:1"), "");
        assert!(!compare("203.0.113.9", "2001:db8::1").is_empty());
        assert_eq!(compare("203.0.113.9", ""), "");
    }
}
