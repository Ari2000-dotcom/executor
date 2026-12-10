# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Fixed
- One Escape now closes only the panel or dialog opened last; the two side panels no longer open over each other.
- On narrow windows the 3:25 PM warning starts as an edge tab, so it does not cover the order ticket.

### Changed
- A basket sends no sell until every buy has filled. Order guards: a lot limit and no new orders after the loss
  limit. A day report with turnover, rejections and your own note.
- Basket orders (reviewed first, buys sent first, stops at the first problem), a watchlist, and live index levels in
  the status bar, on the ticket and on the payoff chart.
- Payoff at expiry chart for open option legs; lots worked out from a risk amount; optional sounds for fills,
  rejections and alerts; CSV download for positions and orders.
- Days left to expiry on positions and the ticket; clicking a position opens its detail and today's orders.
- Option money worked out for you: credit or premium with the sum shown, breakeven and most you can make or lose on
  the ticket; credit, breakeven and combined premium on positions and in the order detail.
- Clicking any order opens its detail: the order, the position (open or closed) with net quantity, and every order
  in that contract today with the net after each.
- Click the MTM figure for the day's high, low and line, with a loss limit and a profit target that warn you.
- The ticket shows the loss at the stop before you send, and when an option buy costs more than your cash.
- Positions show a total for each underlying; click one to see only its legs.
- The Trade screen shows your position and waiting orders in the chosen contract beside the ticket, with Exit,
  stop loss, modify and cancel; other open positions load with a click. The panels and the contract can be closed. Press ? for the list of keys.
- Price alerts under the order ticket (they ring only while the page is open and place no order), one-click lot
  sizes, and a Hide money switch (key H).
- Keys 1 to 7 change screen and / finds an instrument. The Trade screen keeps the last six contracts one click away.
- Notifications and the warning card are flat and square like the rest of the terminal; empty funds figures are dimmed.
- Much faster screen switching: screens stay laid out and stop redrawing while hidden, no fade-in, fewer table
  measurements, totals follow prices four times a second.
- The bell opens a notification log: every message with its date and time (India time), filters, search, CSV download.
  It is saved in the browser. Pop-ups use the sonner library.
- Notifications pick out side, quantity, contract and price, and show an order's details field by field.
- Appearance: the app's own mouse pointer (also plain arrow, black or web), and more fonts in two drop-downs.
- The 3:25 PM warning is a corner card that can be tucked into a tab at the edge, in place of the full-width banner.
- Positions and Orders can show several accounts together: an account list, grouping by account or instrument,
  and every button acting on that row's own account. Exit all and Cancel all cover the ticked accounts: each is listed first, then its answer is shown.
- Appearance panel: presets and a saved layout, many more colour, table, text and layout choices, Reset / Undo / Done.
- Tables: show or hide columns; the actions column stays at the right edge. Top and bottom bars fit narrow windows.
- Terminal skin: ruled grid, square corners, words in place of chips; no text under 11px, one toolbar button height,
  styled checkboxes, buy / sell written in normal capitals.
- Product tags have symbols; GTT page, empty screens, messages and close buttons match the rest.

### Fixed
- Clicking a field caption no longer lowers its value; stepping keeps typed decimals.
- Stop loss and exit follow the position held, not the order clicked; "Add stop loss" only on orders that built it.
- A cancelled order leaves only after the broker accepts. Sorted rows no longer jump with each price.
- Search finds names as shown; select-all respects column filters; long names do not overlap; proxy warning stays red.

- Redesigned Account and Accounts screens and login form; cancelled orders animate out and positions pulse while closing;
  new logo, sliding page highlight.
- All filters sit under one **Filter** button; Open / Closed / All positions and the order states are editor-style tabs, each
  keeping its own filters. Title bar and side bar form one frame.
- **Positions:** MIS and carry forward MTM, margin and open intraday count; filters for underlying, expiry, CE / PE,
  long / short, profit / loss, product and traded today / brought forward; checkboxes that add up chosen legs.
- **Alerts** sit on the top bar and jump to the row concerned. Pages are on a left navigation bar. Narrow windows leave
  out less important columns; nothing is laid over a column.
- **Tables:** every table can be resized by dragging a heading edge, sorted by clicking it and filtered from the funnel;
  widths and sort order are remembered. VS Code style containers and colours, tooltips, count badges, tinted buy / sell rows, BUY / SELL badges, filled action buttons, orders grouped by hour, a compact order window, closed rows faded, P&L shown as MTM.
- **Display menu:** choose the colour theme (Charcoal, Slate, Light), the font and the text size. All colours are in
  `web/src/styles/tokens.css`.
