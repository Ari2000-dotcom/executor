# Executor design

Same system as the backtest app (see its DESIGN.md and src/index.css, copied here unchanged): top-bar app, VS Code dark palette,
Inter 13px at weights 400 and 500, flat 10px panels, one blue accent, green and red only for buy/sell and profit/loss.

Shell: 52px top bar (brand, Trade / Orders / Positions / Account with a 2px accent underline, cash and day P&L, live-feed dot,
Activity popover, login). Pages stay mounted once opened. Content in a 1400px centred column. Thin footer with IP and contract count.

Trade: one sheet on the left (instrument search with live price, then the order), a sticky "This order" rail on the right with the
order in plain words, margin check, the confirm toggle and the send button. Orders, Positions and Account are stat cards over a table.

Errors: always title, what happened, what to do, then Angel One's own words last. Never a bare code.
