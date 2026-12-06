import { useEffect, useMemo, useState, type ReactNode, type RefObject } from "react";
import { sgn, type Order, type Position } from "../api";
import { useApp } from "../store";
import { useBook } from "../hooks";
import { useTickVersion } from "../ticks";
import { useOrderActions } from "../components/OrderActions";
import OrdersTable from "../components/OrdersTable";
import PositionsTable, { livePnl } from "../components/PositionsTable";
import { DensityControl, pickDensity, useBox, usePref } from "../components/density";
import { ChecksStrip, FilterBar, GroupToggle, matches, useFilters, type GroupBy } from "../components/Filters";

function Cell({ label, value, tone, sub }: { label: string; value: ReactNode; tone?: "up" | "down" | "warn"; sub?: ReactNode }) {
  const c = tone === "up" ? "text-up" : tone === "down" ? "text-down" : tone === "warn" ? "text-warn-ink" : "text-bright";
  return (
    <div className="min-w-0 flex-1 px-4 py-2.5">
      <div className="truncate text-[11px] uppercase text-muted" style={{ letterSpacing: "0.05em" }}>{label}</div>
      <div className={`num truncate text-[17px] leading-tight ${c}`}>{value}</div>
      <div className="h-4 truncate text-xs text-muted">{sub}</div>
    </div>
  );
}

