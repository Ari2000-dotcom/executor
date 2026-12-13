//! The Angel One accounts Executor can trade. Each account has its own API key, login and (optionally) its own
//! proxy, because Angel One ties an API key to one registered static IP.
//!
//! They are kept in `accounts.json` next to the program. That file holds PINs and TOTP secrets, so it is in
//! .gitignore and must stay on this computer. The account in `.env` (if any) is always there as "main".

use crate::proxy::ProxyCfg;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct AccountCfg {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    /// "angel" (the default when empty), "kite" or "kotak"
    #[serde(default)]
    pub broker: String,
    #[serde(default)]
    pub api_key: String,
    /// Kite only: the secret of the Kite Connect app
    #[serde(default)]
    pub api_secret: String,
    /// Kotak Neo only: the registered mobile number
    #[serde(default)]
    pub mobile: String,
    #[serde(default)]
    pub client: String,
    #[serde(default)]
    pub pin: String,
    #[serde(default)]
    pub totp_secret: String,
    #[serde(default)]
    pub proxy: ProxyCfg,
}

impl AccountCfg {
    /// Key, client code, PIN and TOTP secret are all saved, so the program can log in without help.
    /// Never for Zerodha: Kite wants the person to sign in on its own page every day.
    pub fn can_auto_login(&self) -> bool {
        crate::angel::Broker::parse(&self.broker) != crate::angel::Broker::Kite
            && !self.api_key.is_empty()
            && !self.client.is_empty()
            && !self.pin.is_empty()
            && !self.totp_secret.is_empty()
    }
}

/// "Rahul – Zerodha 2" becomes "rahul-zerodha-2". Used as the account's id and in its URL.
pub fn slug(label: &str) -> String {
    let mut out = String::new();
    let mut dash = false;
    for c in label.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            dash = false;
        } else if !dash && !out.is_empty() {
            out.push('-');
            dash = true;
        }
    }
    out.trim_matches('-').to_string()
}

pub fn load(path: &Path) -> Vec<AccountCfg> {
    let Ok(text) = std::fs::read_to_string(path) else {
        return vec![];
    };
    match serde_json::from_str::<Vec<AccountCfg>>(&text) {
        Ok(v) => v.into_iter().filter(|a| !a.id.is_empty()).collect(),
        Err(e) => {
            tracing::warn!("accounts.json could not be read: {e}");
            vec![]
        }
    }
}

/// Written to a temporary file first, so a crash half way never leaves a broken accounts.json.
pub fn save(path: &Path, list: &[AccountCfg]) -> Result<(), String> {
    let text = serde_json::to_string_pretty(list).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("accounts.json could not be written: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("accounts.json could not be written: {e}"))
}

/// Last 4 characters only, for showing a saved key or client code.
pub fn mask(v: &str) -> String {
    let n = v.chars().count();
    if n == 0 {
        String::new()
    } else if n <= 4 {
        "••••".into()
    } else {
        format!("••••{}", v.chars().skip(n - 4).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_short_and_url_safe() {
        assert_eq!(slug("Rahul – Zerodha 2"), "rahul-zerodha-2");
        assert_eq!(slug("  A1234 "), "a1234");
        assert_eq!(slug("!!!"), "");
    }

    #[test]
    fn a_saved_key_is_shown_by_its_last_four_characters() {
        assert_eq!(mask("abcdefgh"), "••••efgh");
        assert_eq!(mask("ab"), "••••");
        assert_eq!(mask(""), "");
    }

    #[test]
    fn saves_and_loads_back() {
        let dir = std::env::temp_dir().join(format!("exec-acc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("accounts.json");
        let a = AccountCfg {
            id: "a".into(),
            label: "A".into(),
            client: "X1".into(),
            ..Default::default()
        };
        save(&f, &[a]).unwrap();
        let back = load(&f);
        assert_eq!(back.len(), 1);
        assert_eq!(back[0].client, "X1");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
