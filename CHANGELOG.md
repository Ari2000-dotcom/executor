# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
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
