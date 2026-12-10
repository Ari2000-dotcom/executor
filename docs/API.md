# Local API

Served by the Executor on `BIND` (default `http://127.0.0.1:8787`). All replies are `{ "ok": true, "data": ... }` or
`{ "ok": false, "error": { code, title, message, hint, broker } }`. Not an Angel One API: this is what the page calls.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/session` | login state, saved settings, feed state, IPs, instrument count |
| POST | `/api/login` | `{ api_key?, client?, pin?, totp? }` (empty fields fall back to `.env`) |
| POST | `/api/logout` | |
| GET | `/api/book` | orders + positions + checker issues in one consistent snapshot |
| GET | `/api/funds` `/api/trades` `/api/holdings` | account data |
| GET | `/api/oco_check` | read only: each OCO order made in the Angel One app (its order book row, what Executor takes it to be, single order lookup) and the GTT rule list |
| GET | `/api/search?q=` | instrument search (symbol, lot, expiry, strike, `max_qty`) |
| GET | `/api/ltp?exchange=&symbol=&token=` | one-off price |
| POST | `/api/feed/watch` | `{ items: [{ exchange, token }] }` extra live price subscriptions |
| POST | `/api/order/check` | validate an order without sending |
| POST | `/api/margin` | margin for one order |
| POST | `/api/order/place` | order, optional `sl: { trigger, price }`, optional `allow_duplicate` |
| POST | `/api/order/modify` | |
| POST | `/api/order/cancel` | `{ variety, orderid }` |
| POST | `/api/order/cancel_all` | |
| POST | `/api/exit` | `{ key, qty?, trim_sl? }` close a position (all or `qty` units) |
| POST | `/api/stoploss` | `{ key, trigger, price, qty?, allow_extra? }` stop loss limit on an open position; refused with `SL_EXISTS` if it would cover more than the position |
| GET | `/api/gtt` | GTT rules that can still fire |
| POST | `/api/gtt/create` `/api/gtt/modify` | `{ exchange, symboltoken, tradingsymbol, transactiontype, producttype, qty, triggerprice, price, gttType?, stoplosstriggerprice?, stoplossprice?, ltp?, id? }` |
| POST | `/api/gtt/cancel` | `{ id, symboltoken, exchange }` |
| POST | `/api/convert` | `{ key }` move a position to the other product |
| WS | `/live` | events: `log`, `order`, `ticks`, `ws`, `feedws`, `session`, `notice` |

Positions are keyed `EXCHANGE|token|product`.

## Several accounts

Every call above is for one account. The main account (from `.env`) answers at `/api/...` and `/live`. Any saved account
answers at `/a/<id>/api/...` and `/a/<id>/live` with the same bodies and replies.

| Call | Body | Does |
|---|---|---|
| `GET /api/accounts` | | Every account: id, label, client code, masked key, login, order feed and proxy state. Secrets are never returned |
| `POST /api/accounts` | `{label, client, api_key, pin, totp_secret?, proxy: {address, user, pass, ip, base?, all}}` | Adds or changes an account (id from the label). A blank secret keeps the saved one. Refuses a repeated client code and a proxy that cannot work |
| `POST /api/accounts/<id>/remove` | | Stops and removes an account. `main` cannot be removed |
| `POST /api/multi/place` | `{accounts: [id], order, sl?, qty?: {id: units}, allow_duplicate?}` | Sends `order` (the `/api/order/place` shape) to every listed account at once. One entry per account in `results`; a failure on one does not stop or undo the others. An unknown id sends nothing |
| `GET /api/multi/positions` | | Positions of every account; accounts that are not logged in are listed as such |
| `GET /api/squareoff` | | The 3:25 PM (India time) check. `due` is false before then. After it, `open` lists every net position that is not zero in any account, and `unchecked` the accounts that could not be read |

