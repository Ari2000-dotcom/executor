//! Stop loss watchers, written to disk so a restart does not lose them. One small file per entry, kept for the
//! trading day only.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Saved {
    pub day: String,
    pub account: String,
    pub ids: Vec<String>,
    pub entry: Value,
    pub spec: Value,
    pub max: u32,
    /// units a stop loss was sent for. Written before sending, so a restart can never send them twice.
    pub covered: u64,
    pub sl: HashMap<String, u64>,
}

fn dir() -> PathBuf {
    if cfg!(test) {
        return std::env::temp_dir().join(format!("executor-watches-{}", std::process::id()));
    }
    PathBuf::from("data").join("watches")
}

fn file(account: &str, ids: &[String]) -> PathBuf {
    let plain: String = format!(
        "{account}-{}",
        ids.first().map(String::as_str).unwrap_or("")
    )
    .chars()
    .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
    .collect();
    dir().join(format!("{plain}.json"))
}

/// The date in India.
pub fn today() -> String {
    (chrono::Utc::now() + chrono::Duration::minutes(330))
        .format("%Y-%m-%d")
        .to_string()
}

pub fn save(s: &Saved) {
    let path = file(&s.account, &s.ids);
    let half = path.with_extension("tmp");
    let written = std::fs::create_dir_all(dir())
        .and_then(|()| std::fs::write(&half, serde_json::to_vec(s).unwrap_or_default()))
        .and_then(|()| std::fs::rename(&half, &path));
    if let Err(e) = written {
        tracing::warn!(
            "A stop loss watcher could not be saved, so it would not survive a restart: {e}"
        );
    }
}

pub fn remove(account: &str, ids: &[String]) {
    let _ = std::fs::remove_file(file(account, ids));
}

/// Today's watchers of one account. Older ones are deleted.
pub fn load(account: &str) -> Vec<Saved> {
    let mut found = vec![];
    for entry in std::fs::read_dir(dir()).into_iter().flatten().flatten() {
        let Some(s) = std::fs::read(entry.path())
            .ok()
            .and_then(|b| serde_json::from_slice::<Saved>(&b).ok())
        else {
            continue;
        };
        if s.day != today() {
            let _ = std::fs::remove_file(entry.path());
        } else if s.account == account {
            found.push(s);
        }
    }
    found
}
