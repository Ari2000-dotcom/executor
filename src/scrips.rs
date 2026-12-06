//! Instrument search from Angel One's daily scrip master, so the order ticket knows
//! the token, lot size and expiry of every contract without any typing.

use chrono::{Local, NaiveDate};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::time::Duration;

const URL: &str = "https://margincalculator.angelone.in/OpenAPI_File/files/OpenAPIScripMaster.json";

#[derive(Deserialize)]
struct Raw {
    token: String,
    symbol: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    expiry: String,
    #[serde(default)]
    strike: String,
    #[serde(default)]
    lotsize: String,
    #[serde(default)]
    instrumenttype: String,
    #[serde(default)]
    exch_seg: String,
    #[serde(default)]
    tick_size: String,
    #[serde(default)]
    freeze_qty: String,
}

#[derive(Serialize, Clone)]
pub struct Instr {
    pub token: String,
    pub symbol: String,
    pub name: String,
    pub exchange: String,
    pub expiry: String,
    pub strike: f64,
    pub lot: u32,
    pub tick: f64,
    pub kind: String,
    /// Exchange freeze quantity as listed by Angel One (0 = none).
    pub freeze: u32,
    /// Largest quantity the app will send in one order: whole lots, below the freeze quantity (0 = no limit).
    pub max_qty: u32,
    #[serde(skip)]
    hay: String,
    #[serde(skip)]
    exp_date: Option<NaiveDate>,
}

fn exchange_of(seg: &str) -> Option<&'static str> {
    Some(match seg {
        "NSE" | "nse_cm" => "NSE",
        "BSE" | "bse_cm" => "BSE",
        "NFO" | "nfo" => "NFO",
        "BFO" | "bfo" => "BFO",
        "MCX" | "mcx_fo" => "MCX",
        _ => return None,
    })
}

pub fn file_path() -> PathBuf {
    PathBuf::from("data").join("scrip_master.json")
}

fn fresh_today(p: &PathBuf) -> bool {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .map(|t| {
            let t: chrono::DateTime<Local> = t.into();
            t.date_naive() == Local::now().date_naive()
        })
        .unwrap_or(false)
}

/// Downloads the master once a day, then parses it.
pub async fn load() -> Result<Vec<Instr>, String> {
    let path = file_path();
    if !fresh_today(&path) {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .build()
            .map_err(|e| e.to_string())?;
        let bytes = client
            .get(URL)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("could not download the instrument list: {e}"))?
            .bytes()
            .await
            .map_err(|e| format!("could not download the instrument list: {e}"))?;
        let _ = std::fs::create_dir_all("data");
        std::fs::write(&path, &bytes)
            .map_err(|e| format!("could not save the instrument list: {e}"))?;
    }
    tokio::task::spawn_blocking(move || parse(&path))
        .await
        .map_err(|e| e.to_string())?
}

fn parse(path: &PathBuf) -> Result<Vec<Instr>, String> {
    let data =
        std::fs::read(path).map_err(|e| format!("could not read the instrument list: {e}"))?;
    let raw: Vec<Raw> = serde_json::from_slice(&data)
        .map_err(|e| format!("the instrument list is damaged: {e}"))?;
    let today = Local::now().date_naive();
    let mut out = Vec::with_capacity(raw.len() / 2);
    for r in raw {
        let Some(ex) = exchange_of(&r.exch_seg) else {
            continue;
        };
        if r.instrumenttype.starts_with("AMX") {
            continue; // index entries cannot be traded
        }
        let exp_date = if r.expiry.is_empty() {
            None
        } else {
            NaiveDate::parse_from_str(&r.expiry, "%d%b%Y").ok()
        };
        if let Some(d) = exp_date {
            if d < today {
                continue;
            }
        }
        let strike: f64 = r.strike.parse().unwrap_or(-1.0);
        let strike = if strike > 0.0 { strike / 100.0 } else { 0.0 }; // master stores strike times 100
        let lot: u32 = r.lotsize.parse().unwrap_or(1).max(1);
        let freeze: u32 = r.freeze_qty.parse().unwrap_or(0);
        out.push(Instr {
            freeze,
            max_qty: max_per_order(lot, freeze),
            hay: format!("{} {}", r.symbol.to_lowercase(), r.name.to_lowercase()),
            token: r.token,
            symbol: r.symbol,
            name: r.name,
            exchange: ex.into(),
            expiry: r.expiry,
            strike,
            lot,
            tick: r
                .tick_size
                .parse::<f64>()
                .map(|t| t / 100.0)
                .unwrap_or(0.05),
            kind: r.instrumenttype,
            exp_date,
        });
    }
    Ok(out)
}

