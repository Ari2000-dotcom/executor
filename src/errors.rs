use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;

// Every failure the app can show is turned into plain language here:
// what happened, and what to do about it. The raw broker text is kept
// alongside so nothing is hidden.

#[derive(Debug, Clone)]
pub struct AppError {
    pub http: u16,
    pub code: String,
    pub title: String,
    pub message: String,
    pub hint: String,
    pub broker: String,
}

impl AppError {
    pub fn new(http: u16, code: &str, title: &str, message: impl Into<String>, hint: &str) -> Self {
        Self {
            http,
            code: code.into(),
            title: title.into(),
            message: message.into(),
            hint: hint.into(),
            broker: String::new(),
        }
    }

    /// A mistake in what was typed in the form. Nothing was sent to the broker.
    pub fn input(message: impl Into<String>) -> Self {
        Self::new(
            400,
            "INPUT",
            "Check what you entered",
            message,
            "Nothing was sent to Angel One.",
        )
    }

    pub fn not_logged_in() -> Self {
        Self::new(
            401,
            "NOT_LOGGED_IN",
            "You are not logged in",
            "Log in first, then try again.",
            "Use the Login button at the top right.",
        )
    }

    pub fn session_over() -> Self {
        Self::new(
            401,
            "SESSION_OVER",
            "Your session has ended",
            "Angel One sessions end at midnight, or when you log in somewhere else with the same app key.",
            "Log in again. Orders already placed are not affected.",
        )
    }

    pub fn network(e: &reqwest::Error) -> Self {
        if e.is_timeout() {
            Self::new(
                504,
                "TIMEOUT",
                "Angel One took too long to answer",
                "The request may or may not have reached the exchange.",
                "Do not send the order again yet. Open the Orders tab and check whether it is there first.",
            )
        } else if e.is_connect() {
            Self::new(
                503,
                "NO_CONNECTION",
                "Cannot reach Angel One",
                "Your internet connection looks down, or Angel One is not reachable right now.",
                "Check your connection. If you just clicked Place, look in the Orders tab before trying again.",
            )
        } else {
            Self::new(
                502,
                "NETWORK",
                "Network problem",
                format!("The connection to Angel One failed: {e}"),
                "Check the Orders tab before sending the order again.",
            )
        }
    }

    /// The server answered with something that is not the usual JSON.
    pub fn http_failure(status: u16, body: &str) -> Self {
        let snippet: String = body.chars().take(200).collect();
        let mut e = match status {
            403 | 429 => Self::new(
                429,
                "RATE_LIMIT",
                "Too many requests too quickly",
                "Angel One refused the request because the allowed number of calls per second was crossed, or your IP is not allowed.",
                "Wait a few seconds and try again. If it keeps happening on orders, check that the IP on your app key matches this computer's public IP.",
            ),
            401 => Self::session_over(),
            502..=504 => Self::new(
                503,
                "BROKER_DOWN",
                "Angel One is not responding",
                "Their server returned a gateway error.",
                "Wait a minute and try again. Check the Orders tab before re-sending an order.",
            ),
            _ => Self::new(
                502,
                "BAD_REPLY",
                "Unexpected reply from Angel One",
                format!("The server replied with code {status} and no readable answer."),
                "Try again in a moment.",
            ),
        };
        e.broker = snippet;
        e
    }

    pub fn is_session(&self) -> bool {
        matches!(
            self.code.as_str(),
            "AG8001"
                | "AG8002"
                | "AG8003"
                | "AB8050"
                | "AB8051"
                | "AB1010"
                | "AB1011"
                | "SESSION_OVER"
        )
    }

    /// The request may have reached Angel One even though no good answer came back, so sending it again
    /// can create a second order.
    pub fn may_have_gone(&self) -> bool {
        matches!(
            self.code.as_str(),
            "TIMEOUT" | "NETWORK" | "BAD_REPLY" | "BROKER_DOWN" | "AB1004" | "AB2001"
        )
    }

