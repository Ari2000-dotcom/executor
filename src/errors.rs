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

    /// Turn a broker error code and its raw text into plain language.
    pub fn from_broker(code: &str, raw: &str) -> Self {
        let low = raw.to_lowercase();
        let (title, message, hint): (&str, String, &str) = match code {
            "AG8001" => ("Login is no longer valid", "The login token was not accepted.".into(), "Log in again."),
            "AG8002" => ("Login expired", "The login token has run out.".into(), "The app tries to renew it by itself. If it cannot, log in again."),
            "AG8003" => ("Login missing", "The request went out without a login token.".into(), "Log in again."),
            "AB8050" | "AB8051" => ("Session cannot be renewed", "The refresh token is invalid or expired.".into(), "Log in again with a fresh TOTP code."),
            "AB1000" => ("Wrong client code or PIN", "Angel One did not accept the client code or PIN.".into(), "Check both. Repeated wrong attempts can lock the account."),
            "AB1001" | "AB1032" => ("Client code not found", "Angel One does not know this client code.".into(), "Check the client code, for example A123456."),
            "AB1002" => ("PIN has the wrong length", "The PIN must be the 4 digit trading PIN.".into(), "Correct it and try again."),
            "AB1003" => ("Client already exists", "Angel One says this client is already registered.".into(), "Just log in."),
            "AB1004" | "AB2001" => ("Angel One had a temporary problem", "Something went wrong on their side.".into(), "Wait a little and try again. Check the Orders tab before re-sending an order."),
            "AB1005" => ("Wrong user type", "The request was not marked as a normal user.".into(), "This is a bug in the app. Please report it."),
            "AB1006" => ("This account is blocked for trading", "Angel One has blocked this client from placing trades.".into(), "Contact Angel One support. Nothing can be placed until they lift it."),
            "AB1007" => ("Angel One could not process this", "The broker's order system returned an error.".into(), "Read the broker note below. For login this usually means a wrong PIN or code. If you just placed this order, wait a few seconds and try again."),
            "AB1008" => ("Order variety not allowed", "The order type combination is not valid for this instrument.".into(), "Choose Normal or Stop loss properly."),
            "AB1009" | "AB1018" => ("Instrument not found", "Angel One does not recognise this symbol or token.".into(), "Pick the instrument again from the search list. Contracts expire, so an old symbol will fail."),
            "AB1010" => ("Trading session expired", "The broker-side trading session has ended.".into(), "Log in again."),
            "AB1011" => ("Not logged in at Angel One", "The broker says this client has no active login.".into(), "Log in again."),
            "AB1012" => ("Product type not allowed", "This product (Intraday, Delivery, Carry forward) is not allowed for the instrument.".into(), "Pick another product. Futures and options use Carry forward or Intraday."),
            "AB1013" => ("Order not found", "Angel One has no order with that number.".into(), "Refresh the Orders tab. It may already be completed or cancelled."),
            "AB1014" => ("Trade not found", "No matching trade exists today.".into(), "Refresh and check again."),
            "AB1015" => ("No holdings", "You do not hold any shares in the demat account.".into(), "Nothing to show."),
            "AB1016" => ("No open positions", "There are no positions for today.".into(), "Nothing to show."),
            "AB1017" => ("Could not convert position", "Angel One refused to change the product of this position.".into(), "Check that the quantity and product are valid."),
            "AB2000" => ("Angel One gave no reason", "The error was not specified.".into(), "Try again. If it repeats, check the Orders tab and call support."),
            "AB2002" => ("Bracket orders are blocked", "ROBO or bracket orders are switched off for this account.".into(), "Use a normal order with a separate stop loss order."),
            "AB4008" => ("Order tag too long", "The tag must be fewer than 20 characters.".into(), "Shorten the tag."),
            "AB4018" => ("Symbol token missing", "The instrument has no token.".into(), "Pick the instrument from the search list."),
            "AB9000" => ("Angel One had a temporary problem", "GTT service internal error.".into(), "Try again shortly."),
            "AB9001" | "AB9006" | "AB9007" | "AB9008" | "AB9009" | "AB9010" | "AB9011" | "AB9012" | "AB9013" | "AB9014" | "AB9015" | "AB9016" => (
                "GTT rule rejected",
                "Angel One did not accept one of the values in the GTT rule.".into(),
                "Check quantity, price, trigger price and symbol.",
            ),
            _ => {
                if low.contains("insufficient") {
                    ("Not enough funds", "The account does not have enough margin for this order.".into(), "Check Funds. Reduce the quantity or add funds.")
                } else if low.contains("totp") || low.contains("otp") {
                    ("TOTP code not accepted", "The 6 digit code is wrong or has just expired.".into(), "Type the current code from the authenticator app. Codes change every 30 seconds.")
                } else if low.contains("invalid") && (low.contains("pin") || low.contains("password") || low.contains("login")) {
                    ("Wrong client code or PIN", "Angel One did not accept the client code or PIN.".into(), "Check both. Repeated wrong attempts can lock the account.")
                } else if low.contains("ip") && (low.contains("static") || low.contains("whitelist") || low.contains("not allowed") || low.contains("mismatch")) {
                    ("This computer's IP is not allowed", "The app key only works from the IP registered with Angel One.".into(), "Open the SmartAPI portal, My Apps, and set this computer's public IP. It is shown in the footer.")
                } else if low.contains("circuit") || low.contains("price band") {
                    ("Price outside the allowed range", "The price is beyond the exchange limits for this instrument.".into(), "Use a price within the circuit limits.")
                } else if low.contains("market") && low.contains("closed") {
                    ("Market is closed", "The exchange is not accepting orders now.".into(), "Orders sent after hours go in as AMO orders.")
                } else if low.contains("lot") || low.contains("multiple") {
                    ("Quantity is not valid", "For futures and options the quantity must be a whole number of lots.".into(), "Quantity here is in units: lots times lot size.")
                } else {
                    ("Angel One rejected the request", "The broker gave an error the app does not know yet.".into(), "Read the broker note below.")
                }
            }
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
