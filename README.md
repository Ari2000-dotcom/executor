# Executor

A local order execution desk for the [Angel One SmartAPI](https://smartapi.angelone.in/docs). A Rust server talks to
Angel One and a React page gives you the order ticket, order book, positions and live P&L.

> **Not affiliated with Angel One.** This software places real orders with real money. Read
> [SECURITY.md](SECURITY.md), test with one lot first, and use it at your own risk. Nothing here is financial advice.

## What it does

- **Orders:** place, modify and cancel. Market, limit and stop loss limit. Orders above the exchange's per-order limit
  (freeze quantity) are split automatically and sent in parallel.
- **Stop loss with the entry:** Angel One has no single call for entry plus stop loss (the bracket order is blocked on
  many accounts). Executor listens for the fill on the order WebSocket and places a stop loss **limit** order for exactly
  the filled quantity the moment the fill is reported. You set the trigger (a price, or a % from the fill) and the
  rupee gap between trigger and limit.
- **Manage fills:** from any completed order: set a stop loss, exit, or partial exit. A partial exit can shrink the stop
  loss to match what is left.
- **Desk:** positions, working orders and history on one screen. Rows resize to fit, so a whole book is visible without scrolling.
- **Live book:** prices stream from the market data WebSocket, order updates from the order WebSocket. Positions and
  P&L update live.
- **Checker:** compares open stop losses with positions (missing, partial, bigger than the position, wrong side,
  trigger already past the price, product mismatch, orphaned, bad lot sizes) and says what is wrong in plain words.
- **3:25 PM square off warning:** from 3:25 PM India time, any net position that is not zero, in any account, puts a red
  warning on every page. An account that cannot be read is named, so it is never mistaken for flat. It only warns; it
  does not exit anything.
- **Safety:** every order is reviewed before it is sent; a duplicate-order guard; the order-call budget
  (9/s, 500/min, 1000/hr) is tracked; every error is shown as what happened, what to do, and Angel One's own words.

## Architecture

```
 Browser (React + Vite)  <---- HTTP / WebSocket ---->  Executor (Rust, axum)  <---->  Angel One
   order ticket, book,                                  /api/*  and  /live             REST  (orders, funds, book)
   positions, checks                                    risk checker, SL watcher       WS    order updates
                                                        rate limits, order slicing     WS    market data (LTP)
```

Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Quick start (development)

Requirements: Rust (stable), Node 20+, an Angel One SmartAPI app key. For orders, the key's **static IP** must match the
machine that sends them, see [Why a VPS](#why-a-vps).

```powershell
copy .env.example .env      # then fill in your key, client code, PIN (and optionally the TOTP secret)
cd web; npm ci; npm run build; cd ..
cargo run --release         # open http://127.0.0.1:8787
```

Frontend with hot reload: `cd web && npm run dev` (proxies `/api` and `/live` to the server on 8787). Add `?demo` to
the dev URL to get fake data for checking screens; demo code is never part of a production build.

### Configuration (`.env`)

| Variable | Meaning |
|---|---|
| `ANGEL_API_KEY` | SmartAPI app key |
| `ANGEL_CLIENT_CODE`, `ANGEL_PIN` | Angel One login |
| `ANGEL_TOTP_SECRET` | Optional. With it the server logs in and renews the session by itself |
| `ANGEL_PUBLIC_IP`, `ANGEL_LOCAL_IP`, `ANGEL_MAC` | Optional overrides for the headers Angel One asks for |
| `ANGEL_BASE` | `https://apiconnect.angelone.in` (IPv4) or `https://apiconnect-v2.angelone.in` (IPv4/IPv6) |
| `BIND` | Address to listen on. Default `127.0.0.1:8787`. Keep it local: the page has no password |
| `ANGEL_PROXY`, `ANGEL_PROXY_USER`, `ANGEL_PROXY_PASS` | Optional HTTP or HTTPS proxy that gives order calls the registered static IP. No direct fallback |
| `ANGEL_PROXY_IP` | The registered address, to warn when the proxy uses another one |
| `ANGEL_PROXY_ALL`, `ANGEL_PROXY_BASE` | `1` sends every call through the proxy; Angel One address used through it (default `apiconnect-v2`) |

## Several accounts

Add every Angel One account on the **Accounts** page: name, client code, PIN, SmartAPI key, an optional TOTP secret (so it
logs in by itself) and an optional **proxy of its own**. Angel One ties an API key to one registered static IP, so each
account sends its orders through its own proxy, with no fallback to this computer.

Each account is a separate desk with its own login, order feed, price feed, rate limits and duplicate-order guard, so one
account failing or being rate limited never touches another. The account in `.env` stays as **Main**. The header switches
the whole page to another account. On the **Trade** page, tick several accounts under **Send to** to send one order to all
of them at the same moment (lots can differ per account); each answers on its own and the review box lists them first.

Accounts are saved in `accounts.json` next to the program. It holds PINs and TOTP secrets, is in `.gitignore`, and must
stay on this computer. See [docs/API.md](docs/API.md) for the calls.

## Why a VPS

Angel One checks the source IP of place, modify and cancel calls against the static IP registered on the API key.
Run Executor on a machine with that IP and open the page from your own computer through an SSH tunnel or Remote Desktop.
Step by step: [docs/DEPLOY-WINDOWS-VPS.md](docs/DEPLOY-WINDOWS-VPS.md).

## Project layout

```
src/                 Rust server
  main.rs            routes, order placement, stop loss watcher, exit/partial exit
  angel.rs           Angel One REST client: login, token renewal, rate gates, order validation
  orderws.rs         order status WebSocket (fills, rejections)
  feed.rs            market data WebSocket 2.0 (live prices)
  risk.rs            stop loss / position checker (pure, unit tested)
  scrips.rs          instrument master: search, lot size, freeze quantity, order slicing
  errors.rs          every error turned into plain language
  totp.rs            6 digit TOTP
web/                 React + Vite + Tailwind page (see web/DESIGN.md)
deploy/windows/      files shipped with the VPS package (start, update, autostart)
scripts/             make-package.ps1 (VPS package), run.bat (dev)
docs/                architecture, deployment, local API
```

## Build and test

```powershell
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test                         # 30 tests: slicing, rate gates, risk rules, order validation, feed packets, ...
cd web; npm run build              # type checks, then builds
powershell -File scripts/make-package.ps1   # builds dist-vps/ for the VPS
```

## Status and known limits

Unit tests cover the logic that does not need the broker. **Live behaviour against Angel One and the exchange has not
been verified in this repository's CI**; try everything with one lot first. Things worth knowing:

- Stop losses are always stop loss **limit** orders. A fast move can jump past the limit and leave the order unfilled;
  that is the trade-off of choosing a limit. The gap setting controls it.
- The stop loss watcher lives in the server's memory. If the server restarts between the entry and the fill, no stop
  loss is placed; the checker will flag the unprotected position.
- GTT orders are not implemented: the API only allows them for cash delivery and margin products.
- Angel One's session ends at midnight; with the TOTP secret saved, the server logs in again by itself.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).