    /// Turn a broker error code and its raw text into plain language.
    pub fn from_broker(code: &str, raw: &str) -> Self {
        let low = raw.to_lowercase();
        // Under these codes Angel One reports many different problems, so its own words say more than the code does.
        let vague = matches!(code, "" | "AB1004" | "AB1007" | "AB2000" | "AB2001");
        let found = if vague {
            by_words(&low).or_else(|| by_code(code))
        } else {
            by_code(code).or_else(|| by_words(&low))
        };
        let (title, message, hint) = match found {
            Some((t, m, h)) => (t, m.to_string(), h),
            None => (
                UNKNOWN,
                if raw.trim().is_empty() {
                    "Angel One refused it and gave no reason.".to_string()
                } else {
                    format!("Angel One refused it. Its reason, in its own words: {}", raw.trim())
                },
                "Check the Orders page before trying again. If you cannot tell what is wrong, use the Angel One app.",
            ),
        };
        Self {
            http: if code.starts_with("AG80") || code.starts_with("AB805") {
                401
            } else {
                422
            },
            code: code.into(),
            title: title.into(),
            message,
            hint: hint.into(),
            broker: raw.into(),
        }
    }
}

/// The title used when neither the code nor the words are recognised.
pub const UNKNOWN: &str = "Angel One rejected the request";

