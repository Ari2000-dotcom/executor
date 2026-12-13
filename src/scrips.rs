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

// ------------------------------------------------------------------ Zerodha's list

pub fn kite_path() -> PathBuf {
    PathBuf::from("data").join("kite_instruments.csv")
}

pub fn kite_fresh() -> bool {
    fresh_today(&kite_path())
}

/// One line of a CSV file; names are quoted and may hold commas.
fn csv_fields(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                out.last_mut().unwrap().push('"');
            }
            '"' => quoted = !quoted,
            ',' if !quoted => out.push(String::new()),
            c => out.last_mut().unwrap().push(c),
        }
    }
    out
}

/// Kite's instrument dump in the app's shape. Kite does not list freeze quantities, which belong to the exchange,
/// so they are taken from the Angel One list for the same underlying.
pub fn parse_kite(csv: &str, angel: &[Instr]) -> Vec<Instr> {
    let freeze_of: std::collections::HashMap<(&str, &str), u32> = angel
        .iter()
        .filter(|i| i.freeze > 0)
        .map(|i| ((i.exchange.as_str(), i.name.as_str()), i.freeze))
        .collect();
    let mut lines = csv.lines();
    let head = csv_fields(lines.next().unwrap_or_default().trim());
    let col = |name: &str| head.iter().position(|h| h.trim() == name);
    let (
        Some(token),
        Some(symbol),
        Some(name),
        Some(expiry),
        Some(strike),
        Some(tick),
        Some(lot),
        Some(kind),
        Some(segment),
        Some(exchange),
    ) = (
        col("instrument_token"),
        col("tradingsymbol"),
        col("name"),
        col("expiry"),
        col("strike"),
        col("tick_size"),
        col("lot_size"),
        col("instrument_type"),
        col("segment"),
        col("exchange"),
    )
    else {
        return vec![];
    };
    let today = Local::now().date_naive();
    let mut out = vec![];
    for line in lines {
        let f = csv_fields(line.trim_end());
        let get = |i: usize| f.get(i).map(|x| x.trim()).unwrap_or("");
        let ex = get(exchange);
        if !matches!(ex, "NSE" | "BSE" | "NFO" | "BFO" | "MCX" | "CDS" | "BCD")
            || get(segment) == "INDICES"
        {
            continue;
        }
        let exp_date = NaiveDate::parse_from_str(get(expiry), "%Y-%m-%d").ok();
        if exp_date.is_some_and(|d| d < today) {
            continue;
        }
        let tradingsymbol = get(symbol);
        let kind = match get(kind) {
            "CE" | "PE" => "OPT",
            "FUT" => "FUT",
            _ => "",
        };
        // shares are known by their symbol; the company's name is only searched
        let underlying = if kind.is_empty() || get(name).is_empty() {
            tradingsymbol
        } else {
            get(name)
        };
        let lot: u32 = get(lot).parse().unwrap_or(1).max(1);
        let freeze = if kind.is_empty() {
            0
        } else {
            freeze_of.get(&(ex, underlying)).copied().unwrap_or(0)
        };
        out.push(Instr {
            token: get(token).to_string(),
            symbol: tradingsymbol.to_string(),
            name: underlying.to_string(),
            exchange: ex.to_string(),
            expiry: exp_date
                .map(|d| d.format("%d%b%Y").to_string().to_uppercase())
                .unwrap_or_default(),
            strike: if kind == "OPT" {
                get(strike).parse().unwrap_or(0.0)
            } else {
                0.0
            },
            lot,
            tick: get(tick).parse().unwrap_or(0.05),
            kind: kind.to_string(),
            freeze,
            max_qty: max_per_order(lot, freeze),
            hay: format!(
                "{} {}",
                tradingsymbol.to_lowercase(),
                get(name).to_lowercase()
            ),
            exp_date,
        });
    }
    out
}

// ------------------------------------------------------------------ Kotak Neo's list

pub fn kotak_path(segment: &str) -> PathBuf {
    PathBuf::from("data").join(format!("kotak_{segment}.csv"))
}

/// Today's saved files, if there are any.
pub fn kotak_saved() -> Vec<(String, String)> {
    [
        "nse_cm", "bse_cm", "nse_fo", "bse_fo", "mcx_fo", "cde_fo", "nse_com",
    ]
    .iter()
    .filter(|s| fresh_today(&kotak_path(s)))
    .filter_map(|s| {
        std::fs::read_to_string(kotak_path(s))
            .ok()
            .map(|t| (s.to_string(), t))
    })
    .collect()
}

