# Architecture

## Components

| Part | Role |
|---|---|
| `angel.rs` | The only code that calls Angel One REST. Adds the required headers, renews the token on `AG8001/AG8002`, and applies rate gates. Builds and validates order bodies |
| `orderws.rs` | Connects to `wss://tns.angelone.in/smart-order-update`, pings every 10 s, turns status codes `AB00..AB11` into sentences, broadcasts them |
| `feed.rs` | Connects to `wss://smartapisocket.angelone.in/smart-stream` (LTP mode). Subscribes the tokens of open positions plus the instrument on the ticket, parses little-endian binary packets, batches ticks every 250 ms |
| `risk.rs` | Pure function `check(positions, orders)`; returns issues and stop loss coverage per instrument |
| `scrips.rs` | Downloads the instrument master daily, indexes by token and symbol, search, `max_per_order` and `slice_qty` |
| `errors.rs` | Maps broker error codes and network failures to title, message, hint and the broker's own text |
| `main.rs` | axum routes, order placement, stop loss watcher, exit and trim logic |
| `src/kite.rs` | Zerodha Kite Connect: the same client, with replies translated into Angel One's shape |
| `src/kotak.rs` | Kotak Neo Trade API, translated the same way |
| `web/` | SolidJS page. Talks only to the local server |

Everything the page needs arrives as JSON over `/api/*`, and everything live arrives over one WebSocket (`/live`) as events:
`log`, `order`, `ticks`, `ws`, `feedws`, `session`, `notice`.

## Order flow with a stop loss

1. The page posts the order with an optional `sl: { trigger, price }`.
2. The server validates the order and the stop loss, refuses an identical order sent in the last 10 s (unless confirmed),
   and **subscribes to the event stream before sending** so a fast fill cannot be missed.
3. The order is split to the freeze quantity (`max_per_order`) and the pieces are sent in parallel, through the order gate.
4. A watcher task follows the entry: every `order` event for the entry's order ids updates the filled quantity. When it
   exceeds what is covered, a stop loss limit order for the difference goes out immediately. The order book is read as a
   backup (2 s, then 5 s) in case the WebSocket drops.
5. If the exchange later rejects the stop loss (AB03), the watcher raises an alert: the position is unprotected.
6. The watcher stays 90 s after everything is done to catch late rejections.
7. A clearly refused stop loss is retried (1, 3, 8 s). Each watcher is one file in `data/watches/`, written before its
   order is sent, so a restart resumes it and never sends the same units twice.

Nothing is placed before a fill: a stop loss with no position would open a new one.

## Rate limits (from the SmartAPI docs) and how they are applied

| Limit | Applied by |
|---|---|
| Place, modify, cancel: 9 per second together | `SlidingGate`: at most 8 in any 1.05 s. A single order never waits; a burst goes out at once |
| 500 per minute, 1000 per hour | `Angel::spend`: counts calls and refuses with a plain message before Angel One does |
| Order book, trade book, positions, holdings: 1 per second each | One `Gate` per endpoint |
| Funds 2 per second, profile 3 per second | `Gate`s |
| Order WebSocket: 3 connections per client code | One connection |
| Market data WebSocket: 3 connections, 1000 tokens | One connection, only the tokens that are needed |

## Stop loss checker rules

For each open position, with the correct side being the opposite of the position: no stop loss; partial cover; cover bigger
than the position; stop loss on the wrong side; trigger already past the price; product mismatch; more than one stop loss.
Also: stop losses with no position, quantities that are not whole lots, orders over the freeze quantity, and a count of
rejections. Rules are in `src/risk.rs` with one test each.

## Failure behaviour

- An order with no usable reply is looked for in the order book by its unique tag (twice). Found: it is reported as sent.
  Not found: it stays "may or may not have gone". It is never sent again.
- Network or broker errors surface as an `AppError`; the page shows title, what happened, what to do, and the broker's text.
- If a split order fails part way, the response reports how many units were **not** sent.
- A cancel or modify that Angel One refuses with its generic order-system error is retried with the other valid varieties
  (the docs do not say which one an after-market order needs).