function Pane({ title, sub, right, summary, boxRef, children, className = "", style }: { style?: React.CSSProperties; title: string; sub?: ReactNode; right?: ReactNode; summary?: ReactNode; boxRef: RefObject<HTMLDivElement | null>; children: ReactNode; className?: string }) {
  return (
    <section style={style} className={`flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-line bg-panel ${className}`}>
      <header className="flex shrink-0 items-center gap-3 border-b border-line bg-[#1f1f20] px-4 py-2.5">
        <h2 className="text-[13px] text-bright" style={{ fontWeight: 500 }}>{title}</h2>
        <span className="text-xs text-muted">{sub}</span>
        <div className="flex-1" />
        {right}
      </header>
      {summary && <div className="flex shrink-0 divide-x divide-line border-b border-line bg-[#212122]">{summary}</div>}
      <div ref={boxRef} className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

/** Positions, working orders and order history on one screen, all live. Rows resize to fit so nothing needs scrolling. */
export default function DeskPage() {
  const { loggedIn, fail } = useApp();
  const q = useBook();
  useTickVersion();
  const [f, set, reset] = useFilters();
  const [pref, setPref] = usePref("ex-density");
  const [group, setGroup] = useState<GroupBy>("none");
  useEffect(() => { if (q.error) fail(q.error); }, [q.error]); // eslint-disable-line

  const orders = q.data?.orders ?? [];
  const positions = q.data?.positions ?? [];
  const acts = useOrderActions(positions);
  const fo = (o: Order) => ({ under: o._under, expiry: o._expiry, opt: o._opt, product: o.producttype, side: o.transactiontype, text: o.tradingsymbol });
  const fp = (p: Position) => ({ under: p._under, expiry: p._expiry, opt: p._opt, product: p.product, side: p.net > 0 ? "BUY" : p.net < 0 ? "SELL" : "", text: p.symbol });
  const facts = useMemo(() => [...orders.map(fo), ...positions.map(fp)], [orders, positions]);
  const pos = useMemo(() => positions.filter((p) => matches(f, fp(p))), [positions, f]);
  const working = useMemo(() => orders.filter((o) => o._open && matches(f, fo(o))), [orders, f]);
  const history = useMemo(() => orders.filter((o) => !o._open && matches(f, fo(o))), [orders, f]);

  const [pRef, pBox] = useBox<HTMLDivElement>();
  const [hRef, hBox] = useBox<HTMLDivElement>();
  const [wRef, wBox] = useBox<HTMLDivElement>();
  const [cRef, cBox] = useBox<HTMLDivElement>();
  const groupsOf = (n: number) => (group === "none" ? 0 : Math.min(n, 6));
  const dPos = pickDensity(pref, pBox.h, pos.length, groupsOf(3));
  const dHist = pickDensity(pref, hBox.h, history.length, 0, history.filter((o) => o._note).length);
  // Working orders take the height their rows need, up to 62% of the column. History gets the rest.
  const workMax = Math.floor(cBox.h * 0.62);
  // 44px pane header and about 70px summary strip sit above the rows
  const dWork = pickDensity(pref, workMax - 44 - 70, working.length, 0, working.filter((o) => o._note).length);

  const total = positions.reduce((s, p) => s + livePnl(p), 0);
  const openPos = positions.filter((p) => p.open);
  const open = openPos.length;
  const longN = openPos.filter((p) => p.net > 0).length;
  const protectedN = openPos.filter((p) => p.sl_qty === Math.abs(p.net)).length;
  const booked = positions.filter((p) => !p.open).reduce((s, p) => s + p.pnl, 0);
  const slOrders = working.filter((o) => o.ordertype.startsWith("STOPLOSS")).length;
  const done = history.filter((o) => /complete/i.test(o._status)).length;
  const rejected = history.filter((o) => /rejected/i.test(o._status)).length;
  const cancelled = history.filter((o) => /cancelled/i.test(o._status)).length;

  return (
    <div className="page mx-auto flex h-full max-w-[2000px] flex-col gap-2.5 px-5 pb-3 pt-3.5">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <h1 className="text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>Desk</h1>
        <div className="flex items-baseline gap-2"><span className="text-xs text-muted">P&amp;L today</span>
          <span className={`num text-[20px] ${total >= 0 ? "text-up" : "text-down"}`}>{positions.length ? sgn(total) : "-"}</span></div>
        <span className="num text-xs text-muted"><span className="text-bright">{open}</span> open positions</span>
        <span className="num text-xs text-muted"><span className="text-bright">{working.length}</span> working orders</span>
        {q.data && <ChecksStrip issues={q.data.issues} />}
        <div className="flex-1" />
        <DensityControl value={pref} onChange={setPref} />
      </div>
      <FilterBar rows={facts} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1.15fr)] gap-3 min-[1500px]:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] min-[1500px]:grid-rows-1">
        <Pane title="Positions" boxRef={pRef}
          summary={<>
            <Cell label="P&L today" value={positions.length ? sgn(total) : "-"} tone={total >= 0 ? "up" : "down"} sub="live" />
            <Cell label="Open" value={open} sub={`${longN} long, ${open - longN} short`} />
            <Cell label="Stop loss" value={`${protectedN} / ${open}`} tone={open && protectedN === open ? "up" : open ? "warn" : undefined} sub={open && protectedN === open ? "all protected" : open ? `${open - protectedN} to check` : ""} />
            <Cell label="Closed today" value={positions.length - open} sub={positions.length - open ? `booked ${sgn(booked)}` : ""} />
          </>}
          right={<button className="btn-ghost !px-3 !py-1 text-xs" disabled={!open} onClick={acts.askExitAll}>Exit all</button>}>
          {!loggedIn ? <div className="p-8 text-center text-[13px] text-muted">Log in to see positions.</div> :
            <PositionsTable rows={pos} d={dPos} width={pBox.w} group={group} on={acts.positions} empty="No positions match." />}
        </Pane>

        <div ref={cRef} className="flex min-h-0 flex-col gap-3">
          <Pane title="Working orders" boxRef={wRef}
            summary={<>
              <Cell label="Waiting" value={working.length} sub="at the exchange" />
              <Cell label="Stop loss" value={slOrders} sub="trigger pending" />
              <Cell label="Entry orders" value={working.length - slOrders} sub="open" />
            </>} style={{ flex: "0 1 auto", maxHeight: "62%", minHeight: 110 }}
            right={<button className="btn-ghost !px-3 !py-1 text-xs" disabled={!working.length} onClick={acts.askCancelAll}>Cancel all</button>}>
            {!loggedIn ? <div className="p-6 text-center text-[13px] text-muted">Log in to see orders.</div> :
              <OrdersTable rows={working} d={dWork} width={wBox.w} on={acts.orders} empty="Nothing is waiting at the exchange." />}
          </Pane>
          <Pane title="Order history" sub="Click a completed order to set a stop loss or exit" boxRef={hRef}
            summary={<>
              <Cell label="Completed" value={done} tone={done ? "up" : undefined} />
              <Cell label="Rejected" value={rejected} tone={rejected ? "down" : undefined} />
              <Cell label="Cancelled" value={cancelled} />
            </>} style={{ flex: "1 1 0", minHeight: 110 }}>
            {loggedIn && <OrdersTable rows={history} d={dHist} width={hBox.w} on={acts.orders} empty="No completed or rejected orders match." />}
          </Pane>
        </div>
      </div>
      {acts.dialogs}
    </div>
  );
}