pub fn search(all: &[Instr], q: &str, exchange: &str, limit: usize) -> Vec<Instr> {
    let terms: Vec<String> = q
        .to_lowercase()
        .split_whitespace()
        .map(String::from)
        .collect();
    if terms.is_empty() {
        return vec![];
    }
    let ex = exchange.to_uppercase();
    let mut hits: Vec<(u8, Option<NaiveDate>, &Instr)> = all
        .iter()
        .filter(|i| {
            (ex.is_empty() || i.exchange == ex) && terms.iter().all(|t| i.hay.contains(t.as_str()))
        })
        .map(|i| {
            let sym = i.symbol.to_lowercase();
            let rank = if terms.len() == 1 && (sym == terms[0] || sym == format!("{}-eq", terms[0]))
            {
                0
            } else if sym.starts_with(&terms[0]) {
                1
            } else {
                2
            };
            (rank, i.exp_date, i)
        })
        .collect();
    hits.sort_by(|a, b| {
        a.0.cmp(&b.0).then(a.1.cmp(&b.1)).then(
            a.2.strike
                .partial_cmp(&b.2.strike)
                .unwrap_or(std::cmp::Ordering::Equal),
        )
    });
    hits.into_iter().take(limit).map(|h| h.2.clone()).collect()
}

/// Angel One lists the freeze quantity as the first quantity that is refused (NIFTY 1801 for a 1800 limit),
/// so the safe size is the largest whole number of lots strictly below it.
pub fn max_per_order(lot: u32, freeze: u32) -> u32 {
    if freeze <= 1 || lot == 0 {
        return 0;
    }
    let m = ((freeze - 1) / lot) * lot;
    if m == 0 {
        0
    } else {
        m
    }
}

/// Splits a total quantity into orders no bigger than `max` (0 = no limit). Every piece is a whole number of lots
/// as long as the total is.
pub fn slice_qty(total: u64, max: u32) -> Vec<u64> {
    if max == 0 || total <= max as u64 {
        return vec![total];
    }
    let m = max as u64;
    let mut v = vec![m; (total / m) as usize];
    if !total.is_multiple_of(m) {
        v.push(total % m);
    }
    v
}

pub type Index = std::collections::HashMap<String, u32>;

pub fn build_index(all: &[Instr]) -> Index {
    let mut m = Index::with_capacity(all.len() * 2);
    for (i, x) in all.iter().enumerate() {
        m.insert(format!("T|{}|{}", x.exchange, x.token), i as u32);
        m.entry(format!("S|{}|{}", x.exchange, x.symbol))
            .or_insert(i as u32);
    }
    m
}

pub fn find<'a>(
    all: &'a [Instr],
    idx: &Index,
    exchange: &str,
    token: &str,
    symbol: &str,
) -> Option<&'a Instr> {
    if !token.is_empty() && token != "null" {
        if let Some(i) = idx.get(&format!("T|{exchange}|{token}")) {
            return all.get(*i as usize);
        }
    }
    idx.get(&format!("S|{exchange}|{symbol}"))
        .and_then(|i| all.get(*i as usize))
}

/// "CE", "PE", "FUT" or "EQ"
pub fn opt_kind(i: &Instr) -> &'static str {
    if i.symbol.ends_with("CE") && i.kind.starts_with("OPT") {
        "CE"
    } else if i.symbol.ends_with("PE") && i.kind.starts_with("OPT") {
        "PE"
    } else if i.kind.starts_with("FUT") {
        "FUT"
    } else {
        "EQ"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_is_whole_lots_below_freeze() {
        assert_eq!(max_per_order(65, 1801), 1755); // 27 lots
        assert_eq!(max_per_order(30, 901), 900);
        assert_eq!(max_per_order(1, 0), 0);
        assert_eq!(max_per_order(500, 400), 0);
    }

    #[test]
    fn slices_add_up() {
        assert_eq!(slice_qty(650, 1755), vec![650]);
        assert_eq!(slice_qty(6500, 1755), vec![1755, 1755, 1755, 1235]);
        assert_eq!(slice_qty(3510, 1755), vec![1755, 1755]);
        assert_eq!(slice_qty(6500, 1755).iter().sum::<u64>(), 6500);
        assert_eq!(slice_qty(100, 0), vec![100]);
    }
}