/// One of Kotak's segment files in the app's shape.
pub fn parse_kotak(segment: &str, csv: &str, angel: &[Instr]) -> Vec<Instr> {
    let exchange = crate::angel::kotak::exchange_from(segment);
    let freeze_of: std::collections::HashMap<&str, u32> = angel
        .iter()
        .filter(|i| i.freeze > 0 && i.exchange == exchange)
        .map(|i| (i.name.as_str(), i.freeze))
        .collect();
    let mut lines = csv.lines();
    let head = csv_fields(lines.next().unwrap_or_default().trim());
    // the strike column is really called "dStrikePrice;"
    let col = |name: &str| {
        head.iter()
            .position(|h| h.trim().trim_end_matches(';') == name)
    };
    let (Some(token), Some(symbol), Some(name)) =
        (col("pSymbol"), col("pTrdSymbol"), col("pSymbolName"))
    else {
        return vec![];
    };
    let (kind_col, option, expiry, strike) = (
        col("pInstType"),
        col("pOptionType"),
        col("lExpiryDate"),
        col("dStrikePrice"),
    );
    let (lot_col, tick_col, desc, precision) = (
        col("lLotSize"),
        col("dTickSize"),
        col("pDesc"),
        col("lPrecision"),
    );
    let freeze_col = col("lFreezeQty");
    let today = Local::now().date_naive();
    let mut out = vec![];
    for line in lines {
        let f = csv_fields(line.trim_end());
        let get = |i: Option<usize>| i.and_then(|i| f.get(i)).map(|x| x.trim()).unwrap_or("");
        let (tk, ts) = (get(Some(token)), get(Some(symbol)));
        if tk.is_empty() || ts.is_empty() {
            continue;
        }
        let option = get(option);
        let kind = if matches!(option, "CE" | "PE") {
            "OPT"
        } else if get(kind_col).starts_with("FUT") {
            "FUT"
        } else {
            ""
        };
        // NSE and currency files count seconds from 1980, the others from 1970
        let seconds: i64 = get(expiry).parse::<f64>().map(|x| x as i64).unwrap_or(-1);
        let exp_date = if kind.is_empty() || seconds <= 0 {
            None
        } else {
            let shift = if matches!(segment, "nse_fo" | "cde_fo" | "nse_com") {
                315_511_200
            } else {
                0
            };
            chrono::DateTime::from_timestamp(seconds + shift, 0)
                .map(|d| (d + chrono::Duration::seconds(19_800)).date_naive())
        };
        if exp_date.is_some_and(|d| d < today) {
            continue;
        }
        // strike and tick size are stored with the price's decimals shifted out
        let places: i32 = get(precision).parse().unwrap_or(2);
        let scale = 10f64.powi(places.clamp(0, 7));
        let strike: f64 = get(strike).parse::<f64>().unwrap_or(0.0) / scale;
        let underlying = if kind.is_empty() {
            ts.trim_end_matches("-EQ")
        } else {
            get(Some(name))
        };
        let lot: u32 = get(lot_col)
            .parse::<f64>()
            .map(|x| x as u32)
            .unwrap_or(1)
            .max(1);
        let listed: u32 = get(freeze_col)
            .parse::<f64>()
            .map(|x| x.max(0.0) as u32)
            .unwrap_or(0);
        let freeze = if kind.is_empty() {
            0
        } else {
            freeze_of.get(underlying).copied().unwrap_or(listed)
        };
        out.push(Instr {
            token: tk.to_string(),
            symbol: ts.to_string(),
            name: underlying.to_string(),
            exchange: exchange.to_string(),
            expiry: exp_date
                .map(|d| d.format("%d%b%Y").to_string().to_uppercase())
                .unwrap_or_default(),
            strike: if kind == "OPT" && strike > 0.0 {
                strike
            } else {
                0.0
            },
            lot,
            tick: get(tick_col)
                .parse::<f64>()
                .map(|t| t / scale)
                .ok()
                .filter(|t| *t > 0.0)
                .unwrap_or(0.05),
            kind: kind.to_string(),
            freeze,
            max_qty: max_per_order(lot, freeze),
            hay: format!(
                "{} {} {}",
                ts.to_lowercase(),
                get(Some(name)).to_lowercase(),
                get(desc).to_lowercase()
            ),
            exp_date,
        });
    }
    out
}

/// What makes two brokers' rows the same contract: exchange and name for a share; also expiry, strike and kind for
/// a derivative.
fn contract_key(i: &Instr) -> String {
    match opt_kind(i) {
        "EQ" => format!("C|{}|{}", i.exchange, i.symbol.trim_end_matches("-EQ")),
        kind => format!(
            "C|{}|{}|{}|{:?}|{:.3}",
            i.exchange, kind, i.name, i.exp_date, i.strike
        ),
    }
}

/// The same contract in the other broker's list: the two name options and shares differently.
pub fn same_contract<'a>(one: &Instr, list: &'a [Instr], idx: &Index) -> Option<&'a Instr> {
    // looked up, not searched for: an order is waiting
    idx.get(&contract_key(one))
        .and_then(|i| list.get(*i as usize))
}