type Plain = (&'static str, &'static str, &'static str);

/// Error codes from the SmartAPI docs, and a few Angel One sends that the docs leave out.
fn by_code(code: &str) -> Option<Plain> {
    Some(match code {
        "AG8001" => ("Login is no longer valid", "Angel One did not accept your login.", "Log in again."),
        "AG8002" => ("Login expired", "Your login has run out.", "The app tries to renew it by itself. If it cannot, log in again."),
        "AG8003" => ("Login missing", "The request went out without your login.", "Log in again."),
        "AG8004" | "AB1034" => ("The API key was not accepted", "Angel One does not accept this API key, or cannot find the app it belongs to.", "Log in again with the key of your Trading app from the SmartAPI portal, My Apps."),
        "AG7002" => ("This internet address is not allowed", "Orders are accepted only from the static IP registered on your app key.", "Check that the bottom bar shows your registered IP. Change IPs only in the SmartAPI portal, My Apps."),
        "AB8050" | "AB8051" => ("Login cannot be renewed", "The saved login has run out.", "Log in again with a fresh TOTP code."),
        "AB1000" => ("Wrong client code or PIN", "Angel One did not accept the client code or PIN.", "Check both. Too many wrong tries can lock the account."),
        "AB1001" | "AB1032" => ("Client code not found", "Angel One does not know this client code.", "Check the client code, for example A123456."),
        "AB1002" => ("PIN has the wrong length", "The PIN must be your 4 digit trading PIN.", "Correct it and try again."),
        "AB1003" => ("Client already exists", "Angel One says this client is already registered.", "Just log in."),
        "AB1004" | "AB2001" => ("Angel One had a temporary problem", "Something went wrong on their side.", "Check the Orders page first. If the order is not there, wait a little and send it again."),
        "AB1005" => ("Wrong user type", "The request was not marked as a normal user.", "This is a fault in Executor. Please report it."),
        "AB1006" => ("This account is blocked for trading", "Angel One has stopped this account from trading.", "Contact Angel One support. Nothing can be placed until they lift it."),
        "AB1007" => ("Angel One could not process this", "Its order system returned an error.", "Read Angel One's words below. If you just placed this order, wait a few seconds and try again."),
        "AB1008" => ("This kind of order is not allowed here", "The order type does not fit this instrument.", "Use a normal order or a stop loss order."),
        "AB1009" | "AB1018" => ("Instrument not found", "Angel One does not recognise this contract.", "Pick it again from the search list. Expired contracts no longer work."),
        "AB1010" => ("Trading session expired", "Angel One has ended the trading session.", "Log in again."),
        "AB1011" => ("Not logged in at Angel One", "Angel One says you are not logged in.", "Log in again."),
        "AB1012" => ("Product not allowed", "Intraday, Delivery or Carry forward: this one cannot be used for this instrument.", "Futures and options use Carry forward or Intraday. Shares use Delivery or Intraday."),
        "AB1013" | "AB3001" => ("Order not found", "Angel One has no open order with that number.", "Refresh the Orders page. It has probably already been completed or cancelled."),
        "AB1014" => ("Trade not found", "There is no such trade today.", "Refresh and check again."),
        "AB1015" => ("No holdings", "You have no shares in your demat account.", "Nothing to show."),
        "AB1016" => ("No open positions", "There are no positions today.", "Nothing to show."),
        "AB1017" => ("The position could not be converted", "Angel One refused to change the product of this position.", "Check that you have enough money for the new product and that it is not too late in the day."),
        "AB1031" => ("Old password does not match", "Angel One did not accept the old password.", "Type it again."),
        "AB2000" => ("Angel One gave no reason", "It refused without saying why.", "Check the Orders page, then try again."),
        "AB2002" => ("Bracket orders are blocked", "Angel One does not allow bracket (ROBO) orders.", "Place a normal order and a separate stop loss."),
        "AB4008" => ("Order tag too long", "The tag must be shorter than 20 characters.", "Shorten the tag."),
        "AB4018" => ("Contract code missing", "The instrument has no token.", "Pick the instrument from the search list."),
        "AB9000" => ("Angel One's GTT service had a problem", "Something went wrong on their side.", "Look at the GTT page before trying again, so you do not make the rule twice."),
        "AB9001" => ("GTT not accepted", "One of the values in the rule is not valid.", "Check the quantity, prices and trigger prices."),
        "AB9002" => ("GTT request not allowed", "Angel One does not accept this kind of request.", "This is a fault in Executor. Please report it."),
        "AB9003" => ("GTT: client code not accepted", "Angel One did not accept your client code for GTT.", "Log in again."),
        "AB9004" | "AB9017" | "AB9018" => ("GTT list could not be read", "Angel One did not accept the way the list was asked for.", "Press Refresh. If it repeats, please report it."),
        "AB9005" => ("GTT: login not accepted", "Angel One did not accept your login for GTT.", "Log in again."),
        "AB9006" => ("GTT: wrong quantity", "Angel One did not accept the quantity.", "For futures and options use whole lots."),
        "AB9007" => ("GTT: wrong disclosed quantity", "Angel One did not accept the disclosed quantity.", "Leave it empty."),
        "AB9008" => ("GTT: wrong price", "Angel One did not accept a price in the rule.", "Use a price above zero, in steps of 0.05."),
        "AB9009" => ("GTT: wrong trigger price", "Angel One did not accept a trigger price.", "Check which side of the current price each trigger is on."),
        "AB9010" => ("GTT is not allowed on this exchange", "Angel One refused the exchange. Its API documents promise GTT only for shares on NSE and BSE.", "For futures and options, use a stop loss order here, or set the GTT in the Angel One app."),
        "AB9011" | "AB9012" => ("GTT: instrument not accepted", "Angel One did not accept this contract for GTT.", "Pick the instrument again from the search list."),
        "AB9013" => ("GTT rule not found", "Angel One has no rule with that number.", "Press Refresh. It may already have fired or been cancelled."),
        "AB9014" => ("GTT: wrong Buy or Sell", "Angel One did not accept the side.", "Choose Buy or Sell again."),
        "AB9015" => ("GTT is not allowed for this product", "Angel One refused the product. Its API documents promise GTT only for Delivery and Margin.", "For futures and options, use a stop loss order here, or set the GTT in the Angel One app."),
        "AB9016" => ("GTT: wrong time period", "Angel One did not accept how long the rule should last.", "Try again without changing it."),
        _ => return None,
    })
}

/// Reasons recognised from the words of a rejection, as written by Angel One or the exchange.
fn by_words(low: &str) -> Option<Plain> {
    let has = |words: &[&str]| words.iter().any(|w| low.contains(w));
    Some(if has(&["registered ip", "static ip", "whitelist"]) {
        ("This internet address is not allowed", "Orders are accepted only from the static IP registered on your app key.", "Check that the bottom bar shows your registered IP. Change IPs only in the SmartAPI portal, My Apps.")
    } else if has(&[
        "invalid app",
        "app not found",
        "invalid api key",
        "invalid apikey",
    ]) {
        ("The API key was not accepted", "Angel One does not accept this app key from where the request came.", "Use the key of your Trading app. If you use a proxy, put ANGEL_PROXY_ALL=1 in .env, restart Executor and log in again.")
    } else if has(&["access rate", "rate limit", "too many request"]) {
        (
            "Too many requests too quickly",
            "Angel One's per second limit was crossed.",
            "Wait a few seconds, then check the Orders page before sending again.",
        )
    } else if has(&["order is completed", "order already completed"]) {
        (
            "Order already completed",
            "It has been filled or closed, so it cannot be changed or cancelled.",
            "Refresh the Orders page and check the position.",
        )
    } else if has(&[
        "maximum allowed order modifications",
        "maximum number of modifications",
        "modification limit",
    ]) {
        (
            "This order cannot be changed again",
            "Zerodha allows 25 changes to one order.",
            "Cancel it and place a new one.",
        )
    } else if has(&["order not found", "orderid not found", "order id not found"]) {
        (
            "Order not found",
            "Angel One has no open order with that number.",
            "Refresh the Orders page. It has probably already been completed or cancelled.",
        )
    } else if has(&[
        "insufficient",
        "margin shortfall",
        "margin exceed",
        "rms:margin",
        "available funds",
    ]) {
        (
            "Not enough money",
            "Your account does not have enough margin for this order.",
            "Lower the quantity or add funds. The Account page shows what is free.",
        )
    } else if has(&["adapter is logged off", "adapter is down"]) {
        ("Angel One's link to the exchange is down", "The order could not be passed to the exchange.", "Wait a minute and check the Orders page. Use the Angel One app or call them if it continues.")
    } else if has(&["tpin", "edis", "ddpi", "cdsl"]) {
        (
            "Selling these shares needs your permission",
            "Shares in your demat account must be authorised before they can be sold.",
            "Authorise them with TPIN in the Angel One app, then try again.",
        )
    } else if has(&["scripconsent", "surveillance"]) {
        (
            "This share is under watch",
            "The exchange has put it under surveillance, so your consent is needed.",
            "Place it from the Angel One app, which asks for the consent.",
        )
    } else if has(&["ban period", "banned", "f&o ban"]) {
        (
            "This stock is in the F&O ban",
            "Only orders that reduce an existing position are allowed.",
            "Close or reduce only. Do not open new quantity.",
        )
    } else if has(&["freeze"]) {
        (
            "Too large for one order",
            "The quantity is above the exchange limit for a single order.",
            "Place it from the Trade page, which splits large orders by itself.",
        )
    } else if has(&["multiple of", "lot size", "board lot"]) {
        (
            "Quantity is not a whole number of lots",
            "Futures and options trade only in full lots.",
            "The quantity here is units: lots times lot size.",
        )
    } else if has(&["tick size", "tick price", "multiple of tick"]) {
        (
            "Price step is wrong",
            "The price is not in the exchange's price steps.",
            "Use a price in steps of 0.05.",
        )
    } else if has(&[
        "circuit",
        "price band",
        "execution range",
        "operating range",
        "price range",
        "out of range",
        "lpp",
    ]) {
        (
            "Price is too far from the market",
            "The price is outside the range the exchange accepts right now.",
            "Use a price nearer the current price.",
        )
    } else if has(&["trigger price"]) {
        (
            "Trigger price is not valid",
            "The trigger is on the wrong side of the price or of the limit.",
            "A sell stop loss triggers below the current price, a buy stop loss above it.",
        )
    } else if has(&["closing auction"]) {
        (
            "Not allowed during the closing auction",
            "Between 3:30 and 3:40 pm some orders for shares are refused.",
            "Try a limit order after 3:31 pm. Stop loss orders are not allowed then.",
        )
    } else if has(&["market is closed", "market closed", "markets are closed"]) {
        ("Market is closed", "The exchange is not taking orders now.", "Futures and options trade until 3:45 pm. Index contracts expiring today stop at 3:30 pm.")
    } else if has(&["contract"]) && has(&["expired"]) {
        (
            "This contract has expired",
            "It can no longer be traded.",
            "Pick a later expiry from the search list.",
        )
    } else if has(&["square off", "squareoff", "square-off"]) {
        (
            "Intraday time is over",
            "New intraday orders are not taken this late in the day.",
            "Use Carry forward, or wait for the next trading day.",
        )
    } else if has(&["segment"]) && has(&["not active", "inactive", "not activated", "not enabled"])
    {
        (
            "This segment is not switched on",
            "Your account cannot trade this segment yet.",
            "Activate it in the Angel One app.",
        )
    } else if has(&["market order"]) && has(&["not allowed", "blocked", "disabled"]) {
        (
            "Market orders are not allowed here",
            "This contract takes limit orders only.",
            "Place a limit order near the current price.",
        )
    } else if has(&["totp", "otp"]) {
        (
            "TOTP code not accepted",
            "The 6 digit code is wrong or has just expired.",
            "Type the current code from the authenticator app. It changes every 30 seconds.",
        )
    } else if has(&["invalid"]) && has(&["pin", "password", "login"]) {
        (
            "Wrong client code or PIN",
            "Angel One did not accept the client code or PIN.",
            "Check both. Too many wrong tries can lock the account.",
        )
    } else {
        return None;
    })
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.http).unwrap_or(StatusCode::BAD_GATEWAY);
        (
            status,
            Json(json!({
                "ok": false,
                "error": {
                    "code": self.code,
                    "title": self.title,
                    "message": self.message,
                    "hint": self.hint,
                    "broker": self.broker,
                }
            })),
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_seen_on_a_real_account_are_explained() {
        let e = AppError::from_broker("AG7002", "95.1.2.3 is not a registered IP");
        assert_eq!(e.title, "This internet address is not allowed");
        assert_eq!(
            AppError::from_broker("", "Invalid App").title,
            "The API key was not accepted"
        );
        assert_eq!(
            AppError::from_broker("AB3001", "OrderId not found").title,
            "Order not found"
        );
        assert_eq!(
            AppError::from_broker("AB1007", "Order not found").title,
            "Order not found"
        );
    }

    #[test]
    fn the_words_of_a_rejection_beat_a_vague_code() {
        let e = AppError::from_broker("AB1007", "RMS:Margin Exceeds, insufficient funds");
        assert_eq!(e.title, "Not enough money");
        assert_eq!(
            AppError::from_broker("AB1007", "AMX Error").title,
            "Angel One could not process this"
        );
    }

    #[test]
    fn an_unknown_reason_is_shown_in_angel_ones_words() {
        let e = AppError::from_broker("ZZ1", "Something new");
        assert_eq!(e.title, UNKNOWN);
        assert!(e.message.contains("Something new"));
    }

    #[test]
    fn refusals_named_in_the_broker_documents_are_explained() {
        assert_eq!(
            AppError::from_broker("", "order is completed").title,
            "Order already completed"
        );
        assert_eq!(
            AppError::from_broker("", "Maximum allowed order modifications exceeded.").title,
            "This order cannot be changed again"
        );
        assert_eq!(
            crate::angel::kite::kite_error(400, "MarginException", "xyz").title,
            "Not enough money"
        );
        assert_eq!(
            crate::angel::kite::kite_error(400, "HoldingException", "xyz").title,
            "Not enough shares to sell"
        );
        assert!(crate::angel::kotak::kotak_error(500, "", "Unexpected error").may_have_gone());
    }

    #[test]
    fn only_unclear_outcomes_may_have_gone() {
        assert!(AppError::from_broker("AB2001", "Internal Error").may_have_gone());
        assert!(!AppError::from_broker("AB1012", "Invalid Product Type").may_have_gone());
    }
}