- **Clearer screens:** one top-to-bottom order ticket whose button says what it will do; row buttons always visible;
  the Desk shows three full-width lists. Buy rows are tinted blue and sell rows orange.
- **Entry boxes:** number boxes with minus / plus buttons and arrow keys for lots, prices, triggers and gaps.
- A missing, partial or oversized stop loss is shown as a filled block in the positions table.

### Added
- A warning on every page when any account still has a net position after 3:25 PM India time.

### Fixed
- OCO orders made in the Angel One app (`OCO_LIMIT`, no order number, blank status) now show under open orders and count
  as stop loss cover. Angel One's order book does not give their prices or a way to cancel them, so exit and cancel all
  say to do that in the Angel One app.
- An OCO order that has ended is no longer counted again beside the new one. Angel One keeps it in the order book
  unchanged, so Executor now marks it `oco closed` when the position was closed after it was placed, and `oco old` (with
  a warning) when a newer OCO already covers the whole position.
- An OCO timed in the same second as the trade that closed its position is now counted as ended.
- Exit: a refused cancel is reported and the position is read again before sending, so a stop loss that has just filled
  does not lead to a second, opposite trade. A refused exit after the stop loss was cancelled is warned about. A second
  exit of the same position within 5 seconds is refused.
- Exit and stop loss orders are checked 4 seconds after sending; rejections, and exits still unfilled, are announced.
- A second stop loss that would cover more than the position is refused unless "Place anyway" is pressed.
- After a timeout or other unclear answer the double-click guard stays, and the screen no longer says "not sent".
- Errors: plain words for every documented code, the GTT codes one by one, "not a registered IP", "Invalid App",
  "OrderId not found" and common rejection reasons. An unknown one shows Angel One's own words.
- Orders and positions are re-read every 2 seconds instead of 3.

### Added
- **GTT page:** list, create, change and cancel GTT rules (single, or stop loss with target). Each new rule is read back
  from Angel One. Angel's API documents promise GTT only for NSE and BSE with Delivery or Margin.
- **Convert:** move a position between Intraday and Carry forward or Delivery.
- **Order proxy:** with `ANGEL_PROXY` set in `.env`, place, modify, cancel and GTT changes go through that HTTP or HTTPS
  proxy to Angel One's IPv6 capable address, so they come from the static IP registered there. There is no fallback to a
  direct connection. The bottom bar shows the address the proxy really goes out from and warns when it fails.
- **Desk:** positions, working orders and order history on one screen, all live. Side by side on wide screens, stacked on narrow ones.
- **Auto-fit row density:** the roomiest row size (roomy, compact or tight, never below 30px with 13px text) where every row fits without
  scrolling; manual override available. Columns merge or drop as a pane gets narrower, so nothing is cut off at the edge.
- Checks collapsed into one dropdown button so they no longer push the tables down; one filter bar drives both tables.
- Working orders are pinned to the top of the Orders page.
- **Kite-style tables:** MIS / NRML / CNC product tags, Qty. as filled / total, a live LTP column on open orders, price with
  trigger, status tags, plain column headings, a Total row under Positions and Modify / Cancel / Stop loss / Exit buttons that
  appear on hover. The server streams prices for working orders as well as positions.
- **Even column grid:** every table uses fixed column widths with one flexible Instrument column, so Open and Executed orders
  line up; hover buttons float over the row instead of taking a column; the Total row is pinned to the bottom of Positions.
- Softer text (lighter white, medium weight on the underlying only) and price changes colour the digits instead of boxing them.

## [0.1.0]

### Added
- Rust server for the Angel One SmartAPI: login with TOTP, automatic token renewal, funds, order book, trade book,
  positions, holdings, margin check, instrument search from the daily instrument master.
- Place, modify and cancel orders with validation before anything is sent; AMO orders keep their own variety, with a
  fallback across valid varieties when Angel One refuses with its generic error.
- Automatic splitting of orders above the exchange freeze quantity, sent in parallel; per-order timing; a check that every
  sent order reached the order book.
- Stop loss limit orders with the entry: placed from the order WebSocket the moment the fill is reported, for exactly
  the filled quantity, following partial fills; trigger by price or % and a rupee gap to the limit.
- Manage completed orders: set stop loss, exit, partial exit (with optional stop loss reduction).
- Live prices (market data WebSocket 2.0) and live order updates (order WebSocket); live P&L.
- Risk checker for stop loss vs position problems.
- Order-call budget (9/s, 500/min, 1000/hr), duplicate-order guard, mandatory order review.
- Plain-language error messages for broker and network failures.
- React + Vite + Tailwind interface: Trade, Orders, Positions, Account.
- Windows VPS package: start, update and autostart scripts.
