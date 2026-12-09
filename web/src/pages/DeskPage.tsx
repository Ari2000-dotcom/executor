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

/** A pane in the manner of Kite: a plain heading with a count, the table, nothing else. */
function Pane({ title, count, note, right, boxRef, children, style }: {
  title: string; count: number; note?: ReactNode; right?: ReactNode; boxRef: RefObject<HTMLDivElement | null>; children: ReactNode; style?: React.CSSProperties;
}) {
  return (
    <section style={style} className="flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-line bg-panel">
      <header className="flex shrink-0 items-center gap-3 px-5 pb-1 pt-4">
        <h2 className="text-[15px] text-bright">{title} <span className="text-ink2">({count})</span></h2>
        {note && <span className="text-xs text-muted">{note}</span>}
        <div className="flex-1" />
        {right}
      </header>
      <div ref={boxRef} className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}

/** Positions, working orders and executed orders on one screen, all live. Rows resize to fit so nothing needs scrolling. */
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
  const dPos = pickDensity(pref, pBox.h, pos.length + 1, group === "none" ? 0 : 3); // +1: the Total row
  const dHist = pickDensity(pref, hBox.h, history.length, 0, history.filter((o) => o._note).length);
  // Open orders take the height their rows need, up to 62% of the column. Executed orders get the rest.
  const workMax = Math.floor(cBox.h * 0.62);
  const dWork = pickDensity(pref, workMax - 52, working.length, 0, working.filter((o) => o._note).length);

  const total = positions.reduce((s, p) => s + livePnl(p), 0);
  const open = positions.filter((p) => p.open).length;
  const done = history.filter((o) => /complete/i.test(o._status)).length;
  const rejected = history.filter((o) => /rejected/i.test(o._status)).length;

  return (
    <div className="page mx-auto flex h-full max-w-[2000px] flex-col gap-2.5 px-5 pb-3 pt-3.5">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <h1 className="text-[18px] text-bright" style={{ letterSpacing: "-0.01em" }}>Desk</h1>
        <div className="flex items-baseline gap-2"><span className="text-xs text-muted">P&amp;L today</span>
          <span className={`num text-[20px] ${total >= 0 ? "text-up" : "text-down"}`}>{positions.length ? sgn(total) : "-"}</span></div>
        {q.data && <ChecksStrip issues={q.data.issues} />}
        <div className="flex-1" />
        <DensityControl value={pref} onChange={setPref} />
      </div>
      <FilterBar rows={facts} f={f} set={set} reset={reset} right={<GroupToggle value={group} onChange={setGroup} />} />

      <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)_minmax(0,1.15fr)] gap-3 min-[1500px]:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] min-[1500px]:grid-rows-1">
        <Pane title="Positions" count={open} note={positions.length - open > 0 ? `${positions.length - open} closed` : undefined} boxRef={pRef}
          right={<button className="btn-ghost !px-3 !py-1 text-xs" disabled={!open} onClick={acts.askExitAll}>Exit all</button>}>
          {!loggedIn ? <div className="p-8 text-center text-[13px] text-muted">Log in to see positions.</div> :
            <PositionsTable rows={pos} d={dPos} width={pBox.w} group={group} on={acts.positions} empty="No positions match." />}
        </Pane>

        <div ref={cRef} className="flex min-h-0 flex-col gap-3">
          <Pane title="Open orders" count={working.length} boxRef={wRef} style={{ flex: "0 1 auto", maxHeight: "62%", minHeight: 120 }}
            right={<button className="btn-ghost !px-3 !py-1 text-xs" disabled={!working.some((o) => !o._app_only)} onClick={acts.askCancelAll}>Cancel all</button>}>
            {!loggedIn ? <div className="p-6 text-center text-[13px] text-muted">Log in to see orders.</div> :
              <OrdersTable rows={working} d={dWork} width={wBox.w} on={acts.orders} empty="Nothing is waiting at the exchange." />}
          </Pane>
          <Pane title="Executed orders" count={history.length} boxRef={hRef} style={{ flex: "1 1 0", minHeight: 120 }}
            note={<>{done} completed{rejected > 0 && <span className="text-down">, {rejected} rejected</span>}. Click a completed order to set a stop loss or exit</>}>
            {loggedIn && <OrdersTable rows={history} d={dHist} width={hBox.w} on={acts.orders} empty="No completed or rejected orders match." />}
          </Pane>
        </div>
      </div>
      {acts.dialogs}
    </div>
  );
}