pub type Index = std::collections::HashMap<String, u32>;

pub fn build_index(all: &[Instr]) -> Index {
    let mut m = Index::with_capacity(all.len() * 3);
    for (i, x) in all.iter().enumerate() {
        m.insert(format!("T|{}|{}", x.exchange, x.token), i as u32);
        m.entry(format!("S|{}|{}", x.exchange, x.symbol))
            .or_insert(i as u32);
        m.entry(contract_key(x)).or_insert(i as u32);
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
/// The option chain of one underlying: every expiry it has (nearest first), the one shown, and that expiry's calls
/// and puts by strike. An unknown or empty `expiry` means the nearest.
pub fn chain(all: &[Instr], under: &str, expiry: &str) -> (Vec<String>, String, Vec<Instr>) {
    let options: Vec<&Instr> = all
        .iter()
        .filter(|i| i.kind.starts_with("OPT") && i.name.eq_ignore_ascii_case(under))
        .collect();
    let mut dated: Vec<(Option<NaiveDate>, &str)> = options
        .iter()
        .map(|i| (i.exp_date, i.expiry.as_str()))
        .collect();
    dated.sort();
    dated.dedup();
    let expiries: Vec<String> = dated.iter().map(|d| d.1.to_string()).collect();
    let chosen = expiries
        .iter()
        .find(|e| *e == expiry)
        .or(expiries.first())
        .cloned()
        .unwrap_or_default();
    let mut rows: Vec<Instr> = options
        .into_iter()
        .filter(|i| i.expiry == chosen)
        .cloned()
        .collect();
    rows.sort_by(|a, b| {
        a.strike
            .total_cmp(&b.strike)
            .then_with(|| a.symbol.cmp(&b.symbol))
    });
    (expiries, chosen, rows)
}

/// Every underlying that has options, in name order.
pub fn underlyings(all: &[Instr]) -> Vec<&str> {
    let mut names: Vec<&str> = all
        .iter()
        .filter(|i| i.kind.starts_with("OPT"))
        .map(|i| i.name.as_str())
        .collect();
    names.sort_unstable();
    names.dedup();
    names
}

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
    fn a_kite_list_reads_like_the_angel_one_and_finds_the_same_contract() {
        let csv = "instrument_token,exchange_token,tradingsymbol,name,last_price,expiry,strike,tick_size,lot_size,instrument_type,segment,exchange\n\
408065,1594,INFY,\"INFOSYS, LTD\",0,,0,0.05,1,EQ,NSE,NSE\n\
256265,1001,NIFTY 50,NIFTY 50,0,,0,0.05,1,EQ,INDICES,NSE\n\
5720578,22346,NIFTY99DEC9500CE,\"NIFTY\",0,2099-12-31,9500,0.05,75,CE,NFO-OPT,NFO\n";
        let kite = parse_kite(csv, &[]);
        assert_eq!(kite.len(), 2); // the index is not tradable
        assert_eq!((kite[0].name.as_str(), kite[0].lot), ("INFY", 1));
        assert_eq!(
            (kite[1].expiry.as_str(), kite[1].strike),
            ("31DEC2099", 9500.0)
        );
        assert_eq!(opt_kind(&kite[1]), "CE");
        let mut angel = kite[1].clone();
        angel.symbol = "NIFTY31DEC999500CE".into();
        angel.token = "1".into();
        angel.freeze = 1801;
        assert_eq!(
            same_contract(&angel, &kite, &build_index(&kite))
                .unwrap()
                .symbol,
            "NIFTY99DEC9500CE"
        );
        assert_eq!(parse_kite(csv, &[angel])[1].max_qty, 1800);
    }

    #[test]
    fn a_kotak_file_reads_like_the_angel_one() {
        // 2099-12-31 in seconds since 1980, as the NSE files count it
        let expiry = 4_102_358_400i64 + 36_000 - 315_511_200;
        let csv = format!("pSymbol,pExchSeg,pTrdSymbol,pSymbolName,pInstType,pOptionType,lExpiryDate,dStrikePrice;,lLotSize,dTickSize,lPrecision,pDesc\n\
11536,nse_fo,NIFTY99DEC9500CE,NIFTY,OPTIDX,CE,{expiry},950000,75,5,2,NIFTY\n");
        let got = parse_kotak("nse_fo", &csv, &[]);
        assert_eq!(got.len(), 1);
        let i = &got[0];
        assert_eq!(
            (
                i.exchange.as_str(),
                i.strike,
                i.lot,
                i.tick,
                i.expiry.as_str()
            ),
            ("NFO", 9500.0, 75, 0.05, "31DEC2099")
        );
        assert_eq!(opt_kind(i), "CE");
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
